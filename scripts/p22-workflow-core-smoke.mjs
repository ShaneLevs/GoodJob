/**
 * P5 编排层核心规则冒烟（jiti 直跑 src/main TS，不启动 Electron、不联网）。
 *
 * 对齐 docs/plan/P5-orchestrator.md 的「要覆盖的行为清单」，以当前代码为准：
 * 1. 图校验：重复 id / 依赖不存在 / 自依赖 / 成环（报错带环上 id）/ 任务数 < 2 / > 20 /
 *    id 字符非法 / title、instruction 为空；
 * 2. 角色契约：job 缺 targetId、job 的 targetId 不存在、非 job 角色带 targetId 都拒绝；
 * 3. 波次调度：三层依赖按 0 → 1 → 2 推进；同波无依赖并行；同角色同对象串行；
 * 4. 跳过传播：前置失败的分支 blocked 且带原因，另一条独立分支照常跑完，整体 failed；
 * 5. 整体状态：全 done → done；
 * 6. 同一对话并发：前一条未结束时第二次 runWorkflow 排队（代码现状），不并发执行；
 * 7. 单 agent 不建工作流：runSubagent 之后 get(key) 仍是 null；
 * 8. 落盘与复活：文件存在、0600、新实例读回中文 / targetId / dependsOn；
 * 9. 中断收尾：磁盘上的 running 快照被收成 failed + blocked，并回写磁盘；
 * 10. 中止：abortAll 后整体不是 done，结束后再调用不抛错；
 * 11. 切工作区：useWorkspace 后旧 key 的 get() 为 null，旧工作流收尾不写进新工作区；
 * 12. 输出截断：子 Agent 超长文本的 summary 带「输出过长已截断」。
 * 13. 超时预算：单任务到点 → 该任务 failed 带原因、依赖 blocked、独立分支照跑、整体 failed；
 *     整条工作流预算耗尽 → 在跑任务停下、pending blocked、整体 failed（毫秒级注入，不真等）。
 *
 * 模型替身：`ai/test` 的 MockLanguageModelV4。`WorkflowService` 内部经
 * `./model-provider` 组装模型，这里把该模块 alias 到临时目录里的桩（仅在本进程有效），
 * 桩返回同一份可观测的 mock 模型——这样不用网络、也不碰真实工作区。
 * 技能库的 `?raw` 以空串桩绕开（jiti 不认 Vite 的 `?raw`）。
 *
 * 运行：node scripts/p22-workflow-core-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { MockLanguageModelV4 } from "ai/test";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p22-workflow-"));

// —— 模型装配桩：WorkflowService 只从 model-provider 取这两个函数 ——
const modelStub = path.join(tmpRoot, "model-provider-stub.mjs");
fs.writeFileSync(
  modelStub,
  `export async function requireModelChain(_models, chain) { return chain; }
export function createLanguageModelChain() {
  const model = globalThis.__P22_MOCK_MODEL__;
  if (model === undefined) throw new Error("p22 冒烟没有安装 mock 模型");
  return model;
}
`,
);

const raw = path.join(here, "p3-smoke-raw-stub.mjs");
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
    "./model-provider": modelStub,
    "./SKILL.md?raw": raw,
    "./references/workflow.md?raw": raw,
    "./references/troubleshooting.md?raw": raw,
    "./references/interview-strategy.md?raw": raw,
    "./references/section-checklist.md?raw": raw,
    "./references/jd-analysis.md?raw": raw,
    "./references/matching-diagnosis.md?raw": raw,
    "./references/scoring-rubric.md?raw": raw,
    "./references/writing-standards.md?raw": raw,
  },
});

const { WorkflowService } = await jiti.import("../src/main/agent/workflow.ts");
const { ensureWorkspaceDirs, workspacePaths } = await jiti.import(
  "../src/main/workspace/paths.ts",
);
const { MAX_WORKFLOW_TASKS } = await jiti.import("../src/shared/types/workflow.ts");

let passed = 0;
const check = (label, fn) => {
  fn();
  passed += 1;
  console.log(`  ✓ ${label}`);
};
const acheck = async (label, fn) => {
  await fn();
  passed += 1;
  console.log(`  ✓ ${label}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 预算计时器带 unref（生产里不该吊住进程），孤立冒烟进程里没有其他 ref 句柄时
// Node 会直接退出而不是等计时器触发。这里用一只 ref 计时器把事件循环撑住，
// 用例结束立刻清掉——既验证「到点会触发」，也不会让脚本多等。
const withKeepAlive = async (promise, ms, label) => {
  let timer;
  const keeper = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} 没有在 ${ms}ms 内收尾`)), ms);
  });
  try {
    return await Promise.race([promise, keeper]);
  } finally {
    clearTimeout(timer);
  }
};

// —— mock 模型：按任务说明里的标记决定行为，并记录可观测的调用顺序 ——
const events = [];
const slowWaiters = [];
const parallelWaiters = [];
let parallelTimer = null;
let active = 0;
let maxActive = 0;
let serialViolation = null;
let groupActive = 0;

const textOf = (prompt) => JSON.stringify(prompt);

const waitForAbort = (signal) =>
  new Promise((_resolve, reject) => {
    if (signal?.aborted === true) {
      reject(signal.reason ?? new Error("已中止"));
      return;
    }
    signal?.addEventListener(
      "abort",
      () => reject(signal.reason ?? new Error("已中止")),
      { once: true },
    );
  });

function finishStream(text) {
  return {
    stream: new ReadableStream({
      start(controller) {
        controller.enqueue({ type: "stream-start", warnings: [] });
        controller.enqueue({ type: "text-start", id: "p22-text" });
        controller.enqueue({ type: "text-delta", id: "p22-text", delta: text });
        controller.enqueue({ type: "text-end", id: "p22-text" });
        controller.enqueue({
          type: "finish",
          finishReason: "stop",
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        });
        controller.close();
      },
    }),
  };
}

const mockModel = new MockLanguageModelV4({
  doGenerate: async () => {
    throw new Error("p22 冒烟只走 stream()");
  },
  doStream: async (options) => {
    const prompt = textOf(options.prompt);
    const marker =
      [
        "SLOW",
        "QUEUE2",
        "QUEUE3",
        "HANG",
        "PARALLEL_A",
        "PARALLEL_B",
        "SERIAL_A",
        "SERIAL_B",
        "LONG",
        "ORDER_A",
        "ORDER_B",
        "ORDER_C",
        "SIDE",
        "DONE_A",
        "DONE_B",
      ].find((name) => prompt.includes(`[P22:${name}]`)) ?? "UNKNOWN";

    events.push({ phase: "start", marker, at: Date.now() });
    active += 1;
    maxActive = Math.max(maxActive, active);
    if (marker === "SERIAL_A" || marker === "SERIAL_B") {
      groupActive += 1;
      if (groupActive > 1 && serialViolation === null) {
        serialViolation = `${marker} 与另一个同组任务并发`;
      }
    }
    let text = `摘要：${marker}`;
    try {
      if (marker === "HANG") await waitForAbort(options.abortSignal);
      if (marker === "SLOW") await new Promise((resolve) => slowWaiters.push(resolve));
      if (marker === "PARALLEL_A" || marker === "PARALLEL_B") {
        await new Promise((resolve, reject) => {
          parallelWaiters.push(resolve);
          if (parallelWaiters.length >= 2) {
            if (parallelTimer !== null) clearTimeout(parallelTimer);
            for (const waiter of parallelWaiters) waiter();
            parallelWaiters.length = 0;
            return;
          }
          parallelTimer = setTimeout(
            () => reject(new Error("同波任务没有并行：等待 1 秒只到了一条")),
            1_000,
          );
        });
      }
      if (marker === "SERIAL_A" || marker === "SERIAL_B") await sleep(20);
      if (marker === "LONG") text = "甲".repeat(20_500);
      events.push({ phase: "end", marker, at: Date.now() });
      return finishStream(text);
    } finally {
      active -= 1;
      if (marker === "SERIAL_A" || marker === "SERIAL_B") groupActive -= 1;
    }
  },
});
globalThis.__P22_MOCK_MODEL__ = mockModel;

// —— 假 AgentDeps：只实现 WorkflowService 真正用到的部分 ——
const jobs = new Map([
  ["job_p22_000000000001", { id: "job_p22_000000000001", title: "前端工程师" }],
  ["job_p22_000000000002", { id: "job_p22_000000000002", title: "后端工程师" }],
]);

function makeDeps(paths) {
  const noop = () => {};
  return {
    workspaceId: paths.id,
    isActiveWorkspace: () => true,
    isConversationRunning: () => false,
    models: {
      // 真实工作流经 model-provider 组装模型；本冒烟把该模块换成 mock，这里只要给候选。
      resolveSubagentChain: async () => [{ maxOutputTokens: 32_000 }],
      resolveActive: async () => null,
      get: () => null,
    },
    modelSessions: { chainFor: async () => [], commit: noop },
    conversations: { get: () => ({ messages: [], summarizedFrom: 0, summary: null }) },
    resumes: { list: () => ({ items: [], currentId: null }), listTailoredNames: () => [] },
    memory: { read: () => "", listWorklogs: () => [], readWorklog: () => "" },
    companies: { list: () => [], get: () => null },
    jobs: { list: () => [], get: (id) => jobs.get(id) ?? null },
    jobSearch: { get: () => null },
    pipeline: {},
    interviews: { list: () => [], get: () => null },
    tasks: {},
    notify: {},
    browser: {
      isEnabled: () => false,
      closeTaskSpace: noop,
      endTask: noop,
      currentHostFor: () => "",
      status: () => ({ running: false, key: null }),
    },
    browserSettings: { isAutoApprove: () => false, ensurePlaybooks: () => "" },
    logsDir: () => paths.logs,
    uploadDir: () => paths.uploads,
    exportsDir: () => paths.cache,
    resolveAttachment: () => "",
    workflow: {},
    inbox: {},
    preferences: {},
  };
}

let service = null;
function newService(paths, hooks = {}, timeouts = {}) {
  service = new WorkflowService(makeDeps(paths), paths, () => {}, hooks, null, timeouts);
  return service;
}

const task = (id, agent, title, marker, extra = {}) => ({
  id,
  agent,
  title,
  instruction: `[P22:${marker}] ${title}：只返回摘要。`,
  ...extra,
});

const runResult = (result) => Object.fromEntries(result.tasks.map((item) => [item.id, item]));

try {
  const paths = workspacePaths(tmpRoot, "ws_p2200000000");
  ensureWorkspaceDirs(paths);

  // —— 1. 图校验 ————————————————————————————————————————————————
  const wf = newService(paths);
  const valid = (id = "a") => task(id, "resume", `任务 ${id}`, id.toUpperCase());

  await acheck("重复任务 id 被拒绝", async () => {
    await assert.rejects(
      wf.runWorkflow({ key: "agent#p22-graph", title: "重复", tasks: [valid("a"), valid("a")] }),
      /任务 id 重复：a/,
    );
  });
  await acheck("依赖不存在的任务被拒绝", async () => {
    await assert.rejects(
      wf.runWorkflow({
        key: "agent#p22-graph",
        title: "缺依赖",
        tasks: [valid("a"), { ...valid("b"), dependsOn: ["ghost"] }],
      }),
      /依赖了不存在的任务：ghost/,
    );
  });
  await acheck("任务依赖自己被拒绝", async () => {
    await assert.rejects(
      wf.runWorkflow({
        key: "agent#p22-graph",
        title: "自依赖",
        tasks: [valid("a"), { ...valid("b"), dependsOn: ["b"] }],
      }),
      /不能依赖自己/,
    );
  });
  await acheck("依赖成环被拒绝，报错带环上 id", async () => {
    await assert.rejects(
      wf.runWorkflow({
        key: "agent#p22-graph",
        title: "成环",
        tasks: [
          { ...valid("a"), dependsOn: ["b"] },
          { ...valid("b"), dependsOn: ["a"] },
          valid("c"),
        ],
      }),
      (error) => {
        assert.match(error.message, /有环/);
        assert.match(error.message, /\ba\b/);
        assert.match(error.message, /\bb\b/);
        return true;
      },
    );
  });
  await acheck("任务数少于 2 被拒绝", async () => {
    await assert.rejects(
      wf.runWorkflow({ key: "agent#p22-graph", title: "单个", tasks: [valid("a")] }),
      /只有一个任务时不要建工作流/,
    );
  });
  await acheck(`任务数超过 ${MAX_WORKFLOW_TASKS} 被拒绝`, async () => {
    const tasks = Array.from({ length: MAX_WORKFLOW_TASKS + 1 }, (_, index) =>
      valid(`t${index + 1}`),
    );
    await assert.rejects(
      wf.runWorkflow({ key: "agent#p22-graph", title: "超量", tasks }),
      new RegExp(`一次最多派发 ${MAX_WORKFLOW_TASKS} 个任务`),
    );
  });
  await acheck("任务 id 字符非法被拒绝", async () => {
    await assert.rejects(
      wf.runWorkflow({
        key: "agent#p22-graph",
        title: "坏 id",
        tasks: [valid("a"), { ...valid("bad id"), id: "bad id" }],
      }),
      /任务 id 不合法/,
    );
  });
  await acheck("title 为空被拒绝", async () => {
    await assert.rejects(
      wf.runWorkflow({
        key: "agent#p22-graph",
        title: "空标题",
        tasks: [valid("a"), { ...valid("b"), title: "  " }],
      }),
      /缺少标题/,
    );
  });
  await acheck("instruction 为空被拒绝", async () => {
    await assert.rejects(
      wf.runWorkflow({
        key: "agent#p22-graph",
        title: "空说明",
        tasks: [valid("a"), { ...valid("b"), instruction: "" }],
      }),
      /缺少说明/,
    );
  });

  // —— 2. 角色契约 ——————————————————————————————————————————————
  await acheck("job 缺 targetId 被拒绝", async () => {
    await assert.rejects(
      wf.runSubagent({
        key: "agent#p22-role",
        agent: "job",
        title: "岗位任务",
        instruction: "做点事",
      }),
      /job 角色的子任务必须指定 targetId/,
    );
  });
  await acheck("job 的 targetId 不存在被拒绝", async () => {
    await assert.rejects(
      wf.runSubagent({
        key: "agent#p22-role",
        agent: "job",
        title: "岗位任务",
        instruction: "做点事",
        targetId: "job_missing00000000",
      }),
      /岗位不存在/,
    );
  });
  await acheck("非 job 角色带 targetId 被拒绝", async () => {
    await assert.rejects(
      wf.runSubagent({
        key: "agent#p22-role",
        agent: "resume",
        title: "简历任务",
        instruction: "做点事",
        targetId: jobs.keys().next().value,
      }),
      /不接受 targetId/,
    );
  });

  // —— 3. 波次调度 ——————————————————————————————————————————————
  await acheck("三层依赖按 0 → 1 → 2 层推进", async () => {
    events.length = 0;
    const result = await newService(paths).runWorkflow({
      key: "agent#p22-waves",
      title: "三层依赖",
      tasks: [
        task("a", "resume", "第一层", "ORDER_A"),
        task("b", "jobs", "第二层", "ORDER_B", { dependsOn: ["a"] }),
        task("c", "companies", "第三层", "ORDER_C", { dependsOn: ["b"] }),
      ],
    });
    assert.equal(result.status, "done");
    const starts = events.filter((event) => event.phase === "start").map((event) => event.marker);
    assert.deepEqual(starts, ["ORDER_A", "ORDER_B", "ORDER_C"]);
    const index = (marker, phase) =>
      events.findIndex((event) => event.marker === marker && event.phase === phase);
    assert.ok(index("ORDER_A", "end") <= index("ORDER_B", "start"), "A 完成前 B 不应开始");
    assert.ok(index("ORDER_B", "end") <= index("ORDER_C", "start"), "B 完成前 C 不应开始");
  });

  await acheck("同波无依赖任务并行执行", async () => {
    events.length = 0;
    maxActive = 0;
    const result = await newService(paths).runWorkflow({
      key: "agent#p22-parallel",
      title: "并行",
      tasks: [
        task("a", "resume", "并行一", "PARALLEL_A"),
        task("b", "companies", "并行二", "PARALLEL_B"),
      ],
    });
    assert.equal(result.status, "done");
    assert.ok(maxActive >= 2, `应观测到两个任务同时在跑，实际并发 ${maxActive}`);
  });

  await acheck("同波同角色同对象串行执行", async () => {
    events.length = 0;
    groupActive = 0;
    serialViolation = null;
    maxActive = 0;
    const result = await newService(paths).runWorkflow({
      key: "agent#p22-serial",
      title: "同角色串行",
      tasks: [
        task("a", "job", "串行一", "SERIAL_A", {
          targetId: "job_p22_000000000001",
        }),
        task("b", "job", "串行二", "SERIAL_B", {
          targetId: "job_p22_000000000001",
        }),
      ],
    });
    assert.equal(result.status, "done");
    assert.equal(serialViolation, null, "同角色同对象的两个任务不应并发");
    assert.equal(maxActive, 1, `同组应串行，实际最大并发 ${maxActive}`);
    const starts = events.filter((event) => event.phase === "start").map((event) => event.marker);
    assert.deepEqual(starts, ["SERIAL_A", "SERIAL_B"]);
  });

  // —— 4. 跳过传播 ——————————————————————————————————————————————
  await acheck("前置失败 → 分支 blocked 带原因，独立分支仍跑完，整体 failed", async () => {
    events.length = 0;
    const result = await newService(paths).runWorkflow({
      key: "agent#p22-skip",
      title: "跳过传播",
      tasks: [
        task("fail", "job", "会失败", "FAIL", { targetId: "job_missing00000000" }),
        task("blocked", "jobs", "等失败", "ORDER_A", { dependsOn: ["fail"] }),
        task("side", "companies", "独立分支", "SIDE"),
      ],
    });
    assert.equal(result.status, "failed");
    const byId = runResult(result);
    assert.equal(byId.fail.status, "failed");
    assert.match(byId.fail.error, /岗位不存在/);
    assert.equal(byId.blocked.status, "blocked");
    assert.match(byId.blocked.error, /前置任务没有完成/);
    assert.equal(byId.side.status, "done");
    assert.ok(events.some((event) => event.marker === "SIDE" && event.phase === "end"));
  });

  // —— 5. 整体状态 ——————————————————————————————————————————————
  await acheck("全部任务完成 → 整体 done", async () => {
    const result = await newService(paths).runWorkflow({
      key: "agent#p22-done",
      title: "全部完成",
      tasks: [
        task("a", "resume", "完成一", "DONE_A"),
        task("b", "companies", "完成二", "DONE_B"),
      ],
    });
    assert.equal(result.status, "done");
    assert.ok(result.tasks.every((item) => item.status === "done"));
  });

  // —— 5b. 时间预算 ——————————————————————————————————————————————
  await acheck("单任务超时 → 任务 failed 带原因、依赖任务 blocked、整体 failed", async () => {
    events.length = 0;
    const timeoutService = newService(
      paths,
      {},
      { taskTimeoutMs: { resume: 300 }, workflowBudgetMs: 60_000 },
    );
    const result = await withKeepAlive(
      timeoutService.runWorkflow({
        key: "agent#p22-task-timeout",
        title: "单任务超时",
        tasks: [
          task("a", "resume", "会超时", "HANG"),
          task("b", "jobs", "等超时", "ORDER_A", { dependsOn: ["a"] }),
          task("c", "companies", "独立分支", "SIDE"),
        ],
      }),
      5_000,
      "单任务超时用例",
    );
    assert.equal(result.status, "failed");
    const byId = runResult(result);
    assert.equal(byId.a.status, "failed");
    assert.match(byId.a.error, /任务超时（300 毫秒）/);
    assert.equal(byId.b.status, "blocked");
    assert.match(byId.b.error, /前置任务没有完成/);
    assert.equal(byId.c.status, "done", "独立分支不应被超时任务拖累");
    assert.equal(timeoutService.hasActive(), false, "超时收尾后不应残留活动");
    assert.ok(
      !events.some((event) => event.marker === "ORDER_A" && event.phase === "start"),
      "依赖超时任务的后续任务不应开始",
    );
  });

  await acheck("整条工作流预算耗尽 → 在跑任务停下、pending blocked、整体 failed", async () => {
    events.length = 0;
    const budgetService = newService(
      paths,
      {},
      { taskTimeoutMs: { resume: 300_000, companies: 300_000 }, workflowBudgetMs: 500 },
    );
    const result = await withKeepAlive(
      budgetService.runWorkflow({
        key: "agent#p22-workflow-budget",
        title: "整条预算",
        tasks: [
          task("a", "resume", "在跑一", "HANG"),
          task("b", "companies", "在跑二", "HANG"),
          task("c", "jobs", "还没轮到", "ORDER_A", { dependsOn: ["a"] }),
        ],
      }),
      5_000,
      "整条预算用例",
    );
    assert.equal(result.status, "failed");
    const byId = runResult(result);
    assert.equal(byId.a.status, "failed");
    assert.match(byId.a.error, /工作流超出 500 毫秒总预算/);
    assert.equal(byId.b.status, "failed");
    assert.match(byId.b.error, /工作流超出 500 毫秒总预算/);
    assert.equal(byId.c.status, "blocked");
    assert.match(byId.c.error, /工作流超出 500 毫秒总预算.*任务未执行/);
    assert.equal(budgetService.hasActive(), false, "预算耗尽收尾后不应残留活动");
    assert.ok(
      !events.some((event) => event.marker === "ORDER_A" && event.phase === "start"),
      "预算耗尽后 pending 任务不应开始",
    );
  });

  // —— 6. 同一对话并发 ——————————————————————————————————————————
  // 代码现状：同一条对话的第二条工作流自动排队（doc 的 User Story 21），不 reject。
  await acheck("同一对话前一条未结束时第二次 runWorkflow 排队，不并发执行", async () => {
    events.length = 0;
    slowWaiters.length = 0;
    const key = "agent#p22-queue";
    const queueService = newService(paths);
    const first = queueService.runWorkflow({
      key,
      title: "第一条",
      tasks: [task("a", "resume", "慢任务", "SLOW"), task("b", "resume", "快任务", "ORDER_A")],
    });
    const deadline = Date.now() + 3_000;
    while (!events.some((event) => event.marker === "SLOW" && event.phase === "start")) {
      if (Date.now() > deadline) throw new Error("等待第一条工作流启动超时");
      await sleep(20);
    }
    let secondSettled = false;
    const second = queueService
      .runWorkflow({
        key,
        title: "第二条",
        tasks: [task("c", "companies", "排队的任务一", "QUEUE2"), task("d", "companies", "排队的任务二", "QUEUE3")],
      })
      .then((result) => {
        secondSettled = true;
        return result;
      });
    await sleep(100);
    assert.equal(secondSettled, false, "第二条不应在第一条结束前完成");
    assert.ok(
      !events.some((event) => event.marker === "QUEUE2"),
      "第二条的模型调用不应在第一条结束前发生",
    );
    for (const release of slowWaiters) release();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    assert.equal(firstResult.status, "done");
    assert.equal(secondResult.status, "done");
    const slowIndex = events.findIndex(
      (event) => event.marker === "SLOW" && event.phase === "start",
    );
    const queueIndex = events.findIndex(
      (event) => event.marker === "QUEUE2" && event.phase === "start",
    );
    assert.ok(slowIndex >= 0 && queueIndex > slowIndex, "第二条应在第一条之后才开始");
  });

  // —— 7. 单 agent 不建工作流 ————————————————————————————————————
  await acheck("runSubagent 之后 get(key) 仍是 null", async () => {
    const key = "agent#p22-single";
    const singleService = newService(paths);
    const result = await singleService.runSubagent({
      key,
      agent: "companies",
      title: "单任务",
      instruction: "[P22:SIDE] 单任务调研",
    });
    assert.equal(result.status, "done");
    assert.equal(singleService.get(key), null);
    assert.ok(!fs.existsSync(path.join(paths.workflows, `${encodeURIComponent(key)}.json`)));
  });

  // —— 8. 落盘与复活 ————————————————————————————————————————————
  await acheck("落盘 0600，新实例能读回中文 / targetId / dependsOn", async () => {
    const key = "agent#p22-disk";
    const result = await newService(paths).runWorkflow({
      key,
      title: "落盘与复活：中文标题",
      tasks: [
        task("a", "job", "岗位定制：张三的简历", "DONE_A", {
          targetId: "job_p22_000000000001",
        }),
        task("b", "companies", "公司调研：示例科技", "DONE_B", { dependsOn: ["a"] }),
      ],
    });
    assert.equal(result.status, "done");
    const file = path.join(paths.workflows, `${encodeURIComponent(key)}.json`);
    assert.ok(fs.existsSync(file), "工作流快照应落盘");
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, "快照权限应为 0600");

    const revived = newService(paths).get(key);
    assert.ok(revived !== null, "新实例应能读回快照");
    assert.equal(revived.title, "落盘与复活：中文标题");
    const byId = Object.fromEntries(revived.tasks.map((item) => [item.id, item]));
    assert.equal(byId.a.targetId, "job_p22_000000000001");
    assert.deepEqual(byId.b.dependsOn, ["a"]);
    assert.equal(byId.a.title, "岗位定制：张三的简历");
    assert.equal(byId.b.title, "公司调研：示例科技");
  });

  // —— 9. 中断收尾 ——————————————————————————————————————————————
  await acheck("磁盘上的 running 快照被收成 failed + blocked 并回写", async () => {
    const key = "agent#p22-interrupted";
    await newService(paths).runWorkflow({
      key,
      title: "中断收尾",
      tasks: [task("a", "resume", "已完成", "DONE_A"), task("b", "resume", "中断", "DONE_B")],
    });
    const file = path.join(paths.workflows, `${encodeURIComponent(key)}.json`);
    const snapshot = JSON.parse(fs.readFileSync(file, "utf8"));
    snapshot.status = "running";
    snapshot.tasks[0].status = "done";
    snapshot.tasks[1].status = "running";
    fs.writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`);
    // 再加一条 pending：手工塞进快照，模拟「跑着的时候应用退出」。
    snapshot.tasks.push({
      ...snapshot.tasks[1],
      id: "c",
      title: "没来得及跑",
      status: "pending",
      startedAt: null,
      finishedAt: null,
    });
    fs.writeFileSync(file, `${JSON.stringify(snapshot, null, 2)}\n`);

    const revived = newService(paths).get(key);
    assert.ok(revived !== null);
    assert.equal(revived.status, "failed");
    const byId = Object.fromEntries(revived.tasks.map((item) => [item.id, item]));
    assert.equal(byId.a.status, "done");
    assert.equal(byId.b.status, "failed");
    assert.match(byId.b.error, /应用退出|工作区切换/);
    assert.equal(byId.c.status, "blocked");
    assert.match(byId.c.error, /工作流中断/);

    const onDisk = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(onDisk.status, "failed", "中断收尾应回写磁盘");
    assert.equal(onDisk.tasks.find((item) => item.id === "b").status, "failed");
    assert.equal(onDisk.tasks.find((item) => item.id === "c").status, "blocked");
  });

  // —— 10. 中止 ——————————————————————————————————————————————————
  await acheck("abortAll 后整体不是 done，结束后再调用不抛错", async () => {
    events.length = 0;
    const key = "agent#p22-abort";
    const running = newService(paths).runWorkflow({
      key,
      title: "中止",
      tasks: [task("a", "resume", "挂起一", "HANG"), task("b", "companies", "挂起二", "HANG")],
    });
    const deadline = Date.now() + 3_000;
    while (!events.some((event) => event.marker === "HANG" && event.phase === "start")) {
      if (Date.now() > deadline) throw new Error("等待挂起任务启动超时");
      await sleep(20);
    }
    service.abortAll();
    const result = await running;
    assert.notEqual(result.status, "done");
    assert.ok(result.tasks.every((item) => item.status !== "done"));
    assert.doesNotThrow(() => service.abortAll());
  });

  // —— 11. 切工作区 ——————————————————————————————————————————————
  await acheck("useWorkspace 后旧 key 为 null，旧工作流收尾不写进新工作区", async () => {
    events.length = 0;
    const pathsB = workspacePaths(tmpRoot, "ws_p22other000");
    ensureWorkspaceDirs(pathsB);
    const key = "agent#p22-switch";
    const oldService = newService(paths);
    const running = oldService.runWorkflow({
      key,
      title: "旧工作区任务",
      tasks: [task("a", "resume", "挂起一", "HANG"), task("b", "companies", "挂起二", "HANG")],
    });
    const deadline = Date.now() + 3_000;
    while (!events.some((event) => event.marker === "HANG" && event.phase === "start")) {
      if (Date.now() > deadline) throw new Error("等待挂起任务启动超时");
      await sleep(20);
    }
    oldService.useWorkspace(pathsB);
    await running;
    assert.equal(oldService.get(key), null, "切工作区后旧 key 应读不到");
    const newFile = path.join(pathsB.workflows, `${encodeURIComponent(key)}.json`);
    assert.ok(!fs.existsSync(newFile), "旧工作流的收尾提交不应写进新工作区");
  });

  // —— 12. 输出截断 ——————————————————————————————————————————————
  await acheck("子 Agent 超长文本的 summary 带截断标注", async () => {
    const singleService = newService(paths);
    const result = await singleService.runSubagent({
      key: "agent#p22-long",
      agent: "resume",
      title: "超长输出",
      instruction: "[P22:LONG] 返回一段超长文本",
    });
    assert.ok(result.summary.length < 20_500, "summary 应被截断");
    assert.ok(result.summary.endsWith("…（输出过长已截断）"), "summary 应带截断标注");
  });

  console.log(`\n全部通过（${passed} 项）`);
} finally {
  // mock 的等待器如果还有残留（断言失败提前退出），先把它们放掉，避免进程挂住。
  try {
    service?.abortAll();
  } catch {
    // 收尾失败不影响退出。
  }
  for (const release of slowWaiters) release();
  if (parallelTimer !== null) clearTimeout(parallelTimer);
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
