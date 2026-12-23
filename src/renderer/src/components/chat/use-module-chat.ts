import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { Chat, useChat } from "@ai-sdk/react";
import {
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type ChatStatus,
  type UIMessage,
} from "ai";

import type {
  ChatFocus,
  ConversationKey,
  InboxState,
  MessageMeta,
  ReasoningEffort,
  SelectedSkillMeta,
  UploadedFileMeta,
  WireMessage,
} from "@shared/types";
import {
  DEFAULT_REASONING_EFFORT,
  inboxItemHeadline,
  inboxItemText,
  messageMetaOf,
  repairStaleToolParts,
} from "@shared/types";

import { submittedMessageText } from "./composer-files";
import { createIpcChatTransport } from "./ipc-chat-transport";

/** onFinish 落进助手消息 metadata 的终态（与 shared 的 MessageMeta.outcome 同一套取值）。 */
type MessageOutcome = NonNullable<MessageMeta["outcome"]>;

/** 用户消息的 parts 装配（主输入框发送与排队消息编辑共用同一套顺序）。 */
function buildUserParts(
  text: string,
  uploads: UploadedFileMeta[],
  skills: SelectedSkillMeta[],
): UIMessage["parts"] {
  const parts: UIMessage["parts"] = [];
  if (text !== "") parts.push({ type: "text", text });
  for (const upload of uploads) {
    parts.push({ type: "data-upload", data: upload });
  }
  for (const skill of skills) {
    parts.push({ type: "data-skill", data: skill });
  }
  return parts;
}

/**
 * AI SDK 的排队消息只暴露 add / remove / send-now，没有原地更新 API。
 * 继承 Chat 后经 protected state 直接替换队列里那一条的 parts（保留 id、顺序与
 * queuedMessageOptions），不触发移除后重排，也不像重新 sendMessage 那样在队列
 * 暂停时意外把消息发出去。
 */
class EditableQueueChat extends Chat<UIMessage> {
  replaceQueuedMessage(id: string, parts: UIMessage["parts"]): boolean {
    const current = this.experimental_queuedMessages;
    const index = current.findIndex((message) => message.id === id);
    if (index < 0) return false;
    const existing = current[index]!;
    const next = [...current];
    next[index] = { ...existing, parts };
    this.state.experimental_queuedMessages = next;
    return true;
  }
}

/**
 * 挂载（或 key 变化）时从 main 取回该模块的滚动会话。
 * 返回 null 表示还在加载——父组件等它就绪再渲染会用到 useChat 的子树，
 * 这样 useChat 的初始 messages 一次性给准，避免"先空后补"的闪变。
 */
export function useConversationInitial(key: ConversationKey): UIMessage[] | null {
  const [messages, setMessages] = useState<UIMessage[] | null>(null);

  useEffect(() => {
    let alive = true;
    setMessages(null);
    void window.goodjob.conversations.get(key).then((state) => {
      if (alive) {
        setMessages(repairInterrupted(state.messages as unknown as UIMessage[]));
      }
    });
    return () => {
      alive = false;
    };
  }, [key]);

  return messages;
}

/**
 * 修补「半路死掉的一轮」：run 被中止（切工作空间、钻进岗位工作台、崩溃）时，
 * 落盘的快照里可能带着还停在流式中的 part。这类 part 如果原样回放，正文会一直
 * 停在半截、工具行会一直转圈。读回来时把它们收成终态：
 * - 已经产出文字的部分（text / reasoning）标记 done——文字就是它死时的样子；
 * - 参数还没生成完的工具调用直接丢掉（模型连参数都没写完，什么都没执行过）；
 * - 停在上一次 run 里、永远等不到结果的工具调用 / 审批见 `repairStaleToolParts`
 *   （过期审批不收成终态，整条对话之后每一轮都会报 Tool result is missing）。
 */
