import type { ChatFocus, PanelRef } from "./panel";

/** 让 `PanelRef` 可以被从 chat 模块一并取到（右栏页签与「当前视图」共用一份）。 */
export type { PanelRef };

/**
 * 会话场景：决定这条对话用哪套指令、工具与技能。
 * 只有两个：`agent` 是唯一的主 Agent 对话（简历 / 岗位 / 公司都在这条对话里做，
 * 数据在右栏面板里看）；`interview:<id>` 是一场模拟面试（独立人格 + 语音）。
 *
 * 旧版的 resume / companies / jobs / job:<id> 四个模块会话已下线：数据没变，
 * 只是入口收敛到一个 Agent。`job:<id>` 仍作为子 agent 的内部 key 存在
 * （见 `subagentConversationKey`），但不接受渲染层拼写。
 */
export type ConversationScope = "agent" | `interview:${string}`;

/**
 * 会话 key：`<scope>` 是旧版本留下 / 当前默认对话，`<scope>#<threadId>`
 * 是用户新建的独立对话。落盘文件名对 key 做 encodeURIComponent。
 * 「对话」通用页已移除（产品决策：独立聊天不在规划内）。
 */
export type ConversationKey = ConversationScope | `${ConversationScope}#${string}`;

/** key 与场景之间的分隔符。`:` 仍用于 scope 内部（job / interview）。 */
const THREAD_SEPARATOR = "#";

/** 从会话 key 取场景（去掉 `#threadId` 后缀）。 */
export function conversationScope(key: string): ConversationScope {
  const at = key.indexOf(THREAD_SEPARATOR);
  return (at < 0 ? key : key.slice(0, at)) as ConversationScope;
}

/** 从会话 key 取线程 id；旧版单会话 key 返回 null。 */
export function conversationThreadId(key: string): string | null {
  const at = key.indexOf(THREAD_SEPARATOR);
  return at < 0 ? null : key.slice(at + THREAD_SEPARATOR.length);
}

/** 拼一个带线程 id 的新会话 key。 */
export function conversationKeyFor(scope: ConversationScope, threadId: string): ConversationKey {
  return `${scope}${THREAD_SEPARATOR}${threadId}`;
}

/** IPC 入参校验：只接受登记过的场景，避免渲染层拼出任意落盘路径。 */
export function isConversationScope(value: unknown): value is ConversationScope {
  if (typeof value !== "string") return false;
  if (value === "agent") return true;
  return /^interview:[A-Za-z0-9_-]+$/.test(value);
}

/** 从复合 key 里取岗位 id；不是 job 会话时返回 null。 */
export function jobKeyTarget(key: ConversationKey): string | null {
  const scope = conversationScope(key);
  return scope.startsWith("job:") ? scope.slice("job:".length) : null;
}

/** 从复合 key 里取面试 id；不是 interview 会话时返回 null。 */
export function interviewKeyTarget(key: ConversationKey): string | null {
  const scope = conversationScope(key);
  return scope.startsWith("interview:") ? scope.slice("interview:".length) : null;
}

/**
 * 一条消息的时间与终态（AI SDK `UIMessage.metadata` 的内容）。
 *
 * 时间一律是 UTC ISO（`new Date().toISOString()`），只有显示时才按本机时区
 * 格式化——存本地时间串会在换时区后读错。旧消息没有这两个字段，界面显示 `—`，
 * 不现算时间伪造。
 */
export interface MessageMeta {
  /** 用户消息：点发送那一刻的 ISO 时间。 */
  sentAt?: string;
  /** 助手消息：本轮终态的 ISO 时间。 */
  endedAt?: string;
  /** 助手消息的终态（AI SDK onFinish 的 isAbort / isError）。 */
  outcome?: "completed" | "stopped" | "failed";
  /** 助手消息：本轮耗时（毫秒）。 */
  durationMs?: number;
}

/**
 * 会话消息的线上形态 —— 与 AI SDK 的 UIMessage 结构兼容。
 * shared 保持零依赖，所以 parts 用 unknown 承载，渲染层再断言回 UIMessage。
 */
export interface WireMessage {
  id: string;
  role: "system" | "user" | "assistant";
  parts: unknown[];
  /**
   * 消息元数据（AI SDK UIMessage.metadata 的线形态，见 `MessageMeta`）。
   * 渲染层在发送时写 `sentAt`，run 结束时给助手消息写 `endedAt / outcome / durationMs`。
   */
  metadata?: unknown;
}

/**
 * 过期审批的说明。写进工具 part 的 `approval.reason`：卡片消失、工具行显示
 * 「已取消」时，用户展开还能读到为什么没有执行。
 */
