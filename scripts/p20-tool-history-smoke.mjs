/**
 * P20 工具历史修复冒烟（jiti 直跑 src/shared 源码，不启动 Electron）。
 *
 * 现场：等待审批的时候，收件箱回执自动续跑了一轮；用户随后在较早那条审批上点了
 * 「批准」。AI SDK 只重放**最后一条消息**里的审批响应（`collectToolApprovals`），
 * 更早的 approval-responded 不会执行，它对应的 assistant tool-call 永远没有
 * tool-result——下一轮请求直接报 `Tool result is missing for tool call …`，
 * 整条对话从此发不出去（真实日志见 2026-12-12）。
 *
 * 这里断言：
 * 1. 原样历史交给 streamText 会报 MissingToolResultsError（复现）；
 * 2. 过一遍 `repairStaleToolParts` 之后能正常请求模型；
 * 3. 修复是幂等的，最后一条助手消息里的等待审批 / 已批准保持原样；
 * 4. 被打断的 `input-available` 在非活动消息里（以及发送前的活动消息里）收成终态；
 * 5. `agent-browser.json` 的 `autoApproveBrowser`（「永久允许浏览器操作」）能落盘 / 读回。
 *
 * 运行：node scripts/p20-tool-history-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const { repairStaleToolParts, STALE_APPROVAL_REASON, INTERRUPTED_TOOL_TEXT } = await jiti.import(
  "../src/shared/types/chat.ts",
);
const { BrowserAgentSettingsStore } = await jiti.import(
  "../src/main/browser/automation/settings-store.ts",
);
const { rootPaths } = await jiti.import("../src/main/workspace/paths.ts");

const { generateText, convertToModelMessages, tool } = await import("ai");
const { MockLanguageModelV4 } = await import("ai/test");
const { z } = await import("zod");

/** 一条只回一句话的假模型：能走到它，就说明 prompt 转换没抛错。 */
function mockModel(state) {
  return new MockLanguageModelV4({
    doGenerate: async (options) => {
      state.prompts += 1;
      state.lastPrompt = options.prompt;
      return {
        content: [{ type: "text", text: "ok" }],
        finishReason: { unified: "stop", raw: undefined },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
          outputTokens: { total: 1, text: 1, reasoning: 0 },
        },
        warnings: [],
      };
    },
    doStream: async (options) => {
      state.prompts += 1;
      state.lastPrompt = options.prompt;
      return {
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "stream-start", warnings: [] });
            controller.enqueue({ type: "text-start", id: "t1" });
            controller.enqueue({ type: "text-delta", id: "t1", delta: "ok" });
            controller.enqueue({ type: "text-end", id: "t1" });
            controller.enqueue({
              type: "finish",
              finishReason: "stop",
              usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            });
            controller.close();
          },
        }),
      };
    },
  });
}

const egoTool = tool({
  inputSchema: z.object({ code: z.string(), purpose: z.string().optional() }),
  execute: async () => "执行结果",
});

async function promptFrom(messages) {
  const state = { prompts: 0, lastPrompt: null };
  const model = mockModel(state);
  const modelMessages = await convertToModelMessages(messages);
  await generateText({
    model,
    messages: modelMessages,
    tools: { ego_run: egoTool },
    toolApproval: { ego_run: "user-approval" },
    maxRetries: 0,
  });
  return { state };
}

/** 会话里的消息：assistant（已执行 + 过期审批）→ 用户消息 → assistant（已执行的审批）。 */
function wedgedHistory() {
  return [
    { id: "u1", role: "user", parts: [{ type: "text", text: "帮我找南昌的 AI 产品岗" }] },
    {
      id: "a1",
      role: "assistant",
      parts: [
        {
          type: "tool-ego_run",
          toolCallId: "call_done",
          state: "output-available",
          input: { code: "1", purpose: "第一次脚本" },
          output: "成功",
          approval: { id: "ap_done", approved: true },
        },
        {
          type: "tool-ego_run",
          toolCallId: "call_stale",
          state: "approval-responded",
          input: { code: "2", purpose: "检查任务空间" },
          approval: { id: "ap_stale", approved: true },
        },
      ],
    },
    { id: "u2", role: "user", parts: [{ type: "data-inbox", data: { text: "子任务回执" } }] },
    {
      id: "a2",
      role: "assistant",
      parts: [
        {
          type: "tool-ego_run",
          toolCallId: "call_later",
          state: "output-available",
          input: { code: "3", purpose: "第二次脚本" },
          output: "成功",
          approval: { id: "ap_later", approved: true },
        },
      ],
    },
  ];
}

