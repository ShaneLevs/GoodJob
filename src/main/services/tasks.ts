import { randomUUID } from "node:crypto";

import { generateText, NoObjectGeneratedError, Output, type LanguageModel } from "ai";
import { z } from "zod";

import type { Job, TaskEvent, TaskRunOptions, TaskState, TaskType } from "@shared/types";

import { createLanguageModel, requireActiveModel } from "../agent/model-provider";
import { RESUME_REVIEW_RUBRIC } from "../agent/skills/resume-review";
import type { CompaniesStore } from "../stores/domain/companies";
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
  correctionPrompt,
  matchPrompt,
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
  /** 状态变化的广播出口（IPC 层接 task:event）。 */
  emit: (event: TaskEvent) => void;
}


/** 完整性报告改成整页 HTML：分数仍单独留字段，任务角标与评分卡头部直接可用。 */
const integrityReportSchema = z.object({
  score: z.number().min(0).max(100),
  html: z.string().min(1),
});

/** 结构化输出的重试预算：截断时放宽到这个上限（P6-D 的「输出被截断」分支）。 */
const MAX_OUTPUT_TOKENS_CEILING = 65_536;

export class TaskManager {
  private readonly registry = new Map<string, TaskState>();
  private readonly controllers = new Map<string, AbortController>();

  constructor(private readonly deps: TaskDeps) {}

