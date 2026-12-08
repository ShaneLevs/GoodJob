/**
 * 月薪区间解析（P6-C）。
 *
 * 薪资带是自由文本，各家写法都不一样；预筛要用它做区间比较，所以必须先把常见写法
 * 归一成「月薪 K」。**日薪 / 周薪 / 时薪显式视为无法解析**：把「200-300 元/天」
 * 读成 0.2K 会把正当的实习岗位误杀（BossHunter `ai/prefilter.py` 的教训）。
 *
 * 支持：
 * - `25-40K` / `25-40k·16薪` / `25k-40k` / `25-40`
 * - `1.5-2.5万` / `15-25万/年`（÷12）/ `年薪 30-50 万`
 * - `3000-5000元` / `3-5千`
 * - 单个值：`30K` / `2万`
 *
 * 不支持（返回 null，由调用方按 filters.allowUnparsedSalary 决定放行）：
 * - 日 / 周 / 时薪；「面议」「薪资面议」；只有数字没有单位的区间。
 */

/** 月薪区间，单位 K（千元 / 月）。 */
export interface SalaryRangeK {
  min: number;
  max: number;
}

/** 时间单位不是「月」的信号：一律当无法解析，交给调用方放行，避免误杀。 */
const NON_MONTHLY_RE =
  /[/／]\s*(?:天|日|周|星期|小时|时)|每\s*(?:天|日|周|星期|小时|时)|日薪|周薪|时薪|日结|按天/;

/** 年薪（需要 ÷12）。 */
const YEARLY_RE = /[/／]\s*(?:年|12\s*个月)|年薪|一年/;

/** 「面议」这类没有数值的写法。 */
const NEGOTIABLE_RE = /面议|待定|详谈|议定/;

/**
 * 解析薪资带为月薪区间（单位 K）。无法确定时返回 null。
 *
 * 规则按「先看单位，再看数值」的顺序：先排除非月薪 / 面议，再按 K / 万 / 千 / 元
 * 换算，最后按是否年薪折算。
 */
export function parseSalaryRange(text: string): SalaryRangeK | null {
  const raw = typeof text === "string" ? text.trim() : "";
  if (raw === "") return null;
  const normalized = raw.replace(/\u3000/g, " ").replace(/\s+/g, " ");
  if (NEGOTIABLE_RE.test(normalized)) return null;
  if (NON_MONTHLY_RE.test(normalized)) return null;

  const yearly = YEARLY_RE.test(normalized);
  const body = normalized.replace(/薪|·\s*\d+\s*薪|\d+\s*薪/gi, " ");

  const range = parseRange(body);
  if (range !== null) {
    return yearly ? divideByYear(range) : range;
  }
  const single = parseSingle(body);
  if (single !== null) return yearly ? divideByYear(single) : single;
  return null;
}

/** `25-40K` / `1.5-2.5万` / `3-5千` / `3000-5000元`：两端共用末位单位。 */
function parseRange(text: string): SalaryRangeK | null {
  const match = /(\d+(?:\.\d+)?)\s*([kK千万])?\s*[-~—–至]\s*(\d+(?:\.\d+)?)\s*([kK千万])?\s*(元)?/.exec(
    text,
  );
  if (match === null) return null;
  const low = match[1];
  const lowUnit = match[2];
  const high = match[3];
  const highUnit = match[4];
  const yuanSuffix = match[5];
  if (low === undefined || high === undefined) return null;

  // 无单位也无「元」：不足以判断币种（可能是 15-25 的月数，也可能是 15-25K）。
  // 例外：两个数都不小于 1000 时只可能是元（8000-12000），按元处理。
  const unitless = lowUnit === undefined && highUnit === undefined && yuanSuffix === undefined;
  if (unitless && (Number(low) < 1000 || Number(high) < 1000)) return null;

  // 两端只有一端带单位时，另一端沿用（「1-2万」「25k-40」）。
  const unit = highUnit ?? lowUnit ?? "元";
  const lowK = toK(low, lowUnit ?? unit);
  const highK = toK(high, highUnit ?? unit);
  if (lowK === null || highK === null) return null;
  return finish(lowK, highK);
}

/** 单个值：`30K` / `2万` / `8000元`。 */
function parseSingle(text: string): SalaryRangeK | null {
  const match = /(\d+(?:\.\d+)?)\s*([kK千万])|(\d{4,})\s*元/.exec(text);
  if (match === null) return null;
  if (match[1] !== undefined) {
    const value = toK(match[1], match[2] ?? "");
    return value === null ? null : finish(value, value);
  }
  const value = toK(match[3] ?? "", "元");
  return value === null ? null : finish(value, value);
}

/** 数值 + 单位 → K；单位不认识（或数值离谱）返回 null。 */
function toK(value: string, unit: string): number | null {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  switch (unit) {
    case "K":
    case "k":
      return amount;
    case "万":
      return amount * 10;
    case "千":
      return amount;
    case "元":
      // 元 → K：3000 元 = 3K。低于 100 的「元」多半不是月薪（是日薪漏网），判为不确定。
      return amount >= 100 ? amount / 1000 : null;
    default:
      return null;
  }
}

function divideByYear(range: SalaryRangeK): SalaryRangeK | null {
  const low = range.min / 12;
  const high = range.max / 12;
  if (low <= 0) return null;
  return finish(low, high);
}

/** 收尾：排序、保留一位小数、过滤明显离谱的值（月薪 0.1K 以下 / 2000K 以上）。 */
function finish(low: number, high: number): SalaryRangeK {
  const min = Math.round(Math.min(low, high) * 10) / 10;
  const max = Math.round(Math.max(low, high) * 10) / 10;
  return { min: Math.max(0.1, min), max: Math.min(2000, max) };
}

/**
 * 区间是否与期望区间有交集（含端点相等）。
 *
 * 判断口径（对齐 BossHunter `ai/prefilter.py` 的 salary_filter_result）：
 * - 岗位上限 < 期望下限 → 太低，拦；
 * - 岗位下限 > 期望上限 × 1.5 → 远超期望，拦（报价已经比心理上限高 50% 以上，
 *   多半是级别不匹配，投了也聊不下去）；
 * - 其余（有交集、或略高于期望上限）→ 通过。
 *
 * 期望区间允许单边为空（只填下限 = 至少这么多，只填上限 = 至多这么多）。
 */
export function salaryRangesOverlap(
  job: SalaryRangeK,
  expected: { min: number | null; max: number | null },
): { pass: boolean; reason: string | null } {
  const low = expected.min ?? 0;
  const high = expected.max ?? 0;
  if (low <= 0 && high <= 0) return { pass: true, reason: null };
  const ceiling = high > 0 ? high * 1.5 : 0;
  if (low > 0 && job.max < low) {
    return {
      pass: false,
      reason: `薪资低于期望：岗位上限 ${formatK(job.max)}K < 期望下限 ${formatK(low)}K`,
    };
  }
  if (ceiling > 0 && job.min > ceiling) {
    return {
      pass: false,
      reason: `薪资远超期望：岗位下限 ${formatK(job.min)}K > 期望上限 ${formatK(high)}K × 1.5`,
    };
  }
  return { pass: true, reason: null };
}

function formatK(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}
