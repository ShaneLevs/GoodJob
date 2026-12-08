/**
 * P6 §9 岗位导出端到端冒烟（jiti 直跑，Electron 用桩，写真实临时文件）。
 *
 * 与 p6-greeting-export-smoke 的区别：那份只测 `csvSafe` 纯函数，这份真的走
 * `exportJobs()`——覆盖「保存对话框 → 落盘 → 回执」全链路，并检查文件内容：
 * - CSV 有 BOM、表头与行数对得上、公式注入被转义；
 * - JSON 是完整快照（含 matchReport trace 与来源字段）；
 * - 用户取消返回 null（不写文件）。
 *
 * 运行：node scripts/p6-export-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-export-"));
const targetFile = path.join(root, "out.csv");
const jsonFile = path.join(root, "out.json");

// electron 桩：dialog 直接返回预置路径（或取消），其余 API 不参与。
const stub = `
export const app = { getPath() { throw new Error("no"); }, whenReady() { return Promise.reject(new Error("no")); } };
export const ipcMain = new Proxy({}, { get: () => () => {} });
export class BrowserWindow {}
export const systemPreferences = { getMediaAccessStatus: () => "granted", askForMediaAccess: async () => true };
export const safeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (v) => Buffer.from(v, "utf8"),
  decryptString: (b) => b.toString("utf8"),
};
export const dialog = {
  async showSaveDialog(...args) {
    const options = args.length === 1 ? args[0] : args[1];
    const global = globalThis.__exportStub;
    global.calls.push({ title: options.title, defaultPath: options.defaultPath, filters: options.filters });
    return global.cancel ? { canceled: true, filePath: undefined } : { canceled: false, filePath: global.file };
  },
};
`;
const stubFile = path.join(root, "electron-stub.mjs");
fs.writeFileSync(stubFile, stub);

globalThis.__exportStub = { calls: [], file: targetFile, cancel: false };

const jiti = createJiti(here, {
  alias: {
    electron: stubFile,
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const { exportJobs, csvSafe } = await jiti.import("../src/main/services/job-export.ts");
const { JobsStore } = await jiti.import("../src/main/stores/domain/jobs.ts");
const { CompaniesStore } = await jiti.import("../src/main/stores/domain/companies.ts");
const { PipelineStore } = await jiti.import("../src/main/stores/domain/pipeline.ts");
const { workspacePaths, ensureWorkspaceDirs } = await jiti.import(
  "../src/main/workspace/paths.ts",
);

const paths = workspacePaths(root, "ws_export000001");
ensureWorkspaceDirs(paths);
const companies = new CompaniesStore(paths);
const pipeline = new PipelineStore(paths);
const jobs = new JobsStore(paths, companies, pipeline);

// 空表：明确报错，不是静默写一个空文件。
await assert.rejects(() => exportJobs(null, { jobs, companies }, "csv"), /还是空的/);

const company = companies.create({ name: "星野科技" });
const job = jobs.create({
  title: "=HYPERLINK(\"http://evil\")",
  companyId: company.id,
  url: "https://www.zhipin.com/job_detail/exp0001.html",
  salaryBand: "25-40K",
  jd: "JD",
  note: "含逗号, 与\"引号\"",
});
jobs.advance(job.id, "已投递", "内推");

// ———————————————— CSV ————————————————

const csvResult = await exportJobs(null, { jobs, companies }, "csv");
assert.equal(csvResult?.format, "csv");
assert.equal(csvResult?.count, 1);
assert.equal(csvResult?.savedTo, targetFile);

const csv = fs.readFileSync(targetFile, "utf8");
assert.ok(csv.startsWith("\ufeff"), "CSV 带 BOM（Excel 打开中文不乱码）");
const lines = csv.slice(1).trimEnd().split("\r\n");
assert.equal(lines.length, 2, "表头 + 1 行数据");
assert.match(lines[0], /^标题,公司,薪资带,Base地,匹配度,当前阶段/);
assert.ok(
  lines[1].startsWith(`"'=HYPERLINK(""http://evil"")"`),
  `公式注入被转义且整体加引号：${lines[1].slice(0, 40)}`,
);
assert.match(lines[1], /"含逗号, 与""引号"""/, "逗号与引号被正确包裹");
assert.match(lines[1], /已投递/, "阶段列");
assert.match(lines[1], /zhipin/, "来源平台列");

// 回执里的对话框参数：默认文件名带日期与扩展名。
assert.equal(globalThis.__exportStub.calls.length, 1);
assert.match(globalThis.__exportStub.calls[0].defaultPath, /^goodjob-jobs-\d{4}-\d{2}-\d{2}\.csv$/);

// ———————————————— JSON ————————————————

globalThis.__exportStub.file = jsonFile;
const jsonResult = await exportJobs(null, { jobs, companies }, "json");
assert.equal(jsonResult?.format, "json");
assert.equal(jsonResult?.savedTo, jsonFile);

const snapshot = JSON.parse(fs.readFileSync(jsonFile, "utf8"));
assert.equal(snapshot.schema, 1);
assert.equal(snapshot.jobCount, 1);
assert.equal(snapshot.companyCount, 1);
assert.equal(snapshot.companies[0].name, "星野科技");
const exported = snapshot.jobs[0];
assert.equal(exported.title, job.title, "标题原样保留（JSON 不做转义）");
assert.equal(exported.sourcePlatform, "zhipin");
assert.equal(exported.sourceJobId, "exp0001");
assert.ok(Array.isArray(exported.timeline) && exported.timeline.length === 1);
assert.equal(exported.prefilterSkip, null);
assert.equal(exported.greeting, null);
assert.ok(exported.createdAt !== undefined);

// ———————————————— 用户取消 ————————————————

globalThis.__exportStub.cancel = true;
fs.rmSync(jsonFile, { force: true });
const cancelled = await exportJobs(null, { jobs, companies }, "json");
assert.equal(cancelled, null, "取消返回 null");
assert.equal(fs.existsSync(jsonFile), false, "取消时不落文件");

// ———————————————— 纯函数：Excel 触发符 ————————————————

for (const value of ["=1+1", "+86", "-5", "@SUM", "\t=1"]) {
  assert.ok(csvSafe(value).startsWith("'"), `「${value}」要加单引号`);
}
assert.equal(csvSafe("普通"), "普通");

fs.rmSync(root, { recursive: true, force: true });
console.log("p6-export-smoke: ok（CSV / JSON / 取消 / 公式注入）");
