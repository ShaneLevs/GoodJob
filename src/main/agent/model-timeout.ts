import { wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from "ai";

import { logEvent } from "../logging/service";
import type { LogContext } from "../logging/middleware";

/**
 * 单次 AI 接口调用（一次模型请求）的超时：15 分钟。
 *
 * Agent 本身不设步数 / 总时长上限：长任务（整站搜岗、逐条抓 JD）本来就该一直跑，
 * 跑歪了由用户点停止兜底。这里只挡住「一次请求卡死在网关 / 上游」：
 * 超过 15 分钟就结束这一次调用，换一条全新的连接重试。
 */
export const AI_CALL_TIMEOUT_MS = 15 * 60_000;

/**
 * 超时后的重试次数。每次重试都是新的一次接口调用、新的 15 分钟预算；
 * 只重试「请求还没开始输出」的超时，已经开始出字之后无法安全重放。
 */
const AI_CALL_MAX_RETRIES = 2;
const RETRY_BASE_DELAY_MS = 1_000;

export interface CallTimeoutOptions {
  /** 单次调用预算，默认 15 分钟；测试可缩短。 */
  timeoutMs?: number;
  /** 超时重试次数，默认 2（总共最多 3 次调用）。 */
  maxRetries?: number;
  /** 重试退避基数，默认 1 秒；测试可设为 0。 */
  retryDelayMs?: number;
}

export class AiCallTimeoutError extends Error {
  constructor(
    message: string,
    readonly provider: string,
    readonly modelId: string,
  ) {
    super(message);
    this.name = "AiCallTimeoutError";
  }
}

type WrapGenerateArgs = Parameters<NonNullable<LanguageModelMiddleware["wrapGenerate"]>>[0];
type WrapStreamArgs = Parameters<NonNullable<LanguageModelMiddleware["wrapStream"]>>[0];

interface AttemptDeadline {
  signal: AbortSignal;
  /** 这一次是不是被 15 分钟预算掐断的（用户停止 / 上层中止不算）。 */
  timedOut: () => boolean;
  /** 调用结束 / 流闭合时清掉定时器，别让它挂 15 分钟。 */
  clear: () => void;
}

function createDeadline(
  outer: AbortSignal | undefined,
  timeoutMs: number,
  error: () => AiCallTimeoutError,
): AttemptDeadline {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(error());
  }, timeoutMs);
  // timer 不阻止进程退出：应用退出时不必等满 15 分钟。
  (timer as { unref?: () => void }).unref?.();
  const signals = outer === undefined ? [controller.signal] : [controller.signal, outer];
  return {
    signal: signals.length === 1 ? signals[0]! : AbortSignal.any(signals),
    timedOut: () => timedOut,
    clear: () => clearTimeout(timer),
  };
}

function timeoutError(
  model: { provider: string; modelId: string },
  timeoutMs: number,
): AiCallTimeoutError {
  const duration =
    timeoutMs >= 60_000
      ? `${Math.round(timeoutMs / 60_000)} 分钟`
      : `${Math.max(1, Math.round(timeoutMs / 1_000))} 秒`;
  return new AiCallTimeoutError(
    `单次 AI 调用超过 ${duration}仍未完成（供应商「${model.provider}」/ 模型 ${model.modelId}），已结束本次调用。`,
    model.provider,
    model.modelId,
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as { unref?: () => void }).unref?.();
  });
}

/**
 * 给一个模型挂上「单次请求 15 分钟超时 + 超时后重试」。
 *
 * 只包住一次 `doGenerate` / `doStream`，不改变 ToolLoopAgent 的 step 循环：
 * 工具执行、子任务等待、整轮对话的时长都不受这里限制。
 */
export function withCallTimeout(
  model: LanguageModel,
  ctx?: LogContext,
  options: CallTimeoutOptions = {},
): LanguageModel {
  return wrapLanguageModel({
    model: model as Exclude<LanguageModel, string>,
    middleware: callTimeoutMiddleware(ctx, options),
  });
}

