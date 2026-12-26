import {
  IPC,
  SUBAGENT_USER_CANCELED_REASON,
  defaultPanelFilters,
  type ChatFocus,
  type ConversationKey,
  type DispatchBoardState,
  type DomainEntity,
  type InboxState,
  type WorkflowTask,
} from "@shared/types";

import type { AgentDeps, SessionBrowser } from "../agent/deps";
import { DispatchBoard } from "../agent/dispatch-board";
import { buildInboxItem, InboxStore } from "../agent/inbox";
import { ModelSessionStore } from "../agent/model-fallback";
import { AgentRuntime } from "../agent/runtime";
import { toInboxTask, WorkflowService } from "../agent/workflow";
import type { SystemNotifyInput } from "../app/system-notify";
import { exportsDir as attachmentExportsDir, resolveAttachmentFile } from "../browser/automation/attachments";
import type { BrowserAutomationService } from "../browser/automation/controller";
import type { BrowserAgentSettingsStore } from "../browser/automation/settings-store";
import { resolveExportTemplateId } from "../services/export-template";
import type { NotifyService } from "../services/notify";
import { exportPdfToFile } from "../services/pdf-export";
import { InterviewReviewService } from "../services/interview-review";
import { TaskManager } from "../services/tasks";
import { ConversationsStore } from "../stores/conversations";
import { CorpusStore } from "../stores/corpus";
import { CommuteStore } from "../stores/commute";
import { CompaniesStore } from "../stores/domain/companies";
import { InterviewsStore } from "../stores/domain/interviews";
import { JobsStore } from "../stores/domain/jobs";
import { PipelineStore } from "../stores/domain/pipeline";
import { interviewStageTodoInput, TodosStore } from "../stores/todos";
import type { ExportSettingsStore } from "../stores/export-settings";
import { MemoryStore } from "../stores/memory";
import type { ModelsStore } from "../stores/models";
import { JobSearchStore } from "../stores/job-search";
import { ResumePdfStore } from "../stores/resume-pdf";
import { ResumeStore } from "../stores/resumes";
import { SkillStore } from "../stores/skills";
import { UiStore } from "../stores/ui";
import {
  conversationUploadDir,
  migrateConversationUploads,
  removeConversationUploadDir,
} from "./uploads";
import { removeJobCascade } from "./job-removal";
import type { WorkspacePaths } from "./paths";

/** UI 事件出口：只有当前活动工作空间才应该把事件送进渲染层。 */
export type SessionSendToUi = (channel: string, payload: unknown) => void;

export interface WorkspaceSessionOptions {
  paths: WorkspacePaths;
  models: ModelsStore;
  /** 全局唯一的浏览器执行器：任务空间靠带工作空间前缀的 key 隔离。 */
  browser: BrowserAutomationService;
  browserSettings: BrowserAgentSettingsStore;
  notify: NotifyService;
  /** 用户授权的导出目录（全局设置，Agent 导出只认这里）。 */
  exportSettings: ExportSettingsStore;
  /** 当前 Markdown 主题（简历模板）：Agent 导出与手动导出共用同一套版式。 */
  markdownThemeId: () => string;
  /** 工作空间的人类可读名字（改名后实时读索引，用于 Agent 系统提示）。 */
  workspaceName: () => string;
  /** GoodJob 版本号（Agent 系统提示的「当前环境」一节）。 */
  appVersion: string;
  systemNotify: (input: SystemNotifyInput) => void;
  sendToUi: SessionSendToUi;
  /** 当前空间是不是渲染层正在看的那一个；后台空间的事件直接丢弃。 */
  isActive: () => boolean;
  /** 忙碌状态（run / 工作流 / 后台任务）变化时通知 manager。 */
  onBusyChange: () => void;
  /** 当天有改动标记：工作日志只在这天有改动时生成。 */
  activity: { touch: (workspaceId: string) => void };
}

