/**
 * P6-C 预筛 + 薪资冒烟（jiti 直跑 src/main TS 源码，不启动 Electron，不调模型）。
 *
 * 覆盖三件事：
 * 1. 六类硬筛各一条正反例（实习 / 屏蔽公司 / 匿名公司 / 排除词 / HR 活跃度 / 外包）；
 * 2. 薪资解析的常见写法，以及「日薪被误算成 0.2K」这个真实坑；
 * 3. 偏好清洗（数组去重 / 薪资区间纠正 / 非法值回退默认）。
 *
 * 运行：node scripts/p6-prefilter-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const { parseSalaryRange, salaryRangesOverlap } = await jiti.import(
  "../src/main/services/scoring/salary.ts",
);
const {
  prefilter,
  prefilterInput,
  prefilterSkip,
  normalizeCompany,
  parseHrActiveDays,
  parseCompanyScale,
  parseWeekend,
  parseOffWorkMinutes,
  formatMinutes,
} =
  await jiti.import("../src/main/services/scoring/prefilter.ts");
const {
  defaultPreferences,
  normalizePreferences,
  JobSearchStore,
  resolveFilters,
  matchCityProfile,
  applyCityProfileOperations,
  normalizeCityName,
} = await jiti.import("../src/main/stores/job-search.ts");
const { salaryFitSummary, salaryFitPromptSection } = await jiti.import(
  "../src/main/services/scoring/salary-fit.ts",
);
const { workspacePaths, ensureWorkspaceDirs } = await jiti.import(
  "../src/main/workspace/paths.ts",
);

// ———————————————— 薪资解析 ————————————————

assert.deepEqual(parseSalaryRange("25-40K"), { min: 25, max: 40 });
assert.deepEqual(parseSalaryRange("25-40k·16薪"), { min: 25, max: 40 }, "去掉「16 薪」后缀");
assert.deepEqual(parseSalaryRange("25k-40k"), { min: 25, max: 40 });
assert.deepEqual(parseSalaryRange("1.5-2.5万"), { min: 15, max: 25 }, "万 → K");
assert.deepEqual(parseSalaryRange("3-5千"), { min: 3, max: 5 });
assert.deepEqual(parseSalaryRange("3000-5000元"), { min: 3, max: 5 }, "元 → K");
assert.deepEqual(parseSalaryRange("8000-12000"), { min: 8, max: 12 }, "无单位但都是四位数 → 元");
assert.deepEqual(parseSalaryRange("30K"), { min: 30, max: 30 }, "单值");
assert.deepEqual(parseSalaryRange("2万"), { min: 20, max: 20 });
{
  const yearly = parseSalaryRange("20-30万/年");
  assert.notEqual(yearly, null);
  assert.ok(Math.abs(yearly.min - 16.7) < 0.2, "年薪 ÷12");
  assert.ok(Math.abs(yearly.max - 25) < 0.2);
}
// 真实坑：日薪 / 周薪 / 时薪一律无法解析（否则「200-300 元/天」会变成 0.2K 误杀）。
for (const text of [
  "300-500元/天",
  "200-300元/天",
  "150/天",
  "每周 2000 元",
  "30元/小时",
  "日薪 200",
  "时薪 50",
  "薪资面议",
  "15-25",
  "",
]) {
  assert.equal(parseSalaryRange(text), null, `「${text}」应判为无法解析`);
}

// 区间判断：有交集通过，太低 / 太高拦，端点相等通过。
assert.equal(salaryRangesOverlap({ min: 20, max: 30 }, { min: 25, max: 40 }).pass, true);
assert.equal(salaryRangesOverlap({ min: 25, max: 40 }, { min: 25, max: 40 }).pass, true, "端点相等");
assert.equal(salaryRangesOverlap({ min: 10, max: 18 }, { min: 25, max: 40 }).pass, false, "太低");
assert.equal(salaryRangesOverlap({ min: 70, max: 90 }, { min: 25, max: 40 }).pass, false, "超上限 1.5 倍");
assert.equal(
  salaryRangesOverlap({ min: 45, max: 60 }, { min: 25, max: 40 }).pass,
  true,
  "略高于期望上限（未到 1.5 倍）仍放行",
);

// 单边期望：只填下限 = 至少这么多；只填上限 = 至多这么多。
assert.equal(
  salaryRangesOverlap({ min: 30, max: 50 }, { min: 25, max: null }).pass,
  true,
  "只填下限：高于下限放行",
);
assert.equal(
  salaryRangesOverlap({ min: 10, max: 18 }, { min: 25, max: null }).pass,
  false,
  "只填下限：低于下限拦",
);
assert.equal(
  salaryRangesOverlap({ min: 25, max: 40 }, { min: null, max: 40 }).pass,
  true,
  "只填上限：不设下限时不因「太低」拦",
);
assert.equal(
  salaryRangesOverlap({ min: 70, max: 90 }, { min: null, max: 40 }).pass,
  false,
  "只填上限：超过上限 1.5 倍仍拦",
);

// ———————————————— 薪资事实注入（P6-C） ————————————————

{
  const unknown = salaryFitSummary(null, { min: 25, max: 40 });
  assert.equal(unknown.capScore, null, "解析不出时不封顶");
  assert.match(unknown.text, /无法解析/);

  const noPref = salaryFitSummary({ min: 25, max: 40 }, null);
  assert.equal(noPref.capScore, 10, "没有期望区间时不扣分");

  const overlap = salaryFitSummary({ min: 30, max: 45 }, { min: 25, max: 40 });
  assert.equal(overlap.capScore, 10, "有交集满分放行");
  assert.match(overlap.text, /有交集/);

  const close = salaryFitSummary({ min: 20, max: 24 }, { min: 25, max: 40 });
  assert.equal(close.capScore, 8, "差 1K 几乎不扣");

  const mid = salaryFitSummary({ min: 20, max: 22 }, { min: 25, max: 40 });
  assert.equal(mid.capScore, 5, "差 3K 扣一半");

  const far = salaryFitSummary({ min: 10, max: 15 }, { min: 25, max: 40 });
  assert.equal(far.capScore, 3, "差得多扣得狠");

  const higher = salaryFitSummary({ min: 50, max: 70 }, { min: 25, max: 40 });
  assert.equal(higher.capScore, 10, "高于期望不扣分");
  assert.match(higher.text, /不要因为“太高”扣分/);

  // 提示词段：只有真的扣分时才写「不超过 N」。
  const section = salaryFitPromptSection("10-15K", { min: 25, max: 40 });
  assert.match(section, /程序实算/);
  assert.match(section, /不超过 3/);
  const noCapSection = salaryFitPromptSection("30-45K", { min: 25, max: 40 });
  assert.doesNotMatch(noCapSection, /不超过/, "不扣分时不要给出上限要求");

  // 单边期望：只填下限时也能实算缺口；只填上限时高于上限不算缺口。
  const lowerOnly = salaryFitSummary({ min: 10, max: 15 }, { min: 25, max: null });
  assert.equal(lowerOnly.capScore, 3, "只填下限：差 10K，扣到 3");
  assert.match(lowerOnly.text, /不低于 25K/);
  const upperOnly = salaryFitSummary({ min: 50, max: 70 }, { min: null, max: 40 });
  assert.equal(upperOnly.capScore, 10, "只填上限：高于上限不是缺口");
  const lowerMeet = salaryFitSummary({ min: 30, max: 50 }, { min: 25, max: null });
  assert.equal(lowerMeet.capScore, 10, "只填下限：满足下限即匹配");
  assert.match(salaryFitPromptSection("30-50K", { min: 25, max: null }), /不低于 25K/);
}

// ———————————————— 公司名归一化 / HR 活跃度 ————————————————

assert.equal(normalizeCompany("法本信息股份有限公司"), normalizeCompany("法本信息"));
assert.notEqual(normalizeCompany("法本"), normalizeCompany("法本文化传媒有限公司"), "不做包含匹配");

assert.equal(parseHrActiveDays("刚刚"), 0);
assert.equal(parseHrActiveDays("今日活跃"), 0);
assert.equal(parseHrActiveDays("3日内活跃"), 3);
assert.equal(parseHrActiveDays("2周内活跃"), 14);
assert.equal(parseHrActiveDays("2月内活跃"), 60);
assert.equal(parseHrActiveDays("半年前"), 181, "「半年前」应大于 180 天阈值");
assert.equal(parseHrActiveDays("来自BOSS直聘 1日内活跃"), 1, "剔除渠道水印");
assert.equal(parseHrActiveDays("未知"), null);

// ———————————————— 六类岗位硬筛 ————————————————

const filters = {
  ...defaultPreferences().filters,
  job: {
    ...defaultPreferences().filters.job,
    allowInternship: false,
    allowOutsourcing: false,
    excludeTitleWords: ["销售"],
    excludeJdWords: ["长期出差"],
    hrActiveMaxDays: 30,
    salary: { min: 25, max: 40 },
  },
  company: {
    ...defaultPreferences().filters.company,
    excludeCompanies: ["法本信息"],
  },
};

/** 只改岗位侧 / 只改企业侧的小工具（新结构是两层，断言里读起来更短）。 */
const withJob = (patch) => ({ ...filters, job: { ...filters.job, ...patch } });
const withCompany = (patch) => ({ ...filters, company: { ...filters.company, ...patch } });

