/**
 * 长任务步数上限取消后的行为验证（不启动 Electron、不连真实模型）。
 *
 * 覆盖：
 * 1. `ToolLoopAgent` + `stopWhen: isLoopFinished()` 能超过 AI SDK 默认的 20 步，
 *    一路跑到模型自己停下（否则第 20 步就静默截断）；
 * 2. `prepareStep` 里的 `pruneMessages` 在超过阈值时把较早的工具结果裁掉，
 *    并且保留最近 N 条消息里的工具调用 / 结果（裁完还能继续调工具）；
 * 3. steering 回执在裁剪后的 `messages` 上仍能投递（AI SDK 的已知坑：
 *    prepareStep 用 initialMessages 重建 messages 会丢 steering）。
 *
 * 运行：node scripts/p9-step-limit-smoke.mjs
 */
import assert from "node:assert/strict";

import {
  ToolLoopAgent,
  experimental_createSteering as createSteering,
  isLoopFinished,
  pruneMessages,
} from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { z } from "zod";

let passed = 0;
function ok(name) {
  passed += 1;
  console.log(`  ✓ ${name}`);
}

/** 一次只调一个工具、调满 `maxCalls` 次后写总结的 mock 模型。 */
function loopingModel({ maxCalls, callSize, onCall }) {
  let calls = 0;
  return new MockLanguageModelV4({
    doGenerate: async (options) => {
      calls += 1;
      onCall?.(options, calls);
      const usage = {
        inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 10, text: 10, reasoning: undefined },
      };
      if (calls <= maxCalls) {
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: `call_${calls}`,
              toolName: "read_page",
              input: JSON.stringify({ n: calls }),
            },
          ],
          finishReason: { unified: "tool-calls", raw: undefined },
          usage,
          warnings: [],
        };
      }
      return {
        content: [{ type: "text", text: "任务完成" }],
        finishReason: { unified: "stop", raw: undefined },
        usage,
        warnings: [],
      };
    },
  });
}

function readPageTool(callSize) {
  return {
    read_page: {
      inputSchema: z.object({ n: z.number() }),
      execute: async ({ n }) => ({ n, body: "x".repeat(callSize) }),
    },
  };
}

// —— 1. 没有步数上限：跑满 35 步（远超默认 20 步）__________________________________
{
  let seenMessages = 0;
  const agent = new ToolLoopAgent({
    model: loopingModel({ maxCalls: 35, onCall: (options) => { seenMessages += 1; } }),
    tools: readPageTool(100),
    stopWhen: isLoopFinished(),
  });
  const result = await agent.generate({ prompt: "把 35 个页面都读完" });
  assert.equal(result.text.trim(), "任务完成");
  assert.ok(result.steps.length > 20, `应超过默认 20 步，实际 ${result.steps.length}`);
  assert.equal(seenMessages, 36);
  ok(`超过默认 20 步上限（实际 ${result.steps.length} 步，模型自己停下）`);
}

// —— 2. 中途裁剪：接近预算时丢掉较早的工具结果，但保留最近的 ______________
{
  const keep = 6;
  const budget = 2_000;
  const pruneStepCalls = [];
  const agent = new ToolLoopAgent({
    model: loopingModel({ maxCalls: 30, callSize: 4_000 }),
    tools: readPageTool(4_000),
    stopWhen: isLoopFinished(),
    prepareStep: async ({ messages, stepNumber }) => {
      if (stepNumber === 0) return {};
      const size = JSON.stringify(messages).length;
      if (size < budget) return {};
      const pruned = pruneMessages({
        messages,
        reasoning: "all",
        toolCalls: `before-last-${keep}-messages`,
        emptyMessages: "remove",
      });
      pruneStepCalls.push({ stepNumber, before: size, after: JSON.stringify(pruned).length });
      return { messages: pruned };
    },
  });
  const result = await agent.generate({ prompt: "读一堆大页面" });
  assert.equal(result.text.trim(), "任务完成");
  assert.ok(pruneStepCalls.length > 0, "应该发生过多次裁剪");
  const last = pruneStepCalls.at(-1);
  assert.ok(last.after < last.before, "裁剪后应更小");
  ok(`接近预算时裁剪了 ${pruneStepCalls.length} 次（最后一次 ${last.before} → ${last.after} 字符）`);
}

// —— 3. steering 在裁剪之后仍能投递 ______________________________________
{
  const steering = createSteering();

  const agent = new ToolLoopAgent({
    model: loopingModel({ maxCalls: 25, callSize: 3_000 }),
    tools: readPageTool(3_000),
    stopWhen: isLoopFinished(),
    prepareStep: async ({ messages, stepNumber }) => {
      if (stepNumber === 2) steering.queue("顺带把结果整理成表格", { id: "steer-1" });
      if (stepNumber === 0) return {};
      return {
        messages: pruneMessages({
          messages,
          reasoning: "all",
          toolCalls: "before-last-6-messages",
          emptyMessages: "remove",
        }),
      };
    },
  });
  const run = agent.generate({ prompt: "读页面", experimental_steering: steering });
  const result = await run;
  const delivered = result.steps.some((step) =>
    (step.experimental_steeringMessages ?? []).some((message) =>
      JSON.stringify(message).includes("顺带把结果整理成表格"),
    ),
  );
  assert.ok(delivered, "steering 消息应被投递进某一 step");
  ok("裁剪后的 messages 里 steering 回执仍能投递");
}

console.log(`\n全部通过（${passed} 项）`);
