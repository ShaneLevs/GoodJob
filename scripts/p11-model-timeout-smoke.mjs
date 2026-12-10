/**
 * 单次 AI 调用超时中间件冒烟（jiti 直跑 src/main TS，不启动 Electron、不连真模型）。
 *
 * 覆盖：
 * 1. 一次 `doStream` 卡住超过预算 → 用新的连接重试并成功；
 * 2. 重试用尽 → 抛出可读的 AiCallTimeoutError；
 * 3. 用户主动中止（外层 abortSignal）不触发重试。
 *
 * 运行：node scripts/p11-model-timeout-smoke.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: { "@shared": path.join(here, "..", "src", "shared") },
});

const { withCallTimeout, AiCallTimeoutError } = await jiti.import(
  "../src/main/agent/model-timeout.ts",
);

// 中间件的超时定时器是 unref 的（不阻止应用退出）；脚本本身需要一根句柄
// 留在事件循环里，否则 Node 会在计时器触发前直接退出。
const keepAlive = setInterval(() => {}, 1_000);

let passed = 0;
const ok = (name) => {
  passed += 1;
  console.log(`  ✓ ${name}`);
};

/** 卡住直到 abortSignal 触发的 doStream / doGenerate。 */
function hangUntilAbort(abortSignal) {
  return new Promise((_, reject) => {
    abortSignal.addEventListener("abort", () => reject(abortSignal.reason), { once: true });
  });
}

function mockModel(doStream, doGenerate = async () => {
  throw new Error("doGenerate 未实现");
}) {
  return {
    specificationVersion: "v4",
    provider: "mock",
    modelId: "mock-1",
    supportedUrls: {},
    doStream,
    doGenerate,
  };
}

function finishStream(parts = []) {
  return new ReadableStream({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      controller.enqueue({
        type: "finish",
        finishReason: { unified: "stop", raw: undefined },
        usage: {},
      });
      controller.close();
    },
  });
}

/** 已经连上（先吐 stream-start），但正文一直不来，直到 abortSignal 触发。 */
function hangAfterStartStream(abortSignal) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue({ type: "stream-start", warnings: [] });
    },
    async pull() {
      await hangUntilAbort(abortSignal);
    },
  });
}

console.log("单次 AI 调用超时中间件冒烟");

// —— 1. 超时后用新连接重试成功 ___________________________________________
{
  let calls = 0;
  const model = mockModel(async ({ abortSignal }) => {
    calls += 1;
    if (calls === 1) await hangUntilAbort(abortSignal);
    return { stream: finishStream() };
  });

  const wrapped = withCallTimeout(model, undefined, {
    timeoutMs: 40,
    maxRetries: 2,
    retryDelayMs: 0,
  });
  const result = await wrapped.doStream({ prompt: [] });
  const first = await result.stream.getReader().read();
  assert.equal(first.value.type, "finish");
  assert.equal(calls, 2);
  ok("流式调用卡住 → 新连接重试成功（第一次 + 重试 = 2 次）");
}

// —— 1b. 已连上但正文不来：缓冲 start 标记后安全重试 _______________________
{
  let calls = 0;
  const model = mockModel(async ({ abortSignal }) => {
    calls += 1;
    if (calls === 1) return { stream: hangAfterStartStream(abortSignal) };
    return {
      stream: finishStream([
        { type: "stream-start", warnings: [] },
        { type: "text-delta", id: "t1", delta: "你好" },
      ]),
    };
  });

  const wrapped = withCallTimeout(model, undefined, {
    timeoutMs: 40,
    maxRetries: 2,
    retryDelayMs: 0,
  });
  const result = await wrapped.doStream({ prompt: [] });
  const parts = [];
  for await (const part of result.stream) parts.push(part.type);
  assert.deepEqual(parts, ["stream-start", "text-delta", "finish"]);
  assert.equal(calls, 2);
  ok("连上后 15 分钟没正文 → 缓冲 start 标记、换连接重试，不重复正文");
}

// —— 2. 重试用尽 → 可读的超时错误 ________________________________________
{
  let calls = 0;
  const model = mockModel(async ({ abortSignal }) => {
    calls += 1;
    await hangUntilAbort(abortSignal);
  });
  const wrapped = withCallTimeout(model, undefined, {
    timeoutMs: 25,
    maxRetries: 1,
    retryDelayMs: 0,
  });
  await assert.rejects(
    () => wrapped.doStream({ prompt: [] }),
    (error) => {
      assert.ok(error instanceof AiCallTimeoutError);
      assert.match(error.message, /单次 AI 调用超过/);
      return true;
    },
  );
  assert.equal(calls, 2);
  ok("重试用尽后抛出 AiCallTimeoutError（1 次 + 1 次重试）");
}

// —— 3. 用户主动中止不重试 _______________________________________________
{
  let calls = 0;
  const model = mockModel(async ({ abortSignal }) => {
    calls += 1;
    await hangUntilAbort(abortSignal);
  });
  const wrapped = withCallTimeout(model, undefined, {
    timeoutMs: 5_000,
    maxRetries: 3,
    retryDelayMs: 0,
  });
  const outer = new AbortController();
  setTimeout(() => outer.abort(new Error("用户停止")), 20);
  await assert.rejects(
    () => wrapped.doStream({ prompt: [], abortSignal: outer.signal }),
    (error) => {
      assert.match(String(error?.message ?? error), /用户停止/);
      return true;
    },
  );
  assert.equal(calls, 1);
  ok("外层 abortSignal 中止时不重试（用户停止优先）");
}

clearInterval(keepAlive);
console.log(`\n全部通过（${passed} 项）`);
