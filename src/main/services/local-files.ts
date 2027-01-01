/**
 * 本机文件只读访问（`local_file_list` / `local_file_read` 的后端）。
 *
 * 为什么需要它：Skill 脚本可以读写当前用户的全部文件，产物常常写在任意位置
 * （`/tmp`、脚本工作目录、用户目录……）。以前 Agent 唯一能读回产物的办法是
 * 在 `ego_run` 里 `node:fs` —— 那既绕过了浏览器脚本「只做页面操作」的边界，
 * 又多发一次审批。这里提供只读、逐次审批的读取入口。
 *
 * 边界：
 * - **只读**：没有写 / 删 / 执行 / 新建文件的入口；
 * - 路径接受绝对路径与 `~/` 开头，不限制目录（任意位置），解析 symlink 后展示真实路径；
 * - 文本按字符 offset / maxChars 分段返回，避免一次把大文件塞进上下文；
 * - 二进制 / 图片只返回说明，不读乱码；PDF / DOCX / PPTX / XLSX 沿用上传的文本抽取。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { isImageUploadName } from "@shared/types";

import { extractDocumentText } from "../workspace/uploads";

/** 文本读取的默认 / 上限字符数：大文件用 offset 翻页，默认一页 20000 字符。 */
export const LOCAL_READ_DEFAULT_CHARS = 20_000;
export const LOCAL_READ_MAX_CHARS = 200_000;
/** 单个文件超过这个体积直接拒绝，避免把主进程内存撑爆。 */
export const MAX_LOCAL_READ_BYTES = 64 * 1024 * 1024;
/** 目录清单单次最多返回的条目数。 */
const MAX_LIST_ENTRIES = 300;
const BINARY_SNIFF_BYTES = 8_192;

const DOCUMENT_KINDS: Record<string, string> = {
  ".pdf": "pdf",
  ".docx": "docx",
  ".pptx": "pptx",
  ".xlsx": "xlsx",
};

/** 把模型给的 path 解析成绝对路径（支持 `~/`，拒绝相对路径 / NUL）。 */
export function resolveLocalPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === "") {
    throw new Error("path 不能为空：请给出要读取的本机文件绝对路径（支持 ~/ 开头）。");
  }
  if (trimmed.includes("\0")) throw new Error("path 不能包含 NUL 字符。");
  const expanded =
    trimmed === "~"
      ? os.homedir()
      : trimmed.startsWith("~/")
        ? path.join(os.homedir(), trimmed.slice(2))
        : trimmed;
  if (!path.isAbsolute(expanded)) {
    throw new Error(
      `path 必须是绝对路径（支持 ~/ 开头），收到「${rawPath}」。` +
        "Skill 脚本的产物路径看 skill_run 返回的「工作目录」或脚本 stdout 里的保存路径。",
    );
  }
  return path.resolve(expanded);
}

/** 审批卡片上展示的路径：尽量给出符号链接解析后的真实路径（不存在时退回绝对路径）。 */
export function describeLocalPath(rawPath: string): string {
  try {
    const resolved = resolveLocalPath(rawPath);
    try {
      return fs.realpathSync(resolved);
    } catch {
      return resolved;
    }
  } catch {
    return rawPath.trim();
  }
}

export interface LocalDirEntry {
  name: string;
  kind: "file" | "dir" | "other";
  /** 文件字节数；目录 / 读不到时 null。 */
  size: number | null;
  /** 最后修改时间（ISO）；读不到时 null。 */
  modifiedAt: string | null;
}

export interface LocalDirListing {
  path: string;
  entries: LocalDirEntry[];
  total: number;
  truncated: boolean;
}

/** 列目录（只读）。目录必须存在且是目录。 */
export function listLocalDirectory(rawPath: string): LocalDirListing {
  const resolved = resolveLocalPath(rawPath);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error(`本机路径不存在或无法访问：${resolved}`);
  }
  if (!stat.isDirectory()) {
    throw new Error(`「${resolved}」不是目录。读取文件内容用 local_file_read。`);
  }
  const real = fs.realpathSync(resolved);
  const dirents = fs.readdirSync(real, { withFileTypes: true });
  // 先按名字排序并截断，再对保留的条目 stat：超大目录（/ 、~/Library…）不会逐个同步 stat
  // 把主进程卡住；total 仍是完整条目数，truncated 说明有截断。
  const names = dirents.map((entry) => entry.name).sort((a, b) => a.localeCompare(b));
  const entries: LocalDirEntry[] = names.slice(0, MAX_LIST_ENTRIES).map((name) => {
    const full = path.join(real, name);
    let kind: LocalDirEntry["kind"] = "other";
    let size: number | null = null;
    let modifiedAt: string | null = null;
    try {
      const info = fs.statSync(full);
      kind = info.isDirectory() ? "dir" : info.isFile() ? "file" : "other";
      size = kind === "file" ? info.size : null;
      modifiedAt = info.mtime.toISOString();
    } catch {
      // 悬空软链接 / 权限不足：保留条目名，其它字段留空。
    }
    return { name, kind, size, modifiedAt };
  });
  return {
    path: real,
    entries,
    total: names.length,
    truncated: names.length > MAX_LIST_ENTRIES,
  };
}

