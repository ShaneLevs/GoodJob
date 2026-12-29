import path from "node:path";

import { app, globalShortcut, type BrowserWindow } from "electron";

import { IPC } from "@shared/types";

import { exportsDir as attachmentExportsDir, resolveAttachmentFile } from "../browser/automation/attachments";
import { BrowserAutomationService } from "../browser/automation/controller";
import { EgoBrowserService, EgoLiteDetector } from "../browser/automation/ego";
import { BrowserAgentSettingsStore } from "../browser/automation/settings-store";
import { NotifyService } from "../services/notify";
import { MapService } from "../services/map";
import { LiveAssistService } from "../services/live-assist";
import { VoiceService } from "../services/voice";
import { WorklogService } from "../services/worklog";
import { TodoReminderService } from "../services/todo-reminders";
import { UpdateService } from "../services/updater";
import { initUsageStats } from "../services/usage-stats";
import { SystemNotifier } from "./system-notify";
import { initRunLog, log, setLogWorkspace } from "../logging/service";
import { ModelsStore } from "../stores/models";
import { MapSettingsStore } from "../stores/map-settings";
import { NotifyStore } from "../stores/notify";
import { ExportSettingsStore } from "../stores/export-settings";
import { PreferencesStore } from "../stores/preferences";
import { VoiceSettingsStore } from "../stores/voice";
import { WorkspacesStore } from "../stores/workspaces";
import { WorkspaceActivity } from "../workspace/activity";
import { WorkspaceManager } from "../workspace/manager";
import type { WorkspaceSession } from "../workspace/session";
import { workspacePaths, type RootPaths } from "../workspace/paths";

export interface AppContext {
  /** 根目录路径表（设置 / 缓存 / 日志，不跟工作空间走）。 */
  root: RootPaths;
  workspaces: WorkspacesStore;
  manager: WorkspaceManager;
  preferences: PreferencesStore;
  models: ModelsStore;
  mapSettings: MapSettingsStore;
  map: MapService;
  notify: NotifyService;
  notifyStore: NotifyStore;
  worklog: WorklogService;
  /** 待办定时提醒调度（全工作空间遍历；到点发系统通知 + 邮件）。 */
  todoReminders: TodoReminderService;
  voice: VoiceService;
  voiceSettings: VoiceSettingsStore;
  /** 实时听题：系统音频采集 + 流式识别 + 语料库匹配（悬浮答案窗）。 */
  liveAssist: LiveAssistService;
  browser: BrowserAutomationService;
  browserSettings: BrowserAgentSettingsStore;
  /** 工作空间改动日期标记（工作日志调度门槛 + 数据统计页活动热力图）。 */
  activity: WorkspaceActivity;
  /** 用户授权的导出目录（`~/.goodjob/exports.json`，全局设置）。 */
  exportSettings: ExportSettingsStore;
  updates: UpdateService;

  // ——— 当前活动工作空间的会话字段（每次读取时解析，切换后自动指向新会话）———
  readonly conversations: WorkspaceSession["conversations"];
  readonly resumes: WorkspaceSession["resumes"];
  readonly memory: WorkspaceSession["memory"];
  readonly companies: WorkspaceSession["companies"];
  readonly jobs: WorkspaceSession["jobs"];
  readonly jobSearch: WorkspaceSession["jobSearch"];
  readonly pipeline: WorkspaceSession["pipeline"];
  readonly todos: WorkspaceSession["todos"];
  readonly interviews: WorkspaceSession["interviews"];
  readonly tasks: WorkspaceSession["tasks"];
  readonly ui: WorkspaceSession["ui"];
  readonly runtime: WorkspaceSession["runtime"];
  readonly workflow: WorkspaceSession["workflow"];
  readonly inbox: WorkspaceSession["inbox"];
  readonly modelSessions: WorkspaceSession["modelSessions"];
  readonly dispatchSnapshot: WorkspaceSession["dispatchSnapshot"];
}

export interface AppContextOptions {
  getWindow: () => BrowserWindow | null;
  /** 实时听题的悬浮答案窗（由 main/index.ts 创建；未传时只更新主窗口状态）。 */
  overlay?: {
    show: () => void;
    hide: () => void;
    resize: (width: number, height: number) => void;
    send: (channel: string, payload: unknown) => void;
  };
  /** 点系统通知时把窗口叫回来（含从托盘隐藏 / 最小化恢复）。 */
  onActivateWindow?: () => void;
  /** 重启安装更新前调用：先标记真正退出，别让托盘模式的关窗拦截卡住 quit。 */
  onBeforeInstallUpdate?: () => void;
}

