/**
 * P28 模拟面试独立复盘评估器冒烟（纯函数 + mock 模型，jiti 直跑 main 侧 TS，不启动 Electron、不连真实模型）。
 *
 * 覆盖规格 §5 的评估器与数据链路：
 * 1. 结构化输出解析 / 归一化：分数取整夹紧、四维齐全规范、证据校验、roundAssessments 对齐、
 *    空白场次强制 score=null 四维全 null、参考回答思路标注、rounds[].note 同步回写；
 * 2. 输入材料：完整对话原文 + 轮次记录 + 岗位 / JD + 基准简历（定制稿优先，否则主简历）+
 *    公司档案 / 调研快照 + 形式与侧重点；对话原文权威；控制消息 / 工具调用不计入回答；
 * 3. 失败重试：输出不合法 / 请求失败自动重试一次；仍失败落失败态并给出人话原因，不写半成品；
 *    未配置模型落失败态（模型不可用）且不调用模型；
 * 4. 并发与幂等：同时只生成一次；成功后不可覆盖 / 重试；失败可重试且生成中重复点击不重复启动；
 * 5. 删除面试 / 删除岗位取消生成、晚到结果不写回；生成中重启按中断处理为失败并可重试；
 * 6. 旧记录读取：旧 Markdown 总评保留旧字段，不补造结构化字段；无 review 的旧记录不自动生成。
 *
 * 运行：node scripts/p28-interview-review-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const raw = path.join(here, "p3-smoke-raw-stub.mjs");
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
    "./SKILL.md?raw": raw,
    "./references/interview-strategy.md?raw": raw,
    "./references/section-checklist.md?raw": raw,
    "./references/workflow.md?raw": raw,
    "./references/jd-analysis.md?raw": raw,
    "./references/matching-diagnosis.md?raw": raw,
    "./references/scoring-rubric.md?raw": raw,
    "./references/writing-standards.md?raw": raw,
    "./references/troubleshooting.md?raw": raw,
  },
});

const { MockLanguageModelV4 } = await import("ai/test");

const { InterviewReviewService, normalizeInterviewReview } = await jiti.import(
  "../src/main/services/interview-review.ts",
);
const { removeJobCascade } = await jiti.import("../src/main/workspace/job-removal.ts");
const {
  InterviewsStore,
  INTERRUPTED_REVIEW_REASON,
} = await jiti.import("../src/main/stores/domain/interviews.ts");
const { CompaniesStore } = await jiti.import("../src/main/stores/domain/companies.ts");
const { JobsStore } = await jiti.import("../src/main/stores/domain/jobs.ts");
const { PipelineStore } = await jiti.import("../src/main/stores/domain/pipeline.ts");
const { ResumeStore } = await jiti.import("../src/main/stores/resumes.ts");
const { ConversationsStore } = await jiti.import("../src/main/stores/conversations.ts");
const { ModelSessionStore } = await jiti.import("../src/main/agent/model-fallback.ts");
const { ModelsStore } = await jiti.import("../src/main/stores/models.ts");
const { ensureWorkspaceDirs, rootPaths, workspacePaths } = await jiti.import(
  "../src/main/workspace/paths.ts",
);

let passed = 0;
function ok(condition, message) {
  assert.ok(condition, message);
  passed += 1;
  console.log(`  ✓ ${message}`);
}
function equal(actual, expected, message) {
  assert.equal(actual, expected, message);
  passed += 1;
  console.log(`  ✓ ${message}`);
}

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-review-smoke-"));

const MODEL_DRAFT = {
  providers: [
    {
      id: "mock",
      name: "Mock",
      protocol: "openai-chat",
      baseURL: "http://127.0.0.1:1/v1",
      enabled: true,
      apiKey: "test-key",
      models: [
        {
          id: "mock-model",
          name: "Mock Model",
          enabled: true,
          contextWindow: 200000,
          maxOutputTokens: 8192,
          toolCall: true,
        },
      ],
    },
  ],
  defaultModel: { providerId: "mock", modelId: "mock-model" },
  autoFallback: false,
};

let harnessSeq = 0;
async function createHarness({ configured = true } = {}) {
  harnessSeq += 1;
  const root = path.join(tmpRoot, `case-${harnessSeq}`);
  const rp = rootPaths(root);
  fs.mkdirSync(rp.workspaces, { recursive: true });
  const paths = workspacePaths(root, `ws_review${harnessSeq}`);
  ensureWorkspaceDirs(paths);
  const companies = new CompaniesStore(paths);
  const pipeline = new PipelineStore(paths);
  const jobs = new JobsStore(paths, companies, pipeline);
  const resumes = new ResumeStore(paths, () => {});
  const conversations = new ConversationsStore(paths);
  const interviews = new InterviewsStore(paths, jobs, resumes);
  const models = new ModelsStore(rp);
  if (configured) await models.save(MODEL_DRAFT);
  const modelSessions = new ModelSessionStore(models);
  return {
    root,
    rp,
    paths,
    companies,
    pipeline,
    jobs,
    resumes,
    conversations,
    interviews,
    models,
    modelSessions,
  };
}

function makeService(env, buildModel) {
  return new InterviewReviewService({
    workspaceId: env.paths.id,
    models: env.models,
    modelSessions: env.modelSessions,
    interviews: env.interviews,
    jobs: env.jobs,
    companies: env.companies,
    resumes: env.resumes,
    conversations: env.conversations,
    buildModel,
  });
}

function result(text) {
  return {
    content: [{ type: "text", text }],
    finishReason: { unified: "stop", raw: undefined },
    usage: {
      inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 10, text: 10, reasoning: 0 },
    },
    warnings: [],
  };
}

function promptText(options) {
  const parts = [];
  for (const message of options.prompt ?? []) {
    if (typeof message.content === "string") {
      parts.push(message.content);
      continue;
    }
    for (const part of message.content ?? []) {
      if (part && part.type === "text" && typeof part.text === "string") parts.push(part.text);
    }
  }
  return parts.join("\n");
}

/**
 * 按队列返回响应的 mock 模型：元素可以是对象（JSON 输出）、字符串（原样文本）、
 * Error（抛错）或 { __tool, input }（一次工具调用，用于验证 Agent 工具路径）。
 */