export interface LocalFileReadResult {
  path: string;
  kind: string;
  /** 文件字节数。 */
  size: number;
  /** 可读取的文本总字符数（二进制 / 图片说明不含在内，等于说明长度）。 */
  totalChars: number;
  offset: number;
  text: string;
  truncated: boolean;
  /** 还有后续内容时，下一段应从哪个字符开始（否则 null）。 */
  nextOffset: number | null;
}

function looksBinary(filePath: string): boolean {
  let fd: number;
  try {
    fd = fs.openSync(filePath, "r");
  } catch {
    return false;
  }
  try {
    const buf = Buffer.alloc(BINARY_SNIFF_BYTES);
    const read = fs.readSync(fd, buf, 0, buf.length, 0);
    if (read === 0) return false;
    return buf.subarray(0, read).includes(0);
  } finally {
    fs.closeSync(fd);
  }
}

function textKindOf(ext: string): string {
  if (ext === ".md" || ext === ".markdown") return "markdown";
  if (ext === ".json") return "json";
  if (ext === ".csv" || ext === ".tsv") return "csv";
  return "text";
}

/** 读一个本机文件并返回文本（按 offset / maxChars 分段）。只读，不改任何文件。 */
export async function readLocalFile(
  rawPath: string,
  options: { offset?: number; maxChars?: number } = {},
): Promise<LocalFileReadResult> {
  const resolved = resolveLocalPath(rawPath);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error(`本机文件不存在或无法访问：${resolved}`);
  }
  if (stat.isDirectory()) {
    throw new Error(`「${resolved}」是目录，先用 local_file_list 看里面有哪些文件。`);
  }
  if (!stat.isFile()) throw new Error(`只能读取普通文件：${resolved}`);
  if (stat.size > MAX_LOCAL_READ_BYTES) {
    const mb = Math.round(MAX_LOCAL_READ_BYTES / 1024 / 1024);
    throw new Error(
      `「${resolved}」有 ${Math.round(stat.size / 1024 / 1024)}MB，超过 ${mb}MB 读取上限；` +
        "请让脚本只输出需要的部分，或换用脚本做摘要。",
    );
  }
  const real = fs.realpathSync(resolved);
  const base = path.basename(real);
  const ext = path.extname(real).toLowerCase();
  const kb = Math.max(1, Math.round(stat.size / 1024));

  let kind: string;
  let fullText: string;
  if (isImageUploadName(real)) {
    kind = "image";
    fullText =
      `「${base}」是图片（${kb} KB），没有可抽取的文字。` +
      "如果当前模型支持视觉输入，可以请用户在消息里直接上传这张图片。";
  } else if (DOCUMENT_KINDS[ext] !== undefined) {
    kind = DOCUMENT_KINDS[ext]!;
    try {
      fullText = await extractDocumentText(real);
    } catch (cause: unknown) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      throw new Error(`解析「${base}」（${kind}）失败：${reason}`);
    }
  } else if (looksBinary(real)) {
    kind = "binary";
    fullText = `「${base}」是二进制文件（${kb} KB），无法按文本读取。`;
  } else {
    kind = textKindOf(ext);
    fullText = fs.readFileSync(real, "utf8");
  }

  const offset = Math.max(0, Math.floor(options.offset ?? 0));
  const maxChars = Math.min(
    LOCAL_READ_MAX_CHARS,
    Math.max(1, Math.floor(options.maxChars ?? LOCAL_READ_DEFAULT_CHARS)),
  );
  const text = fullText.slice(offset, offset + maxChars);
  const end = offset + text.length;
  const truncated = end < fullText.length;
  return {
    path: real,
    kind,
    size: stat.size,
    totalChars: fullText.length,
    offset,
    text,
    truncated,
    nextOffset: truncated ? end : null,
  };
}

