import type { Job, JobSearchPreferences, PipelineConfig } from "@shared/types";

/**
 * 求职漏斗（P6 §9）：由 timeline + 匹配度报告纯函数派生，不加持久化字段。
 *
 * 四段（对齐 BossHunter 用 `score_reason` 前缀区分淘汰原因的思路，但我们的数据更全）：
 * - 已建档：所有岗位；
 * - 已投递：timeline 里出现任一「非初始」阶段，或任何终态；
 * - 有回复：时间线里出现过「简历通过 / 笔试 / 面试中」这类推进阶段（即投递之后还有一条）；
 * - 面试 / Offer：阶段名或终态里带「面试」「Offer」。
 *
 * 阶段名是用户可改的（流水线），所以这里按「位置」判断，而不是按名字硬编码：
 * 第一个阶段视作起点（通常是「已投递」），之后任意一条就是「有回复」。
 */

export interface FunnelStage {
  key: "created" | "applied" | "replied" | "interview" | "offer";
  label: string;
  count: number;
  /** 相对上一段的转化率（百分比，四舍五入）；第一段为 null。 */
  rate: number | null;
}

export interface FunnelSummary {
  stages: FunnelStage[];
  /** 最低匹配分以下但已经投递的数量（用来说明「分数不是门槛」）。 */
  lowScoreApplied: number;
}

const INTERVIEW_RE = /面试|interview/i;
const OFFER_RE = /offer|录用|意向/i;

export function buildFunnel(
  jobs: Job[],
  pipeline: PipelineConfig | null,
  prefs: JobSearchPreferences | null,
): FunnelSummary {
  const stages = pipeline?.stages ?? [];
  const startIndex = 0;

  let applied = 0;
  let replied = 0;
  let interviewed = 0;
  let offered = 0;
  let lowScoreApplied = 0;
  const minScore = prefs?.scoring.minMatchScore ?? null;

  for (const job of jobs) {
    if (job.timeline.length === 0) continue;
    applied += 1;
    if (minScore !== null && job.matchReport !== null && job.matchReport.score < minScore) {
      lowScoreApplied += 1;
    }

    const indexes = job.timeline.map((entry) => stageIndexOf(stages, entry.stage));
    const furthest = Math.max(...indexes.map((index) => (index < 0 ? 0 : index)));
    // 有回复 = 至少走到起点之后的某个阶段（阶段名认不出来时也按「投过」算，不虚增）。
    if (furthest > startIndex) replied += 1;

    const stageNames = job.timeline.map((entry) => entry.stage).join(" ");
    if (INTERVIEW_RE.test(stageNames) || indexes.some((index) => isInterview(stages[index]?.name))) {
      interviewed += 1;
    }
    if (
      job.offer !== null ||
      OFFER_RE.test(stageNames) ||
      indexes.some((index) => isOffer(stages[index]?.name))
    ) {
      offered += 1;
    }
  }

  const rows: FunnelStage[] = [
    { key: "created", label: "已建档", count: jobs.length, rate: null },
    { key: "applied", label: "已投递", count: applied, rate: ratio(applied, jobs.length) },
    { key: "replied", label: "有回复", count: replied, rate: ratio(replied, applied) },
    { key: "interview", label: "面试", count: interviewed, rate: ratio(interviewed, replied) },
    { key: "offer", label: "Offer", count: offered, rate: ratio(offered, interviewed) },
  ];
  return { stages: rows, lowScoreApplied };
}

/** 阶段在流水线里的下标；不在流水线里（用户删了阶段）返回 -1。 */
function stageIndexOf(stages: PipelineConfig["stages"], name: string): number {
  return stages.findIndex((stage) => stage.name === name);
}

function isInterview(name: string | undefined): boolean {
  return name !== undefined && INTERVIEW_RE.test(name);
}

function isOffer(name: string | undefined): boolean {
  return name !== undefined && OFFER_RE.test(name);
}

function ratio(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.round((part / whole) * 100);
}