  /** 新任务排前面；渲染层拿去渲染「任务」角标与重跑入口。 */
  list(): TaskState[] {
    return [...this.registry.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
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
    const resolved = await requireActiveModel(this.deps.models);

    const now = new Date().toISOString();
    const task: TaskState = {
      id: `task_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
      type,
      target: trimmed,
      status: "running",
      progress: "正在准备材料…",
      error: null,
      result: null,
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
      this.execute(task, resolved, controller, force),
    );

    return task;
  }

  /** 重跑一个已结束的任务：新建一条（新 id），旧记录留在注册表里。 */
  async rerun(taskId: string, options: TaskRunOptions = {}): Promise<TaskState> {
    const previous = this.registry.get(taskId);
    if (previous === undefined) throw new Error(`任务不存在：${taskId}`);
    if (previous.status === "running") throw new Error("这个任务还在运行中，等它完成后再重跑。");
    return this.run(previous.type, previous.target, options);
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
    if (!this.deps.resumes.list().items.some((item) => item.id === target)) {
      throw new Error(`简历不存在：${target}`);
    }
  }

  private async execute(
    task: TaskState,
    resolved: ResolvedModel,
    controller: AbortController,
    force: boolean,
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
            ? await this.runGreeting(task, model, controller.signal)
            : task.type === "job-self-intro"
              ? await this.runSelfIntro(task, model, controller.signal)
              : await this.runIntegrity(task, model, controller.signal);
      this.finish(task, { status: "done", progress: null, result });
    } catch (error) {
      this.finish(task, {
        status: "failed",
        progress: null,
        error: controller.signal.aborted
          ? "已停止（应用退出、删除工作空间或移除关联岗位）。"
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
    const resumeText = tailored ?? this.deps.resumes.read({ kind: "main" })?.content ?? "";
    if (resumeText.trim() === "") throw new Error("简历还是空的，先在简历页写一份再评估。");
    if (job.jd.trim() === "") throw new Error("这个岗位还没有填 JD，先在岗位表里补上再评估。");

    const resumeLabel = tailored === null ? "主简历" : "该岗位的定制简历";
    const facts = [salaryFitPromptSection(job.salaryBand, filters.job.salary)];

    this.patch(task, { progress: "正在逐项核对 JD 与简历证据…" });
    const first = await this.generateMatchReport({
      model,
      signal,
      job,
      resumeText,
      resumeLabel,
      facts,
      maxOutputTokens: resolved.maxOutputTokens,
    });

    const firstReport = buildMatchReport(first.output, tailored === null ? "main" : "tailored");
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
        const second = await generateText({
          model,
          output: Output.object({ schema: reportSchema }),
          abortSignal: signal,
          maxRetries: 2,
          prompt: reviewPrompt(job, resumeText, resumeLabel, facts),
        });
        output = mergeReviewOutputs(first.output, second.output);
        reviewed = true;
      } catch (error) {
        // 复核失败不毁掉首次结果：保留分数，把复核没做完的原因写进进度，最后在结果里说明。
        if (signal.aborted) throw error;
        reviewNote = `（二次复核未完成：${classifyScoringError(error).hint || "未知错误"}）`;
      }
    }

    const report = buildMatchReport(
      output,
      tailored === null ? "main" : "tailored",
      Date.now(),
      reviewed,
    );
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
   * 五维评分的模型调用 + 一次纠正重试（P6 第 0 批 + P6-D 的截断分支）。
   *
   * 结构不合法（某维分数超过自己的上限）时 AI SDK 抛 `NoObjectGeneratedError`：
   * - `finishReason === "length"`：输出被截断，把输出上限翻倍（封顶 65536）重试一次；
   * - 其余：把上限写进提示词纠正重试一次。
   * 第二次仍失败才把错误抛给任务（如实报告，不伪造结果）。
   */
  private async generateMatchReport(input: {
    model: LanguageModel;
    signal: AbortSignal;
    job: Job;
    resumeText: string;
    resumeLabel: string;
    facts: string[];
    maxOutputTokens: number;
  }): Promise<{ output: ReportOutput }> {
    const basePrompt = matchPrompt(input.job, input.resumeText, input.resumeLabel, input.facts);
    // maxRetries 显式写 2（AI SDK 的默认值也是 2）：只覆盖请求失败，
    // 不覆盖结构化输出不合法——后者由下面的纠正重试处理。
    try {
      return await generateText({
        model: input.model,
        output: Output.object({ schema: reportSchema }),
        abortSignal: input.signal,
        maxRetries: 2,
        maxOutputTokens: input.maxOutputTokens,
        prompt: basePrompt,
      });
    } catch (error) {
      if (!NoObjectGeneratedError.isInstance(error) || input.signal.aborted) throw error;

      const truncated = error.finishReason === "length";
      return await generateText({
        model: input.model,
        output: Output.object({ schema: reportSchema }),
        abortSignal: input.signal,
        maxRetries: 2,
        maxOutputTokens: truncated
          ? Math.min(MAX_OUTPUT_TOKENS_CEILING, input.maxOutputTokens * 2)
          : input.maxOutputTokens,
        prompt: truncated ? basePrompt : correctionPrompt(basePrompt),
      });
    }
  }

  /**
   * 招呼语生成（P6-E）：只出草稿，不发送。
   *
   * 已人工确认的正文不会被覆盖（BossHunter `docs/greeting-review.md` 的状态规则）：
   * 这里在写回前再查一次，避免「生成期间用户刚确认了另一版」被覆盖。
   */
  private async runGreeting(task: TaskState, model: LanguageModel, signal: AbortSignal): Promise<string> {
    this.patch(task, { progress: "正在读取岗位与简历…" });
    const job = this.deps.jobs.get(task.target);
    if (job === null) throw new Error(`岗位不存在：${task.target}`);
    if (job.greeting !== null && job.greeting.confirmedAt !== null) {
      throw new Error("这个岗位的招呼语已经人工确认过，不会被重新生成覆盖；要改请直接编辑。");
    }

    const resumeText = this.deps.resumes.read({ kind: "main" })?.content ?? "";
    if (resumeText.trim() === "") throw new Error("简历还是空的，先写一份再生成招呼语。");
    const companyName = job.companyId === null ? null : this.deps.companies.get(job.companyId)?.name ?? "";
    const preferences = this.deps.jobSearch.get();
    // 关键词也可能按城市不同（例如杭州关注支付、南昌关注 ERP）。
    const keywords = resolveFilters(preferences, job.baseLocation).job.keywords;

    this.patch(task, { progress: "正在起草招呼语…" });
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
  ): Promise<string> {
    this.patch(task, { progress: "正在读取岗位与简历…" });
    const job = this.deps.jobs.get(task.target);
    if (job === null) throw new Error(`岗位不存在：${task.target}`);
    if (job.selfIntro !== null && job.selfIntro.confirmedAt !== null) {
      throw new Error("这个岗位的自我介绍已经人工确认过，不会被重新生成覆盖；要改请直接编辑。");
    }

    const resumeText = this.deps.resumes.read({ kind: "main" })?.content ?? "";
    if (resumeText.trim() === "") throw new Error("简历还是空的，先写一份再生成自我介绍。");
    const companyName = job.companyId === null ? null : this.deps.companies.get(job.companyId)?.name ?? "";
    const preferences = this.deps.jobSearch.get();
    // 关键词按城市可能不同（与招呼语相同的来源：按岗位 Base 地解析后的偏好）。
    const keywords = resolveFilters(preferences, job.baseLocation).job.keywords;

    this.patch(task, { progress: "正在起草自我介绍…" });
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

  /** 主简历完整性评分：报告落 resumes/<id>/reports/<ts>-integrity.json（保留历史）。 */
  private async runIntegrity(task: TaskState, model: LanguageModel, signal: AbortSignal): Promise<string> {
    this.patch(task, { progress: "正在读取简历…" });
    const resume = this.deps.resumes.readMainById(task.target);
    if (resume === null || resume.trim() === "") throw new Error("这份简历还是空的，先写点内容再评估。");

    this.patch(task, { progress: "正在评估完整性…" });
    const { output } = await generateText({
      model,
      output: Output.object({ schema: integrityReportSchema }),
      abortSignal: signal,
      prompt: [
        "你是简历顾问，请严格按下面的评分细则审查这份求职简历，找出最影响投递效果的问题。",
        "",
        "【评分细则】",
        RESUME_REVIEW_RUBRIC.trim(),
        "",
        "【简历】",
        resume.trim(),
        "",
        [
          "输出要求：",
          "- score：按评分细则的七个维度与权重算出的总分（0-100 整数），必须与 HTML 报告里的总分一致。",
          "- html：一份完整、可直接在浏览器打开的 HTML 报告（包含 <!doctype html>、<head>、<style>、<body>），简体中文。",
          "  报告结构：",
          "  1. 头部：简历标题、评测时间、总分（大号数字或环形）、一句话结论；",
          "  2. 七维评分：每个维度的得分 / 满分 / 依据（引用简历原句或指出缺失）；",
          "  3. 最值得先改的三件事，按影响排序；",
          "  4. 2-3 组改写示例（原句 → 改写），只改表述、不新增事实；",
          "  5. 仍然缺失、需要用户补充的信息清单。",
          "  设计要求：白底深色文字，内容最大宽度 720px 居中，留白充足，使用系统字体，强调色 #2563eb，表格用浅灰边框；适合桌面阅读和打印。",
          "  禁止：script、iframe、表单、外部 CSS / JS / 字体 / 图片、动画；所有样式写在 <style> 里。",
          "只评论已有内容的完整度与说服力，不要替用户编造经历；分数克制，证据不足的维度给低分。",
        ].join("\n"),
      ].join("\n"),
    });

    const report = {
      score: Math.round(output.score),
      html: stripCodeFence(output.html),
    };
    if (report.html === "") throw new Error("模型没有返回报告正文，请重试。");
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
