import type {
  CompanyFilters,
  Job,
  JobPrefilterSkip,
  JobSearchFilters,
  NumberRange,
} from "@shared/types";

import { parseSalaryRange, salaryRangesOverlap } from "./salary";

/**
 * 免费预筛（P6-C）：调模型之前的确定性硬筛，零 token 成本。
 *
 * 排除条件分两个模块（与求职偏好页的分区一致）：
 * - 岗位侧：实习 / 城市 / 标题排除词 / JD 排除词 / 外包 / 招聘者活跃度 / 薪资；
 * - 企业侧：屏蔽公司 / 匿名公司 / 公司规模 / 双休 / 最晚下班 / 劳动争议。
 *
 * 每一项都能给出「为什么跳过」，写进 `Job.prefilterSkip`，在岗位表上看得见。
 * 企业侧的条件经常拿不到数据（JD 不写双休、公司规模为空、没查过司法），
 * 拿不到时按 `company.allowUnknown` 处理（默认放行：宁可漏拦，不误杀）。
 *
 * 纯函数：不读磁盘、不碰 Electron，可在 jiti 冒烟里直跑。
 */

/** 实习 / 管培信号：只扫标题（JD 里写「实习生优先」不等于岗位是实习）。 */
const INTERNSHIP_RE = /实习|intern(ship)?|管培/i;

/** 匿名公司：「某互联网公司」「一家科技企业」这类没有真名的写法。 */
const ANONYMOUS_COMPANY_RE = /^(?:[\u4e00-\u9fff]{2,4})?某.+?(?:公司|企业|集团)$/u;

/** 外包启发式（P6-C 只做启发式；厂商名单要维护，等有真实误判数据再补）。 */
const OUTSOURCING_RE = /外包|驻场|人力外包|劳务派遣|猎头|人力服务/i;

/**
 * 双休的正 / 负信号。
 *
 * 正信号先判定：JD 里常见「周末双休，杜绝 996」这种带否定的写法，
 * 让 `996` 先命中会误杀。负信号覆盖大小周 / 单休 / 排班轮休这些明确不合规的排班。
 */
const WEEKEND_POSITIVE_RE = /双休|周末休|五天工作制|周休二日|做五休二|上五休二|朝九晚六双休/;
const WEEKEND_NEGATIVE_RE = /大小周|单休|单双休|单双轮休|做六休一|上六休一|六天工作制|每周六天|大小休|排班休|轮休制|996|995/;

/** HR 活跃度文案里的渠道水印（BOSS / 猎聘 / 智联等会把平台名插进活跃度里）。 */
const HR_ACTIVE_NOISE = [
  "来自boss直聘",
  "boss直聘",
  "来自猎聘",
  "猎聘",
  "来自智联招聘",
  "智联招聘",
  "来自前程无忧",
  "前程无忧",
  "51job",
  "拉勾",
  "kanzhun",
  "直聘",
  "boss",
  "来自",
];

/** 预筛输入：岗位本体 + 公司侧的三个可判字段。 */
export interface PrefilterInput {
  title: string;
  jd: string;
  salaryBand: string;
  /** Base 地原文（如「杭州·余杭」）：「只看这些城市」用。 */
  baseLocation: string;
  companyName: string | null;
  /** 公司规模原文（`Company.scale`，如「100-499人」）；没有就空串。 */
  companyScale: string;
  /** 与员工的劳动争议案件数；null = 没调研过（按未知处理）。 */
  laborDisputeCount: number | null;
  /** 招聘者活跃度原文（如「今日活跃」「3 日内活跃」）；没有就传空串。 */
  hrActive: string;
}

