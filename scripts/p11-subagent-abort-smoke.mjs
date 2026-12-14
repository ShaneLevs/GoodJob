/**
 * 手动终止子 Agent 冒烟（jiti 直跑 src/main TS，不启动 Electron）。
 *
 * 起一个只发 SSE 头、永远不返回正文的本地 HTTP 服务，让子 Agent 卡在模型请求上；
 * 然后调用 `WorkflowService.abortTask`，断言：
 * 1. 只终止指定任务，任务以 failed 收尾；
 * 2. 失败原因明确写着「用户手动终止」；
 * 3. `onSubagentDone` 照常触发（主 Agent 会收到回执）；
 * 4. 连接确实被中断（不是等 15 分钟超时）。
 *
 * 运行：node scripts/p11-subagent-abort-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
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

const { WorkflowService } = await jiti.import("../src/main/agent/workflow.ts");
const { DispatchBoard } = await jiti.import("../src/main/agent/dispatch-board.ts");
const { SUBAGENT_USER_CANCELED_REASON } = await jiti.import("../src/shared/types/workflow.ts");
const { workspacePaths } = await jiti.import("../src/main/workspace/paths.ts");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-abort-smoke-"));
const paths = workspacePaths(tmp, "ws_abort00000");
const key = "agent";
const taskId = "task_abort_1";

let passed = 0;
const check = (label, fn) => {
  fn();
  passed += 1;
  console.log(`  ✓ ${label}`);
};

// 只回 SSE 头、永不发正文：模拟「中转站连上了但不吐数据」。
let connectionClosed = false;
let requestSeen = false;
const markClosed = () => {
  connectionClosed = true;
};
const server = http.createServer((req, res) => {
  requestSeen = true;
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  res.write(": keep-alive\n\n");
  res.on("close", markClosed);
  res.socket?.on("close", markClosed);
  req.on("aborted", markClosed);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;

try {
  let subagentDone;
  const finished = new Promise((resolve) => {
    subagentDone = resolve;
  });
  const deps = {
    models: {
      resolveActive: async () => ({
        providerName: "stub",
        protocol: "openai-compatible",
        baseURL: `http://127.0.0.1:${port}/v1`,
        apiKey: "x",
        modelId: "stub",
        modelName: "stub",
        contextWindow: 8000,
        maxOutputTokens: 1000,
        reasoning: false,
        vision: false,
        missingApiKey: false,
      }),
      // 子 Agent 的模型链：这里返回空，让 requireModelChain 回落到 resolveActive。
      // （模型装配改成「子 Agent 独立默认」后，这个假 deps 少了它会在发请求前就报错，
      // 断言「连接被中止」就永远测不到真正的中止路径。）
      resolveSubagentChain: async () => [],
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
    browser: {
      endTask: () => {},
      closeTaskSpace: () => {},
      isEnabled: () => true,
      currentHost: () => "",
      currentHostFor: () => "",
      status: () => ({ running: false, key: null }),
    },
    browserSettings: { isAutoApprove: () => false, ensurePlaybooks: () => "" },
    logsDir: () => paths.logs,
    uploadDir: () => paths.uploads,
    workflow: {},
    inbox: {},
    preferences: {},
  };
  const board = new DispatchBoard(() => {});
  const wf = new WorkflowService(
    deps,
    paths,
    () => {},
    {
      onSubagentDone: ({ task }) => subagentDone(task),
    },
    board,
  );

  wf.dispatchSubagent({
    key,
    taskId,
    agent: "companies",
    title: "查公司",
    instruction: "查一下",
  });

  // 轮询到「控制器已登记 + 请求已经到服务端」再中止：控制器登记早于真正发请求，
  // 太早中止会让请求根本没建立（连接自然也不会被断），断言就失去意义。
  let aborted = false;
  const abortDeadline = Date.now() + 10_000;
  while (!aborted && Date.now() < abortDeadline) {
    if (!requestSeen) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      continue;
    }
    aborted = wf.abortTask(key, taskId, taskId);
    if (!aborted) await new Promise((resolve) => setTimeout(resolve, 50));
  }
  check("任务进入运行中并命中指定任务", () => assert.equal(aborted, true));

  const task = await Promise.race([
    finished,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error("等待子任务收尾超时")), 10_000),
    ),
  ]);
  check("任务以失败收尾", () => assert.equal(task.status, "failed"));
  check("失败原因标明用户手动终止", () =>
    assert.match(task.error, new RegExp(SUBAGENT_USER_CANCELED_REASON.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))),
  );
  check("回执钩子照常触发（主 Agent 会收到消息）", () => assert.ok(task.title === "查公司"));
  // 连接关闭是异步的：任务失败之后给 socket 一点时间收尾。
  const closeDeadline = Date.now() + 2_000;
  while (!connectionClosed && Date.now() < closeDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  check("HTTP 连接被中止（没有等 15 分钟超时）", () => assert.equal(connectionClosed, true));
} finally {
  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n全部通过（${passed} 项）`);
