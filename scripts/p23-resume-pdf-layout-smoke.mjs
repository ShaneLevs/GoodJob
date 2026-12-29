/**
 * 简历 PDF 导出排版（0.4.x 专题）纯函数级冒烟。
 *
 * 覆盖：
 * 1. 六套主题的默认值 / 恢复默认与模板 CSS 一致；
 * 2. 参数范围钳制、非法值回落、毫米 → 英寸（10mm = 0.39in）；
 * 3. 工作空间 store：未自定义跟随主题、自定义后保留、「恢复默认」清标记、
 *    文件 0600 且切工作空间互不影响；
 * 4. PDF 页数解析不把 `/Type /Pages` 算成页；
 * 5. 「压到一页」：字号 → 行高 → 段间距 → 页边距的顺序、成功停在该档、
 *    下界仍压不动时回退原设置并如实报页数。
 *
 * 运行：node scripts/p23-resume-pdf-layout-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;

// workspace/paths.ts 顶层 import 了 electron 的 app（只在本脚本不调用的 createRootPaths 里用）。
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p23-stub-"));
const stubFile = path.join(stubDir, "electron-stub.mjs");
fs.writeFileSync(stubFile, `export const app = { getPath: () => ${JSON.stringify(os.tmpdir())} };\n`);

const jiti = createJiti(here, {
  alias: {
    electron: stubFile,
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const shared = await jiti.import("../src/shared/types/export.ts");
const layout = await jiti.import("../src/main/services/resume-pdf-layout.ts");
const { resolveExportTemplateId } = await jiti.import(
  "../src/main/services/export-template.ts",
);
const { ResumePdfStore } = await jiti.import("../src/main/stores/resume-pdf.ts");
const { workspacePaths, ensureWorkspaceDirs } = await jiti.import(
  "../src/main/workspace/paths.ts",
);

let passed = 0;
const check = async (label, fn) => {
  await fn();
  passed += 1;
  console.log(`  ✓ ${label}`);
};

console.log("p23 resume pdf layout smoke");

await check("主题默认值（字号 / 行高 / 段间距 / 纸张 / 页边距）", () => {
  const mint = shared.defaultResumePdfSettings("mint");
  assert.equal(mint.customized, false);
  assert.equal(mint.fontSize, 14);
  assert.equal(mint.lineHeight, 1.6);
  assert.equal(mint.blockGap, 4);
  assert.equal(mint.paper, "A4");
  assert.deepEqual(mint.margins, { top: 10, right: 10, bottom: 10, left: 10 });

  const graphite = shared.defaultResumePdfSettings("graphite");
  assert.equal(graphite.lineHeight, 1.68);
  assert.equal(graphite.blockGap, 5);
  const navy = shared.defaultResumePdfSettings("navy");
  assert.equal(navy.lineHeight, 1.64);
  assert.equal(navy.blockGap, 5);
  const brick = shared.defaultResumePdfSettings("brick");
  assert.equal(brick.lineHeight, 1.62);
  assert.equal(brick.blockGap, 4);
  const plum = shared.defaultResumePdfSettings("plum");
  assert.equal(plum.lineHeight, 1.66);
  assert.equal(plum.blockGap, 5);
  const ink = shared.defaultResumePdfSettings("ink");
  assert.equal(ink.lineHeight, 1.58);
  assert.equal(ink.blockGap, 4);
});

await check("每套模板 CSS 的排版基准与 RESUME_PDF_THEME_DEFAULTS 一致", () => {
  const dir = path.join(here, "..", "src", "renderer", "src", "components", "document", "templates");
  for (const [id, defaults] of Object.entries(shared.RESUME_PDF_THEME_DEFAULTS)) {
    const cssFile = path.join(dir, `${id}.css`);
    assert.ok(fs.existsSync(cssFile), `缺少模板 CSS：${id}.css`);
    const css = fs.readFileSync(cssFile, "utf8");
    const fontSize = Number(/--doc-font-size:\s*([\d.]+)px/.exec(css)?.[1]);
    const lineHeight = Number(/--doc-line-height:\s*([\d.]+)/.exec(css)?.[1]);
    const blockGap = Number(/--doc-block-gap:\s*([\d.]+)px/.exec(css)?.[1]);
    assert.equal(fontSize, defaults.fontSize, `${id} 字号不一致`);
    assert.equal(lineHeight, defaults.lineHeight, `${id} 行高不一致`);
    assert.equal(blockGap, defaults.blockGap, `${id} 段间距不一致`);
  }
});

await check("导出模板：payload 没给就用当前 Markdown 主题（Agent 与手动同源）", () => {
  assert.equal(resolveExportTemplateId(undefined, "navy"), "navy");
  assert.equal(resolveExportTemplateId(undefined, "mint"), "mint");
  assert.equal(resolveExportTemplateId("graphite", "navy"), "graphite");
});

await check("参数范围钳制与非法值回落", () => {
  const clean = shared.normalizeResumePdfSettings({
    customized: true,
    fontSize: 99,
    lineHeight: 0.1,
    blockGap: -3,
    fontFamily: "  Source Han Sans SC  ",
    margins: { top: 0, right: 99, bottom: "x", left: 1 },
    paper: "B7",
  });
  assert.equal(clean.customized, true);
  assert.equal(clean.fontSize, 16);
  assert.equal(clean.lineHeight, 1.2);
  assert.equal(clean.blockGap, 0);
  assert.equal(clean.fontFamily, "Source Han Sans SC");
  assert.deepEqual(clean.margins, { top: 1, right: 30, bottom: 10, left: 1 });
  assert.equal(clean.paper, "A4");

  const partial = shared.normalizeResumePdfSettings({ fontSize: 15 }, "navy");
  assert.equal(partial.fontSize, 15);
  assert.equal(partial.lineHeight, 1.64);
  assert.equal(partial.blockGap, 5);
  assert.equal(partial.customized, false);
});

await check("毫米 → 英寸（10mm 精确落在 0.39in）与纸张尺寸", () => {
  const settings = shared.defaultResumePdfSettings("mint");
  assert.deepEqual(shared.resumePdfMarginsInches(settings), {
    top: 0.39,
    right: 0.39,
    bottom: 0.39,
    left: 0.39,
  });
  const wide = shared.normalizeResumePdfSettings({
    ...settings,
    customized: true,
    margins: { top: 20, right: 20, bottom: 20, left: 20 },
  });
  assert.equal(shared.resumePdfMarginsInches(wide).top, 0.79);
  assert.equal(shared.resumePdfPaperSize("A4").widthMm, 210);
  assert.equal(shared.resumePdfPaperSize("B5").heightMm, 250);
  assert.equal(shared.resumePdfPaperSize("Letter").widthMm, 215.9);
});

await check("store：跟随主题 / 自定义保留 / 恢复默认 / 文件 0600 / 工作空间隔离", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p23-"));
  const wsA = workspacePaths(root, "ws_aaaaaaaaaaaa");
  const wsB = workspacePaths(root, "ws_bbbbbbbbbbbb");
  ensureWorkspaceDirs(wsA);
  ensureWorkspaceDirs(wsB);

  const a = new ResumePdfStore(wsA);
  assert.equal(a.get("mint").lineHeight, 1.6);
  assert.equal(a.get("navy").lineHeight, 1.64);

  const custom = shared.normalizeResumePdfSettings({
    ...shared.defaultResumePdfSettings("mint"),
    customized: true,
    fontSize: 13,
  });
  a.save(custom, "mint");
  assert.equal(a.get("mint").fontSize, 13);
  // 改过之后换主题也不被默认值覆盖。
  assert.equal(a.get("navy").fontSize, 13);
  const mode = fs.statSync(wsA.resumePdf).mode & 0o777;
  assert.equal(mode, 0o600);

  a.save(shared.defaultResumePdfSettings("mint"), "mint");
  assert.equal(a.get("mint").customized, false);
  assert.equal(a.get("navy").fontSize, 14);

  const b = new ResumePdfStore(wsB);
  assert.equal(b.get("mint").customized, false);
  assert.equal(b.get("mint").fontSize, 14);
  fs.rmSync(root, { recursive: true, force: true });
});

await check("PDF 页数解析：/Type /Page 计数，忽略 /Type /Pages", () => {
  const fake = Buffer.from(
    "%PDF-1.7\n1 0 obj << /Type /Pages /Count 3 >> endobj\n" +
      "2 0 obj << /Type /Page /Parent 1 0 R >> endobj\n" +
      "3 0 obj << /Type /Page /Parent 1 0 R >> endobj\n" +
      "4 0 obj << /Type /Page /Parent 1 0 R >> endobj\n%%EOF",
    "latin1",
  );
  assert.equal(layout.countPdfPages(fake), 3);
});

const measureFrom = (fn) => {
  const calls = [];
  const measure = async (settings) => {
    calls.push(settings);
    return fn(settings);
  };
  return { measure, calls };
};

await check("压到一页：字号能解决就只动字号，结果停在最大可行字号", async () => {
  const start = shared.defaultResumePdfSettings("mint");
  const { measure, calls } = measureFrom((s) => (s.fontSize <= 13 ? 1 : 2));
  const result = await layout.fitResumePdfToOnePage(start, measure);
  assert.equal(result.fitted, true);
  assert.equal(result.pages, 1);
  assert.equal(result.settings.fontSize, 13);
  assert.equal(result.settings.lineHeight, start.lineHeight);
  assert.equal(result.settings.blockGap, start.blockGap);
  assert.equal(result.settings.customized, true);
  assert.ok(calls.length > 0);
});

await check("压到一页：字号到下界仍不行就继续压行高", async () => {
  const start = shared.defaultResumePdfSettings("mint");
  const { measure } = measureFrom((s) => {
    if (s.fontSize > 12) return 3;
    if (s.lineHeight > 1.35) return 2;
    return 1;
  });
  const result = await layout.fitResumePdfToOnePage(start, measure);
  assert.equal(result.fitted, true);
  assert.equal(result.settings.fontSize, 12);
  assert.equal(result.settings.lineHeight, 1.35);
});

await check("压到一页：下界仍压不动时回退原设置并如实报页数", async () => {
  const start = shared.normalizeResumePdfSettings({
    ...shared.defaultResumePdfSettings("mint"),
    customized: true,
    fontSize: 15,
  });
  const { measure } = measureFrom(() => 3);
  const result = await layout.fitResumePdfToOnePage(start, measure);
  assert.equal(result.fitted, false);
  assert.equal(result.pages, 3);
  assert.deepEqual(result.settings, start);
});

await check("本来就 1 页：原样返回", async () => {
  const start = shared.defaultResumePdfSettings("mint");
  const { measure } = measureFrom(() => 1);
  const result = await layout.fitResumePdfToOnePage(start, measure);
  assert.equal(result.fitted, true);
  assert.deepEqual(result.settings, start);
});

console.log(`\n${passed} checks passed`);
