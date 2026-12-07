import path from "node:path";

import { BrowserWindow } from "electron";

import { IPC, type ConversationKey, type DispatchBoardState, type InboxState, type WorkflowTask } from "@shared/types";

import type { AgentDeps } from "../agent/deps";
import { DispatchBoard } from "../agent/dispatch-board";
import { buildInboxItem, InboxStore } from "../agent/inbox";
import { AgentRuntime } from "../agent/runtime";
import { toInboxTask, WorkflowService } from "../agent/workflow";
import { AgentBrowserCli, resolveAgentBrowserBinary } from "../browser/automation/cli";
import { BrowserAutomationService } from "../browser/automation/controller";
import { EgoBrowserService, EgoLiteDetector } from "../browser/automation/ego";
import { BrowserAgentService } from "../browser/automation/runner";
import { BrowserAgentSettingsStore } from "../browser/automation/settings-store";
import type { BrowserPanel } from "../browser/panel";
import { NotifyService } from "../services/notify";
import { TaskManager } from "../services/tasks";
import { VoiceService } from "../services/voice";
import { UpdateService } from "../services/updater";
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
import { JobSearchStore } from "../stores/job-search";
import { ResumeStore } from "../stores/resumes";
import { VoiceSettingsStore } from "../stores/voice";
import { WorkspacesStore } from "../stores/workspaces";
import { uploadDirFor } from "../workspace/uploads";

export interface AppContext {
  workspaces: WorkspacesStore;
  preferences: PreferencesStore;
  models: ModelsStore;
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
  voice: VoiceService;
  voiceSettings: VoiceSettingsStore;
  browser: BrowserAutomationService;
  browserSettings: BrowserAgentSettingsStore;
  runtime: AgentRuntime;
  workflow: WorkflowService;
  /** 子任务回执收件箱（后台派发的子 agent 结果）。 */
  inbox: InboxStore;
  /** 派发活动面板快照（对话顶部活动条；activityId → 活动状态 + 回执）。 */
  dispatchSnapshot: (key: ConversationKey) => DispatchBoardState;
  updates: UpdateService;
}

export interface AppContextOptions {
  cdpPort: number;
  getWindow: () => BrowserWindow | null;
  getPanel: () => BrowserPanel | null;
}