function repairInterrupted(messages: UIMessage[]): UIMessage[] {
  let touched = false;
  const repaired = messages.map((message) => {
    const parts = message.parts.map((part) => {
      const view = part as unknown as { type: string; state?: string };
      if (view.state === "streaming" && (view.type === "text" || view.type === "reasoning")) {
        touched = true;
        return { ...part, state: "done" } as UIMessage["parts"][number];
      }
      return part;
    });
    const kept = parts.filter((part) => {
      const view = part as unknown as { type: string; state?: string };
      if (view.type.startsWith("tool-") && view.state === "input-streaming") {
        touched = true;
        return false;
      }
      return true;
    });
    return kept.length === parts.length ? message : { ...message, parts: kept };
  });
  const withTerminalTools = repairStaleToolParts(
    (touched ? repaired : messages) as unknown as WireMessage[],
  );
  return withTerminalTools as unknown as UIMessage[];
}

export interface ModuleChat {
  messages: UIMessage[];
  status: ChatStatus;
  errorText: string | null;
  /** 是否允许「忙碌时继续发送、排队逐条送出」（主 Agent 页启用；面试等保持关闭）。 */
  queueWhileBusy: boolean;
  /** 正在排队的用户消息（尚未进入消息流；按发送顺序逐条送出）。 */
  queuedMessages: UIMessage[];
  /** 从排队区移除一条消息（不再发送）。 */
  removeQueuedMessage: (id: string) => void;
  /** 原地编辑一条排队消息（文字 / 附件 / Skill），保留原顺序与排队状态。 */
  editQueuedMessage: (
    id: string,
    draft: { text: string; uploads: UploadedFileMeta[]; skills: SelectedSkillMeta[] },
  ) => void;
  /** 中断当前回复并立即发送指定的排队消息，其余队列继续依次发送。 */
  sendQueuedMessageNow: (id: string) => void;
  /**
   * 发一条带附件 / 选中 Skill 的用户消息。附件与 Skill 分别以 `data-upload` /
   * `data-skill` part 附带（UI 展示用，convertToModelMessages 默认不把 data part
   * 送进模型），模型只看到 text 部分；main 从这条消息的 data-skill 判断本轮可读的
   * 用户 Skill。effort 是输入框里选的思考等级，只在推理模型上生效。
   */
  send: (
    text: string,
    uploads: UploadedFileMeta[],
    effort?: ReasoningEffort,
    skills?: SelectedSkillMeta[],
  ) => void;
  stop: () => void;
  /**
   * 工具审批（P3 M3）：批准 / 拒绝一个「等待批准」的工具调用。
   * 回填 tool-approval-response part 后，满足 sendAutomaticallyWhen 会自动续跑
   * （完整历史经 IPC transport 再发一次 main，工具在第二个 run 里真正执行）。
   */
  respondApproval: (approvalId: string, approved: boolean) => void;
  /**
   * 审批卡片上的「永久允许」：批准这一次，并打开「永久允许浏览器操作」
   * （设置 → 浏览器 可关）。只用于浏览器类动作；邮件审批没有这个按钮。
   */
  allowBrowserPermanently: (approvalId: string) => void;
  /** 收件箱快照（子任务回执）；没有挂载续跑时也是 null。 */
  inbox: InboxState | null;
  /** 这条会话正被后台接管（切回空间时只能看，不能发）。 */
  externalRunning: boolean;
}

/**
 * 模块滚动会话的运行时装配：IPC transport + useChat。
 * run 结束（ready/error）后把装配好的完整历史 sync 回 main 落盘——
 * 消息装配以 AI SDK 的 reducer 为准，main 只做持久化。
 * sendAutomaticallyWhen 兑现 toolApproval 界面审批（P1 预留位）：批准 / 拒绝后自动续跑。
 *
 * `getFocus` 是主 Agent 页传进来的「右栏此刻在看什么」：每次发送时取一次，
 * main 据此把「当前视图」贴到当轮用户消息末尾（不进系统提示词，保住前缀缓存）。
 * 其他会话不传，就没有这一节。
 *
 * `queueWhileBusy` 打开 AI SDK 的 `experimental_queue`：忙碌时发送的消息进入队列，
 * 一轮结束后由 SDK 逐条送出；停止 / 出错会暂停队列，直到下一次发送或「中断并发送」。
 * 只有主 Agent 页打开；模拟面试保持关掉。
 */
