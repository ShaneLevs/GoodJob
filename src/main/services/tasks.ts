import { randomUUID } from "node:crypto";

import {
  ToolLoopAgent,
  generateText,
  NoObjectGeneratedError,
  Output,
  ToolChoiceViolationError,
  tool,
  type LanguageModel,
} from "ai";
import { z } from "zod";

import type {
  ConversationKey,
  JobMatchDimension,
  TaskEvent,
  TaskRunOptions,
  TaskState,
  TaskType,
} from "@shared/types";

import { createLanguageModel, requireModelChain } from "../agent/model-provider";
import {
  RESUME_REVIEW_DIMENSIONS,
  RESUME_REVIEW_RUBRIC,
  RESUME_REVIEW_TOTAL_SCORE,
  resumeReviewDimensionPromptLine,
  type ResumeReviewDimensionKey,
} from "../agent/skills/resume-review";
import type { ConversationsStore } from "../stores/conversations";
import type { CorpusStore } from "../stores/corpus";
import type { CompaniesStore } from "../stores/domain/companies";
import type { InterviewsStore } from "../stores/domain/interviews";
import type { JobsStore } from "../stores/domain/jobs";
import { resolveFilters, type JobSearchStore } from "../stores/job-search";
import type { ModelsStore, ResolvedModel } from "../stores/models";
import type { ResumeStore } from "../stores/resumes";
import { classifyScoringError, describeScoringFailure } from "./scoring/errors";
import { log, withLogWorkspace } from "../logging/service";
import { mergeReviewOutputs, shouldSecondReview } from "./scoring/merge";
import { prefilter, prefilterInput, prefilterSkip } from "./scoring/prefilter";
import {
  buildMatchReport,
  MATCH_REPORT_TOOL,
  matchPrompt,
  matchReportIssues,
  reportSchema,
  reviewPrompt,
  type ReportOutput,
} from "./scoring/rules";
import { salaryFitPromptSection } from "./scoring/salary-fit";
import {
  greetingPrompt,
  greetingSchema,
  GREETING_DUPLICATE_WINDOW,
  normalizeGreeting,
} from "./scoring/greeting";
import {
  normalizeSelfIntro,
  selfIntroPrompt,
  selfIntroSchema,
} from "./scoring/self-intro";
import {
  buildCorpusImportPrompt,
  buildCorpusOptimizePrompt,
  buildRoundsFallback,
  corpusImportSchema,
  corpusOptimizeSchema,
  describeCorpusFailure,
  extractCorpusTranscript,
  normalizeImportItems,
  normalizeOptimizeDirection,
  selectOptimizeContext,
} from "./corpus";

/**
 * 后台任务管理器（P2）：技能双入口（表格按钮 / 会话内工具）最终都调 `run(type, target)`。
 * 任务在 main 侧直接跑 Agent 环节（generateText + 结构化输出），不经过对话流，
 * 状态变化通过 `task:event` 推给渲染层；注册表只在内存里——应用退出即停、
 * 不做断点续跑（结果已落库：匹配度报告写回岗位，完整性报告落 resumes/<id>/reports/）。
 *
 * 岗位匹配度的评分规则（五维上限 / 封顶 / 提示词 / 报告组装）在 `scoring/rules.ts`：
 * 那份要能在冒烟里脱离 Electron 单测。预筛、二次复核与失败分级同目录。
 */

export interface TaskDeps {
  /** 任务所属工作空间：后台任务日志按它归档。 */
  workspaceId: string;
  models: ModelsStore;
  jobs: JobsStore;
  companies: CompaniesStore;
  /** 求职偏好（P6-C）：预筛条件与二次复核开关。 */
  jobSearch: JobSearchStore;
  resumes: ResumeStore;
  /** 模拟面试记录：整理任务读取面试状态与结构化轮次。 */
  interviews: InterviewsStore;
  /** 滚动会话：整理任务以 interview:<id> 的对话原文为回答最高权威。 */
  conversations: ConversationsStore;
  /** 面试语料库：整理写入与回答优化建议落点。 */
  corpus: CorpusStore;
  /** 状态变化的广播出口（IPC 层接 task:event）。 */
  emit: (event: TaskEvent) => void;
}


const integrityDimensionItemSchema = z.object({
  score: z.number().min(0),
  comment: z.string(),
});

/** 维度 key 与满分由 resume-review 的 rubric.ts 统一声明，任务与技能文本不会两套漂移。 */
const integrityDimensionShape = Object.fromEntries(
  RESUME_REVIEW_DIMENSIONS.map((spec) => [spec.key, integrityDimensionItemSchema] as const),
) as Record<ResumeReviewDimensionKey, typeof integrityDimensionItemSchema>;

/** 完整性报告改成整页 HTML：分数仍单独留字段，七维分供求职面板雷达图使用。 */
const integrityReportSchema = z.object({
  score: z.number().min(0).max(RESUME_REVIEW_TOTAL_SCORE),
  html: z.string().min(1),
  dimensions: z.object(integrityDimensionShape),
});

type IntegrityReportInput = z.infer<typeof integrityReportSchema>;
type NormalizedIntegrityReport = {
  score: number;
  html: string;
  dimensions: JobMatchDimension[];
};

/** 结构化输出的重试预算：截断时放宽到这个上限（P6-D 的「输出被截断」分支）。 */
const MAX_OUTPUT_TOKENS_CEILING = 65_536;

/**
 * 岗位评分工具循环：首次调用 + 最多两次根据工具错误自我纠正。
 * 每次工具调用失败都会作为 tool-error / ok=false 回到模型上下文里，由模型修正后重提。
 */
const MATCH_REPORT_MAX_STEPS = 3;

/** 完整性评估 Agent：读简历 + 提交工具自纠，最多步数。 */
const INTEGRITY_AGENT_MAX_STEPS = 4;
/** 完整性评估的结构化提交工具名（服务内部工具，不挂到主 Agent / 子 Agent 工具面）。 */
const INTEGRITY_SUBMIT_TOOL = "submit_integrity_report";

type MatchReportPromptResult =
  | { kind: "report"; output: ReportOutput }
  | { kind: "fallback"; text: string; reason: string };

