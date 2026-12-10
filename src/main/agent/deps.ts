import type { PanelRef, PdfExportPayload } from "@shared/types";

import type { SystemNotifyInput } from "../app/system-notify";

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
import type { ResumeStore } from "../stores/resumes";
import type { InboxStore } from "./inbox";
import type { ModelSessionStore } from "./model-fallback";
import type { WorkflowService } from "./workflow";

export interface AgentDeps {
  models: ModelsStore;
  /** 会话级生效模型（自动切换后写回，只在 main 内存里）。 */
  modelSessions: ModelSessionStore;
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
  /** 工作区诊断目录（`<workspace>/logs`）：chat.log 与浏览器 agent.log。完整运行日志在根目录 logs/。 */
  logsDir: () => string;
  /**
   * 上传目录（工作区级 `uploads/`，唯一落点）。只有一个对话入口之后，主 Agent、
   * 子 agent 与面试会话读写的都是这一份，所以不需要按会话 key 分流。
   */
  uploadDir: () => string;
  /**
   * 工作区缓存里的导出目录（`cache/exports/`）：Agent 用 `resume_pdf_export`
   * 生成的待上传简历 PDF 落在这里，上传动作只认这里的文件名。
   */
  exportsDir: () => string;
  /**
   * 把附件文件名解析成可上传的绝对路径（只认 uploads/ 与 cache/exports/）。
   * 工具层先调一次：文件名错了不该先扣掉护栏的每日额度。
   */
  resolveAttachment: (fileName: string) => string;
  /**
   * 把一份 Markdown 简历渲染成 PDF 写进指定文件（复用界面的导出路由，
   * 不弹保存对话框）。只在 main 有实现——渲染依赖 Electron 的隐藏窗口。
   */
  writeResumePdf: (payload: PdfExportPayload, targetPath: string) => Promise<void>;
  /** GoodJob agent 的子任务调度与工作流状态（单 agent 派发也走它）。 */
  workflow: WorkflowService;
  /** 子任务回执收件箱：后台派发的子 agent 跑完后写这里，等投递给主会话。 */
  inbox: InboxStore;
  /**
   * 让渲染层打开一个右栏面板（`panel_open` 工具的唯一出口）。
   * 只是广播，不改焦点：用户正在打字时不会被切走。
   */
  openPanel: (panel: PanelRef) => void;
  /** 让渲染层关掉一个右栏面板（不关当前聚焦那个）。 */
  closePanel: (panel: PanelRef) => void;
  /** 系统通知（OS 通知中心）：执行完成 / 需要审批 / 后台子任务结束。 */
  systemNotify: (input: SystemNotifyInput) => void;
}