function mockQueue(responses) {
  let index = 0;
  const prompts = [];
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      prompts.push(promptText(options));
      const next = responses[Math.min(index, responses.length - 1)];
      index += 1;
      if (next instanceof Error) throw next;
      if (next !== null && typeof next === "object" && typeof next.__tool === "string") {
        return {
          content: [
            {
              type: "tool-call",
              toolCallId: `call_${index}`,
              toolName: next.__tool,
              input: JSON.stringify(next.input ?? {}),
            },
          ],
          finishReason: { unified: "tool-calls", raw: undefined },
          usage: {
            inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
            outputTokens: { total: 10, text: 10, reasoning: 0 },
          },
          warnings: [],
        };
      }
      const text = typeof next === "string" ? next : JSON.stringify(next);
      return result(text);
    },
    doStream: async () => {
      throw new Error("评估器不应使用流式");
    },
  });
  return {
    model,
    prompts,
    get calls() {
      return index;
    },
  };
}

/** 可控挂起的 mock：用于并发 / 取消 / 晚到结果测试。 */
function mockDeferred(makeResponse) {
  let calls = 0;
  let release;
  let startedResolve;
  const started = new Promise((resolve) => {
    startedResolve = resolve;
  });
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const prompts = [];
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      calls += 1;
      prompts.push(promptText(options));
      startedResolve();
      const payload = await gate;
      if (payload instanceof Error) throw payload;
      return result(JSON.stringify(payload));
    },
    doStream: async () => {
      throw new Error("评估器不应使用流式");
    },
  });
  return {
    model,
    prompts,
    started,
    release: () => release(makeResponse()),
    releaseError: (error) => release(error),
    get calls() {
      return calls;
    },
  };
}

function makeOutput(overrides = {}) {
  return {
    score: 80,
    overall: "整体表达清楚，最值得改进的是补充量化结果与方案取舍。",
    strengths: ["第 1 轮有具体优化数据"],
    weaknesses: ["第 2 轮没有说明方案权衡"],
    suggestions: ["第 2 轮用 STAR 重写，补上个人行动与结果数字"],
    dimensions: [
      {
        id: "expression",
        name: "表达",
        score: 82,
        comment: "表达清楚，能先给结论。",
        evidence: [{ roundNo: 1, quote: "我负责编辑器核心模块" }],
      },
      {
        id: "depth",
        name: "深度",
        score: 76,
        comment: "细节基本够，但缺少取舍说明。",
        evidence: [{ roundNo: 1, quote: "用性能面板定位到重复渲染", note: "有定位过程" }],
      },
      {
        id: "structure",
        name: "结构",
        score: 80,
        comment: "回答有先后顺序。",
        evidence: [{ roundNo: 2, quote: "做了 memo 和虚拟滚动" }],
      },
      {
        id: "match",
        name: "岗位匹配",
        score: null,
        comment: "本场未考察到：没有针对 JD 跨端要求的回答。",
        evidence: [],
      },
    ],
    roundAssessments: [
      {
        roundNo: 1,
        verdict: "strong",
        summary: "第 1 轮有数据、表达清楚。",
        gaps: [],
        referenceAnswer: "参考回答思路（不是标准答案）：按 STAR 组织真实项目。",
      },
      {
        roundNo: 2,
        verdict: "mixed",
        summary: "第 2 轮给出方案但缺少取舍说明。",
        gaps: ["缺少方案权衡"],
      },
    ],
    ...overrides,
  };
}

function blankOutput() {
  return makeOutput({
    score: null,
    overall: "本场没有任何有效问答，暂无可复盘内容。",
    strengths: [],
    weaknesses: [],
    suggestions: [],
    dimensions: [
      { id: "expression", name: "表达", score: null, comment: "本场未考察到：没有有效回答。", evidence: [] },
      { id: "depth", name: "深度", score: null, comment: "本场未考察到：没有有效回答。", evidence: [] },
      { id: "structure", name: "结构", score: null, comment: "本场未考察到：没有有效回答。", evidence: [] },
      { id: "match", name: "岗位匹配", score: null, comment: "本场未考察到：没有有效回答。", evidence: [] },
    ],
    roundAssessments: [],
  });
}