function callTimeoutMiddleware(
  ctx?: LogContext,
  options: CallTimeoutOptions = {},
): LanguageModelMiddleware {
  const timeoutMs = options.timeoutMs ?? AI_CALL_TIMEOUT_MS;
  const maxRetries = options.maxRetries ?? AI_CALL_MAX_RETRIES;
  const retryDelayMs = options.retryDelayMs ?? RETRY_BASE_DELAY_MS;
  const logTimeout = (
    model: { provider: string; modelId: string },
    mode: "generate" | "stream",
    attempt: number,
    timeoutMs: number,
  ): void => {
    logEvent({
      at: new Date().toISOString(),
      source: ctx?.source ?? "agent",
      event: "ai:timeout",
      level: "warn",
      ...(ctx?.trace === undefined ? {} : { trace: ctx.trace }),
      ...(ctx?.fields ?? {}),
      mode,
      provider: model.provider,
      model: model.modelId,
      attempt,
      timeoutMs,
    });
  };

  return {
    specificationVersion: "v4",

    wrapGenerate: async ({ model, params }: WrapGenerateArgs) => {
      for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
        const deadline = createDeadline(params.abortSignal, timeoutMs, () =>
          timeoutError(model, timeoutMs),
        );
        try {
          return await model.doGenerate({ ...params, abortSignal: deadline.signal });
        } catch (error) {
          const retryable =
            deadline.timedOut() &&
            params.abortSignal?.aborted !== true &&
            attempt < maxRetries;
          if (!retryable) throw retryableError(error, deadline, model, timeoutMs);
          logTimeout(model, "generate", attempt + 1, timeoutMs);
          await delay(retryDelayMs * 2 ** attempt);
        } finally {
          deadline.clear();
        }
      }
      // 循环只在最后一次重试后 throw，这里只是让类型完整。
      throw timeoutError(model, timeoutMs);
    },

    wrapStream: async ({ model, params }: WrapStreamArgs) => {
      const maxAttempts = maxRetries + 1;
      const attempts = { count: 0 };

      // 打开一次连接。连接阶段（还没拿到流）的超时直接换新连接重试。
      const openStream = async () => {
        while (true) {
          if (attempts.count >= maxAttempts) throw timeoutError(model, timeoutMs);
          const deadline = createDeadline(params.abortSignal, timeoutMs, () =>
            timeoutError(model, timeoutMs),
          );
          attempts.count += 1;
          try {
            const result = await model.doStream({ ...params, abortSignal: deadline.signal });
            return { result, deadline, reader: result.stream.getReader() };
          } catch (error) {
            deadline.clear();
            const retryable =
              deadline.timedOut() &&
              params.abortSignal?.aborted !== true &&
              attempts.count < maxAttempts;
            if (!retryable) throw retryableError(error, deadline, model, timeoutMs);
            logTimeout(model, "stream", attempts.count, timeoutMs);
            await delay(retryDelayMs * 2 ** (attempts.count - 1));
          }
        }
      };

      const first = await openStream();
      return {
        ...first.result,
        stream: createRetryingStream({
          first,
          openStream,
          // 已经出过正文就不能重放；只重试「连上了但一直没出内容」的超时。
          canRetry: () => attempts.count < maxAttempts,
          isUserAborted: () => params.abortSignal?.aborted === true,
          onRetry: () => logTimeout(model, "stream", attempts.count, timeoutMs),
        }),
      };
    },
  };
}

/** 超时重试用尽：把底层错误换成能读懂的说明；用户停止 / 真实错误原样抛出。 */
function retryableError(
  error: unknown,
  deadline: AttemptDeadline,
  model: { provider: string; modelId: string },
  timeoutMs: number,
): unknown {
  if (!deadline.timedOut()) return error;
  return error instanceof AiCallTimeoutError ? error : timeoutError(model, timeoutMs);
}

interface StreamAttempt<T> {
  reader: ReadableStreamDefaultReader<T>;
  deadline: AttemptDeadline;
}

/**
 * 包装流：把 `stream-start` / `response-metadata` / `*-start` 这类「还没出内容」的
 * part 先攒着，等第一段正文 / 工具调用到了再一次性交给上层。
 *
 * 这样「连上了、15 分钟内一个正文都没有」时还能安全换新连接重试——上层什么都
 * 没看见，不会出现重复正文。已经出过内容之后再超时只能按失败处理。
 */
function createRetryingStream<T>(input: {
  first: StreamAttempt<T>;
  openStream: () => Promise<StreamAttempt<T>>;
  canRetry: () => boolean;
  isUserAborted: () => boolean;
  onRetry: () => void;
}): ReadableStream<T> {
  let current = input.first;
  let emitted = false;
  const buffer: T[] = [];
  const flush = (controller: ReadableStreamDefaultController<T>): void => {
    for (const part of buffer) controller.enqueue(part);
    buffer.length = 0;
  };

  return new ReadableStream<T>({
    async pull(controller) {
      while (true) {
        try {
          const { done, value } = await current.reader.read();
          if (done) {
            current.deadline.clear();
            flush(controller);
            controller.close();
            return;
          }
          buffer.push(value);
          if (isContentOrTerminalPart(value)) {
            flush(controller);
            emitted = true;
            return;
          }
        } catch (error) {
          current.deadline.clear();
          const retryable =
            !emitted &&
            current.deadline.timedOut() &&
            !input.isUserAborted() &&
            input.canRetry();
          if (!retryable) {
            controller.error(error);
            return;
          }
          // 丢弃这次尝试攒下的「开始」标记，换新连接后从头再来。
          buffer.length = 0;
          input.onRetry();
          try {
            current = await input.openStream();
          } catch (nextError) {
            controller.error(nextError);
            return;
          }
        }
      }
    },
    cancel(reason) {
      current.deadline.clear();
      buffer.length = 0;
      return current.reader.cancel(reason);
    },
  });
}

/**
 * 这些 part 只是「即将开始」的标记，还没产生正文，缓冲它们以便安全重试。
 * 超时重试与模型 fallback 共用这一个判断，避免两份清单走岔。
 */
export function isContentOrTerminalPart(part: unknown): boolean {
  if (typeof part !== "object" || part === null) return true;
  const type = (part as { type?: unknown }).type;
  switch (type) {
    case "stream-start":
    case "response-metadata":
    case "text-start":
    case "reasoning-start":
    case "tool-input-start":
    case "raw":
      return false;
    default:
      return true;
  }
}
