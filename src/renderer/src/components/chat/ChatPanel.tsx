import { Fragment, useCallback, useEffect, useRef, useState, type RefObject } from "react";

import { ArrowLeftRight, BellRing, ChevronDown, ChevronUp, CircleAlert, LoaderCircle, MessageCircleDashed } from "lucide-react";

import type { ChatStatus, UIMessage } from "ai";
import type {
  ConversationKey,
  ModelFallbackNoticeData,
  ModelSelection,
  ModelsConfig,
  ReasoningEffort,
  SelectedSkillMeta,
  UploadedFileMeta,
} from "@shared/types";
import type { useVoiceInterview } from "@/components/modules/interview/use-voice-interview";
import { interviewKeyTarget, messageMetaOf } from "@shared/types";

import { Bubble, BubbleContent } from "@/components/ui/ai-elements/bubble";
import { Message, MessageContent } from "@/components/ui/ai-elements/message";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/ai-elements/message-scroller";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { formatDuration } from "@/lib/format";
import { cn } from "@/lib/utils";

import { AssistantMarkdown } from "./AssistantMarkdown";
import { ApprovalCard } from "./ApprovalCard";
import { Composer } from "./Composer";
import { ConversationToolbar } from "./conversation-toolbar";
import type { ConversationControl } from "./conversation-pane";
import { DispatchBar } from "./DispatchBar";
import { MessageMeta, StreamingStatus } from "./MessageMeta";
import { PlanBar } from "./PlanBar";
import type { QueuedMessageDraft } from "./QueuedMessageEditor";
import { QueuedMessages, type QueuedMessageItem } from "./QueuedMessages";
import { SubagentLiveDialog } from "./SubagentLiveDialog";
import { groupTraceParts, WorkBlock, type ToolPartView } from "./ToolTrace";
import { SkillChip } from "./SkillChip";
import { UploadAttachment } from "./UploadAttachment";
import { useDispatchBoard } from "./use-dispatch-board";
import { useTaskPlan } from "./use-task-plan";

interface ChatPanelProps {
  messages: UIMessage[];
  status: ChatStatus;
  errorText: string | null;
  models: ModelsConfig | null;
  /** 输入锁定（复盘生成中 / 失败等）：禁用输入、上传与发送。 */
  disabled?: boolean;
  /** 忙碌时继续发送并排队（仅主 Agent）。 */
  queueWhileBusy?: boolean;
  /** 已在排队区等待发送的用户消息。 */
  queuedMessages?: UIMessage[];
  /** 从排队区移除一条消息。 */
  onRemoveQueuedMessage?: (id: string) => void;
  /** 原地编辑一条排队消息（保留原顺序）。 */
  onEditQueuedMessage?: (id: string, draft: QueuedMessageDraft) => void;
  /** 中断当前回复并立即发送指定的排队消息。 */
  onSendQueuedNow?: (id: string) => void;
  onSend: (
    text: string,
    uploads: UploadedFileMeta[],
    effort: ReasoningEffort,
    skills: SelectedSkillMeta[],
  ) => void;
  onStop: () => void;
  onSelectModel: (selection: ModelSelection) => void;
  /** 模型下拉里的「模型设置」跳转。 */
  onOpenModelSettings: () => void;
  /** 模型下拉右上角的自动压缩阈值（百分比）；不传时用默认值展示。 */
  onSetCompactionThreshold?: (value: number) => void;
  /** 是否允许压缩上下文：主 Agent 开放，模拟面试等场景关闭（不显示压缩按钮）。 */
  allowCompaction?: boolean;
  
