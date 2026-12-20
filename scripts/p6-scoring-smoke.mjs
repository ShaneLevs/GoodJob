/**
 * P6 第 0 批评分冒烟（jiti 直跑 src/main TS 源码，不启动 Electron，不调模型）。
 *
 * 覆盖 scoring/rules.ts 的三件事：
 * 1. schema 每维用自己的上限：越界被拒（而不是静默夹成满分）；
 * 2. 总分与封顶由程序算：五维求和 → 应用最严封顶；
 * 3. 报告组装：dimensions 由 trace 派生、不影响结果的封顶被丢掉、证据透传。
 *
 * 运行：node scripts/p6-scoring-smoke.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const {
  COMPONENT_LIMITS,
  COMPONENT_LABELS,
  CAP_LIMITS,
  MATCH_REPORT_TOOL,
  reportSchema,
  matchReportIssues,
  matchPrompt,
  correctionPrompt,
  reviewPrompt,
  buildMatchReport,
} = await jiti.import("../src/main/services/scoring/rules.ts");
const { NoObjectGeneratedError, APICallError } = await jiti.import("ai");

/** 五维求和（测试辅助）。 */
function sumOf(output) {
  return Object.keys(COMPONENT_LIMITS).reduce((sum, key) => sum + output[key].score, 0);
}

// ———————————————— 常量 ————————————————

assert.deepEqual(
  Object.values(COMPONENT_LIMITS),
  [40, 25, 15, 10, 10],
  "五维上限与 BossHunter 口径一致",
);
assert.equal(
  Object.values(COMPONENT_LIMITS).reduce((sum, value) => sum + value, 0),
  100,
  "五个上限之和必须是 100",
);
assert.deepEqual(CAP_LIMITS, {
  technical_required: 55,
  sales_acquisition_core: 65,
  weak_core_transfer: 70,
});

// ———————————————— schema：越界必须被拒 ————————————————

/** 一份合法输出（各维取中位，总分 44）。 */
function sample(overrides = {}) {
  return {
    roleSummary: "负责招聘平台的后端服务",
    coreDuties: { evidence: "做过招聘系统的职位检索与投递链路", score: 30 },
    transferableEvidence: { evidence: "同类撮合业务的检索与消息系统", score: 15 },
    hardRequirements: { evidence: "本科、5 年经验均满足", score: 12 },
    toolsIndustry: { evidence: "用过 Node / Postgres，非招聘行业", score: 5 },
    practicalFit: { evidence: "同城，薪资区间有交集", score: 8 },
    caps: [],
    hardGaps: [],
    summaryReason: "职责高度对口，行业经验可迁移",
    missing: "",
    ...overrides,
  };
}

assert.equal(reportSchema.safeParse(sample()).success, true, "合法输出通过");

// 每一维各测一条越界：这是第 0 批要修的核心缺陷。
for (const [key, limit] of Object.entries(COMPONENT_LIMITS)) {
  const over = {
    ...sample(),
    [key]: { evidence: "越界测试", score: limit + 1 },
  };
  const parsed = reportSchema.safeParse(over);
  assert.equal(parsed.success, false, `${key} 超过 ${limit} 应被拒绝`);
  assert.match(
    String(parsed.error?.issues?.[0]?.message ?? ""),
    /too big|less than or equal/i,
    `${key} 的拒绝原因应指向上限`,
  );
  // 边界值本身合法
  const edge = { ...sample(), [key]: { evidence: "边界测试", score: limit } };
  assert.equal(reportSchema.safeParse(edge).success, true, `${key} 等于上限应通过`);
}

// 小数与负数
assert.equal(
  reportSchema.safeParse({ ...sample(), coreDuties: { evidence: "小数", score: 12.5 } }).success,
  false,
  "非整数分数被拒绝",
);
assert.equal(
  reportSchema.safeParse({ ...sample(), coreDuties: { evidence: "负数", score: -1 } }).success,
  false,
  "负数被拒绝",
);

// 旧病复现：practicalFit 写 20（历史上是「夹成 10 分」）
const legacyBug = reportSchema.safeParse({
  ...sample(),
  practicalFit: { evidence: "满分 10 却写 20", score: 20 },
});
assert.equal(legacyBug.success, false, "practicalFit=20 必须被拒绝，不能被夹成 10");

