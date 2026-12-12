/**
 * 模型自动切换冒烟（jiti 直跑 main TS，不启动 Electron、不连真模型）。
 *
 * 覆盖 docs/plan/model-fallback.md 的测试计划：
 * 1. 第一个模型 401 → 第二个成功；defaultModel 没被改写；
 * 2. 所有候选都失败 → 聚合错误包含每个候选的原因；
 * 3. 用户主动中止 → 不切换、只调用一次；
 * 4. 流式失败在 stream-start 之后、正文之前 → 丢弃缓冲、切第二个成功；
 * 5. 流式已经出 text-delta 后失败 → 不重放，按失败结束；
 * 6. 带图片消息 → 非视觉候选被跳过；
 * 7. 推理模型切换到非推理模型 → 参数里去掉 reasoning；
 * 8. autoFallback: false → 只有起点一个候选；
 * 9. 候选链顺序 = resolveChain 的输入顺序；停用 / 缺 Key 被跳过；
 * 10. 子 Agent 与主 Agent 共享会话状态：切到 B 后主 Agent 下一次从 B 开始。
 *
 * 运行：node scripts/p13-model-fallback-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { APICallError } from "ai";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const { ModelsStore } = await jiti.import("../src/main/stores/models.ts");
const { rootPaths } = await jiti.import("../src/main/workspace/paths.ts");
const {
  ModelFallbackError,
  ModelSessionStore,
  adaptParams,
  isFallbackEligibleError,
  withModelFallback,
} = await jiti.import("../src/main/agent/model-fallback.ts");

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

function makeStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p13-"));
  return new ModelsStore(rootPaths(dir));
}

function model(id, extra = {}) {
  return {
    id,
    name: id,
    enabled: true,
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    vision: false,
    reasoning: false,
    toolCall: true,
    ...extra,
  };
}

function provider(id, models, extra = {}) {
  return {
    id,
    name: `供应商 ${id}`,
    protocol: "openai-chat",
    baseURL: "https://api.openai.com/v1",
    enabled: true,
    apiKey: "sk-test",
    models,
    ...extra,
  };
}

function targetOf(id, extra = {}) {
  return {
    providerId: `p-${id}`,
    providerName: `供应商 ${id}`,
    protocol: "openai-chat",
    baseURL: "http://127.0.0.1:1",
    apiKey: "k",
    missingApiKey: false,
    modelId: id,
    modelName: id,
    contextWindow: 200_000,
    maxOutputTokens: 1_000,
    reasoning: false,
    vision: false,
    compactionThreshold: 50,
    ...extra,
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

function mockModel({ generate, stream } = {}) {
  return {
    specificationVersion: "v4",
    provider: "mock",
    modelId: "mock",
    supportedUrls: {},
    doGenerate:
      generate ?? (async () => ({ content: [{ type: "text", text: "ok" }], finishReason: "stop" })),
    doStream:
      stream ??
      (async () => ({
        stream: finishStream([{ type: "text-delta", id: "t", delta: "ok" }]),
      })),
  };
}

function apiError(statusCode) {
  return new APICallError({
    message: `HTTP ${statusCode}`,
    url: "http://127.0.0.1:1/v1/chat/completions",
    requestBodyValues: {},
    statusCode,
  });
}

async function readAll(stream) {
  const reader = stream.getReader();
  const parts = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) return parts;
    parts.push(value);
  }
}

console.log("模型自动切换冒烟");

// ———————————————— 1 + 10. 401 切到 B / 会话状态共享 ————————————————
await acheck("401 → 切到 B；会话记 B；defaultModel 仍是 A", async () => {
  const models = makeStore();
  await models.save({
    providers: [
      provider("A", [model("a1")]),
      provider("B", [model("b1")]),
    ],
  });
  await models.selectDefault({ providerId: "A", modelId: "a1" });

  const sessions = new ModelSessionStore(models);
  const chain = await sessions.chainFor("agent#thread1");
  assert.deepEqual(
    chain.map((item) => item.modelId),
    ["a1", "b1"],
  );

  let commits = 0;
  const wrapper = withModelFallback(
    [
      { target: chain[0], model: mockModel({ generate: async () => { throw apiError(401); } }) },
      { target: chain[1], model: mockModel() },
    ],
    {
      onSuccess: (target) => {
        commits += 1;
        sessions.commit("agent#thread1", target);
      },
    },
  );
  const result = await wrapper.doGenerate({ prompt: [] });
  assert.equal(result.content[0].text, "ok");
  assert.equal(commits, 1);

  // 子 Agent 用同一个 originKey：切成功后会写回同一份会话状态。
  const after = await sessions.chainFor("agent#thread1");
  assert.equal(after[0].modelId, "b1", "下一次从 B 开始");
  const otherThread = await sessions.chainFor("agent#thread2");
  assert.equal(otherThread[0].modelId, "a1", "其他对话仍从默认 A 开始");

  const config = await models.toPublic();
  assert.deepEqual(config.defaultModel, { providerId: "A", modelId: "a1" });
});

// ———————————————— 2. 全部失败 → 聚合错误 ————————————————
await acheck("所有候选失败 → ModelFallbackError 带每家原因", async () => {
  const wrapper = withModelFallback([
    { target: targetOf("A"), model: mockModel({ generate: async () => { throw apiError(401); } }) },
    { target: targetOf("B"), model: mockModel({ generate: async () => { throw apiError(503); } }) },
  ]);
  await assert.rejects(
    () => wrapper.doGenerate({ prompt: [] }),
    (error) => {
      assert.equal(error instanceof ModelFallbackError, true);
      assert.equal(error.errors.length, 2);
      assert.match(error.message, /供应商 A/);
      assert.match(error.message, /供应商 B/);
      return true;
    },
  );
});

// ———————————————— 3. 用户主动中止 → 不切换 ————————————————
await acheck("用户中止 → 不切候选（第二个模型没被调用）", async () => {
  const controller = new AbortController();
  controller.abort();
  let secondCalls = 0;
  const wrapper = withModelFallback([
    { target: targetOf("A"), model: mockModel({ generate: async () => { throw apiError(401); } }) },
    {
      target: targetOf("B"),
      model: mockModel({
        generate: async () => {
          secondCalls += 1;
          return { content: [] };
        },
      }),
    },
  ]);
  await assert.rejects(() => wrapper.doGenerate({ prompt: [], abortSignal: controller.signal }));
  assert.equal(secondCalls, 0);
  assert.equal(isFallbackEligibleError(apiError(401), controller.signal), false);
});

// ———————————————— 4. 流式正文前失败 → 切 B ————————————————
await acheck("流式 stream-start 后失败 → 丢弃缓冲、切 B 成功", async () => {
  let switched = 0;
  const failing = mockModel({
    stream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: "stream-start", warnings: [] });
        },
        pull(controller) {
          controller.error(new Error("socket hang up"));
        },
      }),
    }),
  });
  const good = mockModel({
    stream: async () => ({
      stream: finishStream([
        { type: "stream-start", warnings: [] },
        { type: "text-delta", id: "t", delta: "来自 B" },
      ]),
    }),
  });
  const wrapper = withModelFallback(
    [
      { target: targetOf("A"), model: failing },
      { target: targetOf("B"), model: good },
    ],
    { onSwitch: () => { switched += 1; } },
  );
  const result = await wrapper.doStream({ prompt: [] });
  const parts = await readAll(result.stream);
  const types = parts.map((part) => part.type);
  assert.deepEqual(types, ["stream-start", "text-delta", "finish"]);
  assert.equal(parts[1].delta, "来自 B");
  assert.equal(switched, 1);
});

// ———————————————— 5. 出正文后失败 → 不重放 ————————————————
await acheck("流式已出 text-delta 后失败 → 不切 B、按失败结束", async () => {
  let count = 0;
  let secondCalls = 0;
  const wrapper = withModelFallback([
    {
      target: targetOf("A"),
      model: mockModel({
        stream: async () => ({
          stream: new ReadableStream({
            pull(controller) {
              count += 1;
              if (count === 1) {
                controller.enqueue({ type: "text-delta", id: "t", delta: "半句" });
              } else {
                controller.error(new Error("socket hang up"));
              }
            },
          }),
        }),
      }),
    },
    {
      target: targetOf("B"),
      model: mockModel({
        stream: async () => {
          secondCalls += 1;
          return { stream: finishStream() };
        },
      }),
    },
  ]);
  const result = await wrapper.doStream({ prompt: [] });
  const reader = result.stream.getReader();
  assert.equal((await reader.read()).value.type, "text-delta");
  await assert.rejects(() => reader.read());
  assert.equal(secondCalls, 0, "已经出正文就不能静默重放");
});

// ———————————————— 6 + 9. 候选链过滤与顺序 ————————————————
await acheck("候选链按数组顺序展开；停用 / 缺 Key / 非视觉被跳过", async () => {
  const models = makeStore();
  await models.save({
    providers: [
      provider("P1", [
        model("m1"),
        model("m2", { enabled: false }),
        model("m3", { toolCall: false }),
      ]),
      provider("P2", [model("m4", { vision: true })]),
      provider("P3", [model("m5")], { enabled: false }),
      provider("P4", [model("m6")], { apiKey: undefined }),
    ],
  });
  await models.selectDefault({ providerId: "P1", modelId: "m1" });

  const all = await models.resolveChain(null);
  assert.deepEqual(
    all.map((item) => item.modelId),
    ["m1", "m4"],
    "m2 停用、m3 显式不支持工具、m5 供应商停用、m6 缺 Key 都跳过",
  );

  const vision = await models.resolveChain(null, { needsVision: true });
  assert.deepEqual(vision.map((item) => item.modelId), ["m4"], "带图时只留视觉模型");

  const fromB = await models.resolveChain({ providerId: "P2", modelId: "m4" });
  assert.deepEqual(fromB.map((item) => item.modelId), ["m4", "m1"], "起点优先，再去重");
  assert.deepEqual(models.defaultSelection(), { providerId: "P1", modelId: "m1" });
});

// ———————————————— 7. 参数适配 ————————————————
check("非推理候选去掉 reasoning；maxOutputTokens 按候选收敛", () => {
  const params = { prompt: [], maxOutputTokens: 5_000, reasoning: "high" };
  const adapted = adaptParams(params, targetOf("A", { maxOutputTokens: 1_000, reasoning: false }));
  assert.equal(adapted.maxOutputTokens, 1_000);
  assert.equal("reasoning" in adapted, false);

  const reasoningTarget = targetOf("B", { maxOutputTokens: 8_000, reasoning: true });
  const kept = adaptParams(params, reasoningTarget);
  assert.equal(kept.maxOutputTokens, 5_000);
  assert.equal(kept.reasoning, "high");
});

// ———————————————— 8. autoFallback 关闭 ————————————————
await acheck("autoFallback=false → 只返回起点一个候选", async () => {
  const models = makeStore();
  await models.save({
    providers: [provider("A", [model("a1"), model("a2")]), provider("B", [model("b1")])],
    autoFallback: false,
  });
  const chain = await models.resolveChain(null);
  assert.deepEqual(chain.map((item) => item.modelId), ["a1"]);
  assert.equal((await models.toPublic()).autoFallback, false);
});

// ———————————————— 10. 子 Agent / 主 Agent 共享会话状态 ————————————————
await acheck("子 Agent 切到 B 后，主 Agent 下一次从 B 开始", async () => {
  const models = makeStore();
  await models.save({
    providers: [provider("A", [model("a1")]), provider("B", [model("b1")])],
  });
  const sessions = new ModelSessionStore(models);
  const chain = await sessions.chainFor("agent#shared");
  assert.deepEqual(chain.map((item) => item.modelId), ["a1", "b1"]);

  // 子 Agent 用的是发起对话的 originKey，切成功写回同一份会话状态。
  sessions.commit("agent#shared", chain[1]);
  const mainNext = await sessions.chainFor("agent#shared");
  assert.deepEqual(mainNext.map((item) => item.modelId), ["b1", "a1"]);
});

// ———————————————— 11. 子 Agent 的独立默认模型 ————————————————
await acheck("子 Agent 默认独立于对话默认；未配置 / 失效时跟随对话默认", async () => {
  const models = makeStore();
  await models.save({
    providers: [provider("A", [model("a1")]), provider("B", [model("b1")])],
  });
  await models.selectDefault({ providerId: "A", modelId: "a1" });

  // 没配子 Agent 默认：与 resolveChain 一样从对话默认开始。
  assert.deepEqual(
    (await models.resolveSubagentChain()).map((item) => item.modelId),
    ["a1", "b1"],
  );

  await models.selectSubagentDefault({ providerId: "B", modelId: "b1" });
  assert.deepEqual(
    (await models.resolveSubagentChain()).map((item) => item.modelId),
    ["b1", "a1"],
    "子 Agent 从自己的默认开始",
  );
  assert.deepEqual(
    (await models.toPublic()).defaultModel,
    { providerId: "A", modelId: "a1" },
    "对话默认没有被改写",
  );

  // 不存在的模型不落盘。
  await models.selectSubagentDefault({ providerId: "B", modelId: "missing" });
  assert.deepEqual((await models.toPublic()).subagentModel, { providerId: "B", modelId: "b1" });

  // 供应商被删掉：保存时清空子 Agent 默认，回到跟随对话默认。
  await models.save({ providers: [provider("A", [model("a1")])] });
  assert.equal((await models.toPublic()).subagentModel, null);
  assert.deepEqual(
    (await models.resolveSubagentChain()).map((item) => item.modelId),
    ["a1"],
  );
});

// ———————————————— 状态清理 ————————————————
await acheck("reset / resetAll 清掉会话生效模型", async () => {
  const models = makeStore();
  await models.save({ providers: [provider("A", [model("a1")]), provider("B", [model("b1")])] });
  const sessions = new ModelSessionStore(models);
  const chain = await sessions.chainFor("agent");
  sessions.commit("agent", chain[1]);
  assert.equal((await sessions.chainFor("agent"))[0].modelId, "b1");
  sessions.reset("agent");
  assert.equal((await sessions.chainFor("agent"))[0].modelId, "a1");
  sessions.commit("agent", chain[1]);
  sessions.resetAll();
  assert.equal((await sessions.chainFor("agent"))[0].modelId, "a1");
});

console.log(`\n全部通过（${passed} 项）`);
