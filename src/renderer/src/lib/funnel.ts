import type { Job, PipelineConfig } from "@shared/types";

/**
 * 求职漏斗（P6 §9）：由 timeline + 流水线纯函数派生，不加持久化字段。
 *
 * 行直接对应流水线的阶段与顺序：第一行是「已建档」（全部岗位），后面每个流水线
 * 阶段一行，不再硬编码「已投递 / 有回复 / 面试 / Offer」或按阶段名匹配。
 * - 非终态阶段：累计计数——岗位时间线里最靠后的非终态阶段下标 >= 该阶段下标即算到达
 *   （中间跳过的阶段按经过处理，保证漏斗单调递减）；
 * - 终态阶段：按实际到达该终态计数（不把「未通过」这类终态当成推进到更后面的阶段）；
 *   终态没有「转化率」语义（分母不是上一段），rate 固定 null。
 * - 时间线非空但阶段名都不在当前流水线里（改过阶段名）：按进入第一个
 *   非终态阶段处理，不让人在漏斗里凭空消失。
 */

export interface FunnelStage {
  key: string;
  label: string;
  count: number;
  /** 相对上一行的转化率（百分比，四舍五入）；第一段与终态阶段为 null。 */
  rate: number | null;
}

export interface FunnelSummary {
  stages: FunnelStage[];
}

export function buildFunnel(jobs: Job[], pipeline: PipelineConfig | null): FunnelSummary {
  const stages = pipeline?.stages ?? [];
  const rows: FunnelStage[] = [
    { key: "created", label: "已建档", count: jobs.length, rate: null },
  ];
  if (stages.length === 0) return { stages: rows };

  // 每个岗位最靠后的非终态阶段下标；以及到达过哪些终态（阶段下标）。
  const furthest = new Array<number>(jobs.length).fill(-1);
  const finalHits = new Map<number, number>();
  const firstNonFinalIndex = stages.findIndex((stage) => !stage.final);

  for (let jobIndex = 0; jobIndex < jobs.length; jobIndex += 1) {
    const job = jobs[jobIndex];
    if (job === undefined) continue;
    const seenFinal = new Set<number>();
    let recognized = false;
    for (const entry of job.timeline) {
      const index = stages.findIndex((stage) => stage.name === entry.stage);
      if (index < 0) continue;
      const stage = stages[index];
      if (stage === undefined) continue;
      recognized = true;
      if (stage.final) {
        seenFinal.add(index);
      } else if (index > furthest[jobIndex]!) {
        furthest[jobIndex] = index;
      }
    }
    for (const index of seenFinal) {
      finalHits.set(index, (finalHits.get(index) ?? 0) + 1);
    }
    // 时间线非空但一条都不在当前流水线里（阶段名已改）：按进入第一个非终态阶段算，
    // 保证漏斗里不会凭空少人。只到过终态的岗位不强行补算前面的阶段。
    if (job.timeline.length > 0 && !recognized && firstNonFinalIndex >= 0) {
      furthest[jobIndex] = firstNonFinalIndex;
    }
  }

  let previousNonFinal = jobs.length;
  for (let index = 0; index < stages.length; index += 1) {
    const stage = stages[index];
    if (stage === undefined) continue;
    let count: number;
    if (stage.final) {
      count = finalHits.get(index) ?? 0;
    } else {
      count = 0;
      for (const reached of furthest) {
        if (reached >= index) count += 1;
      }
    }
    rows.push({
      key: `stage:${index}`,
      label: stage.name,
      count,
      // 终态是分流终点，不是上一段的下一步：不给转化率，避免出现 > 100% 的数字。
      rate: stage.final ? null : ratio(count, previousNonFinal),
    });
    if (!stage.final) previousNonFinal = count;
  }
  return { stages: rows };
}

function ratio(part: number, whole: number): number | null {
  if (whole <= 0) return null;
  return Math.round((part / whole) * 100);
}
