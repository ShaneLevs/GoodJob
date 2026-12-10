import path from "node:path";

import type { BrowserWindow } from "electron";

import {
  IPC,
  SUBAGENT_USER_CANCELED_REASON,
  type ConversationKey,
  type DispatchBoardState,
  type DomainEntity,
  type InboxState,
  type WorkflowTask,
} from "@shared/types";

import type { AgentDeps } from "../agent/deps";
import { DispatchBoard } from "../agent/dispatch-board";
import { buildInboxItem, InboxStore } from "../agent/inbox";
import { ModelSessionStore } from "../agent/model-fallback";
import { AgentRuntime } from "../agent/runtime";
import { toInboxTask, WorkflowService } from "../agent/workflow";
import { exportsDir as attachmentExportsDir, resolveAttachmentFile } from "../browser/automation/attachments";
import { BrowserAutomationService } from "../browser/automation/controller";
import { EgoBrowserService, EgoLiteDetector } from "../browser/automation/ego";
import { BrowserAgentSettingsStore } from "../browser/automation/settings-store";
import { NotifyService } from "../services/notify";
import { exportPdfToFile } from "../services/pdf-export";
import { TaskManager } from "../services/tasks";
import { VoiceService } from "../services/voice";
import { WorklogService } from "../services/worklog";
import { UpdateService } from "../services/updater";
import { SystemNotifier } from "./system-notify";
import { initRunLog, log, setLogWorkspace } from "../logging/service";
import { ConversationsStore } from "../stores/conversations";
import { CompaniesStore } from "../stores/domain/companies";
import { InterviewsStore } from "../stores/domain/interviews";
import { JobsStore } from "../stores/domain/jobs";
import { PipelineStore } from "../stores/domain/pipeline";
import { onCollectionChanged } from "../stores/json-collection";
import { MemoryStore } from "../stores/memory";
import { ModelsStore } from "../stores/models";
import { NotifyStore } from "../stores/notify";
import { PreferencesStore } from "../stores/preferences";
import { JobSearchStore, onJobSearchChanged } from "../stores/job-search";
import { ResumeStore } from "../stores/resumes";
import { UiStore } from "../stores/ui";
import { VoiceSettingsStore } from "../stores/voice";
import { WorkspacesStore } from "../stores/workspaces";
import type { RootPaths } from "../workspace/paths";

export interface AppContext {
  /** 根目录路径表（设置 / 缓存 / 日志，不跟工作区走）。 */
  root: RootPaths;
  workspaces: WorkspacesStore;
  preferences: PreferencesStore;
  models: ModelsStore;
  /** 会话级生效模型（自动切换后写回；重启 / 切工作区清空）。 */
  modelSessions: ModelSessionStore;
  conversations: ConversationsStore;
  resumes: ResumeStore;
  memory: MemoryStore;
  companies: CompaniesStore;
  jobs: JobsStore;
  /** 求职偏好（P6-C）：工作区级单例。 */
  jobSearch: JobSearchStore;
  pipeline: PipelineStore;
  interviews: InterviewsStore;
  tasks: TaskManager;
  notify: NotifyService;
  notifyStore: NotifyStore;
  /** 每日工作日志调度与生成（右栏「记忆」页签的手动生成也走它）。 */
  worklog: WorklogService;
  voice: VoiceService;
  voiceSettings: VoiceSettingsStore;
  browser: BrowserAutomationService;
  browserSettings: BrowserAgentSettingsStore;
  /** 右栏页签 / 宽度 / 开合（工作区级 `ui.json`）。 */
  ui: UiStore;
  runtime: AgentRuntime;
  workflow: WorkflowService;
  /** 子任务回执收件箱（后台派发的子 agent 结果）。 */
  inbox: InboxStore;
  /** 派发活动面板快照（对话顶部活动条；activityId → 活动状态 + 回执）。 */
  dispatchSnapshot: (key: ConversationKey) => DispatchBoardState;
  updates: UpdateService;
}

export interface AppContextOptions {
  getWindow: () => BrowserWindow | null;
  /** 点系统通知时把窗口叫回来（含从托盘隐藏 / 最小化恢复）。 */
  onActivateWindow?: () => void;
  /** 重启安装更新前调用：先标记真正退出，别让托盘模式的关窗拦截卡住 quit。 */
  onBeforeInstallUpdate?: () => void;
}

