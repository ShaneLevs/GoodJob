import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";

import type { ModelsStore, ResolvedModel } from "../stores/models";
import { GOODJOB_USER_AGENT } from "../user-agent";
import { withLogging, type LogContext } from "../logging/middleware";
import {
  withModelFallback,
  type ModelCandidate,
  type ModelFallbackCallbacks,
} from "./model-fallback";
import { withCallTimeout } from "./model-timeout";

/**
 * 给 AI SDK 拼出的 `user-agent` 统一打上仓库标识。所有经 AI SDK 的模型调用
 * （ToolLoopAgent 与普通 generateText / streamText）都会经过这里：
 * - `ToolLoopAgent` 追加的 `ai-sdk-agent/tool-loop` 直接去掉；
 * - 仓库标识始终放在最前面，普通调用也会补上，且不会重复；
 * - 其余 SDK 标记（`ai/<version>` 等）保持原样，升级排查时还要靠它们。
 */
const identifyAgent: typeof fetch = async (input, init) => {
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
  const userAgent = headers.get("user-agent") ?? "";
  const rest = userAgent
    .split(/\s+/)
    .filter((part) => part !== "" && part !== GOODJOB_USER_AGENT && !part.startsWith("ai-sdk-agent/"));
  headers.set("user-agent", [GOODJOB_USER_AGENT, ...rest].join(" "));
  return input instanceof Request
    ? fetch(new Request(input, { ...init, headers }))
    : fetch(input, { ...init, headers });
};

/**
 * ModelsStore → AI SDK 模型实例的小工厂。会话流式（AgentRuntime）与后台任务
 * （TaskManager）都从这里拿模型，供应商支持只维护这一处。
 *
 * 传入 `ctx` 时给模型挂上运行日志中间件（`logging/middleware.ts`）：一次 AI
 * 调用记 `ai:request` / `ai:response` 两行。不传则不记（例如只需要模型的类型）。 
 *
 * Maps a stored provider onto its AI SDK adapter. The four protocols differ only
 * in these constructor calls, so adding a new one is a case here plus a preset entry.
 */
export function createLanguageModel(target: ResolvedModel, ctx?: LogContext): LanguageModel {
  // 传输层的两道保险，与 Agent 的步数 / 总时长无关：
  // - withCallTimeout（内层）：单次接口调用 15 分钟，超时换新连接重试；
  // - withLogging（外层）：一次逻辑调用记 request / response，重试算在同一条里。
  const model = withCallTimeout(buildModel(target), ctx);
  return ctx === undefined
    ? model
    : withLogging(model, ctx, { providerName: target.providerName });
}

export interface LanguageModelChainOptions extends ModelFallbackCallbacks {
  /** 运行日志上下文：每个候选各自挂 timeout + logging。 */
  ctx?: LogContext;
  /** 测试用替身：替换「ResolvedModel → 模型实例」的默认组装。 */
  build?: (target: ResolvedModel) => LanguageModel;
}

/**
 * 候选链版本的模型组装：每个候选各自挂 timeout + logging，最外层挂 fallback。
 * 与 `createLanguageModel` 的区别只在「失败后换下一个」；单候选时行为完全一致。
 */
export function createLanguageModelChain(
  targets: ResolvedModel[],
  options: LanguageModelChainOptions = {},
): LanguageModel {
  const build = options.build ?? ((target: ResolvedModel) => createLanguageModel(target, options.ctx));
  const candidates: ModelCandidate[] = targets.map((target) => ({
    target,
    model: build(target) as ModelCandidate["model"],
  }));
  return withModelFallback(candidates, {
    onSwitch: options.onSwitch,
    onSuccess: options.onSuccess,
  });
}

function buildModel(target: ResolvedModel): LanguageModel {
  const { baseURL, apiKey, modelId, providerName: name } = target;

  switch (target.protocol) {
    case "anthropic-messages": {
      const provider = createAnthropic({ baseURL, apiKey, name, fetch: identifyAgent });
      return provider(modelId);
    }
    case "google-generative-ai": {
      const provider = createGoogleGenerativeAI({ baseURL, apiKey, name, fetch: identifyAgent });
      return provider(modelId);
    }
    case "openai-responses": {
      const provider = createOpenAI({ baseURL, apiKey, name, fetch: identifyAgent });
      return provider.responses(modelId);
    }
    default: {
      // OpenAI-compatible Chat Completions：最通用的中转 / 本地模型格式。
      // 这里刻意用 openai-compatible 而不是 @ai-sdk/openai 的 .chat()：后者只解析
      // delta.content / tool_calls / annotations，把中转站塞在同一条 delta 里的
      // reasoning_content（DeepSeek 系、各家 thinking 模型都这么发）整段丢掉，
      // 界面上就永远看不到「思考内容」。openai-compatible 会把它转成 reasoning part。
      const provider = createOpenAICompatible({ baseURL, apiKey, name, fetch: identifyAgent });
      return provider.chatModel(modelId);
    }
  }
}

/** 解析当前要用的模型；未配置 / 缺 Key 时抛出的错误信息直接面向用户。 */export async function requireActiveModel(models: ModelsStore): Promise<ResolvedModel> {
  const target = await models.resolveActive();
  if (target === null) {
    throw new Error("还没有可用的模型（llm_not_configured）。请先在设置里添加并启用一个供应商和模型。");
  }
  if (target.missingApiKey) {
    throw new Error(`供应商「${target.providerName}」还没有填写 API Key，请先到设置里补上。`);
  }
  return target;
}

/**
 * 会话候选链的入口校验：链为空时按「没有模型 / 缺 Key / 能力不满足」给可操作的提示，
 * 非空原样返回，方便在 `send` / 子 Agent 里直接 `const [target] = await ...`。
 */
export async function requireModelChain(
  models: ModelsStore,
  chain: ResolvedModel[],
): Promise<ResolvedModel[]> {
  if (chain.length > 0) return chain;
  const active = await models.resolveActive();
  if (active === null) {
    throw new Error("还没有可用的模型（llm_not_configured）。请先在设置里添加并启用一个供应商和模型。");
  }
  if (active.missingApiKey) {
    throw new Error(`供应商「${active.providerName}」还没有填写 API Key，请先到设置里补上。`);
  }
  return [active];
}