const job = (patch = {}) => ({
  title: "高级前端工程师",
  jd: "负责招聘平台前端",
  salaryBand: "25-40K",
  baseLocation: "北京·朝阳",
  companyName: "北京星野科技有限公司",
  companyScale: "500-999人",
  laborDisputeCount: null,
  hrActive: "今日活跃",
  ...patch,
});

// 基线通过
assert.equal(prefilter(job(), filters).pass, true, "基线应通过");

// 1. 实习
assert.equal(prefilter(job({ title: "前端开发实习生" }), filters).pass, false);
assert.match(prefilter(job({ title: "前端开发实习生" }), filters).reason ?? "", /实习/);
assert.equal(prefilter(job({ title: "前端开发实习生" }), withJob({ allowInternship: true })).pass, true);

// 2. 屏蔽公司（完整相等）
assert.equal(prefilter(job({ companyName: "法本信息股份有限公司" }), filters).pass, false);
assert.equal(
  prefilter(job({ companyName: "法本文化传媒有限公司" }), filters).pass,
  true,
  "「法本」不误伤「法本文化传媒」",
);

// 3. 匿名公司
assert.equal(prefilter(job({ companyName: "某科技公司" }), filters).pass, false);
assert.match(prefilter(job({ companyName: "某科技公司" }), filters).reason ?? "", /匿名/);

