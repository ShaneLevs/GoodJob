import { ipcMain } from "electron";

import { IPC, reviveWorkspaceUi, type WorkspaceUiState } from "@shared/types";

import type { IpcDeps, SendToUi } from "./deps";

/**
 * 右栏页签：读写工作空间的 `ui.json`。
 *
 * 页签状态是纯界面偏好，唯一的写入方是渲染层（用户点开 / 关掉 / 拖宽时整份交回）。
 * main 只做两件事：收敛成合法值再落盘，以及把 Agent 的 `panel_open` / `panel_close` /
 * `panel_filter` 广播过来——后三者是单向事件而不是状态同步。
 */
export function registerUiIpc(deps: IpcDeps, _sendToUi: SendToUi): void {
  const ui = () => deps.manager.active().ui;
  ipcMain.handle(IPC.uiGet, () => ui().get());
  ipcMain.handle(IPC.uiSave, (_event, state: WorkspaceUiState) =>
    ui().save(reviveWorkspaceUi(state)),
  );
}