/** 返回跳过原因；pass=true 表示通过预筛。 */
export function prefilter(
  input: PrefilterInput,
  filters: JobSearchFilters,
): { pass: boolean; reason: string | null } {
  const job = filters.job;
  const company = filters.company;

  /* —————————— 岗位侧 —————————— */

  // 1. 实习 / 管培
  if (!job.allowInternship && INTERNSHIP_RE.test(input.title)) {
    return skip("实习 / 管培岗位（求职偏好里未允许）");
  }

  // 2. 标题 / JD 排除词
  const titleHit = findWord(input.title, job.excludeTitleWords);
  if (titleHit !== null) return skip(`触发标题排除词：${titleHit}`);
  const jdHit = findWord(input.jd, job.excludeJdWords);
  if (jdHit !== null) return skip(`触发 JD 排除词：${jdHit}`);

  // 3. 外包 / 驻场（启发式）
  if (!job.allowOutsourcing) {
    const outsourcingHit = OUTSOURCING_RE.exec(`${input.title}\n${input.jd}`);
    if (outsourcingHit !== null) {
      return skip(`疑似外包 / 驻场（命中「${outsourcingHit[0]}」）`);
    }
  }

  // 4. HR 活跃度
  if (job.hrActiveMaxDays !== null && input.hrActive.trim() !== "") {
    const days = parseHrActiveDays(input.hrActive);
    if (days !== null && days > job.hrActiveMaxDays) {
      return skip(`招聘者活跃度过旧：${days} 天前（上限 ${job.hrActiveMaxDays} 天）`);
    }
  }

  // 5. 城市：只在「只看这些城市」打开且填了城市时生效；Base 地命不中才算不符。
  if (job.matchCities && job.cities.length > 0) {
    const location = input.baseLocation.trim().toLowerCase();
    const hit = location === "" ? undefined : job.cities.find((city) => location.includes(city.trim().toLowerCase()));
    if (location === "") {
      if (!company.allowUnknown) return skip("岗位没有 Base 地信息（偏好里不允许未知）");
    } else if (hit === undefined) {
      return skip(`Base 地不在期望城市内：${input.baseLocation}`);
    }
  }

  // 6. 薪资
  if (job.salary !== null) {
    const parsed = parseSalaryRange(input.salaryBand);
    if (parsed === null) {
      if (!job.allowUnparsedSalary) return skip("薪资面议 / 无法解析（偏好里不允许）");
    } else {
      const overlap = salaryRangesOverlap(parsed, job.salary);
      if (!overlap.pass) return skip(overlap.reason ?? "薪资区间不匹配");
    }
  }

  /* —————————— 企业侧 —————————— */

  const companyName = input.companyName ?? "";

  // 7. 屏蔽公司：归一化后完整相等（「法本」不能命中「法本文化传媒有限公司」）
  if (companyName !== "") {
    const target = normalizeCompany(companyName);
    const blocked = company.excludeCompanies.find(
      (name) => normalizeCompany(name) === target && target !== "",
    );
    if (blocked !== undefined) return skip(`触发公司屏蔽：${blocked}`);
  }

  // 8. 匿名公司（内置规则，不随偏好关闭）
  if (ANONYMOUS_COMPANY_RE.test(companyName.trim())) {
    return skip("匿名公司岗位（没有可核实的公司名）");
  }

  // 9. 公司规模
  const scaleSkip = checkCompanyScale(input.companyScale, company);
  if (scaleSkip !== null) return skip(scaleSkip);

  // 10. 双休（只能从 JD / 标题文本里识别）
  const weekendSkip = checkWeekend(`${input.title}\n${input.jd}`, company);
  if (weekendSkip !== null) return skip(weekendSkip);

  // 11. 最晚下班时间（同样只能从文本里识别）
  const offWorkSkip = checkOffWork(input.jd, company);
  if (offWorkSkip !== null) return skip(offWorkSkip);

  // 12. 劳动争议
  if (company.maxLaborDisputes !== null && input.laborDisputeCount !== null) {
    if (input.laborDisputeCount > company.maxLaborDisputes) {
      return skip(
        `公司与员工的劳动争议 ${input.laborDisputeCount} 起（上限 ${company.maxLaborDisputes} 起）`,
      );
    }
  }

  return { pass: true, reason: null };
}