  /** 各模块的空状态文案。 */
  emptyTitle?: string;
  emptyDescription?: string;
  placeholder?: string;
  /**
   * 是否显示「+」上传：默认显示，所有会话都支持（文件落这个会话所属模块的
   * upload/，GoodJob 落工作空间 uploads/，Agent 用 upload_list / upload_read 读）。
   */
  allowUpload?: boolean;
  /** 主 Agent 页启用 `/` Skill 选择框；模拟面试等会话保持关闭。 */
  allowSkills?: boolean;
  /** 主 Agent 页：过长的用户消息默认折叠到 8 行，气泡内给展开按钮；模拟面试不折叠。 */
  collapseLongUserMessages?: boolean;
  /**
   * 工具审批（P3 M3）：「等待批准」的工具在上面的卡片上给批准 / 拒绝按钮，回填后自动续跑。
   * 不传时等待态只显示状态、不给按钮。
   */
  onApprovalResponse?: (approvalId: string, approved: boolean) => void;
  /**
   * 审批卡片上的「永久允许」：批准这次并打开「永久允许浏览器操作」。
   * 只对浏览器类动作显示；不传时卡片上只有批准 / 拒绝。
   */
  onApprovalAlwaysAllow?: (approvalId: string) => void;
  /** 会话 key：用来查上下文用量（用量只在 main 算，界面只展示 / 触发压缩）。 */
  conversationKey?: ConversationKey;
  /** 历史对话 / 新建对话入口；模拟面试保持单会话，不传。 */
  conversation?: ConversationControl;
  /**
   * 预填进输入框的内容（不自动发送）。消费一次后由父级清空，
   * 切换历史对话时不会再带进新会话。
   */
  initialDraft?: string | null;
  onInitialDraftConsumed?: () => void;
  /** 输入框上方的附加条（通用插槽；语音面试已内嵌进 Composer，不再走这里）。 */
  aboveComposer?: React.ReactNode;
  /** 运行中的语音面试控制器（只传状态给 Composer，渲染仍由同一个输入卡片负责）。 */
  voice?: ReturnType<typeof useVoiceInterview>;
  voiceDraftRef?: RefObject<boolean>;
  onOpenVoiceSettings?: () => void;
}

/** `data-upload` part 的宽松视图（UploadedFileMeta 的线上形态）。 */
interface UploadPartView {
  type: "data-upload";
  data: UploadedFileMeta;
}

/**
 * `data-inbox` part：一条子任务回执。它是「自动续跑」那一轮的起手消息，
 * 正文已经作为文本发给模型了；界面只画一张回执卡，不重复正文。
 * `headline` 是给人看的一行摘要（界面生成），`text` 是给模型看的全文。
 */
interface InboxPartView {
  type: "data-inbox";
  data: { text: string; headline?: string; ids?: string[] };
}

function inboxParts(message: UIMessage): InboxPartView[] {
  return message.parts.filter(
    (part) => (part as { type?: string } | undefined)?.type === "data-inbox",
  ) as unknown as InboxPartView[];
}

