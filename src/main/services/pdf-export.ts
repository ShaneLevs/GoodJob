import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";

import { BrowserWindow, dialog } from "electron";

import {
  defaultResumePdfSettings,
  normalizeResumePdfSettings,
  resumePdfMarginsInches,
  resumePdfPaperSize,
  resolvePdfRenderLayout,
  type PdfExportPayload,
  type PdfExportResult,
  type PdfFitResult,
  type PdfPreviewResult,
  type ResumePdfSettings,
} from "@shared/types";

import { countPdfPages, fitResumePdfToOnePage } from "./resume-pdf-layout";

/*
 * 简历 / 定制稿 PDF 导出（P2）：
 *
 *   1. 起一个隐藏（不 show）的离屏 BrowserWindow，加载渲染入口的「导出路由」；
 *   2. 等渲染层把 `window.__goodjobRenderExport(markdown, templateId)` 注册好；
 *   3. 调它排版（内部就是 MarkdownPreview + 模板 CSS，resolve 前会等 document.fonts.ready）；
 *   4. webContents.printToPDF（A4 / printBackground / margins，@page 与分页避规在模板 CSS 里）；
 *   5. dialog.showSaveDialog 让用户挑目录，落盘后关窗。
 *
 * —— 与渲染层导出路由的约定（渲染层实现见下一期，契约先写死在这里）——
 *   - URL：dev = `${ELECTRON_RENDERER_URL}#export`；prod = loadFile(out/renderer/index.html,
 *     { hash: "export" })。main.tsx 看到 `location.hash === "#export"` 时【不挂 App】，
 *     只往 #root 里渲染 MarkdownPreview（排版复用预览管线，零新依赖）。
 *   - 渲染层注册全局函数：`window.__goodjobRenderExport(markdown: string, templateId?:
 *     string, imageUrls?: Record<string, string> | null): Promise<void>`——渲染完成、
 *     字体与图片就绪后 resolve。导出路由不需要 preload（不碰 window.goodjob），
 *     所以这个窗口故意不给 preload。
 *   - main 用 executeJavaScript 调它：被调表达式是写死的函数调用，Markdown 与模板 id
 *     只作为 JSON 字符串参数传进去，不 eval 用户内容。
 *   - 模板放渲染层 `components/document/templates/`（一个 CSS 文件一套主题，`?inline` 注入）；打印相关规则
 *     （@page、break-inside 避规、纸面去阴影）也 scoped 在模板 CSS 里，不进 globals.css。
 */

/** 等导出路由就绪的上限：dev 下首编译可能慢一点。 */
const ROUTE_READY_TIMEOUT_MS = 15_000;
/** 渲染层调用约定的名字（见文件头注释）。 */
const RENDER_EXPORT_FN = "window.__goodjobRenderExport";

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * 导出到用户自选位置（界面上的「导出 PDF」）：渲染完弹保存对话框。
 * 取消返回 null——调用方不要把「取消」当失败。
 */
export async function exportPdf(
  parent: BrowserWindow | null,
  payload: PdfExportPayload,
): Promise<PdfExportResult | null> {
  const pdf = await renderPdf(payload);
  const savedTo = await askWhereToSave(parent, payload.fileName);
  if (savedTo === null) return null;
  // 用户自选目录里的成品文件：按私有文件处理（0600），与工作空间数据一致。
  fs.writeFileSync(savedTo, pdf, { mode: 0o600 });
  return { savedTo };
}

/**
 * 渲染成 PDF 并**直接写到指定文件**（工作空间 `cache/exports/`），不弹对话框。
 *
 * 给 Agent 的 `resume_pdf_export` 用：生成一份待上传的附件简历，路径由 main
 * 决定，上传动作（`browser_act` 的 upload）只认这个目录里的文件名。
 */
export async function exportPdfToFile(
  payload: PdfExportPayload,
  targetPath: string,
): Promise<string> {
  const pdf = await renderPdf(payload);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(targetPath, pdf, { mode: 0o600 });
  return targetPath;
}

/** 起隐藏窗口渲染 + printToPDF，返回 PDF 字节（保存方式由调用方决定）。 */
export async function renderPdfBytes(payload: PdfExportPayload): Promise<Buffer> {
  return renderPdf(payload);
}

/** 预览：和导出走同一条管线，返回 PDF 字节与真实页数（弹层用它分页预览）。 */
export async function previewPdf(payload: PdfExportPayload): Promise<PdfPreviewResult> {
  const pdf = await renderPdf(payload);
  return { pages: countPdfPages(pdf), data: new Uint8Array(pdf) };
}

