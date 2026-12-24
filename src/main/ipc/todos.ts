import { ipcMain } from "electron";

import { IPC, type TodoCreateInput, type TodoUpdateInput } from "@shared/types";

import type { IpcDeps } from "./deps";

/** 待办事项（工作空间级）：左栏「待办」页与主 Agent 工具走同一套 store 校验。 */
export function registerTodosIpc(deps: IpcDeps): void {
  const todos = () => deps.manager.active().todos;
  ipcMain.handle(IPC.todosList, () => todos().list());
  ipcMain.handle(IPC.todosCreate, (_event, input: TodoCreateInput) => todos().create(input));
  ipcMain.handle(IPC.todosUpdate, (_event, id: string, patch: TodoUpdateInput) =>
    todos().update(id, patch),
  );
  ipcMain.handle(IPC.todosRemove, (_event, id: string) => {
    todos().remove(id);
  });
}
