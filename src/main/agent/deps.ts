import type { ConversationKey } from "@shared/types";

import type { BrowserAutomationService } from "../browser/automation/controller";
import type { BrowserAgentSettingsStore } from "../browser/automation/settings-store";
import type { NotifyService } from "../services/notify";
import type { TaskManager } from "../services/tasks";
import type { ConversationsStore } from "../stores/conversations";
import type { CompaniesStore } from "../stores/domain/companies";
import type { InterviewsStore } from "../stores/domain/interviews";
import type { JobsStore } from "../stores/domain/jobs";
import type { JobSearchStore } from "../stores/job-search";
import type { PipelineStore } from "../stores/domain/pipeline";
import type { MemoryStore } from "../stores/memory";
import type { ModelsStore } from "../stores/models";
import type { PreferencesStore } from "../stores/preferences";
import type { ResumeStore } from "../stores/resumes";
import type { InboxStore } from "./inbox";
import type { WorkflowService } from "./workflow";

export interface AgentDeps {
  models: ModelsStore;
  conversations: ConversationsStore;
  resumes: ResumeStore;
  memory: MemoryStore;
  companies: CompaniesStore;
  jobs: JobsStore;
  /** 求职偏好（P6-C）：预筛条件与二次复核开关。 */
  jobSearch: JobSearchStore;
  pipeline: PipelineStore;
  interviews: InterviewsStore;
  tasks: TaskManager;
  /** 通知服务（P3 M3）：notify / request_confirmation 两个工具的后端。 */
  notify: NotifyService;
  /** 浏览器自动化（P4）：受控动作执行 + tab 锁定 + 审计。 */
  browser: BrowserAutomationService;
  /** 浏览器自动化设置（P4）：启用开关与提交限速。 */
  browserSettings: BrowserAgentSettingsStore;
  /** 诊断日志目录（`<workspace>/logs`）：每次 run 的收发痕迹写 chat.log。 */
  logsDir: () => string;
  /** 会话对应的上传目录（按 key 落到各自模块的 upload/，见 workspace/uploads.ts）。 */
  uploadDir: (key: ConversationKey) => string;
  /** GoodJob agent 的子任务调度与工作流状态（单 agent 派发也走它）。 */
  workflow: WorkflowService;
  /** 子任务回执收件箱：后台派发的子 agent 跑完后写这里，等投递给主会话。 */
  inbox: InboxStore;
  /** 机器级偏好（子任务是否自动续跑）。 */
  preferences: PreferencesStore;
}
