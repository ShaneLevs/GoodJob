/**
 * Wire protocol of a provider. Each one maps to a different AI SDK adapter
 * factory, which is why it is stored per provider instead of per model.
 */
export type ProviderProtocol =
  | "openai-chat"
  | "openai-responses"
  | "anthropic-messages"
  | "google-generative-ai";

/** 模型能读 / 能写的模态（models.dev 的 modalities 字段）。 */
export type ModelModality = "text" | "image" | "pdf" | "audio" | "video";

/** 全局自动压缩阈值：百分比，默认 50%（用户可在模型设置里统一调整）。 */
export const DEFAULT_COMPACTION_THRESHOLD = 50;
export const MIN_COMPACTION_THRESHOLD = 10;
export const MAX_COMPACTION_THRESHOLD = 95;

export interface ModelEntry {
  /** Value sent as `model` in the request. */
  id: string;
  /** Display name; falls back to `id` when empty. */
  name: string;
  enabled: boolean;
  /**
   * 上下文窗口（token）：Agent 的对话预算由它决定——不再按「保留最近 12 条」截尾，
   * 而是达到全局设定的压缩阈值（默认 50%）就把更早的消息压进摘要。
   * 缺省 200K（DEFAULT_CONTEXT_WINDOW）。
   */
  contextWindow: number;
  /** 单次回复的输出上限（token），同时从上下文里预留这么多空间。缺省 64K。 */
  maxOutputTokens: number;
  /** 图片输入；等价于 inputModalities 里有 image（保留给旧配置和 Agent 读图判断）。 */
  vision?: boolean;
  /** 推理模型：勾上才会把思考等级发给供应商，也才会显示思考过程。 */
  reasoning?: boolean;
  /** 输入模态。缺省按 ["text"] 处理。 */
  inputModalities?: ModelModality[];
  /** 输出模态。缺省按 ["text"] 处理。 */
  outputModalities?: ModelModality[];
  /** 支持函数调用（Agent 的工具循环依赖它）。 */
  toolCall?: boolean;
  /** 支持结构化输出（JSON schema）。 */
  structuredOutput?: boolean;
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
 * 一个「供应商 + 模型」的组合。用于两处默认选择：对话默认（设置页与对话区
 * 的模型下拉都写它）与子 Agent 默认。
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
  /** 对话默认预选的模型（新对话的起点）；null 表示自动取第一个可用模型。 */
  defaultModel: ModelSelection | null;
  /**
   * 子 Agent 的默认模型（派发的 resume / companies / jobs / job 子任务用它当起点）；
   * null 表示跟随 `defaultModel`。
   */
  subagentModel: ModelSelection | null;
  providers: PublicProvider[];
  activeModel: ActiveModel | null;
  /**
   * 全局自动压缩阈值（百分比，10–95，默认 50）：对话用到模型上下文窗口的
   * 这个比例时，就把更早的消息压进摘要。所有模型共用一份。
   */
  compactionThreshold: number;
  /**
   * 主模型调用失败时自动切换到下一个候选（默认开）。候选顺序就是设置页里
   * 供应商 / 模型列表的顺序；切换只对当前对话生效，不改 `defaultModel`。
   */
  autoFallback: boolean;
  /** False when the OS keychain is unavailable, so keys cannot be encrypted. */
  canStoreKey: boolean;
}

/** 查 models.dev 模型库的入参：模型 ID + 当前供应商（用来在同一 ID 的多个来源里排序）。 */
export interface ModelCatalogQuery {
  modelId: string;
  providerName?: string;
  baseURL?: string;
}

/**
 * models.dev 返回的模型基础信息。设置页选中 / 输入模型 ID 后用它自动填表单：
 * 展示名、上下文窗口、输出上限、输入输出模态与能力开关。
 */
export interface ModelCatalogInfo {
  /** models.dev 里的模型 ID。 */
  id: string;
  name: string;
  /** models.dev 的供应商 key（如 anthropic / openai / openrouter）。 */
  providerId: string;
  providerName: string;
  description?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  inputModalities: ModelModality[];
  outputModalities: ModelModality[];
  /** 思考 / 推理模型。 */
  reasoning: boolean;
  /** 图片输入（= inputModalities 里含 image）。 */
  vision: boolean;
  /** 函数调用。 */
  toolCall: boolean;
  /** 结构化输出。 */
  structuredOutput: boolean;
  /** 文件 / PDF 附件输入。 */
  attachment: boolean;
  /** 支持 temperature 参数（false 表示固定值模型）。 */
  temperature: boolean;
  openWeights: boolean;
  knowledge?: string;
  releaseDate?: string;
  lastUpdated?: string;
  cost?: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
  };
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
   * 省略表示"保持原值"。设置页的「默认模型」用它落盘；对话区的模型下拉走
   * `models:select`（同一份字段，二选一即可）。
   */
  defaultModel?: ModelSelection | null;
  /** 省略表示保持原值；设置页的「子 Agent 默认模型」用它落盘。 */
  subagentModel?: ModelSelection | null;
  providers: ProviderDraft[];
  /** 省略表示保持原值；设置页的自动压缩滑块用它落盘。 */
  compactionThreshold?: number;
  /** 省略表示保持原值；设置页的自动切换开关用它落盘。 */
  autoFallback?: boolean;
}
