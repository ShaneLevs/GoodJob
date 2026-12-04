/**
 * Wire protocol of a provider. Each one maps to a different AI SDK adapter
 * factory, which is why it is stored per provider instead of per model.
 */
export type ProviderProtocol =
  | "openai-chat"
  | "openai-responses"
  | "anthropic-messages"
  | "google-generative-ai";

export interface ModelEntry {
  /** Value sent as `model` in the request. */
  id: string;
  /** Display name; falls back to `id` when empty. */
  name: string;
  enabled: boolean;
  /**
   * 上下文窗口（token）：Agent 的对话预算由它决定——不再按「保留最近 12 条」截尾，
   * 而是用到约 90% 就把更早的消息压进摘要。缺省 200K（DEFAULT_CONTEXT_WINDOW）。
   */
  contextWindow: number;
  /** 单次回复的输出上限（token），同时从上下文里预留这么多空间。缺省 64K。 */
  maxOutputTokens: number;
  vision?: boolean;
  /** 推理模型：勾上才会把思考等级发给供应商，也才会显示思考过程。 */
  reasoning?: boolean;
}

/** One model provider as stored in `<workspace>/models.json`. */
export interface ProviderConfig {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseURL: string;
  enabled: boolean;
  models: ModelEntry[];
}

/**
 * 对话要调用的模型。设置页不再提供这个选择（那里只管"有哪些模型可用"），
 * 将来由对话侧的模型选择器写入。
 */
export interface ModelSelection {
  providerId: string;
  modelId: string;
}

/** Provider as seen by the renderer: the API key itself never crosses the bridge. */
export interface PublicProvider extends ProviderConfig {
  hasApiKey: boolean;
}

/** The model the chat will actually call, plus whether it is usable yet. */
export interface ActiveModel {
  providerId: string;
  providerName: string;
  modelId: string;
  name: string;
  /** False when the provider needs an API key that has not been stored. */
  ready: boolean;
  /** 推理模型：输入框才显示思考等级选项。 */
  reasoning: boolean;
  /** 视觉输入：图片会随用户消息交给模型，否则只保存文件。 */
  vision: boolean;
}

export interface ModelsConfig {
  version: number;
  defaultModel: ModelSelection | null;
  providers: PublicProvider[];
  activeModel: ActiveModel | null;
  /** False when the OS keychain is unavailable, so keys cannot be encrypted. */
  canStoreKey: boolean;
}

/**
 * 从供应商接口读回来的模型条目（设置页「从接口获取」的候选列表）。
 * 只带能确定的信息：接口没给的能力（推理 / 视觉）不回填，交给用户自己勾。
 */
export interface RemoteModelInfo {
  /** 要填进模型 ID 的那个值（已去掉 Google 的 `models/` 前缀）。 */
  id: string;
  /** 接口给的展示名（Anthropic `display_name` / Google `displayName`），缺省等于 id。 */
  name: string;
  /** 接口报的上下文窗口（token），没报就不带。 */
  contextWindow?: number;
}

/**
 * 一条结构化的预检结论（对齐 BossHunter `web/preflight.py` 的形状）：
 * 设置页据此逐条显示「哪一项没过、去哪改」，而不是只给一句话结论。
 */
export interface ModelProbeFinding {
  id: string;
  title: string;
  status: "pass" | "warning" | "error";
  message: string;
  detail: string;
  /** 该去哪改（设置页的分区提示，如「模型设置 → Base URL」）。 */
  action: string;
}

/** 「测试连接」的回执：一句话结论 + 耗时 + 逐项预检。 */
export interface ModelProbeResult {
  ok: boolean;
  message: string;
  latencyMs?: number;
  /** 逐项预检（配置完整度 / 端点 / 鉴权 / 回复）；旧调用方只看 ok + message。 */
  checks?: ModelProbeFinding[];
}

export interface ProviderDraft extends ProviderConfig {
  /** `undefined` keeps the stored key, `null` clears it, a string replaces it. */
  apiKey?: string | null;
}

export interface ModelsDraft {
  /**
   * 省略表示"保持原值"。设置页只维护供应商与模型清单，对话用哪个模型由对话侧自己决定，
   * 所以这里不再由设置页写入。
   */
  defaultModel?: ModelSelection | null;
  providers: ProviderDraft[];
}
