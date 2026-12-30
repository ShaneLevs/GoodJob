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
/** script 模式：逐次模型调用消费队列，用于验证「工具报错后模型修正重提」。 */
let modelQueue = [];
let modelCalls = 0;

/** 组装一次 OpenAI 兼容的模型响应。 */
function respondChat(res, { content = null, toolCalls = [], finishReason = "stop" }) {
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
          message: {
            role: "assistant",
            content,
            ...(toolCalls.length === 0 ? {} : { tool_calls: toolCalls }),
          },
          finish_reason: finishReason,
        },
      ],
      usage: { prompt_tokens: 120, completion_tokens: 180, total_tokens: 300 },
    }),
  );
}

function respondReportToolCall(res, report = VALID_REPORT) {
  respondChat(res, {
    toolCalls: [
      {
        id: `call_${Date.now()}_${modelCalls}`,
        type: "function",
        function: { name: "submit_match_report", arguments: JSON.stringify(report) },
      },
    ],
    finishReason: "tool_calls",
  });
}

const VALID_INTEGRITY_HTML = "<!doctype html>\n<html><body><h1>简历完整性报告</h1></body></html>";
const VALID_INTEGRITY_DIMENSIONS = {
  basicInfo: { score: 8, comment: "联系方式与定位清楚" },
  experience: { score: 20, comment: "有业务复杂度与取舍" },
  expertise: { score: 16, comment: "技术栈清晰" },
  evidence: { score: 20, comment: "有量化结果且经得起追问" },
  education: { score: 4, comment: "本科" },
  influence: { score: 4, comment: "有开源" },
  expression: { score: 8, comment: "结构清楚" },
};
function respondIntegrityToolCall(
  res,
  report = { score: 88, html: VALID_INTEGRITY_HTML, dimensions: VALID_INTEGRITY_DIMENSIONS },
) {
  respondChat(res, {
    toolCalls: [
      {
        id: `call_${Date.now()}_${modelCalls}`,
        type: "function",
        function: { name: "submit_integrity_report", arguments: JSON.stringify(report) },
      },
    ],
    finishReason: "tool_calls",
  });
}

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
    if (modelMode === "bad_tool") {
      // schema 不合法（缺 summaryReason、分数越界）：会被工具 schema 校验挡回。
      respondReportToolCall(res, {
        ...VALID_REPORT,
        summaryReason: undefined,
        practicalFit: { evidence: "越界", score: 20 },
      });
      return;
    }
    if (raw.includes("submit_integrity_report")) {
      // 简历完整性评估 Agent：按 mode / 队列返回完整性提交工具调用或纯文本兜底。
      if (modelMode === "text_only") {
        respondChat(res, {
          content: JSON.stringify({
            score: 86,
            html: VALID_INTEGRITY_HTML,
            dimensions: VALID_INTEGRITY_DIMENSIONS,
          }),
          finishReason: "stop",
        });
        return;
      }
      const action = modelMode === "script" ? (modelQueue.shift() ?? "ok") : "ok";
      if (action === "invalid") {
        respondIntegrityToolCall(res, { score: 88, html: "" });
      } else {
        respondIntegrityToolCall(res);
      }
      return;
    }
    if (modelMode === "text_only") {
      respondChat(res, { content: "纯文本结论：这位候选人整体匹配度中等偏上。", finishReason: "stop" });
      return;
    }
    if (modelMode === "script") {
      const action = modelQueue.shift() ?? "ok";
      if (action === "invalid") {
        respondReportToolCall(res, {
          ...VALID_REPORT,
          practicalFit: { evidence: "越界", score: 20 },
        });
      } else {
        respondReportToolCall(res);
      }
      return;
    }
    respondReportToolCall(res);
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
  matchFallback: null,
  prefilterSkip: null,
  ...patch,
});

