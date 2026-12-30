import { dialog, ipcMain } from "electron";

import { IPC, type SkillRunRequest } from "@shared/types";

import { commandSkillInfos } from "../agent/skills";
import { planSkillRun } from "../services/skill-runner";
import type { IpcDeps } from "./deps";

/**
 * 用户 Skill 库 IPC：工作空间 `skills/` 目录（一个 Skill 一个文件夹 + SKILL.md）。
 * 设置 → Skill 管理、主对话 `/` 选择框、主 Agent 的 skill_* 工具读写的都是同一份磁盘。
 * 读取 / 写入 / 路径校验都在 `SkillStore`，渲染层不接触文件系统。
 */
export function registerSkillsIpc(deps: IpcDeps): void {
  const active = () => deps.manager.active();

  ipcMain.handle(IPC.skillsList, () => active().skills.list());
  ipcMain.handle(IPC.skillsSelectable, () => commandSkillInfos(active().skills.list()));

  ipcMain.handle(IPC.skillsImport, async () => {
    const win = deps.getWindow();
    const options = {
      title: "上传 Skill（选择一个包含 SKILL.md 的文件夹）",
      buttonLabel: "上传 Skill",
      properties: ["openDirectory" as const],
    };
    const picked =
      win === null
        ? await dialog.showOpenDialog(options)
        : await dialog.showOpenDialog(win, options);
    if (picked.canceled || picked.filePaths.length === 0) return null;
    return active().skills.importFolder(picked.filePaths[0]!);
  });

  ipcMain.handle(IPC.skillsSave, (_event, name: string, content: string) =>
    active().skills.update({ name, content }),
  );
  ipcMain.handle(IPC.skillsDelete, (_event, name: string) => {
    active().skills.remove(name);
  });

  ipcMain.handle(IPC.skillsPreviewRun, (_event, request: SkillRunRequest) => {
    const store = active().skills;
    // 只允许预览当前工作空间真实存在的用户 Skill（内置预制 Skill 无磁盘目录）
    if (store.get(request.name) === null) {
      throw new Error(`用户 Skill「${request.name}」不存在。`);
    }
    return planSkillRun(store.dir, request).preview;
  });
}
