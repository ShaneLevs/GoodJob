import { ipcMain } from "electron";

import { IPC } from "@shared/types";

import { setLogWorkspace } from "../logging/service";

import type { IpcDeps, SendToUi } from "./deps";

export function registerWorkspaceIpc(deps: IpcDeps, sendToUi: SendToUi): void {
  const {
    runtime,
    workflow,
    inbox,
    browser,
    tasks,
    notify,
    worklog,
    workspaces,
    conversations,
    modelSessions,
    resumes,
    memory,
    ui,
    companies,
    jobs,
    jobSearch,
    pipeline,
    interviews,
  } = deps;

  ipcMain.handle(IPC.workspaceGet, () => workspaces.state());
  ipcMain.handle(IPC.workspaceSwitch, (_event, id: string) => {
    runtime.abortAll();
    // 浏览器任务跟着停：tab 锁与审计缓冲清掉（日志文件留在原工作区）。
    browser.onWorkspaceSwitch();
    // 后台任务也停掉：注册表只在内存里，结果都在各工作区的实体文件里。
    tasks.stopAll();
    // 通知服务跟着停：断掉调度与 IMAP 长连接（等待中的确认门按取消处理）。
    // 设置本身是全局的，不随工作区变，所以 notifyStore / browserSettings / models
    // 都不需要 useWorkspace。
    notify.stopAll();
    // 工作日志调度跟着停：memory.useWorkspace 换了文件之后重启，新工作区从自己的
    // Memory/worklog/ 判断要不要生成。
    worklog.stopAll();
    // 生效模型是会话级的：切工作区时清空，新工作区从用户选的默认模型开始。
    modelSessions.resetAll();
    const state = workspaces.switchTo(id);
    // 一切数据跟着工作区走：切完换文件重读，并广播给渲染层刷新。
    const paths = workspaces.currentPaths;
    // 之后写入的运行日志归到新工作区（工作日志按这个标记回读）。
    setLogWorkspace(paths.id);
    conversations.useWorkspace(paths);
    resumes.useWorkspace(paths);
    memory.useWorkspace(paths);
    ui.useWorkspace(paths);
    companies.useWorkspace(paths);
    jobs.useWorkspace(paths);
    jobSearch.useWorkspace(paths);
    pipeline.useWorkspace(paths);
    interviews.useWorkspace(paths);
    workflow.useWorkspace(paths);
    inbox.useWorkspace(paths);
    // 调度随新工作区继续跑（stopAll 清掉了 ticker）。
    notify.start();
    worklog.start();
    sendToUi(IPC.workspaceChanged, state);
    return state;
  });
}
