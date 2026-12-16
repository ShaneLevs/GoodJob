import { randomUUID } from "node:crypto";

import type {
  Interview,
  InterviewCreateInput,
  InterviewFormat,
  InterviewMode,
  InterviewReview,
  InterviewReviewDimension,
  InterviewReviewDimensionId,
  InterviewReviewEvidence,
  InterviewReviewStatus,
  InterviewReviewVerdict,
  InterviewRound,
  InterviewRoundAssessment,
} from "@shared/types";

import { JsonCollectionStore } from "../json-collection";
import type { ResumeStore } from "../resumes";
import type { JobsStore } from "./jobs";
import type { WorkspacePaths } from "../../workspace/paths";

/*
 * 模拟面试记录（P3 M1 / 复盘评价升级）：一场面试一个 `interviews/<id>.json`，
 * 复用 stores/domain 的 JSON 集合底座。记录里存结构化轮次、复盘状态与总评；
 * 逐轮问答的消息本体在 `interview:<id>` 会话里（ConversationsStore，UIMessage）。
 *
 * 写入口：
 * - AgentRuntime 的 interview_round_log 工具：逐轮 / 逐题落账；
 * - AgentRuntime 的 interview_finish 工具：只负责结束（status=finished、review=null、
 *   reviewStatus=generating），随后由 main 的 InterviewReviewService 触发独立评估器；
 * - InterviewReviewService：completeReview / failReview / retryReview；
 * - create / remove（渲染层发起 / 删除）。
 * 轮次序号由这里分配，模型不能指定；结束只允许一次，成功后复盘不可覆盖。
 */

/** 轮次 / 题号硬上限：挡住失控的重复记录（两种形式共用 24 题）。 */
export const MAX_ROUNDS = 24;

/** 主简历基准的 resumeRef（没有定制稿时）。 */
export const MAIN_RESUME_REF = "main/resume.md";

/** 生成中重启 / 退出后的中断原因。 */
export const INTERRUPTED_REVIEW_REASON = "上次复盘生成被中断";

/** 失败原因兜底（不是模型输出，给界面看的人话）。 */
export const DEFAULT_REVIEW_ERROR = "复盘生成失败，请重试。";

/** 四维固定标识、顺序与名称。 */
export const REVIEW_DIMENSION_ORDER: readonly InterviewReviewDimensionId[] = [
  "expression",
  "depth",
  "structure",
  "match",
];

export const REVIEW_DIMENSION_NAMES: Record<InterviewReviewDimensionId, string> = {
  expression: "表达",
  depth: "深度",
  structure: "结构",
  match: "岗位匹配",
};

/** 定制稿基准的 resumeRef。 */
export function tailoredResumeRef(jobId: string): string {
  return `tailored/${jobId}.md`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function nullableStr(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** 要点数组清洗：去空，只 trim，保持模型给的顺序。 */
function strList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const text = str(item).trim();
    return text === "" ? [] : [text];
  });
}

/** 分数清洗：整数 + 夹到 0–100；null 保留；非数字返回 undefined（坏字段）。 */
function normalizeScore(value: unknown): number | null | undefined {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.min(100, Math.max(0, Math.round(value)));
}

function isDimensionId(value: unknown): value is InterviewReviewDimensionId {
  return (
    value === "expression" || value === "depth" || value === "structure" || value === "match"
  );
}

function isVerdict(value: unknown): value is InterviewReviewVerdict {
  return value === "strong" || value === "mixed" || value === "weak";
}

export class InterviewsStore {
  private readonly store: JsonCollectionStore<Interview>;

  constructor(
    workspace: WorkspacePaths,
    private readonly jobs: JobsStore,
    private readonly resumes: ResumeStore,
    onChange?: () => void,
  ) {
    this.store = new JsonCollectionStore(workspace, "interviews", "iv_", reviveInterview, onChange);
    // 启动时把「生成中重启」的中断态落回磁盘（reviver 已转成 failed + 中断原因）。
    this.healInterruptedReviews();
  }

  useWorkspace(workspace: WorkspacePaths): void {
    this.store.useWorkspace(workspace);
    this.healInterruptedReviews();
  }

  /** 把 reviver 识别出的中断态持久化，避免磁盘上一直停在 generating。 */
  private healInterruptedReviews(): void {
    for (const item of this.store.list()) {
      if (
        item.review === null &&
        item.reviewStatus === "failed" &&
        item.reviewError === INTERRUPTED_REVIEW_REASON
      ) {
        this.store.put(item);
      }
    }
  }

