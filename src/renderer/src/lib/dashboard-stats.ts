import type {
  Company,
  CorpusSnapshot,
  Interview,
  InterviewReviewDimensionId,
  Job,
  JobMatchDimension,
  PipelineConfig,
} from "@shared/types";

import { buildFunnel, type FunnelSummary } from "./funnel";
import { localDateKey, shiftDateKey } from "./usage-stats";

/**
 * 数据统计页的纯计算：把工作空间里现成的 store 数据折算成仪表盘需要的分组、
 * 分布与趋势。不碰 DOM / IPC，页面组件与冒烟脚本共用同一套口径。
 *
 * 时间范围只作用在「随时间变化」的部分（综合分趋势、各实体在范围内新增数）；
 * 求职漏斗、匹配度分布 / 雷达、面试四维平均、公司/语料构成这类结构性统计
 * 始终按当前工作空间全量数据计算。
 */

export type StatsRange = "7d" | "30d" | "all";

export const STATS_RANGES: readonly { key: StatsRange; label: string }[] = [
  { key: "7d", label: "近 7 天" },
  { key: "30d", label: "近 30 天" },
  { key: "all", label: "全部" },
];

/** 当前范围对应的起始日期 `YYYY-MM-DD`；`all` 返回 null（不限）。 */
export function rangeStartKey(range: StatsRange, today: string): string | null {
  if (range === "7d") return shiftDateKey(today, -6);
  if (range === "30d") return shiftDateKey(today, -29);
  return null;
}

/** 某个 ISO 时间 / 日期键是否落在范围内。 */
export function isInRange(iso: string | null | undefined, range: StatsRange, today: string): boolean {
  if (range === "all") return true;
  if (iso === null || iso === undefined || iso === "") return false;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return false;
  return isDateKeyInRange(localDateKey(date), range, today);
}

export function isDateKeyInRange(dateKey: string, range: StatsRange, today: string): boolean {
  if (range === "all") return true;
  const start = rangeStartKey(range, today);
  if (start === null) return true;
  return dateKey >= start && dateKey <= today;
}

export function rangeLabel(range: StatsRange): string {
  return STATS_RANGES.find((item) => item.key === range)?.label ?? "全部";
}

// —— 通用排行 ——

export interface RankedCount {
  label: string;
  count: number;
}