/**
 * 一个工作空间的独立会话。
 *
 * 所有工作空间级 store / Agent 运行时 / 后台任务 / 工作流 / 收件箱都在这里各建一份，
 * 切换工作空间只改「谁是活动会话」，不会把 A 正在跑的任务切到 B 的数据上。
 * 全局设置（模型 / 语音 / 通知 / 浏览器护栏）不在这里。
 */
export class WorkspaceSession {
  readonly paths: WorkspacePaths;
  readonly conversations: ConversationsStore;
  readonly resumes: ResumeStore;
  readonly memory: MemoryStore;
  readonly ui: UiStore;
  readonly resumePdf: ResumePdfStore;
  readonly pipeline: PipelineStore;
  readonly companies: CompaniesStore;
  readonly todos: TodosStore;
  readonly jobs: JobsStore;
  readonly jobSearch: JobSearchStore;
  /** 通勤偏好（commute.json）：居住地 + 坐标 + 常用交通方式。 */
  readonly commute: CommuteStore;
  readonly interviews: InterviewsStore;
  /** 面试语料库（corpus.json）：工作空间级持久化，切空间随会话切换重载。 */
  readonly corpus: CorpusStore;
  /** 用户 Skill 库（skills/）：一个 Skill 一个文件夹，设置页 / `/` 选择框 / Agent 工具共用。 */
  readonly skills: SkillStore;
  readonly inbox: InboxStore;
  readonly modelSessions: ModelSessionStore;
  readonly interviewReview: InterviewReviewService;
  readonly tasks: TaskManager;
  readonly workflow: WorkflowService;
  readonly runtime: AgentRuntime;
  readonly dispatchSnapshot: (key: ConversationKey) => DispatchBoardState;

  private disposed = false;
  /** 渲染层推送的实时界面焦点（不落盘）；panel_list 工具按需读取。 */
  private uiFocus: ChatFocus | null = null;

  /** 渲染层推送焦点快照（界面状态变化时调用）。 */
  setUiFocus(focus: ChatFocus | null): void {
    this.uiFocus = focus;
  }

  /** 当前界面焦点：优先用渲染层推送的快照，没有时回退到 ui.json + 默认筛选。 */
  currentUiFocus(): ChatFocus {
    if (this.uiFocus !== null) return this.uiFocus;
    const ui = this.ui.get();
    return {
      active: ui.panels.find((panel) => panel.id === ui.activePanelId) ?? null,
      open: ui.panels,
      filters: defaultPanelFilters(),
      visible: ui.panelOpen,
    };
  }

  /** 乐观更新 main 侧焦点：agent 自己的面板事件立即生效，不等渲染层回推。 */
  private updateUiFocus(updater: (focus: ChatFocus) => ChatFocus): void {
    this.uiFocus = updater(this.currentUiFocus());
  }