/** 把预筛结论折算成落库的跳过标记（通过时返回 null，调用方用来清空旧标记）。 */
export function prefilterSkip(
  decision: { pass: boolean; reason: string | null },
  nowMs: number = Date.now(),
): JobPrefilterSkip | null {
  if (decision.pass) return null;
  return { reason: decision.reason ?? "预筛未通过", at: new Date(nowMs).toISOString() };
}

/** 预筛的输入投影：从 Job + 公司档案取，调用方不用重复拼字段。 */
export function prefilterInput(
  job: Pick<Job, "title" | "jd" | "salaryBand" | "hrActive" | "baseLocation">,
  company: { name: string; scale: string; laborDisputeCount: number | null } | null,
): PrefilterInput {
  return {
    title: job.title,
    jd: job.jd,
    salaryBand: job.salaryBand,
    baseLocation: job.baseLocation,
    companyName: company?.name ?? null,
    companyScale: company?.scale ?? "",
    laborDisputeCount: company?.laborDisputeCount ?? null,
    hrActive: job.hrActive,
  };
}

/* ———————————————————————— 企业侧判断 ———————————————————————— */

/** 公司规模：按区间交集判断；公司没填规模时按 allowUnknown 处理。 */
function checkCompanyScale(raw: string, filters: CompanyFilters): string | null {
  if (filters.scale === null) return null;
  const actual = parseCompanyScale(raw);
  if (actual === null) {
    return filters.allowUnknown ? null : "公司规模未知（偏好里不允许未知）";
  }
  if (!rangesOverlap(actual, filters.scale)) {
    return `公司规模不符：${raw.trim()}（期望 ${describeRange(filters.scale, "人")}）`;
  }
  return null;
}

/** 双休：只接受能识别为双休的 JD；文本里没有排班信息时按 allowUnknown 处理。 */
function checkWeekend(text: string, filters: CompanyFilters): string | null {
  if (filters.weekend !== "double") return null;
  const signal = parseWeekend(text);
  if (signal === "double") return null;
  if (signal === "not-double") return "不是双休（JD 里出现大小周 / 单休 / 轮休这类排班）";
  return filters.allowUnknown ? null : "JD 里没有写明双休（偏好里不允许未知）";
}

/** 最晚下班时间：解析 JD 里最晚的一个下班时点；解析不到时按 allowUnknown 处理。 */
function checkOffWork(jd: string, filters: CompanyFilters): string | null {
  if (filters.latestOffWork === null) return null;
  const latest = parseOffWorkMinutes(jd);
  const limit = filters.latestOffWork;
  if (latest === null) {
    return filters.allowUnknown ? null : "JD 里没有写明上下班时间（偏好里不允许未知）";
  }
  if (latest > limit) {
    return `下班太晚：${formatMinutes(latest)}（最晚接受 ${formatMinutes(limit)}）`;
  }
  return null;
}

/* ———————————————————————— 文本解析（纯函数） ———————————————————————— */

/**
 * 公司规模原文 → 人数区间。识别不了返回 null（= 未知）。
 *
 * 覆盖招聘站上的常见写法：「100-499人」「20-99人」「1000-9999人」「10000人以上」
 * 「少于50人」「500人」；带千分位逗号、带「名 / 位」、带「万」（如「1.5万人以上」）。
 */
