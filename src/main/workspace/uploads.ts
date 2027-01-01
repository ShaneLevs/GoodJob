/**
 * 上传只有工作空间 `uploads/` 一个根目录，但**按对话分割**：每个对话 key 一个子目录
 * （`uploads/<encodeURIComponent(key)>/`），互不可见。主 Agent、子 agent（读发起对话的
 * 目录）与面试（`interview:<id>` 自己的目录）都走这一套。
 *
 * 旧版把所有文件平铺在 `uploads/` 根下；启动时按会话消息里的 `data-upload` 引用
 * 把老文件迁进各自对话目录（见 `migrateConversationUploads`）。
 *
 * 上传只落盘、不解析：正文留给 Agent 用 upload_list / upload_read 按需读
 * （对话里只出现文件名，不塞全文）。图片（png / jpg / jpeg）额外提供
 * 缩略图与视觉模型的读取入口，原文件同样只落盘、不预先解析。
 */
import fs from "node:fs";
import path from "node:path";

import { nativeImage } from "electron";

import {
  isImageUploadName,
  isSupportedUploadName,
  MAX_UPLOAD_BYTES,
  UPLOAD_FORMAT_HINT,
  type UploadedFileMeta,
} from "@shared/types";

import { ensureDir } from "./paths";

/** 工具读取上传文件时的文本上限，防止巨型文本撑爆上下文。 */
const READ_TEXT_LIMIT = 300_000;
/** 图片解码上限：超过就不读进内存，避免原图撑爆主进程。 */
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/**
 * 落盘前的统一校验：大小上限 + 扩展名白名单。
 * 文件选择框（「+」）有系统过滤器，粘贴路径没有——两边都走这一层才一致。
 */
function assertUploadable(name: string, size: number): void {
  if (size > MAX_UPLOAD_BYTES) {
    throw new Error(`文件超过 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB 上限`);
  }
  if (!isSupportedUploadName(name)) {
    throw new Error(`不支持的文件格式：「${name}」。只收 ${UPLOAD_FORMAT_HINT}。`);
  }
}

/** 对话 key → 该对话自己的上传目录（`uploads/<encodeURIComponent(key)>/`）。 */
export function conversationUploadDir(uploadsRoot: string, key: string): string {
  const safe = sanitizeUploadName(key);
  return path.join(uploadsRoot, encodeURIComponent(safe));
}

/** 永久删除对话时清掉它自己的上传目录（归档不删，恢复后还能看）。 */
export function removeConversationUploadDir(uploadsRoot: string, key: string): void {
  let dir: string;
  try {
    dir = conversationUploadDir(uploadsRoot, key);
  } catch {
    return;
  }
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // 清理失败不影响对话删除。
  }
}

/**
 * 旧数据迁移：把平铺在 `uploads/` 根下的文件按会话消息里的 `data-upload` 引用
 * 移进对应对话目录。同名文件可能被多条对话引用（理论上不存在），多出来的复制一份。
 * 没被任何对话引用的根文件原样留在根下（比如残留在待发状态的上传），不擅自归属。
 */
