import { contextBridge, ipcRenderer } from "electron";

import type {
  AgentStepEvent,
  AppearanceSettings,
  AppInfo,
  ArchivedConversationSummary,
  BrowserAgentSettings,
  BrowserAgentSettingsDraft,
  BrowserBackendStatus,
  BrowserGuardStatus,
  ChatFocus,
  ChatLiveState,
  ChatSendPayload,
  ChatStreamEvent,
  Company,
  CompanyPatch,
  ConfigShareImportResult,
  ContextUsage,
  ConversationChangedEvent,
  ConversationKey,
  ConversationScope,
  ConversationState,
  CorpusDraft,
  CorpusItem,
  CorpusOverwriteDraft,
  CorpusSnapshot,
  ConversationThreadStatus,
  ConversationThreadSummary,
  GoodjobApi,
  InboxItem,
  InboxState,
  IntegrityReport,
  LiveAssistState,
  InterviewCreateInput,
  GreetingDraft,
  SelfIntroDraft,
  Interview,
  Job,
  JobCreateResult,
  JobExportResult,
  JobPatch,
  JobSearchPreferences,
  JobSearchPreferencesDraft,
  LogDayInfo,
  LogPage,
  LogQuery,
  PreferenceOperations,
  MarkdownSettings,
  MemoryState,
  ModelSelection,
  ModelProbeResult,
  ModelCatalogInfo,
  ModelCatalogQuery,
  ModelsConfig,
  ModelsDraft,
  RemoteModelInfo,
  NotificationDraft,
  NotificationSettings,
  NotifyTestRequest,
  NotifyTestResult,
  OnboardingState,
  PastedUploadFile,
  DispatchAbortPayload,
  DispatchBoardState,
  DomainChangedEvent,
  ExportSettings,
  PdfExportPayload,
  PdfExportResult,
  PdfFitResult,
  PdfPreviewResult,
  ResumePdfSettings,
  PipelineConfig,
  PipelineDraft,
  ResumeDoc,
  ResumeDocTarget,
  ResumeFileEvent,
  ResumeFinalizeResult,
  ResumeListState,
  ScriptDoc,
  SkillInfo,
  SkillRunPreview,
  TailoredDoc,
  TaskPlanEvent,
  TaskPlanState,
  TaskEvent,
  TaskRunOptions,
  TaskState,
  TaskType,
  Todo,
  TodoCreateInput,
  TodoUpdateInput,
  UpdateState,
  TokenUsageStats,
  UploadedFileMeta,
  UploadPickResult,
  VoiceKind,
  VoiceListenResult,
  VoiceModelOption,
  VoiceSettings,
  VoiceSettingsDraft,
  VoiceState,
  VoiceVoiceCatalog,
  PanelFilterUpdate,
  PanelRef,
  WindowState,
  WireMessage,
  WorkflowState,
  WorkspaceUiState,
  WorkspacesState,
} from "@shared/types";
import type {
  CommuteProfile,
  CommuteProfileDraft,
  CommuteRoute,
  MapPlace,
  MapRouteRequest,
  MapSettings,
  MapSettingsDraft,
  MapTestResult,
} from "@shared/types";
import { IPC } from "@shared/types";

/** Wraps `ipcRenderer.on` so the renderer gets a plain unsubscribe function. */
function subscribe<T>(channel: string, listener: (payload: T) => void): () => void {
  const handler = (_event: Electron.IpcRendererEvent, payload: T): void => listener(payload);
  ipcRenderer.on(channel, handler);
  return () => {
    ipcRenderer.removeListener(channel, handler);
  };
}

