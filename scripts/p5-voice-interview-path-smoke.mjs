/**
 * P5 语音面试「没有旁路」冒烟（jiti 直跑 src/main 的真实 store）：
 *
 * 语音模式只是发起参数，轮次与总评仍走 `interviews/<id>.json` 这一套记录：
 * - `create({ mode: "voice" })` 落盘 mode=voice，校验规则与文本一致；
 * - `logRound` 分配轮次、同主问题覆盖、不同主问题追加；
 * - `finish` 写总评（分数夹在 0–100）、状态变 finished、二次 finish 幂等；
 * - 新建 store 实例读回同一份记录（重启语义）。
 *
 * 运行：node scripts/p5-voice-interview-path-smoke.mjs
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

const { InterviewsStore } = await jiti.import("../src/main/stores/domain/interviews.ts");
const { CompaniesStore } = await jiti.import("../src/main/stores/domain/companies.ts");
const { JobsStore } = await jiti.import("../src/main/stores/domain/jobs.ts");
const { PipelineStore } = await jiti.import("../src/main/stores/domain/pipeline.ts");
const { ResumeStore } = await jiti.import("../src/main/stores/resumes.ts");
const { ensureWorkspaceDirs, workspacePaths } = await jiti.import(
  "../src/main/workspace/paths.ts",
);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-voice-interview-"));
const paths = workspacePaths(tmp, "ws_voicesmoke");
ensureWorkspaceDirs(paths);

const companies = new CompaniesStore(paths);
const pipeline = new PipelineStore(paths);
const jobs = new JobsStore(paths, companies, pipeline);
const resumes = new ResumeStore(paths, () => {});
const interviews = new InterviewsStore(paths, jobs, resumes);

let checks = 0;
function check(name, fn) {
  fn();
  checks += 1;
  console.log(`  ✓ ${name}`);
}

console.log("语音面试记录冒烟");

const job = jobs.create({ title: "AI 产品经理（TO B）" });
assert.throws(() => interviews.create({ jobId: job.id, rounds: 5, mode: "voice" }), /JD/);
jobs.update(job.id, { jd: "# JD\n\n- B 端产品\n- 大模型" });
const mainVoice = interviews.create({ jobId: job.id, rounds: 5, mode: "voice" });
check("无定制稿：语音追问式仍可发起，以主简历为基准", () => {
  assert.equal(mainVoice.config.mode, "voice");
  assert.equal(mainVoice.config.format, "followup");
  assert.equal(mainVoice.config.focus, "");
  assert.equal(mainVoice.resumeRef, "main/resume.md");
  assert.equal(mainVoice.status, "running");
});
resumes.writeTailored(job.id, "# 定制简历\n\n- 企业知识库");

const interview = interviews.create({
  jobId: job.id,
  rounds: 3,
  mode: "voice",
  focus: "重点考察 B 端产品指标拆解",
});
check("发起：mode=voice 落盘，绑定 JD + 定制稿 + 侧重点", () => {
  assert.equal(interview.config.mode, "voice");
  assert.equal(interview.config.format, "followup");
  assert.equal(interview.config.rounds, 3);
  assert.equal(interview.config.focus, "重点考察 B 端产品指标拆解");
  assert.equal(interview.resumeRef, `tailored/${job.id}.md`);
  assert.equal(interview.status, "running");
  assert.equal(interview.rounds.length, 0);
});

interviews.logRound(interview.id, {
  question: "介绍一下你做过的最拿得出手的 B 端产品。",
  followUps: [" 指标是什么？ "],
  answer: "企业知识库，覆盖 3 万员工。",
});
interviews.logRound(interview.id, {
  question: "介绍一下你做过的最拿得出手的 B 端产品。",
  followUps: ["指标是什么？", "怎么衡量成功？"],
  answer: "企业知识库，覆盖 3 万员工，检索命中率 82%。",
});
interviews.logRound(interview.id, {
  question: "你怎么判断一个 AI 需求该不该做？",
  answer: "先看场景价值，再看模型能力边界。",
});
const logged = interviews.get(interview.id);
check("轮次：同主问题覆盖、不同主问题追加、序号由 store 分配", () => {
  assert.equal(logged.rounds.length, 2);
  assert.deepEqual(logged.rounds[0].followUps, ["指标是什么？", "怎么衡量成功？"]);
  assert.equal(logged.rounds[0].no, 1);
  assert.equal(logged.rounds[1].no, 2);
});

const finished = interviews.finish(interview.id);
check("结束：finish 只置 finished / review=null / 复盘生成中", () => {
  assert.equal(finished.status, "finished");
  assert.equal(finished.review, null);
  assert.equal(finished.reviewStatus, "generating");
  assert.equal(finished.reviewError, null);
  assert.equal(typeof finished.finishedAt, "string");
});
const reviewed = interviews.completeReview(interview.id, {
  score: 88,
  overall: "## 复盘\n\n表达清楚，能落到指标。",
  strengths: ["有具体数字"],
  weaknesses: ["缺少失败复盘"],
  suggestions: ["补一个失败案例"],
  roundAssessments: [
    { roundNo: 1, verdict: "strong", summary: "第 1 轮不错", gaps: [] },
    { roundNo: 2, verdict: "mixed", summary: "第 2 轮略泛", gaps: ["缺少失败复盘"] },
  ],
});
check("独立复盘落库：状态 ready、分数与逐题 summary 回写 note", () => {
  assert.equal(reviewed.reviewStatus, "ready");
  assert.equal(reviewed.review.score, 88);
  assert.equal(reviewed.review.overall.includes("复盘"), true);
  assert.equal(reviewed.rounds[0].note, "第 1 轮不错");
  assert.equal(reviewed.rounds[1].note, "第 2 轮略泛");
  assert.equal(typeof reviewed.finishedAt, "string");
});

assert.throws(
  () =>
    interviews.completeReview(interview.id, {
      score: 10,
      overall: "第二次不应覆盖",
      strengths: [],
      weaknesses: [],
      suggestions: [],
    }),
  /不能覆盖/,
);
assert.throws(() => interviews.finish(interview.id), /不能重复结束|已经结束/);
assert.throws(() => interviews.retryReview(interview.id), /不能重复生成|已经生成/);
check("复盘幂等：重复 finish / 覆盖 / 重试被拒绝，已存复盘不变", () => {
  const stored = interviews.get(interview.id);
  assert.equal(stored.review.score, 88);
  assert.equal(stored.review.overall.includes("第二次不应覆盖"), false);
  assert.equal(stored.reviewStatus, "ready");
});

// 语音自由提问：不要求轮次，逐题记录与总评同样可用（侧重点多行原样保存）。
const freeFocus = "多考察项目深挖\n\n少问八股题";
const freeVoice = interviews.create({
  jobId: job.id,
  format: "free",
  mode: "voice",
  focus: freeFocus,
});
check("发起：语音自由提问不要求轮次、侧重点原样保存", () => {
  assert.equal(freeVoice.config.mode, "voice");
  assert.equal(freeVoice.config.format, "free");
  assert.equal(freeVoice.config.rounds, 0);
  assert.equal(freeVoice.config.focus, freeFocus);
  assert.equal(freeVoice.resumeRef, `tailored/${job.id}.md`);
});
interviews.logRound(freeVoice.id, {
  question: "请介绍一个你负责的 AI 项目。",
  followUps: ["追问一", "追问二", "追问三"],
  answer: "负责企业知识库检索链路。",
});
const freeEnded = interviews.finish(freeVoice.id);
const freeFinished = interviews.completeReview(freeVoice.id, {
  score: 81,
  overall: "## 复盘\n\n语音自由提问复盘",
  strengths: ["表达流畅"],
  weaknesses: ["深度不足"],
  suggestions: ["补指标"],
  roundAssessments: [
    { roundNo: 1, verdict: "mixed", summary: "第 1 题表现不错", gaps: ["深度不足"] },
  ],
});
check("语音自由提问：逐题落账 + 同一复盘流程", () => {
  assert.equal(freeEnded.status, "finished");
  assert.equal(freeEnded.review, null);
  assert.equal(freeEnded.reviewStatus, "generating");
  assert.equal(freeFinished.reviewStatus, "ready");
  assert.equal(freeFinished.rounds.length, 1);
  assert.equal(freeFinished.rounds[0].followUps.length, 3);
  assert.equal(freeFinished.rounds[0].note, "第 1 题表现不错");
  assert.equal(freeFinished.review.score, 81);
});

const reopened = new InterviewsStore(paths, jobs, resumes);
const readBack = reopened.get(interview.id);
check("重启语义：新 store 实例读回 voice 模式、轮次与总评", () => {
  assert.equal(readBack.config.mode, "voice");
  assert.equal(readBack.config.format, "followup");
  assert.equal(readBack.config.focus, "重点考察 B 端产品指标拆解");
  assert.equal(readBack.rounds.length, 2);
  assert.equal(readBack.review.score, 88);
  assert.equal(readBack.status, "finished");
});
const readBackFree = reopened.get(freeVoice.id);
check("重启语义：语音自由提问的 format / focus / 逐题记录读回", () => {
  assert.equal(readBackFree.config.mode, "voice");
  assert.equal(readBackFree.config.format, "free");
  assert.equal(readBackFree.config.rounds, 0);
  assert.equal(readBackFree.config.focus, freeFocus);
  assert.equal(readBackFree.rounds.length, 1);
  assert.equal(readBackFree.review.score, 81);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n通过：${checks} 项检查。`);
// ResumeStore 的 fs.watch 会留住事件循环：冒烟结束显式退出（不影响断言结果）。
process.exit(0);