// 回归（2026-12）：deepseek-flash 的 evidence 常写到 250–450 字、summaryReason 到 260 多字，
// 旧 schema 用 160/240 字硬拒导致 job-match 每次都以 NoObjectGeneratedError 失败；
// 没有封顶/缺口/缺失时模型也常直接返回 null。这些正常输出不能再把整份评分作废。
{
  const verbose = reportSchema.safeParse({
    ...sample(),
    roleSummary: "岗".repeat(180),
    coreDuties: { evidence: "证".repeat(460), score: 30 },
    summaryReason: "结".repeat(270),
    caps: null,
    hardGaps: null,
    missing: null,
  });
  assert.equal(verbose.success, true, "偏长文字与 null 空字段应被接受");
  assert.deepEqual(verbose.data?.caps, [], "null caps 归一为空数组");
  assert.deepEqual(verbose.data?.hardGaps, [], "null hardGaps 归一为空数组");
  assert.equal(verbose.data?.missing, "", "null missing 归一为空字符串");
}

// ———————————————— 总分：程序求和 + 封顶 ————————————————

{
  const report = buildMatchReport(sample(), "main", Date.parse("2026-12-03T10:00:00Z"));
  assert.equal(report.trace.rawScore, 70, "五维求和 = 原始分");
  assert.equal(report.trace.finalScore, 70, "没有封顶时最终分等于原始分");
  assert.deepEqual(report.trace.caps, [], "没有封顶规则");
  assert.equal(report.trace.evaluatedAt, "2026-12-03T10:00:00.000Z", "时间由调用方给");
  assert.equal(report.dimensions.length, 5, "展示五维");
  assert.deepEqual(
    report.dimensions.map((item) => item.name),
    Object.values(COMPONENT_LABELS),
    "维度顺序固定",
  );
  // 30/40 → 75 分
  assert.equal(report.dimensions[0]?.score, 75, "维度百分比按自己的满分折算");
  assert.equal(report.trace.components.coreDuties.maxScore, 40, "maxScore 由程序固定");
}

// 封顶：raw > cap 时压到 cap，并记录原因
{
  const report = buildMatchReport(
    {
      ...sample(),
      caps: [{ kind: "technical_required", reason: "JD 要求熟悉 SQL 调优，简历未体现" }],
    },
    "tailored",
    Date.parse("2026-12-03T10:00:00Z"),
  );
  assert.equal(report.trace.rawScore, 70);
  assert.equal(report.trace.finalScore, 55, "命中 55 分封顶");
  assert.equal(report.trace.caps.length, 1);
  assert.match(report.trace.caps[0]?.reason ?? "", /SQL 调优/);
  assert.match(report.conclusion, /封顶/, "结论里说明封顶");
  assert.equal(report.trace.resumeSource, "tailored", "记录评分材料来源");
}

// 多档命中：取最严（原始分 70 时 70 分封顶不压低分数，会被丢掉）
{
  const report = buildMatchReport(
    {
      ...sample(),
      coreDuties: { evidence: "核心职责", score: 36 },
      transferableEvidence: { evidence: "可迁移", score: 22 },
      hardRequirements: { evidence: "硬性", score: 14 },
      toolsIndustry: { evidence: "工具", score: 9 },
      practicalFit: { evidence: "实际", score: 9 },
      caps: [
        { kind: "weak_core_transfer", reason: "只有辅助职责可迁移" },
        { kind: "technical_required", reason: "缺必需硬技术" },
      ],
    },
    "main",
  );
  assert.equal(report.trace.rawScore, 90);
  assert.equal(report.trace.finalScore, 55, "两档封顶取更严的 55");
  assert.equal(report.trace.caps.length, 2, "两个封顶都真的压低了分数");
}

