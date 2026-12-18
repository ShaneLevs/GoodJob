import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";

import type { LogSource } from "@shared/types";

import { recordModelUsage } from "../services/usage-stats";
import { logEvent } from "./service";

/**
 * 一次 AI 调用的归属上下文：谁发起的、关联到哪条 run / 子任务 / 任务。
 * 中间件拿它给 `ai:request` / `ai:response` 打标签，日志页才能按来源筛。
 */
export interface LogContext {
  source: LogSource;
  /** 关联 id：runId / taskId / 工作流任务 id。 */
  trace?: string;
  /** 额外字段（key、角色、岗位 id、任务类型等）。 */
  fields?: Record<string, unknown>;
}

type WrapGenerateArgs = Parameters<NonNullable<LanguageModelMiddleware["wrapGenerate"]>>[0];
type WrapStreamArgs = Parameters<NonNullable<LanguageModelMiddleware["wrapStream"]>>[0];
type ModelPrompt = WrapGenerateArgs["params"]["prompt"];

/**
 * 语言模型中间件：所有 AI 调用都经 `createLanguageModel(target, ctx)` 挂上它，
 * 一处覆盖主 Agent / 子 Agent / 工作流 / 评分任务 / 摘要 / 探活。
 *
 * 记两行：`ai:request`（供应商、模型、提示词规模与截断后的正文）与 `ai:response`
 * （耗时、token、finishReason、截断后的输出 / 工具调用）；同时在响应结束时给
 * 「设置 → 用量统计」记账（`recordModelUsage`）。
 * 流式（只有主 Agent）用 tee 旁路消费，不改变交回 SDK 的流。
 */
export function withLogging(
  model: LanguageModel,
  ctx: LogContext,
  info?: { providerName?: string },
): LanguageModel {
  return wrapLanguageModel({
    model: model as Exclude<LanguageModel, string>,
    middleware: loggingMiddleware(ctx, info),
  });
}

function loggingMiddleware(
  ctx: LogContext,
  info?: { providerName?: string },
): LanguageModelMiddleware {
  const fields = ctx.fields ?? {};
  const emit = (event: string, extra: Record<string, unknown>): void => {
    logEvent({
      at: new Date().toISOString(),
      source: ctx.source,
      event,
      ...(ctx.trace === undefined ? {} : { trace: ctx.trace }),
      ...fields,
      ...extra,
    });
  };

  return {
    specificationVersion: "v4",

    wrapGenerate: async ({ doGenerate, params, model }: WrapGenerateArgs) => {
      const startedAt = Date.now();
      emit("ai:request", {
        provider: model.provider,
        model: model.modelId,
        mode: "generate",
        ...requestSummary(params),
      });
      try {
        const result = await doGenerate();
        recordModelUsage({
          providerName: info?.providerName ?? model.provider,
          modelId: model.modelId,
          usage: result.usage,
        });
        emit("ai:response", {
          mode: "generate",
          ms: Date.now() - startedAt,
          finishReason: String(result.finishReason),
          usage: result.usage,
          ...responseSummary(result.content as unknown[]),
        });
        return result;
      } catch (error) {
        emit("ai:error", {
          level: "error",
          mode: "generate",
          ms: Date.now() - startedAt,
          error: describe(error),
        });
        throw error;
      }
    },

    wrapStream: async ({ doStream, params, model }: WrapStreamArgs) => {
      const startedAt = Date.now();
      emit("ai:request", {
        provider: model.provider,
        model: model.modelId,
        mode: "stream",
        ...requestSummary(params),
      });
      try {
        const result = await doStream();
        const [pass, side] = result.stream.tee();
        void drainStream(side, {
          startedAt,
          emit,
          recordUsage: (usage) =>
            recordModelUsage({
              providerName: info?.providerName ?? model.provider,
              modelId: model.modelId,
              usage,
            }),
        });
        return { ...result, stream: pass };
      } catch (error) {
        emit("ai:error", {
          level: "error",
          mode: "stream",
          ms: Date.now() - startedAt,
          error: describe(error),
        });
        throw error;
      }
    },
  };
}