export function useModuleChat(
  key: ConversationKey,
  initialMessages: UIMessage[],
  getFocus?: () => ChatFocus | null,
  options?: { queueWhileBusy?: boolean },
): ModuleChat {
  const queueWhileBusy = options?.queueWhileBusy === true;
  // 当前思考等级：随发送带出去，不在会话里持久化（重启回落默认值）。
  const effortRef = useRef<ReasoningEffort>(DEFAULT_REASONING_EFFORT);
  // 焦点同理：transport 只建一次，靠 ref 读最新快照。
  const focusRef = useRef(getFocus);
  focusRef.current = getFocus;
  /*
   * 这份会话属于哪个工作空间：写回 / 接管时带回 main 校验。
   * 声明在 transport 之前，卸载清理（layout effect）才能按空间精确投递。
   */
  const workspaceIdRef = useRef<string | null>(null);
  /*
   * 每个 key 一份「正在卸载」标记。不能用单个 ref：换线程时旧 hook 的 passive
   * cleanup 会晚于新 key 的 layout setup；共享 ref 会被重置成 false，旧 transport
   * 就会把 main 的 run 真 abort 掉。
   */
  const mountFlag = useMemo(() => ({ detaching: false }), [key]);
  // 本轮 run 的起点（performance.now）：结束时刻算进耗时，写进助手消息 metadata。
  // 由 transport 在真正发出请求时记录：忙碌时的消息会先排队，不能从入队那一刻起算。
  const runStartedAtRef = useRef<number | null>(null);
  const transport = useMemo(
    () =>
      createIpcChatTransport(
        key,
        () => effortRef.current,
        () => focusRef.current?.() ?? null,
        () => mountFlag.detaching,
        () => {
          runStartedAtRef.current = performance.now();
        },
      ),
    [key, mountFlag],
  );
  const onFinishRef = useRef<
    (event: { message: UIMessage; isAbort: boolean; isError: boolean }) => void
  >(() => {});
  /*
   * 自己 new Chat 再交给 useChat：需要 EditableQueueChat 暴露的原地编辑能力。
   * 每个对话 key 一个实例，回调经 ref 转发到最新闭包（onFinish 里会用到 setMessages）。
   */
  const chat = useMemo(
    () =>
      new EditableQueueChat({
        id: key,
        transport,
        messages: initialMessages,
        experimental_queue: queueWhileBusy,
        sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
        onFinish: (event) => onFinishRef.current(event),
      }),
    [key, transport, queueWhileBusy],
  );
  useLayoutEffect(() => {
    mountFlag.detaching = false;
    workspaceIdRef.current = null;
    return () => {
      // 组件卸载 = 本地流会断，但 main 的 run 要继续：
      // 先标记 + 按工作空间接管，transport 的 abort 回调看到标记就不再真正中止。
      mountFlag.detaching = true;
      const workspaceId = workspaceIdRef.current;
      if (workspaceId !== null) window.goodjob.chat.detach(key, workspaceId);
      // 外部传入的 Chat 不受 useChat 卸载清理管理：这里照旧停掉本地流。
      void chat.stop();
    };
  }, [key, mountFlag, chat]);
  /**
   * 子任务回执：后台派发的子 agent 跑完后由 main 放进收件箱。run 还在跑时 main
   * 已经经 steering 插进它的下一步；能落到这里的只有「那一轮已经结束」的回执，
   * 由界面自动开一轮把结果交给模型。
   */
  const [inbox, setInbox] = useState<InboxState | null>(null);
  /**
   * 这条会话在页面切走期间由 main 接管：回来后输入框先锁住，只显示进度；
   * 收到带终态的进度快照后重新拉一次完整对话再解锁。
   */
  const [externalRunning, setExternalRunning] = useState(false);
  const externalRunningRef = useRef(false);
  /** 用户点过停止的那一轮：下一次 ready 不自动续跑，等他真的发一条消息。 */
  const stoppedRef = useRef(false);
  /** 正在认领一批回执：防止 status 抖动导致重入。 */
  const continuingRef = useRef(false);
  // useChat 在下面才创建；续跑要调 sendMessage，先留一个后填的引用。
  // 续跑那一轮的起手消息不是用户发的（没有 sentAt），但助手消息照常经 onFinish 记结束时刻。
  const sendRef = useRef<((message: { parts: UIMessage["parts"] }) => void) | null>(null);

  const {
    messages,
    sendMessage,
    stop,
    status,
    error,
    setMessages,
    addToolApprovalResponse,
    experimental_queuedMessages,
    experimental_removeQueuedMessage,
    experimental_sendQueuedMessageNow,
  } = useChat({ chat });

  onFinishRef.current = ({ message, isAbort, isError }) => {
    const startedAt = runStartedAtRef.current;
    runStartedAtRef.current = null;
    const durationMs = startedAt === null ? null : Math.max(0, Math.round(performance.now() - startedAt));
    // 三态：用户主动停止 / 流出错（含断线）/ 正常完成。时间一律 UTC ISO。
    const outcome: MessageOutcome = isAbort ? "stopped" : isError ? "failed" : "completed";
    const endedAt = new Date().toISOString();
    setMessages((prev) =>
      prev.map((item) =>
        item.id === message.id
          ? {
              ...item,
              metadata: {
                ...(typeof item.metadata === "object" && item.metadata !== null
                  ? item.metadata
                  : {}),
                endedAt,
                outcome,
                ...(durationMs === null ? {} : { durationMs }),
              },
            }
          : item,
      ),
    );
  };

  sendRef.current = (message) => {
    void sendMessage(message);
  };

  // —— 后台接管的 run：切回这个空间时续上进度，完成后再解锁输入 ——
  useEffect(() => {
    let alive = true;
    let finalSeen = false;
    setExternalRunning(false);
    externalRunningRef.current = false;

    const applyLive = (message: WireMessage | null): void => {
      if (message === null) return;
      const ui = message as unknown as UIMessage;
      setMessages((prev) => {
        const index = prev.findIndex((item) => item.id === ui.id);
        if (index < 0) return [...prev, ui];
        const next = [...prev];
        next[index] = ui;
        return next;
      });
    };

    void window.goodjob.chat
      .live(key)
      .then((state) => {
        if (!alive || finalSeen) return;
        applyLive(state.message);
        const outcome =
          state.message === null ? undefined : messageMetaOf(state.message.metadata).outcome;
        // 终态快照（收尾与切回撞在一起）已经可以正常输入，不再锁。
        if (!state.running || !state.owned || outcome !== undefined) return;
        externalRunningRef.current = true;
        setExternalRunning(true);
      })
      .catch(() => undefined);

    const off = window.goodjob.chat.onProgress((state) => {
      if (!alive || state.key !== key) return;
      if (
        state.workspaceId !== undefined &&
        workspaceIdRef.current !== null &&
        state.workspaceId !== workspaceIdRef.current
      ) {
        return;
      }
      applyLive(state.message);
      const outcome = state.message === null ? undefined : messageMetaOf(state.message.metadata).outcome;
      if (outcome === undefined) {
        // 只会在 main 接管时推送：说明页面不是发起者，先锁住输入。
        externalRunningRef.current = true;
        setExternalRunning(true);
        return;
      }
      finalSeen = true;
      // 终态到了：main 已经把最终消息写进对话，重拉一次再恢复正常输入。
      externalRunningRef.current = false;
      setExternalRunning(false);
      void window.goodjob.conversations.get(key).then((doc) => {
        if (alive) setMessages(repairInterrupted(doc.messages as unknown as UIMessage[]));
      });
    });

    return () => {
      alive = false;
      off();
    };
  }, [key, setMessages]);

  // —— 子任务回执：拉快照 + 订阅；这一轮结束且有待投递回执时续跑一轮 ——
  useEffect(() => {
    let alive = true;
    setInbox(null);
    stoppedRef.current = false;
    void window.goodjob.inbox
      .get(key)
      .then((state) => {
        if (alive) setInbox(state);
      })
      .catch(() => {
        // 拉不到就当作空：推送还会再来。
      });
    const off = window.goodjob.inbox.onEvent((state) => {
      if (state.key !== key) return;
      if (alive) setInbox(state);
    });
    return () => {
      alive = false;
      off();
    };
  }, [key]);

  useEffect(() => {
    if (inbox === null || inbox.pending === 0) return;
    if (externalRunning) return;
    // 只有「这一轮已经结束」才需要界面动手：在跑的那一轮 main 已经 steering 过了。
    if (status !== "ready" && status !== "error") return;
    // 用户还有排队的消息：先让这些消息逐条送完，再续跑回执，避免回执被塞到队尾。
    if (experimental_queuedMessages.length > 0) return;
    if (continuingRef.current) return;
    if (stoppedRef.current) {
      // 用户主动停过：这一批不自动续跑，解除标记让下一批照常处理。
      stoppedRef.current = false;
      return;
    }

    continuingRef.current = true;
    void window.goodjob.inbox
      .take(key)
      .then((items) => {
        if (items.length === 0 || sendRef.current === null) return;
        const text = items.map(inboxItemText).join("\n\n");
        // headline 给界面画回执卡的标题；text 是模型看的正文（由 convertDataPart 转过去）。
        const headline = items.map(inboxItemHeadline).join(" · ");
        sendRef.current({
          parts: [
            {
              type: "data-inbox",
              data: { text, headline, ids: items.map((item) => item.id) },
            },
          ],
        });
      })
      .catch(() => {
        // 拿不到就等下一次推送，不在这里重试成死循环。
      })
      .finally(() => {
        continuingRef.current = false;
      });
  }, [externalRunning, experimental_queuedMessages.length, inbox, key, status]);

  /*
   * 这份会话属于哪个工作空间：写回时带回 main 校验。切工作空间后页面按新 key 重挂载，
   * 旧实例的收尾写入不能落进新工作空间的同名会话（拿不到 id 就不写）。
   */
  useEffect(() => {
    let alive = true;
    workspaceIdRef.current = null;
    void window.goodjob.conversations.get(key).then((state) => {
      if (alive) workspaceIdRef.current = state.workspaceId;
    });
    return () => {
      alive = false;
    };
  }, [key]);

  /*
   * 空闲时把「永远不会执行的审批 / 被打断的工具调用」收成终态（repairStaleToolParts）。
   *
   * 两种历史会长出这种 part：等待批准时收件箱回执自动续跑了一轮、用户在较早那条
   * 审批上点了批准。AI SDK 只重放最后一条消息里的审批，这些残留会让之后每一轮都
   * 以 "Tool result is missing for tool call …" 失败，而且卡片会一直显示「等待批准」。
   *
   * 只在 run 结束后修：流式期间最后一条助手消息就是本轮要执行的调用，碰它就是坏事。
   */
  useEffect(() => {
    if (status !== "ready" && status !== "error") return;
    const repaired = repairStaleToolParts(messages as unknown as WireMessage[]);
    if (repaired === (messages as unknown as WireMessage[])) return;
    setMessages(repaired as unknown as UIMessage[]);
  }, [messages, setMessages, status]);

  /*
   * 落盘策略：空闲时同步写，run 进行中按 600ms 节流写。
   *
   * 为什么流式期间也要写：以前只在 run 结束（ready / error）时 sync，于是「刚发出去
   * 的消息」只在内存里——页面一卸载就整轮都没了。现在的写入点跟着 messages 走，
   * 任何时候关掉页面 / 崩溃，最坏也只丢最后半秒。
   *
   * 用节流而不是防抖：token 连续到达时防抖会被一直取消，永远不落盘。
   */
  const pendingRef = useRef<WireMessage[] | null>(null);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    pendingRef.current = messages as unknown as WireMessage[];
    // 后台接管的这一轮由 main 落盘：界面这份可能是旧的，不能反过来覆盖。
    if (externalRunningRef.current) return;
    const flush = (): void => {
      flushTimerRef.current = null;
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (pending !== null) {
        // 写盘前再修一次：run 结束那一帧的 setMessages 还没渲染出来，不能把过期审批写回去。
        void window.goodjob.conversations.sync(
          key,
          repairStaleToolParts(pending),
          workspaceIdRef.current ?? undefined,
        );
      }
    };
    const streaming = status === "streaming" || status === "submitted";
    if (!streaming) {
      if (flushTimerRef.current !== null) {
        clearTimeout(flushTimerRef.current);
        flushTimerRef.current = null;
      }
      flush();
      return;
    }
    if (flushTimerRef.current === null) flushTimerRef.current = setTimeout(flush, 600);
  }, [key, status, messages, externalRunning]);

  // 卸载（切工作空间 / 从岗位表钻进工作台）时把没来得及写的尾巴补上：这时页面已经
  // 离开，流会被 transport 的 cancel 中止，但已经出现在界面上的消息得留下。
  useEffect(
    () => () => {
      const timer = flushTimerRef.current;
      if (timer !== null) clearTimeout(timer);
      flushTimerRef.current = null;
      const pending = pendingRef.current;
      pendingRef.current = null;
      const workspaceId = workspaceIdRef.current;
      // 拿不到工作空间 id 就不写：宁可不落这一笔，也不要把旧工作空间的消息写串。
      if (pending !== null && pending.length > 0 && workspaceId !== null) {
        void window.goodjob.conversations.sync(key, repairStaleToolParts(pending), workspaceId);
      }
    },
    [key],
  );

  return {
    messages,
    status: externalRunning ? "streaming" : status,
    errorText: error?.message ?? null,
    externalRunning,
    queueWhileBusy: queueWhileBusy && !externalRunning,
    queuedMessages: experimental_queuedMessages,
    removeQueuedMessage: (id: string) => {
      experimental_removeQueuedMessage(id);
    },
    editQueuedMessage: (id, draft) => {
      const text = submittedMessageText(draft.text, draft.uploads, draft.skills);
      if (text === "") return;
      chat.replaceQueuedMessage(id, buildUserParts(text, draft.uploads, draft.skills));
    },
    sendQueuedMessageNow: (id: string) => {
      // 用户主动要求发送：解除「停止后暂停队列 / 不再自动续跑回执」的标记。
      stoppedRef.current = false;
      void experimental_sendQueuedMessageNow(id);
    },
    send: (
      text: string,
      uploads: UploadedFileMeta[],
      effort?: ReasoningEffort,
      skills: SelectedSkillMeta[] = [],
    ) => {
      if (externalRunningRef.current) return;
      const trimmed = text.trim();
      if (trimmed === "" && uploads.length === 0 && skills.length === 0) return;

      effortRef.current = effort ?? DEFAULT_REASONING_EFFORT;

      const parts = buildUserParts(trimmed, uploads, skills);

      // 用户自己发了消息：上一轮的「停止」不再阻止后续自动续跑。
      stoppedRef.current = false;
      // sentAt 取点发送这一刻的 UTC ISO：随消息一起落盘，重开会话读到的是同一个值。
      void sendMessage({ parts, metadata: { sentAt: new Date().toISOString() } });
    },
    stop: () => {
      // 这次结束是用户主动的：收件箱不该立刻又开一轮。
      stoppedRef.current = true;
      if (externalRunningRef.current) window.goodjob.chat.abort(key);
      else stop();
    },
    inbox,
    respondApproval: (approvalId: string, approved: boolean) => {
      void addToolApprovalResponse({ id: approvalId, approved });
    },
    allowBrowserPermanently: (approvalId: string) => {
      // 先落盘再批：设置写失败也照样放行这一次（用户点的就是批准），只是下次还会问。
      void window.goodjob.agent.saveSettings({ autoApproveBrowser: true }).catch(() => undefined);
      void addToolApprovalResponse({ id: approvalId, approved: true });
    },
  };
}