// 不影响结果的封顶丢弃
{
  const report = buildMatchReport(
    {
      ...sample(),
      coreDuties: { evidence: "核心职责", score: 20 },
      transferableEvidence: { evidence: "可迁移", score: 10 },
      hardRequirements: { evidence: "硬性", score: 8 },
      toolsIndustry: { evidence: "工具", score: 5 },
      practicalFit: { evidence: "实际", score: 5 },
      caps: [{ kind: "weak_core_transfer", reason: "70 分封顶" }],
    },
    "main",
  );
  assert.equal(report.trace.rawScore, 48);
  assert.equal(report.trace.finalScore, 48, "原始分低于封顶线时不改分");
  assert.deepEqual(report.trace.caps, [], "没起作用的封顶不进报告");
  assert.doesNotMatch(report.conclusion, /封顶/, "结论也不提");
}

// 同档重复只留第一条
{
  const report = buildMatchReport(
    {
      ...sample(),
      caps: [
        { kind: "technical_required", reason: "第一条" },
        { kind: "technical_required", reason: "第二条" },
      ],
    },
    "main",
  );
  assert.equal(report.trace.caps.length, 1);
  assert.equal(report.trace.caps[0]?.reason, "第一条");
}

// 越界输入（绕过 schema）在组装阶段仍要抛错
{
  for (const key of Object.keys(COMPONENT_LIMITS)) {
    assert.throws(
      () =>
        buildMatchReport(
          { ...sample(), [key]: { evidence: "越界", score: COMPONENT_LIMITS[key] + 1 } },
          "main",
        ),
      /越界/,
      `${key} 在组装阶段越界应抛错`,
    );
  }
}

// ———————————————— 提示词 ————————————————

{
  const prompt = matchPrompt(
    { title: "后端工程师", salaryBand: "25-40k", jd: "负责招聘系统后端" },
    "简历正文",
    "主简历",
  );
  assert.match(prompt, /coreDuties ≤ 40/);
  assert.match(prompt, /practicalFit ≤ 10/);
  assert.match(prompt, /25-40k/);
  assert.doesNotMatch(prompt, /undefined/, "空字段不能漏进提示词");

  // OpenAI 兼容协议不发 schema：字段结构必须写在提示词里，否则模型会自创结构。
  for (const key of Object.keys(COMPONENT_LIMITS)) {
    assert.match(prompt, new RegExp(`"${key}": \\{`), `提示词要给出 ${key} 的对象结构`);
  }
  assert.match(prompt, /不要改成数组/, "明确禁止把五维写成数组");
  assert.match(prompt, /"roleSummary"/);
  assert.match(prompt, /"summaryReason"/);
  assert.match(prompt, /"missing"/);
  assert.ok(prompt.includes(MATCH_REPORT_TOOL), "提示词明确要求调用评分提交工具");
  assert.match(prompt, /ok=false/, "提示词告知工具校验失败后如何重试");
  // 结构示例要是合法 JSON：模型照着写，示例本身漏逗号就会把它带歪。
  const shapeText = prompt.slice(prompt.indexOf(`请调用 ${MATCH_REPORT_TOOL}`));
  const block = shapeText.slice(shapeText.indexOf("{"), shapeText.lastIndexOf("}") + 1);
  const shape = JSON.parse(block);
  assert.deepEqual(
    Object.keys(shape),
    ["roleSummary", ...Object.keys(COMPONENT_LIMITS), "caps", "hardGaps", "summaryReason", "missing"],
    "结构示例的字段顺序与 reportSchema 一致",
  );

  const retry = correctionPrompt(prompt);
  assert.match(retry, /没有通过校验/);
  assert.match(retry, /transferableEvidence ≤ 25/);
  assert.match(retry, new RegExp(MATCH_REPORT_TOOL));
}

// ———————————————— 工具侧完整性校验 ————————————————

{
  assert.deepEqual(matchReportIssues(sample()), [], "完整合法的输出没有问题");
  const blank = matchReportIssues({
    ...sample(),
    roleSummary: "   ",
    coreDuties: { evidence: " ", score: 30 },
    caps: [{ kind: "technical_required", reason: " " }],
    hardGaps: [" "],
    summaryReason: "\n",
  });
  assert.ok(blank.some((issue) => /roleSummary/.test(issue)), "空 roleSummary 被指出来");
  assert.ok(blank.some((issue) => /coreDuties\.evidence/.test(issue)), "空 evidence 被指出来");
  assert.ok(blank.some((issue) => /caps\[0\]\.reason/.test(issue)), "空 caps reason 被指出来");
  assert.ok(blank.some((issue) => /hardGaps\[0\]/.test(issue)), "空 hardGaps 被指出来");
  assert.ok(blank.some((issue) => /summaryReason/.test(issue)), "空 summaryReason 被指出来");
  // 绕过 schema 的越界分数也要在工具侧拦住。
  const over = matchReportIssues({ ...sample(), practicalFit: { evidence: "有证据", score: 11 } });
  assert.ok(over.some((issue) => /practicalFit/.test(issue)), "越界分数被指出来");
}

