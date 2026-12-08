import type { Job, JobPrefilterSkip, JobSearchFilters } from "@shared/types";

import { parseSalaryRange, salaryRangesOverlap } from "./salary";

/**
 * 免费预筛（P6-C）：调模型之前的确定性硬筛，零 token 成本。
 *
 * 顺序照 BossHunter `ai/prefilter.py:quick_score`（实习 → 屏蔽公司 → 匿名公司 →
 * 标题排除词 → JD 排除词 → HR 活跃度 → 薪资），每一项都能给出「为什么跳过」，
 * 写进 `Job.prefilterSkip`，在岗位表上看得见。
 *
 * 纯函数：不读磁盘、不碰 Electron，可在 jiti 冒烟里直跑。
 */

/** 实习 / 管培信号：只扫标题（JD 里写「实习生优先」不等于岗位是实习）。 */
const INTERNSHIP_RE = /实习|intern(ship)?|管培/i;

/** 匿名公司：「某互联网公司」「一家科技企业」这类没有真名的写法。 */
const ANONYMOUS_COMPANY_RE = /^(?:[\u4e00-\u9fff]{2,4})?某.+?(?:公司|企业|集团)$/u;

/** 外包启发式（P6-C 只做启发式；厂商名单要维护，等有真实误判数据再补）。 */
const OUTSOURCING_RE = /外包|驻场|人力外包|劳务派遣|猎头|人力服务/i;

/** HR 活跃度文案里的渠道水印（BOSS 会把「来自 BOSS 直聘」插进活跃度里）。 */
const HR_ACTIVE_NOISE = ["来自boss直聘", "boss直聘", "kanzhun", "直聘", "boss", "来自"];

/** 返回跳过原因；pass=true 表示通过预筛。 */
export function prefilter(
  input: {
    title: string;
    jd: string;
    salaryBand: string;
    companyName: string | null;
    /** 招聘者活跃度原文（如「今日活跃」「3 日内活跃」）；没有就传空串。 */
    hrActive: string;
  },
  filters: JobSearchFilters,
): { pass: boolean; reason: string | null } {
  // 1. 实习 / 管培
  if (!filters.allowInternship && INTERNSHIP_RE.test(input.title)) {
    return skip("实习 / 管培岗位（求职偏好里未允许）");
  }

  // 2. 屏蔽公司：归一化后完整相等（「法本」不能命中「法本文化传媒有限公司」）
  const companyName = input.companyName ?? "";
  if (companyName !== "") {
    const target = normalizeCompany(companyName);
    const blocked = filters.excludeCompanies.find(
      (name) => normalizeCompany(name) === target && target !== "",
    );
    if (blocked !== undefined) return skip(`触发公司屏蔽：${blocked}`);
  }

  // 3. 匿名公司
  if (ANONYMOUS_COMPANY_RE.test(companyName.trim())) {
    return skip("匿名公司岗位（没有可核实的公司名）");
  }

  // 4. 标题 / JD 排除词
  const titleHit = findWord(input.title, filters.excludeTitleWords);
  if (titleHit !== null) return skip(`触发标题排除词：${titleHit}`);
  const jdHit = findWord(input.jd, filters.excludeJdWords);
  if (jdHit !== null) return skip(`触发 JD 排除词：${jdHit}`);

  // 5. 外包 / 驻场（启发式）
  if (!filters.allowOutsourcing) {
    const outsourcingHit = OUTSOURCING_RE.exec(`${input.title}\n${input.jd}`);
    if (outsourcingHit !== null) {
      return skip(`疑似外包 / 驻场（命中「${outsourcingHit[0]}」）`);
    }
  }

  // 6. HR 活跃度
  if (filters.hrActiveMaxDays !== null && input.hrActive.trim() !== "") {
    const days = parseHrActiveDays(input.hrActive);
    if (days !== null && days > filters.hrActiveMaxDays) {
      return skip(`招聘者活跃度过旧：${days} 天前（上限 ${filters.hrActiveMaxDays} 天）`);
    }
  }

  // 7. 薪资
  if (filters.salary !== null) {
    const parsed = parseSalaryRange(input.salaryBand);
    if (parsed === null) {
      if (!filters.allowUnparsedSalary) return skip("薪资面议 / 无法解析（偏好里不允许）");
    } else {
      const overlap = salaryRangesOverlap(parsed, filters.salary);
      if (!overlap.pass) return skip(overlap.reason ?? "薪资区间不匹配");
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

/** 预筛的输入投影：从 Job + 公司名取，调用方不用重复拼字段。 */
export function prefilterInput(
  job: Pick<Job, "title" | "jd" | "salaryBand" | "hrActive">,
  companyName: string | null,
): Parameters<typeof prefilter>[0] {
  return {
    title: job.title,
    jd: job.jd,
    salaryBand: job.salaryBand,
    companyName,
    hrActive: job.hrActive,
  };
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