/** 构造所有跟随工作区的 store 与后台服务；窗口本身由 app/window.ts 负责。 */
export function createAppContext({
  cdpPort,
  getWindow,
  getPanel,
}: AppContextOptions): AppContext {
  // 工作区必须先建：一个工作区就是一个文件夹，其余 store 的数据都挂在它下面。
  const workspaces = new WorkspacesStore();
  const preferences = new PreferencesStore();
  // 自动更新：状态由 electron-updater 驱动，主窗未就绪时丢掉推送、由 getState 补齐。
  const updates = new UpdateService({
    preferences,
    send: (state) => {
      const win = getWindow();
      if (win === null || win.isDestroyed()) return;
      win.webContents.send(IPC.updateState, state);
    },
  });
  // 设置（基础设置 / Agent 设置）全在根目录，所有工作区共用一份，构造后不再换文件。
  const models = new ModelsStore(workspaces.root);
  const conversations = new ConversationsStore(workspaces.currentPaths);
  const memory = new MemoryStore(workspaces.currentPaths);

  // 领域实体（P2）：pipeline 先建（岗位的投递时间线校验要用），再 companies → jobs
  // （引用校验的方向：岗位引公司）。
  const pipeline = new PipelineStore(workspaces.currentPaths);
  // 领域集合写入广播：Agent 工具与 IPC 走同一套 store，所以在这里注册一次就够——
  // 页面表格不必等切模块重挂载才看到 Agent 刚建的岗位 / 公司。
  onCollectionChanged((entity) => {
    const win = getWindow();
    if (win === null || win.isDestroyed()) return;
    win.webContents.send(IPC.domainChanged, { entity });
  });
  const companies = new CompaniesStore(workspaces.currentPaths);
  const jobs = new JobsStore(workspaces.currentPaths, companies, pipeline);
  // 求职偏好（P6-C）：工作区级单例，预筛与评分开关都读它。
  const jobSearch = new JobSearchStore(workspaces.currentPaths);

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

  // 浏览器自动化（P4）：agent-browser CLI 宿主 + 设置（开关 / 限速）+ 任务执行器。
  // CLI 只进 devDependencies，二进制在打包时由 extraResources 带进去。
  const agentCli = new AgentBrowserCli(resolveAgentBrowserBinary(), cdpPort);
  void agentCli.probeVersion().then((version) => {
    console.log(`[agent] agent-browser ${version}（cdp 127.0.0.1:${cdpPort}，session goodjob）`);
  });
  const browserSettings = new BrowserAgentSettingsStore(workspaces.root);
  const embeddedBrowser = new BrowserAgentService({
    cli: agentCli,
    // 面板懒访问：窗口没建 / 已销毁时返回空列表。target.ts 用 agentTabs()
    // 把我们的标签翻译成 CDP targetId（每个 webContents 自己报 target id）。
    // Agent 与用户看到的是同一套标签，不存在隐形页面。
    panel: () => ({
      tabs: () => getPanel()?.agentTabs() ?? [],
      createTab: (url?: string) => getPanel()?.createAgentTab(url) ?? Promise.resolve(null),
      closeTab: (id: string) => getPanel()?.closeTab(id),
      activateTab: (id: string) => getPanel()?.activateTab(id),
      markAgentTab: (id: string | null) => getPanel()?.markAgentTab(id),
    }),
    // 应用自身窗口排除集（M2）：面板是 WebContentsView 不是 BrowserWindow，所以
    // 这里收集到的 URL / title 全是 UI 侧的（主窗 file://，dev 态 http://127.0.0.1:1420）。
    ownWindows: () => {
      const urls = new Set<string>();
      const titles = new Set<string>();
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed()) continue;
        const url = win.webContents.getURL();
        if (url !== "") urls.add(url);
        const title = win.webContents.getTitle();
        if (title !== "") titles.add(title);
      }
      return { urls, titles };
    },
    settings: browserSettings,
    logsDir: () => workspaces.currentPaths.logs,
    cacheDir: () => workspaces.currentPaths.cache,
    sendToUi: (channel, payload) => {
      const win = getWindow();
      if (win === null || win.isDestroyed()) return;
      win.webContents.send(channel, payload);
    },
  });
  const egoDetector = new EgoLiteDetector();
  const browser = new BrowserAutomationService({
    embedded: embeddedBrowser,
    detector: egoDetector,
    settings: browserSettings,
    createEgo: (info) =>
      new EgoBrowserService(info, {
        settings: browserSettings,
        logsDir: () => workspaces.currentPaths.logs,
        cacheDir: () => workspaces.currentPaths.cache,
        sendToUi: (channel, payload) => {
          const win = getWindow();
          if (win === null || win.isDestroyed()) return;
          win.webContents.send(channel, payload);
        },
      }),
  });
  void browser.backendStatus().then((status) => {
    console.log(
      status.preferred === "ego-lite"
        ? `[browser] 自动化后端：EGO LITE ${status.egoLite.version ?? "（版本未知）"}（${status.egoLite.command ?? ""}）`
        : "[browser] 未检测到 EGO LITE，浏览器自动化回落到内嵌 WebContentsView。",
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
      const activityId = item.activityId ?? item.workflowId;
      if (activityId !== null) workflow.dropActivity(state.key, activityId);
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
    uploadDir: (key: ConversationKey) =>
      uploadDirFor(workspaces.currentPaths, key, resumes.currentUploadDir()),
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
      },
    },
    board,
  );
  runtime = new AgentRuntime(agentDeps);

  // 循环依赖从这里剪断：NotifyService 只认「到点要跑一次汇总」，跑什么由 runtime 决定。
  notify.setDigestRunner((kind) => runtime.runDigest(kind).then(() => undefined));

  return {
    workspaces,
    preferences,
    models,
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
    voice,
    voiceSettings,
    browser,
    browserSettings,
    runtime,
    workflow,
    inbox,
    dispatchSnapshot,
    updates,
  };
}