const state = new Map();
const writes = { report: 0, skip: 0, fallback: 0 };
const jobs = {
  get(id) {
    return state.get(id) ?? null;
  },
  setMatchReport(id, report) {
    const current = state.get(id);
    if (!current) throw new Error(`岗位不存在：${id}`);
    // 与真实 JobsStore 一致：成功写回报告时在同一次落盘清掉 prefilterSkip 与旧纯文本兜底。
    const next = {
      ...current,
      matchReport: report,
      matchFallback: null,
      prefilterSkip: null,
      updatedAt: now(),
    };
    state.set(id, next);
    writes.report += 1;
    return next;
  },
  setMatchFallback(id, fallback) {
    const current = state.get(id);
    if (!current) throw new Error(`岗位不存在：${id}`);
    // 与真实 JobsStore 一致：没有生成分数，保留原 prefilterSkip 标记与原因。
    const next = { ...current, matchFallback: fallback, updatedAt: now() };
    state.set(id, next);
    writes.fallback += 1;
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
const integrityReports = [];
const taskEvents = [];
const models = {
  // 后台任务跟随子 Agent 默认模型；这里刻意不提供 resolveActive，
  // 一旦回落到对话生效模型就会立刻报错。
  async resolveSubagentChain() {
    return [{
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
    }];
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
    readBaseline: () => (resumeText.trim() !== "" ? { content: resumeText, version: null } : null),
    list: () => ({ items: [{ id: "rs_integrity" }], currentId: "rs_integrity" }),
    readMainById: (id) => (id === "rs_integrity" && resumeText.trim() !== "" ? resumeText : null),
    saveIntegrityReport: (id, report) => {
      integrityReports.push({ id, ...report });
      return report;
    },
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

// ———————————————— 6. 工具校验失败后模型按错误修正并重提 ————————————————

{
  modelMode = "script";
  modelQueue = ["invalid", "ok"];
  state.set("job_retry", makeJob("job_retry"));
  const callsBefore = modelCalls;
  const task = await finish(await manager.run("job-match", "job_retry"));
  check("工具报错后模型修正重提：同一次任务内通过校验并落库", () => {
    assert.equal(task.status, "done");
    assert.match(task.result ?? "", /^匹配度 88\/100/);
    assert.equal(modelCalls - callsBefore, 2, "首次工具参数越界 → 工具报错 → 模型修正重提");
    const job = state.get("job_retry");
    assert.equal(job.matchReport.score, 88);
    assert.equal(job.matchFallback, null);
  });
  modelMode = "ok";
}

// ———————————————— 7. 多次不通过工具校验 → 纯文本兜底，不伪造分数 ————————————————

{
  modelMode = "bad_tool";
  const skip = { reason: "上次被硬筛跳过", at: "2026-12-16T00:00:00.000Z" };
  state.set("job_fallback", makeJob("job_fallback", { prefilterSkip: skip }));
  const task = await finish(await manager.run("job-match", "job_fallback"));
  check("连续 3 次工具校验失败：任务 done，保留纯文本兜底与原跳过标记，不写假分数", () => {
    assert.equal(task.status, "done");
    assert.match(task.result ?? "", /未生成匹配度分数/);
    const job = state.get("job_fallback");
    assert.equal(job.matchReport, null);
    assert.ok(job.matchFallback !== null && job.matchFallback.text.includes("summaryReason") === false);
    assert.ok(job.matchFallback.text.includes("roleSummary"), "纯文本兜底保留最后一次尝试的原文");
    assert.match(job.matchFallback.reason, /校验|schema|invalid|Too|expected|must contain/i);
    assert.deepEqual(job.prefilterSkip, skip, "没有生成分数时应保留原跳过标记与原因");
  });

  modelMode = "ok";
  const retried = await finish(await manager.run("job-match", "job_fallback", { force: true }));
  check("兜底后强制重跑成功：清掉旧纯文本兜底并写新报告", () => {
    assert.equal(retried.status, "done");
    const job = state.get("job_fallback");
    assert.equal(job.matchReport.score, 88);
    assert.equal(job.matchFallback, null);
  });
}

// ———————————————— 8. 模型无视强制工具调用只回文本 → 也按纯文本兜底 ————————————————

{
  modelMode = "text_only";
  state.set("job_text", makeJob("job_text"));
  const task = await finish(await manager.run("job-match", "job_text"));
  check("模型只回纯文本不调工具：任务 done，原文保存为纯文本兜底", () => {
    assert.equal(task.status, "done");
    const job = state.get("job_text");
    assert.equal(job.matchReport, null);
    assert.ok(job.matchFallback !== null);
    assert.match(job.matchFallback.text, /整体匹配度中等偏上/);
  });
  modelMode = "ok";
}

// ———————————————— 9. 简历完整性评估：服务内 ToolLoopAgent 工具提交流程 ————————————————

{
  resumeText = "# 主简历\n\n- 负责编辑器性能优化，首屏从 2s 降到 800ms。";
  modelMode = "ok";
  const before = modelCalls;
  const task = await finish(await manager.run("resume-integrity", "rs_integrity"));
  check("完整性评估：submit_integrity_report 通过校验后落库报告", () => {
    assert.equal(task.status, "done");
    assert.match(task.result ?? "", /^完整性 88\/100/);
    assert.equal(integrityReports.length, 1);
    assert.equal(integrityReports[0].score, 88);
    assert.match(integrityReports[0].html, /<!doctype html>/);
    assert.equal(integrityReports[0].dimensions.length, 7);
    assert.equal(integrityReports[0].dimensions[0].name, "基本信息与定位");
    assert.equal(integrityReports[0].dimensions[0].score, 80, "七维原始分按各自满分折算成 0–100");
    assert.equal(integrityReports[0].dimensions[1].name, "工作经历质量");
    assert.equal(integrityReports[0].dimensions[1].score, 80);
    assert.equal(integrityReports[0].dimensions[3].name, "证据链与可追问性");
    assert.equal(modelCalls - before, 1, "工具提交一次成功只调用一次模型");
  });

  modelMode = "script";
  modelQueue = ["invalid", "ok"];
  const before2 = modelCalls;
  const task2 = await finish(await manager.run("resume-integrity", "rs_integrity"));
  check("完整性评估：首次提交被工具校验挡回 → 模型同一次任务内修正重提", () => {
    assert.equal(task2.status, "done");
    assert.equal(integrityReports.length, 2);
    assert.equal(integrityReports[1].score, 88);
    assert.equal(modelCalls - before2, 2, "工具报错后模型修正重提");
  });

  modelMode = "text_only";
  const before3 = modelCalls;
  const task3 = await finish(await manager.run("resume-integrity", "rs_integrity"));
  check("完整性评估：模型不调工具只回正文 JSON 时按兜底解析落库", () => {
    assert.equal(task3.status, "done");
    assert.match(task3.result ?? "", /^完整性 86\/100/);
    assert.equal(integrityReports.length, 3);
    assert.equal(integrityReports[2].score, 86);
    assert.equal(modelCalls - before3, 1);
  });
  modelMode = "ok";
}

server.close();
console.log(
  `p29-job-eval-force-smoke: ok（${passed} 项断言；报告写回 ${writes.report} 次 / 纯文本兜底 ${writes.fallback} 次 / 跳过标记写入 ${writes.skip} 次 / 完整性报告 ${integrityReports.length} 份 / 模型调用 ${modelCalls} 次）`,
);