// ———————————————— P6-D：二次复核合并 ————————————————

const { mergeReviewOutputs, shouldSecondReview, SECOND_REVIEW_BAND } = await jiti.import(
  "../src/main/services/scoring/merge.ts",
);

{
  // 两份完全相同的评分：合并结果必须与单份一致（幂等）。
  const single = sample();
  const merged = mergeReviewOutputs(single, single);
  for (const [key, limit] of Object.entries(COMPONENT_LIMITS)) {
    assert.equal(merged[key].score, single[key].score, `${key} 相同输入合并后不变`);
    assert.ok(merged[key].score <= limit);
  }
  assert.equal(buildMatchReport(merged, "main").trace.rawScore, 70, "总分守恒");
}

// 奇偶混合：floor 平均 + 余数补给奇数维 → 总和必须等于目标分。
{
  const first = sample();
  const review = sample({
    coreDuties: { evidence: "复核 31", score: 31 },
    transferableEvidence: { evidence: "复核 16", score: 16 },
    hardRequirements: { evidence: "复核 13", score: 13 },
    toolsIndustry: { evidence: "复核 6", score: 6 },
    practicalFit: { evidence: "复核 9", score: 9 },
  });
  const merged = mergeReviewOutputs(first, review);
  const firstRaw = sumOf(first);
  const reviewRaw = sumOf(review);
  const target = Math.floor((firstRaw + reviewRaw + 1) / 2);
  assert.equal(sumOf(merged), target, "合并后总和等于两份平均取整");
  for (const [key, limit] of Object.entries(COMPONENT_LIMITS)) {
    assert.ok(merged[key].score <= limit, `${key} 不越界`);
    assert.ok(
      merged[key].score >= Math.min(first[key].score, review[key].score),
      `${key} 不低于两份的较小值`,
    );
    assert.ok(
      merged[key].score <= Math.max(first[key].score, review[key].score),
      `${key} 不高于两份的较大值`,
    );
  }
}

// 封顶取并集（同档取更严），hardGaps 去重，文字字段优先复核版。
{
  const first = sample({
    caps: [{ kind: "weak_core_transfer", reason: "首次" }],
    hardGaps: ["缺 A", "缺 B"],
    summaryReason: "首次结论",
    missing: "",
  });
  const review = sample({
    caps: [
      { kind: "technical_required", reason: "复核" },
      { kind: "weak_core_transfer", reason: "复核" },
    ],
    hardGaps: ["缺 B", "缺 C"],
    summaryReason: "复核结论",
    missing: "复核缺口",
  });
  const merged = mergeReviewOutputs(first, review);
  assert.deepEqual(
    merged.caps.map((cap) => cap.kind).sort(),
    ["technical_required", "weak_core_transfer"],
    "封顶取并集",
  );
  assert.deepEqual(merged.hardGaps, ["缺 A", "缺 B", "缺 C"], "hardGaps 去重合并");
  assert.equal(merged.summaryReason, "复核结论", "文字字段优先复核版");
  assert.equal(merged.missing, "复核缺口");
  assert.equal(mergeReviewOutputs(sample({ missing: "" }), sample({ missing: "" })).missing, "");
  assert.equal(
    mergeReviewOutputs(sample({ summaryReason: "首次" }), sample({ summaryReason: "" })).summaryReason,
    "首次",
    "复核为空时回落首次",
  );
}

