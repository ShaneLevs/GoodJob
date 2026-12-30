import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { LoaderCircle } from "lucide-react";

import type {
  ConversationKey,
  ConversationScope,
  ConversationThreadStatus,
  ConversationThreadSummary,
} from "@shared/types";

import { useConversationInitial, useModuleChat, type ModuleChat } from "./use-module-chat";

/** 历史对话工具条需要的状态与动作（传给 ChatPanel）。 */
export interface ConversationControl {
  threads: ConversationThreadSummary[];
  activeKey: ConversationKey;
  creating: boolean;
  /** 正在归档的对话 key；对应行的归档按钮显示加载态。 */
  archivingKey: ConversationKey | null;
  /** 每条对话的运行状态（主 Agent run / 后台工作流）。 */
  statuses: Map<ConversationKey, ConversationThreadStatus>;
  onSelect: (key: ConversationKey) => void;
  onCreate: () => void;
  /** 归档对话（可恢复，永久删除只在设置 → 归档记录里做）。 */
  onArchive: (key: ConversationKey) => void;
  onRefresh: () => void;
  /** 历史对话浮层开合（提到 ConversationPane 里，归档当前对话导致重挂时也不收起）。 */
  historyOpen: boolean;
  onHistoryOpenChange: (open: boolean) => void;
}

interface ConversationPaneProps {
  scope: ConversationScope;
  /** 允许忙碌时继续发送并排队（只有主 Agent 页启用）。 */
  queueWhileBusy?: boolean;

  children: (chat: ModuleChat, control: ConversationControl) => ReactNode;
  /** 当前选中对话变化时上报（主 Agent 页用来把任务流页签绑到当前对话）。 */
  onActiveKeyChange?: (key: ConversationKey | null) => void;
}

/**
 * 一个场景（模块 / 岗位工作台）里的对话容器：
 * 负责历史列表、当前对话选择与空对话创建；切换对话时只重挂聊天子树，
 * 页面右侧的表格 / 编辑器不会被卸载。
 */
