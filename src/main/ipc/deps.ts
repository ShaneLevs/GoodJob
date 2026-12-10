import type { BrowserWindow } from "electron";

import type { ConversationKey, DispatchBoardState } from "@shared/types";

import type { AgentRuntime } from "../agent/runtime";
import type { InboxStore } from "../agent/inbox";
import type { ModelSessionStore } from "../agent/model-fallback";
import type { WorkflowService } from "../agent/workflow";
import type { BrowserAutomationService } from "../browser/automation/controller";
import type { BrowserAgentSettingsStore } from "../browser/automation/settings-store";
import type { NotifyService } from "../services/notify";
import type { TaskManager } from "../services/tasks";
import type { VoiceService } from "../services/voice";
import type { WorklogService } from "../services/worklog";
import type { UpdateService } from "../services/updater";
import type { ConversationsStore } from "../stores/conversations";
import type { CompaniesStore } from "../stores/domain/companies";
import type { InterviewsStore } from "../stores/domain/interviews";
import type { JobsStore } from "../stores/domain/jobs";
import type { JobSearchStore } from "../stores/job-search";
import type { PipelineStore } from "../stores/domain/pipeline";
import type { MemoryStore } from "../stores/memory";
import type { ModelsStore } from "../stores/models";
import type { NotifyStore } from "../stores/notify";
import type { PreferencesStore } from "../stores/preferences";
import type { ResumeStore } from "../stores/resumes";
import type { UiStore } from "../stores/ui";
import type { VoiceSettingsStore } from "../stores/voice";
import type { WorkspacesStore } from "../stores/workspaces";
import type { RootPaths } from "../workspace/paths";

export type SendToUi = (channel: string, payload: unknown) => void;

export interface IpcDeps {
  getWindow: () => BrowserWindow | null;
  /** 根目录路径表（设置 / 缓存 / 日志）。 */
  root: RootPaths;
  runtime: AgentRuntime;
  workflow: WorkflowService;
  /** 子任务回执（后台派发的子 agent 结果）。 */
  inbox: InboxStore;
  /** 派发活动快照（对话顶部活动条）：活动 + 收件箱回执一次取齐。 */
  dispatchSnapshot: (key: ConversationKey) => DispatchBoardState;
  conversations: ConversationsStore;
  resumes: ResumeStore;
  memory: MemoryStore;
  models: ModelsStore;
  /** 会话级生效模型：删除对话 / 切工作区 / 手动选模型时清空。 */
  modelSessions: ModelSessionStore;
  preferences: PreferencesStore;
  workspaces: WorkspacesStore;
  companies: CompaniesStore;
  jobs: JobsStore;
  /** 求职偏好（P6-C）：工作区级 job-search.json。 */
  jobSearch: JobSearchStore;
  pipeline: PipelineStore;
  interviews: InterviewsStore;
  tasks: TaskManager;
  notify: NotifyService;
  /** 每日工作日志调度（右栏「记忆」页签的手动生成也走它）。 */ 
  worklog: WorklogService;
  notifyStore: NotifyStore;
  /** 语音模型设置与语音会话（TTS / ASR，原生 AOQ 引擎只在 main）。 */
  voice: VoiceService;
  voiceSettings: VoiceSettingsStore;
  /** 浏览器自动化（P4）：审计日志 / 中止 / 重放 + 设置读写。 */
  browser: BrowserAutomationService;
  browserSettings: BrowserAgentSettingsStore;
  /** 右栏页签 / 宽度 / 开合（工作区级 `ui.json`）。 */
  ui: UiStore;
  updates: UpdateService;
  appInfo: () => { platform: string; version: string; dataDir: string; workspaceDir: string };
}