const api: GoodjobApi = {
  app: {
    platform: process.platform,
    info: () => ipcRenderer.invoke(IPC.appInfo) as Promise<AppInfo>,
    openExternal: (url: string) =>
      ipcRenderer.invoke(IPC.appOpenExternal, url) as Promise<void>,
  },
  windowControls: {
    minimize: () => ipcRenderer.send(IPC.windowMinimize),
    toggleMaximize: () => ipcRenderer.send(IPC.windowToggleMaximize),
    close: () => ipcRenderer.send(IPC.windowClose),
    getState: () => ipcRenderer.invoke(IPC.windowStateGet) as Promise<WindowState>,
    onState: (listener: (state: WindowState) => void) => subscribe(IPC.windowState, listener),
  },
  chat: {
    send: (payload: ChatSendPayload) =>
      ipcRenderer.invoke(IPC.chatSend, payload) as Promise<void>,
    abort: (key: ConversationKey, runId?: string) =>
      ipcRenderer.send(IPC.chatAbort, key, runId),
    context: (key: ConversationKey) =>
      ipcRenderer.invoke(IPC.chatContext, key) as Promise<ContextUsage>,
    compact: (key: ConversationKey) =>
      ipcRenderer.invoke(IPC.chatCompact, key) as Promise<ContextUsage>,
    upload: (key: ConversationKey, limit?: number) =>
      ipcRenderer.invoke(IPC.chatUpload, key, limit) as Promise<UploadPickResult | null>,
    uploadPasted: (key: ConversationKey, files: PastedUploadFile[]) =>
      ipcRenderer.invoke(IPC.chatUploadPasted, key, files) as Promise<UploadedFileMeta[]>,
    uploadPreview: (key: ConversationKey, fileName: string) =>
      ipcRenderer.invoke(IPC.chatUploadPreview, key, fileName) as Promise<string | null>,
    /** 当前对话的 To Do 清单（主 Agent 长任务的工作计划）。 */
    plan: (key: ConversationKey) =>
      ipcRenderer.invoke(IPC.chatPlanGet, key) as Promise<TaskPlanState>,
    onPlan: (listener: (event: TaskPlanEvent) => void) => subscribe(IPC.chatPlan, listener),
    onChunk: (listener: (event: ChatStreamEvent) => void) =>
      subscribe(IPC.chatChunk, listener),
    /** 这条会话是否还有后台接管的 run（切回工作空间时补齐）。 */
    live: (key: ConversationKey) =>
      ipcRenderer.invoke(IPC.chatLive, key) as Promise<ChatLiveState>,
    detach: (key: ConversationKey, workspaceId?: string) =>
      ipcRenderer.send(IPC.chatDetach, key, workspaceId),
    /** 后台接管的 run 的进度快照（只在活动工作空间推送）。 */
    onProgress: (listener: (state: ChatLiveState) => void) =>
      subscribe(IPC.chatProgress, listener),
  },
  conversations: {
    get: (key: ConversationKey) =>
      ipcRenderer.invoke(IPC.conversationsGet, key) as Promise<ConversationState>,
    sync: (key: ConversationKey, messages: WireMessage[], workspaceId?: string) =>
      ipcRenderer.invoke(IPC.conversationsSync, key, messages, workspaceId) as Promise<void>,
    list: (scope: ConversationScope) =>
      ipcRenderer.invoke(IPC.conversationsList, scope) as Promise<ConversationThreadSummary[]>,
    create: (scope: ConversationScope) =>
      ipcRenderer.invoke(IPC.conversationsCreate, scope) as Promise<ConversationThreadSummary>,
    remove: (key: ConversationKey) =>
      ipcRenderer.invoke(IPC.conversationsRemove, key) as Promise<void>,
    archive: (key: ConversationKey) =>
      ipcRenderer.invoke(IPC.conversationsArchive, key) as Promise<void>,
    statuses: (scope: ConversationScope) =>
      ipcRenderer.invoke(IPC.conversationsStatuses, scope) as Promise<ConversationThreadStatus[]>,
    archived: (workspaceId: string) =>
      ipcRenderer.invoke(IPC.conversationsArchived, workspaceId) as Promise<
        ArchivedConversationSummary[]
      >,
    restore: (key: ConversationKey, workspaceId: string) =>
      ipcRenderer.invoke(IPC.conversationsRestore, key, workspaceId) as Promise<void>,
    removeArchived: (key: ConversationKey, workspaceId: string) =>
      ipcRenderer.invoke(IPC.conversationsDeleteArchived, key, workspaceId) as Promise<void>,
    removeAllArchived: () =>
      ipcRenderer.invoke(IPC.conversationsDeleteAllArchived) as Promise<number>,
    onChanged: (listener: (event: ConversationChangedEvent) => void) =>
      subscribe(IPC.conversationsChanged, listener),
  },
  resume: {
    list: () => ipcRenderer.invoke(IPC.resumeList) as Promise<ResumeListState>,
    finalize: (draft?: string) =>
      ipcRenderer.invoke(IPC.resumeFinalize, draft) as Promise<ResumeFinalizeResult>,
    read: (target: ResumeDocTarget) =>
      ipcRenderer.invoke(IPC.resumeRead, target) as Promise<ResumeDoc | null>,
    save: (target: ResumeDocTarget, content: string) =>
      ipcRenderer.invoke(IPC.resumeSave, target, content) as Promise<ResumeDoc | null>,
    photo: (relPath: string) =>
      ipcRenderer.invoke(IPC.resumePhoto, relPath) as Promise<string | null>,
    listTailored: () => ipcRenderer.invoke(IPC.resumeTailoredList) as Promise<TailoredDoc[]>,
    onFileChanged: (listener: (event: ResumeFileEvent) => void) =>
      subscribe(IPC.resumeFileChanged, listener),
    scripts: {
      list: () => ipcRenderer.invoke(IPC.resumeScriptList) as Promise<ScriptDoc[]>,
      read: (jobId: string) =>
        ipcRenderer.invoke(IPC.resumeScriptRead, jobId) as Promise<
          { jobId: string; content: string; doc: ScriptDoc } | null
        >,
      save: (jobId: string, content: string) =>
        ipcRenderer.invoke(IPC.resumeScriptSave, jobId, content) as Promise<ScriptDoc>,
      finalize: (jobId: string) =>
        ipcRenderer.invoke(IPC.resumeScriptFinalize, jobId) as Promise<ScriptDoc>,
    },
    integrityReports: (resumeId: string) =>
      ipcRenderer.invoke(IPC.resumeIntegrityReports, resumeId) as Promise<IntegrityReport[]>,
  },
  domain: {
    onChanged: (listener: (event: DomainChangedEvent) => void) =>
      subscribe(IPC.domainChanged, listener),
  },
  companies: {
    list: () => ipcRenderer.invoke(IPC.companiesList) as Promise<Company[]>,
    create: (patch: CompanyPatch) =>
      ipcRenderer.invoke(IPC.companiesCreate, patch) as Promise<Company>,
    update: (id: string, patch: CompanyPatch) =>
      ipcRenderer.invoke(IPC.companiesUpdate, id, patch) as Promise<Company>,
    remove: (id: string) => ipcRenderer.invoke(IPC.companiesDelete, id) as Promise<void>,
  },
  jobs: {
    list: () => ipcRenderer.invoke(IPC.jobsList) as Promise<Job[]>,
    create: (patch: JobPatch) =>
      ipcRenderer.invoke(IPC.jobsCreate, patch) as Promise<JobCreateResult>,
    update: (id: string, patch: JobPatch) =>
      ipcRenderer.invoke(IPC.jobsUpdate, id, patch) as Promise<Job>,
    advance: (id: string, stage: string, note?: string, at?: string) =>
      ipcRenderer.invoke(IPC.jobsAdvance, id, stage, note, at) as Promise<Job>,
    remove: (id: string) => ipcRenderer.invoke(IPC.jobsDelete, id) as Promise<void>,
    export: (jobIds?: string[]) =>
      ipcRenderer.invoke(IPC.jobsExport, jobIds) as Promise<JobExportResult | null>,
  },
  jobSearch: {
    get: () => ipcRenderer.invoke(IPC.jobSearchGet) as Promise<JobSearchPreferences>,
    save: (draft: JobSearchPreferencesDraft) =>
      ipcRenderer.invoke(IPC.jobSearchSave, draft) as Promise<JobSearchPreferences>,
    apply: (ops: PreferenceOperations) =>
      ipcRenderer.invoke(IPC.jobSearchApply, ops) as Promise<JobSearchPreferences>,
    onChanged: (listener: (prefs: JobSearchPreferences) => void) =>
      subscribe(IPC.jobSearchChanged, listener),
  },
  jobGreeting: {
    save: (jobId: string, draft: GreetingDraft) =>
      ipcRenderer.invoke(IPC.jobGreetingSave, jobId, draft) as Promise<Job>,
  },
  jobSelfIntro: {
    save: (jobId: string, draft: SelfIntroDraft) =>
      ipcRenderer.invoke(IPC.jobSelfIntroSave, jobId, draft) as Promise<Job>,
  },
  corpus: {
    list: () => ipcRenderer.invoke(IPC.corpusList) as Promise<CorpusSnapshot>,
    create: (draft: CorpusDraft) =>
      ipcRenderer.invoke(IPC.corpusCreate, draft) as Promise<CorpusItem>,
    update: (id: string, draft: CorpusDraft) =>
      ipcRenderer.invoke(IPC.corpusUpdate, id, draft) as Promise<CorpusItem>,
    remove: (id: string) => ipcRenderer.invoke(IPC.corpusDelete, id) as Promise<void>,
    discardSuggestion: (id: string) =>
      ipcRenderer.invoke(IPC.corpusDiscardSuggestion, id) as Promise<CorpusItem>,
    overwriteAnswer: (id: string, draft: CorpusOverwriteDraft) =>
      ipcRenderer.invoke(IPC.corpusOverwriteAnswer, id, draft) as Promise<CorpusItem>,
  },
  pipeline: {
    get: () => ipcRenderer.invoke(IPC.pipelineGet) as Promise<PipelineConfig>,
    save: (draft: PipelineDraft) =>
      ipcRenderer.invoke(IPC.pipelineSave, draft) as Promise<PipelineConfig>,
  },
  todos: {
    list: () => ipcRenderer.invoke(IPC.todosList) as Promise<Todo[]>,
    create: (input: TodoCreateInput) =>
      ipcRenderer.invoke(IPC.todosCreate, input) as Promise<Todo>,
    update: (id: string, patch: TodoUpdateInput) =>
      ipcRenderer.invoke(IPC.todosUpdate, id, patch) as Promise<Todo>,
    remove: (id: string) => ipcRenderer.invoke(IPC.todosRemove, id) as Promise<void>,
  },
  tasks: {
    list: () => ipcRenderer.invoke(IPC.tasksList) as Promise<TaskState[]>,
    run: (type: TaskType, target: string, options?: TaskRunOptions) =>
      ipcRenderer.invoke(IPC.tasksRun, type, target, options) as Promise<TaskState>,
    rerun: (taskId: string, options?: TaskRunOptions) =>
      ipcRenderer.invoke(IPC.tasksRerun, taskId, options) as Promise<TaskState>,
    onEvent: (listener: (event: TaskEvent) => void) => subscribe(IPC.taskEvent, listener),
  },
  workflow: {
    get: (key: ConversationKey) =>
      ipcRenderer.invoke(IPC.workflowGet, key) as Promise<WorkflowState | null>,
    onEvent: (listener: (state: WorkflowState) => void) =>
      subscribe(IPC.workflowEvent, listener),
    abort: (key: ConversationKey) => ipcRenderer.send(IPC.workflowAbort, key),
  },
  inbox: {
    get: (key: ConversationKey) =>
      ipcRenderer.invoke(IPC.inboxGet, key) as Promise<InboxState>,
    onEvent: (listener: (state: InboxState) => void) => subscribe(IPC.inboxEvent, listener),
    take: (key: ConversationKey) =>
      ipcRenderer.invoke(IPC.inboxTake, key) as Promise<InboxItem[]>,
  },
  dispatch: {
    get: (key: ConversationKey) =>
      ipcRenderer.invoke(IPC.dispatchGet, key) as Promise<DispatchBoardState>,
    onEvent: (listener: (state: DispatchBoardState) => void) =>
      subscribe(IPC.dispatchEvent, listener),
    abort: (payload: DispatchAbortPayload) => ipcRenderer.send(IPC.dispatchAbort, payload),
  },
  pdf: {
    export: (payload: PdfExportPayload) =>
      ipcRenderer.invoke(IPC.pdfExport, payload) as Promise<PdfExportResult | null>,
    getSettings: (templateId?: string) =>
      ipcRenderer.invoke(IPC.resumePdfGet, templateId) as Promise<ResumePdfSettings>,
    saveSettings: (settings: ResumePdfSettings, templateId?: string) =>
      ipcRenderer.invoke(IPC.resumePdfSave, settings, templateId) as Promise<ResumePdfSettings>,
    listFonts: () => ipcRenderer.invoke(IPC.resumePdfFonts) as Promise<string[]>,
    preview: (payload: PdfExportPayload) =>
      ipcRenderer.invoke(IPC.resumePdfPreview, payload) as Promise<PdfPreviewResult>,
    fitToOnePage: (payload: PdfExportPayload) =>
      ipcRenderer.invoke(IPC.resumePdfFit, payload) as Promise<PdfFitResult>,
  },
  exports: {
    folders: () => ipcRenderer.invoke(IPC.exportFoldersGet) as Promise<ExportSettings>,
    addFolder: () =>
      ipcRenderer.invoke(IPC.exportFolderAdd) as Promise<ExportSettings | null>,
    removeFolder: (key: string) =>
      ipcRenderer.invoke(IPC.exportFolderRemove, key) as Promise<ExportSettings>,
    setDefaultFolder: (key: string | null) =>
      ipcRenderer.invoke(IPC.exportFolderSetDefault, key) as Promise<ExportSettings>,
  },
  interviews: {
    list: () => ipcRenderer.invoke(IPC.interviewsList) as Promise<Interview[]>,
    create: (input: InterviewCreateInput) =>
      ipcRenderer.invoke(IPC.interviewsCreate, input) as Promise<Interview>,
    remove: (id: string) => ipcRenderer.invoke(IPC.interviewsRemove, id) as Promise<void>,
    retryReview: (id: string) =>
      ipcRenderer.invoke(IPC.interviewsRetryReview, id) as Promise<Interview>,
  },
  notify: {
    get: () => ipcRenderer.invoke(IPC.notifyGet) as Promise<NotificationSettings>,
    save: (draft: NotificationDraft) =>
      ipcRenderer.invoke(IPC.notifySave, draft) as Promise<NotificationSettings>,
    test: (request: NotifyTestRequest) =>
      ipcRenderer.invoke(IPC.notifyTest, request) as Promise<NotifyTestResult>,
  },
  agent: {
    onStep: (listener: (event: AgentStepEvent) => void) =>
      subscribe(IPC.agentStepEvent, listener),
    abort: () => ipcRenderer.send(IPC.agentAbort),
    getSettings: () =>
      ipcRenderer.invoke(IPC.agentSettingsGet) as Promise<BrowserAgentSettings>,
    saveSettings: (draft: BrowserAgentSettingsDraft) =>
      ipcRenderer.invoke(IPC.agentSettingsSave, draft) as Promise<BrowserAgentSettings>,
    getBackendStatus: () =>
      ipcRenderer.invoke(IPC.agentBackendGet) as Promise<BrowserBackendStatus>,
    refreshBackendStatus: () =>
      ipcRenderer.invoke(IPC.agentBackendRefresh) as Promise<BrowserBackendStatus>,
    getGuardStatus: () => ipcRenderer.invoke(IPC.agentGuardGet) as Promise<BrowserGuardStatus>,
    unlockGuard: () => ipcRenderer.invoke(IPC.agentGuardUnlock) as Promise<BrowserGuardStatus>,
  },
  models: {
    get: () => ipcRenderer.invoke(IPC.modelsGet) as Promise<ModelsConfig>,
    save: (draft: ModelsDraft) =>
      ipcRenderer.invoke(IPC.modelsSave, draft) as Promise<ModelsConfig>,
    selectDefault: (selection: ModelSelection | null) =>
      ipcRenderer.invoke(IPC.modelsSelect, selection) as Promise<ModelsConfig>,
    selectSubagentDefault: (selection: ModelSelection | null) =>
      ipcRenderer.invoke(IPC.modelsSelectSubagent, selection) as Promise<ModelsConfig>,
    probeList: (providerId: string) =>
      ipcRenderer.invoke(IPC.modelsProbeList, providerId) as Promise<RemoteModelInfo[]>,
    probeModel: (providerId: string, modelId: string) =>
      ipcRenderer.invoke(IPC.modelsProbeTest, providerId, modelId) as Promise<ModelProbeResult>,
    catalog: (query: ModelCatalogQuery) =>
      ipcRenderer.invoke(IPC.modelsCatalog, query) as Promise<ModelCatalogInfo | null>,
    setCompactionThreshold: (value: number) =>
      ipcRenderer.invoke(IPC.modelsSetCompaction, value) as Promise<ModelsConfig>,
  },
  configShare: {
    export: () => ipcRenderer.invoke(IPC.configShareExport) as Promise<string>,
    import: (text: string) =>
      ipcRenderer.invoke(IPC.configShareImport, text) as Promise<ConfigShareImportResult>,
  },
  appearance: {
    get: () => ipcRenderer.invoke(IPC.appearanceGet) as Promise<AppearanceSettings>,
    save: (patch: Partial<AppearanceSettings>) =>
      ipcRenderer.invoke(IPC.appearanceSave, patch) as Promise<AppearanceSettings>,
  },
  onboarding: {
    get: () => ipcRenderer.invoke(IPC.onboardingGet) as Promise<OnboardingState>,
    save: (patch: Partial<OnboardingState>) =>
      ipcRenderer.invoke(IPC.onboardingSave, patch) as Promise<OnboardingState>,
  },
  markdown: {
    get: () => ipcRenderer.invoke(IPC.markdownGet) as Promise<MarkdownSettings>,
    save: (patch: Partial<MarkdownSettings>) =>
      ipcRenderer.invoke(IPC.markdownSave, patch) as Promise<MarkdownSettings>,
  },
  map: {
    getSettings: () => ipcRenderer.invoke(IPC.mapSettingsGet) as Promise<MapSettings>,
    saveSettings: (draft: MapSettingsDraft) =>
      ipcRenderer.invoke(IPC.mapSettingsSave, draft) as Promise<MapSettings>,
    test: () => ipcRenderer.invoke(IPC.mapTest) as Promise<MapTestResult>,
    locate: (address: string, city?: string) =>
      ipcRenderer.invoke(IPC.mapLocate, address, city) as Promise<MapPlace>,
    route: (request: MapRouteRequest) =>
      ipcRenderer.invoke(IPC.mapRoute, request) as Promise<CommuteRoute>,
  },
  commute: {
    get: () => ipcRenderer.invoke(IPC.commuteGet) as Promise<CommuteProfile>,
    save: (draft: CommuteProfileDraft) =>
      ipcRenderer.invoke(IPC.commuteSave, draft) as Promise<CommuteProfile>,
  },
  skills: {
    list: () => ipcRenderer.invoke(IPC.skillsList) as Promise<SkillInfo[]>,
    selectable: () => ipcRenderer.invoke(IPC.skillsSelectable) as Promise<SkillInfo[]>,
    import: () => ipcRenderer.invoke(IPC.skillsImport) as Promise<SkillInfo | null>,
    save: (name: string, content: string) =>
      ipcRenderer.invoke(IPC.skillsSave, name, content) as Promise<SkillInfo>,
    remove: (name: string) =>
      ipcRenderer.invoke(IPC.skillsDelete, name) as Promise<void>,
    previewRun: (request) =>
      ipcRenderer.invoke(IPC.skillsPreviewRun, request) as Promise<SkillRunPreview>,
    onChanged: (listener: () => void) => subscribe(IPC.skillsChanged, listener),
  },
  memory: {
    get: () => ipcRenderer.invoke(IPC.memoryGet) as Promise<MemoryState>,
    save: (content: string) => ipcRenderer.invoke(IPC.memorySave, content) as Promise<MemoryState>,
    readWorklog: (date: string) =>
      ipcRenderer.invoke(IPC.memoryWorklogRead, date) as Promise<string>,
    saveWorklog: (date: string, content: string) =>
      ipcRenderer.invoke(IPC.memoryWorklogSave, date, content) as Promise<MemoryState>,
    generateWorklog: (date?: string) =>
      ipcRenderer.invoke(IPC.memoryWorklogGenerate, date) as Promise<MemoryState>,
  },
  logs: {
    days: () => ipcRenderer.invoke(IPC.logsDays) as Promise<LogDayInfo[]>,
    query: (query: LogQuery) => ipcRenderer.invoke(IPC.logsQuery, query) as Promise<LogPage>,
    openDir: () => ipcRenderer.invoke(IPC.logsOpenDir) as Promise<void>,
  },
  usageStats: {
    get: (workspaceId?: string) =>
      ipcRenderer.invoke(IPC.usageStatsGet, workspaceId) as Promise<TokenUsageStats>,
  },
  activity: {
    days: () => ipcRenderer.invoke(IPC.activityDays) as Promise<string[]>,
  },
  liveAssist: {
    getState: () => ipcRenderer.invoke(IPC.liveAssistGetState) as Promise<LiveAssistState>,
    start: () => ipcRenderer.invoke(IPC.liveAssistStart) as Promise<LiveAssistState>,
    stop: () => ipcRenderer.invoke(IPC.liveAssistStop) as Promise<LiveAssistState>,
    toggle: () => ipcRenderer.invoke(IPC.liveAssistToggle) as Promise<LiveAssistState>,
    selectMatch: (index: number) =>
      ipcRenderer.invoke(IPC.liveAssistSelectMatch, index) as Promise<LiveAssistState>,
    showOverlay: () => ipcRenderer.send(IPC.liveAssistShowOverlay),
    hideOverlay: () => ipcRenderer.send(IPC.liveAssistHideOverlay),
    resizeOverlay: (width: number, height: number) =>
      ipcRenderer.send(IPC.liveAssistOverlayResize, width, height),
    startRunning: () => ipcRenderer.invoke(IPC.liveAssistStartRunning) as Promise<LiveAssistState>,
    stopRunning: () => ipcRenderer.invoke(IPC.liveAssistStopRunning) as Promise<LiveAssistState>,
    toggleOverlay: () => ipcRenderer.invoke(IPC.liveAssistToggleOverlay) as Promise<LiveAssistState>,
    saveShortcut: (accelerator: string) =>
      ipcRenderer.invoke(IPC.liveAssistShortcutSave, accelerator) as Promise<LiveAssistState>,
    saveOverlayShortcut: (accelerator: string) =>
      ipcRenderer.invoke(IPC.liveAssistOverlayShortcutSave, accelerator) as Promise<LiveAssistState>,
    setEnabled: (enabled: boolean) =>
      ipcRenderer.invoke(IPC.liveAssistSetEnabled, enabled) as Promise<LiveAssistState>,
    onState: (listener: (state: LiveAssistState) => void) =>
      subscribe(IPC.liveAssistState, listener),
  },
  voice: {
    getSettings: () => ipcRenderer.invoke(IPC.voiceSettingsGet) as Promise<VoiceSettings>,
    saveSettings: (draft: VoiceSettingsDraft) =>
      ipcRenderer.invoke(IPC.voiceSettingsSave, draft) as Promise<VoiceSettings>,
    listModels: (kind: VoiceKind) =>
      ipcRenderer.invoke(IPC.voiceListModels, kind) as Promise<VoiceModelOption[]>,
    listVoices: (model: string) =>
      ipcRenderer.invoke(IPC.voiceListVoices, model) as Promise<VoiceVoiceCatalog>,
    requestMicrophone: () =>
      ipcRenderer.invoke(IPC.voiceRequestMic) as Promise<VoiceSettings>,
    getState: () => ipcRenderer.invoke(IPC.voiceGetState) as Promise<VoiceState>,
    preview: (text: string) => ipcRenderer.invoke(IPC.voicePreview, text) as Promise<void>,
    speak: (text: string) => ipcRenderer.invoke(IPC.voiceSpeak, text) as Promise<void>,
    stopSpeaking: () => ipcRenderer.send(IPC.voiceStopSpeaking),
    startListening: () => ipcRenderer.invoke(IPC.voiceStartListening) as Promise<void>,
    stopListening: () =>
      ipcRenderer.invoke(IPC.voiceStopListening) as Promise<VoiceListenResult>,
    stop: () => ipcRenderer.invoke(IPC.voiceStop) as Promise<void>,
    onState: (listener: (state: VoiceState) => void) => subscribe(IPC.voiceState, listener),
    onLevel: (listener: (level: number) => void) => subscribe(IPC.voiceLevel, listener),
  },
  workspace: {
    get: () => ipcRenderer.invoke(IPC.workspaceGet) as Promise<WorkspacesState>,
    switchTo: (id: string) =>
      ipcRenderer.invoke(IPC.workspaceSwitch, id) as Promise<WorkspacesState>,
    create: (name: string) =>
      ipcRenderer.invoke(IPC.workspaceCreate, name) as Promise<WorkspacesState>,
    rename: (id: string, name: string) =>
      ipcRenderer.invoke(IPC.workspaceRename, id, name) as Promise<WorkspacesState>,
    remove: (id: string, confirmName: string) =>
      ipcRenderer.invoke(IPC.workspaceDelete, id, confirmName) as Promise<WorkspacesState>,
    onChanged: (listener: (state: WorkspacesState) => void) =>
      subscribe(IPC.workspaceChanged, listener),
    onListChanged: (listener: (state: WorkspacesState) => void) =>
      subscribe(IPC.workspaceListChanged, listener),
    onBusy: (listener: (state: { id: string; busy: boolean }) => void) =>
      subscribe(IPC.workspaceBusy, listener),
  },
  ui: {
    get: () => ipcRenderer.invoke(IPC.uiGet) as Promise<WorkspaceUiState>,
    save: (state: WorkspaceUiState) =>
      ipcRenderer.invoke(IPC.uiSave, state) as Promise<WorkspaceUiState>,
    reportFocus: (focus: ChatFocus) => ipcRenderer.send(IPC.uiFocus, focus),
    onPanelOpen: (listener: (panel: PanelRef) => void) => subscribe(IPC.panelOpen, listener),
    onPanelClose: (listener: (panel: PanelRef) => void) => subscribe(IPC.panelClose, listener),
    onPanelFilter: (listener: (update: PanelFilterUpdate) => void) =>
      subscribe(IPC.panelFilter, listener),
  },
  update: {
    getState: () => ipcRenderer.invoke(IPC.updateGet) as Promise<UpdateState>,
    check: () => ipcRenderer.invoke(IPC.updateCheck) as Promise<UpdateState>,
    download: () => ipcRenderer.invoke(IPC.updateDownload) as Promise<UpdateState>,
    install: () => ipcRenderer.send(IPC.updateInstall),
    setAutoCheck: (enabled: boolean) =>
      ipcRenderer.invoke(IPC.updateSetAutoCheck, enabled) as Promise<UpdateState>,
    setPrerelease: (enabled: boolean) =>
      ipcRenderer.invoke(IPC.updateSetPrerelease, enabled) as Promise<UpdateState>,
    onState: (listener: (state: UpdateState) => void) =>
      subscribe(IPC.updateState, listener),
  },
};

contextBridge.exposeInMainWorld("goodjob", api);
