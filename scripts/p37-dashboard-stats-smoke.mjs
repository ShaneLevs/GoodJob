/**
 * P37 数据统计纯函数冒烟（jiti 直跑 renderer 纯函数，不启动 Electron）。
 *
 * 覆盖：
 * 1. 时间范围（近 7 天 / 近 30 天 / 全部）与日期区间判断；
 * 2. 求职漏斗 / 当前阶段分布 / 岗位来源与 Base 地；
 * 3. 匹配度分段、预筛跳过原因与投递材料覆盖；
 * 4. 模拟面试四维均分、逐题判定、综合分趋势与范围内新增；
 * 5. 面试语料库、公司档案与调研 / 司法检索；
 * 6. 匹配度五维平均雷达（按城市筛选 / trace 与旧版 dimensions 兜底）；
 * 7. 简历评分雷达（最近一次完整性报告的七维）；
 * 8. buildDashboardStats 汇总入口。
 *
 * 运行：node scripts/p37-dashboard-stats-smoke.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const {
  buildCompanyStats,
  buildCorpusStats,
  buildDashboardStats,
  buildInterviewStats,
  buildJobBreakdown,
  buildMatchRadar,
  buildMatchStats,
  buildRanking,
  buildResumeRadar,
  computeStageDistribution,
  isDateKeyInRange,
  isInRange,
  rangeStartKey,
} = await jiti.import("../src/renderer/src/lib/dashboard-stats.ts");

const today = "2026-12-19";

/** 一个把 Base 地截成城市首段的测试替身（与 list-filters.cityOf 同口径）。 */
const cityOf = (location) => {
  const trimmed = (location ?? "").trim();
  if (trimmed === "") return "";
  return trimmed.split(/[-–—·•/、,，|｜(（]/u)[0]?.trim() || trimmed;
};

console.log("① 时间范围与日期判断");
assert.equal(rangeStartKey("7d", today), "2026-12-13");
assert.equal(rangeStartKey("30d", today), "2026-11-20");
assert.equal(rangeStartKey("all", today), null);
assert.equal(isDateKeyInRange("2026-12-13", "7d", today), true);
assert.equal(isDateKeyInRange("2026-12-12", "7d", today), false);
assert.equal(isDateKeyInRange("2020-01-01", "all", today), true);
assert.equal(isInRange("2026-12-18T10:00:00", "7d", today), true);
assert.equal(isInRange("2026-11-01T10:00:00", "7d", today), false);
assert.equal(isInRange(null, "30d", today), false);
assert.equal(isInRange("not-a-date", "all", today), true);

console.log("② 通用计数排行");
assert.deepEqual(
  buildRanking(["互联网", " 互联网 ", "", "金融", null], "未填写", 5).map((x) => [x.label, x.count]),
  [
    ["互联网", 2],
    ["未填写", 2],
    ["金融", 1],
  ],
  "去空白 / 空值归到占位 / 数量降序",
);
assert.equal(buildRanking(["", ""], null, 5).length, 0, "emptyLabel=null 时丢弃空值");

const pipeline = {
  stages: [
    { name: "已投递", final: false },
    { name: "面试中", final: false },
    { name: "发放 Offer", final: true },
  ],
};

const jobBase = {
  companyId: null,
  title: "",
  jd: "",
  url: "",
  salaryBand: "",
  baseLocation: "",
  locationDetail: "",
  mapUrl: "",
  sourcePlatform: "",
  sourceJobId: "",
  hrActive: "",
  matchReport: null,
  prefilterSkip: null,
  greeting: null,
  selfIntro: null,
  timeline: [],
  offer: null,
  note: "",
  starred: false,
  createdAt: "2026-01-01T10:00:00",
  updatedAt: "2026-01-01T10:00:00",
};

const jobs = [
  {
    ...jobBase,
    id: "job_1",
    title: "前端",
    createdAt: "2026-12-18T10:00:00",
    baseLocation: "杭州·余杭",
    sourcePlatform: "zhipin",
    timeline: [{ stage: "已投递", at: "2026-12-18T11:00:00", note: "" }],
    matchReport: { score: 72, dimensions: [], conclusion: "", evaluatedAt: "2026-12-18T12:00:00" },
    greeting: { text: "你好", source: "ai", confirmedAt: "2026-12-18T13:00:00", styleNotes: [], generatedAt: "2026-12-18T12:30:00" },
  },
  {
    ...jobBase,
    id: "job_2",
    title: "后端",
    createdAt: "2026-11-01T10:00:00",
    baseLocation: "上海-浦东",
    timeline: [{ stage: "面试中", at: "2026-11-03T11:00:00", note: "" }],
    matchReport: { score: 85, dimensions: [], conclusion: "", evaluatedAt: "2026-11-02T12:00:00" },
    greeting: { text: "你好", source: "ai", confirmedAt: null, styleNotes: [], generatedAt: "2026-11-01T12:30:00" },
    selfIntro: { text: "自我介绍", source: "manual", confirmedAt: "2026-11-04T09:00:00", styleNotes: [], generatedAt: "2026-11-04T08:00:00" },
  },
  {
    ...jobBase,
    id: "job_3",
    title: "测试",
    createdAt: "2026-12-10T10:00:00",
    baseLocation: "北京",
    sourcePlatform: "liepin",
    prefilterSkip: { reason: "触发公司屏蔽：某外包", at: "2026-12-10T11:00:00" },
  },
  {
    ...jobBase,
    id: "job_4",
    title: "架构",
    createdAt: "2025-01-01T10:00:00",
    baseLocation: "杭州·西湖",
    sourcePlatform: "zhipin",
    timeline: [{ stage: "发放 Offer", at: "2025-02-01T11:00:00", note: "" }],
    matchReport: { score: 58, dimensions: [], conclusion: "", evaluatedAt: "2025-01-02T12:00:00" },
  },
];

console.log("③ 阶段分布与岗位画像");
const stageRows = computeStageDistribution(jobs, pipeline);
assert.deepEqual(
  stageRows.map((row) => [row.name, row.count, row.final, row.kind]),
  [
    ["未投递", 1, false, "unapplied"],
    ["已投递", 1, false, "stage"],
    ["面试中", 1, false, "stage"],
    ["发放 Offer", 1, true, "stage"],
  ],
);
const withUnknown = computeStageDistribution(
  [
    ...jobs,
    { ...jobBase, id: "job_x", timeline: [{ stage: "旧阶段", at: "2026-01-01", note: "" }] },
  ],
  pipeline,
);
assert.equal(withUnknown.at(-1).name, "旧阶段");
assert.equal(withUnknown.at(-1).kind, "unknown");

const breakdown = buildJobBreakdown(jobs, cityOf);
assert.deepEqual(
  breakdown.platforms.map((item) => [item.label, item.count]),
  [
    ["BOSS 直聘", 2],
    ["猎聘", 1],
    ["手工录入", 1],
  ],
);
assert.deepEqual(
  breakdown.cities.map((item) => [item.label, item.count]),
  [
    ["杭州", 2],
    ["北京", 1],
    ["上海", 1],
  ],
);

console.log("④ 匹配度与材料覆盖");
const match = buildMatchStats(jobs);
assert.equal(match.evaluated, 3);
assert.equal(match.prefilterSkipped, 1);
assert.equal(match.unassessed, 0);
assert.equal(match.averageScore, 71.7);
assert.deepEqual(
  match.buckets.map((bucket) => [bucket.label, bucket.count]),
  [
    ["<60", 1],
    ["60–69", 0],
    ["70–79", 1],
    ["80–100", 1],
  ],
);
assert.equal(match.greetingGenerated, 2);
assert.equal(match.greetingConfirmed, 1);
assert.equal(match.selfIntroGenerated, 1);
assert.equal(match.selfIntroConfirmed, 1);
assert.deepEqual(
  match.skipReasons.map((item) => [item.label, item.count]),
  [["触发公司屏蔽：某外包", 1]],
);

const interviews = [
  {
    id: "iv_1",
    jobId: "job_1",
    resumeRef: "main",
    config: { mode: "text", focus: "" },
    rounds: [],
    status: "finished",
    reviewStatus: "ready",
    reviewError: null,
    createdAt: "2026-12-18T10:00:00",
    finishedAt: "2026-12-18T12:00:00",
    review: {
      score: 80,
      overall: "",
      strengths: [],
      weaknesses: [],
      suggestions: [],
      dimensions: [
        { id: "expression", name: "表达", score: 80, comment: "", evidence: [] },
        { id: "depth", name: "深度", score: 60, comment: "", evidence: [] },
        { id: "structure", name: "结构", score: null, comment: "", evidence: [] },
        { id: "match", name: "岗位匹配", score: 70, comment: "", evidence: [] },
      ],
      roundAssessments: [
        { roundNo: 1, verdict: "strong", summary: "", gaps: [] },
        { roundNo: 2, verdict: "weak", summary: "", gaps: [] },
      ],
    },
  },
  {
    id: "iv_2",
    jobId: "job_2",
    resumeRef: "main",
    config: { mode: "voice", focus: "" },
    rounds: [],
    status: "finished",
    reviewStatus: "ready",
    reviewError: null,
    createdAt: "2026-11-01T10:00:00",
    finishedAt: "2026-11-02T12:00:00",
    review: { score: null, overall: "", strengths: [], weaknesses: [], suggestions: [] },
  },
  {
    id: "iv_3",
    jobId: "job_3",
    resumeRef: "main",
    config: { mode: "text", focus: "" },
    rounds: [],
    status: "running",
    reviewStatus: "generating",
    reviewError: null,
    createdAt: "2026-12-05T10:00:00",
    finishedAt: null,
    review: null,
  },
];

console.log("⑤ 模拟面试复盘");
const iv7 = buildInterviewStats(interviews, "7d", today);
assert.equal(iv7.total, 3);
assert.equal(iv7.text, 2);
assert.equal(iv7.voice, 1);
assert.equal(iv7.finished, 2);
assert.equal(iv7.running, 1);
assert.equal(iv7.reviewReady, 2);
assert.equal(iv7.reviewGenerating, 1);
assert.equal(iv7.reviewFailed, 0);
assert.equal(iv7.averageScore, 80);
assert.deepEqual(
  iv7.dimensions.map((dim) => [dim.id, dim.average, dim.count]),
  [
    ["expression", 80, 1],
    ["depth", 60, 1],
    ["structure", null, 0],
    ["match", 70, 1],
  ],
);
assert.deepEqual(iv7.verdicts, { strong: 1, mixed: 0, weak: 1 });
assert.equal(iv7.newInRange, 1, "近 7 天只有 12-18 创建的那场");
assert.deepEqual(iv7.trend.map((point) => [point.date, point.score]), [["2026-12-18", 80]]);
const ivAll = buildInterviewStats(interviews, "all", today);
assert.equal(ivAll.newInRange, 3);
assert.deepEqual(
  ivAll.trend.map((point) => [point.date, point.score]),
  [["2026-12-18", 80]],
  "空分数不进趋势",
);

console.log("⑥ 语料库与公司档案");
const corpus = buildCorpusStats({
  items: [
    { id: "c1", question: "Q1", answer: "A1", source: "interview", sourceInterviewId: "iv_1", sourceJobId: "job_1", suggestion: { id: "s1", text: "更好", generatedAt: "2026-12-18", taskId: "t1", source: { resumeUsed: true, jobIds: [], jobTitles: [], otherCount: 0 } }, createdAt: "2026-12-18", updatedAt: "2026-12-18" },
    { id: "c2", question: "Q2", answer: "", source: "manual", sourceInterviewId: null, sourceJobId: null, suggestion: null, createdAt: "2026-12-18", updatedAt: "2026-12-18" },
    { id: "c3", question: "Q3", answer: "  ", source: "interview", sourceInterviewId: null, sourceJobId: null, suggestion: null, createdAt: "2026-12-18", updatedAt: "2026-12-18" },
  ],
  importedInterviews: {
    iv_1: { importedAt: "2026-12-18", count: 1 },
    iv_2: { importedAt: "2026-12-18", count: 2 },
  },
});
assert.deepEqual(
  {
    total: corpus.total,
    answered: corpus.answered,
    unanswered: corpus.unanswered,
    answeredRate: corpus.answeredRate,
    fromInterview: corpus.fromInterview,
    manual: corpus.manual,
    pendingSuggestions: corpus.pendingSuggestions,
    importedInterviews: corpus.importedInterviews,
  },
  {
    total: 3,
    answered: 1,
    unanswered: 2,
    answeredRate: 33.3,
    fromInterview: 2,
    manual: 1,
    pendingSuggestions: 1,
    importedInterviews: 2,
  },
);

const companies = [
  {
    id: "co_1",
    name: "甲公司",
    industry: "互联网",
    scale: "100-499人",
    city: "杭州·余杭",
    website: "",
    source: "",
    registration: {},
    links: { boss: "", wenshu: "" },
    legal: { checkedAt: "2026-12-01T10:00:00", laborDisputeCount: 2, summary: "" },
    research: "调研快照",
    researchedAt: "2026-12-10T10:00:00",
    createdAt: "2026-12-18T10:00:00",
    updatedAt: "2026-12-18T10:00:00",
  },
  {
    id: "co_2",
    name: "乙公司",
    industry: "互联网",
    scale: "",
    city: "上海",
    website: "",
    source: "",
    registration: {},
    links: { boss: "", wenshu: "" },
    legal: { checkedAt: null, laborDisputeCount: null, summary: "" },
    research: "",
    researchedAt: null,
    createdAt: "2026-11-01T10:00:00",
    updatedAt: "2026-11-01T10:00:00",
  },
  {
    id: "co_3",
    name: "丙公司",
    industry: "",
    scale: "100-499人",
    city: "北京-海淀",
    website: "",
    source: "",
    registration: {},
    links: { boss: "", wenshu: "" },
    legal: { checkedAt: "2026-12-02T10:00:00", laborDisputeCount: 0, summary: "" },
    research: "",
    researchedAt: null,
    createdAt: "2025-05-01T10:00:00",
    updatedAt: "2025-05-01T10:00:00",
  },
];
const companyStats = buildCompanyStats(companies, "30d", today, cityOf);
assert.equal(companyStats.total, 3);
assert.equal(companyStats.newInRange, 1);
assert.equal(companyStats.researched, 1);
assert.equal(companyStats.legalChecked, 2);
assert.equal(companyStats.laborDisputes, 2);
assert.deepEqual(
  companyStats.industries.map((item) => [item.label, item.count]),
  [
    ["互联网", 2],
    ["未填写", 1],
  ],
);
assert.deepEqual(
  companyStats.cities.map((item) => [item.label, item.count]),
  [
    ["北京", 1],
    ["杭州", 1],
    ["上海", 1],
  ],
);

console.log("⑦ 匹配度雷达与简历评分雷达");
const radarJobs = [
  {
    ...jobBase,
    id: "job_r1",
    baseLocation: "杭州·余杭",
    matchReport: {
      score: 80,
      dimensions: [],
      conclusion: "",
      evaluatedAt: "2026-12-18T12:00:00",
      trace: {
        version: 1,
        roleSummary: "",
        components: {
          coreDuties: { score: 32, maxScore: 40, evidence: "" },
          transferableEvidence: { score: 20, maxScore: 25, evidence: "" },
          hardRequirements: { score: 12, maxScore: 15, evidence: "" },
          toolsIndustry: { score: 8, maxScore: 10, evidence: "" },
          practicalFit: { score: 8, maxScore: 10, evidence: "" },
        },
        rawScore: 80,
        finalScore: 80,
        caps: [],
        hardGaps: [],
        summaryReason: "",
        missing: "",
        resumeSource: "main",
        evaluatedAt: "2026-12-18T12:00:00",
      },
    },
  },
  {
    ...jobBase,
    id: "job_r2",
    baseLocation: "杭州·西湖",
    matchReport: {
      score: 60,
      dimensions: [
        { name: "核心职责匹配", score: 20, comment: "" },
        { name: "可迁移证据", score: 62, comment: "" },
        { name: "硬性要求", score: 50, comment: "" },
        { name: "工具与行业", score: 40, comment: "" },
        { name: "实际条件", score: 30, comment: "" },
      ],
      conclusion: "",
      evaluatedAt: "2026-12-18T12:00:00",
    },
  },
  {
    ...jobBase,
    id: "job_r3",
    baseLocation: "上海-浦东",
    matchReport: {
      score: 90,
      dimensions: [],
      conclusion: "",
      evaluatedAt: "2026-12-18T12:00:00",
      trace: {
        version: 1,
        roleSummary: "",
        components: {
          coreDuties: { score: 40, maxScore: 40, evidence: "" },
          transferableEvidence: { score: 25, maxScore: 25, evidence: "" },
          hardRequirements: { score: 15, maxScore: 15, evidence: "" },
          toolsIndustry: { score: 10, maxScore: 10, evidence: "" },
          practicalFit: { score: 10, maxScore: 10, evidence: "" },
        },
        rawScore: 90,
        finalScore: 90,
        caps: [],
        hardGaps: [],
        summaryReason: "",
        missing: "",
        resumeSource: "main",
        evaluatedAt: "2026-12-18T12:00:00",
      },
    },
  },
  { ...jobBase, id: "job_r4", baseLocation: "北京" },
];
const radarAll = buildMatchRadar(radarJobs, cityOf, null);
assert.equal(radarAll.evaluated, 3);
assert.equal(radarAll.averageScore, 76.7);
assert.deepEqual(radarAll.cities, ["杭州", "上海"], "只列出有匹配度报告的城市");
assert.deepEqual(
  radarAll.dimensions.map((dim) => [dim.key, dim.average, dim.count]),
  [
    ["coreDuties", 66.7, 3],
    ["transferableEvidence", 80.7, 3],
    ["hardRequirements", 76.7, 3],
    ["toolsIndustry", 73.3, 3],
    ["practicalFit", 70, 3],
  ],
  "新版 trace 与旧版 dimensions 都能折成 0–100 平均",
);
const radarHz = buildMatchRadar(radarJobs, cityOf, "杭州");
assert.equal(radarHz.evaluated, 2);
assert.equal(radarHz.averageScore, 70);
assert.deepEqual(
  radarHz.dimensions.map((dim) => dim.average),
  [50, 71, 65, 60, 55],
);
const radarEmpty = buildMatchRadar(radarJobs, cityOf, "北京");
assert.equal(radarEmpty.evaluated, 0);
assert.equal(radarEmpty.averageScore, null);
assert.ok(radarEmpty.dimensions.every((dim) => dim.average === null));

const resumeRadar = buildResumeRadar(88, [
  { name: "基本信息完整性", score: 80, comment: "" },
  { name: "成果量化程度", score: 92, comment: "" },
]);
assert.deepEqual(resumeRadar, {
  score: 88,
  dimensions: [
    { name: "基本信息完整性", score: 80, comment: "" },
    { name: "成果量化程度", score: 92, comment: "" },
  ],
});
assert.deepEqual(buildResumeRadar(86, null), { score: 86, dimensions: [] });
assert.deepEqual(buildResumeRadar(null, null), { score: null, dimensions: [] });

console.log("⑧ 汇总入口 buildDashboardStats");
const stats = buildDashboardStats(
  {
    jobs,
    companies,
    interviews,
    corpus: {
      items: [],
      importedInterviews: {},
    },
    pipeline,
    tailoredCount: 2,
    integrityScore: 88,
    integrityDimensions: [
      { name: "基本信息完整性", score: 80, comment: "" },
      { name: "成果量化程度", score: 92, comment: "" },
    ],
  },
  "7d",
  today,
  cityOf,
);
assert.equal(stats.funnel.startedRate, 75);
assert.deepEqual(
  stats.funnel.funnel.stages.map((stage) => [stage.label, stage.count, stage.rate]),
  [
    ["已建档", 4, null],
    ["已投递", 2, 50],
    ["面试中", 1, 50],
    // 终态是分流终点，不按上一段算转化率（否则「未通过」会算成 > 100%）。
    ["发放 Offer", 1, null],
  ],
);

console.log("⑨ 漏斗边界：旧阶段名不丢人、终态不算转化率");
{
  const renamedPipeline = {
    stages: [
      { name: "待投递", final: false },
      { name: "简历通过", final: false },
      { name: "Offer", final: true },
      { name: "未通过", final: true },
    ],
  };
  const renamedJobs = [
    // 时间线里的阶段名已不在流水线里（用户改过名）：按进入第一个非终态阶段算。
    { ...jobBase, id: "job_old_stage", timeline: [{ stage: "已投递", at: "2026-12-01", note: "" }] },
    // 只到达终态：不把前面的阶段凭空算上。
    { ...jobBase, id: "job_only_final", timeline: [{ stage: "Offer", at: "2026-12-01", note: "" }] },
    // 到达终态「未通过」：转化率为 null，不能算出 100% 以上。
    { ...jobBase, id: "job_rejected", timeline: [{ stage: "待投递", at: "2026-12-01", note: "" }, { stage: "未通过", at: "2026-12-02", note: "" }] },
    { ...jobBase, id: "job_rejected2", timeline: [{ stage: "待投递", at: "2026-12-01", note: "" }, { stage: "未通过", at: "2026-12-02", note: "" }] },
  ];
  const edge = buildDashboardStats(
    {
      jobs: renamedJobs,
      companies: [],
      interviews: [],
      corpus: { items: [], importedInterviews: {} },
      pipeline: renamedPipeline,
      tailoredCount: 0,
      integrityScore: null,
      integrityDimensions: null,
    },
    "all",
    today,
    cityOf,
  );
  assert.deepEqual(
    edge.funnel.funnel.stages.map((stage) => [stage.label, stage.count, stage.rate]),
    [
      ["已建档", 4, null],
      ["待投递", 3, 75],
      ["简历通过", 0, 0],
      ["Offer", 1, null],
      ["未通过", 2, null],
    ],
    "旧阶段名按进入流水线算、只到终态不虚增前段、终态 rate 为 null（不会 > 100%）",
  );
  assert.equal(edge.funnel.startedRate, 100, "四条时间线非空 → 全部已入流水线");
}
assert.deepEqual(stats.newInRange, { jobs: 1, companies: 1, interviews: 1 });
assert.deepEqual(stats.resumes, {
  tailoredCount: 2,
  integrityScore: 88,
  radar: {
    score: 88,
    dimensions: [
      { name: "基本信息完整性", score: 80, comment: "" },
      { name: "成果量化程度", score: 92, comment: "" },
    ],
  },
});
assert.equal(stats.stageDistribution.length, 4);
assert.equal(stats.match.evaluated, 3);
assert.equal(stats.matchRadar.evaluated, 3);
assert.equal(stats.matchRadar.averageScore, 71.7);
assert.equal(stats.companies.total, 3);
assert.equal(stats.jobs.platforms[0]?.label, "BOSS 直聘");

console.log("✓ P37 数据统计纯函数冒烟全部通过");
