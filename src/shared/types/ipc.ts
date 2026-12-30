import type {
  BrowserAgentSettings,
  BrowserAgentSettingsDraft,
  BrowserBackendStatus,
  BrowserGuardStatus,
} from "./browser";
import type { AgentStepEvent } from "./browser";
import type {
  ArchivedConversationSummary,
  ChatLiveState,
  ChatSendPayload,
  ChatStreamEvent,
  ContextUsage,
  ConversationChangedEvent,
  ConversationKey,
  ConversationScope,
  ConversationState,
  ConversationThreadStatus,
  ConversationThreadSummary,
  PastedUploadFile,
  UploadPickResult,
  UploadedFileMeta,
  WireMessage,
} from "./chat";
import type { ConfigShareImportResult } from "./config-share";
import type { MarkdownSettings } from "./document";
import type { LiveAssistState } from "./live-assist";
import type { ChatFocus, PanelFilterUpdate, PanelRef, WorkspaceUiState } from "./panel";
import type { TaskPlanEvent, TaskPlanState } from "./plan";
import type {
  CorpusDraft,
  CorpusItem,
  CorpusOverwriteDraft,
  CorpusSnapshot,
} from "./corpus";
import type { Todo, TodoCreateInput, TodoUpdateInput } from "./todo";
import type {
  Company,
  CompanyPatch,
  DomainChangedEvent,
  Interview,
  InterviewCreateInput,
  Job,
  JobCreateResult,
  JobPatch,
  PipelineConfig,
  PipelineDraft,
} from "./domain";
import type {
  ExportSettings,
  JobExportResult,
  PdfExportPayload,
  PdfExportResult,
  PdfFitResult,
  PdfPreviewResult,
  ResumePdfSettings,
} from "./export";
import type {
  GreetingDraft,
  JobSearchPreferences,
  JobSearchPreferencesDraft,
  PreferenceOperations,
  SelfIntroDraft,
} from "./job-search";
import type {
  ModelCatalogInfo,
  ModelCatalogQuery,
  ModelProbeResult,
  ModelSelection,
  ModelsConfig,
  ModelsDraft,
  RemoteModelInfo,
} from "./models";
import type {
  MapPlace,
  MapRouteRequest,
  MapSettings,
  MapSettingsDraft,
  MapTestResult,
  CommuteProfile,
  CommuteProfileDraft,
  CommuteRoute,
} from "./map";
import type { MemoryState } from "./memory";
import type { OnboardingState } from "./onboarding";
import type { LogDayInfo, LogPage, LogQuery } from "./log";
import type {
  NotificationDraft,
  NotificationSettings,
  NotifyTestRequest,
  NotifyTestResult,
} from "./notify";
import type {
  IntegrityReport,
  ResumeDoc,
  ResumeDocTarget,
  ResumeFileEvent,
  ResumeFinalizeResult,
  ResumeListState,
  ScriptDoc,
  TailoredDoc,
} from "./resume";
import type { SkillInfo, SkillRunPreview, SkillRunRequest } from "./skill";
import type { TaskEvent, TaskRunOptions, TaskState, TaskType } from "./tasks";
import type { UpdateState } from "./update";
import type { TokenUsageStats } from "./usage";
import type {
  VoiceKind,
  VoiceListenResult,
  VoiceModelOption,
  VoiceSettings,
  VoiceSettingsDraft,
  VoiceState,
  VoiceVoiceCatalog,
} from "./voice";
import type { WindowState } from "./window";
import type { DispatchAbortPayload, DispatchBoardState, WorkflowState } from "./workflow";
import type { InboxItem, InboxState } from "./inbox";
import type { AppearanceSettings, AppInfo, WorkspacesState } from "./workspace";