// 1 + 2：复现 + 修复
{
  const raw = wedgedHistory();
  let reproduced = null;
  try {
    await promptFrom(raw);
  } catch (error) {
    reproduced = error;
  }
  assert.ok(reproduced !== null, "原样历史应当复现 MissingToolResultsError");
  assert.match(reproduced.message, /Tool result is missing for tool call call_stale/);

  const repaired = repairStaleToolParts(raw, { repairActiveToolInput: true });
  assert.notEqual(repaired, raw, "有过期审批时应当返回新历史");
  const stale = repaired[1].parts[1];
  assert.equal(stale.state, "output-denied", "过期审批收成 output-denied");
  assert.equal(stale.approval.reason, STALE_APPROVAL_REASON, "说明写进 approval.reason");
  assert.equal(stale.approval.approved, false, "过期审批不再算「已批准」");

  const { state } = await promptFrom(repaired);
  assert.equal(state.prompts, 1, "修复后的历史能正常请求模型");
  // 模型看到的工具结果里应当带着「执行被拒绝」，不能少一条。
  const toolMessage = state.lastPrompt.find((m) => m.role === "tool");
  assert.ok(
    toolMessage.content.some((part) => part.type === "tool-result" && part.toolCallId === "call_stale"),
    "过期审批补上了 tool-result",
  );
}

// 3：幂等 + 最后一条助手消息里的审批保持原样
{
  const repaired = repairStaleToolParts(wedgedHistory(), { repairActiveToolInput: true });
  assert.equal(repairStaleToolParts(repaired), repaired, "再修一次不再变化（幂等）");

  const pending = [
    { id: "u1", role: "user", parts: [{ type: "text", text: "继续" }] },
    {
      id: "a1",
      role: "assistant",
      parts: [
        {
          type: "tool-ego_run",
          toolCallId: "call_pending",
          state: "approval-requested",
          input: { code: "1" },
          approval: { id: "ap_pending", requestReason: "等你确认" },
        },
      ],
    },
  ];
  assert.equal(
    repairStaleToolParts(pending),
    pending,
    "最后一条助手消息里等待批准的调用不能被取消",
  );
}

// 4：被打断的 input-available
{
  const broken = [
    { id: "u1", role: "user", parts: [{ type: "text", text: "跑" }] },
    {
      id: "a1",
      role: "assistant",
      parts: [{ type: "tool-ego_run", toolCallId: "call_dead", state: "input-available", input: { code: "1" } }],
    },
    { id: "u2", role: "user", parts: [{ type: "text", text: "还在吗" }] },
  ];
  const repaired = repairStaleToolParts(broken);
  assert.equal(repaired[1].parts[0].state, "output-error", "非活动消息里的 input-available 收成中断");
  assert.equal(repaired[1].parts[0].errorText, INTERRUPTED_TOOL_TEXT);

  const active = [
    { id: "u1", role: "user", parts: [{ type: "text", text: "跑" }] },
    {
      id: "a1",
      role: "assistant",
      parts: [{ type: "tool-ego_run", toolCallId: "call_dead", state: "input-available", input: { code: "1" } }],
    },
  ];
  assert.equal(repairStaleToolParts(active), active, "活动消息里的 input-available 默认不动（可能正在执行）");
  assert.equal(
    repairStaleToolParts(active, { repairActiveToolInput: true })[1].parts[0].state,
    "output-error",
    "发送前连活动消息里的残留一起修",
  );

  // 保存前也修一次：中断的工具调用同样不能让整条对话发不出去。
  await promptFrom(repairStaleToolParts(active, { repairActiveToolInput: true }));
}

// 5：永久允许浏览器操作的设置落盘 / 读回
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p20-"));
  const paths = rootPaths(dir);
  const store = new BrowserAgentSettingsStore(paths);
  assert.equal(store.toPublic().autoApproveBrowser, false, "默认关闭");
  assert.equal(store.isAutoApproveBrowser(), false);
  store.save({ autoApproveBrowser: true });
  const reopened = new BrowserAgentSettingsStore(paths);
  assert.equal(reopened.isAutoApproveBrowser(), true, "重新打开仍然生效");
  assert.equal(reopened.toPublic().autoApproveBrowser, true);
  assert.equal(reopened.isAutoApprove(), false, "永久允许浏览器操作不等于「自动通过所有请求」");
  reopened.save({ autoApproveBrowser: false });
  assert.equal(new BrowserAgentSettingsStore(paths).isAutoApproveBrowser(), false, "设置里能关掉");
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("p20-tool-history-smoke: ok");
