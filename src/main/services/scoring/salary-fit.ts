import { COMPONENT_LIMITS } from "./rules";
import { parseSalaryRange } from "./salary";

/** 期望区间（K/月，允许单边为空）。 */
export type ExpectedSalary = { min: number | null; max: number | null } | null;

/**
 * 实算的「实际条件」分（P6-C）：把薪资区间的算术从模型手里拿走。
 *
 * 以前 `practicalFit`（城市 / 薪资 / 工作方式）全靠模型读数——同一个岗位，换一次
 * 请求可能给出 3 分和 8 分。BossHunter 的做法（`ai/scorer.py` 的 `_salary_fit_summary`）
 * 是先把能算的部分算好、作为事实注入提示词，模型只负责解释。
 *
 * 这里只算薪资（城市 / 通勤没有确定的结构化输入），返回一段事实文本 + 建议上限分。
 * 纯函数，可在 jiti 冒烟里直跑。
 */

export interface SalaryFitSummary {
  /** 注入提示词的事实一段（模型看得懂的口径）。 */
  text: string;
  /** 薪资维度最多给几分；null = 无法判断，交回模型。 */
  capScore: number | null;
}

/**
 * @param jobRange 岗位薪资（K/月）；解析不出来时传 null。
 * @param expected 用户期望区间（K/月）；没设就传 null。
 */
export function salaryFitSummary(
  jobRange: { min: number; max: number } | null,
  expected: ExpectedSalary,
): SalaryFitSummary {
  if (jobRange === null) {
    return {
      text: "薪资：岗位薪资带无法解析（面议 / 日薪 / 写法不规范），按“未体现”处理，不要推测具体数字。",
      capScore: null,
    };
  }
  const job = `岗位薪资约 ${formatK(jobRange.min)}–${formatK(jobRange.max)}K/月`;
  const low = expected?.min ?? null;
  const high = expected?.max ?? null;
  if (low === null && high === null) {
    return {
      text: `薪资：${job}（用户没有设置期望区间，不作扣分依据）。`,
      capScore: COMPONENT_LIMITS.practicalFit,
    };
  }

  const expectedLabel =
    low !== null && high !== null
      ? `${formatK(low)}–${formatK(high)}K`
      : low !== null
        ? `不低于 ${formatK(low)}K`
        : `不高于 ${formatK(high!)}K`;

  const lo = Math.max(jobRange.min, low ?? 0);
  const hi = Math.min(jobRange.max, high ?? Number.POSITIVE_INFINITY);
  if (lo <= hi) {
    const overlapLabel =
      Number.isFinite(hi) ? `${formatK(lo)}–${formatK(hi)}K` : `${formatK(lo)}K 以上`;
    return {
      text: `薪资：${job}，与期望 ${expectedLabel} 有交集（${overlapLabel}），视为匹配。`,
      capScore: COMPONENT_LIMITS.practicalFit,
    };
  }

  if (low !== null && jobRange.max < low) {
    const gap = low - jobRange.max;
    // 差得越多扣得越狠：1K 内几乎不扣，5K 以上扣掉一半。
    const capScore = gap <= 1 ? 8 : gap <= 3 ? 5 : 3;
    return {
      text: `薪资：${job} 低于期望 ${expectedLabel}，上限比期望下限低 ${formatK(gap)}K。这是明确的缺口，实际条件分建议不超过 ${capScore}/10。`,
      capScore,
    };
  }

  return {
    text: `薪资：${job} 高于期望 ${expectedLabel}。薪资不是缺口，实际条件分按其他条件判断，不要因为“太高”扣分。`,
    capScore: COMPONENT_LIMITS.practicalFit,
  };
}

/** 把实算结果拼进提示词的一段（没有期望区间时也照样注入，免得模型乱猜）。 */
export function salaryFitPromptSection(
  jobSalaryBand: string,
  expected: ExpectedSalary,
): string {
  const summary = salaryFitSummary(parseSalaryRange(jobSalaryBand), expected);
  const lines = ["【薪资（程序实算，直接作为事实使用）】", summary.text];
  if (summary.capScore !== null && summary.capScore < COMPONENT_LIMITS.practicalFit) {
    lines.push(
      `practicalFit 这一项：薪资部分已由程序判定，你只解释城市 / 工作方式等其他条件，总分不超过 ${summary.capScore}。`,
    );
  }
  return lines.join("\n");
}

function formatK(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}