/** IPC channel names — a single source of truth for both sides. */
export const IPC = {
  appInfo: "app:info",
  appOpenExternal: "app:open-external",
  // 自绘标题栏（Windows 无边框窗口）：最小化 / 最大化切换 / 关闭，最大化状态单向推送。
  windowMinimize: "window:minimize",
  windowToggleMaximize: "window:toggle-maximize",
  windowClose: "window:close",
  windowStateGet: "window:state-get",
  windowState: "window:state",
  chatSend: "chat:send",
  chatAbort: "chat:abort",
  chatChunk: "chat:chunk",
  chatContext: "chat:context",
  chatCompact: "chat:compact",
  chatUpload: "chat:upload",
  chatUploadPasted: "chat:upload-pasted",
  chatUploadPreview: "chat:upload-preview",
  // 任务清单（To Do 清单）：按对话拉当前清单 + 写入 / 清空单向推送。
  chatPlanGet: "chat:plan-get",
  chatPlan: "chat:plan",
  conversationsGet: "conversations:get",
  conversationsSync: "conversations:sync",
  conversationsList: "conversations:list",
  conversationsCreate: "conversations:create",
  conversationsRemove: "conversations:remove",
  // 删除改成归档：普通列表只归档；永久删除只在设置 → 归档记录里做。
  conversationsArchive: "conversations:archive",
  conversationsArchived: "conversations:archived",
  conversationsRestore: "conversations:restore",
  conversationsDeleteArchived: "conversations:delete-archived",
  conversationsDeleteAllArchived: "conversations:delete-all-archived",
  // 对话列表的状态提示（run / 工作流）+ 元数据变更推送。
  conversationsStatuses: "conversations:statuses",
  conversationsChanged: "conversations:changed",
  resumeList: "resume:list",
  resumeFinalize: "resume:finalize",
  resumeRead: "resume:read",
  resumeSave: "resume:save",
  resumePhoto: "resume:photo",
  resumeTailoredList: "resume:tailored-list",
  resumeFileChanged: "resume:file-changed",
  // 领域集合变更（companies / jobs / interviews）：单向 main → 渲染层。
  domainChanged: "domain:changed",
  resumeScriptList: "resume:script-list",
  resumeScriptRead: "resume:script-read",
  resumeScriptSave: "resume:script-save",
  resumeScriptFinalize: "resume:script-finalize",
  resumeIntegrityReports: "resume:integrity-reports",
  companiesList: "companies:list",
  companiesCreate: "companies:create",
  companiesUpdate: "companies:update",
  companiesDelete: "companies:delete",
  jobsList: "jobs:list",
  jobsCreate: "jobs:create",
  jobsUpdate: "jobs:update",
  jobsAdvance: "jobs:advance",
  jobsDelete: "jobs:delete",
  jobsExport: "jobs:export",
  jobSearchGet: "job-search:get",
  jobSearchSave: "job-search:save",
  jobSearchApply: "job-search:apply",
  jobSearchChanged: "job-search:changed",
  jobGreetingSave: "job-greeting:save",
  jobSelfIntroSave: "job-self-intro:save",
  corpusList: "corpus:list",
  corpusCreate: "corpus:create",
  corpusUpdate: "corpus:update",
  corpusDelete: "corpus:delete",
  corpusDiscardSuggestion: "corpus:discard-suggestion",
  corpusOverwriteAnswer: "corpus:overwrite-answer",
  pipelineGet: "pipeline:get",
  pipelineSave: "pipeline:save",
  todosList: "todos:list",
  todosCreate: "todos:create",
  todosUpdate: "todos:update",
  todosRemove: "todos:remove",
  tasksList: "tasks:list",
  tasksRun: "tasks:run",
  tasksRerun: "tasks:rerun",
  taskEvent: "task:event",
  // GoodJob 工作流：当前对话的最近一次工作流快照 + 执行过程增量。
  workflowGet: "workflow:get",
  workflowEvent: "workflow:event",
  workflowAbort: "workflow:abort",
  // 子任务回执：按对话 key 拉收件箱；新回执（含投递结果）单向推送。
  inboxGet: "inbox:get",
  inboxEvent: "inbox:event",
  inboxTake: "inbox:take",
  // 派发活动（对话顶部的活动条）：后台派发的子任务从派发那一刻起就可见。
  dispatchGet: "dispatch:get",
  dispatchEvent: "dispatch:event",
  // 用户手动终止某个子 Agent（按活动 + 任务）。终止后照常写回执给主 Agent。
  dispatchAbort: "dispatch:abort",
  agentStepEvent: "agent:step",
  agentAbort: "agent:abort",
  agentSettingsGet: "agent:settings-get",
  agentSettingsSave: "agent:settings-save",
  agentBackendGet: "agent:backend-get",
  agentBackendRefresh: "agent:backend-refresh",
  agentGuardGet: "agent:guard-get",
  agentGuardUnlock: "agent:guard-unlock",
  pdfExport: "pdf:export",
  // 简历 PDF 排版：工作空间级设置的读写 + 本机字体 + 预览 / 压到一页。
  resumePdfGet: "resume-pdf:get",
  resumePdfSave: "resume-pdf:save",
  resumePdfFonts: "resume-pdf:fonts",
  resumePdfPreview: "resume-pdf:preview",
  resumePdfFit: "resume-pdf:fit",
  // Agent 导出目录授权（设置 → Agent 设置 → 导出位置）：只能由系统对话框挑。
  exportFoldersGet: "export:folders",
  exportFolderAdd: "export:folder-add",
  exportFolderRemove: "export:folder-remove",
  exportFolderSetDefault: "export:folder-set-default",
  interviewsList: "interviews:list",
  interviewsCreate: "interviews:create",
  interviewsRemove: "interviews:remove",
  interviewsRetryReview: "interviews:retry-review",
  notifyGet: "notify:get",
  notifySave: "notify:save",
  notifyTest: "notify:test",
  configShareExport: "config-share:export",
  configShareImport: "config-share:import",
  modelsGet: "models:get",
  modelsSave: "models:save",
  modelsSelect: "models:select",
  modelsSelectSubagent: "models:select-subagent",
  modelsProbeList: "models:probe-list",
  modelsProbeTest: "models:probe-test",
  modelsCatalog: "models:catalog",
  modelsSetCompaction: "models:set-compaction",
  appearanceGet: "appearance:get",
  appearanceSave: "appearance:save",
  // 地图与通勤（高德 Web 服务）：机器级 Key 设置（safeStorage 密文）+ 工作空间通勤偏好。
  mapSettingsGet: "map:settings-get",
  mapSettingsSave: "map:settings-save",
  mapTest: "map:test",
  mapLocate: "map:locate",
  mapRoute: "map:route",
  commuteGet: "commute:get",
  commuteSave: "commute:save",
  // 新手引导完成标记（机器级偏好，preferences.json）：看过一次后不再自动打开。
  onboardingGet: "onboarding:get",
  onboardingSave: "onboarding:save",
  markdownGet: "markdown:get",
  markdownSave: "markdown:save",
  // 工作空间记忆（Memory/）：长记忆正文 + 每日工作日志（读写 / 手动生成）。
  memoryGet: "memory:get",
  memorySave: "memory:save",
  memoryWorklogRead: "memory:worklog-read",
  memoryWorklogSave: "memory:worklog-save",
  memoryWorklogGenerate: "memory:worklog-generate",
  skillsList: "skills:list",
  skillsSelectable: "skills:selectable",
  skillsImport: "skills:import",
  skillsSave: "skills:save",
  skillsDelete: "skills:delete",
  skillsPreviewRun: "skills:preview-run",
  skillsChanged: "skills:changed",
  // 运行日志（诊断）：按天列出 / 按条件查询 / 打开日志目录。
  logsDays: "logs:days",
  logsQuery: "logs:query",
  logsOpenDir: "logs:open-dir",
  // Token 用量统计（设置 → 用量统计）：默认跨工作空间合并；传 workspaceId 只看该空间。
  usageStatsGet: "usage:stats-get",
  // 工作空间改动日期（数据统计页活动热力图）：只读，当前活动工作空间。
  activityDays: "activity:days",
  // 语音模型（TTS / ASR）：设置读写 + 语音会话（朗读 / 聆听 / 停止）。
  voiceSettingsGet: "voice:settings-get",
  voiceSettingsSave: "voice:settings-save",
  voiceListModels: "voice:list-models",
  voiceListVoices: "voice:list-voices",
  voiceRequestMic: "voice:request-mic",
  voiceGetState: "voice:get-state",
  voiceState: "voice:state",
  /** 实时音频电平（0–1，节流推送；用于语音面试状态球的动效）。 */
  voiceLevel: "voice:level",
  voicePreview: "voice:preview",
  voiceSpeak: "voice:speak",
  voiceStopSpeaking: "voice:stop-speaking",
  voiceStartListening: "voice:start-listening",
  voiceStopListening: "voice:stop-listening",
  voiceStop: "voice:stop",
  // 提词器（系统音频 → 识别 → 语料库匹配 → 悬浮窗）。
  liveAssistGetState: "live-assist:get-state",
  liveAssistStart: "live-assist:start",
  liveAssistStop: "live-assist:stop",
  liveAssistToggle: "live-assist:toggle",
  liveAssistSelectMatch: "live-assist:select-match",
  liveAssistShowOverlay: "live-assist:show-overlay",
  liveAssistOverlayResize: "live-assist:overlay-resize",
  liveAssistHideOverlay: "live-assist:hide-overlay",
  liveAssistShortcutSave: "live-assist:shortcut-save",
  liveAssistOverlayShortcutSave: "live-assist:overlay-shortcut-save",
  liveAssistSetEnabled: "live-assist:set-enabled",
  liveAssistStartRunning: "live-assist:start-running",
  liveAssistStopRunning: "live-assist:stop-running",
  liveAssistToggleOverlay: "live-assist:toggle-overlay",
  liveAssistState: "live-assist:state",
  chatLive: "chat:live",
  chatDetach: "chat:detach",
  chatProgress: "chat:progress",
  workspaceGet: "workspace:get",
  workspaceSwitch: "workspace:switch",
  workspaceCreate: "workspace:create",
  workspaceRename: "workspace:rename",
  workspaceDelete: "workspace:delete",
  workspaceChanged: "workspace:changed",
  workspaceListChanged: "workspace:list-changed",
  workspaceBusy: "workspace:busy",
  // 右栏页签（工作空间级 ui.json）：读写整份状态；Agent 打开面板 / 设置列表筛选是单向推送。
  uiGet: "ui:get",
  uiSave: "ui:save",
  // 渲染层实时推送「用户此刻在看什么」：main 的 panel_list 工具按需查询（不落盘）。
  uiFocus: "ui:focus",
  panelOpen: "panel:open",
  panelClose: "panel:close",
  panelFilter: "panel:filter",
  // 自动更新（GitHub Releases）：状态由 main 单向推送。
  updateGet: "update:get",
  updateCheck: "update:check",
  updateDownload: "update:download",
  updateInstall: "update:install",
  updateSetAutoCheck: "update:set-auto-check",
  updateSetPrerelease: "update:set-prerelease",
  updateState: "update:state",
} as const;