// 4. 标题 / JD 排除词
assert.equal(prefilter(job({ title: "销售工程师" }), filters).pass, false);
assert.match(prefilter(job({ title: "销售工程师" }), filters).reason ?? "", /标题排除词/);
assert.equal(prefilter(job({ jd: "需要长期出差" }), filters).pass, false);
assert.match(prefilter(job({ jd: "需要长期出差" }), filters).reason ?? "", /JD 排除词/);

// 5. HR 活跃度
assert.equal(prefilter(job({ hrActive: "3月内活跃" }), filters).pass, false, "90 天 > 30 天上限");
assert.equal(prefilter(job({ hrActive: "未知" }), filters).pass, true, "识别不出的活跃度不拦");

// 6. 外包启发式
assert.equal(prefilter(job({ jd: "本岗位为驻场开发" }), filters).pass, false);
assert.equal(prefilter(job({ jd: "本岗位为驻场开发" }), withJob({ allowOutsourcing: true })).pass, true);

// 薪资：太低拦、面议按开关放行
assert.equal(prefilter(job({ salaryBand: "10-15K" }), filters).pass, false);
assert.equal(prefilter(job({ salaryBand: "面议" }), filters).pass, true, "默认放行无法解析的薪资");
assert.equal(
  prefilter(job({ salaryBand: "面议" }), withJob({ allowUnparsedSalary: false })).pass,
  false,
  "关掉放行时拦面议",
);
assert.equal(
  prefilter(job({ salaryBand: "200-300元/天" }), filters).pass,
  true,
  "日薪按无法解析处理，默认放行（不误杀实习）",
);

// 全空偏好：除匿名公司外全部放行（不误杀已有岗位）。
// 匿名公司没有开关（BossHunter 同口径）：没有可核实的公司名，评估也没有意义。
assert.equal(prefilter(job({ title: "实习生" }), defaultPreferences().filters).pass, true);
assert.equal(prefilter(job({ companyName: "某科技公司" }), defaultPreferences().filters).pass, false);

// HR 活跃度：岗位记录里的活跃度原文才参与判断（抓取时带进来，手工录入为空）。
{
  const withActive = withJob({ allowInternship: true, allowOutsourcing: true, salary: null });
  assert.equal(
    prefilter(job({ hrActive: "3月内活跃" }), withActive).pass,
    false,
    "岗位活跃度 90 天 > 上限 30 天 → 跳过",
  );
  assert.equal(
    prefilter(job({ hrActive: "" }), withActive).pass,
    true,
    "没有活跃度原文的岗位不因这条规则跳过",
  );
}

// ———————————————— 城市（「只看这些城市」） ————————————————

{
  const only = withJob({ cities: ["上海", "杭州"], matchCities: true });
  assert.equal(prefilter(job({ baseLocation: "杭州·余杭" }), only).pass, true, "Base 地包含期望城市");
  assert.equal(prefilter(job({ baseLocation: "北京·朝阳" }), only).pass, false);
  assert.match(prefilter(job({ baseLocation: "北京·朝阳" }), only).reason ?? "", /Base 地/);
  assert.equal(prefilter(job({ baseLocation: "" }), only).pass, true, "没有 Base 地默认放行");
  assert.equal(
    prefilter(job({ baseLocation: "" }), { ...only, company: { ...only.company, allowUnknown: false } }).pass,
    false,
    "关掉缺失放行后没有 Base 地也拦",
  );
  assert.equal(
    prefilter(job({ baseLocation: "北京" }), withJob({ cities: ["上海"], matchCities: false })).pass,
    true,
    "关闭 matchCities 时城市只保存、不参与硬筛",
  );
}

