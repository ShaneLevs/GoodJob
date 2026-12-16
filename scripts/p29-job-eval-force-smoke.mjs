/**
 * 岗位评估「强制重跑 / 跳过标记只在成功后清除」回归冒烟（纯 Node + jiti，不启动 Electron）。
 *
 * 用本地假 OpenAI 兼容服务驱动真实 TaskManager，覆盖：
 * 1. 普通评估命中硬筛：写 prefilterSkip、不调模型；
 * 2. 强制评估成功：忽略硬筛、写回匹配度报告并清掉跳过标记；
 * 3. 强制评估失败（模型返回 400 / 缺 JD）：保留原来的跳过标记与原因，再一键重试成功才清；
 * 4. 普通评估通过硬筛但失败：也保留上次的跳过标记，成功写回报告后才清。
 *
 * 运行：node scripts/p29-job-eval-force-smoke.mjs
 */
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
    "../agent/skills/resume-review": path.join(here, "p29-job-eval-force-stub.mjs"),
  },
});

const { TaskManager } = await jiti.import("../src/main/services/tasks.ts");
const { defaultPreferences } = await jiti.import("../src/main/stores/job-search.ts");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let passed = 0;
const check = (label, fn) => {
  fn();
  passed += 1;
  console.log(`  ✓ ${label}`);
};

// ———————————————— 本地假模型 ————————————————

const VALID_REPORT = {
  roleSummary: "负责前端性能与跨端体验",
  coreDuties: { evidence: "负责编辑器性能优化，首屏从 2s 降到 800ms", score: 35 },
  transferableEvidence: { evidence: "跨端项目经验可迁移", score: 22 },
  hardRequirements: { evidence: "本科，5 年经验", score: 15 },
  toolsIndustry: { evidence: "React / Electron", score: 8 },
  practicalFit: { evidence: "同城，薪资有交集", score: 8 },
  caps: [],
  hardGaps: [],
  summaryReason: "职责高度对口，经验可直接迁移",
  missing: "",
};

let modelMode = "ok";
let modelCalls = 0;
const server = http.createServer((req, res) => {
  if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
    res.writeHead(404).end();
    return;
  }
  let raw = "";
  req.on("data", (chunk) => {
    raw += chunk;
  });
  req.on("end", () => {
    modelCalls += 1;
    if (modelMode === "fail") {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: { message: "模拟模型调用失败", type: "invalid_request_error" } }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        id: `chatcmpl-job-eval-${Date.now()}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "job-eval-smoke-model",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: JSON.stringify(VALID_REPORT) },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 120, completion_tokens: 180, total_tokens: 300 },
      }),
    );
  });
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();

// ———————————————— 假工作空间 ————————————————

const now = () => new Date().toISOString();
const makeJob = (id, patch = {}) => ({
  id,
  companyId: null,
  title: "前端工程师",
  jd: "# JD\n\n负责前端性能优化与跨端体验。",
  salaryBand: "",
  baseLocation: "",
  hrActive: "",
  matchReport: null,
  prefilterSkip: null,
  ...patch,
});

const state = new Map();
const writes = { report: 0, skip: 0 };
const jobs = {
  get(id) {
    return state.get(id) ?? null;
  },
  setMatchReport(id, report) {
    const current = state.get(id);
    if (!current) throw new Error(`岗位不存在：${id}`);
    // 与真实 JobsStore 一致：成功写回报告时在同一次落盘清掉 prefilterSkip。
    const next = { ...current, matchReport: report, prefilterSkip: null, updatedAt: now() };
    state.set(id, next);
    writes.report += 1;
    return next;
  },
  setPrefilterSkip(id, skip) {
    const current = state.get(id);
    if (!current) throw new Error(`岗位不存在：${id}`);
    const next = { ...current, prefilterSkip: skip, updatedAt: now() };
    state.set(id, next);
    writes.skip += 1;
    return next;
  },
};

const preferences = defaultPreferences();
preferences.filters.job.excludeTitleWords = ["测试岗"];
preferences.scoring.secondReview = false;

let resumeText = "# 主简历\n\n- 负责编辑器性能优化，首屏从 2s 降到 800ms。";
const taskEvents = [];
const models = {
  async resolveActive() {
    return {
      providerId: "mock",
      providerName: "Mock",
      protocol: "openai-chat",
      baseURL: `http://127.0.0.1:${port}/v1`,
      apiKey: "test-key",
      missingApiKey: false,
      modelId: "job-eval-smoke-model",
      modelName: "Job Eval Smoke",
      contextWindow: 200000,
      maxOutputTokens: 64000,
      reasoning: false,
      vision: false,
      compactionThreshold: 50,
    };
  },
};
const manager = new TaskManager({
  workspaceId: "ws_job_eval_smoke",
  models,
  jobs,
  companies: { get: () => null },
  jobSearch: { get: () => preferences },
  resumes: {
    readTailored: () => null,
    read: ({ kind }) => (kind === "main" && resumeText.trim() !== "" ? { content: resumeText } : null),
  },
  emit: (event) => taskEvents.push(event),
});

async function finish(task) {
  const deadline = Date.now() + 15000;
  while (task.status === "running" && Date.now() < deadline) await sleep(20);
  assert.notEqual(task.status, "running", "任务应在超时前结束");
  return task;
}

