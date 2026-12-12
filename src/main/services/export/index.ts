import path from "node:path";

import {
  EXPORT_FORMAT_EXTENSIONS,
  EXPORT_MAX_CONTENT_CHARS,
  EXPORT_MAX_ROWS,
  type ExportFolder,
  type ExportFormat,
  type ExportOutput,
  type ExportRequest,
} from "@shared/types";

import { buildCsv } from "./csv";
import { buildDocx, type DocxImage } from "./docx";
import { buildPdf } from "./pdf";
import { resolveExportTarget, writeExportFile } from "./target";
import { buildXlsx } from "./xlsx";

/**
 * Agent 导出的统一入口：任意内容 → 用户授权的目录。
 *
 * 路径解析与越界校验全在 `target.ts`；这里只负责「按格式产出字节」。
 * PDF / Word / Excel / CSV / Markdown / JSON 六个格式共用同一条落盘路径，
 * 目录权限、同名去重、体积上限都只在 `target.ts` 一个地方实现。
 */
export async function exportContent(
  request: ExportRequest,
  folder: ExportFolder,
  subdir?: string,
): Promise<ExportOutput> {
  assertRequest(request);
  const format = request.format;
  const target = resolveExportTarget(folder, subdir, request.fileName, format);
  const bytes = await renderBytes(request);

  const savedTo = writeExportFile(target, bytes);
  return {
    savedTo,
    format,
    fileName: path.basename(savedTo),
    bytes: bytes.byteLength,
  };
}

/** 只判断这个格式要不要正文 / 表格，提前把模型的错误挡在渲染之前。 */
function assertRequest(request: ExportRequest): void {
  if (!Object.hasOwn(EXPORT_FORMAT_EXTENSIONS, request.format)) {
    throw new Error(`不支持的导出格式：${String(request.format)}`);
  }
  const content = request.content ?? "";
  if (content.length > EXPORT_MAX_CONTENT_CHARS) {
    throw new Error(`内容超过 ${EXPORT_MAX_CONTENT_CHARS} 字符上限，请拆成多份导出。`);
  }
  if ((request.rows?.length ?? 0) > EXPORT_MAX_ROWS) {
    throw new Error(`表格有 ${request.rows?.length} 行，超过 ${EXPORT_MAX_ROWS} 行上限。`);
  }

  switch (request.format) {
    case "pdf":
    case "docx":
    case "md":
      if (content.trim() === "") throw new Error("内容是空的：这个格式需要正文。");
      return;
    case "csv":
    case "xlsx":
      if (request.rows === undefined) throw new Error("这个格式需要 rows（表格行）。");
      if (request.rows.length === 0 && (request.columns?.length ?? 0) === 0) {
        throw new Error("表格是空的：至少给一列或一行。");
      }
      return;
    case "json":
      if (content.trim() === "" && (request.rows?.length ?? 0) === 0) {
        throw new Error("JSON 导出需要 content（JSON 文本）或 rows。");
      }
      return;
  }
}

async function renderBytes(request: ExportRequest): Promise<Buffer> {
  switch (request.format) {
    case "pdf":
      return buildPdf(request);
    case "docx":
      return buildDocx(request.content ?? "", {
        title: request.title,
        images: parseImages(request.imageUrls),
      });
    case "xlsx":
      return buildXlsx(request.title ?? request.fileName, request.columns ?? [], request.rows ?? []);
    case "csv":
      return Buffer.from(buildCsv(request.columns ?? [], request.rows ?? []), "utf8");
    case "md":
      return Buffer.from(request.content ?? "", "utf8");
    case "json":
      return Buffer.from(buildJson(request), "utf8");
  }
}

/** JSON：给了非空 rows 就导出 rows，否则把 content 当 JSON 文本先校验再格式化。 */
function buildJson(request: ExportRequest): string {
  if ((request.rows?.length ?? 0) > 0) {
    return `${JSON.stringify(request.rows, null, 2)}\n`;
  }
  try {
    return `${JSON.stringify(JSON.parse(request.content ?? ""), null, 2)}\n`;
  } catch {
    throw new Error("content 不是合法的 JSON，检查一下再导出。");
  }
}

/** 正文里的图片 data URL → docx 需要的 Buffer（只收 png / jpg）。 */
function parseImages(urls: Record<string, string> | undefined): Record<string, DocxImage> | undefined {
  if (urls === undefined) return undefined;
  const images: Record<string, DocxImage> = {};
  for (const [key, url] of Object.entries(urls)) {
    const match = /^data:image\/(png|jpeg|jpg);base64,(.+)$/i.exec(url);
    if (match === null) continue;
    const kind = match[1]?.toLowerCase();
    const type: DocxImage["type"] = kind === "png" ? "png" : "jpg";
    images[key] = { type, data: Buffer.from(match[2] ?? "", "base64") };
  }
  return Object.keys(images).length > 0 ? images : undefined;
}

/** 给工具层用的格式清单（有些格式需要正文、有些需要表格）。 */
export const EXPORT_FORMAT_HINTS: Record<
  ExportFormat,
  { needsContent: boolean; needsRows: boolean; extension: string }
> = {
  pdf: { needsContent: true, needsRows: false, extension: "pdf" },
  docx: { needsContent: true, needsRows: false, extension: "docx" },
  md: { needsContent: true, needsRows: false, extension: "md" },
  csv: { needsContent: false, needsRows: true, extension: "csv" },
  xlsx: { needsContent: false, needsRows: true, extension: "xlsx" },
  json: { needsContent: false, needsRows: false, extension: "json" },
};
