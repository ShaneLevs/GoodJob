import type { JobMatchCapKind } from "@shared/types";

import { CAP_LIMITS, COMPONENT_LIMITS, type ComponentKey, type ReportOutput } from "./rules";

/**
 * 评分二次复核的合并（P6-D）。
 *
 * 只在总分落临界带（68–79）且用户开了 `scoring.secondReview` 时触发一次独立复核，
 * 然后把两份结果合成一份再落库。算法照 BossHunter `ai/scorer.py:_merge_review_results`：
 *
 * 1. 逐维取 `floor((首次 + 复核) / 2)`；
 * 2. 目标总分取 `floor((首次和 + 复核和 + 1) / 2)`（四舍五入），
 *    差额逐个补给「两次相加为奇数」的维度（每维最多 +1）；
 * 3. 封顶取并集（最终分是 `min(raw, *caps)`，并集天然等于取严）；
 * 4. hardGaps 取并集去重；文字字段优先用复核版（首次为空时回落首次）。
 *
 * 为什么不是简单平均：单纯 `floor` 每维都会向下丢分，五次取整后总分可能比两份平均
 * 低 2–3 分，临界带里的判断会被系统性地压低。补余数让清单「总和守恒」。
 *
 * 纯函数：不读磁盘、不碰模型，可在 jiti 冒烟里直跑。
 */

const KEYS = Object.keys(COMPONENT_LIMITS) as ComponentKey[];

export function mergeReviewOutputs(first: ReportOutput, review: ReportOutput): ReportOutput {
  const halves: Partial<Record<ComponentKey, number>> = {};
  let floorSum = 0;
  for (const key of KEYS) {
    const value = Math.floor((first[key].score + review[key].score) / 2);
    halves[key] = value;
    floorSum += value;
  }

  const firstRaw = KEYS.reduce((sum, key) => sum + first[key].score, 0);
  const reviewRaw = KEYS.reduce((sum, key) => sum + review[key].score, 0);
  // 两份平均分的四舍五入：`floor((a + b + 1) / 2)` 对整数等价于 `round((a+b)/2)`。
  const target = Math.floor((firstRaw + reviewRaw + 1) / 2);
  let remainder = target - floorSum;

  for (const key of KEYS) {
    if (remainder <= 0) break;
    // 只补给「两数之和为奇数」的维度：那些正好被 floor 丢掉 0.5 的地方。
    if ((first[key].score + review[key].score) % 2 === 1) {
      halves[key] = (halves[key] ?? 0) + 1;
      remainder -= 1;
    }
  }
  // 极端情况下（两份分数差异让奇数维不够补）把余数顺着放，保证总和守恒。
  // 每维仍有上限，放不下就丢掉——但两份分都在各自上限内，floor 平均 + 至多 1 不会越界。
  for (const key of KEYS) {
    if (remainder <= 0) break;
    const limit = COMPONENT_LIMITS[key];
    const used = first[key].score + review[key].score;
    const current = halves[key] ?? 0;
    const capByInputs = Math.floor(used / 2) + (used % 2);
    if (current < Math.min(limit, capByInputs)) {
      halves[key] = current + 1;
      remainder -= 1;
    }
  }

  const caps = unionCaps(first.caps, review.caps);
  const hardGaps = unionStrings(first.hardGaps, review.hardGaps);

  return {
    roleSummary: pickText(review.roleSummary, first.roleSummary),
    coreDuties: mergeComponent(first.coreDuties, review.coreDuties, halves.coreDuties ?? 0),
    transferableEvidence: mergeComponent(
      first.transferableEvidence,
      review.transferableEvidence,
      halves.transferableEvidence ?? 0,
    ),
    hardRequirements: mergeComponent(
      first.hardRequirements,
      review.hardRequirements,
      halves.hardRequirements ?? 0,
    ),
    toolsIndustry: mergeComponent(first.toolsIndustry, review.toolsIndustry, halves.toolsIndustry ?? 0),
    practicalFit: mergeComponent(first.practicalFit, review.practicalFit, halves.practicalFit ?? 0),
    caps,
    hardGaps,
    summaryReason: pickText(review.summaryReason, first.summaryReason),
    missing: pickText(review.missing, first.missing),
  };
}

/**
 * 二次复核是否该触发：只在「用户开了」且「首次总分落临界带」时为 true。
 * 临界带取闭区间 `[68, 79]`——低于 68 复核也救不回来，高于 79 已经够好。
 */
export function shouldSecondReview(
  enabled: boolean,
  score: number,
  band: { min: number; max: number } = SECOND_REVIEW_BAND,
): boolean {
  return enabled && score >= band.min && score <= band.max;
}

export const SECOND_REVIEW_BAND = { min: 68, max: 79 } as const;

function mergeComponent(
  first: { score: number; evidence: string },
  review: { score: number; evidence: string },
  mergedScore: number,
): { score: number; evidence: string } {
  return { score: mergedScore, evidence: pickText(review.evidence, first.evidence) };
}

/** 封顶取并集：同 kind 保留更严（更低）的上限，并合并出现过的理由。 */
function unionCaps(first: ReportOutput["caps"], review: ReportOutput["caps"]): ReportOutput["caps"] {
  const byKind = new Map<JobMatchCapKind, { maxScore: number; reason: string }>();
  for (const cap of [...first, ...review]) {
    const existing = byKind.get(cap.kind);
    if (existing === undefined) {
      byKind.set(cap.kind, { maxScore: CAP_LIMITS[cap.kind], reason: cap.reason });
      continue;
    }
    byKind.set(cap.kind, {
      maxScore: Math.min(existing.maxScore, CAP_LIMITS[cap.kind]),
      reason: existing.reason === "" ? cap.reason : existing.reason,
    });
  }
  // 报告的 caps 由程序从 kind 查表得到上限（模型输出里本来也只有 kind + reason）。
  return [...byKind.keys()].map((kind) => ({ kind, reason: byKind.get(kind)?.reason ?? "" }));
}

function unionStrings(first: string[], review: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of [...first, ...review]) {
    const trimmed = item.trim();
    if (trimmed === "" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.slice(0, 10);
}

function pickText(preferred: string, fallback: string): string {
  return preferred.trim() === "" ? fallback : preferred;
}