/** Shape exposed on `window.goodjob` by the preload script. */
export interface GoodjobApi {
  app: {
    /**
     * 当前平台（`process.platform`）。渲染层同步读它来决定顶栏布局：
     * macOS 让出交通灯位，Windows 用自绘窗控，Linux 保持系统边框。
     */
    platform: string;
    info: () => Promise<AppInfo>;
    /** 只允许 https 外部链接（关于页的仓库 / Release 入口）。 */
    openExternal: (url: string) => Promise<void>;
  };
  /**
   * Windows 无边框窗口的自绘窗控（`frame: false`）。
   * macOS 用原生交通灯、Linux 用系统边框，这两条路径都不调它。
   */
  windowControls: {
    minimize: () => void;
    /** 最大化 / 向下还原：主进程按当前状态切换。 */
    toggleMaximize: () => void;
    /** 走 `win.close()`：保留托盘模式「关窗只隐藏」的拦截。 */
    close: () => void;
    getState: () => Promise<WindowState>;
    /** 最大化状态变化（含系统快捷键 / 双击顶栏拖动区 / 贴边分屏）。 */
    onState: (listener: (state: WindowState) => void) => () => void;
  };
  chat: {
    /** 发起一次 agent run；chunk 流从 onChunk 订阅（按 key + runId 过滤）。 */
    send: (payload: ChatSendPayload) => Promise<void>;
    /** 中止某条对话的 run；带 runId 时只停那一轮（迟到的取消不能杀新请求）。 */
    abort: (key: ConversationKey, runId?: string) => void;
    onChunk: (listener: (event: ChatStreamEvent) => void) => () => void;
    /** 挂载时补齐：这条会话是否还有 run 在跑、已累积到哪一步。 */
    live: (key: ConversationKey) => Promise<ChatLiveState>;
    /** 页面卸载时通知 main：这条会话还有 run 在跑就交给 main 落盘。 */
    detach: (key: ConversationKey, workspaceId?: string) => void;
    /** 后台接管的 run 的进度快照（只在活动工作空间推送）。 */
    onProgress: (listener: (state: ChatLiveState) => void) => () => void;
    /** 当前会话的上下文用量（token 估算 + 自动压缩阈值）。 */
    context: (key: ConversationKey) => Promise<ContextUsage>;
    /** 手动压缩：把更早的消息并进摘要，返回压缩后的用量。 */
    compact: (key: ConversationKey) => Promise<ContextUsage>;
    /**
     * 打开系统选择框，把所选文件原样复制进当前对话自己的 uploads/<key>/ 目录
     * （按对话隔离）；取消返回 null。正文由 Agent 用 upload_list / upload_read 按需读。
     * 图片（png / jpg / jpeg）会以缩略图展示，并由 main 交给支持视觉的模型。
     * `limit` 是本次还收几个（渲染层按「已挂附件数」算），main 只把前 limit 个落盘，
     * 剩下的记进 `skipped`，由渲染层提示「一次最多带 5 个文件」。
     */
    upload: (key: ConversationKey, limit?: number) => Promise<UploadPickResult | null>;
    /**
     * 输入框里粘贴的文件：内容随 IPC 直接发（渲染层拿不到文件系统路径），
     * 与「+」上传同一个落点、同一套白名单与大小上限；正文仍由 Agent 用
     * upload_list / upload_read 按需读。
     */
    uploadPasted: (key: ConversationKey, files: PastedUploadFile[]) => Promise<UploadedFileMeta[]>;
    /**
     * 已上传图片 → 320px 缩略图的 data URL；不是图片、越界或读不出来时返回 null。
     * 图片本体留在当前对话的 uploads/<key>/，只在展示时取一次。
     */
    uploadPreview: (key: ConversationKey, fileName: string) => Promise<string | null>;
    /** 当前对话的 To Do 清单（主 Agent 维护的长任务清单；没有时 plan=null）。 */
    plan: (key: ConversationKey) => Promise<TaskPlanState>;
    /** 清单写入 / 清空时推送（只推给活动工作空间）。 */
    onPlan: (listener: (event: TaskPlanEvent) => void) => () => void;
  };
  conversations: {
    /** 模块滚动会话：挂载时取初始消息，随消息变化增量落盘（流式期间节流）。 */
    get: (key: ConversationKey) => Promise<ConversationState>;
    /** workspaceId 来自 get：与 main 的当前工作空间不符时这次写入被忽略。 */
    sync: (key: ConversationKey, messages: WireMessage[], workspaceId?: string) => Promise<void>;
    /** 某个场景（模块 / 岗位 / 面试）下的历史对话，按最近更新排序。 */
    list: (scope: ConversationScope) => Promise<ConversationThreadSummary[]>;
    /** 新建一条空对话；返回它的 key 与元数据。 */
    create: (scope: ConversationScope) => Promise<ConversationThreadSummary>;
    /** 删除一条对话（连同它的消息与摘要）。正在跑的这一轮会先被中止。 */
    remove: (key: ConversationKey) => Promise<void>;
    /** 归档（软删除）：从普通列表隐藏；正在跑的 run / 工作流会先被停止。 */
    archive: (key: ConversationKey) => Promise<void>;
    /** 对话列表的状态提示：主 Agent run / 后台工作流是否在跑。 */
    statuses: (scope: ConversationScope) => Promise<ConversationThreadStatus[]>;
    /** 设置 → 归档记录：某个工作空间里的归档对话（跨工作空间查看）。 */
    archived: (workspaceId: string) => Promise<ArchivedConversationSummary[]>;
    /** 恢复归档：回到那个工作空间的普通列表。 */
    restore: (key: ConversationKey, workspaceId: string) => Promise<void>;
    /** 永久删除归档对话（只在设置 → 归档记录里允许）。 */
    removeArchived: (key: ConversationKey, workspaceId: string) => Promise<void>;
    /** 永久删除所有工作空间里的全部归档对话；返回实际删除的条数。 */
    removeAllArchived: () => Promise<number>;
    /** 对话元数据变化（归档 / 恢复 / 自动标题），列表与状态提示据此刷新。 */
    onChanged: (listener: (event: ConversationChangedEvent) => void) => () => void;
  };
  resume: {
    list: () => Promise<ResumeListState>;
    /** 定稿当前主简历（可带编辑器未保存草稿）；内容与最新定稿一致时不重复生成版本。 */
    finalize: (draft?: string) => Promise<ResumeFinalizeResult>;
    /** 读取当前工作稿 / 最新定稿基准 / 某个定稿版本 / 岗位定制稿；还没有简历时返回 null。 */
    read: (target: ResumeDocTarget) => Promise<ResumeDoc | null>;
    /** 保存当前工作稿或岗位定制稿；定稿版本只读，不可写入。 */
    save: (target: ResumeDocTarget, content: string) => Promise<ResumeDoc | null>;
    /**
     * 正文引用的 upload/ 图片 → data URL（只允许当前简历 upload/ 下的
     * png / jpg / jpeg）。文件不存在或格式不支持时返回 null。
     */
    photo: (relPath: string) => Promise<string | null>;
    listTailored: () => Promise<TailoredDoc[]>;
    onFileChanged: (listener: (event: ResumeFileEvent) => void) => () => void;
    /*
     * 岗位话术（scripts/<jobId>.md + 定稿 sidecar）：与岗位 1:1，按 jobId 读写。
     * 生成 / 编辑走 save，定稿走 finalize（旧定稿自动进 scripts/history/）。
     */
    scripts: {
      list: () => Promise<ScriptDoc[]>;
      read: (jobId: string) => Promise<{ jobId: string; content: string; doc: ScriptDoc } | null>;
      save: (jobId: string, content: string) => Promise<ScriptDoc>;
      finalize: (jobId: string) => Promise<ScriptDoc>;
    };
    /** 主简历完整性报告（后台任务写入 reports/，保留历史）。 */
    integrityReports: (resumeId: string) => Promise<IntegrityReport[]>;
  };
  /**
   * 领域集合变更订阅：main 在任何一次写入（用户操作或 Agent 工具）之后广播集合名，
   * 表格据此重拉，不用等切模块重挂载。
   */
  domain: {
    onChanged: (listener: (event: DomainChangedEvent) => void) => () => void;
  };
  companies: {
    list: () => Promise<Company[]>;
    create: (patch: CompanyPatch) => Promise<Company>;
    update: (id: string, patch: CompanyPatch) => Promise<Company>;
    remove: (id: string) => Promise<void>;
  };
  jobs: {
    list: () => Promise<Job[]>;
    /** 新建岗位：同链接 / 同平台 id 已存在时返回原记录（created=false），不重复建档。 */
    create: (patch: JobPatch) => Promise<JobCreateResult>;
    update: (id: string, patch: JobPatch) => Promise<Job>;
    /**
     * 顺流推进投递状态：追加一条时间线（阶段必须在流水线里）。
     * `at` 是实际发生时间（ISO）；不传时由 main 取当前时刻。
     */
    advance: (id: string, stage: string, note?: string, at?: string) => Promise<Job>;
    remove: (id: string) => Promise<void>;
    /**
     * 导出岗位表为 Excel：传入当前列表里展示的岗位 id（顺序原样保留，筛选后只导出看到的）；
     * 不传则导出全部。点击后由 main 起保存对话框，用户取消返回 null。
     */
    export: (jobIds?: string[]) => Promise<JobExportResult | null>;
  };
  /** 求职偏好（工作空间级 job-search.json）：预筛与评分开关。 */
  jobSearch: {
    get: () => Promise<JobSearchPreferences>;
    save: (draft: JobSearchPreferencesDraft) => Promise<JobSearchPreferences>;
    /** Agent 的增量更新入口（列表 add / remove + 整字段 patch），界面「对话改偏好」也走它。 */
    apply: (ops: PreferenceOperations) => Promise<JobSearchPreferences>;
    /** 订阅偏好变化（Agent 与界面写入都会触发），返回取消函数。 */
    onChanged: (listener: (prefs: JobSearchPreferences) => void) => () => void;
  };
  /** 招呼语（P6-E）：编辑 / 确认走这里；生成走 Agent 任务。 */
  jobGreeting: {
    /** 保存草稿；confirm=true 时同时锁定。已确认的正文只能用 expected 匹配才改得动。 */
    save: (jobId: string, draft: GreetingDraft) => Promise<Job>;
  };
  /** 自我介绍（2026-12-17）：独立字段与 IPC，CAS / 确认语义同招呼语。 */
  jobSelfIntro: {
    /** 保存草稿；confirm=true 时同时锁定。已确认的正文只能用 expected 匹配才改得动。 */
    save: (jobId: string, draft: SelfIntroDraft) => Promise<Job>;
  };
  /** 面试语料库（工作空间级 corpus.json）：问答卡片手动维护与待确认优化建议。 */
  corpus: {
    list: () => Promise<CorpusSnapshot>;
    create: (draft: CorpusDraft) => Promise<CorpusItem>;
    update: (id: string, draft: CorpusDraft) => Promise<CorpusItem>;
    remove: (id: string) => Promise<void>;
    discardSuggestion: (id: string) => Promise<CorpusItem>;
    overwriteAnswer: (id: string, draft: CorpusOverwriteDraft) => Promise<CorpusItem>;
  };
  /** 投递状态流水线（工作空间级）；设置区 UI 维护，读取方渲染下拉与校验。 */
  pipeline: {
    get: () => Promise<PipelineConfig>;
    save: (draft: PipelineDraft) => Promise<PipelineConfig>;
  };
  /** 待办事项（工作空间级 todos.json）：左栏「待办」页与主 Agent 工具共用同一份。 */
  todos: {
    list: () => Promise<Todo[]>;
    create: (input: TodoCreateInput) => Promise<Todo>;
    update: (id: string, patch: TodoUpdateInput) => Promise<Todo>;
    remove: (id: string) => Promise<void>;
  };
  /** 后台任务：事件从 onEvent 订阅（含 start / update / finish）。 */
  tasks: {
    list: () => Promise<TaskState[]>;
    /** 同 type 同 target 去重：运行中再发起会以错误回执（提示稍候）。 */
    run: (type: TaskType, target: string, options?: TaskRunOptions) => Promise<TaskState>;
    /** 重跑一个已结束的任务（新 id，同 type + target）。 */
    rerun: (taskId: string, options?: TaskRunOptions) => Promise<TaskState>;
    onEvent: (listener: (event: TaskEvent) => void) => () => void;
  };
  /**
   * GoodJob 工作流：按 GoodJob 对话 key 取最近一次工作流，并订阅执行过程。
   * 单 agent 任务不产生工作流，这里保持 null。
   */
  workflow: {
    get: (key: ConversationKey) => Promise<WorkflowState | null>;
    onEvent: (listener: (state: WorkflowState) => void) => () => void;
    /** 中止这条对话所有在跑的子任务（后台派发的不会随主 run 停）。 */
    abort: (key: ConversationKey) => void;
  };
  /**
   * 子任务回执：后台派发的子 agent 跑完后落这里，渲染层按未投递条目续跑。
   * 投递规则见 `shared/types/inbox.ts` 的文件头。
   */
  inbox: {
    get: (key: ConversationKey) => Promise<InboxState>;
    onEvent: (listener: (state: InboxState) => void) => () => void;
    /**
     * 取走这条对话所有待投递的回执并标记为已投递（delivery = "continue"）。
     * 渲染层拿到把它们拼成一条 `data-inbox` 消息续跑一轮；已经被 steering
     * 投递掉的条目不会返回，所以并发时只有一方拿得到。
     */
    take: (key: ConversationKey) => Promise<InboxItem[]>;
  };
  /**
   * 派发活动：后台派发的子任务 / 工作流从派发那一刻起就可见，任务每变一次
   * 状态推一次。回执带进对话后活动退场，记录由对话里的回执卡承担。
   */
  dispatch: {
    get: (key: ConversationKey) => Promise<DispatchBoardState>;
    onEvent: (listener: (state: DispatchBoardState) => void) => () => void;
    /** 手动终止某个子 Agent（不传 taskId 时终止该活动里全部在跑任务）。 */
    abort: (payload: DispatchAbortPayload) => void;
  };
  /** 简历 / 定制稿导出 PDF：main 起隐藏窗口走渲染层导出路由排版。取消返回 null。 */
  pdf: {
    export: (payload: PdfExportPayload) => Promise<PdfExportResult | null>;
    /** 当前工作空间的排版设置；没自定义过时返回该模板的默认值。 */
    getSettings: (templateId?: string) => Promise<ResumePdfSettings>;
    saveSettings: (settings: ResumePdfSettings, templateId?: string) => Promise<ResumePdfSettings>;
    /** 本机字体族（弹层的可搜索下拉）。 */
    listFonts: () => Promise<string[]>;
    /** 真实 PDF 预览：和导出同一条管线，返回字节与页数。 */
    preview: (payload: PdfExportPayload) => Promise<PdfPreviewResult>;
    /** 压到一页：返回收敛后的设置与页数；失败时 settings 是原设置。 */
    fitToOnePage: (payload: PdfExportPayload) => Promise<PdfFitResult>;
  };
  /**
   * Agent 导出目录授权：用户用系统对话框挑出来的文件夹才允许 Agent 写入。
   * 删除只动索引，不删磁盘文件；`addFolder` 取消返回 null。
   */
  exports: {
    folders: () => Promise<ExportSettings>;
    addFolder: () => Promise<ExportSettings | null>;
    removeFolder: (key: string) => Promise<ExportSettings>;
    setDefaultFolder: (key: string | null) => Promise<ExportSettings>;
  };
  /**
   * 模拟面试（P3 / 复盘评价升级）：记录增删、列表与复盘失败重试。
   * 面试结束由 main 自动启动独立复盘评估器，成功后写回复盘；不走聊天工具。
   */
  interviews: {
    list: () => Promise<Interview[]>;
    create: (input: InterviewCreateInput) => Promise<Interview>;
    remove: (id: string) => Promise<void>;
    /** 仅失败态可重试；生成中重复点击不重复启动；成功 / 进行中拒绝。 */
    retryReview: (id: string) => Promise<Interview>;
  };
  /**
   * 通知（P3 M3）：配置读写 + 逐项连通性测试。
   * SMTP / IMAP 密码是 safeStorage 密文，只在 main 侧解密，渲染层拿不到明文。
   * 发送与回信监控经 AgentRuntime 的 notify / requestConfirmation 工具走，
   * 不在这里暴露。
   */
  notify: {
    get: () => Promise<NotificationSettings>;
    save: (draft: NotificationDraft) => Promise<NotificationSettings>;
    /** 逐项连通性测试（带表单当前值；密码省略时用已存密码）。 */
    test: (request: NotifyTestRequest) => Promise<NotifyTestResult>;
  };
  /**
   * 浏览器自动化（P4 / P6）：步骤订阅、中止、设置读写与后端检测。
   * 命令组装全在 main，渲染层拼不了 CLI；执行路径只有 EGO LITE。
   */
  agent: {
    onStep: (listener: (event: AgentStepEvent) => void) => () => void;
    abort: () => void;
    getSettings: () => Promise<BrowserAgentSettings>;
    saveSettings: (draft: BrowserAgentSettingsDraft) => Promise<BrowserAgentSettings>;
    /** 本机 EGO LITE 的检测结果（安装 / 版本 / 命令路径）。 */
    getBackendStatus: () => Promise<BrowserBackendStatus>;
    /** 重新探测 EGO LITE（用户刚安装后调用）。 */
    refreshBackendStatus: () => Promise<BrowserBackendStatus>;
    /** 护栏状态（可提交性 / 今日用量 / 熔断锁）；设置页打开时拉一次。 */
    getGuardStatus: () => Promise<BrowserGuardStatus>;
    /** 解除熔断锁（设置页的「解除锁定」）。 */
    unlockGuard: () => Promise<BrowserGuardStatus>;
  };
  models: {
    get: () => Promise<ModelsConfig>;
    save: (draft: ModelsDraft) => Promise<ModelsConfig>;
    /** 对话侧模型选择器：只改这个工作空间的默认模型，不动供应商与 Key。 */
    selectDefault: (selection: ModelSelection | null) => Promise<ModelsConfig>;
    /** 设置页的「子 Agent 默认模型」：null 表示跟随对话默认。 */
    selectSubagentDefault: (selection: ModelSelection | null) => Promise<ModelsConfig>;
    /**
     * 按供应商已存的端点与 Key 拉模型列表（设置页「添加模型」的候选）。
     * 走 main 是因为 Key 只在 main 解密；渲染层拿不到明文。
     */
    probeList: (providerId: string) => Promise<RemoteModelInfo[]>;
    /** 拿已存配置对一个模型发一次最小请求，只回结论与耗时。 */
    probeModel: (providerId: string, modelId: string) => Promise<ModelProbeResult>;
    /** 从 models.dev 查模型基础信息（名称 / 窗口 / 输出上限 / 能力）；查不到返回 null。 */
    catalog: (query: ModelCatalogQuery) => Promise<ModelCatalogInfo | null>;
    /** 全局自动压缩阈值（百分比 10–95）。 */
    setCompactionThreshold: (value: number) => Promise<ModelsConfig>;
  };
  /**
   * 配置分享（设置 → 配置分享）：导出一串模型 + 语音配置（内含 API Key），
   * 别人粘贴导入即可直接用。字符串只在 main 编解码，Key 不回渲染层。
   */
  configShare: {
    export: () => Promise<string>;
    import: (text: string) => Promise<ConfigShareImportResult>;
  };
  appearance: {
    get: () => Promise<AppearanceSettings>;
    save: (patch: Partial<AppearanceSettings>) => Promise<AppearanceSettings>;
  };
  /**
   * 新手引导完成标记（机器级偏好）：`completed` 为 true 后不再自动弹出。
   * 关闭弹窗（含用户确认退出）时写一次，不跟工作空间走。
   */
  onboarding: {
    get: () => Promise<OnboardingState>;
    save: (patch: Partial<OnboardingState>) => Promise<OnboardingState>;
  };
  /** 文档预览与 PDF 导出的 Markdown 主题（机器级偏好）。 */
  markdown: {
    get: () => Promise<MarkdownSettings>;
    save: (patch: Partial<MarkdownSettings>) => Promise<MarkdownSettings>;
  };
  /**
   * 地图与通勤（高德 Web 服务）：Key 设置（safeStorage 密文，只在 main 解密）、
   * 地理编码与路径规划；居住位置与常用交通方式是工作空间级偏好。
   */
  map: {
    getSettings: () => Promise<MapSettings>;
    saveSettings: (draft: MapSettingsDraft) => Promise<MapSettings>;
    /** 用已保存的 Key 试一次地理编码，只回结论文案。 */
    test: () => Promise<MapTestResult>;
    /** 地址 → 坐标（GCJ-02）；未配置 Key 时拒绝。 */
    locate: (address: string, city?: string) => Promise<MapPlace>;
    /** 两点间路径规划（公交 / 骑行 / 驾车）。 */
    route: (request: MapRouteRequest) => Promise<CommuteRoute>;
  };
  /** 工作空间级通勤偏好：居住地、坐标与常用交通方式。 */
  commute: {
    get: () => Promise<CommuteProfile>;
    save: (draft: CommuteProfileDraft) => Promise<CommuteProfile>;
  };
  /**
   * 工作空间记忆（右栏「记忆」页签）：Memory.md 与每日工作日志。
   * 和 Agent 的工具读的是同一批文件——界面上手改，下一轮对话就会生效。
   */
  memory: {
    get: () => Promise<MemoryState>;
    /** 整体覆写 Memory.md（写入即生效，下一轮会话注入的就是新内容）。 */
    save: (content: string) => Promise<MemoryState>;
    /** 某天的工作日志正文；还没生成时返回空字符串。 */
    readWorklog: (date: string) => Promise<string>;
    saveWorklog: (date: string, content: string) => Promise<MemoryState>;
    /** 手动生成某天（默认今天）的工作日志：派一次子 Agent 读运行日志写。 */
    generateWorklog: (date?: string) => Promise<MemoryState>;
  };
  /**
   * 用户 Skill（设置 → Skill 管理 + 主对话输入框 `/` 选择）：工作空间 skills/ 目录。
   * list 只列目录里的用户 Skill；selectable 额外带内置预制 skill-creator。
   * import / save / remove 修改的是当前活动工作空间。
   */
  skills: {
    list: () => Promise<SkillInfo[]>;
    selectable: () => Promise<SkillInfo[]>;
    /** 弹文件夹选择框，导入一个包含 SKILL.md 的文件夹；取消返回 null。 */
    import: () => Promise<SkillInfo | null>;
    /** 整体覆写某个用户 Skill 的 SKILL.md。 */
    save: (name: string, content: string) => Promise<SkillInfo>;
    remove: (name: string) => Promise<void>;
    /** 审批卡片预览：解析 `skill_run` 的脚本路径、解释器、完整命令与源码预览。 */
    previewRun: (request: SkillRunRequest) => Promise<SkillRunPreview>;
    /** 用户 Skill 目录变化（上传 / 编辑 / 删除 / Agent 工具写入 / 切换工作空间）。 */
    onChanged: (listener: () => void) => () => void;
  };
  /** 运行日志（设置 → 运行日志）：按天列出 / 过滤查询 / 打开日志目录。 */
  logs: {
    days: () => Promise<LogDayInfo[]>;
    query: (query: LogQuery) => Promise<LogPage>;
    openDir: () => Promise<void>;
  };
  /** Token 用量统计（设置 → 用量统计）：只读。不传 workspaceId 时跨工作空间合并。 */
  usageStats: {
    get: (workspaceId?: string) => Promise<TokenUsageStats>;
  };
  /** 工作空间改动日期（数据统计页活动热力图）：只读，当前活动工作空间，最近 35 天。 */
  activity: {
    days: () => Promise<string[]>;
  };
  /**
   * 语音模型（TTS / ASR）：设置读写 + 一场语音面试要用的朗读 / 聆听。
   * 百炼走 AOQ 原生引擎；火山引擎走官方 WebSocket，音频设备仍由 main 的 AOQ 处理。
   * 渲染层只收状态与定稿文本。
   */
  voice: {
    getSettings: () => Promise<VoiceSettings>;
    saveSettings: (draft: VoiceSettingsDraft) => Promise<VoiceSettings>;
    /**
     * 读当前供应商的模型清单：百炼调官方模型列表接口，火山引擎返回官方文档整理的内置清单。
     */
    listModels: (kind: VoiceKind) => Promise<VoiceModelOption[]>;
    /** 读某个 TTS 模型的音色列表；百炼读官方页面，火山引擎返回 3.0 内置清单。 */
    listVoices: (model: string) => Promise<VoiceVoiceCatalog>;
    /** 显式请求麦克风权限（macOS 会弹系统框）；返回带最新 `microphone` 的设置。 */
    requestMicrophone: () => Promise<VoiceSettings>;
    /** 当前语音会话快照：页面挂载时补齐（其余变更走 onState）。 */
    getState: () => Promise<VoiceState>;
    /** 设置页「试听」：用已存 TTS 配置朗读一句。 */
    preview: (text: string) => Promise<void>;
    /** 朗读一段文本（面试官这一轮的回复），结束后相位回到 idle。 */
    speak: (text: string) => Promise<void>;
    stopSpeaking: () => void;
    /** 打开麦克风，开始一轮流式识别。 */
    startListening: () => Promise<void>;
    /** 结束这一轮聆听，返回定稿文本。 */
    stopListening: () => Promise<VoiceListenResult>;
    /** 立刻停采集 / 停止朗读 / 断开连接（切换面试、结束面试、关窗时调）。 */
    stop: () => Promise<void>;
    onState: (listener: (state: VoiceState) => void) => () => void;
    /** 实时音频电平（0–1，约 20Hz 节流；采集 / 播放时推送）。 */
    onLevel: (listener: (level: number) => void) => () => void;
  };
  /**
   * 提词器：抓系统输出音频 → 流式 ASR → 语料库检索 → 悬浮答案窗。
   * 状态只在 main 内存，不落盘；功能开关（默认关闭）与快捷键存 preferences.json。
   */
  liveAssist: {
    getState: () => Promise<LiveAssistState>;
    start: () => Promise<LiveAssistState>;
    stop: () => Promise<LiveAssistState>;
    toggle: () => Promise<LiveAssistState>;
    /** 进入运行态：显示悬浮窗并开始录音（语料库页「提词器」按钮）。 */
    startRunning: () => Promise<LiveAssistState>;
    /** 手动关闭运行态：停止录音并隐藏悬浮窗（「停止运行提词器」按钮）。 */
    stopRunning: () => Promise<LiveAssistState>;
    /** 显隐悬浮窗；隐藏后后台录音 / 检索继续。 */
    toggleOverlay: () => Promise<LiveAssistState>;
    selectMatch: (index: number) => Promise<LiveAssistState>;
    /** 打开/隐藏悬浮答案窗（隐藏不停止采集，后台继续）。 */
    showOverlay: () => void;
    hideOverlay: () => void;
    /** 悬浮窗右下角拖拽调整大小（CSS 像素 / DIP，main 会按屏幕范围收敛）。 */
    resizeOverlay: (width: number, height: number) => void;
    /** 录音（开始 / 暂停）快捷键。 */
    saveShortcut: (accelerator: string) => Promise<LiveAssistState>;
    /** 悬浮窗显隐快捷键。 */
    saveOverlayShortcut: (accelerator: string) => Promise<LiveAssistState>;
    /** 设置页总开关：默认关闭；开启后才注册快捷键 / 允许采集 / 打开悬浮窗。 */
    setEnabled: (enabled: boolean) => Promise<LiveAssistState>;
    onState: (listener: (state: LiveAssistState) => void) => () => void;
  };
  workspace: {
    get: () => Promise<WorkspacesState>;
    switchTo: (id: string) => Promise<WorkspacesState>;
    create: (name: string) => Promise<WorkspacesState>;
    rename: (id: string, name: string) => Promise<WorkspacesState>;
    remove: (id: string, confirmName: string) => Promise<WorkspacesState>;
    /** 当前工作空间切换：渲染层据此重读整套数据。 */
    onChanged: (listener: (state: WorkspacesState) => void) => () => void;
    /** 只改了索引（新建非当前 / 改名 / 删除非当前）：不重挂页面。 */
    onListChanged: (listener: (state: WorkspacesState) => void) => () => void;
    /** 某个工作空间的「工作中」状态变了；列表对全部空间展示。 */
    onBusy: (listener: (state: { id: string; busy: boolean }) => void) => () => void;
  };
  /**
   * 右栏数据面板：页签 / 宽度 / 开合（工作空间级 `ui.json`），
   * 外加主 Agent 主动打开面板的单向推送。
   */
  ui: {
    get: () => Promise<WorkspaceUiState>;
    save: (state: WorkspaceUiState) => Promise<WorkspaceUiState>;
    /** 推送此刻右栏页签 / 可见性 / 列表筛选快照；main 用它在 `panel_list` 里实时回答。 */
    reportFocus: (focus: ChatFocus) => void;
    /** Agent 调 `panel_open` 时推送：打开并切到该页签，只在需要时高亮一次。 */
    onPanelOpen: (listener: (panel: PanelRef) => void) => () => void;
    /** Agent 调 `panel_close` 时推送：只关非当前页签。 */
    onPanelClose: (listener: (panel: PanelRef) => void) => () => void;
    /** Agent 调 `panel_filter` 时推送：整体替换岗位 / 公司列表的筛选条件。 */
    onPanelFilter: (listener: (update: PanelFilterUpdate) => void) => () => void;
  };
  /**
   * 自动更新：检查 / 下载 / 安装 GitHub Releases 上的新版本。
   * 下载随检查自动开始；状态从 onState 推送，getState 用来首次补齐。
   */
  update: {
    getState: () => Promise<UpdateState>;
    check: () => Promise<UpdateState>;
    download: () => Promise<UpdateState>;
    /** 退出应用、安装已下载的更新并重启。只在 phase 为 downloaded 时生效。 */
    install: () => void;
    setAutoCheck: (enabled: boolean) => Promise<UpdateState>;
    /** 接收 Beta / 预览版更新；打开后立即检查一次，不改变 autoCheck。 */
    setPrerelease: (enabled: boolean) => Promise<UpdateState>;
    onState: (listener: (state: UpdateState) => void) => () => void;
  };
}