export function parseCompanyScale(raw: string): NumberRange | null {
  const text = raw
    .replace(/[,，\s\u3000]+/g, "")
    .replace(/[名位]/g, "人")
    .toLowerCase();
  if (text === "") return null;

  const toNumber = (digits: string, suffix: string): number | null => {
    const value = Number(digits);
    if (!Number.isFinite(value)) return null;
    return suffix.includes("万") ? Math.round(value * 10000) : Math.round(value);
  };

  const range = /(\d+(?:\.\d+)?)(万)?人?[-~—–至到](\d+(?:\.\d+)?)(万)?人/.exec(text);
  if (range !== null) {
    const min = toNumber(range[1]!, range[2] ?? "");
    const max = toNumber(range[3]!, range[4] ?? range[2] ?? "");
    if (min === null || max === null) return null;
    return min <= max ? { min, max } : { min: max, max: min };
  }

  const above = /(\d+(?:\.\d+)?)(万)?人(?:以上|及以上|\+|起)/.exec(text);
  if (above !== null) {
    const min = toNumber(above[1]!, above[2] ?? "");
    return min === null ? null : { min, max: null };
  }

  const below = /(?:少于|小于|不足|低于)(\d+(?:\.\d+)?)(万)?人/.exec(text);
  if (below !== null) {
    const max = toNumber(below[1]!, below[2] ?? "");
    return max === null ? null : { min: null, max };
  }

  const single = /(\d+(?:\.\d+)?)(万)?人/.exec(text);
  if (single !== null) {
    const value = toNumber(single[1]!, single[2] ?? "");
    return value === null ? null : { min: value, max: value };
  }

  return null;
}

/**
 * 双休识别：`double`（明确双休）/ `not-double`（大小周、单休、轮休…）/ `unknown`。
 * 正信号优先判定，见 `WEEKEND_POSITIVE_RE` 的注释。
 */
export function parseWeekend(text: string): "double" | "not-double" | "unknown" {
  if (text.trim() === "") return "unknown";
  if (WEEKEND_POSITIVE_RE.test(text)) return "double";
  if (WEEKEND_NEGATIVE_RE.test(text)) return "not-double";
  return "unknown";
}

/** 中文数字（只覆盖上下班时间会用到的一到十二）。 */
const CHINESE_HOUR: Record<string, number> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  十一: 11,
  十二: 12,
};

/**
 * 从业文本里解析「最晚下班时点」（分钟数，如 18:30 = 1110）。解析不到返回 null。
 *
 * 只认明确的时间段，取所有候选里最晚的那个：
 * - `9:00-18:30`、`9：00~18：00`、`09:30—19:00`；
 * - `9点-18点`、`9点半到6点半`（结束时不大于开始时时自动按 12 小时制补 12 小时）；
 * - `朝九晚六` / `早九晚六`。
 * 不认「弹性」「不打卡」这类无法量化的写法——那属于未知。
 */
export function parseOffWorkMinutes(text: string): number | null {
  if (text.trim() === "") return null;
  const ends: number[] = [];

  const clock = /(\d{1,2})\s*[:：]\s*(\d{2})\s*[-~—–至到]\s*(\d{1,2})\s*[:：]\s*(\d{2})/g;
  for (let match = clock.exec(text); match !== null; match = clock.exec(text)) {
    const start = Number(match[1]) * 60 + Number(match[2]);
    const end = Number(match[3]) * 60 + Number(match[4]);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    ends.push(adjustEnd(start, end));
  }

  const dot = /(\d{1,2})\s*点(半|\d{1,2}分?)?\s*[-~—–至到]\s*(\d{1,2})\s*点(半|\d{1,2}分?)?/g;
  for (let match = dot.exec(text); match !== null; match = dot.exec(text)) {
    const start = Number(match[1]) * 60 + minutesOf(match[2] ?? "");
    const end = Number(match[3]) * 60 + minutesOf(match[4] ?? "");
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    ends.push(adjustEnd(start, end));
  }

  const chinese = /[朝早]([一二两三四五六七八九十]{1,2})\s*[晚]([一二两三四五六七八九十]{1,2})/.exec(text);
  if (chinese !== null) {
    const start = CHINESE_HOUR[chinese[1]!];
    const end = CHINESE_HOUR[chinese[2]!];
    if (start !== undefined && end !== undefined) ends.push(adjustEnd(start * 60, end * 60));
  }

  return ends.length === 0 ? null : Math.max(...ends);
}

