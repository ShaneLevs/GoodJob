import type {
  ChatFocus,
  ConversationKey,
  PanelFilterUpdate,
  PanelRef,
  PdfExportPayload,
  TaskPlan,
} from "@shared/types";
import type { UIMessage } from "ai";

import type { SystemNotifyInput } from "../app/system-notify";

import type { BrowserAutomationService } from "../browser/automation/controller";
import type { EgoRawResult } from "../browser/automation/ego";
import type { ExecuteInput } from "../browser/automation/actions";
import type { BrowserAgentSettingsStore } from "../browser/automation/settings-store";
import type { NotifyService } from "../services/notify";
import type { TaskManager } from "../services/tasks";
import type { InterviewReviewService } from "../services/interview-review";
import type { ConversationsStore } from "../stores/conversations";
import type { CompaniesStore } from "../stores/domain/companies";
import type { InterviewsStore } from "../stores/domain/interviews";
import type { CorpusStore } from "../stores/corpus";
import type { JobsStore } from "../stores/domain/jobs";
import type { JobSearchStore } from "../stores/job-search";
import type { PipelineStore } from "../stores/domain/pipeline";
import type { TodosStore } from "../stores/todos";
import type { ExportSettingsStore } from "../stores/export-settings";
import type { MemoryStore } from "../stores/memory";
import type { ModelsStore } from "../stores/models";
import type { ResumeStore } from "../stores/resumes";
import type { SkillStore } from "../stores/skills";
import type { InboxStore } from "./inbox";
import type { ModelSessionStore } from "./model-fallback";
import type { WorkflowService } from "./workflow";

/**
 * 会话级浏览器入口：Agent 只看到自己的会话 key；工作空间前缀与目录由外面补上，
 * 后台工作空间的动作不会落到当前活动空间的日志 / 附件目录里。
 */
export type SessionBrowser = Pick<
  BrowserAutomationService,
  "isEnabled" | "currentHostFor" | "endTask" | "closeTaskSpace"
> & {
  execute(input: Omit<ExecuteInput, "workspaceId">): Promise<Record<string, unknown>>;
  /** 原始脚本模式：key 由外面加上工作空间前缀，workspaceId 由外面补。 */
  runScript(input: {
    key: string;
    script: string;
    purpose?: string;
    signal?: AbortSignal;
  }): Promise<EgoRawResult>;
  /** 当前安装版本的官方指南。 */
  guide(): Promise<string>;
};