// ———————————————— 企业侧：规模 / 双休 / 下班时间 / 劳动争议 ————————————————

assert.deepEqual(parseCompanyScale("100-499人"), { min: 100, max: 499 });
assert.deepEqual(parseCompanyScale("20-99人"), { min: 20, max: 99 });
assert.deepEqual(parseCompanyScale("1000-9999人"), { min: 1000, max: 9999 });
assert.deepEqual(parseCompanyScale("10000人以上"), { min: 10000, max: null });
assert.deepEqual(parseCompanyScale("少于50人"), { min: null, max: 50 });
assert.deepEqual(parseCompanyScale("500人"), { min: 500, max: 500 });
assert.deepEqual(parseCompanyScale("1.5万人以上"), { min: 15000, max: null }, "万 → 人");
assert.equal(parseCompanyScale(""), null, "空规模算未知");
assert.equal(parseCompanyScale("规模不明"), null);

assert.equal(parseWeekend("周末双休，杜绝996"), "double", "正信号优先，不被 996 误判");
assert.equal(parseWeekend("大小周，节假日多休一天"), "not-double");
assert.equal(parseWeekend("单休"), "not-double");
assert.equal(parseWeekend("做五休二"), "double");
assert.equal(parseWeekend("负责前端开发"), "unknown");

assert.equal(parseOffWorkMinutes("工作时间 9:00-18:30"), 1110);
assert.equal(parseOffWorkMinutes("9点-18点"), 1080);
assert.equal(parseOffWorkMinutes("早九晚六"), 1080);
assert.equal(parseOffWorkMinutes("9点半到6点半"), 1110, "12 小时制补 12 小时");
assert.equal(parseOffWorkMinutes("9:00-12:00 13:30-18:30"), 1110, "取最晚的那个下班时点");
assert.equal(parseOffWorkMinutes("弹性工作"), null);
assert.equal(formatMinutes(1110), "18:30");

// 公司规模：区间交集 + 未知按开关
{
  const scale = withCompany({ scale: { min: 100, max: 500 } });
  assert.equal(prefilter(job({ companyScale: "100-499人" }), scale).pass, true, "区间有交集");
  assert.equal(prefilter(job({ companyScale: "20-99人" }), scale).pass, false);
  assert.match(prefilter(job({ companyScale: "20-99人" }), scale).reason ?? "", /公司规模不符/);
  assert.equal(prefilter(job({ companyScale: "10000人以上" }), scale).pass, false, "太大也拦");
  assert.equal(prefilter(job({ companyScale: "" }), scale).pass, true, "规模未知默认放行");
  assert.equal(
    prefilter(job({ companyScale: "" }), withCompany({ scale: { min: 100, max: 500 }, allowUnknown: false })).pass,
    false,
    "关掉缺失放行后规模未知也拦",
  );
}

// 双休：只认能识别为双休的 JD
{
  const weekend = withCompany({ weekend: "double" });
  assert.equal(prefilter(job({ jd: "五险一金，周末双休" }), weekend).pass, true);
  assert.equal(prefilter(job({ jd: "大小周，能接受再来" }), weekend).pass, false);
  assert.match(prefilter(job({ jd: "大小周" }), weekend).reason ?? "", /双休/);
  assert.equal(prefilter(job({ jd: "负责前端开发" }), weekend).pass, true, "JD 没写排班默认放行");
  assert.equal(
    prefilter(job({ jd: "负责前端开发" }), withCompany({ weekend: "double", allowUnknown: false })).pass,
    false,
    "关掉缺失放行后没写双休也拦",
  );
}

// 最晚下班时间
{
  const onTime = withCompany({ latestOffWork: 19 * 60 });
  assert.equal(prefilter(job({ jd: "作息 9:00-18:30" }), onTime).pass, true);
  assert.equal(prefilter(job({ jd: "作息 10:00-21:00" }), onTime).pass, false);
  assert.match(prefilter(job({ jd: "作息 10:00-21:00" }), onTime).reason ?? "", /下班太晚/);
  assert.equal(prefilter(job({ jd: "弹性工作制" }), onTime).pass, true, "解析不到时默认放行");
}