/** 旁路消费流：拼文本 / 工具调用 / usage，闭合时写 `ai:response`。 */
async function drainStream(
  stream: ReadableStream<unknown>,
  meta: {
    startedAt: number;
    emit: (event: string, extra: Record<string, unknown>) => void;
    recordUsage: (usage: unknown) => void;
  },
): Promise<void> {
  const texts: string[] = [];
  const toolCalls: Array<{ name: unknown; input: unknown }> = [];
  let finishReason: unknown;
  let usage: unknown;
  try {
    const reader = stream.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (typeof value !== "object" || value === null) continue;
      const part = value as Record<string, unknown>;
      if (part.type === "text-delta" && typeof part.delta === "string") texts.push(part.delta);
      else if (part.type === "tool-call") toolCalls.push({ name: part.toolName, input: part.input });
      else if (part.type === "finish") {
        finishReason = part.finishReason;
        usage = part.usage;
      }
    }
  } catch (error) {
    meta.emit("ai:error", {
      level: "error",
      mode: "stream",
      ms: Date.now() - meta.startedAt,
      error: describe(error),
    });
    return;
  }
  meta.emit("ai:response", {
    mode: "stream",
    ms: Date.now() - meta.startedAt,
    finishReason: finishReason === undefined ? undefined : String(finishReason),
    usage,
    text: texts.join(""),
    ...(toolCalls.length === 0 ? {} : { toolCalls }),
  });
  meta.recordUsage(usage);
}

/** 请求摘要：提示词规模 + 按条截断后的正文（service 里还会再过一遍脱敏 / 截断）。 */
function requestSummary(params: WrapGenerateArgs["params"]): Record<string, unknown> {
  const messages = promptToText(params.prompt);
  const toolNames = (params.tools ?? []).map((tool) => (tool as { name?: unknown }).name);
  return {
    messages,
    toolNames,
    ...(params.maxOutputTokens === undefined ? {} : { maxOutputTokens: params.maxOutputTokens }),
    ...(params.temperature === undefined ? {} : { temperature: params.temperature }),
  };
}

function responseSummary(content: readonly unknown[]): Record<string, unknown> {
  const texts: string[] = [];
  const toolCalls: Array<{ name: unknown; input: unknown }> = [];
  for (const raw of content) {
    if (typeof raw !== "object" || raw === null) continue;
    const part = raw as Record<string, unknown>;
    if (part.type === "text" && typeof part.text === "string") texts.push(part.text);
    else if (part.type === "tool-call") toolCalls.push({ name: part.toolName, input: part.input });
  }
  return {
    text: texts.join("\n"),
    ...(toolCalls.length === 0 ? {} : { toolCalls }),
  };
}

/** 把提示词消息拍成可读文本（system / user / assistant / tool）。 */
function promptToText(prompt: ModelPrompt): string {
  const lines: string[] = [];
  for (const message of prompt as unknown[]) {
    if (typeof message !== "object" || message === null) continue;
    const record = message as { role?: unknown; content?: unknown };
    const content = Array.isArray(record.content) ? record.content : [record.content];
    const parts: string[] = [];
    for (const raw of content) {
      if (typeof raw === "string") {
        parts.push(raw);
        continue;
      }
      if (typeof raw !== "object" || raw === null) continue;
      const part = raw as Record<string, unknown>;
      if (part.type === "text" && typeof part.text === "string") parts.push(part.text);
      else if (part.type === "tool-call") parts.push(`[tool-call ${String(part.toolName)}]`);
      else if (part.type === "tool-result") parts.push("[tool-result]");
      else if (part.type === "image") parts.push("[image]");
      else if (part.type === "file") parts.push("[file]");
    }
    lines.push(`## ${String(record.role ?? "?")}\n${parts.join("\n")}`);
  }
  return lines.join("\n\n");
}

function describe(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}
