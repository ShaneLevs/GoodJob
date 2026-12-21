/**
 * 删除岗位的级联冒烟（纯函数级，jiti 直跑 main 侧 TS，不启动 Electron、不调模型）。
 *
 * 覆盖 `removeJobCascade`：
 * - 岗位 + 投递记录删除；
 * - 所有主简历文件夹里的定制稿 / 话术（含 history 快照与定稿 sidecar）一起清掉，
 *   其他岗位的同名产物不受影响；
 * - 绑定该岗位的模拟面试删除，并先中止、再清掉 `interview:<id>` 会话；
 * - 该岗位的后台任务（匹配度 / 招呼语）先停；
 * - 岗位不存在时报错，不产生任何副作用。
 *
 * 运行：node scripts/p21-job-cascade-smoke.mjs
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
    "./SKILL.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/workflow.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/troubleshooting.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/interview-strategy.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/section-checklist.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/jd-analysis.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/matching-diagnosis.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/scoring-rubric.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
    "./references/writing-standards.md?raw": path.join(here, "p3-smoke-raw-stub.mjs"),
  },
});

const { removeJobCascade } = await jiti.import("../src/main/workspace/job-removal.ts");
const { InterviewsStore } = await jiti.import("../src/main/stores/domain/interviews.ts");
const { CompaniesStore } = await jiti.import("../src/main/stores/domain/companies.ts");
const { JobsStore } = await jiti.import("../src/main/stores/domain/jobs.ts");
const { PipelineStore } = await jiti.import("../src/main/stores/domain/pipeline.ts");
const { ResumeStore } = await jiti.import("../src/main/stores/resumes.ts");
const { ensureWorkspaceDirs, rootPaths, workspacePaths } = await jiti.import(
  "../src/main/workspace/paths.ts",
);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-job-cascade-"));
const root = rootPaths(tmp);
fs.mkdirSync(root.workspaces, { recursive: true });
const paths = workspacePaths(tmp, "ws_cascade000");
ensureWorkspaceDirs(paths);

const companies = new CompaniesStore(paths);
const pipeline = new PipelineStore(paths);
const jobs = new JobsStore(paths, companies, pipeline);
const resumes = new ResumeStore(paths, () => {});
const interviews = new InterviewsStore(paths, jobs, resumes);

const events = [];
const deps = {
  jobs,
  resumes,
  interviews,
  interviewReview: {
    cancel: (id) => events.push(`review-cancel:${id}`),
  },
  tasks: {
    cancelForTarget: (target) => events.push(`cancel:${target}`),
  },
  runtime: {
    abort: (key) => events.push(`abort:${key}`),
  },
  conversations: {
    removeScope: (scope) => events.push(`scope:${scope}`),
  },
};

/** 改完的断言：路径存在与否，比读内容更直观。 */
const exists = (file) => fs.existsSync(file);
const tailoredFile = (resumeId, jobId) =>
  path.join(paths.resumes, resumeId, "tailored", `${jobId}.md`);
const tailoredHistory = (resumeId) => path.join(paths.resumes, resumeId, "tailored", "history");
const scriptFile = (resumeId, jobId) => path.join(paths.resumes, resumeId, "scripts", `${jobId}.md`);
const scriptSidecar = (resumeId, jobId) =>
  path.join(paths.resumes, resumeId, "scripts", `${jobId}.json`);
const scriptHistory = (resumeId) => path.join(paths.resumes, resumeId, "scripts", "history");
const historyFiles = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);

// —— 准备：两个岗位、当前主简历 + 一份旧版遗留的多余简历文件夹，各自都有定制稿 / 话术 ——

const doomed = jobs.create({ title: "要删的岗位", jd: "# JD\n\n- 前端" });
const kept = jobs.create({ title: "保留的岗位", jd: "# JD\n\n- 后端" });

const firstResumeId = resumes.list().currentId;
resumes.writeTailored(doomed.id, "# 旧稿");
resumes.writeTailored(doomed.id, "# 新稿"); // 覆盖一次，产生 tailored/history 快照
resumes.writeTailored(kept.id, "# 另一个岗位的定制稿");
resumes.writeScript(doomed.id, "# 话术 v1");
resumes.writeScript(doomed.id, "# 话术 v2"); // 产生 scripts/history 快照
resumes.finalizeScript(doomed.id); // 产生定稿 sidecar
resumes.writeScript(kept.id, "# 另一个岗位的话术");