type MatchReportPromptInput = {
  model: LanguageModel;
  signal: AbortSignal;
  prompt: string;
  maxOutputTokens: number;
  resumeSource: "main" | "tailored";
};

/** 工具参数 / 模型原始输出 → 纯文本兜底展示（对象做缩进，方便直接阅读）。 */
function formatRawAttempt(input: unknown): string {
  if (typeof input === "string") return input.trim();
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}

/** 强制工具调用被模型无视时，从响应内容里捞回它实际写的文本。 */
function toolChoiceViolationText(error: ToolChoiceViolationError): string {
  const texts: string[] = [];
  for (const part of error.content) {
    if (part.type === "text") texts.push(part.text);
  }
  return texts.join("\n").trim();
}

export class TaskManager {
  private readonly registry = new Map<string, TaskState>();
  private readonly controllers = new Map<string, AbortController>();

  constructor(private readonly deps: TaskDeps) {}

  /** 新任务排前面；渲染层拿去渲染「任务」角标与重跑入口。 */
  list(): TaskState[] {
    return [...this.registry.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  /**
   * 等待指定任务结束（完成或失败）。
   *
   * 会话内的 resume_integrity_check 需要等评测写完报告后当场做诊断；任务仍走
   * 后台通道（进度 / 任务角标照常），这里只负责等它收尾。调用方中止（用户停止本轮）
   * 只结束等待，不取消后台任务——任务自己会把报告写完。
   */
  async wait(id: string, options: { signal?: AbortSignal } = {}): Promise<TaskState> {
    const task = this.registry.get(id);
    if (task === undefined) throw new Error(`任务不存在：${id}`);
    while (task.status === "running") {
      if (options.signal?.aborted === true) throw new Error("已中止等待简历评测。");
      if (!this.registry.has(id)) throw new Error("简历评测已被取消或工作空间已关闭。");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return task;
  }

  /** 有没有正在跑的后台任务。 */
  hasRunning(): boolean {
    for (const task of this.registry.values()) {
      if (task.status === "running") return true;
    }
    return false;
  }

  /** 同 type 同 target 的最近一条（含已结束的），供会话工具返回「结果摘要」。 */
  latest(type: TaskType, target: string): TaskState | null {
    let latestTask: TaskState | null = null;
    for (const task of this.registry.values()) {
      if (task.type !== type || task.target !== target) continue;
      if (latestTask === null || task.createdAt > latestTask.createdAt) latestTask = task;
    }
    return latestTask;
  }

  /**
   * 发起一个任务：校验 target、去重（同 type 同 target 运行中 → 抛错提示）、
   * 解析模型（未配置 → 抛 llm_not_configured 引导去设置，不伪造），然后立刻返回，
   * 执行在后台继续。
   */
  async run(type: TaskType, target: string, options: TaskRunOptions = {}): Promise<TaskState> {
    const trimmed = target.trim();
    if (trimmed === "") throw new Error("任务目标不能为空。");
    this.validateTarget(type, trimmed);

    // 已人工确认的自我介绍：在任务建立、消耗模型额度之前就拒绝（写回前还会再查一次磁盘最新状态）。
    if (type === "job-self-intro") {
      const locked = this.deps.jobs.get(trimmed)?.selfIntro ?? null;
      if (locked !== null && locked.confirmedAt !== null) {
        throw new Error("这个岗位的自我介绍已经人工确认过，不会被重新生成覆盖；要改请直接编辑。");
      }
    }

    for (const task of this.registry.values()) {
      if (task.type === type && task.target === trimmed && task.status === "running") {
        throw new Error("这个任务已经在运行中了，请等它完成（进度会显示在顶栏任务角标）。");
      }
    }

    // 模型检查放在发起前：未配置就把错误直接带回调用方（按钮 / 工具），不去伪造结果。
    // 后台任务与子 Agent 共用「子 Agent 默认模型」起点（没配就跟随对话默认），
    // 不受对话里手动切换模型的影响；单候选，不参与子 Agent 的自动回退切换。
    const chain = await requireModelChain(
      this.deps.models,
      await this.deps.models.resolveSubagentChain(),
    );
    const resolved = chain[0]!;

    const now = new Date().toISOString();
    const acceptsDirection =
      type === "corpus-optimize-answer" || type === "job-greeting" || type === "job-self-intro";
    const direction = acceptsDirection ? normalizeOptimizeDirection(options.direction) : "";
    const task: TaskState = {
      id: `task_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
      type,
      target: trimmed,
      status: "running",
      progress: "正在准备材料…",
      error: null,
      result: null,
      ...(direction === "" ? {} : { direction }),
      createdAt: now,
      updatedAt: now,
    };
    this.registry.set(task.id, task);
    this.deps.emit({ type: "start", task });
    const force = options.force === true && type === "job-match";
    log("task", "task:start", {
      trace: task.id,
      type: task.type,
      target: task.target,
      force: force || undefined,
    });

    const controller = new AbortController();
    this.controllers.set(task.id, controller);
    void withLogWorkspace(this.deps.workspaceId, () =>
      this.execute(task, resolved, controller, force, direction),
    );

    return task;
  }

  /** 重跑一个已结束的任务：新建一条（新 id），旧记录留在注册表里。 */
  async rerun(taskId: string, options: TaskRunOptions = {}): Promise<TaskState> {
    const previous = this.registry.get(taskId);
    if (previous === undefined) throw new Error(`任务不存在：${taskId}`);
    if (previous.status === "running") throw new Error("这个任务还在运行中，等它完成后再重跑。");
    const nextOptions: TaskRunOptions = { ...options };
    if (nextOptions.direction === undefined && previous.direction !== undefined) {
      nextOptions.direction = previous.direction;
    }
    return this.run(previous.type, previous.target, nextOptions);
  }

  /** 删除工作空间前等任务收尾（最多等 timeoutMs），避免尾写重建目录。 */
  async whenIdle(timeoutMs = 3_000): Promise<void> {
    const started = Date.now();
    while (this.hasRunning() && Date.now() - started < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  /** 应用退出 / 删除工作空间时调用：停掉所有运行中的任务并清空注册表（结果都在实体里）。 */
  stopAll(): void {
    for (const controller of this.controllers.values()) controller.abort();
    this.controllers.clear();
    this.registry.clear();
  }

  /** 岗位被删除时停掉它的后台任务（匹配度 / 招呼语），避免任务尾写落到已删的岗位上。 */
  cancelForTarget(target: string): void {
    for (const task of this.registry.values()) {
      if (task.target !== target || task.status !== "running") continue;
      this.controllers.get(task.id)?.abort();
    }
  }

  private validateTarget(type: TaskType, target: string): void {
    if (type === "job-match" || type === "job-greeting" || type === "job-self-intro") {
      if (this.deps.jobs.get(target) === null) {
        throw new Error(`岗位不存在：${target}（可用 job_list 或岗位表查 id）`);
      }
      return;
    }
    if (type === "corpus-import-interview") {
      const interview = this.deps.interviews.get(target);
      if (interview === null) throw new Error("面试不存在或已被删除，无法整理到面试语料库。");
      if (interview.status !== "finished") {
        throw new Error("这场面试还没结束，结束后再整理到面试语料库。");
      }
      if (this.deps.corpus.isInterviewImported(target)) {
        throw new Error("这场面试已经整理过了，不能重复整理到语料库。");
      }
      return;
    }
    if (type === "corpus-optimize-answer") {
      const item = this.deps.corpus.get(target);
      if (item === null) throw new Error("语料卡片不存在或已被删除，无法优化回答。");
      if (item.suggestion !== null) {
        throw new Error("这张卡片已有一条待确认的优化建议，先查看并处理后再重新优化。");
      }
      return;
    }
    if (!this.deps.resumes.list().items.some((item) => item.id === target)) {
      throw new Error(`简历不存在：${target}`);
    }
  }

  private async execute(
    task: TaskState,
    resolved: ResolvedModel,
    controller: AbortController,
    force: boolean,
    direction: string,
  ): Promise<void> {
    try {
      const model = createLanguageModel(resolved, {
        source: "task",
        trace: task.id,
        fields: { type: task.type, target: task.target },
      });
      const result =
        task.type === "job-match"
          ? await this.runJobMatch(task, model, resolved, controller.signal, force)
          : task.type === "job-greeting"
            ? await this.runGreeting(task, model, controller.signal, direction)
            : task.type === "job-self-intro"
              ? await this.runSelfIntro(task, model, controller.signal, direction)
              : task.type === "corpus-import-interview"
                ? await this.runCorpusImport(task, model, controller.signal)
                : task.type === "corpus-optimize-answer"
                  ? await this.runCorpusOptimize(task, model, resolved, controller.signal, direction)
                  : await this.runIntegrity(task, model, controller.signal);
      this.finish(task, { status: "done", progress: null, result });
    } catch (error) {
      const isCorpus = task.type === "corpus-import-interview" || task.type === "corpus-optimize-answer";
      this.finish(task, {
        status: "failed",
        progress: null,
        error: controller.signal.aborted
          ? isCorpus
            ? "已取消：关联的面试或语料卡片已被删除，或任务被停止，没有写入任何内容。"
            : "已停止（应用退出、删除工作空间或移除关联岗位）。"
          : task.type === "corpus-import-interview"
            ? describeCorpusFailure(error, "整理")
            : task.type === "corpus-optimize-answer"
              ? describeCorpusFailure(error, "优化回答")
              : task.type === "job-greeting" || task.type === "job-self-intro"
                ? describeError(error)
                : describeScoringFailure(error),
      });
    } finally {
      this.controllers.delete(task.id);
    }
  }

  /**
   * 简历评估（JD 匹配度）：材料优先用该岗位的定制稿，没有再用当前主简历。
   *
   * 顺序（P6-C / P6-D）：
   * 1. 读偏好 → 硬筛。不通过就写 `prefilterSkip` 并**不调模型**，任务算完成
   *    （这不是失败：用户设的规则生效了）；`force=true` 时跳过这一步直接调模型；
   * 2. 薪资由程序算好注入提示词，`practicalFit` 不再靠模型做区间算术；
   * 3. 首次评分落 68–79 且开了二次复核时，再评一次并合并（总和守恒）。
   *
   * `prefilterSkip` 只在成功写回匹配度报告时随 `setMatchReport` 一起清空；评估失败、中止或缺
   * 简历 / JD 时原样保留，强制重跑失败后仍能一键重试，普通评估失败也不会抹掉上次的跳过原因。
   */
  private async runJobMatch(
    task: TaskState,
    model: LanguageModel,
    resolved: ResolvedModel,
    signal: AbortSignal,
    force: boolean,
  ): Promise<string> {
    this.patch(task, { progress: force ? "正在强制评估（忽略硬筛条件）…" : "正在读取岗位与简历…" });
    const job = this.deps.jobs.get(task.target);
    if (job === null) throw new Error(`岗位不存在：${task.target}`);

    const preferences = this.deps.jobSearch.get();
    // 按岗位 Base 地解析出实际生效的偏好（城市方案覆盖默认方案）。
    const filters = resolveFilters(preferences, job.baseLocation);
    if (!force) {
      // 企业侧的条件要看公司档案：名称（屏蔽公司）、规模、劳动争议记录。
      const company = job.companyId === null ? null : this.deps.companies.get(job.companyId);
      const companyFacts =
        company === null
          ? null
          : {
              name: company.name,
              scale: company.scale,
              laborDisputeCount: company.legal.laborDisputeCount,
            };
      const decision = prefilter(prefilterInput(job, companyFacts), filters);
      if (!decision.pass) {
        const reason = decision.reason ?? "预筛未通过";
        this.patch(task, { progress: "预筛未通过，已跳过模型评估…" });
        this.deps.jobs.setPrefilterSkip(job.id, prefilterSkip(decision));
        return `已跳过：${reason}（求职偏好里的硬筛条件，可在左栏「求职偏好」页里调整）`;
      }
    }
    // 跳过标记不在这里提前清：只有真正生成并写回匹配度报告才算评估成功，
    // jobs.setMatchReport 会在同一次落盘里清掉旧标记。普通评估过了硬筛但随后缺简历 / JD、
    // 模型失败、超时或中止，以及强制评估失败时，都保留原来的跳过标记与原因，按钮仍是
    // 「强制重跑」，用户可以直接一键重试。

    const tailored = this.deps.resumes.readTailored(job.id);
    const resumeText = tailored ?? this.deps.resumes.readBaseline()?.content ?? "";
    if (resumeText.trim() === "") throw new Error("简历还是空的，先在简历页写一份再评估。");
    if (job.jd.trim() === "") throw new Error("这个岗位还没有填 JD，先在岗位表里补上再评估。");

    const resumeLabel = tailored === null ? "主简历" : "该岗位的定制简历";
    const resumeSource = tailored === null ? ("main" as const) : ("tailored" as const);
    const facts = [salaryFitPromptSection(job.salaryBand, filters.job.salary)];

    this.patch(task, { progress: "正在逐项核对 JD 与简历证据…" });
    const first = await this.generateMatchReportFromPrompt({
      model,
      signal,
      prompt: matchPrompt(job, resumeText, resumeLabel, facts),
      maxOutputTokens: resolved.maxOutputTokens,
      resumeSource,
    });
    if (first.kind === "fallback") {
      this.patch(task, { progress: "正在保存纯文本评估结果…" });
      this.deps.jobs.setMatchFallback(job.id, {
        text: first.text,
        evaluatedAt: new Date().toISOString(),
        resumeSource,
        reason: first.reason,
      });
      return `未生成匹配度分数：${first.reason}。已按纯文本保存模型输出，可在岗位详情点「文本报告」查看；也可以重新评估。`;
    }

    const firstReport = buildMatchReport(first.output, resumeSource);
    let output = first.output;
    let reviewed = false;
    /** 复核失败的说明（保留首次结果时追加到回执，不留「静默未复核」）。 */
    let reviewNote = "";

    if (
      shouldSecondReview(
        preferences.scoring.secondReview,
        firstReport.trace.finalScore,
      )
    ) {
      this.patch(task, { progress: "临界分，正在二次复核…" });
      try {
        const second = await this.generateMatchReportFromPrompt({
          model,
          signal,
          prompt: reviewPrompt(job, resumeText, resumeLabel, facts),
          maxOutputTokens: resolved.maxOutputTokens,
          resumeSource,
        });
        if (second.kind === "report") {
          output = mergeReviewOutputs(first.output, second.output);
          reviewed = true;
        } else {
          reviewNote = `（二次复核未完成：${second.reason}）`;
        }
      } catch (error) {
        // 复核失败不毁掉首次结果：保留分数，把复核没做完的原因写进进度，最后在结果里说明。
        if (signal.aborted) throw error;
        reviewNote = `（二次复核未完成：${classifyScoringError(error).hint || "未知错误"}）`;
      }
    }

    const report = buildMatchReport(output, resumeSource, Date.now(), reviewed);
    this.patch(task, { progress: "正在写回匹配度报告…" });
    // setMatchReport 同步清空 prefilterSkip：报告成功写回才离开跳过态；失败不会走到这里。
    this.deps.jobs.setMatchReport(job.id, {
      score: report.trace.finalScore,
      dimensions: report.dimensions,
      conclusion: report.conclusion,
      evaluatedAt: report.trace.evaluatedAt,
      trace: report.trace,
    });
    const capped =
      report.trace.rawScore === report.trace.finalScore
        ? ""
        : `（原始 ${report.trace.rawScore}/100，因硬缺口封顶为 ${report.trace.finalScore}/100）`;
    return `匹配度 ${report.trace.finalScore}/100${capped}：${report.conclusion}${reviewNote}`;
  }

  /**
   * 岗位匹配度的模型调用：模型必须通过 `submit_match_report` 工具提交结果，
   * 工具侧校验结构与数据完整性，校验错误会回传给模型让它自己修正（最多 3 步）。
   *
   * - 工具通过校验：返回结构化 `output` 供 `buildMatchReport` 落库；
   * - 输出被截断（finishReason=length）：把输出上限翻倍再跑一次；
   * - 多次仍未通过 / 模型无视工具返回文本：不再让任务失败，收集最后尝试的原始内容
   *   作为 `fallback` 纯文本，由调用方写进岗位的 `matchFallback` 供用户查看（不伪造分数）。
   * - 网络 / 鉴权 / 中止等非结构问题照旧抛给任务失败分类处理。
   */
  private async generateMatchReportFromPrompt(
    input: MatchReportPromptInput,
  ): Promise<MatchReportPromptResult> {
    const first = await this.runMatchReportTool(input);
    if (first.kind === "report") return first;
    if (!first.truncated) {
      return { kind: "fallback", text: first.text, reason: first.reason };
    }

    // 截断：放宽输出上限重试一次（不把已经很大的上限再压小）。
    const retryMax =
      input.maxOutputTokens >= MAX_OUTPUT_TOKENS_CEILING
        ? input.maxOutputTokens
        : Math.min(MAX_OUTPUT_TOKENS_CEILING, input.maxOutputTokens * 2);
    const retry = await this.runMatchReportTool({
      ...input,
      maxOutputTokens: retryMax,
    });
    if (retry.kind === "report") return retry;
    const text = retry.kind === "fallback" && retry.text !== "" ? retry.text : first.text;
    return {
      kind: "fallback",
      text,
      reason: retry.kind === "fallback" ? retry.reason : "模型输出多次被截断",
    };
  }

  /** 跑一次「工具循环」：强制模型调用 submit_match_report，并捕获首个通过校验的结果。 */
  private async runMatchReportTool(
    input: MatchReportPromptInput,
  ): Promise<
    | { kind: "report"; output: ReportOutput }
    | { kind: "fallback"; text: string; reason: string; truncated: boolean }
  > {
    const state: {
      accepted: ReportOutput | null;
      lastAttempt: string;
      lastReason: string;
    } = { accepted: null, lastAttempt: "", lastReason: "" };

    const submitTool = tool({
      description:
        "提交岗位匹配度评估的结构化结果。工具会校验五维结构、字段完整性与分数上限；返回 ok=false 时按 errors 修正后再次调用本工具。",
      inputSchema: reportSchema,
      execute: async (report) => {
        state.lastAttempt = formatRawAttempt(report);
        const issues = matchReportIssues(report);
        if (issues.length > 0) {
          state.lastReason = `工具校验未通过：${issues.join("；")}`;
          return {
            ok: false,
            errors: issues,
            message: `未通过结构与完整性校验，请按 errors 修正后再次调用 ${MATCH_REPORT_TOOL}。`,
          };
        }
        state.accepted = report;
        return { ok: true, message: "已通过结构与数据完整性校验，不要重复提交。" };
      },
    });

    try {
      const result = await generateText({
        model: input.model,
        tools: { [MATCH_REPORT_TOOL]: submitTool },
        toolChoice: { type: "tool", toolName: MATCH_REPORT_TOOL },
        stopWhen: ({ steps }) => state.accepted !== null || steps.length >= MATCH_REPORT_MAX_STEPS,
        abortSignal: input.signal,
        maxRetries: 2,
        maxOutputTokens: input.maxOutputTokens,
        prompt: input.prompt,
      });

      if (state.accepted !== null) {
        return { kind: "report", output: state.accepted };
      }

      // 没拿到通过校验的结果：收集最后一次工具调用尝试（含 schema 不合法被 SDK 判为
      // invalid 的 dynamic tool call）或模型普通文本，作为纯文本兜底。
      let dynamicAttempt = "";
      for (const step of result.steps) {
        for (const call of step.dynamicToolCalls) {
          if (call.toolName !== MATCH_REPORT_TOOL) continue;
          const candidate = formatRawAttempt(call.input);
          if (candidate !== "") dynamicAttempt = candidate;
        }
      }
      const fallbackText = dynamicAttempt || state.lastAttempt || result.text.trim();
      const lastStepFinish = result.steps.at(-1)?.finishReason ?? result.finishReason;
      const truncated = lastStepFinish === "length";
      const reason =
        state.lastReason !== ""
          ? state.lastReason
          : truncated
            ? "模型输出被截断"
            : "模型连续多次未通过评分工具的结构与完整性校验";
      return {
        kind: "fallback",
        text: fallbackText,
        reason: reason.slice(0, 300),
        truncated,
      };
    } catch (error) {
      if (input.signal.aborted) throw error;
      if (ToolChoiceViolationError.isInstance(error)) {
        const text = toolChoiceViolationText(error);
        return {
          kind: "fallback",
          text,
          reason:
            error.finishReason === "length"
              ? "模型输出被截断，没有完成任务工具调用"
              : "模型没有按要求调用评分工具",
          truncated: error.finishReason === "length",
        };
      }
      if (NoObjectGeneratedError.isInstance(error) && error.finishReason !== "length") {
        return {
          kind: "fallback",
          text: error.text ?? "",
          reason: "模型输出无法解析",
          truncated: false,
        };
      }
      throw error;
    }
  }

  /**
   * 招呼语生成（P6-E）：只出草稿，不发送。
   *
   * 已人工确认的正文不会被覆盖（BossHunter `docs/greeting-review.md` 的状态规则）：
   * 这里在写回前再查一次，避免「生成期间用户刚确认了另一版」被覆盖。
   */
  private async runGreeting(
    task: TaskState,
    model: LanguageModel,
    signal: AbortSignal,
    direction: string,
  ): Promise<string> {
    this.patch(task, { progress: "正在读取岗位与简历…" });
    const job = this.deps.jobs.get(task.target);
    if (job === null) throw new Error(`岗位不存在：${task.target}`);
    if (job.greeting !== null && job.greeting.confirmedAt !== null) {
      throw new Error("这个岗位的招呼语已经人工确认过，不会被重新生成覆盖；要改请直接编辑。");
    }

    const resumeText = this.deps.resumes.readBaseline()?.content ?? "";
    if (resumeText.trim() === "") throw new Error("简历还是空的，先写一份再生成招呼语。");
    const companyName = job.companyId === null ? null : this.deps.companies.get(job.companyId)?.name ?? "";
    const preferences = this.deps.jobSearch.get();
    // 关键词也可能按城市不同（例如杭州关注支付、南昌关注 ERP）。
    const keywords = resolveFilters(preferences, job.baseLocation).job.keywords;

    this.patch(task, { progress: direction === "" ? "正在起草招呼语…" : "正在按你的要求起草招呼语…" });
    const { output } = await generateText({
      model,
      output: Output.object({ schema: greetingSchema }),
      abortSignal: signal,
      maxRetries: 2,
      prompt: greetingPrompt({
        job,
        companyName: companyName ?? "",
        resumeText,
        recentOpeners: this.deps.jobs.recentGreetingOpeners(GREETING_DUPLICATE_WINDOW),
        keywords,
        requirements: direction,
      }),
    });

    const text = output.text.trim();
    if (text === "") throw new Error("模型没有返回招呼语正文，请重试。");

    // 生成期间用户可能刚确认过：写回前以磁盘上的最新状态为准。
    const latest = this.deps.jobs.get(task.target);
    if (latest !== null && latest.greeting !== null && latest.greeting.confirmedAt !== null) {
      throw new Error("生成期间这条招呼语被人工确认了，已放弃覆盖。");
    }

    const greeting = normalizeGreeting(
      text,
      "ai",
      false,
      this.deps.jobs.recentGreetingOpeners(GREETING_DUPLICATE_WINDOW),
    );
    this.deps.jobs.setGreeting(task.target, greeting);

    const notes = greeting.styleNotes.length === 0 ? "" : `；提醒：${greeting.styleNotes.join("；")}`;
    return `招呼语已生成（${greeting.text.length} 字）${notes}。在岗位详情的「投递文案 → 招呼语」里确认后再发送。`;
  }

  /**
   * 自我介绍生成（2026-12-17）：独立任务类型 job-self-intro，独立模型调用与去重，只出草稿不发送。
   *
   * 与招呼语同一套锁定与写回规则：
   * - 已人工确认的自我介绍在 run() 开始前已拒绝（这里再查一次以防并发）；
   * - 生成期间被人工确认、被删除或已出现新草稿时以磁盘最新状态为准，放弃覆盖；
   * - 模型失败 / 空正文 / 简历为空都不改旧稿、不清空旧稿；
   * - 与 job-greeting 是不同的 type：同岗位可同时跑，不会互相阻塞。
   */
  private async runSelfIntro(
    task: TaskState,
    model: LanguageModel,
    signal: AbortSignal,
    direction: string,
  ): Promise<string> {
    this.patch(task, { progress: "正在读取岗位与简历…" });
    const job = this.deps.jobs.get(task.target);
    if (job === null) throw new Error(`岗位不存在：${task.target}`);
    if (job.selfIntro !== null && job.selfIntro.confirmedAt !== null) {
      throw new Error("这个岗位的自我介绍已经人工确认过，不会被重新生成覆盖；要改请直接编辑。");
    }

    const resumeText = this.deps.resumes.readBaseline()?.content ?? "";
    if (resumeText.trim() === "") throw new Error("简历还是空的，先写一份再生成自我介绍。");
    const companyName = job.companyId === null ? null : this.deps.companies.get(job.companyId)?.name ?? "";
    const preferences = this.deps.jobSearch.get();
    // 关键词按城市可能不同（与招呼语相同的来源：按岗位 Base 地解析后的偏好）。
    const keywords = resolveFilters(preferences, job.baseLocation).job.keywords;

    this.patch(task, { progress: direction === "" ? "正在起草自我介绍…" : "正在按你的要求起草自我介绍…" });
    const { output } = await generateText({
      model,
      output: Output.object({ schema: selfIntroSchema }),
      abortSignal: signal,
      maxRetries: 2,
      prompt: selfIntroPrompt({
        job,
        companyName: companyName ?? "",
        resumeText,
        keywords,
        requirements: direction,
      }),
    });

    const text = output.text.trim();
    if (text === "") throw new Error("模型没有返回自我介绍正文，请重试。");

    // 写回前以磁盘上的最新状态为准：生成期间被人工确认 / 被删除则放弃覆盖。
    const latest = this.deps.jobs.get(task.target);
    if (latest === null) throw new Error(`岗位不存在：${task.target}`);
    if (latest.selfIntro !== null && latest.selfIntro.confirmedAt !== null) {
      throw new Error("生成期间这条自我介绍被人工确认了，已放弃覆盖。");
    }

    const selfIntro = normalizeSelfIntro(
      text,
      "ai",
      false,
      latest.greeting?.text ?? "",
    );
    this.deps.jobs.setSelfIntro(task.target, selfIntro);

    const notes = selfIntro.styleNotes.length === 0 ? "" : `；提醒：${selfIntro.styleNotes.join("；")}`;
    return `自我介绍已生成（${selfIntro.text.length} 字）${notes}。在岗位详情的「投递文案 → 自我介绍」里确认后再发送。`;
  }

  /**
   * 整理面试到语料库（corpus-import-interview，target=面试 id）：
   * 只读本场对话原文与结构化轮次，跳过语料库已有问题后写入新卡片并记 importedInterviews。
   * 模型失败 / 空结果 / 零有效问答 / 取消 / 面试被删都不写任何卡片、不改语料。
   */
  private async runCorpusImport(
    task: TaskState,
    model: LanguageModel,
    signal: AbortSignal,
  ): Promise<string> {
    this.patch(task, { progress: "正在读取本场面试…" });
    const interview = this.deps.interviews.get(task.target);
    if (interview === null) throw new Error("面试不存在或已被删除，没有写入语料库。");
    if (interview.status !== "finished") {
      throw new Error("这场面试还没结束，结束后再整理到面试语料库。");
    }
    if (this.deps.corpus.isInterviewImported(interview.id)) {
      throw new Error("这场面试已经整理过了，不能重复整理到语料库。");
    }
    const job = this.deps.jobs.get(interview.jobId);
    const messages = this.deps.conversations.get(`interview:${interview.id}` as ConversationKey).messages;
    const transcript = extractCorpusTranscript(messages);
    const fallback = buildRoundsFallback(interview);
    if (transcript.length === 0 && fallback.trim() === "") {
      throw new Error("本场面试没有可整理的问答内容，没有写入语料库。");
    }

    this.patch(task, { progress: "正在整理问题与回答…" });
    const { output } = await generateText({
      model,
      output: Output.object({ schema: corpusImportSchema }),
      abortSignal: signal,
      maxRetries: 0,
      prompt: buildCorpusImportPrompt({
        interview,
        job,
        transcript,
        fallbackFromRounds: fallback,
        existingQuestions: this.deps.corpus.list().map((item) => item.question),
      }),
    });
    if (signal.aborted) throw new Error("已取消");
    const items = normalizeImportItems(output.items);
    if (items.length === 0) {
      throw new Error("这场面试没有整理出有效的问答，没有写入语料库。");
    }

    this.patch(task, { progress: "正在写入面试语料库…" });
    if (signal.aborted) throw new Error("已取消");
    const latest = this.deps.interviews.get(interview.id);
    if (latest === null) throw new Error("面试已删除，没有写入语料库。");
    const saved = this.deps.corpus.importInterview(interview.id, items, latest.jobId);
    const skipped = items.length - saved.length;
    if (saved.length === 0) {
      return `语料库里已经有这些问题了，没有新增卡片（跳过 ${skipped} 题重复问题，已标记为整理过）。`;
    }
    if (skipped > 0) {
      return `已整理 ${saved.length} 题到面试语料库（跳过 ${skipped} 题已存在的问题）。到左栏「面试语料库」查看。`;
    }
    return `已整理 ${saved.length} 题到面试语料库。到左栏「面试语料库」查看。`;
  }

  /**
   * 优化单条回答（corpus-optimize-answer，target=语料卡片 id）：
   * 一次性 generateText + Output.object 只输出最终回答正文；成功仅写待确认 suggestion，
   * 绝不自动覆盖 answer。卡片删除 / 中止 / 空返回 / 模型失败都不写回、不复活。
   */
  private async runCorpusOptimize(
    task: TaskState,
    model: LanguageModel,
    resolved: ResolvedModel,
    signal: AbortSignal,
    direction: string,
  ): Promise<string> {
    this.patch(task, { progress: "正在读取语料与简历…" });
    const item = this.deps.corpus.get(task.target);
    if (item === null) throw new Error("语料卡片不存在或已被删除，无法优化回答。");
    if (item.suggestion !== null) {
      throw new Error("这张卡片已有一条待确认的优化建议，先查看并处理后再重新优化。");
    }
    const resumeText = this.deps.resumes.readBaseline()?.content ?? "";
    if (resumeText.trim() === "") {
      throw new Error("简历还是空的，先写一份再优化回答。");
    }
    const context = selectOptimizeContext({
      item,
      jobs: this.deps.jobs.list(),
      items: this.deps.corpus.list(),
      resumeText,
    });

    this.patch(task, { progress: "正在参考岗位 JD 优化回答…" });
    const { output } = await generateText({
      model,
      output: Output.object({ schema: corpusOptimizeSchema }),
      abortSignal: signal,
      maxRetries: 0,
      maxOutputTokens: resolved.maxOutputTokens,
      prompt: buildCorpusOptimizePrompt({
        item,
        resumeText: context.resumeText,
        jobContexts: context.jobContexts,
        otherContexts: context.otherContexts,
        direction,
      }),
    });
    if (signal.aborted) throw new Error("已取消");
    const text = typeof output.answer === "string" ? output.answer.trim() : "";
    if (text === "") throw new Error("模型没有返回优化后的回答，请重试。");

    this.patch(task, { progress: "正在保存优化建议…" });
    if (signal.aborted) throw new Error("已取消");
    const latest = this.deps.corpus.get(item.id);
    if (latest === null) throw new Error("语料卡片已被删除，优化结果未保存。");
    const suggestion = this.deps.corpus.newSuggestion({
      text,
      generatedAt: new Date().toISOString(),
      taskId: task.id,
      source:
        direction === "" ? context.summary : { ...context.summary, direction },
    });
    this.deps.corpus.setSuggestion(item.id, suggestion);
    return `优化建议已生成（${text.length} 字）。打开卡片查看并确认后才会覆盖当前回答。`;
  }

  /**
   * 主简历完整性评分：报告落 resumes/<id>/reports/<ts>-integrity.json（保留历史）。
   *
   * 服务内 ToolLoopAgent：resume_read 读最新简历 + submit_integrity_report 提交结构化结果，
   * 工具侧校验分数范围与报告正文，校验错误回传模型自我修正；模型不调用工具时按正文 JSON 兜底。
   */
  private async runIntegrity(task: TaskState, model: LanguageModel, signal: AbortSignal): Promise<string> {
    this.patch(task, { progress: "正在读取简历…" });
    const resume = this.deps.resumes.readMainById(task.target);
    if (resume === null || resume.trim() === "") throw new Error("这份简历还是空的，先写点内容再评估。");

    this.patch(task, { progress: "正在评估完整性…" });
    const state: {
      accepted: NormalizedIntegrityReport | null;
      lastReason: string;
    } = { accepted: null, lastReason: "" };
    const submitTool = tool({
      description:
        "提交主简历完整性评估的结构化结果（score 0–100 整数 + 七维得分 + 完整 HTML 报告）。工具会校验分数范围、各维上限与报告正文；返回 ok=false 时按 errors 修正后再次调用。",
      inputSchema: integrityReportSchema,
      execute: async (report) => {
        const normalized = normalizeIntegrityReport(report);
        if (normalized === null) {
          state.lastReason = "工具校验未通过：HTML 报告正文为空、总分或维度分数越界。";
          return {
            ok: false,
            errors: [
              "html 必须是完整的 HTML 报告正文（不能为空）",
              "score 必须是 0–100 的整数",
              "dimensions 七维都要有 score（不超过各自满分）与 comment",
            ],
            message: `未通过校验，请修正后再次调用 ${INTEGRITY_SUBMIT_TOOL}。`,
          };
        }
        state.accepted = normalized;
        return { ok: true, message: "已通过校验并登记，不要重复提交。" };
      },
    });
    const resumeReadTool = tool({
      description: "读取当前这份主简历的最新正文（核对评分依据 / 引用原句时可用）。",
      inputSchema: z.object({}),
      execute: async () => {
        const latest = this.deps.resumes.readMainById(task.target);
        return latest === null || latest.trim() === "" ? "（简历不存在或为空）" : latest.trim();
      },
    });
    const agent = new ToolLoopAgent({
      model,
      tools: { resume_read: resumeReadTool, [INTEGRITY_SUBMIT_TOOL]: submitTool },
      stopWhen: ({ steps }) => state.accepted !== null || steps.length >= INTEGRITY_AGENT_MAX_STEPS,
      maxRetries: 0,
    });
    const result = await agent.generate({
      prompt: [
        "你是简历顾问，请严格按 Resume Review 的统一评分细则审查这份求职简历，找出最影响投递效果的问题。",
        "这份评测同时用于后台「主简历完整性」报告与对话内诊断，必须使用同一套七维口径。",
        "",
        "【评分细则】",
        RESUME_REVIEW_RUBRIC.trim(),
        "",
        "【简历】（可用 resume_read 工具重新读取最新正文核对原句）",
        resume.trim(),
        "",
        [
          `使用工具：完成审查后调用 ${INTEGRITY_SUBMIT_TOOL} 提交 { score, dimensions, html }；工具返回 ok=false 时按 errors 修正后再次调用；不要重复提交。只有在无法调用工具时才直接输出一个包含 score、dimensions 与 html 字段的 JSON 对象（不要 Markdown 代码块或额外解释）。`,
          "输出要求：",
          `- score：按评分细则的七个维度与权重算出的总分（0-${RESUME_REVIEW_TOTAL_SCORE} 整数），必须与 HTML 报告里的总分一致。`,
          "- dimensions：七维各自的原始得分（不超过满分）与一句依据，字段与满分固定为：",
          `  ${resumeReviewDimensionPromptLine()}。`,
          "  每维写成 { \"score\": 数字, \"comment\": \"一句依据\" }，与 HTML 报告里的七维评分一一对应。",
          "- 判断时逐条检查证据链（业务场景 + 复杂度 + 关键动作/取舍 + 落地范围 + 可验证结果）与「可被追问三层」：业务对象与场景 → 复杂度在哪 → 具体动作/取舍/落地范围/结果如何验证。",
          "- 业务复杂度与判断取舍要按细则中的标准评：多组织、多角色、权限、审批流、异常流程、数据口径、系统集成、合规，以及标准化 vs 定制、优先级、排期砍需求等；不要只数关键词，按证据判断。",
          "- html：一份完整、可直接在浏览器打开的 HTML 报告（包含 <!doctype html>、<head>、<style>、<body>），简体中文。",
          "  报告结构：",
          "  1. 头部：简历标题、评测时间、总分（大号数字或环形）、一句话结论；",
          "  2. 七维评分：每个维度的得分 / 满分 / 依据（引用简历原句或指出缺失；写清复杂度、决策取舍、证据链与追问三层的缺口）；",
          "  3. 最值得先改的三件事，按影响排序；",
          "  4. 待追问风险：列出关键经历经不起「三层追问」的地方（缺对象/复杂度/动作取舍/落地范围/可验证结果中的哪一层）；",
          "  5. 2-3 组改写示例（原句 → 改写），只改表述、不新增事实；",
          "  6. 仍然缺失、需要用户补充的信息清单。",
          "  设计要求：白底深色文字，内容最大宽度 720px 居中，留白充足，使用系统字体，强调色 #2563eb，表格用浅灰边框；适合桌面阅读和打印。",
          "  禁止：script、iframe、表单、外部 CSS / JS / 字体 / 图片、动画；所有样式写在 <style> 里。",
          "只评论已有内容的完整度与说服力，不要替用户编造经历或数据；没有精确数据时按细则用规模值/复杂度值/过程值判断；分数克制，证据不足的维度给低分。",
        ].join("\n"),
      ].join("\n"),
      abortSignal: signal,
    });

    let report = state.accepted;
    if (report === null) {
      const parsed = parseIntegrityReportText(result.text);
      if (parsed === null) {
        throw new Error(
          state.lastReason !== ""
            ? state.lastReason
            : "模型没有通过 submit_integrity_report 提交有效的完整性报告，请重试。",
        );
      }
      report = parsed;
    }
    this.patch(task, { progress: "正在保存报告…" });
    const saved = this.deps.resumes.saveIntegrityReport(task.target, report);
    return `完整性 ${saved.score}/100。报告在简历页的「评测」里可以看。`;
  }

  private patch(task: TaskState, changes: Partial<TaskState>): void {
    const current = this.registry.get(task.id);
    if (current === undefined) return; // stopAll 清空后：任务不再上报。
    Object.assign(current, changes, { updatedAt: new Date().toISOString() });
    this.deps.emit({ type: "update", task: current });
  }

  private finish(
    task: TaskState,
    outcome: { status: TaskState["status"]; progress: string | null; result?: string; error?: string },
  ): void {
    const current = this.registry.get(task.id);
    if (current === undefined) return;
    Object.assign(current, outcome, { updatedAt: new Date().toISOString() });
    this.deps.emit({ type: "finish", task: current });
    log("task", "task:finish", {
      trace: current.id,
      type: current.type,
      target: current.target,
      status: current.status,
      level: current.status === "failed" ? "error" : undefined,
      result: current.result,
      error: current.error,
    });
  }
}

/** 完整性报告落库前归一化：总分 0–100、七维按各自满分折算成 0–100、剥掉 HTML 代码围栏并拒绝空正文。 */
function normalizeIntegrityReport(report: IntegrityReportInput): NormalizedIntegrityReport | null {
  const score = Math.round(report.score);
  if (!Number.isFinite(score) || score < 0 || score > 100) return null;
  const html = stripCodeFence(report.html);
  if (html === "") return null;
  const dimensions: JobMatchDimension[] = [];
  for (const spec of RESUME_REVIEW_DIMENSIONS) {
    const raw = report.dimensions[spec.key];
    if (raw === undefined || !Number.isFinite(raw.score)) return null;
    const rawScore = Math.round(raw.score);
    if (rawScore < 0 || rawScore > spec.maxScore) return null;
    const comment = raw.comment.trim();
    dimensions.push({
      name: spec.name,
      score: Math.round((rawScore / spec.maxScore) * 100),
      comment: `${rawScore}/${spec.maxScore}${comment === "" ? "" : ` · ${comment}`}`,
    });
  }
  return { score, html, dimensions };
}

/** 兜底解析：模型不调用提交工具时，从正文 JSON 解析 { score, dimensions, html }（同一套归一化校验）。 */
function parseIntegrityReportText(text: string): NormalizedIntegrityReport | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*\n?/i, "")
    .replace(/\n?```$/, "")
    .trim();
  const candidates = [unfenced];
  const start = unfenced.indexOf("{");
  const end = unfenced.lastIndexOf("}");
  if (start !== -1 && end > start) {
    const sliced = unfenced.slice(start, end + 1);
    if (sliced !== unfenced) candidates.push(sliced);
  }
  for (const candidate of candidates) {
    try {
      const parsed = integrityReportSchema.safeParse(JSON.parse(candidate));
      if (parsed.success) {
        const normalized = normalizeIntegrityReport(parsed.data);
        if (normalized !== null) return normalized;
      }
    } catch {
      // 继续尝试下一个候选片段
    }
  }
  return null;
}

/** 有些模型会把整页 HTML 包进 ```html 代码块；落库前剥掉围栏。 */
function stripCodeFence(text: string): string {
  const trimmed = text.trim();
  const match = trimmed.match(/^```(?:html)?\s*\n?([\s\S]*?)\n?```$/i);
  return (match?.[1] ?? trimmed).trim();
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "任务执行失败（未知错误）";
}
