import {
  APICallError,
  InvalidArgumentError,
  InvalidPromptError,
  InvalidToolInputError,
  LoadAPIKeyError,
  MessageConversionError,
  NoObjectGeneratedError,
  NoSuchToolError,
  RetryError,
  TypeValidationError,
  UnsupportedFunctionalityError,
  wrapLanguageModel,
  type LanguageModel,
  type LanguageModelMiddleware,
} from "ai";

import type { ConversationKey, ModelSelection } from "@shared/types";

import type { ModelsStore, ResolvedModel } from "../stores/models";
import { describeStreamError } from "./logging";
import { AiCallTimeoutError, isContentOrTerminalPart } from "./model-timeout";

/** `wrapLanguageModel` 的产物（LanguageModelV4）。中间件的 doGenerate / doStream 都吃它。 */
export type ModelV4 = ReturnType<typeof wrapLanguageModel>;

type CallOptions = Parameters<ModelV4["doGenerate"]>[0];
type StreamResult = Awaited<ReturnType<ModelV4["doStream"]>>;
type StreamPart = StreamResult["stream"] extends ReadableStream<infer Part> ? Part : never;

/** 一个已经挂上 timeout + logging 的候选模型。 */
export interface ModelCandidate {
  target: ResolvedModel;
  model: ModelV4;
}

export interface ModelFallbackEvent {
  from: ResolvedModel;
  to: ResolvedModel;
  mode: "generate" | "stream";
  /** 切换前那个候选的失败原因（未截断，调用方写日志时自己截）。 */
  error: unknown;
}

export interface ModelFallbackCallbacks {
  /** 一个候选失败、准备切到下一个时调用（主 Agent 用它发提示 / 写日志）。 */
  onSwitch?: (event: ModelFallbackEvent) => void;
  /** 某个候选真正返回了可用结果 / 首次出正文时调用（用于提交会话生效模型）。 */
  onSuccess?: (target: ResolvedModel) => void;
}

interface Failure {
  target: ResolvedModel;
  error: unknown;
}

/** 所有候选都失败：把每家的失败原因拼成一条可读的错误。 */
export class ModelFallbackError extends Error {
  readonly errors: unknown[];

  constructor(failures: Failure[]) {
    const lines = failures.map(
      ({ target, error }) => `- ${target.providerName} / ${target.modelName}：${describeStreamError(error)}`,
    );
    super(`所有候选模型都调用失败（共 ${failures.length} 个）：\n${lines.join("\n")}`);
    this.name = "ModelFallbackError";
    this.errors = failures.map((failure) => failure.error);
  }
}

const NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);

const NETWORK_PATTERNS = [
  /fetch failed/i,
  /socket hang up/i,
  /network error/i,
  /connect(?:ion)? timeout/i,
  /connection (?:refused|reset|closed)/i,
  /getaddrinfo/i,
  /tls handshake/i,
  /certificate/i,
];

/**
 * 集中判断「这次失败该不该换模型」。
 *
 * 只切传输层 / 供应商侧的失败：连接、超时、鉴权、限流、服务端 5xx、
 * 模型不支持当前请求。用户主动中止、工具执行错误、结构化输出校验失败、
 * Prompt / 类型校验失败（我们自己的 bug）以及内容截断都不切。
 */
export function isFallbackEligibleError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted === true) return false;
  return classify(error, 0);
}

function classify(error: unknown, depth: number): boolean {
  if (depth > 6 || error === null || error === undefined) return false;

  // 单次调用超时（重试用尽后）——换一家继续，而不是让整轮失败。
  if (error instanceof AiCallTimeoutError) return true;

  if (APICallError.isInstance(error)) return isRetryableStatus(error.statusCode);

  if (RetryError.isInstance(error)) {
    if (error.reason === "abort") return false;
    return classify(error.lastError, depth + 1);
  }

  // 我们自己的校验 / Prompt 构造错误，换模型也救不了。
  if (
    error instanceof NoObjectGeneratedError ||
    error instanceof InvalidPromptError ||
    error instanceof InvalidArgumentError ||
    error instanceof TypeValidationError ||
    error instanceof MessageConversionError ||
    error instanceof NoSuchToolError ||
    error instanceof InvalidToolInputError
  ) {
    return false;
  }

  // 模型不支持当前请求（如不支持 tools / 结构化输出）——换一家可能就支持。
  if (error instanceof UnsupportedFunctionalityError) return true;

  // 配置里明明有 Key 但供应商回「没 Key」：按鉴权失败切换。
  if (error instanceof LoadAPIKeyError) return true;

  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (NETWORK_PATTERNS.some((pattern) => pattern.test(message))) return true;
  if (hasNetworkCode(error)) return true;

  // fetch 常把真实原因塞在 cause 里（TypeError: fetch failed → ENOTFOUND）。
  if (error instanceof Error && error.cause !== undefined) {
    return classify(error.cause, depth + 1);
  }
  return false;
}