export function migrateConversationUploads(uploadsRoot: string, conversationsDir: string): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(uploadsRoot, { withFileTypes: true });
  } catch {
    return;
  }
  const legacyFiles = entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
  if (legacyFiles.length === 0) return;

  const owners = new Map<string, string[]>();
  let conversationFiles: string[];
  try {
    conversationFiles = fs.readdirSync(conversationsDir);
  } catch {
    return;
  }
  for (const fileName of conversationFiles) {
    if (!fileName.endsWith(".json")) continue;
    if (fileName === "threads.json" || fileName.endsWith(".inbox.json")) continue;
    let key: string;
    try {
      key = decodeURIComponent(fileName.slice(0, -".json".length));
    } catch {
      continue;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(conversationsDir, fileName), "utf8"));
    } catch {
      continue;
    }
    if (typeof raw !== "object" || raw === null) continue;
    const messages = (raw as { messages?: unknown }).messages;
    if (!Array.isArray(messages)) continue;
    for (const message of messages) {
      if (typeof message !== "object" || message === null) continue;
      const parts = (message as { parts?: unknown }).parts;
      if (!Array.isArray(parts)) continue;
      for (const part of parts) {
        if (typeof part !== "object" || part === null) continue;
        const typed = part as { type?: unknown; data?: unknown };
        if (typed.type !== "data-upload") continue;
        const uploadedName = (typed.data as { fileName?: unknown } | null | undefined)?.fileName;
        if (typeof uploadedName !== "string") continue;
        const list = owners.get(uploadedName) ?? [];
        if (!list.includes(key)) list.push(key);
        owners.set(uploadedName, list);
      }
    }
  }
  if (owners.size === 0) return;

  for (const fileName of legacyFiles) {
    const keys = owners.get(fileName);
    if (keys === undefined || keys.length === 0) continue;
    const source = path.join(uploadsRoot, fileName);
    for (let index = 0; index < keys.length; index += 1) {
      let dir: string;
      try {
        dir = conversationUploadDir(uploadsRoot, keys[index]!);
      } catch {
        continue;
      }
      try {
        ensureDir(dir);
        const targetName = dedupeFileName(dir, sanitizeUploadName(fileName));
        const target = path.join(dir, targetName);
        if (index === 0) fs.renameSync(source, target);
        else fs.copyFileSync(source, target);
        fs.chmodSync(target, 0o600);
      } catch {
        // 单个文件迁移失败留在原处，下次启动再试。
        if (index === 0) break;
      }
    }
  }
}

/** 把所选文件原样复制进上传目录，返回落盘回执（同名不覆盖）。 */
export function saveUploadFile(dir: string, srcPath: string): UploadedFileMeta {
  const originalName = sanitizeUploadName(path.basename(srcPath));
  const size = fs.statSync(srcPath).size;
  assertUploadable(originalName, size);

  ensureDir(dir);
  const fileName = dedupeFileName(dir, originalName);
  const dest = path.join(dir, fileName);
  fs.copyFileSync(srcPath, dest);
  fs.chmodSync(dest, 0o600);
  return { fileName, size: fs.statSync(dest).size };
}

/**
 * 把粘贴进输入框的文件写进上传目录。
 *
 * 渲染层没有文件系统路径（Electron 32 起 `File.path` 已移除），所以内容随 IPC
 * 一起发过来；落点、命名、白名单、大小上限与「+」上传完全共用。
 */
export function saveUploadBytes(
  dir: string,
  fileName: string,
  bytes: Uint8Array,
): UploadedFileMeta {
  const safe = sanitizeUploadName(fileName);
  assertUploadable(safe, bytes.byteLength);

  ensureDir(dir);
  const target = dedupeFileName(dir, safe);
  const dest = path.join(dir, target);
  fs.writeFileSync(dest, bytes, { mode: 0o600 });
  return { fileName: target, size: fs.statSync(dest).size };
}

/**
 * 上传目录里的图片 → data URL（对话缩略图与视觉模型共用）。
 * 只认上传目录内的 png / jpg / jpeg；realpath 防越界，超过 maxWidth 时等比缩小。
 * 文件不存在、越界、过大或解不出来时返回 null。
 */
export function readUploadImageDataUrl(
  dir: string,
  fileName: string,
  maxWidth: number,
): string | null {
  let safe: string;
  try {
    safe = sanitizeUploadName(fileName);
  } catch {
    return null;
  }
  if (!isImageUploadName(safe)) return null;

  let realDir: string;
  let realFile: string;
  let stat: fs.Stats;
  try {
    realDir = fs.realpathSync(dir);
    realFile = fs.realpathSync(path.join(dir, safe));
    stat = fs.statSync(realFile);
  } catch {
    return null;
  }
  if (!realFile.startsWith(`${realDir}${path.sep}`)) return null;
  if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) return null;

  const image = nativeImage.createFromPath(realFile);
  if (image.isEmpty()) return null;
  const scaled =
    image.getSize().width > maxWidth
      ? image.resize({ width: maxWidth, quality: "good" })
      : image;
  const isPng = path.extname(realFile).toLowerCase() === ".png";
  const bytes = isPng ? scaled.toPNG() : scaled.toJPEG(85);
  return `data:image/${isPng ? "png" : "jpeg"};base64,${bytes.toString("base64")}`;
}