export function ConversationPane({
  scope,
  queueWhileBusy = false,
  onActiveKeyChange,
  children,
}: ConversationPaneProps) {
  const [threads, setThreads] = useState<ConversationThreadSummary[] | null>(null);
  const [activeKey, setActiveKey] = useState<ConversationKey | null>(null);
  const [creating, setCreating] = useState(false);
  const [archivingKey, setArchivingKey] = useState<ConversationKey | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [statuses, setStatuses] = useState<Map<ConversationKey, ConversationThreadStatus>>(
    new Map(),
  );
  /** 当前对话的消息条数（由子组件上报）：还是 0 时点「新建对话」不重复建空对话。 */
  const activeMessageCountRef = useRef(0);

  useEffect(() => {
    let alive = true;
    setThreads(null);
    setActiveKey(null);
    void window.goodjob.conversations
      .list(scope)
      .then((items) => {
        if (!alive) return;
        setThreads(items);
        // 最近更新的一条；还没有任何对话时先用旧版默认 key，发第一条消息时才落盘。
        setActiveKey(items[0]?.key ?? scope);
      })
      .catch(() => {
        if (!alive) return;
        setThreads([]);
        setActiveKey(scope);
      });
    return () => {
      alive = false;
    };
  }, [scope]);

  const handleMessageCount = useCallback((count: number) => {
    activeMessageCountRef.current = count;
  }, []);

  const refresh = useCallback(() => {
    void window.goodjob.conversations
      .list(scope)
      .then(setThreads)
      .catch(() => setThreads([]));
  }, [scope]);

  const create = useCallback(() => {
    if (creating) return;
    // 当前对话还一条消息都没发（新建的空对话或从未发过消息的默认对话）：
    // 已经处在一条空对话上了，不再叠一张新的，免得历史里堆满空记录。
    if (activeMessageCountRef.current === 0) return;
    setCreating(true);
    activeMessageCountRef.current = 0;
    void window.goodjob.conversations
      .create(scope)
      .then((thread) => {
        // 新建的空对话不进历史列表——发了第一条消息由 main 的索引刷新带进来。
        setThreads((prev) => (prev ?? []).filter((item) => item.key !== thread.key));
        setActiveKey(thread.key);
      })
      .catch((cause: unknown) => {
        console.error("新建对话失败", cause);
      })
      .finally(() => setCreating(false));
  }, [creating, scope]);

  const refreshStatuses = useCallback(() => {
    void window.goodjob.conversations
      .statuses(scope)
      .then((items) => setStatuses(new Map(items.map((item) => [item.key, item]))))
      .catch(() => {
        // 状态提示是锦上添花：拉不到就只显示普通列表。
      });
  }, [scope]);

  const archive = useCallback(
    async (key: ConversationKey): Promise<void> => {
      if (archivingKey !== null) return;
      setArchivingKey(key);
      try {
        await window.goodjob.conversations.archive(key);
        setStatuses((prev) => {
          const next = new Map(prev);
          next.delete(key);
          return next;
        });
        if (key !== activeKey) {
          setThreads((prev) => (prev ?? []).filter((thread) => thread.key !== key));
          return;
        }
        // 归档的是当前对话：切到下一条；如果一条都不剩，就补一条新的空对话
        // （不能回落到旧版 scope key——它在 main 里已被标成归档，写入会被忽略）。
        const remaining = await window.goodjob.conversations.list(scope);
        if (remaining.length > 0) {
          setThreads(remaining);
          setActiveKey(remaining[0]!.key);
          return;
        }
        const created = await window.goodjob.conversations.create(scope);
        setThreads([]);
        setActiveKey(created.key);
      } catch (cause) {
        console.error("归档对话失败", cause);
        throw cause;
      } finally {
        setArchivingKey(null);
      }
    },
    [activeKey, archivingKey, scope],
  );

  // 列表状态：主 Agent run / 工作流变化时刷新角标；归档 / 恢复 / 自动标题时刷新列表。
  useEffect(() => {
    refreshStatuses();
    const offChanged = window.goodjob.conversations.onChanged(() => {
      refresh();
      refreshStatuses();
    });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = (): void => {
      if (timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        refreshStatuses();
      }, 500);
    };
    const offProgress = window.goodjob.chat.onProgress(schedule);
    const offWorkflow = window.goodjob.workflow.onEvent(schedule);
    const offDispatch = window.goodjob.dispatch.onEvent(schedule);
    return () => {
      if (timer !== null) clearTimeout(timer);
      offChanged();
      offProgress();
      offWorkflow();
      offDispatch();
    };
  }, [refresh, refreshStatuses]);

  useEffect(() => {
    onActiveKeyChange?.(activeKey);
  }, [activeKey, onActiveKeyChange]);

  if (activeKey === null) return <ChatLoading />;

  const control: ConversationControl = {
    threads: threads ?? [],
    activeKey,
    creating,
    archivingKey,
    statuses,
    onSelect: setActiveKey,
    onCreate: create,
    onArchive: (key) => {
      void archive(key).catch(() => {
        // 失败时保留原列表；错误已经打到控制台。
      });
    },
    onRefresh: () => {
      refresh();
      refreshStatuses();
    },
    historyOpen,
    onHistoryOpenChange: (open) => {
      setHistoryOpen(open);
      if (open) {
        refresh();
        refreshStatuses();
      }
    },
  };

  return (
    <ConversationThreadView
      key={activeKey}
      threadKey={activeKey}
      control={control}
      queueWhileBusy={queueWhileBusy}
      onMessageCount={handleMessageCount}
    >
      {children}
    </ConversationThreadView>
  );
}

/**
 * 固定加载顺序：先拿到这条对话的初始消息，再创建 useChat。
 * 这样保证 useChat 的初始 messages 一次性给准，切换对话也是干净的 remount。
 */
function ConversationThreadView({
  threadKey,
  control,
  queueWhileBusy,
  children,
  onMessageCount,
}: {
  threadKey: ConversationKey;
  control: ConversationControl;
  queueWhileBusy: boolean;
  children: ConversationPaneProps["children"];
  onMessageCount?: (count: number) => void;
}) {
  const initial = useConversationInitial(threadKey);
  if (initial === null) return <ChatLoading />;
  return (
    <ConversationThreadLoaded
      threadKey={threadKey}
      initialMessages={initial}
      control={control}
      queueWhileBusy={queueWhileBusy}
      onMessageCount={onMessageCount}
    >
      {children}
    </ConversationThreadLoaded>
  );
}

function ConversationThreadLoaded({
  threadKey,
  initialMessages,
  control,
  queueWhileBusy,
  children,
  onMessageCount,
}: {
  threadKey: ConversationKey;
  initialMessages: Parameters<typeof useModuleChat>[1];
  control: ConversationControl;
  queueWhileBusy: boolean;
  children: ConversationPaneProps["children"];
  onMessageCount?: (count: number) => void;
}) {
  const chat = useModuleChat(threadKey, initialMessages, { queueWhileBusy });
  useEffect(() => {
    onMessageCount?.(chat.messages.length);
  }, [chat.messages.length, onMessageCount]);
  return <>{children(chat, control)}</>;
}

function ChatLoading() {
  return (
    <div className="flex h-full items-center justify-center bg-card">
      <div className="flex items-center gap-2 text-sm text-muted-foreground">
        <LoaderCircle className="size-4 animate-spin" />
        正在加载对话…
      </div>
    </div>
  );
}