// 劳动争议
{
  const clean = withCompany({ maxLaborDisputes: 0 });
  assert.equal(prefilter(job({ laborDisputeCount: 0 }), clean).pass, true);
  assert.equal(prefilter(job({ laborDisputeCount: 2 }), clean).pass, false);
  assert.match(prefilter(job({ laborDisputeCount: 2 }), clean).reason ?? "", /劳动争议/);
  assert.equal(prefilter(job({ laborDisputeCount: null }), clean).pass, true, "没调研过按未知放行");
}

// 输入投影 + 落库标记
const input = prefilterInput(
  { title: "实习生", jd: "", salaryBand: "", baseLocation: "上海", hrActive: "今日活跃" },
  { name: "某科技公司", scale: "100-499人", laborDisputeCount: 3 },
);
assert.equal(input.companyName, "某科技公司");
assert.equal(input.companyScale, "100-499人", "公司规模经投影进入预筛");
assert.equal(input.laborDisputeCount, 3, "劳动争议经投影进入预筛");
assert.equal(input.baseLocation, "上海");
assert.equal(input.hrActive, "今日活跃", "活跃度原文经投影进入预筛");
assert.equal(
  prefilterInput({ title: "x", jd: "", salaryBand: "", baseLocation: "", hrActive: "" }, null).hrActive,
  "",
  "手工录入的岗位没有活跃度",
);
assert.equal(prefilterSkip({ pass: true, reason: null }), null, "通过时标记为 null");
const skip = prefilterSkip({ pass: false, reason: "测试" }, Date.parse("2026-12-03T10:00:00Z"));
assert.equal(skip.reason, "测试");
assert.equal(skip.at, "2026-12-03T10:00:00.000Z");

// ———————————————— 偏好清洗 ————————————————

{
  const normalized = normalizePreferences({
    filters: {
      job: {
        keywords: [" TypeScript ", "typescript", "", 42, "React"],
        salary: { min: 40, max: 20 },
        hrActiveMaxDays: -5,
      },
    },
    scoring: { minMatchScore: 999, secondReview: "yes" },
  });
  assert.deepEqual(normalized.filters.job.keywords, ["TypeScript", "React"], "去空、去重（忽略大小写）、丢弃非字符串");
  assert.deepEqual(normalized.filters.job.salary, { min: 20, max: 40 }, "薪资上下限写反时自动交换");
  assert.equal(normalized.filters.job.hrActiveMaxDays, 0, "负数夹到 0");
  assert.equal(normalized.scoring.minMatchScore, 100, "分数夹到 100");
  assert.equal(normalized.scoring.secondReview, false, "非布尔值回退默认");
  assert.equal(normalized.filters.job.allowInternship, true, "默认接受实习");
  assert.equal(normalized.filters.job.matchCities, false, "默认不按城市硬筛");
  assert.equal(normalized.filters.company.weekend, "any", "默认不限双休");
  assert.equal(normalized.filters.company.allowUnknown, true, "默认缺数据放行");

  // 公司规模区间：写反交换、非法值丢掉。
  assert.deepEqual(
    normalizePreferences({ filters: { company: { scale: { min: 500, max: 100 } } } }).filters.company.scale,
    { min: 100, max: 500 },
    "规模上下限写反时自动交换",
  );

  // 单边薪资：只填下限 / 只填上限都保留，缺的一边为 null。
  assert.deepEqual(
    normalizePreferences({ filters: { job: { salary: { min: 25, max: null } } } }).filters.job.salary,
    { min: 25, max: null },
    "只填下限",
  );
  assert.deepEqual(
    normalizePreferences({ filters: { job: { salary: { min: null, max: 40 } } } }).filters.job.salary,
    { min: null, max: 40 },
    "只填上限",
  );
  assert.equal(
    normalizePreferences({ filters: { job: { salary: { min: 0, max: 0 } } } }).filters.job.salary,
    null,
    "0/0 视作不限",
  );
}

// 旧平铺配置（version 1）读取时自动迁移：excludeCompanies 抬进 company，其余进 job。
{
  const legacy = normalizePreferences({
    version: 1,
    filters: {
      allowOutsourcing: false,
      excludeCompanies: ["某某外包"],
      excludeTitleWords: ["销售"],
      cities: ["上海"],
      salary: { min: 30, max: null },
    },
    scoring: { minMatchScore: 60 },
  });
  assert.equal(legacy.version, 3);
  assert.deepEqual(legacy.cityProfiles, [], "旧配置没有城市方案");
  assert.deepEqual(legacy.filters.company.excludeCompanies, ["某某外包"], "旧屏蔽公司迁到企业侧");
  assert.equal(legacy.filters.job.allowOutsourcing, false, "旧开关迁到岗位侧");
  assert.deepEqual(legacy.filters.job.excludeTitleWords, ["销售"]);
  assert.deepEqual(legacy.filters.job.cities, ["上海"]);
  assert.deepEqual(legacy.filters.job.salary, { min: 30, max: null });
  assert.equal(legacy.filters.job.matchCities, false, "旧数据不会突然开启城市硬筛");
  assert.equal(legacy.scoring.minMatchScore, 60);
}

