import type {
  BrowserAgentSettings,
  BrowserAgentSettingsDraft,
  BrowserBackendStatus,
  BrowserGuardStatus,
  BrowserState,
} from "./browser";
import type { AgentPaneOpenEvent, AgentStepEvent } from "./browser";
import type {
  ChatSendPayload,
  ChatStreamEvent,
  ContextUsage,
  ConversationKey,
  ConversationScope,
  ConversationState,
  ConversationThreadSummary,
  UploadedFileMeta,
  WireMessage,
} from "./chat";
import type { Rect } from "./common";
import type { MarkdownSettings } from "./document";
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
import type { JobExportFormat, JobExportResult, PdfExportPayload, PdfExportResult } from "./export";
import type {
  GreetingDraft,
  JobSearchPreferences,
  JobSearchPreferencesDraft,
} from "./job-search";
import type { ModelProbeResult, ModelSelection, ModelsConfig, ModelsDraft, RemoteModelInfo } from "./models";
import type {
  DigestKind,
  DigestRunResult,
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
  ResumeListState,
  ScriptDoc,
  TailoredDoc,
} from "./resume";
import type { SkillInfo } from "./skill";
import type { TaskEvent, TaskState, TaskType } from "./tasks";
import type { UpdateState } from "./update";
import type {
  VoiceKind,
  VoiceListenResult,
  VoiceModelOption,
  VoiceSettings,
  VoiceSettingsDraft,
  VoiceState,
  VoiceVoiceCatalog,
} from "./voice";
import type { DispatchBoardState, WorkflowState } from "./workflow";
import type { InboxItem, InboxState } from "./inbox";
import type { AppearanceSettings, AppInfo, WorkspacesState } from "./workspace";

/** IPC channel names — a single source of truth for both sides. */
export const IPC = {
  appInfo: "app:info",
  appOpenExternal: "app:open-external",
  browserSetBounds: "browser:set-bounds",
  browserSetVisible: "browser:set-visible",
  browserNavigate: "browser:navigate",
  browserBack: "browser:back",
  browserForward: "browser:forward",
  browserReload: "browser:reload",
  browserStop: "browser:stop",
  browserToggleDevTools: "browser:toggle-devtools",
  browserNewTab: "browser:new-tab",
  browserCloseTab: "browser:close-tab",
  browserActivateTab: "browser:activate-tab",
  browserState: "browser:state",
  browserGetState: "browser:get-state",
  chatSend: "chat:send",
  chatAbort: "chat:abort",
  chatChunk: "chat:chunk",
  chatContext: "chat:context",
  chatCompact: "chat:compact",
  chatUpload: "chat:upload",
  chatUploadPreview: "chat:upload-preview",
  conversationsGet: "conversations:get",
  conversationsSync: "conversations:sync",
  conversationsList: "conversations:list",
  conversationsCreate: "conversations:create",
  conversationsRemove: "conversations:remove",
  resumeList: "resume:list",
  resumeCreate: "resume:create",
  resumeRename: "resume:rename",
  resumeDelete: "resume:delete",
  resumeSelect: "resume:select",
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
  jobGreetingSave: "job-greeting:save",
  pipelineGet: "pipeline:get",
  pipelineSave: "pipeline:save",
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
  agentPaneOpen: "agent:pane-open",
  agentStepEvent: "agent:step",
  agentAbort: "agent:abort",
  agentSettingsGet: "agent:settings-get",
  agentSettingsSave: "agent:settings-save",
  agentBackendGet: "agent:backend-get",
  agentBackendRefresh: "agent:backend-refresh",
  agentGuardGet: "agent:guard-get",
  agentGuardUnlock: "agent:guard-unlock",
  pdfExport: "pdf:export",
  interviewsList: "interviews:list",
  interviewsCreate: "interviews:create",
  interviewsRemove: "interviews:remove",
  notifyGet: "notify:get",
  notifySave: "notify:save",
  notifyTest: "notify:test",
  notifyDigestRun: "notify:digest-run",
  modelsGet: "models:get",
  modelsSave: "models:save",
  modelsSelect: "models:select",
  modelsProbeList: "models:probe-list",
  modelsProbeTest: "models:probe-test",
  appearanceGet: "appearance:get",
  appearanceSave: "appearance:save",
  markdownGet: "markdown:get",
  markdownSave: "markdown:save",
  skillsList: "skills:list",
  // 语音模型（TTS / ASR）：设置读写 + 语音会话（朗读 / 聆听 / 停止）。
  voiceSettingsGet: "voice:settings-get",
  voiceSettingsSave: "voice:settings-save",
  voiceListModels: "voice:list-models",
  voiceListVoices: "voice:list-voices",
  voiceRequestMic: "voice:request-mic",
  voiceGetState: "voice:get-state",
  voiceState: "voice:state",
  voicePreview: "voice:preview",
  voiceSpeak: "voice:speak",
  voiceStopSpeaking: "voice:stop-speaking",
  voiceStartListening: "voice:start-listening",
  voiceStopListening: "voice:stop-listening",
  voiceStop: "voice:stop",
  workspaceGet: "workspace:get",
  workspaceSwitch: "workspace:switch",
  workspaceChanged: "workspace:changed",
  // 自动更新（GitHub Releases）：状态由 main 单向推送。
  updateGet: "update:get",
  updateCheck: "update:check",
  updateDownload: "update:download",
  updateInstall: "update:install",
  updateSetAutoCheck: "update:set-auto-check",
  updateState: "update:state",
} as const;