export const STALE_APPROVAL_REASON =
  "这次审批已经过期：等待确认时对话已经继续，脚本没有执行。需要时会重新询问。";

/** 工具执行被打断（应用关闭 / 对话被中止）时的错误正文。 */
export const INTERRUPTED_TOOL_TEXT = "这次执行被打断了，工具没有跑完（应用关闭或对话被中止）。";

/** 结构化的工具 part 视图：只取修历史要用的字段。 */
interface ToolPartView {
  type: string;
  state?: unknown;
  approval?: Record<string, unknown> | null;
}

export interface RepairToolHistoryOptions {
  /**
   * 连「最后一条助手消息里参数已到、还没有结果」的工具调用也一起修。
   * 只给发送前用：那一刻这条会话没有正在跑的 run，`input-available` 一定是
   * 上一次被打断留下的，原样交给模型会报「Tool result is missing」。
   */
  repairActiveToolInput?: boolean;
}

/**
 * 修补「停在半路的工具调用」，让历史永远能交给模型。
 *
 * AI SDK 的审批续跑只认**最后一条消息**里的审批响应（见 `collectToolApprovals`），
 * 更早的 `approval-responded` 不会被重放；它们留下的 assistant tool-call 没有对应
 * tool-result，下一轮请求就会被 `MissingToolResultsError` 顶回来（整条对话从此发不出去）。
 * 收件箱回执自动续跑、用户先点了较早那条「批准」，都会造出这种历史。
 *
 * 规则：
 * - 不在最后一条助手消息里的「等待批准 / 已批准 / 参数已到」→ 收成终态（取消 / 中断）；
 * - 最后一条助手消息保持原样：那里的审批正是 SDK 这一轮要执行的；
 * - `input-streaming`（参数都没生成完，模型根本没看到）在非活动消息里直接丢掉。
 *
 * 纯函数、幂等：没有可修的就返回原数组（调用方据此判断要不要写回）。
 */
export function repairStaleToolParts(
  messages: WireMessage[],
  options: RepairToolHistoryOptions = {},
): WireMessage[] {
  const last = messages.length - 1;
  const activeAssistant = last >= 0 && messages[last]?.role === "assistant" ? last : -1;
  let changed = false;

  const repaired = messages.map((message, index) => {
    if (message.role !== "assistant") return message;
    const active = index === activeAssistant;
    let partsChanged = false;
    const parts: unknown[] = [];

    for (const raw of message.parts) {
      if (typeof raw !== "object" || raw === null) {
        parts.push(raw);
        continue;
      }
      const part = raw as ToolPartView;
      if (typeof part.type !== "string" || !part.type.startsWith("tool-")) {
        parts.push(raw);
        continue;
      }
      const state = part.state;
      if (state === "input-streaming") {
        // 活动消息里正在生成参数：交给流继续；其余消息里是死掉的半截调用。
        if (active) parts.push(raw);
        else partsChanged = true;
        continue;
      }
      if (state === "approval-requested" || state === "approval-responded") {
        if (active) {
          parts.push(raw);
          continue;
        }
        partsChanged = true;
        parts.push({
          ...part,
          state: "output-denied",
          approval: { ...(part.approval ?? {}), approved: false, reason: STALE_APPROVAL_REASON },
        });
        continue;
      }
      if (state === "input-available" && (!active || options.repairActiveToolInput === true)) {
        partsChanged = true;
        parts.push({ ...part, state: "output-error", errorText: INTERRUPTED_TOOL_TEXT });
        continue;
      }
      parts.push(raw);
    }

    if (!partsChanged) return message;
    changed = true;
    return { ...message, parts };
  });

  return changed ? repaired : messages;
}

/** `chat:live` 快照：某个会话是否有 run 在跑 / 是否由 main 接管落盘。 */
export interface ChatLiveState {
  key: ConversationKey;
  /** 事件来源工作空间：渲染层用来丢掉切换瞬间的迟到事件。 */
  workspaceId?: string;
  running: boolean;
  /** true = 渲染层离开过这个工作空间，main 正在落盘，页面回来时只能看不能发。 */
  owned: boolean;
  /** 已累积的助手消息（线形态）；没有在跑时为 null。 */
  message: WireMessage | null;
}

/** 模型上下文的出厂默认值：窗口 200K，单次回复最多 64K。 */
export const DEFAULT_CONTEXT_WINDOW = 200_000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 64_000;

/**
 * 思考等级（输入框里的那个选项）：映射到 AI SDK 顶层 `reasoning` 参数，
 * 由各供应商适配层翻成自己的字段（OpenAI 的 reasoning_effort、Anthropic 的预算等）。
 */
