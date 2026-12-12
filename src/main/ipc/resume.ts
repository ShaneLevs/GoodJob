import { ipcMain } from "electron";

import { IPC, type ResumeDocTarget } from "@shared/types";

import type { IpcDeps } from "./deps";

export function registerResumeIpc(deps: IpcDeps): void {
  const resumes = () => deps.manager.active().resumes;
  const mark = () => deps.manager.active().markActivity();

  ipcMain.handle(IPC.resumeList, () => resumes().list());
  ipcMain.handle(IPC.resumeCreate, (_event, name: string) => {
    const state = resumes().create(name);
    mark();
    return state;
  });
  ipcMain.handle(IPC.resumeRename, (_event, id: string, name: string) => {
    const state = resumes().rename(id, name);
    mark();
    return state;
  });
  ipcMain.handle(IPC.resumeDelete, (_event, id: string) => {
    const state = resumes().remove(id);
    mark();
    return state;
  });
  ipcMain.handle(IPC.resumeSelect, (_event, id: string) => resumes().select(id));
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