/** Shape exposed on `window.goodjob` by the preload script. */
export interface GoodjobApi {
  app: {
    info: () => Promise<AppInfo>;
    /** 只允许 https 外部链接（关于页的仓库 / Release 入口）。 */
    openExternal: (url: string) => Promise<void>;
  };
  browser: {
    setBounds: (rect: Rect | null) => void;
    setVisible: (visible: boolean) => void;
    navigate: (url: string) => Promise<void>;
    back: () => void;
    forward: () => void;
    reload: () => void;
    stop: () => void;
    toggleDevTools: () => void;
    /** 新建标签（url 省略时开空白页）；返回新标签 id。 */
    newTab: (url?: string) => Promise<string>;
    /** 关闭标签；关掉最后一个时自动补一个空白页，面板不会空掉。 */
    closeTab: (id: string) => void;
    activateTab: (id: string) => void;
    /** 当前状态快照：面板重新挂载时主动拉一次（main 只在变化时推送）。 */
    getState: () => Promise<BrowserState>;
    onState: (listener: (state: BrowserState) => void) => () => void;
    /**
     * main 侧请求把浏览器铺满内容区（agent:pane-open）。浏览器任务本身不再触发它：
     * 面板只在用户批准浏览器写动作时由渲染层自己打开，这里保留给以后的主动请求。
     */
    onRequestOpen: (listener: (event: AgentPaneOpenEvent) => void) => () => void;
  };
  chat: {
    /** 发起一次 agent run；chunk 流从 onChunk 订阅（按 key + runId 过滤）。 */
    send: (payload: ChatSendPayload) => Promise<void>;
    /** 中止某条对话的 run；带 runId 时只停那一轮（迟到的取消不能杀新请求）。 */
    abort: (key: ConversationKey, runId?: string) => void;
    onChunk: (listener: (event: ChatStreamEvent) => void) => () => void;
    /** 当前会话的上下文用量（token 估算 + 自动压缩阈值）。 */
    context: (key: ConversationKey) => Promise<ContextUsage>;
    /** 手动压缩：把更早的消息并进摘要，返回压缩后的用量。 */
    compact: (key: ConversationKey) => Promise<ContextUsage>;
    /**
     * 打开系统选择框，把所选文件原样复制进这个会话所属模块的上传目录
     * （公司 / 岗位 / 投递 / 面试各自己的 `upload/`，简历落当前简历文件夹）；
     * 取消返回 null。正文由 Agent 用 upload_list / upload_read 按需读。
     * 图片（png / jpg / jpeg）会以缩略图展示，并由 main 交给支持视觉的模型。
     */
    upload: (key: ConversationKey) => Promise<UploadedFileMeta[] | null>;
    /**
     * 已上传图片 → 320px 缩略图的 data URL；不是图片、越界或读不出来时返回 null。
     * 图片本体留在工作区 upload/，只在展示时取一次。
     */
    uploadPreview: (key: ConversationKey, fileName: string) => Promise<string | null>;
  };
  conversations: {
    /** 模块滚动会话：挂载时取初始消息，随消息变化增量落盘（流式期间节流）。 */
    get: (key: ConversationKey) => Promise<ConversationState>;
    /** workspaceId 来自 get：与 main 的当前工作区不符时这次写入被忽略。 */
    sync: (key: ConversationKey, messages: WireMessage[], workspaceId?: string) => Promise<void>;
    /** 某个场景（模块 / 岗位 / 面试）下的历史对话，按最近更新排序。 */
    list: (scope: ConversationScope) => Promise<ConversationThreadSummary[]>;
    /** 新建一条空对话；返回它的 key 与元数据。 */
    create: (scope: ConversationScope) => Promise<ConversationThreadSummary>;
    /** 删除一条对话（连同它的消息与摘要）。正在跑的这一轮会先被中止。 */
    remove: (key: ConversationKey) => Promise<void>;
  };
  resume: {
    list: () => Promise<ResumeListState>;
    create: (name: string) => Promise<ResumeListState>;
    rename: (id: string, name: string) => Promise<ResumeListState>;
    remove: (id: string) => Promise<ResumeListState>;
    select: (id: string) => Promise<ResumeListState>;
    /** 读取当前简历的正文或定制稿；还没有简历时返回 null。 */
    read: (target: ResumeDocTarget) => Promise<ResumeDoc | null>;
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
    /** 导出岗位表（JSON 完整快照 / CSV 表格列）；用户取消返回 null。 */
    export: (format: JobExportFormat) => Promise<JobExportResult | null>;
  };
  /** 求职偏好（工作区级 job-search.json）：预筛与评分开关。 */
  jobSearch: {
    get: () => Promise<JobSearchPreferences>;
    save: (draft: JobSearchPreferencesDraft) => Promise<JobSearchPreferences>;
  };
  /** 招呼语（P6-E）：编辑 / 确认走这里；生成走 Agent 任务。 */
  jobGreeting: {
    /** 保存草稿；confirm=true 时同时锁定。已确认的正文只能用 expected 匹配才改得动。 */
    save: (jobId: string, draft: GreetingDraft) => Promise<Job>;
  };
  /** 投递状态流水线（工作区级）；设置区 UI 维护，读取方渲染下拉与校验。 */
  pipeline: {
    get: () => Promise<PipelineConfig>;
    save: (draft: PipelineDraft) => Promise<PipelineConfig>;
  };
  /** 后台任务：事件从 onEvent 订阅（含 start / update / finish）。 */
  tasks: {
    list: () => Promise<TaskState[]>;
    /** 同 type 同 target 去重：运行中再发起会以错误回执（提示稍候）。 */
    run: (type: TaskType, target: string) => Promise<TaskState>;
    /** 重跑一个已结束的任务（新 id，同 type + target）。 */
    rerun: (taskId: string) => Promise<TaskState>;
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
  };
  /** 简历 / 定制稿导出 PDF：main 起隐藏窗口走渲染层导出路由排版。取消返回 null。 */
  pdf: {
    export: (payload: PdfExportPayload) => Promise<PdfExportResult | null>;
  };
  /**
   * 模拟面试（P3）：记录的增删与列表。轮次与总评由面试官 Agent 在
   * `interview:<id>` 会话里经工具写回，不走 IPC。
   */
  interviews: {
    list: () => Promise<Interview[]>;
    create: (input: InterviewCreateInput) => Promise<Interview>;
    remove: (id: string) => Promise<void>;
  };
  /**
   * 通知（P3 M3）：配置读写 + 逐项连通性测试 + 手动生成日报 / 周报。
   * SMTP / IMAP 密码是 safeStorage 密文，只在 main 侧解密，渲染层拿不到明文。
   * 发送与回信监控经 AgentRuntime 的 notify / requestConfirmation 工具走，
   * 不在这里暴露。
   */
  notify: {
    get: () => Promise<NotificationSettings>;
    save: (draft: NotificationDraft) => Promise<NotificationSettings>;
    /** 逐项连通性测试（带表单当前值；密码省略时用已存的）。 */
    test: (request: NotifyTestRequest) => Promise<NotifyTestResult>;
    /** 立即生成一次日报 / 周报（调度之外的手动入口）。 */
    runDigest: (kind: DigestKind) => Promise<DigestRunResult>;
  };
  /**
   * 浏览器自动化（P4）：审计日志读取与订阅、中止 / 单步重放（main 侧只重放
   * 非提交类步骤），以及设置读写。命令组装全在 main，渲染层拼不了 CLI。
   */
  agent: {
    onStep: (listener: (event: AgentStepEvent) => void) => () => void;
    abort: () => void;
    getSettings: () => Promise<BrowserAgentSettings>;
    saveSettings: (draft: BrowserAgentSettingsDraft) => Promise<BrowserAgentSettings>;
    /** 当前选中的浏览器自动化后端（EGO LITE 优先，未安装则内嵌浏览器）。 */
    getBackendStatus: () => Promise<BrowserBackendStatus>;
    /** 重新探测 EGO LITE（用户刚安装 / 完成 onboarding 后调用）。 */
    refreshBackendStatus: () => Promise<BrowserBackendStatus>;
    /** 护栏状态（可提交性 / 今日用量 / 熔断锁）；设置页打开时拉一次。 */
    getGuardStatus: () => Promise<BrowserGuardStatus>;
    /** 解除熔断锁（设置页的「解除锁定」）。 */
    unlockGuard: () => Promise<BrowserGuardStatus>;
  };
  models: {
    get: () => Promise<ModelsConfig>;
    save: (draft: ModelsDraft) => Promise<ModelsConfig>;
    /** 对话侧模型选择器：只改这个工作区的默认模型，不动供应商与 Key。 */
    selectDefault: (selection: ModelSelection | null) => Promise<ModelsConfig>;
    /**
     * 按供应商已存的端点与 Key 拉模型列表（设置页「添加模型」的候选）。
     * 走 main 是因为 Key 只在 main 解密；渲染层拿不到明文。
     */
    probeList: (providerId: string) => Promise<RemoteModelInfo[]>;
    /** 拿已存配置对一个模型发一次最小请求，只回结论与耗时。 */
    probeModel: (providerId: string, modelId: string) => Promise<ModelProbeResult>;
  };
  appearance: {
    get: () => Promise<AppearanceSettings>;
    save: (patch: Partial<AppearanceSettings>) => Promise<AppearanceSettings>;
  };
  /** 文档预览与 PDF 导出的 Markdown 主题（机器级偏好）。 */
  markdown: {
    get: () => Promise<MarkdownSettings>;
    save: (patch: Partial<MarkdownSettings>) => Promise<MarkdownSettings>;
  };
  /** 内置技能库（设置 → Skill 管理）：只读列表，含 SKILL.md 与 references 正文。 */
  skills: {
    list: () => Promise<SkillInfo[]>;
  };
  /**
   * 语音模型（TTS / ASR）：设置读写 + 一场语音面试要用的朗读 / 聆听。
   * 原生 AOQ 引擎只在 main；渲染层只收状态与定稿文本。
   */
  voice: {
    getSettings: () => Promise<VoiceSettings>;
    saveSettings: (draft: VoiceSettingsDraft) => Promise<VoiceSettings>;
    /**
     * 用已保存的接入域名与 API Key 调百炼的模型列表接口。
     * TTS 取实时语音合成模型，ASR 取 AOQ 可用的实时识别模型。
     */
    listModels: (kind: VoiceKind) => Promise<VoiceModelOption[]>;
    /** 读某个 TTS 模型的官方音色列表；取不到时回落到内置快照。 */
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
  };
  workspace: {
    get: () => Promise<WorkspacesState>;
    switchTo: (id: string) => Promise<WorkspacesState>;
    /** 切换成功后 main 会广播，渲染层据此重读 models。 */
    onChanged: (listener: (state: WorkspacesState) => void) => () => void;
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
    onState: (listener: (state: UpdateState) => void) => () => void;
  };
}
