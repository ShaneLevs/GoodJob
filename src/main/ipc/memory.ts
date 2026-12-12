import { ipcMain } from "electron";

import { IPC, type MemoryState } from "@shared/types";

import type { IpcDeps } from "./deps";

/**
 * 工作空间记忆（右栏「记忆」页签）。
 *
 * 界面与 Agent 工具读写的是**同一批文件**：这里改完 Memory.md，下一轮会话注入的
 * 就是新内容；工作日志的「生成」按钮和每日调度走同一个 WorklogService。
 */
export function registerMemoryIpc(deps: IpcDeps): void {
  const memory = () => deps.manager.active().memory;
  const snapshot = (): MemoryState => ({
    memory: memory().read(),
    worklogs: memory().listWorklogs(),
  });

  ipcMain.handle(IPC.memoryGet, () => snapshot());

  ipcMain.handle(IPC.memorySave, (_event, content: unknown) => {
    if (typeof content !== "string") throw new Error("记忆内容必须是文本。");
    memory().write(content);
    deps.manager.active().markActivity();
    return snapshot();
  });

  ipcMain.handle(IPC.memoryWorklogRead, (_event, date: unknown) =>
    typeof date === "string" ? memory().readWorklog(date) : "",
  );

  ipcMain.handle(IPC.memoryWorklogSave, (_event, date: unknown, content: unknown) => {
    if (typeof date !== "string" || typeof content !== "string") {
      throw new Error("工作日志需要日期与正文。");
    }
    memory().writeWorklog(date, content);
    deps.manager.active().markActivity();
    return snapshot();
  });

  ipcMain.handle(IPC.memoryWorklogGenerate, async (_event, date: unknown) => {
    await deps.worklog.generate(
      deps.manager.activeId,
      typeof date === "string" && date !== "" ? date : undefined,
    );
    return snapshot();
  });
}