  constructor(private readonly options: WorkspaceSessionOptions) {
    const { paths, models, browser, browserSettings, notify, systemNotify, onBusyChange } = options;
    this.paths = paths;

    const emit = (channel: string, payload: unknown): void => {
      if (this.disposed || !options.isActive()) return;
      options.sendToUi(channel, payload);
    };

    // 浏览器任务按「工作空间 + 会话 key」隔离；日志 / 截图 / 附件按本空间路径解析。
    const scopedKey = (key: string): string => `${paths.id}:${key}`;
    const uploadDirFor = (key: string): string => {
      try {
        return conversationUploadDir(paths.uploads, key);
      } catch {
        return paths.uploads;
      }
    };
    const sessionBrowser: SessionBrowser = {
      isEnabled: () => browser.isEnabled(),
      execute: (input) =>
        browser.execute({
          ...input,
          workspaceId: paths.id,
          key: scopedKey(input.key),
          uploadDir: uploadDirFor(input.key),
        }),
      runScript: (input) =>
        browser.runScript({
          ...input,
          workspaceId: paths.id,
          key: scopedKey(input.key),
          uploadDir: uploadDirFor(input.key),
        }),
      guide: () => browser.guide(),
      currentHostFor: (key) => browser.currentHostFor(scopedKey(key)),
      endTask: (key) => browser.endTask(scopedKey(key)),
      closeTaskSpace: (key) => browser.closeTaskSpace(scopedKey(key)),
    };

    this.conversations = new ConversationsStore(paths, () => this.markActivity());
    // 旧版平铺在 uploads/ 根下的文件按会话消息引用迁进各对话自己的子目录。
    migrateConversationUploads(paths.uploads, paths.conversations);
    // 归档 / 恢复 / 自动标题：列表与状态提示按工作空间过滤后刷新。
    this.conversations.onMetaChange = (event) => {
      emit(IPC.conversationsChanged, { key: event.key, workspaceId: paths.id });
    };
    this.memory = new MemoryStore(paths);
    this.ui = new UiStore(paths);
    this.resumePdf = new ResumePdfStore(paths);

    const broadcastDomain = (entity: DomainEntity): void => {
      this.markActivity();
      emit(IPC.domainChanged, { entity });
    };

    const pipeline = new PipelineStore(paths, () => this.markActivity());
    this.pipeline = pipeline;
    this.companies = new CompaniesStore(paths, () => broadcastDomain("companies"));
    this.todos = new TodosStore(paths, () => broadcastDomain("todos"));
    this.jobs = new JobsStore(
      paths,
      this.companies,
      pipeline,
      () => broadcastDomain("jobs"),
      (job, stage, occurredAt, note) => {
        // 推进到面试类阶段且时间在未来：自动生成一条待办，到点由 main 定时提醒。
        const input = interviewStageTodoInput(job, stage, occurredAt, note);
        if (input === null) return;
        const startAt = new Date(input.startAt).toISOString();
        const exists = this.todos
          .list()
          .some(
            (todo) =>
              todo.source === "job-stage" &&
              todo.jobId === job.id &&
              todo.startAt === startAt,
          );
        if (exists) return;
        this.todos.create(input);
      },
    );
    this.jobSearch = new JobSearchStore(paths);
    this.jobSearch.onChange = (prefs) => {
      this.markActivity();
      emit(IPC.jobSearchChanged, prefs);
    };
    this.commute = new CommuteStore(paths);

    this.resumes = new ResumeStore(paths, (event) => emit(IPC.resumeFileChanged, event));
    this.interviews = new InterviewsStore(
      paths,
      this.jobs,
      this.resumes,
      () => broadcastDomain("interviews"),
    );

    this.corpus = new CorpusStore(paths, () => broadcastDomain("corpus"));
    this.skills = new SkillStore(paths, () => {
      this.markActivity();
      emit(IPC.skillsChanged, { workspaceId: paths.id });
    });

    this.tasks = new TaskManager({
      workspaceId: paths.id,
      models,
      jobs: this.jobs,
      companies: this.companies,
      jobSearch: this.jobSearch,
      resumes: this.resumes,
      interviews: this.interviews,
      conversations: this.conversations,
      corpus: this.corpus,
      emit: (event) => {
        this.markActivity();
        emit(IPC.taskEvent, event);
        onBusyChange();
      },
    });

    this.inbox = new InboxStore(paths);
    this.modelSessions = new ModelSessionStore(models);
    this.interviewReview = new InterviewReviewService({
      workspaceId: paths.id,
      models,
      modelSessions: this.modelSessions,
      interviews: this.interviews,
      jobs: this.jobs,
      companies: this.companies,
      resumes: this.resumes,
      conversations: this.conversations,
    });

    let workflow: WorkflowService;
    let runtime: AgentRuntime;
    this.dispatchSnapshot = (key) => ({
      key,
      activities: workflow.activities(key),
    });
    const sendDispatch = (key: ConversationKey): void =>
      emit(IPC.dispatchEvent, this.dispatchSnapshot(key));
    const board = new DispatchBoard(sendDispatch);

    const retireDelivered = (state: InboxState): void => {
      for (const item of state.items) {
        if (item.deliveredAt === null) continue;
        if (item.activityId !== null) workflow.dropActivity(state.key, item.activityId);
      }
    };
    this.inbox.onChange = (state) => {
      emit(IPC.inboxEvent, state);
      retireDelivered(state);
      runtime.deliverPendingInbox(state.key);
    };
    const recordInbox = (event: {
      key: ConversationKey;
      activityId: string | null;
      workflowId: string | null;
      title: string;
      task: WorkflowTask;
    }): void => {
      this.inbox.add(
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
      workspaceId: paths.id,
      workspaceName: options.workspaceName,
      appVersion: options.appVersion,
      isActiveWorkspace: options.isActive,
      isConversationRunning: (key) => runtime.isRunning(key),
      models,
      modelSessions: this.modelSessions,
      conversations: this.conversations,
      resumes: this.resumes,
      memory: this.memory,
      companies: this.companies,
      jobs: this.jobs,
      removeJob: (id) => this.removeJob(id),
      jobSearch: this.jobSearch,
      pipeline,
      todos: this.todos,
      interviews: this.interviews,
      corpus: this.corpus,
      skills: this.skills,
      interviewReview: this.interviewReview,
      tasks: this.tasks,
      notify,
      exportSettings: options.exportSettings,
      browser: sessionBrowser,
      browserSettings,
      inbox: this.inbox,
      logsDir: () => paths.logs,
      uploadDir: (key) =>
        key === undefined ? paths.uploads : conversationUploadDir(paths.uploads, key),
      exportsDir: () => attachmentExportsDir(paths),
      resolveAttachment: (key, fileName) =>
        resolveAttachmentFile(
          { uploads: conversationUploadDir(paths.uploads, key), cache: paths.cache },
          fileName,
        ),
      writeResumePdf: async (payload, targetPath) => {
        // Agent 导出沿用当前工作空间的手动设置，避免「手动排成一页、Agent 又导出两页」。
        // 模板解析与手动导出共用 resolveExportTemplateId（当前 Markdown 主题）。
        const templateId = resolveExportTemplateId(
          payload.templateId,
          options.markdownThemeId(),
        );
        await exportPdfToFile(
          { ...payload, layout: payload.layout ?? this.resumePdf.get(templateId) },
          targetPath,
        );
      },
      currentFocus: () => this.currentUiFocus(),
      openPanel: (panel) => {
        this.updateUiFocus((focus) => {
          const known = focus.open.some((item) => item.id === panel.id);
          return {
            ...focus,
            open: known ? focus.open : [...focus.open, panel],
            active: panel,
          };
        });
        emit(IPC.panelOpen, panel);
      },
      closePanel: (panel) => {
        this.updateUiFocus((focus) => {
          if (focus.active?.id === panel.id) return focus;
          if (!focus.open.some((item) => item.id === panel.id)) return focus;
          return { ...focus, open: focus.open.filter((item) => item.id !== panel.id) };
        });
        emit(IPC.panelClose, panel);
      },
      setPanelFilter: (update) => {
        this.updateUiFocus((focus) => {
          const filters = focus.filters ?? defaultPanelFilters();
          return {
            ...focus,
            filters:
              update.kind === "jobs"
                ? { ...filters, jobs: update.filter }
                : { ...filters, companies: update.filter },
          };
        });
        emit(IPC.panelFilter, update);
      },
      systemNotify,
      emitChatProgress: (key, message) =>
        emit(IPC.chatProgress, {
          key,
          workspaceId: paths.id,
          running: true,
          owned: true,
          message,
        }),
      emitPlan: (key, plan) =>
        emit(IPC.chatPlan, { key, workspaceId: paths.id, plan }),
      notifyBusy: () => {
        this.markActivity();
        onBusyChange();
      },
      notifyConversationChanged: (key) => {
        emit(IPC.conversationsChanged, { key, workspaceId: paths.id });
      },
      get workflow() {
        return workflow;
      },
    };

    this.workflow = new WorkflowService(
      agentDeps,
      paths,
      (state) => {
        this.markActivity();
        emit(IPC.workflowEvent, state);
        sendDispatch(state.key);
        onBusyChange();
      },
      {
        onSubagentDone: ({ key, task }) => {
          recordInbox({ key, activityId: task.id, workflowId: null, title: task.title, task });
          const canceled = isUserCanceled(task.error);
          const failed = task.status !== "done";
          systemNotify({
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
        onTaskCanceled: ({ key, workflowId, task }) => {
          recordInbox({
            key,
            activityId: null,
            workflowId,
            title: `已终止：${task.title}`,
            task,
          });
          systemNotify({
            title: "GoodJob · 子任务已终止",
            body: clipNotification(`${task.title} 已被你手动终止。`),
          });
        },
        onWorkflowDone: ({ key, state }) => {
          this.inbox.add(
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
          systemNotify({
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
    workflow = this.workflow;
    this.runtime = new AgentRuntime(agentDeps);
    runtime = this.runtime;
  }

  /** 标记这个空间今天有真实改动（工作日志调度的门槛）。 */
  markActivity(): void {
    if (this.disposed) return;
    this.options.activity.touch(this.paths.id);
  }

  /** 渲染层离开这个空间：正在跑的 run 改由 main 接管落盘（不中断）。 */
  takeOverRunning(): void {
    this.runtime.takeOverAll();
  }

  /** 有没有正在跑的 Agent / 工作流 / 后台任务（列表里的「工作中」）。 */
  isBusy(): boolean {
    return this.runtime.hasRunning() || this.workflow.hasActive() || this.tasks.hasRunning();
  }

  /**
   * 删除岗位：岗位与投递记录之外，连带清理只属于它的派生产物——
   * 各主简历里的定制稿 / 话术（含历史快照），以及绑定它的模拟面试（含面试对话）。
   * 后台评分 / 招呼语任务同时停掉，避免删除后还往岗位里写。公司仍不级联。
   */
  removeJob(id: string): void {
    const interviewIds = this.interviews
      .list()
      .filter((interview) => interview.jobId === id)
      .map((interview) => interview.id);
    removeJobCascade(this, id);
    for (const interviewId of interviewIds) {
      removeConversationUploadDir(this.paths.uploads, `interview:${interviewId}`);
    }
    // 从岗位状态推进自动生成的待办随岗位一起删掉；用户手动建的待办保留（可能仍有其他用途）。
    for (const todo of this.todos.list()) {
      if (todo.source === "job-stage" && todo.jobId === id) this.todos.remove(todo.id);
    }
  }

  /** 停掉这个空间正在跑的 Agent / 子任务 / 后台任务（删除空间、退出应用用）。 */
  abort(): void {
    this.interviewReview.cancelAll();
    this.runtime.abortAll();
    this.tasks.stopAll();
    this.options.onBusyChange();
  }

  /** 删除空间 / 退出前的收尾：等 run 与后台任务真的停下来再动磁盘。 */
  async abortAndWait(): Promise<void> {
    this.abort();
    await Promise.all([
      this.runtime.whenIdle(),
      this.tasks.whenIdle(),
      this.interviewReview.whenIdle(),
    ]);
    // 子 agent / 工作流的收尾提交是异步的，给一点时间让最后一份写盘落完。
    await new Promise((resolve) => setTimeout(resolve, 300));
  }

  /** 标记退役：之后这个会话的异步收尾不再发事件。 */
  dispose(): void {
    this.disposed = true;
    this.interviewReview.cancelAll();
    this.resumes.dispose();
  }
}

function isUserCanceled(error: string | null): boolean {
  return error !== null && error.includes(SUBAGENT_USER_CANCELED_REASON);
}

/** 系统通知正文的单行截断：通知横幅放不下长段落。 */
function clipNotification(text: string): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > 160 ? `${single.slice(0, 160)}…` : single;
}