export type ReasoningEffort = "low" | "medium" | "high";

/** 默认思考等级（新建会话 / 老会话没有记录时）。 */
export const DEFAULT_REASONING_EFFORT: ReasoningEffort = "medium";

/**
 * 读出消息的时间元数据（`MessageMeta` 的收窄视图）。metadata 的线形态是 unknown：
 * 旧消息没有 / 内容坏了都要当成空，不能抛。
 */
export function messageMetaOf(metadata: unknown): MessageMeta {
  if (typeof metadata !== "object" || metadata === null) return {};
  const record = metadata as Record<string, unknown>;
  const meta: MessageMeta = {};
  if (typeof record.sentAt === "string") meta.sentAt = record.sentAt;
  if (typeof record.endedAt === "string") meta.endedAt = record.endedAt;
  if (record.outcome === "completed" || record.outcome === "stopped" || record.outcome === "failed") {
    meta.outcome = record.outcome;
  }
  if (typeof record.durationMs === "number") meta.durationMs = record.durationMs;
  return meta;
}

export interface ConversationState {
  key: ConversationKey;
  messages: WireMessage[];
  title: string | null;
  updatedAt: string | null;
  /**
   * 这份会话属于哪个工作空间。渲染层写回时原样带回来，main 用它挡掉「切工作空间
   * 之后旧页面才把收尾消息写进来」的串区写入。
   */
  workspaceId: string;
}

/** 历史对话列表里的一项（不含消息正文）。 */
export interface ConversationThreadSummary {
  key: ConversationKey;
  /** 第一条用户消息的摘要；还没发消息时为 null。 */
  title: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  messageCount: number;
  /** 归档时间（ISO）；未归档为 null。归档后不出现在普通列表里。 */
  archivedAt: string | null;
}

/**
 * 历史对话列表的状态提示：主 Agent 一轮 run / 后台工作流是否在跑。
 * 列表每行靠它显示「对话进行中 / 工作流运行中 / 排队中」。
 */
export interface ConversationThreadStatus {
  key: ConversationKey;
  /** 主 Agent 这一轮还在流式 / 执行工具。 */
  running: boolean;
  /** 后台工作流：running = 正在执行；queued = 有排队等前一条结束。 */
  workflow: "running" | "queued" | null;
}

/** 对话元数据变更（归档 / 恢复 / 自动标题）：列表与状态提示据此刷新。 */
export interface ConversationChangedEvent {
  key: ConversationKey;
  workspaceId: string;
}

/** 设置 → 归档记录里的一项（按工作空间切换查看）。 */
export interface ArchivedConversationSummary extends ConversationThreadSummary {
  workspaceId: string;
  workspaceName: string;
  scope: ConversationScope;
  /** 归档时间；这里恒为 ISO 字符串。 */
  archivedAt: string;
}

/** 渲染层 → main 的一次 agent run：messages 是含新用户消息的完整 UI 历史。 */
export interface ChatSendPayload {
  key: ConversationKey;
  runId: string;
  messages: WireMessage[];
  /** 本次 run 的思考等级；不传则用默认值（medium）。只在推理模型上生效。 */
  effort?: ReasoningEffort;
  /**
   * 用户此刻在看的面板（右栏）与列表筛选条件。main 会把它翻成一段「当前视图」，
   * **作为请求时的附注贴在当轮最后一条 user 消息末尾**（不进系统提示词，否则每切一次
   * 页签前缀缓存就整段失效）。让模型知道"这个岗位""这份简历"指谁、列表已经筛了什么。
   * 不传时按没有面板处理。
   */
  focus?: ChatFocus;
}

/**
 * 上下文用量（`chat:context` 的返回）：token 数为估算值（按字符数折算），
 * 只用于展示与压缩判定，不是供应商账单上的数字。
 */
export interface ContextUsage {
  /** 模型的上下文窗口（token）。 */
  limit: number;
  /** 单次回复预留的输出上限（token）。 */
  maxOutputTokens: number;
  /** 到多少就自动压缩（全局阈值百分比 × 窗口，并为输出预留空间）。 */
  threshold: number;
  /** 指令（系统提示 + 记忆 + 摘要）占用的 token。 */
  instructions: number;
  /** 会送进模型的消息里，用户 / 工具结果的 token。 */
  input: number;
  /** 助手正文的 token。 */
  output: number;
  /** 思考内容的 token。 */
  reasoning: number;
  /** 合计 = instructions + input + output + reasoning。 */
  used: number;
  /** 已被压缩进摘要的消息条数。 */
  summarizedMessages: number;
}