/** 上传目录里的文件清单，最近上传的排前面。 */
export function listUploadFiles(dir: string): UploadedFileMeta[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => {
      let size = 0;
      let mtime = 0;
      try {
        const stat = fs.statSync(path.join(dir, entry.name));
        size = stat.size;
        mtime = stat.mtimeMs;
      } catch {
        // 文件刚好被删掉：保底还能展示名字。
      }
      return { fileName: entry.name, size, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime)
    .map(({ fileName, size }) => ({ fileName, size }));
}

/** Agent 的读取工具：PDF / DOCX / PPTX / XLSX 抽纯文本，Markdown / 文本 / CSV 返回原文。 */
export async function readUploadFile(
  dir: string,
  fileName: string,
): Promise<{ fileName: string; kind: string; text: string }> {
  const safe = sanitizeUploadName(fileName);
  const file = path.join(dir, safe);
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    throw new Error(`上传目录里没有「${safe}」。可用 upload_list 查看已上传的文件。`);
  }

  const ext = path.extname(safe).toLowerCase();
  // 图片没有可抽取的文本：把二进制按 UTF-8 读出来只会是一串乱码。
  if (isImageUploadName(safe)) {
    const size = fs.statSync(file).size;
    return {
      fileName: safe,
      kind: "image",
      text: `「${safe}」是图片（${Math.max(1, Math.round(size / 1024))} KB），没有可抽取的文字。如果当前模型支持视觉输入，图片会随用户消息一起提供；直接描述你看到的内容即可。`,
    };
  }

  const text = await extractDocumentText(file);
  const kind =
    ext === ".pdf"
      ? "pdf"
      : ext === ".docx"
        ? "docx"
        : ext === ".pptx"
          ? "pptx"
          : ext === ".xlsx"
            ? "xlsx"
            : ext === ".md" || ext === ".markdown"
              ? "markdown"
              : "text";
  return {
    fileName: safe,
    kind,
    text:
      text.length > READ_TEXT_LIMIT
        ? `${text.slice(0, READ_TEXT_LIMIT)}\n…（内容过长，已截断）`
        : text,
  };
}

/** 实体 id 进路径前的兜底：不合法的段直接抛错，免得拼出目录穿越。 */
export function safeSegment(id: string): string {
  if (id === "" || id === "." || id === ".." || id.includes("/") || id.includes("\\")) {
    throw new Error(`不合法的 id：${id}`);
  }
  return id;
}

/**
 * 上传文件名：保留中文/字母/数字/点/连字符/下划线/空格，禁掉路径分隔符、控制字符
 * 和过长的名字；不合法时抛错（上传和工具读取共用同一套规则）。
 */
function sanitizeUploadName(name: string): string {
  const trimmed = name.trim();
  if (
    trimmed === "" ||
    trimmed.length > 200 ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    /[\u0000-\u001f]/.test(trimmed)
  ) {
    throw new Error(`不合法的文件名：${name}`);
  }
  return trimmed;
}

