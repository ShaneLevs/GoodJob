import { ipcMain } from "electron";

import { IPC, type ResumeDocTarget } from "@shared/types";

import type { IpcDeps } from "./deps";

export function registerResumeIpc(deps: IpcDeps): void {
  const resumes = () => deps.manager.active().resumes;
  const mark = () => deps.manager.active().markActivity();

  ipcMain.handle(IPC.resumeList, () => resumes().list());
  ipcMain.handle(IPC.resumeFinalize, (_event, draft?: string) => {
    const result = resumes().finalizeMain(typeof draft === "string" ? draft : undefined);
    mark();
    return result;
  });
  ipcMain.handle(IPC.resumeRead, (_event, target: ResumeDocTarget) => resumes().read(target));
  ipcMain.handle(IPC.resumeSave, (_event, target: ResumeDocTarget, content: string) => {
    const state = resumes().save(target, content);
    mark();
    return state;
  });
  ipcMain.handle(IPC.resumePhoto, (_event, relPath: string) => resumes().readPhotoDataUrl(relPath));
  ipcMain.handle(IPC.resumeTailoredList, () => resumes().listTailored());

  // 话术（scripts/<jobId>.md + 定稿 sidecar）：与岗位 1:1，话术管理 UI 直接读写。
  ipcMain.handle(IPC.resumeScriptList, () => resumes().listScripts());
  ipcMain.handle(IPC.resumeScriptRead, (_event, jobId: string) => resumes().readScript(jobId));
  ipcMain.handle(IPC.resumeScriptSave, (_event, jobId: string, content: string) => {
    const state = resumes().writeScript(jobId, content);
    mark();
    return state;
  });
  ipcMain.handle(IPC.resumeScriptFinalize, (_event, jobId: string) => {
    const state = resumes().finalizeScript(jobId);
    mark();
    return state;
  });
  ipcMain.handle(IPC.resumeIntegrityReports, (_event, resumeId: string) =>
    resumes().listIntegrityReports(resumeId),
  );
}
