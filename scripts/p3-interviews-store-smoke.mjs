/**
 * P3 M1 store 冒烟（jiti 直跑 src/main TS 源码，不启动 Electron 窗口）：
 * 覆盖 InterviewsStore 的发起校验（无定制稿以主简历为基准 / 自由提问不要求轮次 /
 * 侧重点原样持久化 / 旧记录兼容）/ 轮次与题号落账幂等 / 24 题硬上限 / 总评收束 /
 * 复活读取 / 权限位，以及删除面试时 ConversationsStore 对 `interview:<id>` 会话文件的
 * 连带清理；最后验证 AgentRuntime 面试会话的工具白名单（含只读公司档案工具、
 * 不含写工具）、按形式与侧重点生成的指令，以及开场进度。
 *
 * 运行：node scripts/p3-interviews-store-smoke.mjs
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
    // 类型都走 type-only import（编译期擦除），agent/runtime 是第一个运行时
    // require @shared/types 的模块：给 jiti 补上 tsconfig paths 同款别名。
    "@shared": path.join(here, "..", "src", "shared"),
    // Node 26 + jiti 不认 Vite 的 `?raw`：技能正文与面试存储无关，映射成空串。
    "./SKILL.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/interview-strategy.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/section-checklist.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/workflow.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/jd-analysis.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/matching-diagnosis.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/scoring-rubric.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/writing-standards.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/troubleshooting.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
  },
});

const { InterviewsStore, MAIN_RESUME_REF, MAX_ROUNDS } = await jiti.import(
  "../src/main/stores/domain/interviews.ts",
);
const { CompaniesStore } = await jiti.import("../src/main/stores/domain/companies.ts");
const { JobsStore } = await jiti.import("../src/main/stores/domain/jobs.ts");
const { PipelineStore } = await jiti.import("../src/main/stores/domain/pipeline.ts");
const { ResumeStore } = await jiti.import("../src/main/stores/resumes.ts");
const { ConversationsStore } = await jiti.import("../src/main/stores/conversations.ts");
const { ensureWorkspaceDirs, rootPaths, workspacePaths } = await jiti.import(
  "../src/main/workspace/paths.ts",
);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-interviews-smoke-"));
const root = rootPaths(tmp);
fs.mkdirSync(root.workspaces, { recursive: true });
const paths = workspacePaths(tmp, "ws_smoke0000");
ensureWorkspaceDirs(paths);

const companies = new CompaniesStore(paths);
const pipeline = new PipelineStore(paths);
const jobs = new JobsStore(paths, companies, pipeline);
const resumes = new ResumeStore(paths, () => {});
const conversations = new ConversationsStore(paths);
const interviews = new InterviewsStore(paths, jobs, resumes);

// —— 发起校验：岗位必须存在、必须有 JD；轮次 1–12 仅作用于追问式 ——

assert.throws(
  () => interviews.create({ jobId: "job_missing0000", rounds: 5, mode: "text" }),
  /岗位不存在/,
);

const job = jobs.create({ title: "资深前端工程师" });
assert.throws(
  () => interviews.create({ jobId: job.id, rounds: 5, mode: "text" }),
  /JD/,
);

jobs.update(job.id, { jd: "# JD\n\n- React\n- 三年经验" });
assert.throws(() => interviews.create({ jobId: job.id, rounds: 0, mode: "text" }), /轮次/);
assert.throws(() => interviews.create({ jobId: job.id, rounds: 99, mode: "text" }), /轮次/);

// —— 简历基准：无定制稿以主简历为基准；后续有定制稿时以定制稿为基准 ——

const mainBaseline = interviews.create({ jobId: job.id, rounds: 3, mode: "text" });
assert.match(mainBaseline.id, /^iv_[0-9a-f]{12}$/);
assert.equal(mainBaseline.resumeRef, MAIN_RESUME_REF, "无定制稿时以主简历为基准");
assert.equal(mainBaseline.resumeRef, "main/resume.md");
assert.equal(mainBaseline.config.format, "followup", "旧调用省略 format 时默认追问式");
assert.equal(mainBaseline.config.rounds, 3);
assert.equal(mainBaseline.config.mode, "text");
assert.equal(mainBaseline.config.focus, "");
assert.equal(mainBaseline.status, "running");
assert.equal(mainBaseline.rounds.length, 0);
assert.equal(mainBaseline.review, null);
assert.equal(mainBaseline.finishedAt, null);

resumes.writeTailored(job.id, "# 定制简历\n\n- 针对 JD 的取舍");
const interview = interviews.create({ jobId: job.id, rounds: 3, mode: "text" });
assert.equal(interview.resumeRef, `tailored/${job.id}.md`);
assert.equal(
  interviews.get(mainBaseline.id).resumeRef,
  MAIN_RESUME_REF,
  "已发起的主简历基准面试不因后来生成定制稿而改变记录",
);

// —— 自由提问：不要求轮次，侧重点原样保存（含多行大段文本），无定制稿仍可发起 ——

const freeJob = jobs.create({ title: "AI 产品经理（自由提问）", jd: "# JD\n\n- B 端产品\n- 大模型" });
const focusText =
  "重点考察我在大模型应用项目上的深度，行为面少问一些。\n\n" +
  "第二段：想重点练的方向是需求取舍与指标定义；\n" +
  "少问：基础八股题；\n" +
  "补充：" +
  "这一段故意保持很长不截断，".repeat(60) +
  "结束。";
const free = interviews.create({
  jobId: freeJob.id,
  format: "free",
  mode: "text",
  focus: focusText,
});
assert.equal(free.config.format, "free");
assert.equal(free.config.rounds, 0, "自由提问不设轮次");
assert.equal(free.config.focus, focusText, "侧重点原样保存不截断");
assert.equal(free.resumeRef, MAIN_RESUME_REF);
assert.equal(free.status, "running");

const freeEmptyFocus = interviews.create({
  jobId: freeJob.id,
  format: "free",
  mode: "voice",
});
assert.equal(freeEmptyFocus.config.format, "free");
assert.equal(freeEmptyFocus.config.mode, "voice");
assert.equal(freeEmptyFocus.config.focus, "", "留空侧重点保存为空串");
assert.equal(freeEmptyFocus.config.rounds, 0);

// 自由提问也逐题落账（复用同一结构，追问不限 0~2）。
interviews.logRound(free.id, {
  question: "请先做个自我介绍",
  followUps: ["展开说说项目 A 的背景", "你具体负责哪部分", "结果怎么量化", "迁到模型 B 之后呢"],
  answer: "做了若干 AI 应用项目。",
});
assert.equal(interviews.get(free.id).rounds.length, 1);
assert.equal(interviews.get(free.id).rounds[0].no, 1);
assert.equal(interviews.get(free.id).rounds[0].followUps.length, 4);

// —— 轮次落账：序号由 store 分配；同主问题补记覆盖，不同主问题追加 ——

interviews.logRound(interview.id, { question: "介绍一下最拿得出手的项目", followUps: [" QPS 多少？ "], answer: "做了 X 系统" });
let current = interviews.get(interview.id);
assert.equal(current.rounds.length, 1);
assert.equal(current.rounds[0].no, 1);
assert.deepEqual(current.rounds[0].followUps, ["QPS 多少？"]);

interviews.logRound(interview.id, {
  question: "介绍一下最拿得出手的项目",
  followUps: ["QPS 多少？", "失败怎么兜底？"],
  answer: "做了 X 系统，补充细节",
});
current = interviews.get(interview.id);
assert.equal(current.rounds.length, 1, "同一主问题的补记应整体覆盖而不是新增一轮");
assert.equal(current.rounds[0].followUps.length, 2);

interviews.logRound(interview.id, { question: "第二问", answer: "第二答" });
current = interviews.get(interview.id);
assert.equal(current.rounds.length, 2);
assert.equal(current.rounds[1].no, 2);

// —— 总评收束：一次写回，roundNotes 按轮对齐，重复收束 / 结束后补记被拒 ——

const finished = interviews.finish(
  interview.id,
  { score: 78.4, overall: "# 总评\n\n表达 80…", strengths: ["回答稳"], weaknesses: ["", "量化不足"], suggestions: ["简历补数字"] },
  ["第 1 轮小结", "第 2 轮小结", "多余的小结"],
);
assert.equal(finished.status, "finished");
assert.equal(finished.review.score, 78, "分数取整");
assert.equal(finished.review.weaknesses.length, 1, "空要点被清洗");
assert.equal(finished.rounds[0].note, "第 1 轮小结");
assert.equal(finished.rounds[1].note, "第 2 轮小结");
assert.ok(finished.finishedAt !== null);

assert.throws(
  () => interviews.finish(interview.id, { score: 90, overall: "x", strengths: [], weaknesses: [], suggestions: [] }),
  /已经有总评/,
);
assert.throws(
  () => interviews.logRound(interview.id, { question: "第三问", answer: "第三答" }),
  /已经结束/,
);

// 自由提问收束同一套总评口径（逐题 note 对齐）。
const freeFinished = interviews.finish(
  free.id,
  { score: 84, overall: "## 总评\n\n表达 / 深度 / 结构 / 岗位匹配", strengths: ["有数据"], weaknesses: ["缺反问"], suggestions: ["补一个反问"] },
  ["第 1 题表现小结"],
);
assert.equal(freeFinished.status, "finished");
assert.equal(freeFinished.rounds[0].note, "第 1 题表现小结");

// —— 落盘：0600 权限；新 store 实例（重启 / 切工作区语义）从磁盘复活 ——

for (const item of [interview, free, mainBaseline, freeEmptyFocus]) {
  const file = path.join(paths.interviews, `${item.id}.json`);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
}

const interviews2 = new InterviewsStore(paths, jobs, resumes);
const revived = interviews2.get(interview.id);
assert.equal(revived.status, "finished");
assert.equal(revived.rounds.length, 2);
assert.equal(revived.rounds[0].note, "第 1 轮小结");
assert.equal(revived.review.score, 78);
assert.equal(revived.config.rounds, 3);
assert.equal(revived.config.format, "followup");
assert.equal(revived.config.focus, "");

const revivedFree = interviews2.get(free.id);
assert.equal(revivedFree.config.format, "free");
assert.equal(revivedFree.config.rounds, 0);
assert.equal(revivedFree.config.focus, focusText, "重载后侧重点仍在");
assert.equal(revivedFree.review.score, 84);
assert.equal(revivedFree.rounds.length, 1);

// —— 旧记录兼容：缺 format / focus 字段时默认追问式 / 空侧重点，不报错 ——

const legacyId = "iv_000000000001";
const legacyFile = path.join(paths.interviews, `${legacyId}.json`);
fs.writeFileSync(
  legacyFile,
  `${JSON.stringify(
    {
      id: legacyId,
      jobId: freeJob.id,
      resumeRef: `tailored/${freeJob.id}.md`,
      config: { rounds: 4, mode: "voice" },
      rounds: [{ no: 1, question: "旧记录问题", answer: "旧回答" }],
      review: null,
      status: "running",
      createdAt: new Date().toISOString(),
      finishedAt: null,
    },
    null,
    2,
  )}\n`,
  { mode: 0o600 },
);
const legacyStore = new InterviewsStore(paths, jobs, resumes);
const legacy = legacyStore.get(legacyId);
assert.ok(legacy !== null);
assert.equal(legacy.config.format, "followup", "旧记录缺 format 默认追问式");
assert.equal(legacy.config.focus, "", "旧记录缺 focus 默认空侧重点");
assert.equal(legacy.config.rounds, 4);
assert.equal(legacy.config.mode, "voice");
fs.rmSync(legacyFile, { force: true });

// —— 硬上限 24 题（自由提问）：达到后继续记录会抛错并提示收束 ——

const capped = interviews.create({ jobId: freeJob.id, format: "free", mode: "text" });
for (let i = 1; i <= MAX_ROUNDS; i += 1) {
  interviews.logRound(capped.id, { question: `自由提问第 ${i} 题`, answer: `回答 ${i}` });
}
assert.equal(interviews.get(capped.id).rounds.length, MAX_ROUNDS);
assert.throws(
  () => interviews.logRound(capped.id, { question: "第 25 题", answer: "超限" }),
  /上限（24 题）/,
);

// —— 删除：会话文件一并清掉 ——

const key = `interview:${interview.id}`;
conversations.updateMessages(key, [{ id: "m1", role: "user", parts: [{ type: "text", text: "开场" }] }]);
const convFile = path.join(paths.conversations, `${encodeURIComponent(key)}.json`);
assert.ok(fs.existsSync(convFile));

assert.throws(() => interviews.remove("iv_notexist0000"), /面试不存在/);
interviews2.remove(interview.id);
conversations.remove(key);
assert.ok(!fs.existsSync(path.join(paths.interviews, `${interview.id}.json`)), "面试记录文件应被删除");
assert.ok(!fs.existsSync(convFile), "对应会话文件应被删除");
assert.equal(interviews2.get(interview.id), null);

// —— 会话按复合 key 编码落盘的名字不受影响 ——

assert.equal(encodeURIComponent(key), "interview%3A" + interview.id);

// —— AgentRuntime 的 interview 会话装配：工具白名单 / 只读资料工具 / 指令 / 写入口（不调真模型）——

const { AgentRuntime } = await jiti.import("../src/main/agent/runtime.ts");
const { MemoryStore } = await jiti.import("../src/main/stores/memory.ts");
const { ModelsStore } = await jiti.import("../src/main/stores/models.ts");
const { TaskManager } = await jiti.import("../src/main/services/tasks.ts");

const memory = new MemoryStore(paths);
const models = new ModelsStore(root);
const taskManager = new TaskManager({ models, jobs, resumes, emit: () => {} });
const runtime = new AgentRuntime({
  models,
  conversations,
  resumes,
  memory,
  companies,
  jobs,
  pipeline,
  interviews,
  tasks: taskManager,
  // 下面几项是后来加进 AgentDeps 的服务：面试会话不会碰它们，给最小桩即可。
  notify: {},
  browser: {},
  browserSettings: {},
  logsDir: () => paths.logs,
  uploadDir: () => paths.uploads,
  workflow: {},
});

// 发起一场追问式面试（running），验证会话装配。
const runningInterview = interviews.create({ jobId: job.id, rounds: 5, mode: "text" });
const interviewKey = `interview:${runningInterview.id}`;

// 私有方法冒烟取用（TS 的 private 只是编译期）：JS 侧直接按属性访问。
const tools = runtime.toolsFor(interviewKey);
assert.deepEqual(
  Object.keys(tools).sort(),
  [
    "company_info",
    "conversation_read",
    "conversation_search",
    "interview_round_log",
    "interview_submit_review",
    "job_info",
    "job_script_read",
    "job_tailored_read",
    "resume_read",
    "skill_read",
    "upload_list",
    "upload_read",
  ],
  "面试会话提供只读资料工具（岗位 / 公司 / 简历 / 话术 / 上传 / 技能）与两个面试记录工具",
);
for (const forbidden of [
  "resume_write",
  "resume_tailored_write",
  "job_update",
  "job_create",
  "company_update",
  "company_create",
  "panel_open",
  "panel_close",
  "browser_read",
  "browser_act",
  "browser_submit",
  "notify",
  "request_confirmation",
  "memory_write",
  "export_write",
]) {
  assert.equal(tools[forbidden], undefined, `面试工具面不应包含写数据 / 面板 / 浏览器 / 邮件工具：${forbidden}`);
}

const callCtx = { toolCallId: "t0", messages: [] };

// 岗位未关联公司时 company_info 也能正常工作（如实返回 linked=false）。
const unlinkedCompany = await tools.company_info.execute({}, callCtx);
assert.equal(unlinkedCompany.linked, false);
assert.match(String(unlinkedCompany.note), /不要编造|没有关联公司/);

// 关联公司后返回完整公司档案与调研快照。
const { company } = companies.ensure({
  name: "面试科技",
  industry: "人工智能",
  city: "杭州",
  research: "## 基础信息\n\n- 测试公司调研快照",
});
jobs.update(job.id, { companyId: company.id });
const linkedCompany = await tools.company_info.execute({}, callCtx);
assert.equal(linkedCompany.linked, true);
assert.equal(linkedCompany.name, "面试科技");
assert.match(linkedCompany.research, /测试公司调研快照/);
const jobInfo = await tools.job_info.execute({}, callCtx);
assert.equal(jobInfo.companyName, "面试科技");

const skillResult = await tools.skill_read.execute({ name: "interview-prep" }, callCtx);
assert.equal(typeof skillResult, "string", "skill_read 可读面试准备技能（冒烟环境 ?raw 正文为占位空串）");
await assert.rejects(
  async () => tools.skill_read.execute({ name: "not-a-skill" }, callCtx),
  /当前会话没有/,
);

const roundLogResult = await tools.interview_round_log.execute(
  { question: "Q1", followUps: ["F1"], answer: "A1" },
  { toolCallId: "t1", messages: [] },
);
assert.match(String(roundLogResult), /已记录第 1 轮（设定 5 轮）/);
assert.equal(interviews.get(runningInterview.id).rounds.length, 1);

// running 状态的指令：persona + 形式 + 侧重点 + 实时进度，且不注入长期记忆节。
const runningInstructions = runtime.buildInstructions(interviewKey, null, "长期记忆内容");
assert.match(runningInstructions, /模拟面试官/);
assert.match(runningInstructions, /面试形式：追问式（followup）/);
assert.match(runningInstructions, /本次面试侧重点/);
assert.match(runningInstructions, /未填写侧重点/);
assert.match(runningInstructions, /面试进度：已完整记录 1 \/ 设定 5 轮/);
assert.match(runningInstructions, /1\. Q1/);
assert.doesNotMatch(runningInstructions, /长期记忆/, "面试会话不注入长期记忆节（也没有 memory 工具）");
// v2 增补：开场一次性读核心资料 + 内部提纲 + 不每轮重复读；追问检查清单；总评证据与改写示范。
assert.match(runningInstructions, /开场先用只读工具一次性读完本场核心资料/);
assert.match(runningInstructions, /提纲只存在于你的内部推理/);
assert.match(runningInstructions, /不输出给候选人、不写文件、不新增工具/);
assert.match(runningInstructions, /后续轮次不要每轮重复读同一份资料/);
assert.match(runningInstructions, /检查清单/);
assert.match(runningInstructions, /回答太短 \/ 只讲结论没过程/);
assert.match(runningInstructions, /只说团队「我们」不说个人「我」/);
assert.match(runningInstructions, /要具体例子、要个人贡献、要数字与结果、要为什么这么做 \/ 换一种方案怎么办/);
assert.match(runningInstructions, /本场未考察到/);
assert.match(runningInstructions, /参考回答思路 \/ 改写示范/);
assert.match(
  String(tools.interview_submit_review.description ?? ""),
  /本场未考察到/,
  "总评工具描述要求证据不足写「本场未考察到」",
);
assert.match(
  String(tools.interview_submit_review.description ?? ""),
  /参考回答思路 \/ 改写示范/,
  "总评工具描述要求关键失分题给改写示范",
);
assert.match(
  String(tools.interview_round_log.description ?? ""),
  /按检查清单缺口选择追问方向/,
  "追问式落账工具描述提醒按检查清单选择追问方向",
);

const reviewResult = await tools.interview_submit_review.execute(
  { score: 66, overall: "# 总评", strengths: ["稳"], weaknesses: [], suggestions: [] },
  { toolCallId: "t2", messages: [] },
);
assert.match(String(reviewResult), /总评已保存/);
assert.equal(interviews.get(runningInterview.id).status, "finished");

const finishedInstructions = runtime.buildInstructions(interviewKey, null, "记忆");
assert.match(finishedInstructions, /面试状态：已结束（总评 66\/100）/);
assert.doesNotMatch(finishedInstructions, /长期记忆/);

// —— 自由提问会话：指令含形式与侧重点、没有追问式轮次进度；逐题落账 + 总评 ——

const freeFocus = "重点考察我在大模型应用项目上的深度，行为面少问一些。";
const freeInterview = interviews.create({
  jobId: freeJob.id,
  format: "free",
  mode: "text",
  focus: freeFocus,
});
const freeKey = `interview:${freeInterview.id}`;
const freeTools = runtime.toolsFor(freeKey);
assert.deepEqual(Object.keys(freeTools).sort(), Object.keys(tools).sort());

let freeInstructions = runtime.buildInstructions(freeKey, null, "记忆");
assert.match(freeInstructions, /面试形式：自由提问（free）/);
assert.match(freeInstructions, /本次面试侧重点/);
assert.match(freeInstructions, /重点考察我在大模型应用项目上的深度/);
assert.match(freeInstructions, /自由提问进度：已记录 0 题/);
assert.match(freeInstructions, /硬上限 24 题/);
assert.doesNotMatch(freeInstructions, /设定 0 轮/);
assert.doesNotMatch(freeInstructions, /长期记忆/);
// v2 增补：自由提问核心覆盖方面 / 侧重点不能跳过基本盘 / 盘点方式 / 不重复主问题。
assert.match(freeInstructions, /核心覆盖方面/);
assert.match(freeInstructions, /自我介绍、项目深挖、岗位能力、行为面/);
assert.match(freeInstructions, /动机（为什么这个岗位 \/ 公司）、反问收尾/);
assert.match(freeInstructions, /不能跳过这些核心基本盘/);
assert.match(freeInstructions, /每个核心方面至少问到一次/);
assert.match(freeInstructions, /答不上来也算覆盖/);
assert.match(freeInstructions, /覆盖进度只靠当前对话与已落账的 interview_round_log 自行盘点，不新增字段/);
assert.match(freeInstructions, /不同主问题不要重复；想再回到同一话题，必须是更深的追问/);
assert.match(freeInstructions, /最近一题已经收束后，主动收束面试并调用 interview_submit_review/);
assert.match(
  String(freeTools.interview_round_log.description ?? ""),
  /覆盖进度靠对话与已落账记录自行盘点、不新增字段/,
  "自由提问落账工具描述说明覆盖进度盘点方式",
);

const freeLogResult = await freeTools.interview_round_log.execute(
  { question: "请先做个自我介绍", followUps: ["第一层", "第二层", "第三层", "第四层"], answer: "回答" },
  { toolCallId: "tf1", messages: [] },
);
assert.match(String(freeLogResult), /已记录第 1 题（自由提问/);
assert.equal(interviews.get(freeInterview.id).rounds.length, 1);
assert.equal(interviews.get(freeInterview.id).rounds[0].followUps.length, 4);

freeInstructions = runtime.buildInstructions(freeKey, null, "记忆");
assert.match(freeInstructions, /自由提问进度：已记录 1 题/);
assert.match(freeInstructions, /1\. 请先做个自我介绍/);

const freeReviewResult = await freeTools.interview_submit_review.execute(
  { score: 85, overall: "# 总评", roundNotes: ["第 1 题不错"] },
  { toolCallId: "tf2", messages: [] },
);
assert.match(String(freeReviewResult), /总评已保存/);
assert.equal(interviews.get(freeInterview.id).status, "finished");
assert.equal(interviews.get(freeInterview.id).rounds[0].note, "第 1 题不错");
const freeFinishedInstructions = runtime.buildInstructions(freeKey, null, "记忆");
assert.match(freeFinishedInstructions, /面试状态：已结束（总评 85\/100）/);

const missingInstructions = runtime.buildInstructions("interview:iv_gone00000000", null, "记忆");
assert.match(missingInstructions, /记录已经不存在/);

fs.rmSync(tmp, { recursive: true, force: true });
console.log(
  "interviews-store smoke OK（主简历基准 / 自由提问 / 侧重点 / 旧记录兼容 / 轮次幂等 / 24 题上限 / 总评收束 / 复活 / 0600 / 会话连带删除 / 只读工具面与按形式指令）",
);
process.exit(0);
