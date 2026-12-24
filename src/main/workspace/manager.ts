import fs from "node:fs";

import { IPC, type WorkspacesState } from "@shared/types";

import type { SystemNotifyInput } from "../app/system-notify";
import type { BrowserAutomationService } from "../browser/automation/controller";
import type { BrowserAgentSettingsStore } from "../browser/automation/settings-store";
import { setLogWorkspace } from "../logging/service";
import type { NotifyService } from "../services/notify";
import { dropUsageStats } from "../services/usage-stats";
import type { ModelsStore } from "../stores/models";
import type { TodosStore } from "../stores/todos";
import type { ExportSettingsStore } from "../stores/export-settings";
import type { WorkspacesStore } from "../stores/workspaces";
import { TodosStore as TodosStoreImpl } from "../stores/todos";
import { workspacePaths } from "./paths";
import type { WorkspaceActivity } from "./activity";
import { MemoryStore } from "../stores/memory";
import type { SessionSendToUi, WorkspaceSession } from "./session";
import { WorkspaceSession as WorkspaceSessionImpl } from "./session";

export interface WorkspaceManagerDeps {
  workspaces: WorkspacesStore;
  models: ModelsStore;
  browser: BrowserAutomationService;
  browserSettings: BrowserAgentSettingsStore;
  notify: NotifyService;
  /** 用户授权的导出目录（全局设置，所有工作空间共用）。 */
  exportSettings: ExportSettingsStore;
  /** 当前 Markdown 主题（简历模板）：传给每个工作空间会话的 Agent 导出。 */
  markdownThemeId: () => string;
  /** GoodJob 版本号：透传给 Agent 系统提示的「当前环境」一节。 */
  appVersion: string;
  systemNotify: (input: SystemNotifyInput) => void;
  sendToUi: SessionSendToUi;
  activity: WorkspaceActivity;
}

/**
 * 多工作空间会话管理器。
 *
 * - 每个被访问过的工作空间有一个 `WorkspaceSession`，一直在内存里活着；
 * - 切换只改活动指针，正在跑的任务不会被打断；
 * - 删除空间时先切走（如果删的是当前空间），再中止该会话、删目录、改索引。
 */
export class WorkspaceManager {
  private readonly sessions = new Map<string, WorkspaceSession>();
  private readonly busyState = new Map<string, boolean>();
  private currentId: string;

  constructor(private readonly deps: WorkspaceManagerDeps) {
    this.currentId = deps.workspaces.current.id;
  }

  get activeId(): string {
    return this.currentId;
  }

  isActive(id: string): boolean {
    return id === this.currentId;
  }

  state(): WorkspacesState {
    return { ...this.deps.workspaces.state(), busyIds: this.busyIds() };
  }

  /** 当前有 run / 工作流 / 后台任务的空间。 */
  busyIds(): string[] {
    const ids: string[] = [];
    for (const [id, session] of this.sessions) {
      if (session.isBusy()) ids.push(id);
    }
    return ids;
  }

  /** 会话忙碌状态变化：只在 true/false 翻转时推一条。 */
  private reportBusy(id: string): void {
    if (!this.sessions.has(id)) return;
    const busy = this.sessions.get(id)?.isBusy() === true;
    if (this.busyState.get(id) === busy) return;
    this.busyState.set(id, busy);
    this.deps.sendToUi(IPC.workspaceBusy, { id, busy });
  }

  /** 工作日志用：优先复用活着的会话，否则只建一个轻量 MemoryStore。 */
  memoryFor(id: string): MemoryStore {
    const session = this.sessions.get(id);
    if (session !== undefined) return session.memory;
    return new MemoryStore(workspacePaths(this.deps.workspaces.root.root, id));
  }

  /** 待办提醒用：有活跃会话就复用它的 store（提醒标记同步刷新内存），否则临时读盘。 */
  todosFor(id: string): TodosStore {
    const session = this.sessions.get(id);
    if (session !== undefined) return session.todos;
    return new TodosStoreImpl(workspacePaths(this.deps.workspaces.root.root, id));
  }

  /** 已存在的会话（不创建）；跨工作空间的收尾消息按 id 精确投递。 */
  session(id: string): WorkspaceSession | null {
    return this.sessions.get(id) ?? null;
  }