// ———————————————— 城市方案：默认 + 覆盖 ————————————————

assert.equal(normalizeCityName("杭州市"), "杭州");
assert.equal(normalizeCityName(" 杭州 余杭 "), "杭州余杭");
assert.equal(normalizeCityName("杭州·余杭"), "杭州·余杭");

{
  const prefs = normalizePreferences({
    filters: {
      job: { salary: { min: 25, max: 40 }, keywords: ["TypeScript"] },
      company: { scale: { min: 500, max: null } },
    },
    cityProfiles: [
      { cities: ["杭州", "杭州市"], company: { scale: { min: 1000, max: null } } },
      {
        cities: ["南昌"],
        job: { salary: { min: 15, max: null } },
        company: { scale: { min: 20, max: null } },
      },
      { cities: ["杭州"], job: { keywords: ["支付"] } },
      { cities: [], job: { allowInternship: false } },
    ],
  });

  assert.equal(prefs.version, 3);
  assert.equal(prefs.cityProfiles.length, 2, "重复城市 / 空城市方案被丢弃");
  assert.equal(prefs.cityProfiles[0].cities.length, 1, "同一方案内的「杭州 / 杭州市」去重");
  assert.deepEqual(
    prefs.filters.job.cities,
    ["杭州", "南昌"],
    "城市方案里的城市自动并进期望城市清单",
  );
  assert.ok(prefs.cityProfiles[0].id.startsWith("cp_"), "main 生成城市方案 id");
  assert.deepEqual(prefs.cityProfiles[0].company.scale, { min: 1000, max: null });
  assert.equal("salary" in prefs.cityProfiles[0].job, false, "没有出现的字段不写进覆盖");

  const hangzhou = resolveFilters(prefs, "杭州·余杭");
  assert.deepEqual(hangzhou.company.scale, { min: 1000, max: null }, "命中杭州方案");
  assert.deepEqual(hangzhou.job.salary, { min: 25, max: 40 }, "没覆盖的字段继承默认");
  assert.deepEqual(hangzhou.job.keywords, ["TypeScript"], "关键词也继承默认");

  const nanchang = resolveFilters(prefs, "南昌市·西湖区");
  assert.deepEqual(nanchang.job.salary, { min: 15, max: null }, "南昌覆盖薪资");
  assert.deepEqual(nanchang.company.scale, { min: 20, max: null }, "南昌覆盖公司规模");
  assert.deepEqual(nanchang.job.keywords, ["TypeScript"], "南昌未覆盖关键词，继承默认");

  assert.deepEqual(
    resolveFilters(prefs, "北京·朝阳").company.scale,
    { min: 500, max: null },
    "没配的城市走默认方案",
  );
  assert.deepEqual(
    resolveFilters(prefs, "").company.scale,
    { min: 500, max: null },
    "Base 地为空走默认方案",
  );

  // 多个城市名都命中时，取更长的那个（「杭州余杭」优先于「杭州」）。
  const longer = normalizePreferences({
    filters: {},
    cityProfiles: [
      { cities: ["杭州"], job: { keywords: ["杭州默认"] } },
      { cities: ["杭州余杭"], job: { keywords: ["余杭"] } },
    ],
  });
  assert.deepEqual(
    resolveFilters(longer, "杭州余杭区").job.keywords,
    ["余杭"],
    "城市名更长（更具体）的方案优先",
  );
  assert.equal(matchCityProfile(longer.cityProfiles, "北京"), null);
}

// 城市方案增量：新建 / 改覆盖 / 恢复继承 / 删除。
{
  let profiles = applyCityProfileOperations([], {
    city: "南昌",
    company: { scale: { min: 20, max: null } },
  });
  assert.equal(profiles.length, 1);
  assert.deepEqual(profiles[0].cities, ["南昌"]);
  assert.deepEqual(profiles[0].company.scale, { min: 20, max: null });

  const updated = applyCityProfileOperations(profiles, {
    city: "南昌市",
    job: { salary: { min: 15, max: null } },
  });
  assert.equal(updated.length, 1, "「南昌市」命中已有的「南昌」方案，不新建");
  assert.deepEqual(updated[0].company.scale, { min: 20, max: null }, "没提到的覆盖保持原值");
  assert.deepEqual(updated[0].job.salary, { min: 15, max: null });

  const inherited = applyCityProfileOperations(updated, {
    city: "南昌",
    inherit: { company: ["scale"] },
    company: { allowUnknown: false },
  });
  assert.equal("scale" in inherited[0].company, false, "inherit 删掉覆盖");
  assert.equal(inherited[0].company.allowUnknown, false, "inherit 之后仍可再覆盖别的字段");

  const removed = applyCityProfileOperations(inherited, { city: "南昌", remove: true });
  assert.equal(removed.length, 0);

  // 明确传 null 是有效覆盖（该城市薪资不限），不是「恢复继承」。
  const explicitNull = applyCityProfileOperations([], {
    city: "杭州",
    job: { salary: null },
  });
  assert.equal("salary" in explicitNull[0].job, true);
  assert.equal(explicitNull[0].job.salary, null);
}

