import { APICallError, NoObjectGeneratedError } from "ai";

/**
 * 评分失败的分类（P6-D）。
 *
 * 为什么需要分类：现在任务失败只把原始错误文本丢给用户（「AI_APICallError: …」），
 * 用户不知道该改设置还是该等一会儿。这里按 AI SDK 的错误类型分流，给出**可执行**的
 * 下一步。**不自拼 HTTP 判断**：`APICallError` 已经带 `statusCode` / `isRetryable`，
 * 自己正则匹配错误文本会在换供应商时悄悄失效。
 *
 * 纯函数（只依赖 `ai` 的错误类型），可在 jiti 冒烟里直跑。
 */

export type ScoringErrorKind =
  | "invalid_output"
  | "truncated"
  | "auth"
  | "rate_limited"
  | "network"
  | "aborted"
  | "unknown";

export interface ScoringErrorClass {
  kind: ScoringErrorKind;
  /** 换一次参数重试可能成功（截断、网络）。结构不合法走纠正重试，不在这里。 */
  retryable: boolean;
  /** 给用户看的下一步（一句话，能直接照做）。 */
  hint: string;
}

export function classifyScoringError(error: unknown): ScoringErrorClass {
  if (NoObjectGeneratedError.isInstance(error)) {
    if (error.finishReason === "length") {
      return {
        kind: "truncated",
        retryable: true,
        hint: "模型输出被截断：已自动放宽输出上限重试一次；仍失败就精简简历或换上下文更大的模型。",
      };
    }
    return {
      kind: "invalid_output",
      retryable: false,
      hint: "模型返回的 JSON 不符合评分结构：已自动纠正重试一次；仍失败就换一个支持结构化输出更稳的模型。",
    };
  }

  if (APICallError.isInstance(error)) {
    const status = error.statusCode;
    if (status === 401 || status === 403) {
      return {
        kind: "auth",
        retryable: false,
        hint: "鉴权失败：去「设置 → 模型设置」检查这个供应商的 API Key 是否有效、有没有额度。",
      };
    }
    if (status === 429) {
      return {
        kind: "rate_limited",
        retryable: false,
        hint: "被限流：SDK 已经退避重试过，仍失败就等几分钟再点重跑，或换一个模型。",
      };
    }
    return {
      kind: "network",
      retryable: true,
      hint: "请求失败：检查 Base URL 与网络；已自动重试一次。",
    };
  }

  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return { kind: "aborted", retryable: false, hint: "请求被取消或超时。" };
  }

  return { kind: "unknown", retryable: false, hint: "" };
}

/** 把分类结果拼成任务失败信息：保留原始错误（便于排查）+ 一句可执行的下一步。 */
export function describeScoringFailure(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  const meta = classifyScoringError(error);
  return meta.hint === "" ? raw : `${raw}（${meta.hint}）`;
}