function isRetryableStatus(statusCode: number | undefined): boolean {
  // 没有状态码 = 连接阶段就失败了（DNS / TLS / 网络）。
  if (statusCode === undefined) return true;
  if (statusCode === 401 || statusCode === 403 || statusCode === 404) return true;
  if (statusCode === 408 || statusCode === 429) return true;
  return statusCode >= 500;
}

function hasNetworkCode(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && NETWORK_CODES.has(code)) return true;
  const cause = (error as { cause?: unknown }).cause;
  return cause === undefined ? false : hasNetworkCode(cause);
}

/**
 * 包一层「按候选顺序自动切换」的模型。`candidates` 已按顺序排好（当前生效模型优先），
 * 每个候选各自带 timeout + logging；最外层只负责失败后换下一个。
 *
 * 空数组直接抛错：调用方应先过 `ModelsStore.resolveChain`，拿不到候选时
 * 沿用现有的 `llm_not_configured` 提示，而不是到这里才发现。
 */
export function withModelFallback(
  candidates: ModelCandidate[],
  callbacks: ModelFallbackCallbacks = {},
): ModelV4 {
  const first = candidates[0];
  if (first === undefined) {
    throw new Error("没有可用的模型候选。");
  }
  return wrapLanguageModel({
    model: first.model,
    middleware: fallbackMiddleware(candidates, callbacks),
  });
}

function fallbackMiddleware(
  candidates: ModelCandidate[],
  callbacks: ModelFallbackCallbacks,
): LanguageModelMiddleware {
  return {
    specificationVersion: "v4",

    wrapGenerate: async ({ params }) => {
      const failures: Failure[] = [];
      for (let index = 0; index < candidates.length; index += 1) {
        const candidate = candidates[index]!;
        try {
          const result = await candidate.model.doGenerate(adaptParams(params, candidate.target));
          callbacks.onSuccess?.(candidate.target);
          return result;
        } catch (error) {
          if (params.abortSignal?.aborted === true) throw error;
          const next = candidates[index + 1];
          if (next === undefined || !isFallbackEligibleError(error, params.abortSignal)) {
            throw failures.length === 0 ? error : new ModelFallbackError([...failures, { target: candidate.target, error }]);
          }
          failures.push({ target: candidate.target, error });
          callbacks.onSwitch?.({
            from: candidate.target,
            to: next.target,
            mode: "generate",
            error,
          });
        }
      }
      // 循环只有在最后一个候选失败时才会走到这里。
      throw new ModelFallbackError(failures);
    },

    wrapStream: async ({ params }) => {
      const failures: Failure[] = [];
      let index = 0;
      let firstResult: { result: StreamResult; index: number } | null = null;

      // 连接阶段（还没拿到流）失败：直接换下一个候选重新开流。
      while (firstResult === null) {
        const candidate = candidates[index]!;
        try {
          const result = await candidate.model.doStream(adaptParams(params, candidate.target));
          firstResult = { result, index };
        } catch (error) {
          if (params.abortSignal?.aborted === true) throw error;
          const next = candidates[index + 1];
          if (next === undefined || !isFallbackEligibleError(error, params.abortSignal)) {
            throw failures.length === 0 ? error : new ModelFallbackError([...failures, { target: candidate.target, error }]);
          }
          failures.push({ target: candidate.target, error });
          callbacks.onSwitch?.({
            from: candidate.target,
            to: next.target,
            mode: "stream",
            error,
          });
          index += 1;
        }
      }

      return {
        ...firstResult.result,
        stream: createFallbackStream({
          candidates,
          first: firstResult,
          params,
          failures,
          callbacks,
        }),
      };
    },
  };
}