/** 构造所有跟随工作区的 store 与后台服务；窗口本身由 app/window.ts 负责。 */
export function createAppContext({
  getWindow,
  onActivateWindow,
  onBeforeInstallUpdate,
}: AppContextOptions): AppContext {
  // 工作区必须先建：一个工作区就是一个文件夹，其余 store 的数据都挂在它下面。
  const workspaces = new WorkspacesStore();
  // 运行日志：根目录下的 logs/，按天分目录、保留 7 天、跨工作区统一。
  initRunLog(workspaces.root.logs);
  // 运行日志跨工作区统一一份，条目要带工作区标记（工作日志按它回读）。
  setLogWorkspace(workspaces.currentPaths.id);
  log("app", "app:ready");
  const preferences = new PreferencesStore();
  // 自动更新：状态由 electron-updater 驱动，主窗未就绪时丢掉推送、由 getState 补齐。
  const updates = new UpdateService({
    preferences,
    send: (state) => {
      const win = getWindow();
      if (win === null || win.isDestroyed()) return;
      win.webContents.send(IPC.updateState, state);
    },
    onBeforeInstall: onBeforeInstallUpdate,
  });
  // 系统通知：Agent 关键节点（执行完成 / 需要审批 / 子任务结束）弹出。
  // 窗口在前台时静默（界面已经能看见），点通知把窗口叫回来。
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
  // 设置（基础设置 / Agent 设置）全在根目录，所有工作区共用一份，构造后不再换文件。
  const models = new ModelsStore(workspaces.root);
  // 自动切换后的生效模型只留在内存：新对话 / 重启 / 切工作区回到全局默认。
  const modelSessions = new ModelSessionStore(models);
  const conversations = new ConversationsStore(workspaces.currentPaths);
  const memory = new MemoryStore(workspaces.currentPaths);
  // 右栏页签（ui.json）：跟着工作区走，切工作区时 useWorkspace 重读。
  const ui = new UiStore(workspaces.currentPaths);

  // 领域实体（P2）：pipeline 先建（岗位的投递时间线校验要用），再 companies → jobs
  // （引用校验的方向：岗位引公司）。
  const pipeline = new PipelineStore(workspaces.currentPaths);
  // 领域集合写入广播：Agent 工具与 IPC 走同一套 store，所以在这里注册一次就够——
  // 页面表格不必等切模块重挂载才看到 Agent 刚建的岗位 / 公司。
  const broadcastDomain = (entity: DomainEntity): void => {
    const win = getWindow();
    if (win === null || win.isDestroyed()) return;
    win.webContents.send(IPC.domainChanged, { entity });
  };
  onCollectionChanged((entity) => broadcastDomain(entity));
  const companies = new CompaniesStore(workspaces.currentPaths);
  const jobs = new JobsStore(workspaces.currentPaths, companies, pipeline);
  // 求职偏好（P6-C）：工作区级单例，预筛与评分开关都读它；Agent 可编辑的独立配置文件。
  const jobSearch = new JobSearchStore(workspaces.currentPaths);
  // 偏好写入（用户界面 / Agent 工具）广播给渲染层：
  // - 专用通道带整份配置，偏好页与岗位表据此直接更新；
  // - 同一份事实也走 `domain:changed`，让订阅集合名的页面（岗位表 / 漏斗）统一重拉。
  onJobSearchChanged((prefs) => {
    broadcastDomain("job-search");
    const win = getWindow();
    if (win === null || win.isDestroyed()) return;
    win.webContents.send(IPC.jobSearchChanged, prefs);
  });

  // 简历文件变化直接推给渲染层编辑器（Agent 写入 / 用户保存都会触发）。
  const resumes = new ResumeStore(workspaces.currentPaths, (event) => {
    const win = getWindow();
    if (win !== null && !win.isDestroyed()) {
      win.webContents.send(IPC.resumeFileChanged, event);
    }
  });
  // 模拟面试（P3）：依赖岗位（jobId 校验）与简历（定制稿存在性校验）。
  const interviews = new InterviewsStore(workspaces.currentPaths, jobs, resumes);

  // 通知（P3 M3）：设置是全局的（不跟工作区走）；调度到点经 AgentRuntime.runDigest 发日报 / 周报。
  const notifyStore = new NotifyStore(workspaces.root);
  const notify = new NotifyService({ store: notifyStore });
  // 每日工作日志：到点派子 Agent 读当天运行日志写 Memory/worklog/<date>.md。
  // 跟 memory 一样是工作区级的——切工作区时 store 换文件，调度继续跑（见 ipc/workspace）。
  const worklog = new WorklogService({ models, memory });

  // 语音模型（TTS / ASR）：设置全局一份；原生 AOQ 引擎懒加载，只在真正朗读 / 聆听时建。
  let voice!: VoiceService;
  const voiceSettings = new VoiceSettingsStore(
    workspaces.root,
    () => voice.sdkStatus(),
    () => voice.microphoneAccess(),
  );
  voice = new VoiceService({
    settings: voiceSettings,
    // 引擎日志 / 临时文件跟着当前工作区的 cache 走，切工作区后下一次连接自动换目录。
    workDir: () => path.join(workspaces.currentPaths.cache, "voice"),
    emit: (state) => {
      const win = getWindow();
      if (win === null || win.isDestroyed()) return;
      win.webContents.send(IPC.voiceState, state);
    },
  });

  // 浏览器自动化（P4 / P6）：用户本机安装的 EGO LITE 是唯一执行路径。
  const browserSettings = new BrowserAgentSettingsStore(workspaces.root);
  const egoDetector = new EgoLiteDetector();
  const browser = new BrowserAutomationService({
    detector: egoDetector,
    settings: browserSettings,
    createEgo: (info) =>
      new EgoBrowserService(info, {
        settings: browserSettings,
        logsDir: () => workspaces.currentPaths.logs,
        cacheDir: () => workspaces.currentPaths.cache,
        // 上传附件只认工作区 uploads/ 与 cache/exports/（解析含 realpath 越界校验）。
        resolveAttachment: (fileName) =>
          resolveAttachmentFile(workspaces.currentPaths, fileName),
        sendToUi: (channel, payload) => {
          const win = getWindow();
          if (win === null || win.isDestroyed()) return;
          win.webContents.send(channel, payload);
        },
      }),
  });
  void browser.backendStatus().then((status) => {
    console.log(
      status.installed
        ? `[browser] 自动化后端：EGO LITE ${status.version ?? "（版本未知）"}（${status.command ?? ""}）`
        : "[browser] 未检测到 EGO LITE：浏览器任务不可用，设置页会给出安装入口。",
    );
  });

  // 后台任务（简历评估 / 完整性评分）：状态事件推给渲染层的「任务」角标；
  // 报告本体由渲染层在任务完成后自己拉（岗位表 / 简历页的弹窗）。
  const tasks = new TaskManager({
    models,
    jobs,
    companies,
    jobSearch,
    resumes,
    emit: (event) => {
      const win = getWindow();
      if (win === null || win.isDestroyed()) return;
      win.webContents.send(IPC.taskEvent, event);
    },
  });

  /*
   * GoodJob 工作流与 AgentRuntime 互相引用：workflow 需要 AgentDeps 调子 agent，
   * AgentDeps 又要把 workflow 交给 GoodJob 工具。用 getter 剪断构造顺序——
   * WorkflowService 构造期间不访问 deps.workflow，运行时它已经指向实例。
   *
   * 子任务回执（P6-G）：workflow 的 hooks 把结果写进收件箱；收件箱再通知 runtime
   * 尝试 steering 投递（那一轮还在跑）或推 IPC 让渲染层续跑。
   */
  let workflow: WorkflowService;
  let runtime: AgentRuntime;
  const inbox = new InboxStore(workspaces.currentPaths);
  /**
   * 派发活动快照：这条对话当前在跑（或刚跑完、回执还没带进对话）的活动。
   * 界面顶部的活动条读这一份，挂载时用 dispatch:get 补齐，之后靠 dispatch:event 增量。
   */
  const dispatchSnapshot = (key: ConversationKey): DispatchBoardState => ({
    key,
    activities: workflow.activities(key),
  });  const sendDispatch = (key: ConversationKey): void => {
    const win = getWindow();
    if (win === null || win.isDestroyed()) return;
    win.webContents.send(IPC.dispatchEvent, dispatchSnapshot(key));
  };
  const board = new DispatchBoard(sendDispatch);
  /**
   * 回执一旦带进对话，对应的活动就退场：结果那一下已经由对话里的回执卡承担，
   * 顶部再挂一条同样的行只会变成两份记录。
   */
  const retireDelivered = (state: InboxState): void => {
    for (const item of state.items) {
      if (item.deliveredAt === null) continue;
      // 中途的手动终止回执 activityId 显式为 null：活动还在跑，不能退场。
      if (item.activityId !== null) workflow.dropActivity(state.key, item.activityId);
    }
  };
  inbox.onChange = (state) => {
    const win = getWindow();
    if (win !== null && !win.isDestroyed()) win.webContents.send(IPC.inboxEvent, state);
    retireDelivered(state);
    // 收到新回执时投一次：run 在跑就插进它的下一步，run 已结束就等界面续跑。
    runtime.deliverPendingInbox(state.key);
  };
  const recordInbox = (event: {
    key: ConversationKey;
    activityId: string | null;
    workflowId: string | null;
    title: string;
    task: WorkflowTask;
  }): void => {
    inbox.add(
      buildInboxItem({
        id: `${event.workflowId ?? "task"}:${event.task.id}`,
        key: event.key,
        workflowId: event.workflowId,
        activityId: event.activityId,
        title: event.title,
        tasks: [toInboxTask(event.task)],
      }),
    );
  };
  const agentDeps: AgentDeps = {
    models,
    modelSessions,
    conversations,
    resumes,
    memory,
    companies,
    jobs,
    jobSearch,
    pipeline,
    interviews,
    tasks,
    notify,
    browser,
    browserSettings,
    inbox,
    logsDir: () => workspaces.currentPaths.logs,
    uploadDir: () => workspaces.currentPaths.uploads,
    exportsDir: () => attachmentExportsDir(workspaces.currentPaths),
    resolveAttachment: (fileName) =>
      resolveAttachmentFile(workspaces.currentPaths, fileName),
    // 简历 PDF 由 main 的导出路由渲染（与界面「导出 PDF」同一套模板），
    // 区别只是不弹保存对话框、直接写进工作区 cache/exports/。
    writeResumePdf: async (payload, targetPath) => {
      await exportPdfToFile(payload, targetPath);
    },
    // Agent 打开 / 关闭面板：只广播给渲染层（去重 + 高亮 / 关非当前页签），
    // 不在这里改页签状态——真正的 ui.json 写入方是用户操作。
    openPanel: (panel) => {
      const win = getWindow();
      if (win === null || win.isDestroyed()) return;
      win.webContents.send(IPC.panelOpen, panel);
    },
    closePanel: (panel) => {
      const win = getWindow();
      if (win === null || win.isDestroyed()) return;
      win.webContents.send(IPC.panelClose, panel);
    },
    systemNotify: (input) => notifier.notify(input),
    get workflow() {
      return workflow;
    },
  };
  workflow = new WorkflowService(
    agentDeps,
    workspaces.currentPaths,
    (state) => {
      const win = getWindow();
      if (win === null || win.isDestroyed()) return;
      win.webContents.send(IPC.workflowEvent, state);
      // 工作流状态变了，活动条也跟着变（同一份事实的两处视图）。
      sendDispatch(state.key);
    },
    {
      // 单任务派发：一个子任务一条回执；活动 id 就是派发时给的 taskId。
      onSubagentDone: ({ key, task }) => {
        recordInbox({ key, activityId: task.id, workflowId: null, title: task.title, task });
        const canceled = isUserCanceled(task.error);
        const failed = task.status !== "done";
        notifier.notify({
          title: canceled
            ? "GoodJob · 子任务已终止"
            : failed
              ? "GoodJob · 子任务未完成"
              : "GoodJob · 子任务完成",
          body: failed
            ? clipNotification(`${task.title}：${task.error ?? "执行失败"}`)
            : clipNotification(`${task.title} 已完成`),
        });
      },
      // 工作流里的某个任务被用户单独终止：工作流可能还在跑，先回一条即时回执，
      // 别让主 Agent 干等整条工作流结束。
      onTaskCanceled: ({ key, workflowId, task }) => {
        recordInbox({
          key,
          // 工作流可能还在跑：这条即时回执不代表活动结束，不能让它把活动条退场。
          activityId: null,
          workflowId,
          title: `已终止：${task.title}`,
          task,
        });
        notifier.notify({
          title: "GoodJob · 子任务已终止",
          body: clipNotification(`${task.title} 已被你手动终止。`),
        });
      },
      // 工作流：整条结束后合成一条回执（逐任务各发一条会把对话刷成收据）。
      onWorkflowDone: ({ key, state }) => {
        inbox.add(
          buildInboxItem({
            id: `${state.id}:done`,
            key,
            workflowId: state.id,
            activityId: state.id,
            title: state.title,
            tasks: state.tasks.map(toInboxTask),
          }),
        );
        const failed = state.tasks.filter((task) => task.status !== "done").length;
        notifier.notify({
          title: failed === 0 ? "GoodJob · 工作流完成" : "GoodJob · 工作流结束",
          body:
            failed === 0
              ? clipNotification(`${state.title} 已完成`)
              : clipNotification(`${state.title}：${failed} 个任务未完成`),
        });
      },
    },
    board,
  );
  runtime = new AgentRuntime(agentDeps);

  // 循环依赖从这里剪断：NotifyService 只认「到点要跑一次汇总」，跑什么由 runtime 决定。
  notify.setDigestRunner((kind) => runtime.runDigest(kind).then(() => undefined));

  return {
    root: workspaces.root,
    workspaces,
    preferences,
    models,
    modelSessions,
    conversations,
    resumes,
    memory,
    companies,
    jobs,
    jobSearch,
    pipeline,
    interviews,
    tasks,
    notify,
    notifyStore,
    worklog,
    voice,
    voiceSettings,
    browser,
    browserSettings,
    ui,
    runtime,
    workflow,
    inbox,
    dispatchSnapshot,
    updates,
  };
}

function isUserCanceled(error: string | null): boolean {
  return error !== null && error.includes(SUBAGENT_USER_CANCELED_REASON);
}

/** 系统通知正文的单行截断：通知横幅放不下长段落。 */
function clipNotification(text: string): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > 160 ? `${single.slice(0, 160)}…` : single;
}