/** `半` → 30 分钟；`30` / `30分` → 30 分钟。 */
function minutesOf(part: string): number {
  if (part === "半") return 30;
  const digits = /\d{1,2}/.exec(part);
  return digits === null ? 0 : Math.min(59, Number(digits[0]));
}

/** 上午到下午跨 12 小时：「9 点-6 点」的 6 点其实是 18 点。 */
function adjustEnd(start: number, end: number): number {
  return end <= start ? end + 12 * 60 : end;
}

/** 分钟数 → `HH:MM`（用于回执）。 */
export function formatMinutes(minutes: number): string {
  const hour = Math.floor(minutes / 60) % 24;
  const minute = minutes % 60;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** 区间是否有交集（单边为空 = 那一边不限）。 */
export function rangesOverlap(
  left: { min: number | null; max: number | null },
  right: { min: number | null; max: number | null },
): boolean {
  if (left.max !== null && right.min !== null && left.max < right.min) return false;
  if (right.max !== null && left.min !== null && left.min > right.max) return false;
  return true;
}

/** 区间的人话描述（回执里用）。 */
function describeRange(range: NumberRange, unit: string): string {
  if (range.min !== null && range.max !== null) return `${range.min}-${range.max}${unit}`;
  if (range.min !== null) return `${range.min}${unit}以上`;
  if (range.max !== null) return `${range.max}${unit}以下`;
  return "不限";
}

function skip(reason: string): { pass: boolean; reason: string } {
  return { pass: false, reason };
}

/**
 * 排除词匹配：大小写不敏感的子串匹配。逐条找，返回第一条命中的原文
 * （回执里原样引用用户写的词，比回显小写版更容易对上）。
 */
function findWord(text: string, words: string[]): string | null {
  if (words.length === 0 || text === "") return null;
  const lower = text.toLowerCase();
  for (const word of words) {
    const trimmed = word.trim();
    if (trimmed === "") continue;
    if (lower.includes(trimmed.toLowerCase())) return trimmed;
  }
  return null;
}

/**
 * 公司名归一化（P6-C）：NFKC + 小写 + 去标点空白 + 去法人后缀。
 *
 * 为什么要求完整相等而不是包含：用户填「法本」是想屏蔽法本信息，但「法本文化传媒」
 * 是另一家公司；包含匹配会连带误杀（BossHunter `matching_blocked_company` 的教训）。
 */
export function normalizeCompany(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/[·・,，.。、/\\（）()【】\[\]「」《》"':：;；!！?？]/g, "")
    .replace(/(股份有限公司|有限责任公司|有限公司|集团|公司)$/u, "");
}

/**
 * HR 活跃度 → 「最多多少天前活跃」。无法识别返回 null（不据此拦）。
 *
 * `刚刚 / 今日 = 0`、`N 日内 = N`、`N 周内 = 7N`、`N 月内 = 30N`、`半年前 = 181`
 * （「半年前」是超过半年，阈值 180 天上不该被当成「正好 180 天」）。
 */
export function parseHrActiveDays(raw: string): number | null {
  let text = raw.trim().toLowerCase();
  if (text === "") return null;
  for (const noise of HR_ACTIVE_NOISE) text = text.split(noise).join("");
  text = text.replace(/\s+/g, "");
  if (text === "") return null;
  if (text.includes("刚刚") || text.includes("今日")) return 0;

  const patterns: [RegExp, number][] = [
    [/(\d+)\s*日内/, 1],
    [/(\d+)\s*周内/, 7],
    [/(\d+)\s*月内/, 30],
    [/(\d+)\s*年内/, 365],
  ];
  for (const [pattern, unitDays] of patterns) {
    const match = pattern.exec(text);
    if (match?.[1] !== undefined) return Number(match[1]) * unitDays;
  }
  if (text.includes("本周")) return 7;
  if (text.includes("本月")) return 30;
  if (text.includes("半年前")) return 181;
  if (text.includes("半年")) return 180;
  if (text.includes("昨天")) return 1;
  return null;
}
