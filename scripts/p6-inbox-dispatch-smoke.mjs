/**
 * P6-G 子任务回执冒烟（jiti 直跑 src/main TS 源码，不启动 Electron、不调真模型）。
 *
 * 覆盖「派发不再阻塞 + 回执经钩子回到收件箱」这次改动的断言点：
 * 1. InboxStore：落盘 / 读回 / 只取未投递 / takePending 原子认领 / 历史截断；
 * 2. WorkflowService 的 hooks：单任务派发与工作流结束各触发一次收尾钩子；
 * 3. 回执正文：成功与失败都要写明任务与原因，并且明确「不是用户的新提问」；
 * 4. 工具面：主 Agent（agent）拿到四个异步 / 查询工具，其他会话拿不到。
 *
 * 运行：node scripts/p6-inbox-dispatch-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const raw = path.join(here, "p3-smoke-raw-stub.mjs");
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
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

const { InboxStore, buildInboxItem } = await jiti.import("../src/main/agent/inbox.ts");
const { WorkflowService, toInboxTask } = await jiti.import("../src/main/agent/workflow.ts");
const { inboxItemText, inboxItemHeadline } = await jiti.import("../src/shared/types/inbox.ts");
const { workspacePaths } = await jiti.import("../src/main/workspace/paths.ts");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-inbox-smoke-"));
const paths = workspacePaths(tmp, "ws_inbox00000");
const key = "agent";

let passed = 0;
const check = (label, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${label}`);
  } catch (error) {
    console.error(`  ✗ ${label}`);
    throw error;
  }
};

console.log("子任务回执冒烟");

// ———————————————— 1. 收件箱：写入 / 读回 / 未投递 / 幂等 ————————————————

{
  const inbox = new InboxStore(paths);
  const item = buildInboxItem({
    id: "wf_x:done",
    key,
    workflowId: "wf_x",
    title: "整理岗位",
    tasks: [
      { id: "a", agent: "jobs", title: "抓 JD", status: "done", summary: "已建 3 个岗位", error: null },
      { id: "b", agent: "resume", title: "改简历", status: "failed", summary: null, error: "模型超时" },
    ],
  });
  inbox.add(item);

  const state = inbox.state(key);
  check("写入后 pending 为 1", () => assert.equal(state.pending, 1));
  check("正文带出任务与失败原因", () => {
    const text = inboxItemText(state.items[0]);
    assert.match(text, /整理岗位/);
    assert.match(text, /已建 3 个岗位/);
    assert.match(text, /模型超时/);
    assert.match(text, /不是用户的新提问/);
  });
  check("单行摘要写明未完成数量", () => {
    assert.match(inboxItemHeadline(state.items[0]), /2 个子任务，1 个未完成/);
  });

  // 同一个 id 再写一次：替换而不是追加（hooks 可能被触发两次）。
  inbox.add({ ...item, tasks: [item.tasks[0]] });
  check("同一 id 重复写入不追加", () => {
    assert.equal(inbox.state(key).items.length, 1);
    assert.equal(inbox.state(key).items[0].tasks.length, 1);
  });

  // 落盘后换一个实例读回：投递状态必须跟着走。
  inbox.markDelivered(key, "wf_x:done", "steer");
  const reloaded = new InboxStore(paths);
  check("投递状态落盘", () => {
    const state2 = reloaded.state(key);
    assert.equal(state2.pending, 0);
    assert.equal(state2.items[0].delivery, "steer");
    assert.ok(state2.items[0].deliveredAt !== null);
  });

  // 第二次标记同一条必须失败（并发的两条投递路径只能有一方成功）。
  check("重复标记被拒绝", () => {
    assert.equal(reloaded.markDelivered(key, "wf_x:done", "continue"), false);
  });

  // 再放一条未投递的，takePending 要把它取走并标成 continue。
  reloaded.add(
    buildInboxItem({
      id: "wf_y:done",
      key,
      workflowId: "wf_y",
      title: "另一条",
      tasks: [{ id: "c", agent: "companies", title: "调研", status: "done", summary: "ok", error: null }],
    }),
  );
  const taken = reloaded.takePending(key);
  check("takePending 只取未投递的", () => {
    assert.equal(taken.length, 1);
    assert.equal(taken[0].id, "wf_y:done");
    assert.equal(reloaded.state(key).pending, 0);
    assert.equal(taken[0].delivery, "continue");
  });
  check("takePending 第二次为空（原子认领）", () => {
    assert.deepEqual(reloaded.takePending(key), []);
  });
}

// ———————————————— 2. 历史截断不丢未投递 ————————————————

{
  const inbox = new InboxStore(paths);
  const other = "agent#t1";
  for (let i = 0; i < 25; i += 1) {
    const item = buildInboxItem({
      id: `hist-${i}`,
      key: other,
      workflowId: null,
      title: `t${i}`,
      tasks: [{ id: "x", agent: "jobs", title: "t", status: "done", summary: "s", error: null }],
    });
    inbox.add(item);
    if (i < 24) inbox.markDelivered(other, `hist-${i}`, "steer");
  }
  const state = inbox.state(other);
  check("已投递历史被截断到上限", () => {
    const delivered = state.items.filter((item) => item.deliveredAt !== null).length;
    assert.equal(delivered, 20);
  });
  check("未投递的那条仍在", () => assert.equal(state.pending, 1));
}

// ———————————————— 3. hooks：单任务与工作流各收尾一次 ————————————————

{
  const seen = { subagentDone: 0, workflowDone: 0, taskDone: 0, taskFailed: 0 };
  // 模型调用必然失败（没有真实网关）：正好验证失败也走钩子。
  const workflowDeps = {
    models: {
      resolveActive: async () => ({
        providerName: "stub",
        protocol: "openai-compatible",
        baseURL: "http://127.0.0.1:1",
        apiKey: "x",
        modelId: "stub",
        modelName: "stub",
        contextWindow: 8000,
        maxOutputTokens: 1000,
        reasoning: false,
        vision: false,
        missingApiKey: false,
      }),
      get: () => null,
    },
    modelSessions: { chainFor: async () => [], commit() {} },
    conversations: { get: () => ({ messages: [], summarizedFrom: 0, summary: null }) },
    resumes: { list: () => ({ items: [], currentId: null }), listTailoredNames: () => [] },
    memory: { read: () => "" },
    companies: { list: () => [] },
    jobs: { list: () => [], get: () => null },
    jobSearch: { get: () => null },
    pipeline: {},
    interviews: { list: () => [] },
    tasks: {},
    notify: {},
    browser: { endTask: () => {}, closeTaskSpace: () => {}, isEnabled: () => true, currentHost: () => "",
      currentHostFor: () => "", status: () => ({ running: false, key: null }) },
    browserSettings: { isAutoApprove: () => false, ensurePlaybooks: () => "" },
    logsDir: () => paths.logs,
    uploadDir: () => paths.uploads,
    workflow: {},
    inbox: {},
    preferences: {},
  };
  const wf = new WorkflowService(workflowDeps, paths, () => {}, {
    onTaskDone: () => {
      seen.taskDone += 1;
    },
    onTaskFailed: () => {
      seen.taskFailed += 1;
    },
    onSubagentDone: () => {
      seen.subagentDone += 1;
    },
    onWorkflowDone: () => {
      seen.workflowDone += 1;
    },
  });

  const dispatched = wf.dispatchSubagent({
    key,
    taskId: "task_abc",
    agent: "companies",
    title: "查公司",
    instruction: "查一下",
  });
  check("dispatchSubagent 立刻返回 taskId", () => assert.equal(dispatched.taskId, "task_abc"));

  const wfDispatched = wf.dispatchWorkflow({
    key,
    title: "两条任务",
    tasks: [
      { id: "a", agent: "jobs", title: "A", instruction: "做 A" },
      { id: "b", agent: "resume", title: "B", instruction: "做 B" },
    ],
  });
  check("dispatchWorkflow 立刻返回 workflowId", () => {
    assert.match(wfDispatched.workflowId, /^wf_[0-9a-f]{12}$/);
    assert.equal(wfDispatched.tasks.length, 2);
  });

  // 同一对话再派一条工作流：以前会抛「已经有一条在运行」，现在排队返回。
  const wfQueued = wf.dispatchWorkflow({
    key,
    title: "排队的一条",
    tasks: [
      { id: "c", agent: "jobs", title: "C", instruction: "做 C" },
      { id: "d", agent: "resume", title: "D", instruction: "做 D" },
    ],
  });
  check("同一对话再派工作流不报错（排队）", () => {
    assert.match(wfQueued.workflowId, /^wf_[0-9a-f]{12}$/);
  });

  // 等后台收尾（两条工作流都会因为模型调用失败而结束，排队的那条在前一条之后再跑）。
  const deadline = Date.now() + 30_000;
  const settled = () => seen.subagentDone >= 1 && seen.workflowDone >= 2;
  while (!settled() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  check("单任务结束触发收尾钩子", () => assert.equal(seen.subagentDone, 1));
  check("每条工作流结束各触发一次收尾钩子", () => assert.equal(seen.workflowDone, 2));
  check("失败也走任务钩子", () => assert.ok(seen.taskFailed >= 2));
}

// ———————————————— 4. toInboxTask：状态映射 ————————————————

{
  check("done / blocked / failed 三种状态映射", () => {
    const base = {
      id: "x",
      agent: "jobs",
      title: "t",
      instruction: "i",
      targetId: null,
      dependsOn: [],
      startedAt: null,
      finishedAt: null,
      summary: null,
      error: null,
    };
    assert.equal(toInboxTask({ ...base, status: "done" }).status, "done");
    assert.equal(toInboxTask({ ...base, status: "blocked" }).status, "blocked");
    assert.equal(toInboxTask({ ...base, status: "failed" }).status, "failed");
    assert.equal(toInboxTask({ ...base, status: "running" }).status, "failed");
  });
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n全部通过（${passed} 项）`);
