import { useCallback, useEffect, useMemo, useRef } from "react";

import type {
  ChatFocus,
  ConversationKey,
  PanelFilters,
  UploadedFileMeta,
  WorkspaceUiState,
} from "@shared/types";

import { ChatPanel } from "@/components/chat/ChatPanel";
import { ConversationPane, type ConversationControl } from "@/components/chat/conversation-pane";
import type { ModuleChat } from "@/components/chat/use-module-chat";

import type { ModulePageProps } from "../shared/module-page";

/**
 * 「GoodJob」主 Agent 页：整个应用唯一的对话入口。
 *
 * 它只做一件事——把对话卡铺满中栏。简历 / 岗位 / 公司 / 任务流的数据不在这一页里：
 * 它们在右栏的 `PanelDock` 里，两者没有任何共享状态（切页签、开面板都不影响
 * 这里的挂载与流式）。
 *
 * 唯一与右栏有关的往来，是把「用户此刻在看什么」随消息带给 main（`focus`），
 * 让模型知道"这个岗位""这份简历"指谁。它是单向的：只读 `ui`，不改它。
 */
export function AgentPage({
  ui,
  panelFilters,
  draftPrompt,
  onDraftConsumed,
  autoSend,
  onAutoSendConsumed,
  onActiveKeyChange,
  ...props
}: ModulePageProps & {
  ui: WorkspaceUiState;
  /** 岗位 / 公司列表的筛选条件：随 focus 传给 main，模型才知道"再加一个条件"指什么。 */
  panelFilters: PanelFilters;
  /** 面板里「让 Agent 起草 / 优化」填进来的提示词；消费一次即清。 */
  draftPrompt: string | null;
  onDraftConsumed: () => void;
  /**
   * 要自动发送的一条消息（附件 + 固定提示词）：新手引导的第一条、或面板里
   * 用户已确认过的任务。等对话挂载好再由 AgentSession 发送；同一 id 只发一次。
   */
  autoSend?: { id: string; text: string; uploads: UploadedFileMeta[] } | null;
  onAutoSendConsumed?: () => void;
  /** 当前对话 key 变化时上报：右栏任务流页签按它订阅工作流。 */
  onActiveKeyChange?: (key: ConversationKey | null) => void;
}) {
  /** 右栏此刻的页签状态 → ChatFocus（只读快照，不参与对话挂载）。 */
  const focus = useMemo<ChatFocus>(
    () => ({
      active: ui.panels.find((panel) => panel.id === ui.activePanelId) ?? null,
      open: ui.panels,
      filters: panelFilters,
    }),
    [ui.panels, ui.activePanelId, panelFilters],
  );
  // transport 只建一次：把快照放在 ref 里，每次发送时取最新的那一份。
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const getFocus = useCallback((): ChatFocus | null => focusRef.current, []);

  return (
    <ConversationPane
      scope="agent"
      getFocus={getFocus}
      queueWhileBusy
      onActiveKeyChange={onActiveKeyChange}
    >
      {(chat, conversation) => (
        <AgentSession
          chat={chat}
          conversation={conversation}
          draftPrompt={draftPrompt}
          onDraftConsumed={onDraftConsumed}
          autoSend={autoSend}
          onAutoSendConsumed={onAutoSendConsumed}
          {...props}
        />
      )}
    </ConversationPane>
  );
}

function AgentSession({
  chat,
  conversation,
  draftPrompt,
  onDraftConsumed,
  autoSend,
  onAutoSendConsumed,
  ...props
}: ModulePageProps & {
  chat: ModuleChat;
  conversation: ConversationControl;
  draftPrompt: string | null;
  onDraftConsumed: () => void;
  autoSend?: { id: string; text: string; uploads: UploadedFileMeta[] } | null;
  onAutoSendConsumed?: () => void;
}) {
  // 同一条消息只发一次：StrictMode 的双 effect 与后续重渲染都不能重复发送。
  const sentAutoSendRef = useRef<string | null>(null);
  useEffect(() => {
    if (autoSend === null || autoSend === undefined) return;
    if (sentAutoSendRef.current === autoSend.id) return;
    // 正在跑的一轮里不能插队（AI SDK 流式中发消息会直接失败、任务静默丢掉）：
    // 等这一轮收尾，下次渲染再发。
    if (chat.status === "submitted" || chat.status === "streaming") return;
    sentAutoSendRef.current = autoSend.id;
    chat.send(autoSend.text, autoSend.uploads);
    onAutoSendConsumed?.();
  }, [autoSend, chat, onAutoSendConsumed]);

  return (
    <div className="h-full overflow-hidden rounded-2xl bg-card shadow-sm">
      <ChatPanel
        messages={chat.messages}
        status={chat.status}
        errorText={chat.errorText}
        models={props.models}
        emptyTitle="把目标交给 GoodJob"
        emptyDescription="简历、岗位、公司都在右边。你可以直接让我改简历、整理岗位、查公司，或把一件事拆给几个子 Agent 并行做。"
        placeholder="例如：把这个岗位的 JD 存进岗位库，再按它改一版定制简历"
        onSelectModel={props.onSelectModel}
        onOpenModelSettings={props.onOpenModelSettings}
        allowSkills
        queueWhileBusy={chat.queueWhileBusy}
        queuedMessages={chat.queuedMessages}
        onRemoveQueuedMessage={chat.removeQueuedMessage}
        onEditQueuedMessage={chat.editQueuedMessage}
        onSendQueuedNow={chat.sendQueuedMessageNow}
        onSetCompactionThreshold={props.onSetCompactionThreshold}
        onSend={chat.send}
        onStop={chat.stop}
        onApprovalResponse={chat.respondApproval}
        onApprovalAlwaysAllow={chat.allowBrowserPermanently}
        conversationKey={conversation.activeKey}
        conversation={conversation}
        initialDraft={draftPrompt}
        onInitialDraftConsumed={onDraftConsumed}
      />
    </div>
  );
}