function messageText(message: UIMessage): string {
  return message.parts
    .filter((part): part is { type: "text"; text: string } => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

interface SkillPartView {
  type: "data-skill";
  data: SelectedSkillMeta;
}

/** 用户消息里选中的 Skill（`data-skill` part）。 */
function skillParts(message: UIMessage): SelectedSkillMeta[] {
  return message.parts
    .filter((part) => (part as { type?: string } | undefined)?.type === "data-skill")
    .map((part) => (part as unknown as SkillPartView).data);
}

function uploadParts(message: UIMessage): UploadedFileMeta[] {
  return message.parts
    .filter((part) => (part as { type?: string } | undefined)?.type === "data-upload")
    .map((part) => (part as unknown as UploadPartView).data);
}

/** run 结束时由 useModuleChat 写进 metadata 的本轮耗时；旧消息没有就是 null。 */
function durationOf(message: UIMessage): number | null {
  return messageMetaOf(message.metadata).durationMs ?? null;
}

/** 消息流里的系统事件行（居中细分隔线），与用户 / 助手消息区分开。 */
function CompactNoticeRow({ pending = false }: { pending?: boolean }) {
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-3 py-0.5 text-xs text-muted-foreground"
    >
      <span className="h-px w-10 bg-border" />
      <span className="inline-flex items-center gap-1.5">
        {pending && <LoaderCircle className="size-3 shrink-0 animate-spin" aria-hidden />}
        {pending ? "压缩中" : "上下文已压缩"}
      </span>
      <span className="h-px w-10 bg-border" />
    </div>
  );
}

/** `data-model-fallback` part：自动切换模型后留在消息里的系统提示。 */
interface ModelFallbackPartView {
  type: "data-model-fallback";
  data: ModelFallbackNoticeData;
}

function modelFallbackParts(message: UIMessage): ModelFallbackPartView[] {
  return message.parts.filter(
    (part) => (part as { type?: string } | undefined)?.type === "data-model-fallback",
  ) as unknown as ModelFallbackPartView[];
}

function ModelFallbackNoticeRow({ notice }: { notice: ModelFallbackNoticeData }) {
  const { from, to } = notice;
  return (
    <div
      role="status"
      className="flex items-center justify-center gap-2 px-4 py-0.5 text-xs text-muted-foreground"
      title={notice.reason}
    >
      <ArrowLeftRight className="size-3.5 shrink-0" />
      <span className="text-center">
        {from.providerName} / {from.modelName} 调用失败，本次对话已切换到 {to.providerName} /{" "}
        {to.modelName}
      </span>
    </div>
  );
}

/**
 * 一条子任务回执：居中、比消息窄、可折叠。回执是系统通知，不是用户发言，
 * 所以不给气泡样式，也不冒充任何一方。标题用界面生成的一行摘要（headline），
 * 展开后是完整正文（给模型的那份），两条路径共用同一份事实。
 */
function InboxReceipt({ headline, text }: { headline?: string; text: string }) {
  const [open, setOpen] = useState(false);
  const body = text.trim();
  const title = headline?.trim() !== undefined && headline.trim() !== "" ? headline : "子任务回执";
  return (
    <div className="mx-auto w-full max-w-xl rounded-lg border border-border/70 bg-muted/25 px-3 py-2 text-xs">
      <button
        type="button"
        className="flex w-full items-center gap-2 text-left text-muted-foreground"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
      >
        <BellRing className="size-3.5 shrink-0" />
        <span className="line-clamp-1 flex-1">{title}</span>
        {body !== "" && (
          <span className="shrink-0 text-[11px] text-muted-foreground/70">
            {open ? "收起" : "展开"}
          </span>
        )}
      </button>
      {open && body !== "" && (
        <pre className="mt-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-words font-sans text-[11px] leading-relaxed text-muted-foreground">
          {body}
        </pre>
      )}
    </div>
  );
}

/** busy 期间逐秒走的计数器：等首字节的空窗里给用户一个「还在动」的凭据。 */
function useBusySeconds(busy: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!busy) {
      setSeconds(0);
      return;
    }
    const startedAt = Date.now();
    const timer = setInterval(() => {
      setSeconds(Math.round((Date.now() - startedAt) / 1000));
    }, 500);
    return () => clearInterval(timer);
  }, [busy]);
  return seconds;
}

/**
 * 用户消息正文。主 Agent 对话里超过 8 行的长消息默认折叠，气泡内给展开 / 收起图标按钮；
 * 模拟面试（collapsible=false）原样展示。
 */