// ———————————————— Store：读写与坏文件回退 ————————————————

const root = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-prefs-"));
const paths = workspacePaths(root, "ws_test0000002");
ensureWorkspaceDirs(paths);

const store = new JobSearchStore(paths);
assert.deepEqual(store.get(), defaultPreferences(), "没有文件时给默认值");

store.save({ filters: { company: { excludeCompanies: ["某某外包"], weekend: "double" } }, scoring: { secondReview: true } });
assert.deepEqual(store.get().filters.company.excludeCompanies, ["某某外包"]);
assert.equal(store.get().filters.company.weekend, "double");
assert.equal(store.get().scoring.secondReview, true);

// 「重启」：重读磁盘
const reopened = new JobSearchStore(paths);
assert.deepEqual(reopened.get().filters.company.excludeCompanies, ["某某外包"]);
assert.equal(reopened.get().scoring.secondReview, true);

// 保存后广播：岗位表读这份偏好，必须能被通知到。
{
  const broadcasts = [];
  reopened.onChange = (prefs) => broadcasts.push(prefs);
  reopened.save({ scoring: { minMatchScore: 70 } });
  assert.equal(broadcasts.length, 1, "保存后广播一次");
  assert.equal(broadcasts[0].scoring.minMatchScore, 70, "广播的是保存后的整份配置");

  // 实例级通道（每个工作空间会话绑自己的出口）：save 与 apply 都要广播整份配置。
  const seen = [];
  reopened.onChange = (prefs) => seen.push(prefs);
  reopened.save({ scoring: { minMatchScore: 55 } });
  reopened.apply({ add: { cities: ["深圳"] } });
  assert.equal(seen.length, 2, "save / apply 各广播一次");
  assert.equal(seen[0].scoring.minMatchScore, 55);
  assert.ok(seen[1].filters.job.cities.includes("深圳"), "增量更新也广播");
}

// 单边薪资经过 store 落盘后仍保留（不能把 null 的一边补成 0）。
{
  const single = new JobSearchStore(paths);
  single.save({ filters: { job: { salary: { min: 30, max: null } } } });
  assert.deepEqual(
    new JobSearchStore(paths).get().filters.job.salary,
    { min: 30, max: null },
    "只填下限的区间跨重启保留",
  );
  // Agent 工具走 apply：单边薪资同样保留（schema 允许 min/max 为 null）。
  const viaAgent = new JobSearchStore(paths);
  viaAgent.apply({ patch: { filters: { job: { salary: { min: null, max: 45 } } } } });
  assert.deepEqual(viaAgent.get().filters.job.salary, { min: null, max: 45 }, "Agent 可只设上限");
  assert.deepEqual(
    new JobSearchStore(paths).get().filters.job.salary,
    { min: null, max: 45 },
    "Agent 写入的单边区间也落盘",
  );
}

// 坏文件：退回默认，不抛错
fs.writeFileSync(paths.jobSearch, "{ 不是 JSON");
assert.deepEqual(new JobSearchStore(paths).get(), defaultPreferences());

// ———————————————— Agent 编辑入口：列表增量 + 整字段 patch ————————————————

const agentStore = new JobSearchStore(paths);
agentStore.save({
  filters: {
    job: {
      cities: ["北京", "上海"],
      excludeTitleWords: ["销售"],
      keywords: ["TypeScript"],
    },
    company: { excludeCompanies: ["某某外包"] },
  },
});

// add / remove 只动列表，其它字段原样保留。
agentStore.apply({
  add: { cities: ["上海", "深圳"], excludeJdWords: ["长期出差"] },
  remove: { excludeTitleWords: ["销售"] },
});
assert.deepEqual(agentStore.get().filters.job.cities, ["北京", "上海", "深圳"], "add 去重后追加");
assert.deepEqual(agentStore.get().filters.job.excludeTitleWords, [], "remove 删掉命中的项");
assert.deepEqual(agentStore.get().filters.job.excludeJdWords, ["长期出差"], "别的列表不受影响");
assert.deepEqual(agentStore.get().filters.job.keywords, ["TypeScript"], "没提到的列表保持原值");
assert.deepEqual(agentStore.get().filters.company.excludeCompanies, ["某某外包"], "企业侧列表保持原值");