/** 构造全局设置与工作空间管理器；窗口本身由 app/window.ts 负责。 */
export function createAppContext({
  getWindow,
  overlay,
  onActivateWindow,
  onBeforeInstallUpdate,
}: AppContextOptions): AppContext {
  // 工作空间索引必须先建：一个工作空间就是一个文件夹，其余数据都挂在它下面。
  const workspaces = new WorkspacesStore();
  // 运行日志：根目录下的 logs/，按天分目录、保留 7 天、跨工作空间统一。
  initRunLog(workspaces.root.logs);
  // Token 用量统计：每个工作空间一份 usage.json，记账走日志同款工作空间上下文。
  initUsageStats(workspaces.root.root);
  setLogWorkspace(workspaces.currentPaths.id);
  log("app", "app:ready");

  const preferences = new PreferencesStore();
  let managerRef: WorkspaceManager | null = null;
  const sendToUi = (channel: string, payload: unknown): void => {
    // 浏览器步骤是全局执行器发出来的：后台空间的步骤不能画到当前空间的实时轨迹里。
    if (channel === IPC.agentStepEvent) {
      const workspaceId = (payload as { workspaceId?: unknown }).workspaceId;
      if (
        typeof workspaceId === "string" &&
        managerRef !== null &&
        workspaceId !== managerRef.activeId
      ) {
        return;
      }
    }
    const win = getWindow();
    if (win === null || win.isDestroyed()) return;
    win.webContents.send(channel, payload);
  };

  const updates = new UpdateService({
    preferences,
    send: (state) => sendToUi(IPC.updateState, state),
    onBeforeInstall: onBeforeInstallUpdate,
  });

  // 系统通知：Agent 关键节点（执行完成 / 需要审批 / 子任务结束）弹出。
  const notifier = new SystemNotifier({
    getWindow,
    onActivate:
      onActivateWindow ??
      (() => {
        const win = getWindow();
        if (win === null || win.isDestroyed()) return;
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
      }),
  });

  // 设置（基础设置 / Agent 设置）全在根目录，所有工作空间共用一份。
  const models = new ModelsStore(workspaces.root);

  // 地图与通勤：高德 Web 服务 Key 是机器级凭据；地理编码 / 路径规划只跑在 main。
  const mapSettings = new MapSettingsStore(workspaces.root);
  const map = new MapService(mapSettings);

  // 通知（P3 M3）：设置是全局的，只做通知 / 确认邮件与回信监控。
  const notifyStore = new NotifyStore(workspaces.root);
  const notify = new NotifyService({ store: notifyStore });

  // 语音模型（TTS / ASR）：设置全局一份；原生 AOQ 引擎懒加载。
  let voice!: VoiceService;
  const voiceSettings = new VoiceSettingsStore(
    workspaces.root,
    () => voice.sdkStatus(),
    () => voice.microphoneAccess(),
  );

  // 浏览器自动化：执行器全局一个，任务空间按「工作空间 + 会话」隔离。
  const browserSettings = new BrowserAgentSettingsStore(workspaces.root);
  // 用户授权的导出目录：Agent 只能往这里写；全局一份，所有工作空间共用。
  const exportSettings = new ExportSettingsStore(workspaces.root);
  const egoDetector = new EgoLiteDetector();
  const browser = new BrowserAutomationService({
    detector: egoDetector,
    settings: browserSettings,
    createEgo: (info) =>
      new EgoBrowserService(info, {
        settings: browserSettings,
        // 目录按任务所属工作空间解析（见 BrowserAutomationService 的 workspaceId）。
        logsDir: (workspaceId) => workspacePaths(workspaces.root.root, workspaceId).logs,
        cacheDir: (workspaceId) => workspacePaths(workspaces.root.root, workspaceId).cache,
        resolveAttachment: (workspaceId, uploadsDir, fileName) =>
          resolveAttachmentFile(
            {
              uploads:
                uploadsDir ?? workspacePaths(workspaces.root.root, workspaceId).uploads,
              cache: workspacePaths(workspaces.root.root, workspaceId).cache,
            },
            fileName,
          ),
        uploadsDir: (workspaceId) => workspacePaths(workspaces.root.root, workspaceId).uploads,
        exportsDir: (workspaceId) =>
          attachmentExportsDir(workspacePaths(workspaces.root.root, workspaceId)),
        sendToUi,
      }),
  });
  void browser.backendStatus().then((status) => {
    console.log(
      status.installed
        ? `[browser] 自动化后端：EGO LITE ${status.version ?? "（版本未知）"}（${status.command ?? ""}）`
        : "[browser] 未检测到 EGO LITE：浏览器任务不可用，设置页会给出安装入口。",
    );
  });

  const activity = new WorkspaceActivity(workspaces.root.root);
  const manager = new WorkspaceManager({
    workspaces,
    models,
    browser,
    browserSettings,
    notify,
    exportSettings,
    markdownThemeId: () => preferences.markdown.themeId,
    appVersion: app.getVersion(),
    systemNotify: (input) => notifier.notify(input),
    sendToUi,
    activity,
  });
  managerRef = manager;

  // 语言服务要读当前活动空间的 cache 放临时文件。
  voice = new VoiceService({
    settings: voiceSettings,
    workDir: () => path.join(manager.active().paths.cache, "voice"),
    emit: (state) => sendToUi(IPC.voiceState, state),
    emitLevel: (level) => sendToUi(IPC.voiceLevel, level),
  });

  // 实时听题：系统音频 helper → 流式 ASR → 语料库检索 → 悬浮窗。
  const liveAssist = new LiveAssistService({
    preferences,
    voiceSettings,
    voice,
    corpus: () => manager.active().corpus,
    workDir: () => path.join(manager.active().paths.cache, "voice"),
    helperPath: LiveAssistService.defaultHelperPath(),
    emit: (state) => {
      sendToUi(IPC.liveAssistState, state);
      overlay?.send(IPC.liveAssistState, state);
    },
    showOverlay: () => overlay?.show(),
    hideOverlay: () => overlay?.hide(),
    resizeOverlay: (width, height) => overlay?.resize(width, height),
    registerShortcut: (accelerator, handler) => globalShortcut.register(accelerator, handler),
    unregisterShortcut: (accelerator) => globalShortcut.unregister(accelerator),
  });

  // 每日工作日志：调度全局一条，按工作空间遍历（见 services/worklog 与 activity）。
  const worklog = new WorklogService({
    models,
    workspaces: () => workspaces.state().items,
    memoryFor: (id) => manager.memoryFor(id),
    activity,
  });

  // 待办定时提醒：到开始时间 / 提前提醒时刻发系统通知并尝试发邮件。
  const todoReminders = new TodoReminderService({
    workspaces: () => workspaces.state().items,
    todosFor: (id) => manager.todosFor(id),
    notify,
    systemNotify: (input) => notifier.notify(input),
    workspaceName: (id) => workspaces.nameOf(id),
  });

  const active = (): WorkspaceSession => manager.active();

  return {
    root: workspaces.root,
    workspaces,
    manager,
    preferences,
    models,
    mapSettings,
    map,
    notify,
    notifyStore,
    worklog,
    todoReminders,
    voice,
    voiceSettings,
    liveAssist,
    browser,
    browserSettings,
    activity,
    exportSettings,
    updates,
    get conversations() {
      return active().conversations;
    },
    get resumes() {
      return active().resumes;
    },
    get memory() {
      return active().memory;
    },
    get companies() {
      return active().companies;
    },
    get jobs() {
      return active().jobs;
    },
    get jobSearch() {
      return active().jobSearch;
    },
    get pipeline() {
      return active().pipeline;
    },
    get todos() {
      return active().todos;
    },
    get interviews() {
      return active().interviews;
    },
    get tasks() {
      return active().tasks;
    },
    get ui() {
      return active().ui;
    },
    get runtime() {
      return active().runtime;
    },
    get workflow() {
      return active().workflow;
    },
    get inbox() {
      return active().inbox;
    },
    get modelSessions() {
      return active().modelSessions;
    },
    get dispatchSnapshot() {
      return active().dispatchSnapshot;
    },
  };
}
