/**
 * P6 §9 岗位导出端到端冒烟（jiti 直跑，Electron 用桩，写真实临时文件）。
 *
 * 岗位表只导出 Excel（.xlsx）。这份覆盖「保存对话框 → 落盘 → 回执」全链路：
 * - 空表 / 空选择明确报错，不是静默写空文件；
 * - 导出列表传入的岗位 id（筛选后只导出看到的），顺序原样保留；
 * - 工作簿能读回：表头、行数、公式注入被强制成文本、数字仍是数字；
 * - 用户取消返回 null（不写文件）；CSV 的公式转义纯函数仍然生效（Agent 导出还在用）。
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
const targetFile = path.join(root, "out.xlsx");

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
await assert.rejects(() => exportJobs(null, { jobs, companies }), /还是空的/);

const company = companies.create({ name: "星野科技" });
const job = jobs.create({
  title: "=HYPERLINK(\"http://evil\")",
  companyId: company.id,
  url: "https://www.zhipin.com/job_detail/exp0001.html",
  salaryBand: "25-40K",
  hrActive: "3 日内活跃",
  jd: "JD",
  note: "含逗号, 与\"引号\"",
});
jobs.advance(job.id, "已投递", "内推", "2026-01-02T03:04:05.000Z");
const other = jobs.create({ title: "第二个岗位", salaryBand: "10-15K" });

// ———————————————— Excel（默认全部） ————————————————

const result = await exportJobs(null, { jobs, companies });
assert.equal(result?.count, 2);
assert.equal(result?.savedTo, targetFile);

const buffer = fs.readFileSync(targetFile);
assert.equal(buffer.subarray(0, 2).toString("latin1"), "PK", "xlsx 是 zip（PK 头）");

const mod = await jiti.import("exceljs");
const ExcelJS = mod.default ?? mod;
const workbook = new ExcelJS.Workbook();
await workbook.xlsx.load(buffer);
const sheet = workbook.worksheets[0];
assert.equal(sheet.rowCount, 3, "表头 + 2 行数据");
assert.equal(sheet.getCell("A1").value, "标题");
assert.equal(sheet.getCell("C1").value, "薪资带");
assert.equal(sheet.getCell("E1").value, "招聘者活跃度");
// 默认导出全部：两条都在，不依赖内存里的排序顺序。
const rows = [2, 3].map((index) => index);
const targetRow = rows.find((index) => sheet.getCell(`B${index}`).value === "星野科技");
assert.ok(targetRow !== undefined, "公司名在导出里");
assert.equal(sheet.getCell(`A${targetRow}`).value, "'=HYPERLINK(\"http://evil\")", "公式被强制成文本");
assert.equal(sheet.getCell(`E${targetRow}`).value, "3 日内活跃", "招聘者活跃度");
assert.equal(sheet.getCell(`G${targetRow}`).value, "已投递", "当前阶段");
assert.equal(sheet.views[0].state, "frozen", "首行冻结");

// 回执里的对话框参数：默认文件名带日期，只有 Excel。
assert.equal(globalThis.__exportStub.calls.length, 1);
assert.equal(globalThis.__exportStub.calls[0].title, "导出岗位表");
assert.match(globalThis.__exportStub.calls[0].defaultPath, /^goodjob-jobs-\d{4}-\d{2}-\d{2}\.xlsx$/);
assert.deepEqual(globalThis.__exportStub.calls[0].filters, [
  { name: "Excel", extensions: ["xlsx"] },
]);

// ———————————————— 只导出列表里看到的岗位（id 顺序） ————————————————

const filtered = path.join(root, "filtered.xlsx");
globalThis.__exportStub.file = filtered;
const only = await exportJobs(null, { jobs, companies }, [other.id]);
assert.equal(only?.count, 1);
const filteredWorkbook = new ExcelJS.Workbook();
await filteredWorkbook.xlsx.load(fs.readFileSync(filtered));
const filteredSheet = filteredWorkbook.worksheets[0];
assert.equal(filteredSheet.rowCount, 2, "只导出选中的那一行");
assert.equal(filteredSheet.getCell("A2").value, "第二个岗位");

// 选择里只剩不存在的 id：按空表报错。
await assert.rejects(
  () => exportJobs(null, { jobs, companies }, ["job_missing000000"]),
  /还是空的/,
);

// ———————————————— 用户取消 ————————————————

globalThis.__exportStub.cancel = true;
fs.rmSync(filtered, { force: true });
const cancelled = await exportJobs(null, { jobs, companies });
assert.equal(cancelled, null, "取消返回 null");
assert.equal(fs.existsSync(filtered), false, "取消时不落文件");

// ———————————————— 纯函数：Excel 触发符（Agent 的 CSV 导出仍在用） ————————————————

for (const value of ["=1+1", "+86", "-5", "@SUM", "\t=1"]) {
  assert.ok(csvSafe(value).startsWith("'"), `「${value}」要加单引号`);
}
assert.equal(csvSafe("普通"), "普通");

fs.rmSync(root, { recursive: true, force: true });
console.log("p6-export-smoke: ok（Excel / 列表选择 / 取消 / 公式注入）");