export interface AgentDeps {
  /** 本会话所属工作空间：日志 / 任务归属都用它，不跟活动指针。 */
  workspaceId: string;
  /** 工作空间的人类可读名字（改名后实时读索引，不在会话里缓存）。 */
  workspaceName: () => string;
  /** GoodJob 版本号（系统提示的「当前环境」用，来自 Electron app.getVersion）。 */
  appVersion: string;
  /** 这个会话是不是当前活动空间（run 启动瞬间被切走时要立刻转后台落盘）。 */
  isActiveWorkspace: () => boolean;
  /** 某个对话这一轮是否正在跑（history_list 的状态列用；与渲染层的状态同一口径）。 */
  isConversationRunning: (key: ConversationKey) => boolean;
  models: ModelsStore;
  /** 会话级生效模型（自动切换后写回，只在 main 内存里）。 */
  modelSessions: ModelSessionStore;
  conversations: ConversationsStore;
  resumes: ResumeStore;
  memory: MemoryStore;
  companies: CompaniesStore;
  jobs: JobsStore;
  /**
   * 删除岗位的级联入口：岗位 + 投递记录 + 定制稿 / 话术 + 绑定它的模拟面试（含对话）。
   * 工具层不直接调 jobs.remove，避免只删实体留下一地孤儿文件。
   */
  removeJob: (id: string) => void;
  /** 求职偏好（P6-C）：预筛条件与二次复核开关。 */
  jobSearch: JobSearchStore;
  pipeline: PipelineStore;
  /** 待办事项（工作空间级 todos.json）：主 Agent 有完整读写权限。 */
  todos: TodosStore;
  interviews: InterviewsStore;
  /** 面试语料库（工作空间级）：主 Agent 可直接编辑 / 批量生成，面试会话可只读查阅（corpus_list / corpus_get）并随机抽题（corpus_draw_questions）。 */
  corpus: CorpusStore;
  /** 用户 Skill 库（工作空间 skills/）：主对话 `/` 选中才可读，主 Agent 可增删改。 */
  skills: SkillStore;
  /** 独立复盘评估器：面试结束（interview_finish）后自动启动一次，不经过面试官工具面。 */
  interviewReview: InterviewReviewService;
  tasks: TaskManager;
  /** 通知服务（P3 M3）：notify / request_confirmation 两个工具的后端。 */
  notify: NotifyService;
  /**
   * 用户授权的导出目录（`~/.goodjob/exports.json`，全局）：Agent 导出只认这里，
   * 模型只能给 folderKey + 子路径 + 文件名，路径由 main 拼并校验。
   */
  exportSettings: ExportSettingsStore;
  /** 浏览器自动化（P4）：按工作空间加 key 前缀后的受控动作入口。 */
  browser: SessionBrowser;
  /** 浏览器自动化设置（P4）：启用开关与提交限速。 */
  browserSettings: BrowserAgentSettingsStore;
  /** 工作空间诊断目录（`<workspace>/logs`）：chat.log 与浏览器 agent.log。完整运行日志在根目录 logs/。 */
  logsDir: () => string;
  /**
   * 上传目录：按对话隔离（`uploads/<encodeURIComponent(key)>/`）。主 Agent、子 Agent
   * 与面试各自读当前对话的那一份；不传 key 时返回工作空间 uploads 根（兼容旧数据 / 测试）。
   */
  uploadDir: (key?: ConversationKey) => string;
  /**
   * 工作空间缓存里的导出目录（`cache/exports/`）：Agent 用 `resume_pdf_export`
   * 生成的待上传简历 PDF 落在这里，上传动作只认这里的文件名。
   */
  exportsDir: () => string;
  /**
   * 把附件文件名解析成可上传的绝对路径（只认当前对话的 uploads/ 与 cache/exports/）。
   * 工具层先调一次：文件名错了不该先扣掉护栏的每日额度。
   */
  resolveAttachment: (key: ConversationKey, fileName: string) => string;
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
   * 打开并切到该页签；是否高亮由渲染层按「有没有真的换页签」决定，不重复闪。
   */
  openPanel: (panel: PanelRef) => void;
  /** 让渲染层关掉一个右栏面板（不关当前聚焦那个）。 */
  closePanel: (panel: PanelRef) => void;
  /** 整体替换岗位 / 公司列表的筛选条件（`panel_filter` 的唯一出口）。 */
  setPanelFilter: (update: PanelFilterUpdate) => void;
  /**
   * 此刻的界面焦点快照（右栏页签 / 可见性与列表筛选）：由渲染层实时推送，
   * `panel_list` 工具按需读取；没有推送时回退到 `ui.json` + 默认筛选。
   */
  currentFocus: () => ChatFocus;
  /** 系统通知（OS 通知中心）：执行完成 / 需要审批 / 后台子任务结束。 */
  systemNotify: (input: SystemNotifyInput) => void;
  /**
   * 后台接管的 run 的进度快照：切回这个工作空间时渲染层用它续上显示。
   * 只有该工作空间是活动空间时才会真正送进渲染层。
   */
  emitChatProgress: (key: ConversationKey, message: UIMessage) => void;
  /** 任务清单（To Do 清单）写入 / 清空：推给渲染层更新输入框上方的清单面板。 */
  emitPlan: (key: ConversationKey, plan: TaskPlan | null) => void;
  /** run / 任务 / 工作流的忙碌状态变了：重算工作空间列表里的「工作中」。 */
  notifyBusy: () => void;
  /** 某条对话的 run 状态变了（开始 / 结束）：历史列表的「进行中」角标据此刷新。 */
  notifyConversationChanged: (key: ConversationKey) => void;
}