  /** 当前活动会话；第一次访问时按需创建。 */
  active(): WorkspaceSession {
    return this.ensure(this.currentId);
  }

  ensure(id: string): WorkspaceSession {
    const existing = this.sessions.get(id);
    if (existing !== undefined) return existing;

    const paths = this.deps.workspaces.prepare(id);
    const session = new WorkspaceSessionImpl({
      paths,
      models: this.deps.models,
      browser: this.deps.browser,
      browserSettings: this.deps.browserSettings,
      notify: this.deps.notify,
      exportSettings: this.deps.exportSettings,
      markdownThemeId: this.deps.markdownThemeId,
      workspaceName: () => this.deps.workspaces.nameOf(id),
      appVersion: this.deps.appVersion,
      systemNotify: this.deps.systemNotify,
      sendToUi: this.deps.sendToUi,
      isActive: () => this.isActive(id),
      onBusyChange: () => this.reportBusy(id),
      activity: this.deps.activity,
    });
    this.sessions.set(id, session);
    return session;
  }

  /** 切换活动工作空间：只换指针，不中止任何后台任务。 */
  activate(id: string): WorkspacesState {
    if (id !== this.currentId) {
      // 旧空间还活着的 run 从这一刻起由 main 落盘，页面卸载不会让结果丢失。
      this.sessions.get(this.currentId)?.takeOverRunning();
    }
    this.deps.workspaces.switchTo(id);
    this.currentId = id;
    setLogWorkspace(id);
    this.ensure(id);
    const state = this.state();
    this.deps.sendToUi(IPC.workspaceChanged, state);
    return state;
  }

  create(name: string): WorkspacesState {
    const info = this.deps.workspaces.create(name);
    return this.activate(info.id);
  }

  rename(id: string, name: string): WorkspacesState {
    this.deps.workspaces.rename(id, name);
    const state = this.state();
    this.deps.sendToUi(IPC.workspaceListChanged, state);
    return state;
  }

  /**
   * 永久删除。`confirmName` 必须与当前名字完全一致（trim 后），
   * 界面与 main 各校验一次，防止绕过对话框直接调 IPC。
   */
  async remove(id: string, confirmName: string): Promise<WorkspacesState> {
    if (typeof confirmName !== "string") throw new Error("确认名称必须是文本。");
    const target = this.deps.workspaces.find(id);
    if (target === null) throw new Error(`工作空间不存在：${id}`);
    if (confirmName.trim() !== target.name) {
      throw new Error("输入的工作空间名称不一致，已取消删除。");
    }
    if (this.deps.workspaces.state().items.length <= 1) {
      throw new Error("至少保留一个工作空间。");
    }

    // 删当前空间先切到另一个：之后的 abort / 删目录都在非活动状态下做。
    if (this.currentId === id) {
      const fallback = this.deps.workspaces
        .state()
        .items.find((item) => item.id !== id);
      if (fallback === undefined) throw new Error("至少保留一个工作空间。");
      this.activate(fallback.id);
    }

    this.deps.browser.abortWorkspace(id);
    const session = this.sessions.get(id);
    if (session !== undefined) {
      await session.abortAndWait();
      session.dispose();
      this.sessions.delete(id);
      this.busyState.delete(id);
      this.deps.sendToUi(IPC.workspaceBusy, { id, busy: false });
    }

    const dir = workspacePaths(this.deps.workspaces.root.root, id).dir;
    fs.rmSync(dir, { recursive: true, force: true });
    dropUsageStats(id);

    this.deps.workspaces.remove(id);
    const state = this.state();
    this.deps.sendToUi(IPC.workspaceListChanged, state);
    return state;
  }

  /** 全局默认模型变了：清掉所有会话的自动切换结果。 */
  resetModelSessions(): void {
    for (const session of this.sessions.values()) session.modelSessions.resetAll();
  }

  /** 退出前把「当天有改动」标记同步落盘。 */
  flushActivity(): void {
    this.deps.activity.flushAll();
  }

  /** 退出应用：所有空间的 Agent / 子任务 / 后台任务一起停。 */
  abortAll(): void {
    for (const session of this.sessions.values()) session.abort();
  }

  disposeAll(): void {
    for (const session of this.sessions.values()) session.dispose();
    this.sessions.clear();
  }
}