function UserBubbleText({ text, collapsible }: { text: string; collapsible: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const textRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!collapsible) {
      setOverflow(false);
      return;
    }
    const el = textRef.current;
    if (el === null) return;
    const measure = () => {
      const style = getComputedStyle(el);
      const fontSize = parseFloat(style.fontSize) || 14;
      const lineHeight = parseFloat(style.lineHeight) || fontSize * 1.625;
      setOverflow(el.getBoundingClientRect().height > lineHeight * 8 + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [collapsible, text]);

  const collapsed = collapsible && overflow && !expanded;

  return (
    <div className="min-w-0">
      <div
        style={collapsed ? { maxHeight: "calc(8 * 1.625em)", overflow: "hidden" } : undefined}
      >
        <span ref={textRef} className="whitespace-pre-wrap leading-relaxed">
          {text}
        </span>
      </div>
      {collapsible && overflow && (() => {
        const toggle = (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-label={expanded ? "收起消息" : "展开消息"}
            title={expanded ? "收起" : "展开全部"}
            className="inline-flex size-6 items-center justify-center rounded-md opacity-80 transition-colors hover:bg-white/15 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current/30"
          >
            {expanded ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
          </button>
        );
        return collapsed ? (
          <div className="relative mt-1">
            {/* 收起时在这一行里露出正文第 9 行：从清晰渐隐到透明，暗示下面还有内容可以展开。 */}
            <div
              aria-hidden
              className="overflow-hidden"
              style={{
                height: "1.625em",
                WebkitMaskImage: "linear-gradient(to bottom, #000 0%, transparent 100%)",
                maskImage: "linear-gradient(to bottom, #000 0%, transparent 100%)",
              }}
            >
              <span
                className="block whitespace-pre-wrap leading-relaxed"
                style={{
                  transform: "translateY(calc(-8 * 1.625em))",
                  // 右侧给展开按钮让出位置，文字往右渐隐。
                  WebkitMaskImage:
                    "linear-gradient(to right, #000 calc(100% - 28px), transparent 100%)",
                  maskImage: "linear-gradient(to right, #000 calc(100% - 28px), transparent 100%)",
                }}
              >
                {text}
              </span>
            </div>
            <div className="absolute top-1/2 right-0 flex -translate-y-1/2">{toggle}</div>
          </div>
        ) : (
          <div className="mt-1 flex justify-end">{toggle}</div>
        );
      })()}
    </div>
  );
}

export function ChatPanel({
  messages,
  status,
  errorText,
  models,
  disabled = false,
  queueWhileBusy = false,
  queuedMessages = [],
  onRemoveQueuedMessage,
  onEditQueuedMessage,
  onSendQueuedNow,
  onSend,
  onStop,
  onSelectModel,
  onOpenModelSettings,
  onSetCompactionThreshold,
  allowCompaction,
  aboveComposer,
  voice,
  voiceDraftRef,
  onOpenVoiceSettings,
  emptyTitle = "今天想找什么样的工作？",
  emptyDescription = "说说你的目标岗位、城市和年限，我来帮你梳理。",
  placeholder = "说说你想找什么岗位，或者直接问我",
  allowUpload = true,
  allowSkills = false,
  collapseLongUserMessages = false,
  onApprovalResponse,
  onApprovalAlwaysAllow,
  conversationKey,
  conversation,
  initialDraft = null,
  onInitialDraftConsumed,
}: ChatPanelProps) {
  const busy = status === "submitted" || status === "streaming";
  /** 上传落点与缩略图按对话隔离；没有 key 的旧调用回落到默认对话 key。 */
  const uploadKey: ConversationKey = conversationKey ?? "agent";
  /** 压缩只给主 Agent：模拟面试按场景按键判定关闭，也可以由调用方显式覆盖。 */
  const compactionEnabled =
    allowCompaction ??
    (conversationKey !== undefined && interviewKeyTarget(conversationKey) === null);

  // 只有「本次挂载后新加的用户消息」才带 scrollAnchor：
  // 上游 message-scroller 在同级子节点数量不变的变更（比如等待占位和首条正文在
  // 同一帧进出）里，会去把「还没被处理过的第一个 scrollAnchor」对齐到顶部；它
  // 挂载时不会把历史消息里的锚点标记成已处理，所以给每条历史用户消息都挂锚点
  // 时，Agent 工作中任何一次这种变更都会把对话突然滚回第一条消息，并从此钉在
  // 那里。历史消息交给默认的滚到底 / autoScroll 就行，新发出的消息仍靠锚点
  // 滚到「上一条露一点」的位置。
  const initialMessageIds = useRef<Set<string> | null>(null);
  if (initialMessageIds.current === null) {
    initialMessageIds.current = new Set(messages.map((message) => message.id));
  }
  const initialIds = initialMessageIds.current;
  let anchorMessageId: string | null = null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== "user") continue;
    if (initialIds.has(message.id)) break;
    if (
      messageText(message) !== "" ||
      uploadParts(message).length > 0 ||
      skillParts(message).length > 0
    ) {
      anchorMessageId = message.id;
      break;
    }
  }

  // 手动压缩在消息流里留一条界面级系统提示（不进会话、不进模型上下文）：
  // 开始时先挂一条带 loading 的「压缩中」，完成后原地换成「上下文已压缩」；失败则撤掉。
  // at 记录压缩时的消息条数，后续新消息会排在提示之后。
  const [compactNotices, setCompactNotices] = useState<
    Array<{ id: string; at: number; pending: boolean }>
  >([]);
  const compactNoticeSeq = useRef(0);
  const pendingCompactNoticeId = useRef<string | null>(null);
  const handleCompactStart = useCallback(() => {
    compactNoticeSeq.current += 1;
    const id = `compact-${Date.now()}-${compactNoticeSeq.current}`;
    pendingCompactNoticeId.current = id;
    setCompactNotices((prev) => [
      ...prev.filter((notice) => !notice.pending),
      { id, at: messages.length, pending: true },
    ]);
  }, [messages.length]);
  const handleCompacted = useCallback(() => {
    const pendingId = pendingCompactNoticeId.current;
    pendingCompactNoticeId.current = null;
    if (pendingId === null) {
      compactNoticeSeq.current += 1;
      setCompactNotices((prev) => [
        ...prev,
        {
          id: `compact-${Date.now()}-${compactNoticeSeq.current}`,
          at: messages.length,
          pending: false,
        },
      ]);
      return;
    }
    setCompactNotices((prev) =>
      prev.map((notice) => (notice.id === pendingId ? { ...notice, pending: false } : notice)),
    );
  }, [messages.length]);
  const handleCompactFailed = useCallback(() => {
    const pendingId = pendingCompactNoticeId.current;
    pendingCompactNoticeId.current = null;
    if (pendingId === null) return;
    setCompactNotices((prev) => prev.filter((notice) => notice.id !== pendingId));
  }, []);
  const renderNotices = (at: number) =>
    compactNotices
      .filter((notice) => notice.at === at)
      .map((notice) => <CompactNoticeRow key={notice.id} pending={notice.pending} />);

  // 发出后到首段可见内容出现前的空窗：用和助手页脚同一套「生成中」状态条，
  // 思考 / 首字节之前的等待期也有明确提示，而不是只有一句「正在思考…」。
  const lastMessage = messages.at(-1);
  const lastIsAssistant = lastMessage !== undefined && lastMessage.role === "assistant";
  const hasVisiblePart = (part: UIMessage["parts"][number]): boolean => {
    if (part.type === "text" || part.type === "reasoning") {
      return part.text.trim() !== "";
    }
    return part.type.startsWith("tool-");
  };
  const lastHasVisible = lastIsAssistant && lastMessage.parts.some(hasVisiblePart);
  const waiting = busy && !lastHasVisible;
  const busySeconds = useBusySeconds(busy);
  /*
   * 只有最后一条助手消息里的审批会被 AI SDK 执行（下一轮请求只重放这条消息里的
   * approval-response，见 convertToModelMessages / collectToolApprovals）。更早的
   * 审批已经过期：历史会被 repairStaleToolParts 收成「已取消」，这里也不给按钮，
   * 免得用户点了却没有工具真正执行。
   */
  const lastAssistantIndex = messages.reduce(
    (last, message, index) => (message.role === "assistant" ? index : last),
    -1,
  );

  const empty = messages.length === 0;
  // To Do 清单：主 Agent 长任务的工作计划，显示在输入框上方（可折叠）。
  const plan = useTaskPlan(conversationKey);
  // 后台派发活动：派发那一刻就出现，活干完、回执带进对话后退场。
  const activities = useDispatchBoard(conversationKey)?.activities ?? [];
  // 实时运行弹窗：按活动 id 打开（可带子任务 id 定位）；活动退场后弹窗自己保留最后一份快照。
  const [liveFocus, setLiveFocus] = useState<{ activityId: string; taskId: string | null } | null>(
    null,
  );
  const liveActivity = activities.find((activity) => activity.id === liveFocus?.activityId) ?? null;
  const openLive = useCallback((activityId: string, taskId?: string): void => {
    setLiveFocus({ activityId, taskId: taskId ?? null });
  }, []);
  // 手动终止某个子 Agent：只停这一个任务，回执仍会带回主对话。
  const abortDispatchTask = useCallback(
    (activityId: string, taskId: string): void => {
      if (conversationKey === undefined) return;
      window.goodjob.dispatch.abort({ key: conversationKey, activityId, taskId });
    },
    [conversationKey],
  );

  const queuedItems: QueuedMessageItem[] = queueWhileBusy
    ? queuedMessages.map((message) => ({
        id: message.id,
        text: messageText(message),
        uploads: uploadParts(message),
        skills: skillParts(message),
      }))
    : [];

  // min-h-0：带头部的卡片里（面试）本面板是 flex 子项，默认的 auto 最小高度
  // 会按 h-full 撑满，把底部的输入框顶出卡片；允许收缩后才能让消息区先让位。
  return (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-card">
      {conversation !== undefined && (
        <ConversationToolbar control={conversation} />
      )}
      {/*
        autoScroll 负责「跟着活的那条走」：读者停在底部时，流式消息长高就继续贴底；
        往上翻就自动退出跟随，不抢滚动。它只管滚动，不参与是否渲染——消息行不做
        content-visibility 跳过渲染（见 message-scroller.tsx 里 MessageScrollerItem
        的注释），所以新到达的正文 / 展开的工作过程一定会重绘。
      */}
      <MessageScrollerProvider autoScroll>
        {empty ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-6 px-6">
            <Empty className="max-w-md">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <MessageCircleDashed />
                </EmptyMedia>
                <EmptyTitle>{emptyTitle}</EmptyTitle>
                {emptyDescription ? <EmptyDescription>{emptyDescription}</EmptyDescription> : null}
              </EmptyHeader>
            </Empty>
          </div>
        ) : (
          <MessageScroller className="min-h-0 flex-1">
            <MessageScrollerViewport>
              <MessageScrollerContent
                className={cn(
                  "mx-auto w-full max-w-3xl gap-6 px-5 pb-5",
                  conversation === undefined ? "pt-5" : "pt-12",
                )}
              >
                {renderNotices(0)}
                {messages.map((message, index) => {
                  const isLast = index === messages.length - 1;

                  if (message.role === "user") {
                    const uploads = uploadParts(message);
                    const skills = skillParts(message);
                    const receipts = inboxParts(message);
                    const text = messageText(message);
                    const meta = messageMetaOf(message.metadata);
                    return (
                      <Fragment key={message.id}>
                        {receipts.map((receipt, partIndex) => (
                          <MessageScrollerItem
                            key={`${message.id}-inbox-${partIndex}`}
                            messageId={`${message.id}:inbox:${partIndex}`}
                          >
                            <InboxReceipt
                              headline={receipt.data.headline}
                              text={receipt.data.text}
                            />
                          </MessageScrollerItem>
                        ))}
                        {(text !== "" || uploads.length > 0 || skills.length > 0) && (
                          <MessageScrollerItem
                            messageId={message.id}
                            scrollAnchor={message.id === anchorMessageId}
                          >
                            <Message align="end">
                              <MessageContent>
                                {/* 选中的 Skill 像附件一样贴在用户消息上，标明这轮用到了哪个 Skill。 */}
                                {skills.length > 0 && (
                                  <div className="flex flex-wrap justify-end gap-1.5">
                                    {skills.map((skill) => (
                                      <SkillChip key={skill.name} skill={skill} />
                                    ))}
                                  </div>
                                )}
                                {/* 用户气泡走主题色（实心 primary）：默认黑白主题下就是黑底白字，
                                    蓝 / 绿主题下跟着强调色走。 */}
                                {text !== "" && (
                                  <Bubble align="end" variant="default">
                                    <BubbleContent>
                                      <UserBubbleText
                                        text={text}
                                        collapsible={collapseLongUserMessages}
                                      />
                                    </BubbleContent>
                                  </Bubble>
                                )}
                                {uploads.map((file, partIndex) => (
                                  <UploadAttachment
                                    key={`${file.fileName}-${partIndex}`}
                                    file={file}
                                    conversationKey={uploadKey}
                                  />
                                ))}
                                <MessageMeta role="user" at={meta.sentAt} text={text} />
                              </MessageContent>
                            </Message>
                          </MessageScrollerItem>
                        )}
                        {renderNotices(index + 1)}
                      </Fragment>
                    );
                  }

                  const duration = durationOf(message);
                  const metadata = messageMetaOf(message.metadata);
                  const fullText = messageText(message);
                  const streaming = isLast && busy;
                  // 只把「消息里最后一个 part」当作还在流：它前面出现正文 / 工具调用，
                  // 就说明那段思考已经结束，不能再跟着整轮 busy 一直显示「思考中」。
                  const tailPart = message.parts[message.parts.length - 1];
                  const fallbacks = modelFallbackParts(message);
                  const groups = groupTraceParts(message.parts);
                  // 等待批准的工具不进思维链：它们是「等你回答的问题」，不是活动。
                  const pendingParts =
                    index !== lastAssistantIndex
                      ? []
                      : (message.parts.filter((part) => {
                          const view = part as unknown as ToolPartView;
                          return (
                            view.type.startsWith("tool-") &&
                            view.state === "approval-requested" &&
                            view.approval !== undefined &&
                            view.approval.isAutomatic !== true
                          );
                        }) as unknown as ToolPartView[]);
                  // 最后一块正文是这轮的答复（留在外面），它前面的思考 / 工具 / 中间正文
                  // 全部打包进「工作过程」。
                  const last = groups[groups.length - 1];
                  const answer = last !== undefined && last.kind === "text" ? last : null;
                  const work = answer === null ? groups : groups.slice(0, -1);
                  // 等批准的这轮不算「完成」：整块页脚都不出现，免得读成已经收尾。
                  // 流式中的最后一条只在它真的开始产出内容后显示「生成中」——首段可见内容之前
                  // 由下面的「生成中」占位负责，两条提示不该同时出现。
                  const hasContent =
                    fullText !== "" ||
                    message.parts.some(
                      (part) =>
                        ((part.type === "reasoning" || part.type === "text") &&
                          part.text.trim() !== "") ||
                        part.type.startsWith("tool-"),
                    );
                  const showFooter =
                    pendingParts.length === 0 &&
                    (streaming
                      ? hasContent
                      : metadata.endedAt !== undefined ||
                        duration !== null ||
                        fullText !== "");

                  return (
                    <Fragment key={message.id}>
                      {fallbacks.map((part, partIndex) => (
                        <MessageScrollerItem
                          key={`${message.id}-fallback-${partIndex}`}
                          messageId={`${message.id}:fallback:${partIndex}`}
                        >
                          <ModelFallbackNoticeRow notice={part.data} />
                        </MessageScrollerItem>
                      ))}
                      <MessageScrollerItem messageId={message.id}>
                        <Message>
                          <MessageContent className="gap-3">
                            {work.length > 0 && (
                              <WorkBlock
                                groups={work}
                                streaming={streaming}
                                pending={pendingParts.length > 0}
                                tailPart={tailPart}
                                elapsedMs={streaming ? busySeconds * 1000 : duration}
                              />
                            )}

                            {pendingParts.map((part) => {
                              const name = part.type.slice("tool-".length);
                              const approval = part.approval!;
                              return (
                                <ApprovalCard
                                  key={approval.id}
                                  toolName={name}
                                  input={part.input}
                                  requestReason={approval.requestReason}
                                  onRespond={(approved) => onApprovalResponse?.(approval.id, approved)}
                                  onAlwaysAllow={
                                    onApprovalAlwaysAllow === undefined
                                      ? undefined
                                      : () => onApprovalAlwaysAllow(approval.id)
                                  }
                                />
                              );
                            })}

                            {answer !== null && (
                              <AssistantMarkdown streaming={isLast && status === "streaming"}>
                                {answer.part.text}
                              </AssistantMarkdown>
                            )}

                            {showFooter && (
                              <MessageMeta
                                role="assistant"
                                at={metadata.endedAt}
                                outcome={metadata.outcome}
                                streaming={streaming}
                                text={fullText}
                                extra={
                                  duration !== null && work.length === 0 ? (
                                    <span className="text-xs tabular-nums text-muted-foreground">
                                      耗时 {formatDuration(duration)}
                                    </span>
                                  ) : undefined
                                }
                              />
                            )}
                          </MessageContent>
                        </Message>
                      </MessageScrollerItem>
                      {renderNotices(index + 1)}
                    </Fragment>
                  );
                })}

                {waiting && (
                  <div data-slot="streaming-placeholder" className="min-w-0">
                    <StreamingStatus
                      extra={
                        busySeconds >= 3 ? (
                          <span className="shrink-0 text-xs tabular-nums text-muted-foreground/70">
                            {busySeconds}s
                            {busySeconds >= 30
                              ? "（网关迟迟不回数据，90 秒没动静会自动中断）"
                              : ""}
                          </span>
                        ) : undefined
                      }
                    />
                  </div>
                )}

                {status === "error" && errorText !== null && (
                  <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
                    <CircleAlert className="mt-0.5 size-4 shrink-0" />
                    <span className="whitespace-pre-wrap">{errorText}</span>
                  </div>
                )}
              </MessageScrollerContent>
            </MessageScrollerViewport>
            <MessageScrollerButton />
          </MessageScroller>
        )}
      </MessageScrollerProvider>

      <div className="px-4 pb-4">
        <div className="mx-auto w-full max-w-3xl">
          {/*
            To Do 清单钉在输入框上方（不随消息滚动）：主 Agent 执行长任务时用 plan_write
            维护的步骤清单，实时显示进度、可折叠 / 展开。没有清单时不占位。
          */}
          {plan !== null && (
            <div className="mb-2">
              <PlanBar plan={plan} />
            </div>
          )}
          {/*
            派发活动条钉在输入框上方（不随消息滚动）：主 Agent 把活派出去的那一刻就可见，
            之后任务每变一次状态跟着变，不用等结果回来才知道有东西在跑。活干完、回执带进
            对话后它自己退场，记录交给消息流里的回执卡。
          */}
          {activities.length > 0 && (
            <div className="mb-2">
              <DispatchBar
                activities={activities}
                onOpenLive={openLive}
                onAbortTask={abortDispatchTask}
              />
            </div>
          )}
          {aboveComposer}
          <QueuedMessages
            conversationKey={uploadKey}
            items={queuedItems}
            onRemove={(id) => onRemoveQueuedMessage?.(id)}
            onEdit={(id, draft) => onEditQueuedMessage?.(id, draft)}
            onSendNow={(id) => onSendQueuedNow?.(id)}
          />
          <Composer
            models={models}
            busy={busy}
            allowUpload={allowUpload}
            allowSkills={allowSkills}
            disabled={disabled}
            allowQueueSend={queueWhileBusy}
            conversationKey={uploadKey}
            placeholder={placeholder}
            initialDraft={initialDraft}
            onInitialDraftConsumed={onInitialDraftConsumed}
            onSend={onSend}
            onStop={onStop}
            onSelectModel={onSelectModel}
            onOpenModelSettings={onOpenModelSettings}
            onSetCompactionThreshold={onSetCompactionThreshold}
            allowCompaction={compactionEnabled}
            onCompactStart={handleCompactStart}
            onCompacted={handleCompacted}
            onCompactFailed={handleCompactFailed}
            voice={voice}
            voiceDraftRef={voiceDraftRef}
            onOpenVoiceSettings={onOpenVoiceSettings}
          />
        </div>
      </div>

      <SubagentLiveDialog
        open={liveFocus !== null}
        onOpenChange={(open) => {
          if (!open) setLiveFocus(null);
        }}
        activity={liveActivity}
        focusTaskId={liveFocus?.taskId ?? null}
        onAbortTask={abortDispatchTask}
      />
    </div>
  );
}