/** 计数排行：去空白，空值统一归到 `emptyLabel`（传 null 则丢弃），按数量降序再按名称升序。 */
export function buildRanking(
  values: Iterable<string | null | undefined>,
  emptyLabel: string | null,
  limit = 8,
): RankedCount[] {
  const counts = new Map<string, number>();
  for (const raw of values) {
    const trimmed = (raw ?? "").trim();
    if (trimmed === "") {
      if (emptyLabel === null) continue;
      counts.set(emptyLabel, (counts.get(emptyLabel) ?? 0) + 1);
      continue;
    }
    counts.set(trimmed, (counts.get(trimmed) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label, "zh-Hans-CN"))
    .slice(0, limit);
}

// —— 求职漏斗 / 阶段分布 ——

export interface StageCount {
  name: string;
  count: number;
  /** 是不是流水线终态；未投递与流水线外阶段为 false。 */
  final: boolean;
  /** 未投递 / 流水线外阶段不在标准阶段列表里。 */
  kind: "unapplied" | "stage" | "unknown";
}

export interface FunnelStats {
  funnel: FunnelSummary;
  stages: StageCount[];
  /** 已投递岗位占比（%）。 */
  appliedRate: number | null;
}

/** 当前阶段 = 时间线最后一条；空时间线 = 未投递。 */
export function computeStageDistribution(
  jobs: readonly Job[],
  pipeline: PipelineConfig | null,
): StageCount[] {
  const stages = pipeline?.stages ?? [];
  const counts = new Map<string, number>();
  let unapplied = 0;
  for (const job of jobs) {
    const last = job.timeline.at(-1);
    if (last === undefined) {
      unapplied += 1;
      continue;
    }
    counts.set(last.stage, (counts.get(last.stage) ?? 0) + 1);
  }

  const rows: StageCount[] = [
    { name: "未投递", count: unapplied, final: false, kind: "unapplied" },
  ];
  const seen = new Set<string>();
  for (const stage of stages) {
    seen.add(stage.name);
    rows.push({
      name: stage.name,
      count: counts.get(stage.name) ?? 0,
      final: stage.final,
      kind: "stage",
    });
  }
  for (const [name, count] of counts) {
    if (seen.has(name)) continue;
    rows.push({ name, count, final: false, kind: "unknown" });
  }
  return rows;
}

// —— 匹配度与投递材料 ——

export interface ScoreBucket {
  label: string;
  min: number;
  max: number;
  count: number;
  percent: number;
}

export interface MatchStats {
  /** 有匹配度报告的岗位数。 */
  evaluated: number;
  /** 被预筛拦下（没有报告）的岗位数。 */
  prefilterSkipped: number;
  /** 既没评估也没跳过记录的岗位数。 */
  unassessed: number;
  averageScore: number | null;
  buckets: ScoreBucket[];
  skipReasons: RankedCount[];
  greetingGenerated: number;
  greetingConfirmed: number;
  selfIntroGenerated: number;
  selfIntroConfirmed: number;
}

export function buildMatchStats(jobs: readonly Job[]): MatchStats {
  const total = jobs.length;
  const buckets: ScoreBucket[] = [
    { label: "<60", min: 0, max: 59, count: 0, percent: 0 },
    { label: "60–69", min: 60, max: 69, count: 0, percent: 0 },
    { label: "70–79", min: 70, max: 79, count: 0, percent: 0 },
    { label: "80–100", min: 80, max: 100, count: 0, percent: 0 },
  ];
  let evaluated = 0;
  let prefilterSkipped = 0;
  let scoreSum = 0;
  let greetingGenerated = 0;
  let greetingConfirmed = 0;
  let selfIntroGenerated = 0;
  let selfIntroConfirmed = 0;
  const skipReasons: string[] = [];

  for (const job of jobs) {
    if (job.matchReport !== null) {
      evaluated += 1;
      const score = Math.max(0, Math.min(100, Math.round(job.matchReport.score)));
      scoreSum += score;
      const bucket = buckets.find((item) => score >= item.min && score <= item.max);
      if (bucket !== undefined) bucket.count += 1;
    } else if (job.prefilterSkip !== null) {
      prefilterSkipped += 1;
      skipReasons.push(job.prefilterSkip.reason);
    }
    if (job.greeting !== null) {
      greetingGenerated += 1;
      if (job.greeting.confirmedAt !== null) greetingConfirmed += 1;
    }
    if (job.selfIntro !== null) {
      selfIntroGenerated += 1;
      if (job.selfIntro.confirmedAt !== null) selfIntroConfirmed += 1;
    }
  }

  for (const bucket of buckets) {
    bucket.percent = evaluated > 0 ? (bucket.count / evaluated) * 100 : 0;
  }

  return {
    evaluated,
    prefilterSkipped,
    unassessed: Math.max(0, total - evaluated - prefilterSkipped),
    averageScore: evaluated > 0 ? round1(scoreSum / evaluated) : null,
    buckets,
    skipReasons: buildRanking(skipReasons, null, 5),
    greetingGenerated,
    greetingConfirmed,
    selfIntroGenerated,
    selfIntroConfirmed,
  };
}

// —— 匹配度五维平均（可按城市筛选） ——

export type MatchRadarDimensionKey =
  | "coreDuties"
  | "transferableEvidence"
  | "hardRequirements"
  | "toolsIndustry"
  | "practicalFit";

const MATCH_RADAR_DIMENSIONS: readonly {
  key: MatchRadarDimensionKey;
  name: string;
  maxScore: number;
}[] = [
  { key: "coreDuties", name: "核心职责匹配", maxScore: 40 },
  { key: "transferableEvidence", name: "可迁移证据", maxScore: 25 },
  { key: "hardRequirements", name: "硬性要求", maxScore: 15 },
  { key: "toolsIndustry", name: "工具与行业", maxScore: 10 },
  { key: "practicalFit", name: "实际条件", maxScore: 10 },
];

export interface MatchRadarDimension {
  key: MatchRadarDimensionKey;
  name: string;
  /** 各维归一化到 0–100 的平均分；没有该维数据为 null。 */
  average: number | null;
  count: number;
}

export interface MatchRadarStats {
  /** 当前筛选范围内有匹配度报告的岗位数。 */
  evaluated: number;
  averageScore: number | null;
  dimensions: MatchRadarDimension[];
  /** 有匹配度报告的岗位所在城市（去重排序），用于筛选下拉；不含「全部」。 */
  cities: string[];
}

export const MATCH_CITY_ALL = "__all__";
export const MATCH_CITY_EMPTY = "未填写";

/**
 * 岗位匹配度的五维平均分与总平均分；`city` 为 null 时统计全部已评估岗位，
 * 否则按 Base 地城市首段筛选（与列表的城市筛选同口径）。
 *
 * 新版报告用 `trace.components` 的原始分 / 满分；旧版报告只有 `dimensions`
 * （名称固定为五维中文名、分数已归一化到 0–100）时按名称匹配。
 */
export function buildMatchRadar(
  jobs: readonly Job[],
  cityOf: (location: string) => string,
  city: string | null,
): MatchRadarStats {
  const dimSums = new Map<MatchRadarDimensionKey, { sum: number; count: number }>();
  const cities = new Set<string>();
  const scores: number[] = [];
  let evaluated = 0;

  for (const job of jobs) {
    const report = job.matchReport;
    if (report === null) continue;
    const jobCity = cityOf(job.baseLocation) || MATCH_CITY_EMPTY;
    cities.add(jobCity);
    if (city !== null && jobCity !== city) continue;
    evaluated += 1;
    const score = Math.max(0, Math.min(100, Math.round(report.score)));
    scores.push(score);

    for (const spec of MATCH_RADAR_DIMENSIONS) {
      let normalized: number | null = null;
      const component = report.trace?.components?.[spec.key];
      if (component !== undefined && component.maxScore > 0) {
        normalized = Math.max(0, Math.min(100, (component.score / component.maxScore) * 100));
      } else {
        const legacy = report.dimensions.find((dim) => dim.name === spec.name);
        if (legacy !== undefined) normalized = Math.max(0, Math.min(100, legacy.score));
      }
      if (normalized === null) continue;
      const current = dimSums.get(spec.key) ?? { sum: 0, count: 0 };
      current.sum += normalized;
      current.count += 1;
      dimSums.set(spec.key, current);
    }
  }

  return {
    evaluated,
    averageScore:
      scores.length > 0 ? round1(scores.reduce((sum, value) => sum + value, 0) / scores.length) : null,
    dimensions: MATCH_RADAR_DIMENSIONS.map((spec) => {
      const agg = dimSums.get(spec.key);
      return {
        key: spec.key,
        name: spec.name,
        average: agg !== undefined && agg.count > 0 ? round1(agg.sum / agg.count) : null,
        count: agg?.count ?? 0,
      };
    }),
    cities: [...cities].sort((a, b) => a.localeCompare(b, "zh-Hans-CN")),
  };
}

// —— 简历评分雷达（最近一次完整性报告的七维） ——

export interface ResumeRadarDimension {
  name: string;
  /** 0–100（新版报告按各维满分折算，旧版已是 0–100）。 */
  score: number;
  comment: string;
}

export interface ResumeRadarStats {
  /** 最近一次完整性报告的总分。 */
  score: number | null;
  dimensions: ResumeRadarDimension[];
}

export function buildResumeRadar(
  score: number | null,
  dimensions: readonly JobMatchDimension[] | null,
): ResumeRadarStats {
  const rows = (dimensions ?? [])
    .filter((dim) => dim.name.trim() !== "" && Number.isFinite(dim.score))
    .map((dim) => ({
      name: dim.name.trim(),
      score: Math.max(0, Math.min(100, Math.round(dim.score))),
      comment: dim.comment ?? "",
    }));
  return {
    score: score === null ? null : Math.max(0, Math.min(100, Math.round(score))),
    dimensions: rows,
  };
}

// —— 模拟面试与复盘 ——

const DIMENSION_ORDER: readonly { id: InterviewReviewDimensionId; name: string }[] = [
  { id: "expression", name: "表达" },
  { id: "depth", name: "深度" },
  { id: "structure", name: "结构" },
  { id: "match", name: "岗位匹配" },
];

export interface DimensionAverage {
  id: InterviewReviewDimensionId;
  name: string;
  average: number | null;
  count: number;
}

export interface InterviewTrendPoint {
  label: string;
  date: string;
  score: number;
}

export interface InterviewStats {
  total: number;
  newInRange: number;
  text: number;
  voice: number;
  finished: number;
  running: number;
  reviewReady: number;
  reviewGenerating: number;
  reviewFailed: number;
  averageScore: number | null;
  dimensions: DimensionAverage[];
  verdicts: { strong: number; mixed: number; weak: number };
  trend: InterviewTrendPoint[];
}

export function buildInterviewStats(
  interviews: readonly Interview[],
  range: StatsRange,
  today: string,
): InterviewStats {
  const dimensions: DimensionAverage[] = DIMENSION_ORDER.map((dim) => ({
    id: dim.id,
    name: dim.name,
    average: null,
    count: 0,
  }));
  const dimSums = new Map<InterviewReviewDimensionId, { sum: number; count: number }>();
  const scores: number[] = [];
  const verdicts = { strong: 0, mixed: 0, weak: 0 };
  const trend: InterviewTrendPoint[] = [];
  let newInRange = 0;
  let text = 0;
  let voice = 0;
  let finished = 0;
  let running = 0;
  let reviewReady = 0;
  let reviewGenerating = 0;
  let reviewFailed = 0;

  for (const interview of interviews) {
    if (isInRange(interview.createdAt, range, today)) newInRange += 1;
    if (interview.config.mode === "voice") voice += 1;
    else text += 1;
    if (interview.status === "finished") finished += 1;
    else running += 1;
    if (interview.reviewStatus === "ready") reviewReady += 1;
    else if (interview.reviewStatus === "generating") reviewGenerating += 1;
    else if (interview.reviewStatus === "failed") reviewFailed += 1;

    const review = interview.review;
    if (review === null) continue;
    if (review.score !== null) {
      scores.push(review.score);
      const at = interview.finishedAt ?? interview.createdAt;
      if (isInRange(at, range, today)) {
        const date = localDateKey(new Date(at));
        trend.push({ label: date.slice(5), date, score: review.score });
      }
    }
    for (const dim of review.dimensions ?? []) {
      if (dim.score === null) continue;
      const current = dimSums.get(dim.id) ?? { sum: 0, count: 0 };
      current.sum += dim.score;
      current.count += 1;
      dimSums.set(dim.id, current);
      // 维度中文名固定为 DIMENSION_ORDER，不跟模型输出漂移；输出时统一用固定顺序。
    }
    for (const assessment of review.roundAssessments ?? []) {
      verdicts[assessment.verdict] += 1;
    }
  }

  for (const dim of dimensions) {
    const agg = dimSums.get(dim.id);
    if (agg !== undefined && agg.count > 0) {
      dim.average = round1(agg.sum / agg.count);
      dim.count = agg.count;
    }
  }
  trend.sort((a, b) => a.date.localeCompare(b.date));

  return {
    total: interviews.length,
    newInRange,
    text,
    voice,
    finished,
    running,
    reviewReady,
    reviewGenerating,
    reviewFailed,
    averageScore: scores.length > 0 ? round1(scores.reduce((a, b) => a + b, 0) / scores.length) : null,
    dimensions,
    verdicts,
    trend,
  };
}

// —— 面试语料库 ——

export interface CorpusStats {
  total: number;
  answered: number;
  unanswered: number;
  answeredRate: number;
  fromInterview: number;
  manual: number;
  pendingSuggestions: number;
  importedInterviews: number;
}

export function buildCorpusStats(snapshot: CorpusSnapshot): CorpusStats {
  let answered = 0;
  let fromInterview = 0;
  let manual = 0;
  let pendingSuggestions = 0;
  for (const item of snapshot.items) {
    if (item.answer.trim() !== "") answered += 1;
    if (item.source === "interview") fromInterview += 1;
    else manual += 1;
    if (item.suggestion !== null) pendingSuggestions += 1;
  }
  const total = snapshot.items.length;
  return {
    total,
    answered,
    unanswered: total - answered,
    answeredRate: total > 0 ? round1((answered / total) * 100) : 0,
    fromInterview,
    manual,
    pendingSuggestions,
    importedInterviews: Object.keys(snapshot.importedInterviews).length,
  };
}

// —— 公司与调研 ——

export interface CompanyStats {
  total: number;
  newInRange: number;
  researched: number;
  legalChecked: number;
  laborDisputes: number;
  industries: RankedCount[];
  cities: RankedCount[];
  scales: RankedCount[];
}

export function buildCompanyStats(
  companies: readonly Company[],
  range: StatsRange,
  today: string,
  cityOf: (location: string) => string,
): CompanyStats {
  let newInRange = 0;
  let researched = 0;
  let legalChecked = 0;
  let laborDisputes = 0;
  for (const company of companies) {
    if (isInRange(company.createdAt, range, today)) newInRange += 1;
    if (company.research.trim() !== "") researched += 1;
    if (company.legal.checkedAt !== null && company.legal.checkedAt !== "") legalChecked += 1;
    if (company.legal.laborDisputeCount !== null) {
      laborDisputes += company.legal.laborDisputeCount;
    }
  }
  return {
    total: companies.length,
    newInRange,
    researched,
    legalChecked,
    laborDisputes,
    industries: buildRanking(
      companies.map((company) => company.industry),
      "未填写",
    ),
    cities: buildRanking(
      companies.map((company) => cityOf(company.city)),
      "未填写",
    ),
    scales: buildRanking(
      companies.map((company) => company.scale),
      "未填写",
    ),
  };
}

// —— 岗位画像（来源平台 / Base 地）——

const PLATFORM_LABELS: Record<string, string> = {
  zhipin: "BOSS 直聘",
  liepin: "猎聘",
  "51job": "前程无忧",
  zhaopin: "智联招聘",
  lagou: "拉勾",
  maimai: "脉脉",
  linkedin: "领英",
  indeed: "Indeed",
  kanzhun: "看准网",
};

export interface JobBreakdown {
  platforms: RankedCount[];
  cities: RankedCount[];
}

export function buildJobBreakdown(
  jobs: readonly Job[],
  cityOf: (location: string) => string,
): JobBreakdown {
  return {
    platforms: buildRanking(
      jobs.map((job) => {
        const platform = job.sourcePlatform.trim();
        return platform === "" ? "手工录入" : (PLATFORM_LABELS[platform] ?? platform);
      }),
      null,
    ),
    cities: buildRanking(
      jobs.map((job) => cityOf(job.baseLocation)),
      "未填写",
    ),
  };
}

// —— 汇总 ——

export interface DashboardInput {
  jobs: Job[];
  companies: Company[];
  interviews: Interview[];
  corpus: CorpusSnapshot;
  pipeline: PipelineConfig | null;
  tailoredCount: number;
  integrityScore: number | null;
  integrityDimensions: JobMatchDimension[] | null;
}

export interface DashboardResumeStats {
  tailoredCount: number;
  integrityScore: number | null;
  radar: ResumeRadarStats;
}

export interface DashboardStats {
  funnel: FunnelStats;
  stageDistribution: StageCount[];
  match: MatchStats;
  matchRadar: MatchRadarStats;
  interviews: InterviewStats;
  corpus: CorpusStats;
  companies: CompanyStats;
  jobs: JobBreakdown;
  resumes: DashboardResumeStats;
  newInRange: { jobs: number; companies: number; interviews: number };
}

export function buildDashboardStats(
  input: DashboardInput,
  range: StatsRange,
  today: string,
  cityOf: (location: string) => string,
): DashboardStats {
  const funnel = buildFunnel(input.jobs, input.pipeline);
  const stages = computeStageDistribution(input.jobs, input.pipeline);
  const applied = funnel.stages.find((stage) => stage.key === "applied")?.count ?? 0;
  const companyStats = buildCompanyStats(input.companies, range, today, cityOf);
  const interviewStats = buildInterviewStats(input.interviews, range, today);
  const newJobs = input.jobs.filter((job) => isInRange(job.createdAt, range, today)).length;
  return {
    funnel: {
      funnel,
      stages,
      appliedRate: input.jobs.length > 0 ? round1((applied / input.jobs.length) * 100) : null,
    },
    stageDistribution: stages,
    match: buildMatchStats(input.jobs),
    matchRadar: buildMatchRadar(input.jobs, cityOf, null),
    interviews: interviewStats,
    corpus: buildCorpusStats(input.corpus),
    companies: companyStats,
    jobs: buildJobBreakdown(input.jobs, cityOf),
    resumes: {
      tailoredCount: input.tailoredCount,
      integrityScore: input.integrityScore,
      radar: buildResumeRadar(input.integrityScore, input.integrityDimensions),
    },
    newInRange: {
      jobs: newJobs,
      companies: companyStats.newInRange,
      interviews: interviewStats.newInRange,
    },
  };
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}