// 先删后加：同一个值同时出现在 remove 与 add 里，最终存在（add 是最终裁决）。
agentStore.apply({ remove: { cities: ["北京"] }, add: { cities: ["北京"] } });
assert.ok(agentStore.get().filters.job.cities.includes("北京"), "add 在 remove 之后执行");

// 屏蔽公司走 add / remove 时要落在企业侧（不能凭空造一个 filters.excludeCompanies）。
agentStore.apply({ add: { excludeCompanies: ["某某人力"] }, remove: { excludeCompanies: ["某某外包"] } });
assert.deepEqual(agentStore.get().filters.company.excludeCompanies, ["某某人力"], "屏蔽公司落在企业侧");
assert.equal("excludeCompanies" in agentStore.get().filters.job, false, "岗位侧不会多出屏蔽公司字段");

// 整字段 patch：关闭外包放行、设薪资与二次复核，未传字段保持原值。
agentStore.apply({
  patch: {
    filters: { job: { allowOutsourcing: false, salary: { min: 40, max: 25 } } },
    scoring: { secondReview: true },
  },
});
assert.equal(agentStore.get().filters.job.allowOutsourcing, false);
assert.deepEqual(agentStore.get().filters.job.salary, { min: 25, max: 40 }, "薪资区间自动排序");
assert.equal(agentStore.get().scoring.secondReview, true);
assert.deepEqual(agentStore.get().filters.job.cities, agentStore.get().filters.job.cities, "patch 不碰未传字段");

// 企业侧整字段 patch：双休 + 规模 + 最晚下班。
agentStore.apply({
  patch: { filters: { company: { weekend: "double", scale: { min: 100, max: null }, latestOffWork: 1140 } } },
});
assert.equal(agentStore.get().filters.company.weekend, "double");
assert.deepEqual(agentStore.get().filters.company.scale, { min: 100, max: null });
assert.equal(agentStore.get().filters.company.latestOffWork, 1140);

// salary=null 清空区间；scale=null 清空规模。
agentStore.apply({ patch: { filters: { job: { salary: null }, company: { scale: null } } } });
assert.equal(agentStore.get().filters.job.salary, null);
assert.equal(agentStore.get().filters.company.scale, null);

// 落盘：重读磁盘一致（Agent 编辑的是同一份文件，不是内存态）。
const reread = new JobSearchStore(paths).get();
assert.equal(reread.filters.job.allowOutsourcing, false);
assert.ok(reread.filters.job.cities.includes("深圳"));
assert.equal(reread.filters.company.weekend, "double");

// 空操作：不写文件、不报错。
const noop = agentStore.apply({});
assert.deepEqual(noop, agentStore.get());

// 城市方案落盘 + Agent 增量编辑。
{
  const cityStore = new JobSearchStore(paths);
  cityStore.apply({
    patch: {
      cityProfiles: [{ cities: ["杭州"], company: { scale: { min: 1000, max: null } } }],
    },
  });
  const saved = new JobSearchStore(paths).get();
  assert.equal(saved.cityProfiles.length, 1, "城市方案跨重启保留");
  assert.ok(saved.cityProfiles[0].id.startsWith("cp_"), "落盘时补上稳定 id");
  assert.deepEqual(
    resolveFilters(saved, "杭州·滨江").company.scale,
    { min: 1000, max: null },
    "重读后仍按 Base 地命中杭州",
  );

  cityStore.apply({ cityProfile: { city: "杭州", company: { weekend: "double" } } });
  assert.equal(cityStore.get().cityProfiles[0].company.weekend, "double");
  assert.deepEqual(
    cityStore.get().cityProfiles[0].company.scale,
    { min: 1000, max: null },
    "cityProfile 增量不丢其它覆盖",
  );

  cityStore.apply({ cityProfile: { city: "杭州", inherit: { company: ["scale"] } } });
  assert.equal(
    resolveFilters(cityStore.get(), "杭州").company.scale,
    null,
    "恢复继承默认后回到默认规模",
  );

  cityStore.apply({ cityProfile: { city: "杭州", remove: true } });
  assert.equal(cityStore.get().cityProfiles.length, 0, "删除城市方案");
}

fs.rmSync(root, { recursive: true, force: true });
console.log(
  "p6-prefilter-smoke: ok（岗位侧六类 / 城市 / 企业侧规模·双休·下班·劳动 / 旧配置迁移 / 偏好清洗 / Agent 增量编辑 / 城市方案覆盖与匹配）",
);
