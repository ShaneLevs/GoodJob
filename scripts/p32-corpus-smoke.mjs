/**
 * P32 面试语料库后端冒烟（纯 Node + jiti，不启动 Electron，使用本地假模型）。
 * 用法：node scripts/p32-corpus-smoke.mjs
 *
 * 覆盖：CorpusStore 持久化 / 旧空间为空 / 工作空间隔离 / 手动 CRUD 与 CAS 建议、
 * 导入面试的 finished 校验 / 去重 / 零问答 / 失败与取消不写、TaskManager 优化选材上限、
 * 提示词约束、失败不写回、同卡去重与不同卡并行、删除卡片取消且不复活。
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
const { CorpusStore } = await jiti.import("../src/main/stores/corpus.ts");
const { workspacePaths, ensureWorkspaceDirs } = await jiti.import("../src/main/workspace/paths.ts");
const { TaskManager } = await jiti.import("../src/main/services/tasks.ts");
const { CompaniesStore } = await jiti.import("../src/main/stores/domain/companies.ts");
const { PipelineStore } = await jiti.import("../src/main/stores/domain/pipeline.ts");
const { JobsStore } = await jiti.import("../src/main/stores/domain/jobs.ts");
const { InterviewsStore } = await jiti.import("../src/main/stores/domain/interviews.ts");
const { ConversationsStore } = await jiti.import("../src/main/stores/conversations.ts");
const {
  buildCorpusImportPrompt,
  buildCorpusOptimizePrompt,
  describeSuggestionSource,
  extractCorpusTranscript,
  normalizeImportItems,
  sampleCorpusQuestions,
  selectOptimizeContext,
  CORPUS_MAX_JOBS,
  CORPUS_MAX_OTHER_ITEMS,
  CORPUS_DRAW_DEFAULT_COUNT,
  CORPUS_DRAW_MAX_COUNT,
} = await jiti.import("../src/main/services/corpus.ts");

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let passed = 0;
const check = (label, fn) => {
  fn();
  passed += 1;
  console.log("  ok " + label);
};
const runCheck = async (label, fn) => {
  await fn();
  passed += 1;
  console.log("  ok " + label);
};

const smokeHome = path.join(here, "..", ".tmp", "p32-corpus-smoke-home");
fs.rmSync(smokeHome, { recursive: true, force: true });
const paths = workspacePaths(smokeHome, "ws_p32corpusA");
ensureWorkspaceDirs(paths);
const pathsB = workspacePaths(smokeHome, "ws_p32corpusB");
ensureWorkspaceDirs(pathsB);
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

// ———————————————————————— 1. 存储：旧空间为空 / 隔离 / CRUD / 建议 CAS / 导入 ————————————————————————
console.log("1. CorpusStore 持久化、旧空间为空、工作空间隔离");
const store = new CorpusStore(paths);
check("旧工作空间没有 corpus.json 时为空，且初始读取不创建文件", () => {
  assert.equal(fs.existsSync(paths.corpus), false);
  assert.deepEqual(store.snapshot(), { items: [], importedInterviews: {} });
});
let itemA;
await runCheck("手动新增校验 question trim 必填、answer 可空并落盘", async () => {
  assert.throws(() => store.create({ question: "   ", answer: "x" }), /问题不能为空/);
  itemA = store.create({ question: "  请介绍一个你主导优化的项目  ", answer: "" });
  assert.equal(itemA.question, "请介绍一个你主导优化的项目");
  assert.equal(itemA.answer, "");
  assert.equal(itemA.source, "manual");
  assert.equal(itemA.sourceInterviewId, null);
  assert.equal(itemA.sourceJobId, null);
  assert.equal(itemA.suggestion, null);
  assert.ok(itemA.id.startsWith("ci_"));
  assert.ok(fs.existsSync(paths.corpus));
  const mode = fs.statSync(paths.corpus).mode & 0o777;
  assert.equal(mode, 0o600);
  assert.deepEqual(readJson(paths.corpus).items[0], itemA);
});
const itemB = store.create({ question: "你如何处理线上故障？", answer: "第一行\n第二行" });
check("批量新增 createMany：原子校验、保持传入顺序、source manual", () => {
  const before = store.list().length;
  assert.throws(
    () => store.createMany([{ question: "有效题", answer: "a" }, { question: "   ", answer: "b" }]),
    /第 2 条的问题不能为空/,
  );
  assert.equal(store.list().length, before, "批量校验失败时不写入半批数据");
  assert.throws(() => store.createMany([]), /至少需要一条问答/);
  const created = store.createMany([
    { question: "  批量题一  ", answer: "回答一" },
    { question: "批量题二", answer: "" },
  ]);
  assert.equal(created.length, 2);
  assert.equal(created[0].question, "批量题一");
  assert.equal(created[0].answer, "回答一");
  assert.equal(created[1].question, "批量题二");
  assert.equal(created[1].answer, "");
  assert.equal(created.every((item) => item.source === "manual" && item.sourceInterviewId === null), true);
  assert.ok(created[0].createdAt > created[1].createdAt, "前面的题目时间更新，界面新到旧显示保持传入顺序");
  assert.equal(store.list().length, before + 2);
  const raw = readJson(paths.corpus);
  assert.equal(raw.items.some((item) => item.question === "批量题一"), true);
  assert.equal(store.update(created[0].id, { question: "批量题一", answer: "回答一\n第二段" }).updatedAt >= created[0].updatedAt, true);
  store.remove(created[0].id);
  store.remove(created[1].id);
  assert.equal(store.list().length, before, "清理后恢复原数量，后续用例不受影响");
});
check("标签：trim / 忽略大小写去重、更新可增删、列表拷贝隔离", () => {
  const created = store.create({
    question: "带标签的问题",
    answer: "",
    tags: [" Java ", "java", "", "项目  经历"],
  });
  assert.deepEqual(created.tags, ["Java", "项目 经历"]);
  const updated = store.update(created.id, {
    question: created.question,
    answer: created.answer,
    tags: ["项目经历", "java", "行为题"],
  });
  assert.deepEqual(updated.tags, ["项目经历", "java", "行为题"]);
  const kept = store.update(created.id, { question: created.question, answer: created.answer });
  assert.deepEqual(kept.tags, ["项目经历", "java", "行为题"], "不传 tags 时保留原标签");
  const listed = store.list().find((entry) => entry.id === created.id);
  listed.tags.push("改动副本");
  assert.deepEqual(store.get(created.id).tags, ["项目经历", "java", "行为题"]);
  const raw = readJson(paths.corpus).items.find((entry) => entry.id === created.id);
  assert.deepEqual(raw.tags, ["项目经历", "java", "行为题"]);
  store.remove(created.id);
  assert.equal(store.list().length, 2);
});
check("更新只改 question / answer / updatedAt，createdAt 与 id 不变", async () => {
  const before = store.list().length;
  assert.throws(() => store.update("ci_missing", { question: "x", answer: "" }), /不存在或已被删除/);
  assert.throws(() => store.update(itemA.id, { question: "  ", answer: "" }), /问题不能为空/);
  const next = store.update(itemA.id, { question: "新的问题", answer: "回答一\n\n回答二" });
  assert.equal(next.id, itemA.id);
  assert.equal(next.question, "新的问题");
  assert.equal(next.answer, "回答一\n\n回答二");
  assert.equal(next.createdAt, itemA.createdAt);
  assert.equal(next.source, "manual");
  assert.equal(store.list().length, before);
  assert.equal(store.get(itemB.id).answer, "第一行\n第二行");
});
await runCheck("不同工作空间隔离、useWorkspace 切回后重载各自数据", async () => {
  const storeB = new CorpusStore(pathsB);
  assert.deepEqual(storeB.snapshot(), { items: [], importedInterviews: {} });
  const bItem = storeB.create({ question: "B 空间的问题", answer: "B 回答" });
  assert.equal(storeB.list().length, 1);
  assert.equal(store.list().length, 2);
  assert.equal(store.get(bItem.id), null);
  store.useWorkspace(pathsB);
  assert.equal(store.list().length, 1);
  assert.equal(store.get(bItem.id).question, "B 空间的问题");
  store.useWorkspace(paths);
  assert.equal(store.list().length, 2);
  assert.equal(store.get(bItem.id), null);
  assert.equal(store.get(itemA.id).question, "新的问题");
  fs.rmSync(pathsB.dir, { recursive: true, force: true });
  assert.equal(fs.existsSync(pathsB.corpus), false);
});
check("setSuggestion 只写待确认建议、不改 answer 与 updatedAt；忽略只清建议", async () => {
  const before = store.get(itemA.id);
  const suggestion = store.newSuggestion({
    text: "建议正文",
    generatedAt: "2026-12-17T00:00:00.000Z",
    taskId: "task_smoke",
    source: { resumeUsed: true, jobIds: ["job_1"], jobTitles: ["前端工程师"], otherCount: 2 },
  });
  const withSuggestion = store.setSuggestion(itemA.id, suggestion);
  assert.equal(withSuggestion.answer, before.answer);
  assert.equal(withSuggestion.updatedAt, before.updatedAt);
  assert.equal(withSuggestion.suggestion.id, suggestion.id);
  assert.deepEqual(withSuggestion.suggestion.source, suggestion.source);
  assert.throws(
    () => store.setSuggestion(itemA.id, { ...suggestion, id: "cgs_other" }),
    /待确认的优化建议/,
  );
  const discarded = store.discardSuggestion(itemA.id);
  assert.equal(discarded.suggestion, null);
  assert.equal(discarded.answer, before.answer);
  assert.equal(discarded.question, before.question);
  // 刷新后仍一致（真正落盘）。
  const reopened = new CorpusStore(paths);
  assert.equal(reopened.get(itemA.id).suggestion, null);
  assert.equal(reopened.get(itemA.id).answer, before.answer);
});
check("覆盖回答核对建议 id：错 id / 空正文 / 无建议拒绝，成功只改 answer 并清建议", async () => {
  const suggestion = store.newSuggestion({
    text: "第一版建议",
    generatedAt: "2026-12-17T01:00:00.000Z",
    taskId: "task_smoke2",
    source: { resumeUsed: true, jobIds: [], jobTitles: [], otherCount: 0 },
  });
  store.setSuggestion(itemA.id, suggestion);
  const snapshotBefore = store.snapshot();
  const current = store.get(itemA.id);
  assert.throws(
    () => store.overwriteSuggestion(itemA.id, { suggestionId: "cgs_stale", text: "不应写入" }),
    /已经过期/,
  );
  assert.throws(
    () => store.overwriteSuggestion(itemA.id, { suggestionId: suggestion.id, text: "   " }),
    /不能为空/,
  );
  assert.equal(store.get(itemA.id).answer, current.answer);
  assert.equal(store.get(itemA.id).suggestion.id, suggestion.id);
  assert.throws(
    () => store.overwriteSuggestion(itemB.id, { suggestionId: suggestion.id, text: "无建议" }),
    /不存在了/,
  );
  const updated = store.overwriteSuggestion(itemA.id, {
    suggestionId: suggestion.id,
    text: "  编辑后的新回答\n第二段  ",
  });
  assert.equal(updated.answer, "编辑后的新回答\n第二段");
  assert.equal(updated.suggestion, null);
  assert.equal(updated.question, current.question);
  assert.equal(updated.source, current.source);
  assert.equal(updated.sourceInterviewId, current.sourceInterviewId);
  assert.equal(updated.sourceJobId, current.sourceJobId);
  assert.equal(updated.createdAt, current.createdAt);
  assert.notEqual(updated.updatedAt, current.updatedAt);
  assert.equal(store.list().length, 2);
  assert.deepEqual(store.get(itemB.id), snapshotBefore.items.find((entry) => entry.id === itemB.id));
  assert.throws(
    () => store.overwriteSuggestion(itemA.id, { suggestionId: suggestion.id, text: "再次覆盖" }),
    /不存在了/,
  );
  assert.equal(store.get(itemA.id).answer, "编辑后的新回答\n第二段");
});
check("导入面试：一次性写卡与 importedInterviews，树顺序保持、重复整理和删卡后都不能再导入", async () => {
  assert.throws(() => store.importInterview("iv_zero", [], "job_x"), /没有整理出有效/);
  const cards = store.importInterview(
    "iv_smoke_import1",
    [
      { question: "问题一", answer: "回答一" },
      { question: "问题二", answer: "回答二" },
      { question: "  ", answer: "无效" },
      { question: "无回答", answer: "   " },
    ],
    "job_source01",
  );
  assert.equal(cards.length, 2);
  assert.equal(cards[0].source, "interview");
  assert.equal(cards[0].sourceInterviewId, "iv_smoke_import1");
  assert.equal(cards[0].sourceJobId, "job_source01");
  assert.equal(cards[0].suggestion, null);
  assert.equal(store.isInterviewImported("iv_smoke_import1"), true);
  assert.deepEqual(store.importedOf("iv_smoke_import1").count, 2);
  const snap = store.snapshot();
  assert.equal(snap.items[0].question, "问题一", "导入后第一题按 createdAt 新到旧排在最前");
  assert.equal(snap.items[1].question, "问题二");
  assert.equal(snap.importedInterviews.iv_smoke_import1.count, 2);
  assert.throws(
    () => store.importInterview("iv_smoke_import1", [{ question: "x", answer: "y" }], null),
    /已经整理过了/,
  );
  store.remove(cards[0].id);
  store.remove(cards[1].id);
  assert.equal(store.isInterviewImported("iv_smoke_import1"), true);
  assert.throws(
    () => store.importInterview("iv_smoke_import1", [{ question: "x", answer: "y" }], null),
    /已经整理过了/,
  );
  assert.equal(store.list().some((entry) => entry.sourceInterviewId === "iv_smoke_import1"), false);
});
check("导入面试跳过语料库已有问题与同批重复问题；全部重复也记录 importedInterviews", () => {
  const beforeCount = store.list().length;
  const cards = store.importInterview(
    "iv_smoke_dup_import",
    [
      { question: "  你如何处理线上故障？ ", answer: "重复题不该写入" },
      { question: "全新的导入问题", answer: "回答" },
      { question: " 全新的导入问题 ", answer: "同批重复也不该写入" },
    ],
    null,
  );
  assert.equal(cards.length, 1);
  assert.equal(cards[0].question, "全新的导入问题");
  assert.equal(store.list().length, beforeCount + 1);
  assert.equal(store.importedOf("iv_smoke_dup_import").count, 1);
  const beforeAllDup = store.snapshot();
  const none = store.importInterview(
    "iv_smoke_all_dup",
    [
      { question: "你如何处理线上故障？", answer: "重复一" },
      { question: "全新的导入问题", answer: "重复二" },
    ],
    null,
  );
  assert.equal(none.length, 0);
  assert.equal(store.list().length, beforeAllDup.items.length);
  assert.equal(store.importedOf("iv_smoke_all_dup").count, 0);
  assert.equal(store.isInterviewImported("iv_smoke_all_dup"), true);
  // 模型判定语义重复（表述不同）的条目也不写入。
  const semantic = store.importInterview(
    "iv_smoke_semantic_dup",
    [
      { question: "说说线上出故障时你一般怎么处理？", answer: "换个问法", duplicate: true },
      { question: "语义重复里的新问题", answer: "回答" },
    ],
    null,
  );
  assert.equal(semantic.length, 1);
  assert.equal(semantic[0].question, "语义重复里的新问题");
  assert.equal(store.importedOf("iv_smoke_semantic_dup").count, 1);
  store.remove(semantic[0].id);
  store.remove(cards[0].id);
});
check("revive：坏字段被清洗、旧文件无 importedInterviews 时按空；删除卡片只删卡片", async () => {
  const raw = readJson(paths.corpus);
  raw.items[0] = { ...raw.items[0], suggestion: { id: "cgs_bad", text: "  " } };
  raw.importedInterviews = { ...raw.importedInterviews, broken: { count: "x" } };
  fs.writeFileSync(paths.corpus, JSON.stringify(raw, null, 2) + "\n", { mode: 0o600 });
  const revived = new CorpusStore(paths);
  assert.equal(revived.get(itemA.id).suggestion, null);
  assert.equal(revived.importedOf("broken").count, 0);
  const count = revived.list().length;
  revived.remove(itemA.id);
  assert.equal(revived.list().length, count - 1);
  assert.equal(revived.isInterviewImported("iv_smoke_import1"), true);
  assert.ok(revived.list().length >= 1);
  assert.equal(revived.get(itemA.id), null);
  assert.ok(revived.get(itemB.id) !== null);
});

// ———————————————————————— 2. 纯函数与提示词 ————————————————————————
console.log("2. 整理 / 优化纯函数与提示词约束");
check("extractCorpusTranscript 只取对话正文，过滤系统控制、工具调用与语音状态", () => {
  const turns = extractCorpusTranscript([
    { id: "1", role: "user", parts: [{ type: "text", text: "（面试开始）请读取材料。" }] },
    {
      id: "2",
      role: "assistant",
      parts: [
        { type: "tool-call", toolName: "resume_read", input: {} },
        { type: "text", text: "请介绍一个你主导的性能优化项目。" },
      ],
    },
    {
      id: "3",
      role: "user",
      parts: [
        { type: "data-voice", data: { state: "listening" } },
        { type: "text", text: "我主导过搜索首屏优化，从 2 秒降到 800 毫秒。" },
      ],
    },
    { id: "4", role: "user", parts: [{ type: "text", text: "（我选择提前结束）请收束。" }] },
    { id: "5", role: "assistant", parts: [{ type: "tool-result", output: "secret" }] },
    { id: "6", role: "assistant", parts: [{ type: "text", text: "追问：具体怎么做的？" }] },
    { id: "7", role: "user", parts: [{ type: "text", text: "不会。" }] },
  ]);
  assert.deepEqual(turns, [
    { role: "interviewer", text: "请介绍一个你主导的性能优化项目。" },
    { role: "candidate", text: "我主导过搜索首屏优化，从 2 秒降到 800 毫秒。" },
    { role: "interviewer", text: "追问：具体怎么做的？" },
    { role: "candidate", text: "不会。" },
  ]);
  assert.deepEqual(normalizeImportItems([{ question: " q ", answer: " a " }, { question: "", answer: "x" }, { question: "x", answer: "  " }]), [{ question: "q", answer: "a" }]);
  assert.deepEqual(
    normalizeImportItems([
      { question: "换个问法的问题", answer: "回答", duplicateOf: " 已有问题 " },
      { question: "新问题", answer: "回答", duplicateOf: "   " },
    ]),
    [
      { question: "换个问法的问题", answer: "回答", duplicate: true },
      { question: "新问题", answer: "回答" },
    ],
  );
});
check("sampleCorpusQuestions：随机不放回、默认 / 上下限、exclude 归一匹配且不改原数组", async () => {
  const make = (id, question) => ({
    id: `ci_${id}`,
    question,
    answer: `answer ${id}`,
    source: "manual",
    sourceInterviewId: null,
    sourceJobId: null,
    suggestion: null,
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
  });
  const items = ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L"].map((letter) =>
    make(letter, `问题 ${letter}`),
  );
  const originalOrder = items.map((item) => item.id);
  const picked = sampleCorpusQuestions(items, { count: 3 }, () => 0.37);
  assert.equal(picked.length, 3);
  assert.equal(new Set(picked.map((item) => item.id)).size, 3, "不放回、无重复");
  assert.equal(picked.every((item) => items.includes(item)), true);
  assert.deepEqual(items.map((item) => item.id), originalOrder, "不改动传入数组的顺序");
  assert.equal(sampleCorpusQuestions(items).length, CORPUS_DRAW_DEFAULT_COUNT);
  assert.equal(sampleCorpusQuestions(items, { count: 99 }).length, CORPUS_DRAW_MAX_COUNT);
  assert.equal(sampleCorpusQuestions(items, { count: 0 }).length, 1, "count 下界钳到 1");
  const excluded = sampleCorpusQuestions(items, {
    count: 10,
    exclude: [" 问题 A ", "问题   B", "", "不存在的题"],
  });
  assert.equal(excluded.length, 10);
  assert.equal(excluded.some((item) => item.id === "ci_A" || item.id === "ci_B"), false);
  assert.equal(sampleCorpusQuestions(items, { exclude: items.map((item) => item.question) }).length, 0);
  assert.deepEqual(sampleCorpusQuestions([], { count: 3 }), []);
});
check("整理提示词：原文最高权威、rounds 仅对齐、过滤规则与结构", async () => {
  const fakeInterview = {
    id: "iv_x",
    jobId: "job_x",
    resumeRef: "main/resume.md",
    config: { mode: "text", focus: "性能优化" },
    rounds: [{ no: 1, question: "主问题", followUps: ["追问一"], answer: "结构化摘要" }],
    review: null,
    reviewStatus: "idle",
    reviewError: null,
    status: "finished",
    createdAt: "2026-12-17T00:00:00.000Z",
    finishedAt: "2026-12-17T00:10:00.000Z",
  };
  const prompt = buildCorpusImportPrompt({
    interview: fakeInterview,
    job: { id: "job_x", title: "前端工程师", jd: "负责性能优化" },
    transcript: [
      { role: "interviewer", text: "请介绍一个项目" },
      { role: "candidate", text: "我做了首屏优化，2s 降到 800ms。" },
    ],
    fallbackFromRounds: "",
    existingQuestions: ["请介绍一个你主导优化的项目", "你如何处理线上故障？"],
  });
  assert.match(prompt, /只用于对齐题号与题目/);
  assert.match(prompt, /语料库已有问题（语义去重参考/);
  assert.match(prompt, /1\. 请介绍一个你主导优化的项目/);
  assert.match(prompt, /核心意思 \/ 考察意图与某条已有问题相同/);
  assert.match(prompt, /duplicateOf/);
  assert.match(prompt, /回答的最高权威/);
  assert.match(prompt, /每一条追问/);
  assert.match(prompt, /保持实际提问顺序/);
  assert.match(prompt, /面试官点评|点评/);
  assert.match(prompt, /系统控制消息/);
  assert.match(prompt, /语音状态/);
  assert.match(prompt, /开场寒暄/);
  assert.match(prompt, /候选人向面试官/);
  assert.match(prompt, /不会.*不清楚/);
  assert.match(prompt, /不要补写|不要编造|不编造/);
  assert.match(prompt, /我做了首屏优化，2s 降到 800ms/);
  assert.match(prompt, /"items"/);
  assert.doesNotMatch(prompt, /undefined/);
  assert.ok(!prompt.includes("fallbackFromRounds"));
});
check("selectOptimizeContext：来源岗位优先、最多 5 个有 JD 岗位、最多 30 条其它语料且排除当前", async () => {
  const jobs = [];
  for (let i = 1; i <= 7; i += 1) {
    jobs.push({
      id: `job_jd_${String(i).padStart(2, "0")}`,
      title: `岗位JD${i}`,
      jd: `这里是很长的 JD ${i} `.repeat(5),
      updatedAt: `2026-12-17T0${i}:00:00.000Z`,
      createdAt: `2026-12-17T00:00:00.000Z`,
    });
  }
  jobs.push({ id: "job_nojd", title: "无JD隐藏岗位", jd: "   ", updatedAt: "2026-12-17T09:00:00.000Z" });
  const item = {
    id: "ci_current",
    question: "当前的问题？",
    answer: "当前回答",
    source: "interview",
    sourceInterviewId: "iv_1",
    sourceJobId: "job_jd_01",
    suggestion: null,
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
  };
  const items = [item];
  for (let i = 1; i <= 35; i += 1) {
    items.push({
      id: `ci_other_${String(i).padStart(2, "0")}`,
      question: `其它问题 ${i}？`,
      answer: `其它回答 ${i}`.repeat(i === 1 ? 400 : 2),
      source: "manual",
      sourceInterviewId: null,
      sourceJobId: null,
      suggestion: null,
      createdAt: "2026-12-16T00:00:00.000Z",
      updatedAt: `2026-12-17T00:${String(i).padStart(2, "0")}:00.000Z`,
    });
  }
  const ctx = selectOptimizeContext({ item, jobs, items, resumeText: "主简历全文：五年经验" });
  assert.equal(ctx.jobContexts.length, CORPUS_MAX_JOBS);
  assert.equal(ctx.jobContexts[0].jobId, "job_jd_01", "来源岗位优先排第一个");
  assert.equal(ctx.jobContexts.some((job) => job.jobId === "job_nojd"), false);
  assert.equal(ctx.otherContexts.length, CORPUS_MAX_OTHER_ITEMS);
  assert.equal(ctx.otherContexts.some((entry) => entry.id === item.id), false);
  assert.equal(ctx.otherContexts[0].id, "ci_other_35", "按 updatedAt 新到旧");
  const oldest = ctx.otherContexts.find((entry) => entry.id === "ci_other_01");
  assert.equal(oldest, undefined, "较旧的条目被 30 条上限挤出");
  assert.equal(ctx.summary.resumeUsed, true);
  assert.deepEqual(ctx.summary.jobIds, ctx.jobContexts.map((job) => job.jobId));
  assert.deepEqual(ctx.summary.jobTitles, ctx.jobContexts.map((job) => job.title));
  assert.equal(ctx.summary.otherCount, 30);
  // 长文本 / 长 JD 截断并写明省略；无 JD 时为空且不报错。
  const longJobs = [{ ...jobs[0], jd: "很长的JD".repeat(1200) }];
  const longItems = [{ ...items[2], answer: "长回答".repeat(800) }];
  const truncated = selectOptimizeContext({ item, jobs: longJobs, items: [item, ...longItems], resumeText: "简历" });
  assert.equal(truncated.jobContexts[0].truncated, true);
  assert.match(truncated.jobContexts[0].jd, /已省略/);
  assert.equal(truncated.otherContexts[0].truncated, true);
  assert.match(truncated.otherContexts[0].answer, /已省略/);
  const noJd = selectOptimizeContext({ item, jobs: [{ ...jobs[0], jd: " " }], items: [item], resumeText: "简历" });
  assert.deepEqual(noJd.jobContexts, []);
  assert.deepEqual(noJd.summary.jobIds, []);
  assert.equal(noJd.summary.otherCount, 0);
  assert.deepEqual(describeSuggestionSource(noJd.summary), [
    "参考了主简历全文",
    "未参考岗位 JD（工作空间当前没有带 JD 的岗位）",
    "参考了 0 条其它语料问答",
  ]);
});
check("优化提示词：当前问答 / 主简历 / JD / 其它语料、禁营销词与严格事实边界", async () => {
  const item = {
    id: "ci_prompt",
    question: "说说你做过最有挑战的项目",
    answer: "",
    source: "manual",
    sourceInterviewId: null,
    sourceJobId: null,
    suggestion: null,
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
  };
  const prompt = buildCorpusOptimizePrompt({
    item,
    resumeText: "主简历：在星野科技把搜索首屏从 2s 优化到 800ms",
    jobContexts: [
      { jobId: "job_a", title: "高级前端", jd: "负责支付平台性能优化", truncated: false },
      { jobId: "job_b", title: "前端专家", jd: "负责 React 架构", truncated: false },
    ],
    otherContexts: [
      { id: "ci_other", question: "你怎么做 Code Review？", answer: "先看风险再看可维护性。", truncated: false },
    ],
  });
  assert.match(prompt, /当前没有回答，请起草/);
  assert.match(prompt, /说说你做过最有挑战的项目/);
  assert.match(prompt, /星野科技把搜索首屏从 2s 优化到 800ms/);
  assert.match(prompt, /高级前端/);
  assert.match(prompt, /job_b/);
  assert.match(prompt, /其它语料 1/);
  assert.match(prompt, /你先看风险|先看风险再看可维护性/);
  assert.match(prompt, /第一人称面试口述回答/);
  assert.match(prompt, /先给结论或亮点/);
  assert.match(prompt, /不写成长篇求职信/);
  assert.match(prompt, /赋能、闭环、抓手、组合拳/);
  assert.match(prompt, /严格只使用主简历或当前回答里真实出现过/);
  assert.match(prompt, /不得编造、不得夸大/);
  assert.match(prompt, /不得搬用其它卡片里的经历、数字、答案事实/);
  assert.match(prompt, /不要生成新问题、评分、建议清单/);
  assert.match(prompt, /"answer"/);
  const noJd = buildCorpusOptimizePrompt({ item, resumeText: "简历", jobContexts: [], otherContexts: [] });
  assert.match(noJd, /没有可参考的岗位 JD/);
  assert.doesNotMatch(noJd, /undefined/);
  assert.doesNotMatch(noJd, /【用户的优化方向与要求/, "未填写优化方向时不注入该段");
  const withDirection = buildCorpusOptimizePrompt({
    item,
    resumeText: "简历",
    jobContexts: [],
    otherContexts: [],
    direction: "  控制在 60 秒内说完，突出性能优化成果，语气平实  ",
  });
  assert.match(withDirection, /【用户的优化方向与要求/);
  assert.match(withDirection, /控制在 60 秒内说完，突出性能优化成果，语气平实/);
});

// ———————————————————————— 3. TaskManager 集成（本地假模型） ————————————————————————
console.log("3. TaskManager：整理面试 / 优化回答（假模型）");
const companies = new CompaniesStore(paths);
const pipeline = new PipelineStore(paths);
const jobs = new JobsStore(paths, companies, pipeline);
const conversations = new ConversationsStore(paths);
const interviewJob = jobs.create({ title: "高级前端工程师", jd: "负责支付平台前端性能优化，React + TypeScript。" });
const jobNoJd = jobs.create({ title: "无JD隐藏岗位", jd: "" });
let resumeText = "# 主简历\n\n- 5 年前端经验，在星野科技把搜索首屏从 2s 优化到 800ms。\n- 主导过 3 个 B 端系统。";
const resumes = {
  read: ({ kind }) => (kind === "main" && resumeText.trim() !== "" ? { content: resumeText } : null),
  readBaseline: () => (resumeText.trim() !== "" ? { content: resumeText, version: null } : null),
  readTailored: () => null,
};
const interviews = new InterviewsStore(paths, jobs, resumes, () => {});

const behavior = {
  import: { mode: "ok", response: { items: [] } },
  optimize: { mode: "ok", response: { answer: "默认优化正文" } },
};
const calls = [];
const pending = [];
const prompts = { import: [], optimize: [] };
function sendContent(res, content) {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
  res.end(
    JSON.stringify({
      id: "chatcmpl-p32-" + Date.now(),
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: "p32-corpus-model",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
    }),
  );
}
function promptText(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role !== "user") continue;
    const content = messages[i].content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content.map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : "")).join("\n");
    }
  }
  return "";
}
function kindOf(prompt) {
  if (prompt.includes("你是面试语料整理助手")) return "import";
  if (prompt.includes("你是面试回答优化助手")) return "optimize";
  return "unknown";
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
    const prompt = promptText(body);
    const kind = kindOf(prompt);
    calls.push(kind);
    prompts[kind]?.push(prompt);
    const mode = behavior[kind]?.mode ?? "fail";
    if (mode === "hold") {
      pending.push({ kind, res });
      return;
    }
    if (mode === "fail") {
      if (res.writableEnded || res.destroyed) return;
      res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: { message: "模拟模型调用失败", type: "invalid_request_error" } }));
      return;
    }
    if (mode === "empty") {
      sendContent(res, "");
      return;
    }
    const response = behavior[kind]?.response;
    sendContent(res, JSON.stringify(response ?? (kind === "import" ? { items: [] } : { answer: "" })));
  });
});
await new Promise((resolve) => modelServer.listen(0, "127.0.0.1", resolve));
const modelPort = modelServer.address().port;
const resolvedModel = {
  providerId: "mock",
  providerName: "Mock",
  protocol: "openai-chat",
  baseURL: "http://127.0.0.1:" + modelPort + "/v1",
  apiKey: "test-key",
  missingApiKey: false,
  modelId: "p32-corpus-model",
  modelName: "P32 Corpus Model",
  contextWindow: 128000,
  maxOutputTokens: 8192,
  reasoning: false,
  vision: false,
  compactionThreshold: 50,
};
let modelBroken = false;
const models = {
  async resolveSubagentChain() {
    if (modelBroken) throw new Error("还没有配置模型，先去设置里配一个再试。");
    return [resolvedModel];
  },
};
const taskEvents = [];
const manager = new TaskManager({
  workspaceId: paths.id,
  models,
  jobs,
  companies,
  jobSearch: { get: () => ({}) },
  resumes,
  interviews,
  conversations,
  corpus: store,
  emit: (event) => taskEvents.push({ type: event.type, task: { ...event.task } }),
});
async function finishTask(task) {
  const deadline = Date.now() + 15000;
  while (task.status === "running" && Date.now() < deadline) await sleep(20);
  if (task.status === "running") throw new Error("task timeout: " + task.type);
  return task;
}
async function waitPending(kind, count = 1) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const n = pending.filter((entry) => entry.kind === kind).length;
    if (n >= count) return;
    await sleep(20);
  }
  throw new Error("wait pending timeout: " + kind);
}
function releasePending(kind, content) {
  const index = pending.findIndex((entry) => entry.kind === kind);
  if (index < 0) throw new Error("no pending " + kind);
  const [entry] = pending.splice(index, 1);
  sendContent(entry.res, content === undefined ? JSON.stringify(behavior[kind].response ?? {}) : content);
}
function releasePendingFail(kind) {
  const index = pending.findIndex((entry) => entry.kind === kind);
  if (index < 0) throw new Error("no pending " + kind);
  const [entry] = pending.splice(index, 1);
  if (entry.res.writableEnded || entry.res.destroyed) return;
  entry.res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
  entry.res.end(JSON.stringify({ error: { message: "模拟模型调用失败", type: "invalid_request_error" } }));
}
const progressOf = (task) =>
  taskEvents
    .filter((event) => event.task.id === task.id)
    .map((event) => event.task.progress)
    .filter((value) => value !== null);

// 准备：进行中的面试、已结束但无原文的面试、已结束带原文的主面试。
const runningInterview = interviews.create({ jobId: interviewJob.id, mode: "text" });
const fallbackInterview = interviews.create({ jobId: interviewJob.id, mode: "text" });
interviews.logRound(fallbackInterview.id, { question: "S 级故障那次你是怎么排查的？", answer: "先止损再定位，15 分钟内恢复。" });
interviews.finish(fallbackInterview.id);
const mainInterview = interviews.create({ jobId: interviewJob.id, mode: "text" });
interviews.logRound(mainInterview.id, {
  question: "请介绍一个你主导的性能优化项目。",
  followUps: ["首屏指标是怎么测的？"],
  answer: "主问题摘要：搜索首屏从 2s 降到 800ms。",
});
interviews.finish(mainInterview.id);
conversations.updateMessages(`interview:${mainInterview.id}`, [
  { id: "m1", role: "user", parts: [{ type: "text", text: "（面试开始）请读取岗位与简历。" }] },
  {
    id: "m2",
    role: "assistant",
    parts: [
      { type: "tool-call", toolName: "resume_read", input: { id: "main" } },
      { type: "text", text: "请介绍一个你主导的性能优化项目。" },
    ],
  },
  {
    id: "m3",
    role: "user",
    parts: [
      { type: "data-voice", data: { state: "listening" } },
      { type: "text", text: "我主导了搜索首屏优化，把加载从 2 秒降到 800 毫秒，主要是做了 SSR 和缓存。" },
    ],
  },
  { id: "m4", role: "assistant", parts: [{ type: "text", text: "首屏指标是怎么测的？" }] },
  { id: "m5", role: "user", parts: [{ type: "text", text: "用 Lighthouse 和线上真实用户监控，取样一周。" }] },
  { id: "m6", role: "assistant", parts: [{ type: "text", text: "追问：如果缓存失效怎么办？" }] },
  { id: "m7", role: "user", parts: [{ type: "text", text: "不会，这块我没接触过。" }] },
  { id: "m8", role: "user", parts: [{ type: "text", text: "（我选择提前结束）请立即收束。" }] },
]);

const beforeImportSnapshot = store.snapshot();
const beforeImportCalls = calls.length;

await runCheck("导入校验：面试不存在 / 未结束 / 未配置模型都在消耗模型前拒绝", async () => {
  await assert.rejects(() => manager.run("corpus-import-interview", "iv_missing"), /面试不存在或已被删除/);
  await assert.rejects(
    () => manager.run("corpus-import-interview", runningInterview.id),
    /还没结束/,
  );
  modelBroken = true;
  try {
    await assert.rejects(
      () => manager.run("corpus-import-interview", mainInterview.id),
      /还没有配置模型|还没有可用的模型/,
    );
  } finally {
    modelBroken = false;
  }
  assert.equal(calls.length, beforeImportCalls, "校验失败不调用模型");
  assert.deepEqual(store.snapshot(), beforeImportSnapshot);
});
await runCheck("导入失败 / 空结果 / 零有效问答 / 取消都不写任何卡片、不改 importedInterviews", async () => {
  behavior.import = { mode: "fail", response: null };
  let task = await finishTask(await manager.run("corpus-import-interview", mainInterview.id));
  assert.equal(task.status, "failed");
  assert.match(task.error ?? "", /整理失败/);
  assert.deepEqual(store.snapshot(), beforeImportSnapshot);
  behavior.import = { mode: "ok", response: { items: [] } };
  task = await finishTask(await manager.run("corpus-import-interview", mainInterview.id));
  assert.equal(task.status, "failed");
  assert.match(task.error ?? "", /没有整理出有效的问答/);
  assert.deepEqual(store.snapshot(), beforeImportSnapshot);
  behavior.import = {
    mode: "ok",
    response: { items: [{ question: "  ", answer: "有答案" }, { question: "有问题", answer: "   " }] },
  };
  task = await finishTask(await manager.run("corpus-import-interview", mainInterview.id));
  assert.equal(task.status, "failed");
  assert.match(task.error ?? "", /没有整理出有效的问答/);
  assert.deepEqual(store.snapshot(), beforeImportSnapshot);
  behavior.import = { mode: "hold", response: { items: [{ question: "取消不该写", answer: "不该写" }] } };
  task = await manager.run("corpus-import-interview", mainInterview.id);
  await waitPending("import");
  manager.cancelForTarget(mainInterview.id);
  const canceled = await finishTask(task);
  assert.equal(canceled.status, "failed");
  assert.match(canceled.error ?? "", /已取消/);
  releasePending("import");
  await sleep(80);
  assert.deepEqual(store.snapshot(), beforeImportSnapshot);
});
let importedCards = [];
let mainImportTask;
await runCheck("导入成功：原文为最高权威、一次写入全部卡片、进度与摘要准确、追问独立成卡", async () => {
  prompts.import.length = 0;
  behavior.import = {
    mode: "hold",
    response: {
      items: [
        {
          question: "请介绍一个你主导的性能优化项目。",
          answer: "我主导了搜索首屏优化，把加载从 2 秒降到 800 毫秒，主要做了 SSR 和缓存。",
        },
        { question: "首屏指标是怎么测的？", answer: "用 Lighthouse 和线上真实用户监控，取样一周。" },
        { question: "追问：如果缓存失效怎么办？", answer: "不会，这块我没接触过。" },
      ],
    },
  };
  const started = await manager.run("corpus-import-interview", mainInterview.id);
  await waitPending("import");
  // 运行中重复发起要拒绝。
  await assert.rejects(
    () => manager.run("corpus-import-interview", mainInterview.id),
    /这个任务已经在运行中了/,
  );
  releasePending("import");
  mainImportTask = await finishTask(started);
  assert.equal(mainImportTask.status, "done");
  assert.equal(mainImportTask.result, "已整理 3 题到面试语料库。到左栏「面试语料库」查看。");
  const progress = progressOf(mainImportTask);
  for (const step of ["正在读取本场面试…", "正在整理问题与回答…", "正在写入面试语料库…"]) {
    assert.ok(progress.includes(step), `进度应包含 ${step}`);
  }
  const prompt = prompts.import.at(-1) ?? "";
  assert.match(prompt, /回答的最高权威/);
  assert.match(prompt, /我主导了搜索首屏优化，把加载从 2 秒降到 800 毫秒/);
  assert.match(prompt, /用 Lighthouse 和线上真实用户监控，取样一周/);
  assert.match(prompt, /不会，这块我没接触过/);
  assert.match(prompt, /追问：如果缓存失效怎么办/);
  assert.match(prompt, /主问题摘要：搜索首屏从 2s 降到 800ms/, "rounds 仅作对齐材料也进入提示词");
  assert.ok(!prompt.includes("（面试开始）请读取岗位与简历"), "系统开场指令不进入原文");
  assert.ok(!prompt.includes("（我选择提前结束）请立即收束"), "系统收束指令不进入原文");
  assert.ok(!prompt.includes("resume_read"), "工具调用不进入原文");
  const snap = store.snapshot();
  importedCards = snap.items.filter((entry) => entry.sourceInterviewId === mainInterview.id);
  assert.equal(importedCards.length, 3);
  assert.equal(snap.importedInterviews[mainInterview.id].count, 3);
  assert.equal(store.list().length, beforeImportSnapshot.items.length + 3);
  for (const card of importedCards) {
    assert.equal(card.source, "interview");
    assert.equal(card.sourceJobId, interviewJob.id);
    assert.equal(card.suggestion, null);
    assert.ok(card.question.length > 0 && card.answer.length > 0);
  }
  assert.equal(new Set(importedCards.map((card) => card.id)).size, 3);
  // 题序：snapshot 按 createdAt 新到旧，第一条主问题排最前，其次两条追问。
  const ordered = snap.items.filter((entry) => entry.sourceInterviewId === mainInterview.id).map((entry) => entry.question);
  assert.deepEqual(ordered, [
    "请介绍一个你主导的性能优化项目。",
    "首屏指标是怎么测的？",
    "追问：如果缓存失效怎么办？",
  ]);
});
await runCheck("导入任务遇到已存在问题只写新题并报告跳过数量", async () => {
  const dupInterview = interviews.create({ jobId: interviewJob.id, mode: "text" });
  interviews.finish(dupInterview.id);
  conversations.updateMessages(`interview:${dupInterview.id}`, [
    { id: "d1", role: "assistant", parts: [{ type: "text", text: "请介绍一个你主导的性能优化项目。" }] },
    { id: "d2", role: "user", parts: [{ type: "text", text: "回答。" }] },
  ]);
  behavior.import = {
    mode: "ok",
    response: {
      items: [
        {
          question: "请介绍一个你主导的性能优化项目。",
          answer: "这条问题语料库里已经有了。",
        },
        { question: "这场面试里的新问题？", answer: "新回答。" },
      ],
    },
  };
  const before = store.list().length;
  const task = await finishTask(await manager.run("corpus-import-interview", dupInterview.id));
  assert.equal(task.status, "done");
  assert.equal(task.result, "已整理 1 题到面试语料库（跳过 1 题已存在的问题）。到左栏「面试语料库」查看。");
  assert.equal(store.list().length, before + 1);
  assert.equal(store.importedOf(dupInterview.id).count, 1);
  const only = store.list().find((entry) => entry.sourceInterviewId === dupInterview.id);
  assert.equal(only.question, "这场面试里的新问题？");
});
await runCheck("导入任务全部重复时不新增卡片但仍标记整理过", async () => {
  const dupInterview2 = interviews.create({ jobId: interviewJob.id, mode: "text" });
  interviews.finish(dupInterview2.id);
  conversations.updateMessages(`interview:${dupInterview2.id}`, [
    { id: "e1", role: "assistant", parts: [{ type: "text", text: "请介绍一个你主导的性能优化项目。" }] },
    { id: "e2", role: "user", parts: [{ type: "text", text: "回答。" }] },
  ]);
  behavior.import = {
    mode: "ok",
    response: {
      items: [
        {
          question: "请介绍一个你主导的性能优化项目。",
          answer: "重复。",
        },
      ],
    },
  };
  const before = store.snapshot();
  const task = await finishTask(await manager.run("corpus-import-interview", dupInterview2.id));
  assert.equal(task.status, "done");
  assert.match(task.result ?? "", /没有新增卡片/);
  assert.equal(store.list().length, before.items.length);
  assert.equal(store.importedOf(dupInterview2.id).count, 0);
  assert.equal(store.isInterviewImported(dupInterview2.id), true);
});
await runCheck("导入任务按模型 duplicateOf 跳过语义重复问题，提示词带上已有问题", async () => {
  const semInterview = interviews.create({ jobId: interviewJob.id, mode: "text" });
  interviews.finish(semInterview.id);
  conversations.updateMessages(`interview:${semInterview.id}`, [
    { id: "f1", role: "assistant", parts: [{ type: "text", text: "说说你做过最得意的项目？" }] },
    { id: "f2", role: "user", parts: [{ type: "text", text: "回答。" }] },
  ]);
  prompts.import.length = 0;
  behavior.import = {
    mode: "ok",
    response: {
      items: [
        {
          question: "说说你做过最得意的项目？",
          answer: "语义上是已有问题的另一种问法。",
          duplicateOf: "请介绍一个你主导的性能优化项目。",
        },
        { question: "语义去重后的全新问题？", answer: "新回答。", duplicateOf: "" },
      ],
    },
  };
  const before = store.list().length;
  const task = await finishTask(await manager.run("corpus-import-interview", semInterview.id));
  assert.equal(task.status, "done");
  assert.equal(task.result, "已整理 1 题到面试语料库（跳过 1 题已存在的问题）。到左栏「面试语料库」查看。");
  assert.equal(store.list().length, before + 1);
  assert.equal(store.importedOf(semInterview.id).count, 1);
  const prompt = prompts.import.at(-1) ?? "";
  assert.match(prompt, /语料库已有问题（语义去重参考/);
  assert.match(prompt, /请介绍一个你主导的性能优化项目/);
  assert.match(prompt, /duplicateOf/);
});
await runCheck("原文缺失时退回 rounds 的 question / answer 摘要导入", async () => {
  prompts.import.length = 0;
  behavior.import = {
    mode: "ok",
    response: { items: [{ question: "S 级故障那次你是怎么排查的？", answer: "先止损再定位，15 分钟内恢复。" }] },
  };
  const task = await finishTask(await manager.run("corpus-import-interview", fallbackInterview.id));
  assert.equal(task.status, "done");
  const prompt = prompts.import.at(-1) ?? "";
  assert.match(prompt, /对话原文缺失/);
  assert.match(prompt, /先止损再定位，15 分钟内恢复/);
  const cards = store.list().filter((entry) => entry.sourceInterviewId === fallbackInterview.id);
  assert.equal(cards.length, 1);
  assert.equal(store.importedOf(fallbackInterview.id).count, 1);
});
await runCheck("同一场面试已整理拒绝，删卡后仍拒绝且不重复写卡；删除面试不删已入库卡片", async () => {
  const callsBefore = calls.length;
  await assert.rejects(
    () => manager.run("corpus-import-interview", mainInterview.id),
    /已经整理过了/,
  );
  assert.equal(calls.length, callsBefore);
  for (const card of importedCards) store.remove(card.id);
  await assert.rejects(
    () => manager.run("corpus-import-interview", mainInterview.id),
    /已经整理过了/,
  );
  assert.equal(store.isInterviewImported(mainInterview.id), true);
  // 备用面试：整理后删除面试，卡片与记录都保留。
  interviews.remove(fallbackInterview.id);
  const kept = store.list().filter((entry) => entry.sourceInterviewId === fallbackInterview.id);
  assert.equal(kept.length, 1);
  assert.equal(store.isInterviewImported(fallbackInterview.id), true);
  assert.equal(interviews.get(fallbackInterview.id), null);
});
await runCheck("删除面试取消运行中的整理任务且晚到结果不写；岗位删除也通过 cancelForTarget(interviewId) 取消", async () => {
  const interview3 = interviews.create({ jobId: interviewJob.id, mode: "text" });
  interviews.finish(interview3.id);
  conversations.updateMessages(`interview:${interview3.id}`, [
    { id: "a1", role: "assistant", parts: [{ type: "text", text: "问题？" }] },
    { id: "a2", role: "user", parts: [{ type: "text", text: "真实回答。" }] },
  ]);
  behavior.import = { mode: "hold", response: { items: [{ question: "晚到问题", answer: "晚到回答" }] } };
  const before = store.snapshot();
  const task = await manager.run("corpus-import-interview", interview3.id);
  await waitPending("import");
  manager.cancelForTarget(interview3.id);
  interviews.remove(interview3.id);
  conversations.removeScope(`interview:${interview3.id}`);
  const done = await finishTask(task);
  assert.equal(done.status, "failed");
  assert.match(done.error ?? "", /已取消/);
  releasePending("import");
  await sleep(80);
  assert.deepEqual(store.snapshot(), before);
  assert.equal(interviews.get(interview3.id), null);
});

// —— 优化回答：准备当前卡与大量其它语料 / 岗位 ——
const optimizeJobSource = jobs.create({ title: "来源岗位：性能工程", jd: "来源岗位 JD：负责首屏性能与可观测性。" });
for (let i = 1; i <= 6; i += 1) {
  jobs.create({ title: `岗位JD${i}`, jd: `岗位${i}的 JD：负责 TypeScript / React / 性能优化。` });
}
const currentCard = store.create({
  question: "当前问题：说说你做过最有挑战的项目？",
  answer: "旧回答第一段\n旧回答第二段",
});
// 让当前卡片的来源岗位优先：直接种一张有 sourceJobId 的导入卡。
const sourceImport = store.importInterview(
  "iv_source_job",
  [{ question: "说说你做过最有挑战的项目？", answer: "旧回答第一段\n旧回答第二段" }],
  optimizeJobSource.id,
);
const optimizeCard = sourceImport[0];
// 让来源岗位的 updatedAt 故意比其他新岗位旧，验证「来源岗位优先」不靠更新时间。
await sleep(5);
for (let i = 1; i <= 35; i += 1) {
  store.create({ question: `其它语料问题 ${String(i).padStart(2, "0")}？`, answer: `其它语料回答 ${String(i).padStart(2, "0")}` });
  await sleep(2);
}
const latestOther = store.list().find((entry) => entry.question === "其它语料问题 35？");
const oldestOther = store.list().find((entry) => entry.question === "其它语料问题 01？");
assert.ok(latestOther && oldestOther);

await runCheck("优化校验：卡片不存在 / 未配置模型 / 主简历为空都在写入前拒绝，不改原回答不产生建议", async () => {
  await assert.rejects(() => manager.run("corpus-optimize-answer", "ci_missing"), /不存在或已被删除/);
  const callsBefore = calls.length;
  modelBroken = true;
  try {
    await assert.rejects(
      () => manager.run("corpus-optimize-answer", optimizeCard.id),
      /还没有配置模型|还没有可用的模型/,
    );
  } finally {
    modelBroken = false;
  }
  assert.equal(calls.length, callsBefore);
  const savedResume = resumeText;
  resumeText = "   ";
  try {
    const task = await finishTask(await manager.run("corpus-optimize-answer", optimizeCard.id));
    assert.equal(task.status, "failed");
    assert.equal(task.error, "简历还是空的，先写一份再优化回答。");
  } finally {
    resumeText = savedResume;
  }
  assert.equal(calls.length, callsBefore, "主简历为空不调用模型");
  const after = store.get(optimizeCard.id);
  assert.equal(after.answer, "旧回答第一段\n旧回答第二段");
  assert.equal(after.suggestion, null);
});
await runCheck("优化失败 / 空返回 / 空白正文都不改 answer、不写 suggestion", async () => {
  const snapshotBefore = { ...store.get(optimizeCard.id) };
  for (const mode of ["fail", "empty", "blank"]) {
    behavior.optimize =
      mode === "blank"
        ? { mode: "ok", response: { answer: "   \n  " } }
        : { mode, response: null };
    const task = await finishTask(await manager.run("corpus-optimize-answer", optimizeCard.id));
    assert.equal(task.status, "failed", `mode=${mode} 应失败`);
    assert.ok((task.error ?? "").trim().length > 0, `mode=${mode} 要有人话错误`);
    if (mode === "blank") assert.match(task.error ?? "", /没有返回优化后的回答/);
    const after = store.get(optimizeCard.id);
    assert.equal(after.answer, snapshotBefore.answer);
    assert.equal(after.suggestion, null);
    assert.equal(after.updatedAt, snapshotBefore.updatedAt);
  }
});
let optimizeTask;
await runCheck("优化成功：一次性调用、只写 pending suggestion、不改 answer；选材与提示词符合上限", async () => {
  prompts.optimize.length = 0;
  calls.length = 0;
  behavior.optimize = { mode: "ok", response: { answer: "  建议正文第一版\n第二行  " } };
  taskEvents.length = 0;
  const task = await manager.run("corpus-optimize-answer", optimizeCard.id);
  optimizeTask = await finishTask(task);
  assert.equal(optimizeTask.status, "done");
  assert.equal(calls.filter((kind) => kind === "optimize").length, 1, "只调用一次模型");
  const progress = progressOf(optimizeTask);
  for (const step of ["正在读取语料与简历…", "正在参考岗位 JD 优化回答…", "正在保存优化建议…"]) {
    assert.ok(progress.includes(step), `进度应包含 ${step}`);
  }
  assert.match(optimizeTask.result ?? "", /优化建议已生成/);
  const after = store.get(optimizeCard.id);
  assert.equal(after.answer, "旧回答第一段\n旧回答第二段", "不自动覆盖原回答");
  assert.ok(after.suggestion !== null);
  assert.equal(after.suggestion.text, "建议正文第一版\n第二行", "建议正文 trim");
  assert.equal(after.suggestion.taskId, optimizeTask.id);
  assert.equal(after.suggestion.source.resumeUsed, true);
  assert.equal(after.suggestion.source.jobIds.length, CORPUS_MAX_JOBS);
  assert.equal(after.suggestion.source.jobIds[0], optimizeJobSource.id, "来源岗位优先");
  assert.equal(after.suggestion.source.jobTitles[0], optimizeJobSource.title);
  assert.equal(after.suggestion.source.otherCount, 30);
  assert.equal(after.suggestion.source.jobIds.includes(jobNoJd.id), false);
  assert.equal(store.get(currentCard.id).suggestion, null, "其它卡片不受影响");
  const prompt = prompts.optimize.at(-1) ?? "";
  assert.match(prompt, /问题：说说你做过最有挑战的项目？/);
  assert.match(prompt, /旧回答第一段\n旧回答第二段/);
  assert.match(prompt, new RegExp(resumeText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(prompt, /来源岗位 JD：负责首屏性能与可观测性/);
  assert.match(prompt, /其它语料问题 35/);
  assert.ok(!prompt.includes("其它语料问题 01"), "较旧其它语料被 30 条上限排除");
  const jobsSection = prompt.split("【可参考的岗位 JD")[1].split("【其它语料问答")[0] ?? "";
  const jobLines = jobsSection.match(/^岗位 \d+（/gm) ?? [];
  assert.equal(jobLines.length, 5, "提示词里最多 5 个岗位 JD");
  assert.ok(!jobsSection.includes("无JD隐藏岗位"), "无 JD 岗位不进入参考");
  assert.ok(jobsSection.includes(optimizeJobSource.title), "来源岗位优先进入参考");
  const othersSection = prompt.split("【其它语料问答")[1].split("【优化要求")[0] ?? "";
  const otherBlocks = othersSection.match(/^其它语料 \d+/gm) ?? [];
  assert.equal(otherBlocks.length, 30, "提示词里最多 30 条其它语料");
  assert.ok(!othersSection.includes("说说你做过最有挑战的项目"), "当前卡片不混入其它语料");
  assert.ok(!othersSection.includes("旧回答第一段"), "当前卡片回答不混入其它语料");
  assert.ok(!prompt.includes("undefined"));
});
await runCheck("有待确认建议时不能再次优化（消耗模型前拒绝）", async () => {
  const callsBefore = calls.length;
  await assert.rejects(
    () => manager.run("corpus-optimize-answer", optimizeCard.id),
    /待确认的优化建议/,
  );
  assert.equal(calls.length, callsBefore);
  assert.equal(store.get(optimizeCard.id).suggestion.text, "建议正文第一版\n第二行", "旧建议保持不变");
});
await runCheck("忽略只清建议不动回答；之后可重新优化；空回答卡片提示词标明请起草且无 JD 也不报错", async () => {
  const answerBefore = store.get(optimizeCard.id).answer;
  const ignored = store.discardSuggestion(optimizeCard.id);
  assert.equal(ignored.suggestion, null);
  assert.equal(ignored.answer, answerBefore);
  prompts.optimize.length = 0;
  behavior.optimize = { mode: "ok", response: { answer: "空回答起草版" } };
  const emptyCard = store.create({ question: "为什么想加入我们？", answer: "" });
  const task = await finishTask(await manager.run("corpus-optimize-answer", emptyCard.id));
  assert.equal(task.status, "done");
  const prompt = prompts.optimize.at(-1) ?? "";
  assert.match(prompt, /当前没有回答，请起草/);
  assert.match(prompt, /为什么想加入我们？/);
  const afterEmpty = store.get(emptyCard.id);
  assert.equal(afterEmpty.answer, "");
  assert.equal(afterEmpty.suggestion.text, "空回答起草版");
  store.remove(emptyCard.id);
});
await runCheck("优化方向与要求：进入提示词与建议来源，空值忽略、超长截断", async () => {
  const card = store.create({ question: "方向测试题", answer: "旧回答" });
  prompts.optimize.length = 0;
  behavior.optimize = { mode: "ok", response: { answer: "按方向优化后的回答" } };
  const direction = "  更简洁，控制在 80 字以内，突出性能优化；语气平实  ";
  const task = await finishTask(
    await manager.run("corpus-optimize-answer", card.id, { direction }),
  );
  assert.equal(task.status, "done");
  const prompt = prompts.optimize.at(-1) ?? "";
  assert.match(prompt, /【用户的优化方向与要求/);
  assert.match(prompt, /更简洁，控制在 80 字以内，突出性能优化；语气平实/);
  const after = store.get(card.id);
  assert.equal(after.suggestion.source.direction, "更简洁，控制在 80 字以内，突出性能优化；语气平实");
  assert.equal(after.answer, "旧回答");
  // 重跑沿用上一轮记录的方向。
  store.discardSuggestion(card.id);
  prompts.optimize.length = 0;
  const rerun = await finishTask(await manager.rerun(task.id));
  assert.equal(rerun.status, "done");
  assert.match(prompts.optimize.at(-1) ?? "", /更简洁，控制在 80 字以内，突出性能优化；语气平实/);
  assert.equal(store.get(card.id).suggestion.source.direction, "更简洁，控制在 80 字以内，突出性能优化；语气平实");
  // 空 direction 不出现该段、来源不记录 direction。
  store.discardSuggestion(card.id);
  prompts.optimize.length = 0;
  const task2 = await finishTask(
    await manager.run("corpus-optimize-answer", card.id, { direction: "   " }),
  );
  assert.equal(task2.status, "done");
  assert.doesNotMatch(prompts.optimize.at(-1) ?? "", /【用户的优化方向与要求/);
  assert.equal("direction" in store.get(card.id).suggestion.source, false);
  // 超长方向截断到上限。
  store.discardSuggestion(card.id);
  prompts.optimize.length = 0;
  const longDirection = "长".repeat(5000);
  const task3 = await finishTask(
    await manager.run("corpus-optimize-answer", card.id, { direction: longDirection }),
  );
  assert.equal(task3.status, "done");
  assert.equal(store.get(card.id).suggestion.source.direction, "长".repeat(1000));
  assert.equal(store.get(card.id).suggestion.source.direction.length, 1000);
  store.remove(card.id);
});
await runCheck("同卡运行中重复发起拒绝、不同卡并行；删除卡片取消任务且晚到结果不复活；失败保留旧建议", async () => {
  const cardA = store.create({ question: "并行卡 A", answer: "A 旧回答" });
  const cardB = store.create({ question: "并行卡 B", answer: "B 旧回答" });
  const cardC = store.create({ question: "失败保留旧建议卡", answer: "C 旧回答" });
  behavior.optimize = { mode: "hold", response: { answer: "A 新建议" } };
  const taskA = await manager.run("corpus-optimize-answer", cardA.id);
  await waitPending("optimize");
  behavior.optimize = { mode: "hold", response: { answer: "B 新建议" } };
  const taskB = await manager.run("corpus-optimize-answer", cardB.id);
  await waitPending("optimize", 2);
  assert.equal(taskA.status, "running");
  assert.equal(taskB.status, "running");
  await assert.rejects(
    () => manager.run("corpus-optimize-answer", cardA.id),
    /这个任务已经在运行中了/,
  );
  // 先完成 A（pending 里顺序是 A 再 B）。
  releasePending("optimize", JSON.stringify({ answer: "A 新建议" }));
  const doneA = await finishTask(taskA);
  assert.equal(doneA.status, "done");
  assert.equal(store.get(cardA.id).suggestion.text, "A 新建议");
  assert.equal(store.get(cardA.id).answer, "A 旧回答");
  assert.equal(store.get(cardA.id).suggestion !== null, true);
  assert.equal(taskB.status, "running");
  // 删除 B 卡并取消任务：晚到结果不复活卡片。
  const countBefore = store.list().length;
  store.remove(cardB.id);
  manager.cancelForTarget(cardB.id);
  const doneB = await finishTask(taskB);
  assert.equal(doneB.status, "failed");
  assert.match(doneB.error ?? "", /已取消/);
  releasePending("optimize", JSON.stringify({ answer: "B 晚到建议" }));
  await sleep(100);
  assert.equal(store.get(cardB.id), null);
  assert.equal(store.list().length, countBefore - 1);
  assert.equal(store.list().some((entry) => entry.question === "并行卡 B"), false);
  // 失败时已有旧建议保持原样。
  behavior.optimize = { mode: "hold", response: { answer: "不该覆盖" } };
  const taskC = await manager.run("corpus-optimize-answer", cardC.id);
  await waitPending("optimize");
  const oldSuggestion = store.newSuggestion({
    text: "旧建议保持原样",
    generatedAt: "2026-12-17T05:00:00.000Z",
    taskId: "task_old",
    source: { resumeUsed: true, jobIds: [], jobTitles: [], otherCount: 0 },
  });
  store.setSuggestion(cardC.id, oldSuggestion);
  releasePendingFail("optimize");
  const doneC = await finishTask(taskC);
  assert.equal(doneC.status, "failed");
  const afterC = store.get(cardC.id);
  assert.equal(afterC.answer, "C 旧回答");
  assert.equal(afterC.suggestion.id, oldSuggestion.id);
  assert.equal(afterC.suggestion.text, "旧建议保持原样");
});
await runCheck("采用建议：编辑后的正文覆盖回答、清建议、其它卡与字段不变，旧建议 id 失效", async () => {
  const pendingCard = store.list().find((entry) => entry.suggestion !== null && entry.id !== optimizeCard.id);
  assert.ok(pendingCard !== undefined);
  const before = store.get(pendingCard.id);
  const snapshotOther = store.get(optimizeCard.id);
  const count = store.list().length;
  assert.throws(
    () => store.overwriteSuggestion(pendingCard.id, { suggestionId: "cgs_stale", text: "不应写入" }),
    /已经过期/,
  );
  assert.equal(store.get(pendingCard.id).answer, before.answer);
  assert.equal(store.get(pendingCard.id).suggestion.id, before.suggestion.id);
  const after = store.overwriteSuggestion(pendingCard.id, {
    suggestionId: before.suggestion.id,
    text: "  用户二次编辑后的回答\n第二段  ",
  });
  assert.equal(after.answer, "用户二次编辑后的回答\n第二段");
  assert.equal(after.suggestion, null);
  assert.equal(after.question, before.question);
  assert.equal(after.source, before.source);
  assert.equal(after.sourceInterviewId, before.sourceInterviewId);
  assert.equal(after.sourceJobId, before.sourceJobId);
  assert.equal(after.createdAt, before.createdAt);
  assert.ok(after.updatedAt >= before.updatedAt);
  assert.equal(store.list().length, count);
  assert.deepEqual(store.get(optimizeCard.id), snapshotOther);
  assert.throws(
    () => store.overwriteSuggestion(pendingCard.id, { suggestionId: before.suggestion.id, text: "再来一次" }),
    /不存在了/,
  );
  assert.equal(store.get(pendingCard.id).answer, "用户二次编辑后的回答\n第二段");
});

modelServer.close();
modelServer.closeAllConnections?.();
fs.rmSync(smokeHome, { recursive: true, force: true });
console.log("p32-corpus-smoke: ok (" + passed + " checks)");