// 旧版多主简历工作空间可能还留着不再展示的孤儿文件夹：手工造一份，级联删除也应清掉它的产物。
const secondResumeId = "rs_legacy0000001";
const secondDir = path.join(paths.resumes, secondResumeId);
fs.mkdirSync(path.join(secondDir, "tailored", "history"), { recursive: true });
fs.mkdirSync(path.join(secondDir, "scripts", "history"), { recursive: true });
fs.writeFileSync(tailoredFile(secondResumeId, doomed.id), "# 第二份简历里的定制稿");
fs.writeFileSync(tailoredFile(secondResumeId, kept.id), "# 第二份简历保留岗位定制稿");
fs.writeFileSync(path.join(paths.resumes, secondResumeId, "tailored", "history", `${doomed.id}-old.md`), "# 旧");
fs.writeFileSync(scriptFile(secondResumeId, doomed.id), "# 第二份简历话术");
fs.writeFileSync(scriptSidecar(secondResumeId, doomed.id), "{}");
fs.writeFileSync(path.join(paths.resumes, secondResumeId, "scripts", "history", `${doomed.id}-old.md`), "# 旧");
fs.writeFileSync(scriptFile(secondResumeId, kept.id), "# 第二份简历保留岗位话术");

const interview = interviews.create({ jobId: doomed.id, mode: "text" });

assert.ok(historyFiles(tailoredHistory(firstResumeId)).some((name) => name.startsWith(`${doomed.id}-`)));
assert.ok(historyFiles(scriptHistory(secondResumeId)).some((name) => name.startsWith(`${doomed.id}-`)));

// —— 先验：不存在的岗位不产生任何副作用 ——

assert.throws(() => removeJobCascade(deps, "job_missing0000"), /岗位不存在/);
assert.equal(events.length, 0, "岗位不存在时不能停任务 / 中止会话");
assert.ok(jobs.get(kept.id) !== null);
assert.ok(exists(tailoredFile(firstResumeId, doomed.id)), "失败的删除不能动文件");

// —— 级联删除 ——

removeJobCascade(deps, doomed.id);

assert.equal(jobs.get(doomed.id), null, "岗位实体删除");
assert.ok(jobs.get(kept.id) !== null, "其他岗位不受影响");

assert.equal(interviews.list().filter((item) => item.jobId === doomed.id).length, 0, "面试删除");
assert.deepEqual(events, [
  `cancel:${doomed.id}`,
  `review-cancel:${interview.id}`,
  `cancel:${interview.id}`,
  `abort:interview:${interview.id}`,
  `scope:interview:${interview.id}`,
], "先停岗位任务、取消复盘生成与该场语料整理任务、中止面试、最后清会话");

for (const resumeId of [firstResumeId, secondResumeId]) {
  assert.equal(exists(tailoredFile(resumeId, doomed.id)), false, `${resumeId}: 定制稿删除`);
  assert.equal(exists(scriptFile(resumeId, doomed.id)), false, `${resumeId}: 话术删除`);
  assert.equal(exists(scriptSidecar(resumeId, doomed.id)), false, `${resumeId}: 定稿 sidecar 删除`);
  assert.equal(
    historyFiles(tailoredHistory(resumeId)).some((name) => name.startsWith(`${doomed.id}-`)),
    false,
    `${resumeId}: 定制稿历史快照删除`,
  );
  assert.equal(
    historyFiles(scriptHistory(resumeId)).some((name) => name.startsWith(`${doomed.id}-`)),
    false,
    `${resumeId}: 话术历史快照删除`,
  );
}

assert.ok(exists(tailoredFile(firstResumeId, kept.id)), "其他岗位的定制稿保留");
assert.ok(exists(scriptFile(secondResumeId, kept.id)), "其他岗位的话术保留");

resumes.dispose();
fs.rmSync(tmp, { recursive: true, force: true });
console.log("p21-job-cascade-smoke: ok（岗位 + 定制稿 / 话术 / 历史快照 / 面试 / 会话 / 后台任务）");