/** 同名不覆盖：目录里已有 a.pdf 时，第二次落盘变成 a-2.pdf、第三次 a-3.pdf。 */
function dedupeFileName(dir: string, fileName: string): string {
  if (!fs.existsSync(path.join(dir, fileName))) return fileName;
  const ext = path.extname(fileName);
  const base = ext === "" ? fileName : fileName.slice(0, -ext.length);
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}${ext}`;
    if (!fs.existsSync(path.join(dir, candidate))) return candidate;
  }
}

/** 本地 / 上传文件 → 纯文本。PDF 用 unpdf，DOCX 用 mammoth，PPTX 读 DrawingML，XLSX 用 exceljs，其余按 UTF-8 文本读。 */
export async function extractDocumentText(filePath: string): Promise<string> {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".pdf") {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(fs.readFileSync(filePath)));
    const { text } = await extractText(pdf, { mergePages: true });
    return text;
  }
  if (ext === ".docx") {
    // mammoth 是 CJS：命名导出经 cjs-module-lexer 不一定可见，兜底走 default。
    const module = await import("mammoth");
    const mammoth = module.default ?? module;
    const result = await mammoth.extractRawText({ path: filePath });
    return result.value;
  }
  if (ext === ".pptx") return extractPptxText(filePath);
  if (ext === ".xlsx") return extractXlsxText(filePath);
  return fs.readFileSync(filePath, "utf8");
}

/** 从 PowerPoint（.pptx）的 OOXML 里按页抽文字：<a:t> 文本节点 + <a:br/> 换行。 */
async function extractPptxText(filePath: string): Promise<string> {
  const module = await import("jszip");
  const JSZip = module.default ?? module;
  let zip: Awaited<ReturnType<typeof JSZip.loadAsync>>;
  try {
    zip = await JSZip.loadAsync(fs.readFileSync(filePath));
  } catch (cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`解析 PowerPoint 失败：${reason}`);
  }
  const numbered = (pattern: RegExp): Array<{ index: number; path: string }> =>
    Object.keys(zip.files)
      .map((name) => {
        const match = pattern.exec(name);
        return match === null ? null : { index: Number(match[1]), path: name };
      })
      .filter((item): item is { index: number; path: string } => item !== null)
      .sort((a, b) => a.index - b.index);

  const parts: string[] = [];
  for (const slide of numbered(/^ppt\/slides\/slide(\d+)\.xml$/)) {
    const xml = await zip.file(slide.path)!.async("string");
    const text = slideXmlToText(xml);
    if (text.trim() !== "") parts.push(`## 第 ${slide.index} 张幻灯片\n${text.trimEnd()}`);
  }
  for (const note of numbered(/^ppt\/notesSlides\/notesSlide(\d+)\.xml$/)) {
    const xml = await zip.file(note.path)!.async("string");
    const text = slideXmlToText(xml);
    if (text.trim() !== "") parts.push(`## 备注 ${note.index}\n${text.trimEnd()}`);
  }
  return parts.length > 0
    ? parts.join("\n\n")
    : "（这份演示文稿里没有可抽取的文字，可能只有图片或图形。）";
}

function slideXmlToText(xml: string): string {
  const paragraphs = xml.match(/<a:p(?:\s[^>]*)?>[\s\S]*?<\/a:p>/g) ?? [];
  const lines = paragraphs.map((paragraph) => {
    const pieces: string[] = [];
    const tokens = /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\b[^>]*\/?>/g;
    let match: RegExpExecArray | null;
    while ((match = tokens.exec(paragraph)) !== null) {
      if (match[0].startsWith("<a:br")) pieces.push("\n");
      else pieces.push(decodeXmlEntities(match[1] ?? ""));
    }
    return pieces.join("");
  });
  return lines.join("\n");
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** 从 Excel（.xlsx）里按工作表抽单元格文本，制表符分列、换行分行。 */
async function extractXlsxText(filePath: string): Promise<string> {
  const module = await import("exceljs");
  const ExcelJS = module.default ?? module;
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(
      fs.readFileSync(filePath) as unknown as Parameters<typeof workbook.xlsx.load>[0],
    );
  } catch (cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`解析 Excel 失败：${reason}`);
  }
  const parts: string[] = [];
  workbook.eachSheet((sheet) => {
    const rows: string[] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = [];
      row.eachCell({ includeEmpty: true }, (cell) => {
        cells.push(cellValueText(cell.value));
      });
      if (cells.some((item) => item !== "")) rows.push(cells.join("\t").replace(/\t+$/, ""));
    });
    parts.push(`## 工作表：${sheet.name}\n${rows.join("\n")}`);
  });
  return parts.length > 0 ? parts.join("\n\n") : "（这份表格里没有可抽取的文字。）";
}

function cellValueText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.richText)) {
      return record.richText
        .map((item) => (typeof item === "object" && item !== null ? String((item as { text?: unknown }).text ?? "") : String(item)))
        .join("");
    }
    if ("text" in record && record.text !== undefined) return cellValueText(record.text);
    if ("result" in record) return cellValueText(record.result);
    if ("formula" in record && record.formula !== undefined) {
      const result = cellValueText(record.result);
      return result !== "" ? result : `=${String(record.formula)}`;
    }
    if ("error" in record) return String(record.error ?? "");
  }
  return String(value);
}
