import { useCallback, useMemo, useRef } from "react";

import type { ChatFocus, WorkspaceUiState } from "@shared/types";

import { ChatPanel } from "@/components/chat/ChatPanel";
import { ConversationPane, type ConversationControl } from "@/components/chat/conversation-pane";
import type { ModuleChat } from "@/components/chat/use-module-chat";

import type { ModulePageProps } from "../shared/module-page";
import { WorkflowPanel } from "./WorkflowPanel";
import { useWorkflow } from "./use-workflow";

/**
 * 「GoodJob」主 Agent 页：整个应用唯一的对话入口。
 *
 * 它只做一件事——把对话卡铺满中栏。简历 / 岗位 / 公司的数据不在这一页里：
 * 它们在右栏的 `PanelDock` 里，两者没有任何共享状态（切页签、开面板都不影响
 * 这里的挂载与流式）。
 *
 * 唯一与右栏有关的往来，是把「用户此刻在看什么」随消息带给 main（`focus`），
 * 让模型知道"这个岗位""这份简历"指谁。它是单向的：只读 `ui`，不改它。
 */
export function AgentPage({
  ui,
  draftPrompt,
  onDraftConsumed,
  ...props
}: ModulePageProps & {
  ui: WorkspaceUiState;
  /** 面板里「让 Agent 起草 / 优化」填进来的提示词；消费一次即清。 */
  draftPrompt: string | null;
  onDraftConsumed: () => void;
}) {
  /** 右栏此刻的页签状态 → ChatFocus（只读快照，不参与对话挂载）。 */
  const focus = useMemo<ChatFocus>(
    () => ({
      active: ui.panels.find((panel) => panel.id === ui.activePanelId) ?? null,
      open: ui.panels,
    }),
    [ui.panels, ui.activePanelId],
  );
  // transport 只建一次：把快照放在 ref 里，每次发送时取最新的那一份。
  const focusRef = useRef(focus);
  focusRef.current = focus;
  const getFocus = useCallback((): ChatFocus | null => focusRef.current, []);

  return (
    <ConversationPane scope="agent" getFocus={getFocus}>
      {(chat, conversation) => (
        <AgentSession
          chat={chat}
          conversation={conversation}
          draftPrompt={draftPrompt}
          onDraftConsumed={onDraftConsumed}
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
  ...props
}: ModulePageProps & {
  chat: ModuleChat;
  conversation: ConversationControl;
  draftPrompt: string | null;
  onDraftConsumed: () => void;
}) {
  const workflow = useWorkflow(conversation.activeKey);

  const chatPane = (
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
        onSend={chat.send}
        onStop={chat.stop}
        onApprovalResponse={chat.respondApproval}
        conversationKey={conversation.activeKey}
        conversation={conversation}
        initialDraft={draftPrompt}
        onInitialDraftConsumed={onDraftConsumed}
      />
    </div>
  );

  if (workflow === null) return chatPane;

  // 工作流进行中：对话卡与流程图并排（和旧版一样，只在真的建了工作流时出现）。
  return (
    <div className="flex h-full min-h-0 gap-2">
      <div className="min-w-0 flex-1">{chatPane}</div>
      <div className="w-[38%] min-w-80 shrink-0">
        <WorkflowPanel workflow={workflow} />
      </div>
    </div>
  );
}