function createFallbackStream(input: {
  candidates: ModelCandidate[];
  first: { result: StreamResult; index: number };
  params: CallOptions;
  failures: Failure[];
  callbacks: ModelFallbackCallbacks;
}): ReadableStream<StreamPart> {
  let index = input.first.index;
  let reader = input.first.result.stream.getReader();
  const buffer: StreamPart[] = [];
  const failures = input.failures;
  let emitted = false;
  let closed = false;

  const flush = (controller: ReadableStreamDefaultController<StreamPart>): void => {
    for (const part of buffer) controller.enqueue(part);
    buffer.length = 0;
  };

  const canSwitch = (error: unknown): boolean =>
    !emitted &&
    index + 1 < input.candidates.length &&
    !input.params.abortSignal?.aborted &&
    isFallbackEligibleError(error, input.params.abortSignal);

  const switchToNext = (error: unknown): void => {
    const from = input.candidates[index]!.target;
    const to = input.candidates[index + 1]!.target;
    failures.push({ target: from, error });
    input.callbacks.onSwitch?.({ from, to, mode: "stream", error });
    index += 1;
    buffer.length = 0;
  };

  const openNext = async (): Promise<void> => {
    while (true) {
      const candidate = input.candidates[index]!;
      try {
        const result = await candidate.model.doStream(adaptParams(input.params, candidate.target));
        reader = result.stream.getReader();
        return;
      } catch (error) {
        if (input.params.abortSignal?.aborted === true) throw error;
        if (!canSwitch(error)) {
          throw failures.length === 0
            ? error
            : new ModelFallbackError([...failures, { target: candidate.target, error }]);
        }
        switchToNext(error);
      }
    }
  };

  return new ReadableStream<StreamPart>({
    async pull(controller) {
      while (!closed) {
        try {
          const { done, value } = await reader.read();
          if (done) {
            flush(controller);
            controller.close();
            closed = true;
            return;
          }

          // 供应商在流里塞的 error part：还没出正文时同样可以切换。
          const partError = streamPartError(value);
          if (partError !== null && !emitted) {
            if (canSwitch(partError)) {
              void reader.cancel(partError).catch(() => {});
              switchToNext(partError);
              try {
                await openNext();
              } catch (nextError) {
                controller.error(nextError);
                closed = true;
                return;
              }
              continue;
            }
            buffer.push(value);
            emitted = true;
            flush(controller);
            return;
          }

          buffer.push(value);
          if (isContentOrTerminalPart(value)) {
            if (!emitted) {
              emitted = true;
              input.callbacks.onSuccess?.(input.candidates[index]!.target);
            }
            flush(controller);
            return;
          }
        } catch (error) {
          void reader.cancel(error).catch(() => {});
          if (canSwitch(error)) {
            switchToNext(error);
            try {
              await openNext();
              continue;
            } catch (nextError) {
              controller.error(nextError);
              closed = true;
              return;
            }
          }
          controller.error(
            // 已经出过正文（或用户中止）按失败原样结束；只有「正文前就没候选了」才聚合成一条。
            emitted ||
              input.params.abortSignal?.aborted === true ||
              failures.length === 0
              ? error
              : new ModelFallbackError([...failures, { target: input.candidates[index]!.target, error }]),
          );
          closed = true;
          return;
        }
      }
    },
    cancel(reason) {
      closed = true;
      buffer.length = 0;
      return reader.cancel(reason);
    },
  });
}

/** 按候选修正参数：输出上限不超候选配置；非推理候选去掉 reasoning。 */
export function adaptParams(params: CallOptions, target: ResolvedModel): CallOptions {
  let next = params;
  if (params.maxOutputTokens !== undefined) {
    const max = Math.min(params.maxOutputTokens, target.maxOutputTokens);
    if (max !== params.maxOutputTokens) next = { ...next, maxOutputTokens: max };
  }
  if (!target.reasoning && next.reasoning !== undefined) {
    const { reasoning, ...rest } = next;
    void reasoning;
    next = rest;
  }
  return next;
}

function streamPartError(part: StreamPart): unknown | null {
  if (typeof part !== "object" || part === null) return null;
  const record = part as { type?: unknown; error?: unknown };
  if (record.type !== "error") return null;
  return record.error ?? new Error("供应商返回了错误流。");
}

/**
 * 会话级生效模型：按 `ConversationKey` 存在 main 内存里，不写 `models.json`。
 * 同一会话后续消息继续用切过去的模型；新对话 / 重启 / 切工作区回到全局默认。
 */
export class ModelSessionStore {
  private readonly sessions = new Map<ConversationKey, ModelSelection>();

  constructor(private readonly models: ModelsStore) {}

  /**
   * 取这条会话的候选链：先看会话生效模型，再退到全局默认。
   * 候选过滤 / 顺序完全交给 `ModelsStore.resolveChain`。
   */
  async chainFor(
    key: ConversationKey,
    options: { needsVision?: boolean } = {},
  ): Promise<ResolvedModel[]> {
    return this.models.resolveChain(this.sessions.get(key) ?? null, {
      needsVision: options.needsVision === true,
    });
  }

  /** 某个候选真正可用后提交：下一次从它开始，但绝不改 `defaultModel`。 */
  commit(key: ConversationKey, target: ResolvedModel): void {
    this.sessions.set(key, { providerId: target.providerId, modelId: target.modelId });
  }

  /** 当前会话的生效选择（没有切过时为 null，表示仍用全局默认）。 */
  selectionFor(key: ConversationKey): ModelSelection | null {
    return this.sessions.get(key) ?? null;
  }

  reset(key: ConversationKey): void {
    this.sessions.delete(key);
  }

  resetAll(): void {
    this.sessions.clear();
  }
}

/** 供调用方做类型收窄（`LanguageModel` 可能是字符串别名）。 */
export function asModelV4(model: LanguageModel): ModelV4 {
  return model as ModelV4;
}