/**
 * 自动切换模型时随消息落盘的一条提示（UI 的 `data-model-fallback` part）。
 * `convertToModelMessages` 默认忽略未知 data part，不会进模型上下文。
 */
export interface ModelFallbackNoticeData {
  from: { providerName: string; modelName: string };
  to: { providerName: string; modelName: string };
  /** 失败原因（已截断，可直接展示 / 悬停查看）。 */
  reason: string;
}

/** main → 渲染层的流事件：chunk 是 UIMessageChunk（可序列化线协议）；done 表示 run 结束。 */
export type ChatStreamEvent =
  | { key: ConversationKey; runId: string; type: "chunk"; chunk: unknown }
  | { key: ConversationKey; runId: string; type: "done" };

/**
 * 一次上传的回执：文件已原样复制进**当前对话**的 `uploads/<对话 key>/` 目录。
 * 消息里只带文件名，内容由 Agent 用工具自行读取（不再把全文塞进消息）。
 */
export interface UploadedFileMeta {
  /** 落盘后的文件名；与所选文件同名，重名时自动加 `-2` / `-3` 后缀。 */
  fileName: string;
  /** 文件大小（字节）。 */
  size: number;
}

/** 图片扩展名（不含点）：缩略图、视觉模型与文件选择框的「图片」过滤器共用。 */
export const UPLOAD_IMAGE_EXTENSIONS = ["png", "jpg", "jpeg"] as const;

/** 文档扩展名（不含点）：文件选择框的「文档」过滤器用。 */
export const UPLOAD_DOCUMENT_EXTENSIONS = [
  "pdf",
  "docx",
  "pptx",
  "xlsx",
  "md",
  "markdown",
  "txt",
  "csv",
] as const;

/**
 * 上传支持的扩展名白名单（不含点、小写）。「+」文件选择框的过滤器、输入框粘贴校验、
 * main 侧落盘校验都读这一份——同一种能力写三套白名单，迟早会漂移。
 */
export const UPLOAD_EXTENSIONS = [
  ...UPLOAD_DOCUMENT_EXTENSIONS,
  ...UPLOAD_IMAGE_EXTENSIONS,
] as const;

/** 给界面用的格式说明，与上面的白名单一一对应。 */
export const UPLOAD_FORMAT_HINT = "PDF / Word / PowerPoint / Excel / Markdown / 文本 / CSV / 图片";

/** 单个上传文件的大小上限：参考文件用不着更大，挡住误选的安装包 / 视频。 */
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/**
 * 单次（一条消息）最多带几个附件。「+」选择框与输入框粘贴共用这一个数：
 * 选多了 / 粘多了只收前几个，其余明确提示，避免一次塞十几份 JD 把上下文占满。
 */
export const MAX_UPLOAD_FILES = 5;

/** 超出数量上限时给用户看的统一口径。 */
export const UPLOAD_FILE_LIMIT_HINT = `一次最多带 ${MAX_UPLOAD_FILES} 个文件`;

/** 能预览缩略图、能交给视觉模型的图片扩展名。 */
const IMAGE_UPLOAD_EXTENSIONS = new Set(
  UPLOAD_IMAGE_EXTENSIONS.map((ext) => `.${ext}`),
);

/** 上传文件名是否是上面这几种图片（大小写不敏感）。 */
export function isImageUploadName(fileName: string): boolean {
  const dot = fileName.lastIndexOf(".");
  return dot >= 0 && IMAGE_UPLOAD_EXTENSIONS.has(fileName.slice(dot).toLowerCase());
}

/** 文件名是否在上传白名单里（大小写不敏感；没有扩展名一律不收）。 */
export function isSupportedUploadName(fileName: string): boolean {
  const dot = fileName.lastIndexOf(".");
  if (dot < 0) return false;
  const ext = fileName.slice(dot + 1).toLowerCase();
  return (UPLOAD_EXTENSIONS as readonly string[]).includes(ext);
}

/**
 * 粘贴进输入框的文件：内容随 IPC 一起发（Electron 32 起渲染层拿不到
 * `File.path`），main 按当前对话 `uploads/<key>/` 的规则落盘后返回 `UploadedFileMeta`。
 */
/**
 * 「+」选择框的回执：`skipped` 是因为超出数量上限而没有被落盘的个数，
 * 由渲染层拼成提示（取消选择时整个回执为 null）。
 */
export interface UploadPickResult {
  uploaded: UploadedFileMeta[];
  skipped: number;
}

export interface PastedUploadFile {
  /** 文件名；截图这类没有名字的由渲染层按 MIME 补一个。 */
  name: string;
  bytes: Uint8Array;
}