function seedInterview(env, options = {}) {
  const {
    title = "资深前端工程师",
    jd = "# JD\n\n- 负责跨端编辑器\n- JD 独特要求：性能优化",
    tailored = true,
    rounds = 2,
    focus = "重点考察性能优化与取舍",
    companyResearch = "## 基础信息\n\n- 公司调研独特快照：做协同办公",
    mode = "text",
  } = options;
  let companyId = null;
  if (companyResearch !== undefined) {
    const { company } = env.companies.ensure({
      name: "测试科技",
      industry: "互联网",
      scale: "500-999人",
      city: "杭州",
      research: companyResearch,
    });
    companyId = company.id;
  }
  const job = env.jobs.create({ title, jd, companyId });
  env.resumes.save({ kind: "main" }, "# 主简历\n\n- 主简历独特经历：企业知识库 3 万员工");
  if (tailored) env.resumes.writeTailored(job.id, "# 定制简历\n\n- 定制稿独特经历：编辑器性能从 2s 降到 800ms");
  const interview = env.interviews.create({
    jobId: job.id,
    mode,
    focus,
  });
  if (rounds >= 1) {
    env.interviews.logRound(interview.id, {
      question: "介绍你最熟悉的项目",
      followUps: ["你具体负责什么？"],
      answer: "面试官摘要：负责编辑器核心模块",
    });
  }
  if (rounds >= 2) {
    env.interviews.logRound(interview.id, {
      question: "怎么定位性能瓶颈？",
      followUps: [],
      answer: "面试官摘要：用性能面板定位",
    });
  }
  env.conversations.updateMessages(`interview:${interview.id}`, [
    {
      id: "u-0",
      role: "user",
      parts: [{ type: "text", text: "（面试开始）请先读取岗位与简历后再提问，这是系统控制消息不计入回答。" }],
    },
    {
      id: "a-1",
      role: "assistant",
      parts: [
        { type: "text", text: "请介绍一下你最熟悉的项目，以及你具体负责哪一部分？" },
        {
          type: "tool-interview_round_log",
          state: "output-available",
          input: { question: "介绍你最熟悉的项目", answer: "面试官摘要" },
          output: "已记录第 1 题（自由提问，不设目标题数）。",
        },
      ],
    },
    {
      id: "u-1",
      role: "user",
      parts: [
        {
          type: "text",
          text: "我负责编辑器核心模块，把首屏耗时从 2s 降到 800ms；用性能面板定位到重复渲染。",
        },
      ],
    },
    {
      id: "a-2",
      role: "assistant",
      parts: [{ type: "text", text: "追问：你具体怎么定位瓶颈？做了哪些方案取舍？" }],
    },
    {
      id: "u-2",
      role: "user",
      parts: [{ type: "text", text: "用性能面板定位到重复渲染，做了 memo 和虚拟滚动。" }],
    },
    {
      id: "a-3",
      role: "assistant",
      parts: [{ type: "text", text: "明白了。" }],
    },
    {
      id: "u-3",
      role: "user",
      parts: [{ type: "text", text: "（我选择提前结束）请立即收束这场面试：调用 interview_finish。" }],
    },
  ]);
  return { job, interview };
}

async function waitFor(check, label, timeoutMs = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`等待超时：${label}`);
}