/**
 * 「压到一页」：在 main 里按同一管线反复排版数页，
 * 使用户停留在真正能收敛的那一档参数上。
 */
export async function fitPdfToOnePage(payload: PdfExportPayload): Promise<PdfFitResult> {
  const templateId = payload.templateId ?? undefined;
  const start =
    payload.layout === undefined
      ? defaultResumePdfSettings(templateId)
      : normalizeResumePdfSettings(payload.layout, templateId);
  return fitResumePdfToOnePage(start, async (settings) => {
    const pdf = await renderPdf({ ...payload, layout: settings });
    return countPdfPages(pdf);
  });
}

/** 本次渲染实际使用的版式：payload 带就用，否则跟随当前模板默认。 */
function resolveLayout(payload: PdfExportPayload): ResumePdfSettings {
  return payload.layout === undefined
    ? defaultResumePdfSettings(payload.templateId)
    : normalizeResumePdfSettings(payload.layout, payload.templateId);
}

async function renderPdf(payload: PdfExportPayload): Promise<Buffer> {
  if (payload.markdown.trim() === "") throw new Error("内容是空的，没有可导出的东西。");

  const settings = resolveLayout(payload);
  const renderLayout = resolvePdfRenderLayout(settings, payload.templateId);
  const paper = resumePdfPaperSize(settings.paper);
  const margins = resumePdfMarginsInches(settings);

  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // 导出路由只做纯渲染，不需要 preload 桥。
    },
  });

  try {
    await loadExportRoute(win);
    await waitForExportRoute(win);
    await win.webContents.executeJavaScript(
      `${RENDER_EXPORT_FN}(${JSON.stringify(payload.markdown)}, ${JSON.stringify(payload.templateId ?? null)}, ${JSON.stringify(payload.imageUrls ?? null)}, ${JSON.stringify(renderLayout)})`,
      true,
    );

    // A4 / Letter / A5 直接用 Electron 的内置纸型，保证与 0.3.9 的默认 A4 完全一致；
    // B5 不在内置清单里，用英寸对象（PrintToPDFOptions.pageSize 的长度单位是英寸）。
    const pageSize: Electron.PrintToPDFOptions["pageSize"] =
      paper.id === "B5"
        ? { width: paper.widthMm / 25.4, height: paper.heightMm / 25.4 }
        : paper.id;

    const pdf = await win.webContents.printToPDF({
      pageSize,
      printBackground: true,
      margins: {
        top: margins.top,
        bottom: margins.bottom,
        left: margins.left,
        right: margins.right,
      },
    });

    return pdf;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}

/** dev 走 Vite dev server，打包后走 bundle 里的 index.html；都带上 #export 路由。 */
async function loadExportRoute(win: BrowserWindow): Promise<void> {
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl !== undefined) {
    await win.loadURL(`${devUrl}#export`);
    return;
  }
  await win.loadFile(path.join(here, "../renderer/index.html"), { hash: "export" });
}

/** 轮询等渲染层注册好导出函数（resolve 由渲染层的轮询 Promise 完成，超时在这里兜底）。 */
async function waitForExportRoute(win: BrowserWindow): Promise<void> {
  const probe =
    `typeof ${RENDER_EXPORT_FN} === "function" ? Promise.resolve(true) : ` +
    `new Promise((resolve) => { const timer = setInterval(() => { ` +
    `if (typeof ${RENDER_EXPORT_FN} === "function") { clearInterval(timer); resolve(true); } }, 50); })`;
  const timeout = new Promise<never>((_, reject) => {
    setTimeout(
      () => reject(new Error("导出路由未就绪（渲染层还没实现 #export 路由）")),
      ROUTE_READY_TIMEOUT_MS,
    );
  });
  await Promise.race([win.webContents.executeJavaScript(probe, true), timeout]);
}

/** 保存对话框：预填文件名（去掉路径分隔符防拼接），取消返回 null。 */
async function askWhereToSave(parent: BrowserWindow | null, fileName?: string): Promise<string | null> {
  const safeName = (fileName ?? "简历").replace(/[/\\]/g, "").trim();
  const options = {
    title: "导出 PDF",
    defaultPath: `${safeName === "" ? "简历" : safeName}.pdf`,
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  };
  const picked =
    parent === null || parent.isDestroyed()
      ? await dialog.showSaveDialog(options)
      : await dialog.showSaveDialog(parent, options);
  if (picked.canceled || picked.filePath === undefined || picked.filePath === "") return null;
  return picked.filePath;
}
