import { ipcMain } from "electron";

import { IPC, reviveChatFocus, reviveWorkspaceUi, type WorkspaceUiState } from "@shared/types";

import type { IpcDeps, SendToUi } from "./deps";

/**
 * 右栏页签：读写工作空间的 `ui.json`。
 *
 * 页签状态是纯界面偏好，唯一的写入方是渲染层（用户点开 / 关掉 / 拖宽时整份交回）。
 * main 只做三件事：收敛成合法值再落盘；接收渲染层实时推送的界面焦点（`ui:focus`，
 * 只放会话内存供 `panel_list` 查询）；把 Agent 的 `panel_open` / `panel_close` /
 * `panel_filter` 广播给渲染层。
 */
export function registerUiIpc(deps: IpcDeps, _sendToUi: SendToUi): void {
  const ui = () => deps.manager.active().ui;
  ipcMain.handle(IPC.uiGet, () => ui().get());
  ipcMain.handle(IPC.uiSave, (_event, state: WorkspaceUiState) =>
    ui().save(reviveWorkspaceUi(state)),
  );
  // 渲染层实时推送「用户此刻在看什么」：只放会话内存，panel_list 工具按需查询。
  ipcMain.on(IPC.uiFocus, (_event, focus: unknown) => {
    deps.manager.active().setUiFocus(reviveChatFocus(focus));
  });
}