try {
  console.log("P28 模拟面试独立复盘评估器冒烟");

  // ———————————————— 1. 归一化 / 校验（纯函数） ————————————————

  console.log("① 输出归一化与校验");
  {
    const rounds = [
      { no: 1, question: "Q1", answer: "A1" },
      { no: 2, question: "Q2", answer: "A2" },
    ];
    const raw = makeOutput({
      score: 59.4,
      strengths: ["  亮点一  ", "", " 亮点二"],
      dimensions: [
        { id: "expression", name: "随便", score: 105, comment: "  表达评语  ", evidence: [{ roundNo: 1, quote: " 原话  " }] },
        { id: "depth", name: "深度", score: -5, comment: "深度评语", evidence: [{ roundNo: 1, quote: "原话" }] },
        { id: "structure", name: "结构", score: 78.2, comment: "结构评语", evidence: [{ roundNo: 2, quote: "原话" }] },
        { id: "match", name: "岗位匹配", score: null, comment: "缺少 JD 证据", evidence: [] },
      ],
    });
    const normalized = normalizeInterviewReview(raw, { rounds, hasEffectiveAnswer: true });
    equal(normalized.score, 59, "score 四舍五入取整");
    assert.deepEqual(normalized.dimensions.map((item) => item.id), ["expression", "depth", "structure", "match"]);
    assert.deepEqual(normalized.dimensions.map((item) => item.name), ["表达", "深度", "结构", "岗位匹配"]);
    equal(normalized.dimensions[0].name, "表达", "维度名规范为固定中文名");
    equal(normalized.dimensions[0].score, 100, "超过 100 夹到 100");
    equal(normalized.dimensions[1].score, 0, "低于 0 夹到 0");
    equal(normalized.dimensions[2].score, 78, "小数分取整");
    equal(normalized.dimensions[3].score, null, "未考察到保留 null");
    assert.match(normalized.dimensions[3].comment, /未考察到/, "null 维度 comment 补充未考察到");
    passed += 1;
    assert.deepEqual(normalized.strengths, ["亮点一", "亮点二"]);
    assert.equal(normalized.dimensions[0].comment, "表达评语");
    assert.equal(normalized.dimensions[0].evidence[0].quote, "原话");
    assert.equal(normalized.roundAssessments.length, 2);
    assert.equal(normalized.roundAssessments[0].referenceAnswer, "参考回答思路（不是标准答案）：按 STAR 组织真实项目。");

    assert.throws(
      () =>
        normalizeInterviewReview(
          makeOutput({
            dimensions: makeOutput().dimensions.slice(0, 3),
          }),
          { rounds, hasEffectiveAnswer: true },
        ),
      /四项|缺少维度/,
      "四维不齐拒绝",
    );
    assert.throws(
      () =>
        normalizeInterviewReview(
          makeOutput({
            dimensions: [
              { ...makeOutput().dimensions[0], id: "depth" },
              ...makeOutput().dimensions.slice(1),
            ],
          }),
          { rounds, hasEffectiveAnswer: true },
        ),
      /重复|缺少维度/,
      "维度重复 / 缺失拒绝",
    );
    assert.throws(
      () =>
        normalizeInterviewReview(
          makeOutput({
            dimensions: [
              { ...makeOutput().dimensions[0], evidence: [] },
              ...makeOutput().dimensions.slice(1),
            ],
          }),
          { rounds, hasEffectiveAnswer: true },
        ),
      /至少需要一条原话证据/,
      "有分数维度缺证据拒绝",
    );
    assert.throws(
      () =>
        normalizeInterviewReview(
          makeOutput({
            dimensions: [
              {
                ...makeOutput().dimensions[0],
                evidence: [{ roundNo: 99, quote: "不存在的题号" }],
              },
              ...makeOutput().dimensions.slice(1),
            ],
          }),
          { rounds, hasEffectiveAnswer: true },
        ),
      /题号 99 不在本场/,
      "证据 roundNo 不在本场轮次记录拒绝",
    );
    assert.throws(
      () =>
        normalizeInterviewReview(
          makeOutput({ roundAssessments: makeOutput().roundAssessments.slice(0, 1) }),
          { rounds, hasEffectiveAnswer: true },
        ),
      /一一对应/,
      "roundAssessments 数量不一致拒绝",
    );
    assert.throws(
      () =>
        normalizeInterviewReview(
          makeOutput({
            roundAssessments: [
              { ...makeOutput().roundAssessments[1], roundNo: 2 },
              { ...makeOutput().roundAssessments[0], roundNo: 1 },
            ],
          }),
          { rounds, hasEffectiveAnswer: true },
        ),
      /题号必须为 1/,
      "roundAssessments 题号顺序错误拒绝",
    );
    assert.throws(
      () =>
        normalizeInterviewReview(
          makeOutput({
            score: 99,
            dimensions: makeOutput().dimensions.map((item) =>
              item.score === null ? item : { ...item, score: 40 },
            ),
          }),
          { rounds, hasEffectiveAnswer: true },
        ),
      /差距过大|口径不一致/,
      "总分与四维明显不一致拒绝（不虚高）",
    );
    passed += 1;

    const sparse = normalizeInterviewReview(
      makeOutput({
        score: null,
        dimensions: [
          { ...makeOutput().dimensions[0], score: 85 },
          { ...makeOutput().dimensions[1], score: null, comment: "本场只覆盖少数维度，证据不足。", evidence: [] },
          { ...makeOutput().dimensions[2], score: null, comment: "证据不足：没有考察结构。", evidence: [] },
          { ...makeOutput().dimensions[3], score: null, comment: "本场未考察到。", evidence: [] },
        ],
      }),
      { rounds, hasEffectiveAnswer: true },
    );
    equal(sparse.score, 85, "作答极少时只按有证据维度给参考分");
    equal(sparse.dimensions.filter((item) => item.score === null).length, 3, "其余维度保持 null");

    const blankRaw = blankOutput();
    const blank = normalizeInterviewReview(
      { ...blankRaw, score: 90, dimensions: blankRaw.dimensions.map((item) => ({ ...item, score: 90 })) },
      { rounds: [], hasEffectiveAnswer: false },
    );
    equal(blank.score, null, "没有任何有效回答时强制 score=null");
    ok(blank.dimensions.every((item) => item.score === null && /未考察到/.test(item.comment)), "空白场次四维全 null");

    const labeled = normalizeInterviewReview(
      makeOutput({
        roundAssessments: [
          { ...makeOutput().roundAssessments[0], referenceAnswer: "先结论后展开。" },
          makeOutput().roundAssessments[1],
        ],
      }),
      { rounds, hasEffectiveAnswer: true },
    );
    assert.match(labeled.roundAssessments[0].referenceAnswer, /^参考回答思路（不是标准答案）/, "referenceAnswer 自动补标注");
    passed += 1;
  }

  // ———————————————— 2. 评估器自动生成 + 材料 + 样式 ————————————————

  console.log("② 自动复盘、输入材料与落库");
  {
    const env = await createHarness();
    const { job, interview } = seedInterview(env);
    const mock = mockQueue([makeOutput()]);
    let capturedTarget = null;
    const service = makeService(env, (target) => {
      capturedTarget = target;
      return mock.model;
    });
    env.interviews.finish(interview.id);
    const finishedRecord = env.interviews.get(interview.id);
    equal(finishedRecord.review, null, "结束后面试 review 为 null");
    equal(finishedRecord.reviewStatus, "generating", "结束后复盘状态为生成中");
    await service.start(interview.id);
    const stored = env.interviews.get(interview.id);
    equal(stored.reviewStatus, "ready", "评估器成功后复盘状态已完成");
    equal(stored.reviewError, null, "成功后无失败原因");
    equal(stored.review.score, 80, "结构化复盘落库 score");
    equal(stored.review.dimensions.length, 4, "落库四维齐全");
    equal(stored.review.dimensions[3].score, null, "证据不足维度落库为 null");
    assert.equal(stored.review.dimensions[0].name, "表达");
    equal(stored.review.roundAssessments.length, 2, "逐题复盘与 rounds 对应");
    equal(stored.rounds[0].note, "第 1 轮有数据、表达清楚。", "summary 同步回写 rounds[].note");
    equal(stored.rounds[1].note, "第 2 轮给出方案但缺少取舍说明。", "第二题 note 同步回写");
    assert.match(stored.review.roundAssessments[0].referenceAnswer, /参考回答思路（不是标准答案）/);
    equal(capturedTarget.modelId, "mock-model", "复用当前已配置文本模型 / 会话模型（不新增设置）");
    equal(mock.calls, 1, "一次成功只调用一次模型");

    const prompt = mock.prompts[0];
    ok(prompt.includes("资深前端工程师"), "提示词包含岗位标题");
    ok(prompt.includes("JD 独特要求：性能优化"), "提示词包含 JD 原文");
    ok(prompt.includes("定制稿独特经历：编辑器性能从 2s 降到 800ms"), "有定制稿时基准简历优先用定制稿");
    ok(!prompt.includes("主简历独特经历"), "有定制稿时不使用主简历作为基准");
    ok(prompt.includes("公司调研独特快照：做协同办公"), "提示词包含公司档案与调研快照");
    ok(prompt.includes("重点考察性能优化与取舍"), "提示词包含本次面试侧重点");
    ok(prompt.includes("方式：自由提问（不设固定题数，硬上限 24 题）"), "提示词包含面试方式");
    ok(prompt.includes("我负责编辑器核心模块，把首屏耗时从 2s 降到 800ms"), "提示词包含完整对话原文");
    ok(prompt.includes("第 1 题（roundNo=1）"), "提示词包含结构化题目记录");
    ok(!prompt.includes("（面试开始）"), "系统控制消息（开场指令）不计入材料");
    ok(!prompt.includes("（我选择提前结束）"), "系统控制消息（提前结束指令）不计入材料");
    ok(!prompt.includes("已记录第 1 题（自由提问，不设目标题数）"), "工具调用 / 工具结果不计入材料");
    ok(prompt.includes("以对话原文为准"), "提示词明确对话原文权威优先");
    ok(prompt.includes("本场未考察到 / 证据不足"), "提示词明确证据不足标未考察到");
    ok(prompt.includes("90–100 表现突出"), "提示词包含评分锚点");
    ok(prompt.includes("参考回答思路（不是标准答案）"), "提示词要求 referenceAnswer 标注");
    ok(prompt.includes("不得变更或编造公司 / 项目 / 职责 / 数字"), "提示词禁止编造真实经历 / 数字");
  }

  // 无定制稿：基准简历回落到主简历。
  {
    const env = await createHarness();
    const { interview } = seedInterview(env, { tailored: false, rounds: 1, title: "AI 产品经理", jd: "# JD\n- B 端产品" });
    const mock = mockQueue([
      makeOutput({
        score: 82,
        dimensions: [
          { ...makeOutput().dimensions[0], score: 82, evidence: [{ roundNo: 1, quote: "我负责编辑器核心模块" }] },
          { ...makeOutput().dimensions[1], score: 82, evidence: [{ roundNo: 1, quote: "用性能面板定位到重复渲染" }] },
          { ...makeOutput().dimensions[2], score: 82, evidence: [{ roundNo: 1, quote: "做了 memo 和虚拟滚动" }] },
          makeOutput().dimensions[3],
        ],
        roundAssessments: [
          { roundNo: 1, verdict: "strong", summary: "第 1 轮表现突出。", gaps: [] },
        ],
      }),
    ]);
    const service = makeService(env, () => mock.model);
    env.interviews.finish(interview.id);
    await service.start(interview.id);
    ok(mock.prompts[0].includes("主简历独特经历：企业知识库 3 万员工"), "无定制稿时基准简历用主简历");
    ok(mock.prompts[0].includes("主简历（main/resume.md）"), "提示词标注主简历基准");
    equal(env.interviews.get(interview.id).reviewStatus, "ready", "无定制稿也正常生成复盘");
  }

  // 语音模式结束的面试走同一复盘流程（对话原文来自既有转写文本）。
  {
    const env = await createHarness();
    const { interview } = seedInterview(env, {
      tailored: false,
      rounds: 1,
      mode: "voice",
      title: "语音产品经理",
      jd: "# JD\n- 语音复盘测试",
    });
    const voiceOutput = makeOutput({
      roundAssessments: [
        { roundNo: 1, verdict: "strong", summary: "第 1 轮语音复盘小结。", gaps: [] },
      ],
      score: 80,
      dimensions: makeOutput().dimensions.map((item) =>
        item.score === null
          ? item
          : {
              ...item,
              score: 80,
              evidence: item.evidence.map((entry) => ({ ...entry, roundNo: 1 })),
            },
      ),
    });
    const mock = mockQueue([voiceOutput]);
    const service = makeService(env, () => mock.model);
    env.interviews.finish(interview.id);
    await service.start(interview.id);
    const stored = env.interviews.get(interview.id);
    equal(stored.reviewStatus, "ready", "语音面试结束后同样自动生成复盘");
    equal(stored.rounds[0].note, "第 1 轮语音复盘小结。", "语音复盘 summary 同样回写 rounds[].note");
    ok(mock.prompts[0].includes("语音（转写文本）"), "语音面试提示词标注来自既有转写文本");
    ok(
      mock.prompts[0].includes("我负责编辑器核心模块，把首屏耗时从 2s 降到 800ms"),
      "语音面试提示词使用既有转写文本作为对话原文",
    );
  }

  // 空白场次：不发题 / 无有效回答 -> score=null 四维全 null，不伪造评分。
  {
    const env = await createHarness();
    const job = env.jobs.create({ title: "空白岗位", jd: "# JD\n- 测试" });
    env.resumes.save({ kind: "main" }, "# 主简历\n- 空");
    const blank = env.interviews.create({ jobId: job.id, mode: "text" });
    env.conversations.updateMessages(`interview:${blank.id}`, [
      {
        id: "u0",
        role: "user",
        parts: [{ type: "text", text: "（面试开始）请直接开始提问。" }],
      },
      {
        id: "a0",
        role: "assistant",
        parts: [{ type: "text", text: "请介绍你自己。" }],
      },
      {
        id: "u1",
        role: "user",
        parts: [{ type: "text", text: "（我选择提前结束）请立即调用 interview_finish。" }],
      },
    ]);
    const mock = mockQueue([blankOutput()]);
    const service = makeService(env, () => mock.model);
    env.interviews.finish(blank.id);
    await service.start(blank.id);
    const stored = env.interviews.get(blank.id);
    equal(stored.review.score, null, "空白场次 score=null（界面显示未评分）");
    ok(stored.review.dimensions.every((item) => item.score === null), "空白场次四维全 null");
    ok(/未考察到/.test(stored.review.dimensions[0].comment), "空白场次 comment 写明未考察到");
    equal(stored.review.roundAssessments.length, 0, "零轮次 roundAssessments 为空数组");
    assert.match(stored.review.overall, /没有任何有效问答/);
    passed += 1;
    assert.match(mock.prompts[0], /本场没有记录的题目/, "空白场次提示词说明没有题目记录");
    ok(!mock.prompts[0].includes("候选人："), "空白场次提示词没有候选人回答");
  }

  // 工具路径：读原文 → 首次提交被校验挡回 → 按错误修正再次提交成功后落库。
  {
    const env = await createHarness();
    const { interview } = seedInterview(env);
    const badSubmission = makeOutput({ dimensions: makeOutput().dimensions.slice(0, 3) });
    const mock = mockQueue([
      { __tool: "interview_transcript_read", input: {} },
      { __tool: "submit_interview_review", input: badSubmission },
      { __tool: "submit_interview_review", input: makeOutput() },
    ]);
    const service = makeService(env, () => mock.model);
    env.interviews.finish(interview.id);
    await service.start(interview.id);
    const stored = env.interviews.get(interview.id);
    equal(stored.reviewStatus, "ready", "工具路径：校验挡回后自我修正提交成功");
    equal(stored.review.score, 80, "工具路径落库 score");
    equal(stored.review.dimensions.length, 4, "工具路径落库四维");
    equal(mock.calls, 3, "工具路径调用次数 = 读原文 + 两次提交");
  }
  // 工具路径：只读工具能读最新材料，提交工具拒绝越界证据并允许模型改正。
  {
    const env = await createHarness();
    const { job, interview } = seedInterview(env);
    const badEvidence = makeOutput();
    badEvidence.dimensions[0].evidence = [{ roundNo: 99, quote: "编造的题号" }];
    const mock = mockQueue([
      { __tool: "interview_job_read", input: {} },
      { __tool: "submit_interview_review", input: badEvidence },
      { __tool: "submit_interview_review", input: makeOutput() },
    ]);
    const service = makeService(env, () => mock.model);
    env.interviews.finish(interview.id);
    await service.start(interview.id);
    const stored = env.interviews.get(interview.id);
    equal(stored.reviewStatus, "ready", "工具路径：越界证据被挡回后改正成功");
    equal(stored.review.dimensions[0].evidence[0].roundNo, 1, "落库证据为改正后的题号");
    ok(job.id !== undefined && mock.calls === 3, "读岗位 + 两次提交共 3 次模型调用");
  }

  // ———————————————— 3. 失败重试 / 人话原因 / 模型不可用 ————————————————

  console.log("③ 失败重试与失败态");
  {
    const env = await createHarness();
    const { interview } = seedInterview(env);
    const badMissing = makeOutput({ dimensions: makeOutput().dimensions.slice(0, 3) });
    const mock = mockQueue([badMissing, makeOutput()]);
    const service = makeService(env, () => mock.model);
    env.interviews.finish(interview.id);
    await service.start(interview.id);
    equal(mock.calls, 2, "输出不合法自动重试一次");
    ok(mock.prompts[1].includes("重试提醒"), "第二次调用带重试提醒");
    equal(env.interviews.get(interview.id).reviewStatus, "ready", "重试成功后进入完成态");
  }
  {
    const env = await createHarness();
    const { interview } = seedInterview(env);
    const badEvidence = makeOutput();
    badEvidence.dimensions[0].evidence = [{ roundNo: 99, quote: "编造的题号" }];
    const mock = mockQueue([badEvidence, badEvidence]);
    const service = makeService(env, () => mock.model);
    env.interviews.finish(interview.id);
    await service.start(interview.id);
    equal(mock.calls, 2, "校验失败也自动重试一次");
    const stored = env.interviews.get(interview.id);
    equal(stored.reviewStatus, "failed", "两次失败进入失败态");
    equal(stored.review, null, "失败不落半成品 review");
    assert.match(stored.reviewError, /^返回结果不完整：/, "校验失败人话原因归类为返回结果不完整");
    ok(!/stack|Error:|at \w+/.test(stored.reviewError), "不展示原始堆栈");
    equal(stored.rounds.length, 2, "失败时轮次记录完整保留");
    equal(env.conversations.get(`interview:${interview.id}`).messages.length, 7, "失败时对话记录完整保留");
  }
  {
    const env = await createHarness();
    const { interview } = seedInterview(env);
    const mock = mockQueue([
      new Error("fetch failed"),
      new Error("fetch failed"),
    ]);
    const service = makeService(env, () => mock.model);
    env.interviews.finish(interview.id);
    await service.start(interview.id);
    equal(mock.calls, 2, "请求失败自动重试一次");
    const stored = env.interviews.get(interview.id);
    equal(stored.reviewStatus, "failed");
    equal(stored.review, null);
    assert.match(stored.reviewError, /^服务异常或超时：/, "请求失败人话原因归类为服务异常或超时");
    passed += 1;
    equal(stored.rounds.length, 2);
  }
  {
    const env = await createHarness({ configured: false });
    const { interview } = seedInterview(env, { rounds: 1, tailored: false });
    let built = false;
    const service = makeService(env, () => {
      built = true;
      throw new Error("不应构建模型");
    });
    env.interviews.finish(interview.id);
    await service.start(interview.id);
    const stored = env.interviews.get(interview.id);
    equal(stored.reviewStatus, "failed", "未配置模型进入失败态");
    equal(stored.review, null);
    assert.match(stored.reviewError, /^模型不可用：/, "未配置模型人话原因");
    equal(built, false, "未配置模型不构建 / 不调用模型");
    // 失败后可以重试（依旧走模型不可用 -> 仍失败，不崩）。
    const retried = service.retry(interview.id);
    equal(retried.reviewStatus, "generating", "失败态可重试回到生成中");
    await service.whenIdle();
    equal(env.interviews.get(interview.id).reviewStatus, "failed", "仍无模型时重试后回到失败态");
  }

  // ———————————————— 4. 并发 / 幂等 / 重试 ————————————————

  console.log("④ 并发与幂等");
  {
    const env = await createHarness();
    const { interview } = seedInterview(env);
    const deferred = mockDeferred(() => makeOutput());
    const service = makeService(env, () => deferred.model);
    env.interviews.finish(interview.id);
    const first = service.start(interview.id);
    const second = service.start(interview.id);
    equal(first, second, "同一场面试同时只启动一次生成");
    await deferred.started;
    equal(service.retry(interview.id).reviewStatus, "generating", "生成中重复点重试返回当前生成中记录");
    equal(deferred.calls, 1, "生成中重复点击不重复调用模型");
    deferred.release();
    await service.whenIdle();
    equal(env.interviews.get(interview.id).reviewStatus, "ready");
    const stored = env.interviews.get(interview.id);
    equal(stored.review.score, 80);
    await service.start(interview.id);
    equal(deferred.calls, 1, "成功后再次 start 不重新生成");
    assert.throws(() => service.retry(interview.id), /不能重复生成|已经生成/, "成功后不可重试 / 覆盖");
    passed += 1;
  }
  {
    const env = await createHarness();
    const { interview } = seedInterview(env);
    const failing = mockQueue([new Error("fetch failed"), new Error("fetch failed")]);
    let currentModel = failing.model;
    const service = makeService(env, () => currentModel);
    env.interviews.finish(interview.id);
    await service.start(interview.id);
    equal(env.interviews.get(interview.id).reviewStatus, "failed");
    const deferred = mockDeferred(() => makeOutput());
    currentModel = deferred.model;
    const retried = service.retry(interview.id);
    equal(retried.reviewStatus, "generating", "失败后重试回到生成中");
    equal(retried.reviewError, null, "重试清空失败原因");
    const again = service.retry(interview.id);
    equal(again.reviewStatus, "generating", "生成中重复重试幂等");
    await deferred.started;
    equal(deferred.calls, 1, "重复点击重试只启动一次新生成");
    deferred.release();
    await service.whenIdle();
    equal(env.interviews.get(interview.id).reviewStatus, "ready", "重试成功后进入完成态");
    equal(env.interviews.get(interview.id).review.score, 80);
  }

  // ———————————————— 5. 删除 / 取消 / 晚到结果 ————————————————

  console.log("⑤ 取消与晚到结果");
  {
    const env = await createHarness();
    const { interview } = seedInterview(env);
    const deferred = mockDeferred(() => makeOutput());
    const service = makeService(env, () => deferred.model);
    env.interviews.finish(interview.id);
    void service.start(interview.id);
    await deferred.started;
    service.cancel(interview.id);
    env.interviews.remove(interview.id);
    env.conversations.removeScope(`interview:${interview.id}`);
    deferred.release();
    await service.whenIdle();
    equal(env.interviews.get(interview.id), null, "取消并删除面试后记录不复活");
    equal(
      fs.existsSync(path.join(env.paths.interviews, `${interview.id}.json`)),
      false,
      "晚到结果不写回已删除面试文件",
    );
  }
  {
    const env = await createHarness();
    const { job, interview } = seedInterview(env);
    const otherJob = env.jobs.create({ title: "保留岗位", jd: "# JD\n- 保留" });
    const otherInterview = env.interviews.create({ jobId: otherJob.id, mode: "text" });
    const deferred = mockDeferred(() => makeOutput());
    const service = makeService(env, () => deferred.model);
    env.interviews.finish(interview.id);
    void service.start(interview.id);
    await deferred.started;
    let canceled = false;
    removeJobCascade(
      {
        jobs: env.jobs,
        resumes: env.resumes,
        interviews: env.interviews,
        interviewReview: {
          cancel: (id) => {
            if (id === interview.id) canceled = true;
            service.cancel(id);
          },
        },
        tasks: { cancelForTarget: () => {} },
        runtime: { abort: () => {} },
        conversations: { removeScope: () => {} },
      },
      job.id,
    );
    equal(canceled, true, "删除岗位时取消该岗位面试的复盘生成");
    deferred.release();
    await service.whenIdle();
    equal(env.interviews.get(interview.id), null, "删除岗位后晚到复盘结果不写回 / 不复活");
    equal(
      fs.existsSync(path.join(env.paths.interviews, `${interview.id}.json`)),
      false,
      "删除岗位后面试文件不存在",
    );
    ok(env.interviews.get(otherInterview.id) !== null, "其他岗位的面试不受影响");
  }

  // ———————————————— 6. 生成中重启 / 中断失败 + 重试 ————————————————

  console.log("⑥ 生成中重启按中断处理");
  {
    const env = await createHarness();
    const { interview } = seedInterview(env);
    env.interviews.finish(interview.id);
    equal(env.interviews.get(interview.id).reviewStatus, "generating");
    const restartedStore = new InterviewsStore(env.paths, env.jobs, env.resumes);
    const restarted = restartedStore.get(interview.id);
    equal(restarted.reviewStatus, "failed", "重启后不再停在生成中（转失败）");
    equal(restarted.review, null);
    equal(restarted.reviewError, INTERRUPTED_REVIEW_REASON, "中断原因「上次复盘生成被中断」");
    assert.match(restarted.reviewError, /上次复盘生成被中断/);
    const persisted = JSON.parse(fs.readFileSync(path.join(env.paths.interviews, `${interview.id}.json`), "utf8"));
    equal(persisted.reviewStatus, "failed", "中断态持久化回磁盘");
    const mock = mockQueue([makeOutput()]);
    const service = new InterviewReviewService({
      workspaceId: env.paths.id,
      models: env.models,
      modelSessions: env.modelSessions,
      interviews: restartedStore,
      jobs: env.jobs,
      companies: env.companies,
      resumes: env.resumes,
      conversations: env.conversations,
      buildModel: () => mock.model,
    });
    const retried = service.retry(interview.id);
    equal(retried.reviewStatus, "generating", "中断失败后点重试回到生成中");
    await service.whenIdle();
    equal(restartedStore.get(interview.id).reviewStatus, "ready", "中断后重试可成功完成");
    equal(restartedStore.get(interview.id).review.score, 80);
  }

  // ———————————————— 7. 旧记录读取 ————————————————

  console.log("⑦ 旧记录读取");
  {
    const env = await createHarness();
    const legacyId = "iv_0000000000aa";
    const legacyFile = path.join(env.paths.interviews, `${legacyId}.json`);
    fs.writeFileSync(
      legacyFile,
      `${JSON.stringify(
        {
          id: legacyId,
          jobId: "job_legacy00000",
          resumeRef: "main/resume.md",
          config: { rounds: 3, mode: "text" },
          rounds: [
            { no: 1, question: "旧问题", answer: "旧回答", note: "旧小结" },
          ],
          review: {
            score: 72,
            overall: "## 旧总评\n\n旧 Markdown 记录。",
            strengths: ["旧亮点"],
            weaknesses: ["旧风险"],
            suggestions: ["旧建议"],
          },
          status: "finished",
          createdAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
    const store = new InterviewsStore(env.paths, env.jobs, env.resumes);
    const legacy = store.get(legacyId);
    ok(legacy !== null, "旧记录可读");
    equal(legacy.review.score, 72, "旧记录 score 保留数值");
    equal(legacy.review.overall, "## 旧总评\n\n旧 Markdown 记录。", "旧记录 Markdown 总评保留");
    assert.deepEqual(legacy.review.strengths, ["旧亮点"]);
    equal(legacy.review.dimensions, undefined, "旧记录缺 dimensions 不补造");
    equal(legacy.review.roundAssessments, undefined, "旧记录缺 roundAssessments 不补造");
    equal(legacy.reviewStatus, "ready", "旧记录有 review 按已完成读取");
    equal(legacy.rounds[0].note, "旧小结", "旧记录 rounds[].note 保留");

    const legacyNoReviewId = "iv_0000000000bb";
    fs.writeFileSync(
      path.join(env.paths.interviews, `${legacyNoReviewId}.json`),
      `${JSON.stringify(
        {
          id: legacyNoReviewId,
          jobId: "job_legacy00000",
          resumeRef: "main/resume.md",
          config: { rounds: 3, mode: "text" },
          rounds: [],
          review: null,
          status: "finished",
          createdAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
        },
        null,
        2,
      )}\n`,
      { mode: 0o600 },
    );
    const store2 = new InterviewsStore(env.paths, env.jobs, env.resumes);
    const legacyNoReview = store2.get(legacyNoReviewId);
    equal(legacyNoReview.reviewStatus, "idle", "无 review 的旧记录维持原行为（不自动生成复盘）");
    equal(legacyNoReview.review, null);
  }

  console.log(`\n${passed} 项检查通过`);
  console.log("p28-interview-review-smoke: OK（输出解析 / 归一化校验 / 失败重试 / 并发幂等 / 取消与晚到 / 重启中断 / 旧记录读取）");
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
process.exit(0);