console.log("岗位评估强制重跑 / 失败保留跳过态冒烟");

// ———————————————— 1. 普通评估命中硬筛 ————————————————

{
  state.set("job_skip", makeJob("job_skip", { title: "测试岗（外包）" }));
  const callsBefore = modelCalls;
  const task = await finish(await manager.run("job-match", "job_skip"));
  check("普通评估命中硬筛：任务 done 且结果标明已跳过，不调用模型", () => {
    assert.equal(task.status, "done");
    assert.match(task.result ?? "", /^已跳过：触发标题排除词：测试岗/);
    assert.equal(modelCalls, callsBefore);
  });
  check("硬筛跳过写入 prefilterSkip，不写 matchReport", () => {
    const job = state.get("job_skip");
    assert.match(job.prefilterSkip.reason, /触发标题排除词：测试岗/);
    assert.equal(job.matchReport, null);
  });
}

// ———————————————— 2. 强制评估失败保留标记，再重试成功才清 ————————————————

{
  const before = state.get("job_skip").prefilterSkip;
  modelMode = "fail";
  const callsBefore = modelCalls;
  const failed = await finish(await manager.run("job-match", "job_skip", { force: true }));
  check("强制评估失败：任务 failed，保留原跳过标记与原因，不写报告", () => {
    assert.equal(failed.status, "failed");
    assert.ok(failed.error !== null && failed.error !== "");
    assert.ok(modelCalls > callsBefore, "强制评估确实绕过硬筛调用了模型");
    const job = state.get("job_skip");
    assert.deepEqual(job.prefilterSkip, before);
    assert.equal(job.matchReport, null);
  });

  modelMode = "ok";
  const retried = await finish(await manager.run("job-match", "job_skip", { force: true }));
  check("失败后一键再强制重跑：成功写回报告并清掉跳过标记", () => {
    assert.equal(retried.status, "done");
    assert.match(retried.result ?? "", /^匹配度 88\/100/);
    const job = state.get("job_skip");
    assert.equal(job.prefilterSkip, null);
    assert.equal(job.matchReport.score, 88);
  });
}

// ———————————————— 3. 强制评估缺 JD 也保留原跳过标记 ————————————————

{
  const skip = { reason: "触发标题排除词：测试岗", at: "2026-12-16T00:00:00.000Z" };
  state.set(
    "job_no_jd",
    makeJob("job_no_jd", { title: "测试岗", jd: "   ", prefilterSkip: skip }),
  );
  const callsBefore = modelCalls;
  const failed = await finish(await manager.run("job-match", "job_no_jd", { force: true }));
  check("强制评估缺 JD：failed 且不调用模型，原跳过标记原样保留", () => {
    assert.equal(failed.status, "failed");
    assert.match(failed.error ?? "", /还没有填 JD/);
    assert.equal(modelCalls, callsBefore);
    assert.deepEqual(state.get("job_no_jd").prefilterSkip, skip);
  });
}

// ———————————————— 4. 普通评估通过硬筛但失败也保留旧标记 ————————————————

{
  const skip = { reason: "上次被硬筛跳过", at: "2026-12-16T00:00:00.000Z" };
  state.set(
    "job_plain",
    makeJob("job_plain", { matchReport: { score: 61 }, prefilterSkip: skip }),
  );
  resumeText = "  ";
  const failed = await finish(await manager.run("job-match", "job_plain"));
  check("普通评估过筛但简历为空：failed 且保留上次跳过标记与旧报告", () => {
    assert.equal(failed.status, "failed");
    assert.match(failed.error ?? "", /简历还是空的/);
    assert.deepEqual(state.get("job_plain").prefilterSkip, skip);
    assert.equal(state.get("job_plain").matchReport.score, 61);
  });

  resumeText = `# 主简历

- 负责前端性能优化。`;
  const ok = await finish(await manager.run("job-match", "job_plain"));
  check("普通评估成功写回报告：覆盖旧报告并清掉跳过标记", () => {
    assert.equal(ok.status, "done");
    const job = state.get("job_plain");
    assert.equal(job.prefilterSkip, null);
    assert.equal(job.matchReport.score, 88);
  });
}

// ———————————————— 5. 强制评估覆盖有旧报告的岗位并清标记 ————————————————

{
  const skip = { reason: "触发标题排除词：测试岗", at: "2026-12-16T00:00:00.000Z" };
  state.set(
    "job_old_report",
    makeJob("job_old_report", {
      title: "测试岗",
      matchReport: { score: 42 },
      prefilterSkip: skip,
    }),
  );
  const task = await finish(await manager.run("job-match", "job_old_report", { force: true }));
  check("已跳过且有旧报告：强制成功覆盖旧报告并清标记", () => {
    assert.equal(task.status, "done");
    const job = state.get("job_old_report");
    assert.equal(job.matchReport.score, 88);
    assert.equal(job.prefilterSkip, null);
  });
}

server.close();
console.log(
  `p29-job-eval-force-smoke: ok（${passed} 项断言；报告写回 ${writes.report} 次 / 跳过标记写入 ${writes.skip} 次 / 模型调用 ${modelCalls} 次）`,
);
