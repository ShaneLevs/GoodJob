/**
 * P30 投递文案（招呼语 + 自我介绍）后端冒烟（纯 Node + jiti，不启动 Electron）。
 * 用法：node scripts/p30-application-copy-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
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
const mod = await jiti.import("../src/main/services/scoring/self-intro.ts");
const {
  SELF_INTRO_IDEAL_MIN,
  SELF_INTRO_IDEAL_MAX,
  SELF_INTRO_TOO_LONG,
  selfIntroPrompt,
  selfIntroStyleNotes,
  normalizeSelfIntro,
} = mod;
const { normalizeGreeting, greetingPrompt } = await jiti.import("../src/main/services/scoring/greeting.ts");
const { defaultPreferences } = await jiti.import("../src/main/stores/job-search.ts");
const { JobsStore } = await jiti.import("../src/main/stores/domain/jobs.ts");
const { CompaniesStore } = await jiti.import("../src/main/stores/domain/companies.ts");
const { PipelineStore } = await jiti.import("../src/main/stores/domain/pipeline.ts");
const { workspacePaths, ensureWorkspaceDirs } = await jiti.import("../src/main/workspace/paths.ts");
const { TaskManager } = await jiti.import("../src/main/services/tasks.ts");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let passed = 0;
const check = (label, fn) => { fn(); passed += 1; console.log("  ok " + label); };
const runCheck = async (label, fn) => { await fn(); passed += 1; console.log("  ok " + label); };
const jobBase = {
  id: "job_prompt000001",
  companyId: null,
  title: "高级前端工程师",
  jd: "# JD\n负责支付平台前端架构，TypeScript + React。",
  baseLocation: "杭州",
  greeting: {
    text: "您好，我是有五年经验的前端工程师，想应聘这个岗位。",
    source: "ai",
    confirmedAt: null,
    styleNotes: [],
    generatedAt: "2026-12-17T00:00:00.000Z",
  },
};
console.log("1. self-intro prompt / style notes / normalize");
const prompt = selfIntroPrompt({
  job: jobBase,
  companyName: "星野科技有限公司",
  resumeText: "5 年前端经验，主导过 3 个 B 端系统；搜索首屏从 2s 降到 800ms。",
  keywords: ["TypeScript", "支付", "性能优化"],
});
check("prompt contains title/company/JD/resume/keywords/rules", () => {
  assert.match(prompt, /高级前端工程师/);
  assert.match(prompt, /星野科技有限公司/);
  assert.match(prompt, /TypeScript \+ React/);
  assert.match(prompt, /主导过 3 个 B 端系统/);
  assert.match(prompt, /TypeScript、支付、性能优化/);
  assert.match(prompt, /岗位定制的自我介绍/);
  assert.match(prompt, /不是求职信/);
  assert.match(prompt, new RegExp(`${SELF_INTRO_IDEAL_MIN}–${SELF_INTRO_IDEAL_MAX} 字`));
  assert.match(prompt, new RegExp(`超过 ${SELF_INTRO_TOO_LONG} 字`));
  assert.match(prompt, /只引用简历里真实出现的事实/);
  assert.match(prompt, /不要自称「本人」/);
  assert.match(prompt, /赋能、闭环、抓手、打法、对齐颗粒度、组合拳、生态位、护城河/);
  assert.match(prompt, /不要写成一句招呼语/);
  assert.match(prompt, /「你好，我是…」或「您好，我是…」/);
  assert.match(prompt, /现有招呼语/);
  assert.doesNotMatch(prompt, /undefined/);
});
check("bare prompt has placeholders and no undefined", () => {
  const bare = selfIntroPrompt({ job: { ...jobBase, greeting: null, jd: "" }, companyName: "", resumeText: "x", keywords: [] });
  assert.match(bare, /未关联公司/);
  assert.match(bare, /还没有 JD 原文/);
  assert.match(bare, /用户没有指定关键词/);
  assert.doesNotMatch(bare, /undefined/);
});
check("optional extra requirements injected only when provided (greeting + self-intro)", () => {
  const req = "突出支付平台经验，控制在 60 字以内";
  const withReq = selfIntroPrompt({
    job: jobBase,
    companyName: "星野科技有限公司",
    resumeText: "5 年前端经验。",
    keywords: [],
    requirements: `  ${req}  `,
  });
  assert.match(withReq, /【用户的额外要求（最高优先级，请尽量满足）】/);
  assert.ok(withReq.includes(req));
  assert.match(withReq, /不得为了满足要求而编造/);
  assert.doesNotMatch(prompt, /【用户的额外要求/);
  const greetWithReq = greetingPrompt({
    job: jobBase,
    companyName: "星野科技有限公司",
    resumeText: "5 年前端经验。",
    recentOpeners: [],
    keywords: [],
    requirements: req,
  });
  assert.match(greetWithReq, /【用户的额外要求（最高优先级，请尽量满足）】/);
  assert.ok(greetWithReq.includes(req));
  assert.match(greetWithReq, /300 字硬上限/);
  const greetBare = greetingPrompt({
    job: jobBase,
    companyName: "",
    resumeText: "x",
    recentOpeners: [],
    keywords: [],
  });
  assert.doesNotMatch(greetBare, /【用户的额外要求/);
  assert.doesNotMatch(greetBare, /undefined/);
});
check("style notes: length 500 threshold banned person duplicate empty", () => {
  const good = "我是有五年经验的前端工程师，专注支付与检索链路。".repeat(7).slice(0, 220);
  assert.deepEqual(selfIntroStyleNotes(good), []);
  const exact = "前".repeat(SELF_INTRO_TOO_LONG);
  assert.ok(!selfIntroStyleNotes(exact).some((note) => note.includes("偏长")));
  const longNotes = selfIntroStyleNotes("前".repeat(SELF_INTRO_TOO_LONG + 1));
  assert.ok(longNotes.some((note) => note.includes("偏长") && note.includes("501 字")));
  assert.ok(longNotes.some((note) => note.includes("全文已保留") && note.includes("不会截断")));
  const banned = selfIntroStyleNotes("我想为团队赋能，形成闭环，打造抓手。");
  assert.ok(banned.some((note) => note.includes("空泛词") && note.includes("赋能、闭环、抓手")));
  assert.ok(selfIntroStyleNotes("本人有五年经验。").some((note) => note.includes("本人")));
  const dup = selfIntroStyleNotes(
    "你好，我是前端工程师，负责支付系统。",
    "您好，我是前端工程师，有五年经验。",
  );
  assert.ok(dup.some((note) => note.includes("开头和现有招呼语重复")));
  assert.deepEqual(selfIntroStyleNotes("   "), ["自我介绍是空的。"]);
});
check("normalize trims/confirm/length/empty; greeting normalize unchanged", () => {
  const out = normalizeSelfIntro("  我是前端工程师。  ", "ai", false, "", Date.parse("2026-12-17T02:00:00Z"));
  assert.equal(out.text, "我是前端工程师。");
  assert.equal(out.source, "ai");
  assert.equal(out.confirmedAt, null);
  assert.equal(out.generatedAt, "2026-12-17T02:00:00.000Z");
  assert.ok(normalizeSelfIntro("正文", "manual", true).confirmedAt !== null);
  assert.throws(() => normalizeSelfIntro("   ", "manual", false), /自我介绍不能为空/);
  const longText = "我".repeat(SELF_INTRO_TOO_LONG + 20);
  const longOut = normalizeSelfIntro(longText, "ai", false);
  assert.equal(longOut.text.length, longText.length);
  assert.ok(longOut.styleNotes.some((note) => note.includes("偏长")));
  assert.throws(() => normalizeGreeting("  ", "manual", false), /招呼语不能为空/);
  assert.equal(normalizeGreeting("我".repeat(301), "ai", false).text.length, 301);
});
console.log("2. JobsStore revive / independence");
const smokeHome = path.join(here, "..", ".tmp", "p30-application-copy-smoke-home");
fs.rmSync(smokeHome, { recursive: true, force: true });
const paths = workspacePaths(smokeHome, "ws_p30copy0000");
ensureWorkspaceDirs(paths);
const writeJson = (file, value) =>
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
const oldId = "job_aaaaaaaa0001";
writeJson(path.join(paths.jobs, oldId + ".json"), {
  id: oldId,
  title: "旧岗位没有自我介绍",
  jd: "旧 JD",
  greeting: {
    text: "旧招呼语",
    source: "manual",
    confirmedAt: "2026-12-10T00:00:00.000Z",
    styleNotes: [],
    generatedAt: "2026-12-10T00:00:00.000Z",
  },
});
const companies = new CompaniesStore(paths, () => {});
const pipeline = new PipelineStore(paths, () => {});
const jobs = new JobsStore(paths, companies, pipeline, () => {});
check("old job keeps greeting, missing selfIntro revives null; new job null", () => {
  const old = jobs.get(oldId);
  assert.equal(old.greeting.text, "旧招呼语");
  assert.equal(old.selfIntro, null);
  const created = jobs.create({ title: "新岗位", jd: "JD" });
  assert.equal(created.greeting, null);
  assert.equal(created.selfIntro, null);
  const raw = JSON.parse(fs.readFileSync(path.join(paths.jobs, created.id + ".json"), "utf8"));
  assert.equal(raw.selfIntro, null);
});
check("setSelfIntro and setGreeting do not overwrite each other in memory or JSON", () => {
  const before = jobs.get(oldId);
  const nextIntro = normalizeSelfIntro("我是自我介绍正文，负责检索链路。", "ai", false);
  jobs.setSelfIntro(before.id, nextIntro);
  const mid = jobs.get(before.id);
  assert.equal(mid.greeting.text, "旧招呼语");
  assert.equal(mid.selfIntro.text, nextIntro.text);
  const nextGreeting = { ...mid.greeting, text: "更新后的招呼语", confirmedAt: null };
  jobs.setGreeting(before.id, nextGreeting);
  const after = jobs.get(before.id);
  assert.equal(after.greeting.text, "更新后的招呼语");
  assert.equal(after.selfIntro.text, nextIntro.text);
  const raw = JSON.parse(fs.readFileSync(path.join(paths.jobs, before.id + ".json"), "utf8"));
  assert.equal(raw.greeting.text, "更新后的招呼语");
  assert.equal(raw.selfIntro.text, nextIntro.text);
});
console.log("3. TaskManager job-self-intro / lock / concurrency / cancel");
const behavior = {
  greeting: { mode: "ok", text: "您好，我是前端工程师，想应聘这个岗位。" },
  selfIntro: { mode: "ok", text: "我是有五年经验的前端工程师，主导过检索链路优化。" },
};
const pending = [];
const modelCalls = { greeting: 0, selfIntro: 0 };
const modelPrompts = [];
function kindOf(body) {
  const text = JSON.stringify(body);
  if (text.includes("第一句打招呼消息")) return "greeting";
  if (text.includes("岗位定制的自我介绍")) return "selfIntro";
  return "unknown";
}
function sendCompletion(res, content) {
  res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
  res.end(
    JSON.stringify({
      id: "chatcmpl-p30-" + Date.now(),
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: "p30-copy-model",
      choices: [
        { index: 0, message: { role: "assistant", content }, finish_reason: "stop" },
      ],
      usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
    }),
  );
}
const modelServer = http.createServer((req, res) => {
  if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
    res.writeHead(404).end();
    return;
  }
  let raw = "";
  req.on("data", (chunk) => {
    raw += chunk;
  });
  req.on("end", () => {
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {}
    modelPrompts.push(JSON.stringify(body));
    const kind = kindOf(body);
    if (kind === "greeting" || kind === "selfIntro") modelCalls[kind] += 1;
    const mode = behavior[kind]?.mode ?? "fail";
    if (mode === "hold") {
      pending.push({ kind, res });
      return;
    }
    if (mode === "fail") {
      res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: { message: "模型调用失败", type: "invalid_request_error" } }));
      return;
    }
    const text = mode === "empty" ? "   " : behavior[kind].text;
    sendCompletion(res, JSON.stringify({ text }));
  });
});
await new Promise((resolve) => modelServer.listen(0, "127.0.0.1", resolve));
const modelPort = modelServer.address().port;
const pendingCount = (kind) => pending.filter((item) => item.kind === kind).length;
function releasePending(kind, text) {
  const index = pending.findIndex((item) => item.kind === kind);
  if (index < 0) throw new Error("no pending " + kind);
  const [item] = pending.splice(index, 1);
  sendCompletion(item.res, JSON.stringify({ text: text ?? behavior[kind].text }));
}
const preferences = defaultPreferences();
preferences.filters.job.keywords = ["TypeScript", "支付", "性能优化"];
let resumeText = "# 主简历\n\n- 5 年前端经验，主导过 3 个 B 端系统。";
let modelBroken = false;
const resolvedModel = {
  providerId: "mock",
  providerName: "Mock",
  protocol: "openai-chat",
  baseURL: "http://127.0.0.1:" + modelPort + "/v1",
  apiKey: "test-key",
  missingApiKey: false,
  modelId: "p30-copy-model",
  modelName: "P30 Copy Model",
  contextWindow: 128000,
  maxOutputTokens: 8192,
  reasoning: false,
  vision: false,
  compactionThreshold: 50,
};
const models = {
  async resolveSubagentChain() {
    if (modelBroken) throw new Error("还没有配置模型，先去设置里配一个再试。");
    return [resolvedModel];
  },
};
const taskEvents = [];
const manager = new TaskManager({
  workspaceId: "ws_p30copy0000",
  models,
  jobs,
  companies,
  jobSearch: { get: () => preferences },
  resumes: {
    readTailored: () => null,
    read: ({ kind }) =>
      kind === "main" && resumeText.trim() !== "" ? { content: resumeText } : null,
    readBaseline: () => (resumeText.trim() !== "" ? { content: resumeText, version: null } : null),
  },
  emit: (event) => taskEvents.push({ type: event.type, task: { ...event.task } }),
});
async function finishTask(task) {
  const deadline = Date.now() + 15000;
  while (task.status === "running" && Date.now() < deadline) await sleep(20);
  if (task.status === "running") throw new Error("task timeout");
  return task;
}
async function waitPending(kind, count = 1) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (pendingCount(kind) >= count) return;
    await sleep(20);
  }
  throw new Error("wait pending timeout: " + kind);
}
function setManualConfirmed(jobId, text) {
  const at = new Date().toISOString();
  jobs.setSelfIntro(jobId, { text, source: "manual", confirmedAt: at, styleNotes: [], generatedAt: at });
  return at;
}
const jobA = jobs.create({ title: "自我介绍任务岗位 A", jd: "负责支付平台前端，TypeScript + React。" });
const greetingBefore = normalizeGreeting("人工确认的招呼语，保持不变。", "manual", true, [], Date.parse("2026-12-16T00:00:00Z"));
jobs.setGreeting(jobA.id, greetingBefore);
const greetingSnapshot = { ...jobs.get(jobA.id).greeting };
behavior.selfIntro = { mode: "ok", text: "  我是有五年经验的前端工程师，做过支付与检索项目。  " };
await runCheck("success writes selfIntro only, ai/unconfirmed, greeting untouched, progress and summary", async () => {
  taskEvents.length = 0;
  const task = await finishTask(await manager.run("job-self-intro", jobA.id));
  assert.equal(task.status, "done");
  assert.match(task.result ?? "", /^自我介绍已生成（\d+ 字）/);
  assert.match(task.result ?? "", /「投递文案 → 自我介绍」/);
  const progress = taskEvents.filter((event) => event.task.id === task.id).map((event) => event.task.progress);
  assert.ok(progress.includes("正在读取岗位与简历…"));
  assert.ok(progress.includes("正在起草自我介绍…"));
  const after = jobs.get(jobA.id);
  assert.equal(after.selfIntro.text, "我是有五年经验的前端工程师，做过支付与检索项目。");
  assert.equal(after.selfIntro.source, "ai");
  assert.equal(after.selfIntro.confirmedAt, null);
  assert.deepEqual(after.greeting, greetingSnapshot);
  assert.equal(after.matchReport, null);
});
await runCheck("unconfirmed draft can be regenerated and replaced; greeting untouched", async () => {
  behavior.selfIntro = { mode: "ok", text: "第二版自我介绍：我负责跨端体验与支付稳定性。" };
  const task = await finishTask(await manager.run("job-self-intro", jobA.id));
  assert.equal(task.status, "done");
  const after = jobs.get(jobA.id);
  assert.equal(after.selfIntro.text, "第二版自我介绍：我负责跨端体验与支付稳定性。");
  assert.equal(after.selfIntro.confirmedAt, null);
  assert.deepEqual(after.greeting, greetingSnapshot);
});
await runCheck("confirmed selfIntro rejects before task creation, no model call, text unchanged", async () => {
  const at = setManualConfirmed(jobA.id, "人工确认版自我介绍：我是前端工程师，专注支付。");
  const beforeCalls = modelCalls.selfIntro;
  await assert.rejects(() => manager.run("job-self-intro", jobA.id), /已经人工确认过.*不会被重新生成覆盖/);
  assert.equal(modelCalls.selfIntro, beforeCalls);
  const after = jobs.get(jobA.id);
  assert.equal(after.selfIntro.text, "人工确认版自我介绍：我是前端工程师，专注支付。");
  assert.equal(after.selfIntro.confirmedAt, at);
  assert.equal(after.greeting.text, greetingSnapshot.text);
});
await runCheck("manual save path preserves original confirmedAt and keeps greeting", async () => {
  const before = jobs.get(jobA.id).selfIntro;
  const next = normalizeSelfIntro("人工确认后可改稿的新正文。", "manual", true, "", Date.parse("2026-12-17T03:00:00Z"));
  next.confirmedAt = before.confirmedAt;
  jobs.setSelfIntro(jobA.id, next);
  const after = jobs.get(jobA.id).selfIntro;
  assert.equal(after.text, "人工确认后可改稿的新正文。");
  assert.equal(after.confirmedAt, before.confirmedAt);
  assert.equal(jobs.get(jobA.id).greeting.text, greetingSnapshot.text);
});
await runCheck("model not configured gives human error and keeps old draft", async () => {
  const jobB = jobs.create({ title: "模型未配置岗位", jd: "JD" });
  jobs.setSelfIntro(jobB.id, normalizeSelfIntro("旧稿保留。", "manual", false));
  modelBroken = true;
  try {
    await assert.rejects(() => manager.run("job-self-intro", jobB.id), /还没有配置模型/);
  } finally {
    modelBroken = false;
  }
  assert.equal(jobs.get(jobB.id).selfIntro.text, "旧稿保留。");
});
await runCheck("confirmed during generation keeps confirmed version", async () => {
  const jobC = jobs.create({ title: "生成期间被确认岗位", jd: "JD" });
  jobs.setSelfIntro(jobC.id, normalizeSelfIntro("旧草稿。", "ai", false));
  behavior.selfIntro = { mode: "hold", text: "模型新版不应该覆盖。" };
  const task = await manager.run("job-self-intro", jobC.id);
  await waitPending("selfIntro");
  assert.equal(task.status, "running");
  const updates = taskEvents.filter((event) => event.task.id === task.id).map((event) => event.task.progress);
  assert.ok(updates.includes("正在起草自我介绍…"));
  const confirmedAt = setManualConfirmed(jobC.id, "生成期间用户确认的版本。");
  releasePending("selfIntro", "模型新版不应该覆盖。");
  const done = await finishTask(task);
  assert.equal(done.status, "failed");
  assert.match(done.error ?? "", /生成期间.*被人工确认.*放弃覆盖/);
  const after = jobs.get(jobC.id).selfIntro;
  assert.equal(after.text, "生成期间用户确认的版本。");
  assert.equal(after.confirmedAt, confirmedAt);
});
await runCheck("model fail / empty body / missing resume keep old draft and greeting", async () => {
  const jobD = jobs.create({ title: "失败保留旧稿岗位", jd: "JD" });
  jobs.setGreeting(jobD.id, greetingBefore);
  const oldIntro = normalizeSelfIntro("旧稿不能丢。", "manual", false);
  jobs.setSelfIntro(jobD.id, oldIntro);
  behavior.selfIntro = { mode: "fail", text: "" };
  let task = await finishTask(await manager.run("job-self-intro", jobD.id));
  assert.equal(task.status, "failed");
  assert.ok((task.error ?? "").length > 0);
  assert.equal(jobs.get(jobD.id).selfIntro.text, oldIntro.text);
  behavior.selfIntro = { mode: "empty", text: "" };
  task = await finishTask(await manager.run("job-self-intro", jobD.id));
  assert.equal(task.status, "failed");
  assert.match(task.error ?? "", /没有返回自我介绍正文/);
  assert.equal(jobs.get(jobD.id).selfIntro.text, oldIntro.text);
  const callsBefore = modelCalls.selfIntro;
  const savedResume = resumeText;
  resumeText = "   ";
  behavior.selfIntro = { mode: "ok", text: "不应该写入。" };
  try {
    task = await finishTask(await manager.run("job-self-intro", jobD.id));
  } finally {
    resumeText = savedResume;
  }
  assert.equal(task.status, "failed");
  assert.match(task.error ?? "", /简历还是空的/);
  assert.equal(modelCalls.selfIntro, callsBefore);
  assert.equal(jobs.get(jobD.id).selfIntro.text, oldIntro.text);
  assert.equal(jobs.get(jobD.id).greeting.text, greetingBefore.text);
});
let jobE;
await runCheck("job-greeting and job-self-intro run concurrently for same job; same-type duplicate rejected", async () => {
  jobE = jobs.create({ title: "并发投递文案岗位", jd: "负责支付前端。" });
  behavior.selfIntro = { mode: "hold", text: "并发的自我介绍正文。" };
  behavior.greeting = { mode: "hold", text: "并发的招呼语正文。" };
  const selfTaskPromise = manager.run("job-self-intro", jobE.id);
  const greetingTaskPromise = manager.run("job-greeting", jobE.id);
  const [selfTask, greetingTask] = await Promise.all([selfTaskPromise, greetingTaskPromise]);
  assert.equal(selfTask.status, "running");
  assert.equal(greetingTask.status, "running");
  await waitPending("selfIntro");
  await waitPending("greeting");
  await assert.rejects(
    () => manager.run("job-self-intro", jobE.id),
    /这个任务已经在运行中了/,
  );
  releasePending("selfIntro", "并发的自我介绍正文。");
  releasePending("greeting", "并发的招呼语正文。");
  const [selfDone, greDone] = await Promise.all([finishTask(selfTask), finishTask(greetingTask)]);
  assert.equal(selfDone.status, "done");
  assert.equal(greDone.status, "done");
  assert.match(greDone.result ?? "", /「投递文案 → 招呼语」/);
  const after = jobs.get(jobE.id);
  assert.equal(after.selfIntro.text, "并发的自我介绍正文。");
  assert.equal(after.greeting.text, "并发的招呼语正文。");
  assert.equal(after.selfIntro.confirmedAt, null);
  assert.equal(after.greeting.confirmedAt, null);
});
let jobReq;
await runCheck("direction flows into greeting/self-intro prompts, stored on task, preserved on rerun", async () => {
  jobReq = jobs.create({ title: "额外要求岗位", jd: "负责支付平台前端。" });
  const greetingReq = "突出支付项目经验，控制在 60 字以内";
  behavior.greeting = { mode: "ok", text: "您好，我是有支付项目经验的前端工程师。" };
  modelPrompts.length = 0;
  const greetingTask = await finishTask(
    await manager.run("job-greeting", jobReq.id, { direction: `  ${greetingReq}  ` }),
  );
  assert.equal(greetingTask.status, "done");
  assert.equal(greetingTask.direction, greetingReq, "direction trims and is stored on the task");
  assert.match(modelPrompts.at(-1) ?? "", /【用户的额外要求（最高优先级，请尽量满足）】/);
  assert.ok((modelPrompts.at(-1) ?? "").includes(greetingReq), "greeting prompt includes direction");
  assert.ok((modelPrompts.at(-1) ?? "").includes("300 字硬上限"));

  const introReq = "重点讲支付稳定性，控制在 250 字以内";
  behavior.selfIntro = { mode: "ok", text: "我是前端工程师，重点讲支付稳定性。" };
  modelPrompts.length = 0;
  const introTask = await finishTask(
    await manager.run("job-self-intro", jobReq.id, { direction: introReq }),
  );
  assert.equal(introTask.status, "done");
  assert.equal(introTask.direction, introReq);
  assert.ok((modelPrompts.at(-1) ?? "").includes(introReq), "self-intro prompt includes direction");
  const introProgress = taskEvents
    .filter((event) => event.task.id === introTask.id)
    .map((event) => event.task.progress);
  assert.ok(introProgress.includes("正在按你的要求起草自我介绍…"));

  modelPrompts.length = 0;
  const rerunTask = await finishTask(await manager.rerun(introTask.id));
  assert.equal(rerunTask.status, "done");
  assert.equal(rerunTask.direction, introReq, "rerun inherits previous direction");
  assert.ok((modelPrompts.at(-1) ?? "").includes(introReq));

  modelPrompts.length = 0;
  const plainTask = await finishTask(
    await manager.run("job-greeting", jobReq.id, { direction: "   " }),
  );
  assert.equal(plainTask.status, "done");
  assert.equal(plainTask.direction, undefined, "blank direction is omitted");
  assert.ok(!(modelPrompts.at(-1) ?? "").includes("【用户的额外要求"), "blank direction injects no block");
});
await runCheck("cancelForTarget aborts running job-self-intro (no write-back); remove deletes JSON", async () => {
  const jobF = jobs.create({ title: "删除取消岗位", jd: "JD" });
  behavior.selfIntro = { mode: "hold", text: "删除后不应写回。" };
  let task = await manager.run("job-self-intro", jobF.id);
  await waitPending("selfIntro");
  manager.cancelForTarget(jobF.id);
  task = await finishTask(task);
  assert.equal(task.status, "failed");
  assert.match(task.error ?? "", /已停止/);
  releasePending("selfIntro", "删除后不应写回。");
  assert.equal(jobs.get(jobF.id).selfIntro, null);
  jobs.remove(jobF.id);
  assert.equal(jobs.get(jobF.id), null);
  assert.equal(fs.existsSync(path.join(paths.jobs, jobF.id + ".json")), false);
});
modelServer.close();
modelServer.closeAllConnections?.();
fs.rmSync(smokeHome, { recursive: true, force: true });
console.log("p30-application-copy-smoke: ok (" + passed + " checks)");