  list(): Interview[] {
    return this.store.list();
  }

  get(id: string): Interview | null {
    return this.store.get(id);
  }

  /**
   * 发起面试：岗位必须存在且已有 JD（模型 / 语音配置由调用方门控）。
   * 有定制稿时以该岗位定制简历为基准，没有时以主简历为基准，不再阻断发起。
   */
  create(input: InterviewCreateInput): Interview {
    const jobId = input.jobId.trim();
    const job = this.jobs.get(jobId);
    if (job === null) throw new Error(`岗位不存在：${jobId}（先用 job_list 或岗位表查 id）`);
    if (job.jd.trim() === "") throw new Error("这个岗位还没有 JD，先在岗位表里补上再发起面试。");
    const format: InterviewFormat = input.format === "free" ? "free" : "followup";
    let rounds = 0;
    if (format === "followup") {
      rounds = Math.round(Number(input.rounds));
      if (!Number.isFinite(rounds) || rounds < 1 || rounds > 12) {
        throw new Error("轮次必须是 1–12 的整数。");
      }
    }
    const mode: InterviewMode = input.mode === "voice" ? "voice" : "text";
    const focus = typeof input.focus === "string" ? input.focus : "";
    const tailored = this.resumes.readTailored(jobId) !== null;
    const now = nowIso();
    const interview: Interview = {
      id: `iv_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
      jobId,
      resumeRef: tailored ? tailoredResumeRef(jobId) : MAIN_RESUME_REF,
      config: { format, rounds, mode, focus },
      rounds: [],
      review: null,
      reviewStatus: "idle",
      reviewError: null,
      status: "running",
      createdAt: now,
      finishedAt: null,
    };
    this.store.put(interview);
    return interview;
  }

  /**
   * 记录 / 刷新一轮（面试官工具 interview_round_log 的落点）。
   * 序号按记录顺序分配；模型把同一轮补记（追问记全了再记一次）时按主问题
   * 匹配最后一轮整体覆盖，不产生重复轮次。
   */
  logRound(
    id: string,
    entry: { question: string; followUps?: string[]; answer?: string; note?: string },
  ): Interview {
    const interview = this.mustGet(id);
    if (interview.status === "finished") {
      throw new Error("这场面试已经结束了，不能再记录轮次。");
    }
    if (interview.rounds.length >= MAX_ROUNDS) {
      throw new Error(
        interview.config.format === "free"
          ? `问答记录已达上限（${MAX_ROUNDS} 题）。该收束面试了（调用 interview_finish 结束面试）。`
          : `轮次记录已达上限（设定 ${interview.config.rounds} 轮）。该收束面试了（调用 interview_finish 结束面试）。`,
      );
    }
    const question = entry.question.trim();
    if (question === "") throw new Error("question（本轮主问题）不能为空。");
    const round: InterviewRound = {
      no: interview.rounds.length + 1,
      question,
      followUps: strList(entry.followUps),
      answer: entry.answer?.trim() ?? "",
    };
    const note = entry.note?.trim();
    if (note !== undefined && note !== "") round.note = note;
    const last = interview.rounds.at(-1);
    const rounds =
      last !== undefined && last.question === question
        ? [...interview.rounds.slice(0, -1), { ...last, ...round, no: last.no }]
        : [...interview.rounds, round];
    const next: Interview = { ...interview, rounds };
    this.store.put(next);
    return next;
  }

  /**
   * 结束面试（面试官工具 interview_finish 的落点）：只负责结束，不写总评。
   * status 置 finished、写 finishedAt、review 保持 null、复盘状态置为生成中（待独立评估器启动）。
   * 已结束的面试再次调用报错（不可重复结束）。
   */
  finish(id: string): Interview {
    const interview = this.mustGet(id);
    if (interview.status === "finished" || interview.review !== null) {
      throw new Error("这场面试已经结束了，不能重复结束。");
    }
    const next: Interview = {
      ...interview,
      status: "finished",
      finishedAt: nowIso(),
      review: null,
      reviewStatus: "generating",
      reviewError: null,
    };
    this.store.put(next);
    return next;
  }

  /**
   * 重试复盘：仅失败态可以重试（生成中重复点击幂等返回当前记录，不重复启动）。
   * 已完成为 ready / review 非空时拒绝；未结束拒绝。
   */
  retryReview(id: string): Interview {
    const interview = this.mustGet(id);
    if (interview.status !== "finished") {
      throw new Error("面试还没有结束，不能重试复盘。");
    }
    if (interview.review !== null || interview.reviewStatus === "ready") {
      throw new Error("复盘已经生成，不能重复生成或覆盖。");
    }
    if (interview.reviewStatus === "generating") return interview;
    if (interview.reviewStatus !== "failed") {
      throw new Error("只有复盘生成失败时才能重试。");
    }
    const next: Interview = {
      ...interview,
      reviewStatus: "generating",
      reviewError: null,
    };
    this.store.put(next);
    return next;
  }

  /**
   * 写入已通过归一化 / 校验的复盘：仅当面试存在、已结束、尚无 review、处于生成中
   * 时生效；否则拒绝（防覆盖 / 防晚到写回 / 防删除后复活）。
   * roundAssessments[].summary 同步回写到对应 rounds[].note。
   */
  completeReview(id: string, review: InterviewReview): Interview {
    const interview = this.mustGet(id);
    if (interview.status !== "finished") {
      throw new Error("面试还没有结束，不能写入复盘。");
    }
    if (interview.review !== null || interview.reviewStatus === "ready") {
      throw new Error("这场面试的复盘已经生成，不能覆盖。");
    }
    if (interview.reviewStatus !== "generating") {
      throw new Error("当前复盘状态不是生成中，不能写入复盘。");
    }
    const normalized: InterviewReview = {
      ...review,
      overall: review.overall.trim(),
      strengths: strList(review.strengths),
      weaknesses: strList(review.weaknesses),
      suggestions: strList(review.suggestions),
    };
    const summaries = new Map(
      (normalized.roundAssessments ?? []).map((item) => [item.roundNo, item.summary]),
    );
    const rounds = interview.rounds.map((round) => {
      const summary = summaries.get(round.no);
      return summary === undefined ? round : { ...round, note: summary };
    });
    const next: Interview = {
      ...interview,
      rounds,
      review: normalized,
      reviewStatus: "ready",
      reviewError: null,
    };
    this.store.put(next);
    return next;
  }

  /**
   * 标记复盘失败：只在面试仍存在、尚无 review、处于生成中时生效；
   * 已有 review / 已删除 / 已取消的记录不写（晚到结果不覆盖、不复活）。
   */
  failReview(id: string, reason: string): Interview | null {
    const interview = this.store.get(id);
    if (interview === null) return null;
    if (interview.review !== null || interview.reviewStatus !== "generating") return interview;
    const next: Interview = {
      ...interview,
      reviewStatus: "failed",
      reviewError: reason.trim() === "" ? DEFAULT_REVIEW_ERROR : reason.trim(),
    };
    this.store.put(next);
    return next;
  }

  remove(id: string): void {
    if (!this.store.remove(id)) throw new Error(`面试不存在：${id}`);
    // 不级联：岗位不受影响；对应的 interview:<id> 会话由 IPC 层一并清理。
  }

  /**
   * 删除岗位时清理这个岗位的全部模拟面试；返回被删的 id，
   * 由调用方按 id 停掉并清理 `interview:<id>` 会话与复盘生成。
   */
  removeByJob(jobId: string): string[] {
    const ids = this.store
      .list()
      .filter((interview) => interview.jobId === jobId)
      .map((interview) => interview.id);
    for (const id of ids) this.store.remove(id);
    return ids;
  }

  private mustGet(id: string): Interview {
    const interview = this.store.get(id);
    if (interview === null) throw new Error(`面试不存在：${id}`);
    return interview;
  }
}

/** 解析持久化的 review：旧字段必保留，结构化字段缺失时按旧格式读取。 */
function reviveReview(raw: unknown): InterviewReview | null {
  if (!isRecord(raw) || str(raw.overall).trim() === "") return null;
  const score = normalizeScore(raw.score);
  const review: InterviewReview = {
    score: score === undefined ? 0 : score,
    overall: str(raw.overall),
    strengths: strList(raw.strengths),
    weaknesses: strList(raw.weaknesses),
    suggestions: strList(raw.suggestions),
  };
  if (Array.isArray(raw.dimensions)) {
    const dimensions = raw.dimensions.flatMap((item): InterviewReviewDimension[] => {
      if (!isRecord(item) || !isDimensionId(item.id)) return [];
      const itemScore = normalizeScore(item.score);
      if (itemScore === undefined) return [];
      const evidence = Array.isArray(item.evidence)
        ? item.evidence.flatMap((entry): InterviewReviewEvidence[] => {
            if (!isRecord(entry)) return [];
            const roundNo =
              typeof entry.roundNo === "number" && Number.isFinite(entry.roundNo)
                ? Math.round(entry.roundNo)
                : null;
            const quote = str(entry.quote).trim();
            if (roundNo === null || quote === "") return [];
            const note = nullableStr(entry.note);
            return [note === null ? { roundNo, quote } : { roundNo, quote, note: note.trim() }];
          })
        : [];
      const comment = str(item.comment).trim();
      if (comment === "") return [];
      const name = str(item.name).trim() || REVIEW_DIMENSION_NAMES[item.id];
      return [{ id: item.id, name, score: itemScore, comment, evidence }];
    });
    if (dimensions.length > 0) review.dimensions = dimensions;
  }
  if (Array.isArray(raw.roundAssessments)) {
    const assessments = raw.roundAssessments.flatMap((item): InterviewRoundAssessment[] => {
      if (!isRecord(item)) return [];
      const roundNo =
        typeof item.roundNo === "number" && Number.isFinite(item.roundNo)
          ? Math.round(item.roundNo)
          : null;
      if (roundNo === null || !isVerdict(item.verdict)) return [];
      const summary = str(item.summary).trim();
      if (summary === "") return [];
      const assessment: InterviewRoundAssessment = {
        roundNo,
        verdict: item.verdict,
        summary,
        gaps: strList(item.gaps),
      };
      const reference = nullableStr(item.referenceAnswer);
      if (reference !== null) assessment.referenceAnswer = reference.trim();
      return [assessment];
    });
    review.roundAssessments = assessments;
  }
  return review;
}

/** 磁盘记录 → 实体：字段缺省 / 坏值给默认，单个坏文件不拖垮集合（底座已兜底）。 */
function reviveInterview(raw: unknown, file: string): Interview | null {
  if (!isRecord(raw)) return null;
  const id = file.slice(0, -".json".length);
  const now = nowIso();
  const config = isRecord(raw.config) ? raw.config : {};
  const format: InterviewFormat =
    (config.format ?? raw.format) === "free" ? "free" : "followup";
  const roundsInput = Math.round(Number(config.rounds));
  const roundsValue = Number.isFinite(roundsInput) && roundsInput >= 1 ? roundsInput : 5;
  const configRounds = format === "free" ? 0 : roundsValue;
  const focusRaw = config.focus ?? raw.focus;
  const focus = typeof focusRaw === "string" ? focusRaw : "";
  const rounds: InterviewRound[] = Array.isArray(raw.rounds)
    ? raw.rounds.flatMap((item, index): InterviewRound[] => {
        if (!isRecord(item) || str(item.question).trim() === "") return [];
        const round: InterviewRound = {
          no: typeof item.no === "number" ? item.no : index + 1,
          question: str(item.question).trim(),
          followUps: strList(item.followUps),
          answer: str(item.answer),
        };
        const note = nullableStr(item.note);
        if (note !== null) round.note = note.trim();
        const audioMark = nullableStr(item.audioMark);
        if (audioMark !== null) round.audioMark = audioMark;
        return [round];
      })
    : [];
  const review = reviveReview(raw.review);
  const rawStatus = raw.reviewStatus;
  let reviewStatus: InterviewReviewStatus;
  let reviewError: string | null;
  if (review !== null) {
    reviewStatus = "ready";
    reviewError = null;
  } else if (rawStatus === "generating") {
    // 进程退出 / 重启时仍停在生成中：按中断处理为失败，用户可重试。
    reviewStatus = "failed";
    reviewError = INTERRUPTED_REVIEW_REASON;
  } else if (rawStatus === "failed") {
    reviewStatus = "failed";
    reviewError = nullableStr(raw.reviewError)?.trim() ?? DEFAULT_REVIEW_ERROR;
  } else {
    // 旧记录缺省（或处于进行中）：无 review 的旧记录维持原行为，不自动生成。
    reviewStatus = "idle";
    reviewError = null;
  }
  const status = raw.status === "finished" || review !== null ? "finished" : "running";
  return {
    id,
    jobId: str(raw.jobId),
    resumeRef: str(raw.resumeRef),
    config: {
      format,
      rounds: configRounds,
      mode: config.mode === "voice" ? "voice" : "text",
      focus,
    },
    rounds,
    review,
    reviewStatus,
    reviewError,
    status,
    createdAt: str(raw.createdAt) || now,
    finishedAt: nullableStr(raw.finishedAt),
  };
}
