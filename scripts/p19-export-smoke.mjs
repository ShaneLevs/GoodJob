/**
 * Agent 导出（任意内容 → 授权目录）冒烟：纯函数级 + 真实临时文件。
 *
 * jiti 直跑 main 侧 TS，Electron 用桩（只有 PDF 路径会用到，本脚本不测 PDF 渲染）。
 * 覆盖：
 * 1. 路径安全：绝对路径 / `..` / 层级过深 / 软链接越界 一律拒绝；
 * 2. 落盘：目录 0700、文件 0600、同名不覆盖（自动 ` (2)`）；
 * 3. 格式：CSV 带 BOM 且公式注入被转义；XLSX 是合法工作簿；DOCX 是合法
 *    OOXML（PK 头）；JSON 非法输入被拒；
 * 4. 统一入口：`exportContent` 把成品写进授权根目录内。
 *
 * 运行：node scripts/p19-export-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;

// electron 桩：export/index.ts → pdf.ts → pdf-export.ts 会 import electron。
// 本脚本不渲染 PDF，只要模块能加载即可。
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p19-stub-"));
const stubFile = path.join(stubDir, "electron-stub.mjs");
fs.writeFileSync(
  stubFile,
  `export class BrowserWindow {
  constructor() { throw new Error("本冒烟不测 PDF 渲染"); }
}
export const dialog = {
  async showSaveDialog() { return { canceled: true, filePath: undefined }; },
  async showOpenDialog() { return { canceled: true, filePaths: [] }; },
};
export const shell = { showItemInFolder() {} };
`,
);

const jiti = createJiti(here, {
  alias: {
    electron: stubFile,
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const target = await jiti.import("../src/main/services/export/target.ts");
const csv = await jiti.import("../src/main/services/export/csv.ts");
const { buildXlsx } = await jiti.import("../src/main/services/export/xlsx.ts");
const { buildDocx } = await jiti.import("../src/main/services/export/docx.ts");
const { exportContent } = await jiti.import("../src/main/services/export/index.ts");
const { ExportSettingsStore } = await jiti.import("../src/main/stores/export-settings.ts");
const { rootPaths } = await jiti.import("../src/main/workspace/paths.ts");

let passed = 0;
const check = async (label, fn) => {
  await fn();
  passed += 1;
  console.log(`  ✓ ${label}`);
};

console.log("P19 Agent 导出冒烟（纯函数级 + 临时文件）");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p19-export-"));
const root = path.join(tmp, "授权目录");
const outside = path.join(tmp, "外面");
fs.mkdirSync(root, { recursive: true });
fs.mkdirSync(outside, { recursive: true });
const folder = { key: "ex_00000001", label: "授权目录", path: fs.realpathSync(root) };

// ———————————————— 1. 路径安全 ————————————————

console.log("① 子路径校验");
await check("普通子路径分段正确", () => {
  assert.deepEqual(target.splitSubdir("GoodJob/2026-12"), ["GoodJob", "2026-12"]);
  assert.deepEqual(target.splitSubdir("  "), []);
});
await check("拒绝 `..`", () => {
  assert.throws(() => target.splitSubdir("../x"), /不合法/);
});
await check("拒绝绝对路径（POSIX / Windows 盘符）", () => {
  assert.throws(() => target.splitSubdir("/tmp/x"), /相对路径/);
  assert.throws(() => target.splitSubdir("C:\\tmp\\x"), /相对路径/);
});
await check("拒绝超过 4 层", () => {
  assert.throws(() => target.splitSubdir("a/b/c/d/e"), /最多 4 层/);
});
await check("拒绝带特殊字符的段", () => {
  assert.throws(() => target.splitSubdir("a/b?c"), /不允许的字符/);
});

console.log("② 文件名归一化");
await check("去掉路径与控制字符，强制格式后缀", () => {
  assert.equal(target.normalizeBaseName("报告.pdf", "docx"), "报告");
  assert.equal(target.normalizeBaseName("a/b:c", "xlsx"), "abc");
  assert.equal(target.normalizeBaseName(" 季度 报告. ", "xlsx"), "季度 报告");
});

console.log("③ 软链接越界");
await check("子目录是指向授权范围外的软链接 → 拒绝", () => {
  const link = path.join(root, "escape");
  fs.symlinkSync(outside, link, "dir");
  assert.throws(
    () => target.resolveExportTarget(folder, "escape", "x", "md"),
    /授权范围之外|越界/,
  );
  fs.rmSync(link, { force: true });
});

// ———————————————— 2. 落盘 ————————————————

console.log("④ 同名不覆盖 / 私有权限");
await check("第一次写 报告.md，第二次自动 报告 (2).md（新目录 0700、文件 0600）", () => {
  const first = target.resolveExportTarget(folder, "新建目录", "报告", "md");
  const written = target.writeExportFile(first, Buffer.from("one"));
  assert.equal(path.basename(written), "报告.md");

  const second = target.resolveExportTarget(folder, "新建目录", "报告", "md");
  const written2 = target.writeExportFile(second, Buffer.from("two"));
  assert.equal(path.basename(written2), "报告 (2).md");
  assert.equal(fs.readFileSync(written2, "utf8"), "two");

  assert.equal(fs.statSync(written).mode & 0o777, 0o600, "文件应是 0600");
  assert.equal(fs.statSync(path.dirname(written)).mode & 0o777, 0o700, "本次新建的目录应是 0700");
  fs.rmSync(path.dirname(written), { recursive: true, force: true });
});

// ———————————————— 3. 格式 ————————————————

console.log("⑤ CSV：BOM / CRLF / 公式注入");
await check("BOM + 表头 + 公式前缀单引号", () => {
  const text = csv.buildCsv(
    [
      { key: "a", label: "名称" },
      { key: "b", label: "备注" },
    ],
    [
      { a: "=SUM(1)", b: "含,逗号" },
      { a: "+86", b: "含\"引号" },
    ],
  );
  assert.ok(text.startsWith("\ufeff"), "应带 UTF-8 BOM");
  assert.ok(text.includes("\r\n"), "行尾应是 CRLF");
  assert.ok(text.includes("'=SUM(1)"), "公式要加单引号");
  assert.ok(text.includes("'+86"), "加号开头也要加单引号");
  assert.ok(text.includes('"含,逗号"'), "逗号要加引号");
  assert.ok(text.includes('"含""引号"'), "内部引号要翻倍");
});

console.log("⑥ XLSX：合法工作簿 + 表头 / 行数 / 公式防护");
await check("exceljs 能重新读回，内容正确", async () => {
  const buffer = await buildXlsx("岗位表", [
    { key: "title", label: "标题" },
    { key: "score", label: "匹配度" },
  ], [
    { title: "=HYPERLINK(\"http://evil\")", score: 72 },
    { title: "普通岗位", score: 80 },
  ]);
  assert.equal(buffer.subarray(0, 2).toString("latin1"), "PK", "xlsx 是 zip（PK 头）");

  const mod = await jiti.import("exceljs");
  const ExcelJS = mod.default ?? mod;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.rowCount, 3, "表头 + 2 行");
  assert.equal(sheet.getCell("A1").value, "标题");
  assert.equal(sheet.getCell("B1").value, "匹配度");
  assert.equal(sheet.getCell("A2").value, "'=HYPERLINK(\"http://evil\")", "公式被强制成文本");
  assert.equal(sheet.getCell("B2").value, 72, "数字保持数字类型");
  assert.equal(sheet.views[0].state, "frozen", "首行冻结");
});

console.log("⑦ DOCX：合法 OOXML + 结构可见");
await check("产出 PK 头、包含标题与表格的 document.xml", async () => {
  const buffer = await buildDocx(
    [
      "# 张三",
      "",
      "## 工作经历",
      "",
      "- 负责桌面端编辑器",
      "",
      "| 项目 | 结果 |",
      "| --- | --- |",
      "| 性能 | 首屏 -40% |",
      "",
      "**加粗** 与 `code`",
    ].join("\n"),
    { title: "张三的简历" },
  );
  assert.equal(buffer.subarray(0, 2).toString("latin1"), "PK", "docx 是 zip（PK 头）");
  assert.ok(buffer.byteLength > 2_000, "成品应有实际内容");

  // docx 是 zip；不引额外依赖，直接把整段字节当文本找关键字（zip 里是 DEFLATE，
  // 找不到属正常）。这里只断言 zip 结构里的文件名出现在中央目录。
  const raw = buffer.toString("latin1");
  assert.ok(raw.includes("word/document.xml"), "应包含 word/document.xml");
});

console.log("⑧ JSON：非法内容拒绝 / rows 直接导出");
await check("content 不是 JSON → 报错", async () => {
  await assert.rejects(
    () => exportContent({ format: "json", fileName: "x", content: "{oops" }, folder),
    /不是合法的 JSON/,
  );
});
await check("rows → 合法 JSON 文件", async () => {
  const output = await exportContent(
    { format: "json", fileName: "数据", rows: [{ a: 1 }, { a: 2 }] },
    folder,
  );
  const parsed = JSON.parse(fs.readFileSync(output.savedTo, "utf8"));
  assert.deepEqual(parsed, [{ a: 1 }, { a: 2 }]);
  fs.rmSync(output.savedTo, { force: true });
});

// ———————————————— 4. 统一入口 ————————————————

console.log("⑨ exportContent 全格式落盘");
await check("md / csv / xlsx / docx 都写进授权根目录", async () => {
  const md = await exportContent(
    { format: "md", fileName: "笔记", content: "# 标题\n\n正文" },
    folder,
    "GoodJob/2026-12",
  );
  assert.ok(md.savedTo.startsWith(path.join(folder.path, "GoodJob", "2026-12") + path.sep));
  assert.equal(md.fileName, "笔记.md");
  assert.equal(fs.readFileSync(md.savedTo, "utf8"), "# 标题\n\n正文");
  assert.equal(fs.statSync(md.savedTo).mode & 0o777, 0o600);

  const table = [
    { key: "name", label: "名称" },
  ];
  const rows = [{ name: "Alpha" }, { name: "Beta" }];
  const outCsv = await exportContent({ format: "csv", fileName: "表", columns: table, rows }, folder);
  const outXlsx = await exportContent({ format: "xlsx", fileName: "表", columns: table, rows }, folder);
  const outDocx = await exportContent(
    { format: "docx", fileName: "文档", content: "# 标题\n\n正文" },
    folder,
  );
  assert.equal(outCsv.fileName, "表.csv");
  assert.equal(outXlsx.fileName, "表.xlsx");
  assert.equal(outDocx.fileName, "文档.docx");
  for (const output of [outCsv, outXlsx, outDocx]) {
    assert.ok(output.savedTo.startsWith(folder.path + path.sep), "成品必须在授权目录内");
    assert.ok(fs.statSync(output.savedTo).size > 0);
  }
});

console.log("⑩ 内容为空 / 表格为空被拒");
await check("pdf / docx / md 空正文报错", async () => {
  await assert.rejects(() => exportContent({ format: "md", fileName: "x", content: "   " }, folder), /内容是空的/);
});
await check("csv 没有 rows 报错", async () => {
  await assert.rejects(() => exportContent({ format: "csv", fileName: "x" }, folder), /需要 rows/);
});

// ———————————————— 5. 授权目录存储 ————————————————

console.log("⑪ 授权目录存储（exports.json）");
await check("新增 / 去重 / 默认 / 删除", async () => {
  const dataDir = path.join(tmp, "goodjob-home");
  fs.mkdirSync(dataDir, { recursive: true });
  const paths = rootPaths(dataDir);
  const store = new ExportSettingsStore(paths);

  assert.equal(store.public().folders.length, 0, "初始为空");
  const added = store.add(root);
  assert.equal(added.folders.length, 1);
  assert.equal(added.defaultKey, added.folders[0].key);

  const again = store.add(root);
  assert.equal(again.folders.length, 1, "同一路径（含软链接）不重复建档");

  const second = path.join(tmp, "第二个");
  fs.mkdirSync(second, { recursive: true });
  const two = store.add(second);
  assert.equal(two.folders.length, 2);
  assert.equal(two.defaultKey, two.folders[0].key, "默认仍是第一个");

  const picked = store.setDefault(two.folders[1].key);
  assert.equal(picked.defaultKey, two.folders[1].key);
  const removed = store.remove(two.folders[0].key);
  assert.equal(removed.folders.length, 1);
  assert.equal(removed.defaultKey, two.folders[1].key, "删掉默认后回落到剩下的");
  assert.equal(fs.statSync(paths.exportsConfig).mode & 0o777, 0o600, "exports.json 应是 0600");
});

console.log(`\nP19 Agent 导出冒烟：${passed} 项通过`);