// 触发条件：只在临界带 [68,79] 且开启时为 true。
{
  assert.deepEqual(SECOND_REVIEW_BAND, { min: 68, max: 79 });
  assert.equal(shouldSecondReview(true, 67), false, "低于 68 不复核");
  assert.equal(shouldSecondReview(true, 68), true, "闭区间下界");
  assert.equal(shouldSecondReview(true, 79), true, "闭区间上界");
  assert.equal(shouldSecondReview(true, 80), false, "高于 79 不复核");
  assert.equal(shouldSecondReview(false, 70), false, "开关关闭时不复核");
}

// ———————————————— P6-D：失败分级 ————————————————

const { classifyScoringError, describeScoringFailure } = await jiti.import(
  "../src/main/services/scoring/errors.ts",
);

{
  const noResponse = { modelId: "m", timestamp: new Date() };
  const noUsage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
  const invalid = new NoObjectGeneratedError({
    message: "输出不合法",
    text: "{}",
    response: noResponse,
    usage: noUsage,
    finishReason: "stop",
  });
  assert.equal(classifyScoringError(invalid).kind, "invalid_output");
  assert.equal(classifyScoringError(invalid).retryable, false);

  const truncated = new NoObjectGeneratedError({
    message: "被截断",
    text: "{}",
    response: noResponse,
    usage: noUsage,
    finishReason: "length",
  });
  assert.equal(classifyScoringError(truncated).kind, "truncated");
  assert.equal(classifyScoringError(truncated).retryable, true, "截断可重试");

  for (const [status, kind] of [
    [401, "auth"],
    [403, "auth"],
    [429, "rate_limited"],
    [500, "network"],
  ]) {
    const error = new APICallError({
      message: `HTTP ${status}`,
      url: "https://example.com/v1",
      requestBodyValues: {},
      statusCode: status,
      responseBody: "",
      isRetryable: status >= 500,
    });
    const meta = classifyScoringError(error);
    assert.equal(meta.kind, kind, `HTTP ${status} → ${kind}`);
    assert.ok(meta.hint !== "", `${kind} 必须给出可执行的下一步`);
  }

  const aborted = Object.assign(new Error("aborted"), { name: "AbortError" });
  assert.equal(classifyScoringError(aborted).kind, "aborted");
  assert.equal(classifyScoringError("随便一个字符串").kind, "unknown");

  assert.match(
    describeScoringFailure(new APICallError({
      message: "invalid api key",
      url: "https://example.com/v1",
      requestBodyValues: {},
      statusCode: 401,
      isRetryable: false,
    })),
    /去「设置 → 模型设置」/,
    "失败信息带可执行提示",
  );
}

// ———————————————— §9：结构化模型预检 ————————————————

const { testModel } = await jiti.import("../src/main/services/model-probe.ts");

{
  // 配置不完整时本地就能判定，不发请求：每条 finding 都要给出要改哪。
  const missingKey = await testModel({
    providerId: "p1",
    providerName: "测试供应商",
    protocol: "openai-chat",
    baseURL: "https://api.example.com/v1",
    apiKey: "",
    missingApiKey: true,
    modelId: "m1",
    modelName: "M1",
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    reasoning: false,
    vision: false,
  });
  assert.equal(missingKey.ok, false);
  assert.ok(Array.isArray(missingKey.checks));
  const keyFinding = missingKey.checks.find((check) => check.id === "api-key");
  assert.equal(keyFinding.status, "error");
  assert.match(keyFinding.action, /模型设置/, "要给出可执行的下一步");
  assert.equal(
    missingKey.checks.find((check) => check.id === "base-url").status,
    "pass",
    "Base URL 已填时判通过",
  );

  const missingUrl = await testModel({
    providerId: "p1",
    providerName: "测试供应商",
    protocol: "openai-chat",
    baseURL: "   ",
    apiKey: "sk-test",
    missingApiKey: false,
    modelId: "m1",
    modelName: "M1",
    contextWindow: 200_000,
    maxOutputTokens: 64_000,
    reasoning: false,
    vision: false,
  });
  assert.equal(missingUrl.ok, false);
  assert.equal(
    missingUrl.checks.find((check) => check.id === "base-url").status,
    "error",
  );
  assert.equal(
    missingUrl.checks.find((check) => check.id === "api-key").status,
    "pass",
  );
}

console.log("p6-scoring-smoke: ok（上限拒绝 / 求和 / 封顶 / 复核合并 / 失败分级 / 预检 / 提示词）");
