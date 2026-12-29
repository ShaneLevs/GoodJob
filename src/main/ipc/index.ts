import { ipcMain } from "electron";

import { IPC } from "@shared/types";

import { registerActivityIpc } from "./activity";
import { registerChatIpc } from "./chat";
import { registerDomainIpc } from "./domain";
import type { IpcDeps, SendToUi } from "./deps";
import { registerExportIpc } from "./export";
import { registerLogsIpc } from "./logs";
import { registerMapIpc } from "./map";
import { registerMemoryIpc } from "./memory";
import { registerResumeIpc } from "./resume";
import { registerSettingsIpc } from "./settings";
import { registerSkillsIpc } from "./skills";
import { registerUiIpc } from "./ui";
import { registerUpdateIpc } from "./update";
import { registerLiveAssistIpc } from "./live-assist";
import { registerVoiceIpc } from "./voice";
import { registerWindowControlIpc } from "./window-controls";
import { registerTodosIpc } from "./todos";
import { registerWorkspaceIpc } from "./workspace";

export type { IpcDeps } from "./deps";

/** Registers process-wide handlers exactly once; they resolve the live window lazily. */
export function registerIpc(deps: IpcDeps): void {
  const sendToUi: SendToUi = (channel, payload) => {
    const win = deps.getWindow();
    if (win === null || win.isDestroyed()) return;
    win.webContents.send(channel, payload);
  };

  ipcMain.handle(IPC.appInfo, () => deps.appInfo());
  registerWindowControlIpc(deps);
  registerChatIpc(deps, sendToUi);
  registerResumeIpc(deps);
  registerDomainIpc(deps);
  registerTodosIpc(deps);
  registerUiIpc(deps, sendToUi);
  registerSettingsIpc(deps);
  registerSkillsIpc(deps);
  registerExportIpc(deps);
  registerVoiceIpc(deps);
  registerLiveAssistIpc(deps);
  registerLogsIpc();
  registerActivityIpc(deps);
  registerMemoryIpc(deps);
  registerMapIpc(deps);
  registerWorkspaceIpc(deps, sendToUi);
  registerUpdateIpc(deps);
}
