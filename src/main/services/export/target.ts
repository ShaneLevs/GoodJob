import fs from "node:fs";
import path from "node:path";

import {
  EXPORT_FORMAT_EXTENSIONS,
  EXPORT_MAX_BYTES,
  type ExportFolder,
  type ExportFormat,
} from "@shared/types";

/**
 * 导出落点的安全校验（纯 node:fs / node:path，可脱离 Electron 单测）。
 *
 * 模型只能给「授权目录 key + 子路径 + 文件名」，绝对路径永远由这里拼。四重校验：
 *
 * 1. **目录**：root 必须是用户授权过的目录（由调用方保证），且此刻仍真实存在；
 * 2. **子路径**：按 `/` 或 `\` 分段，每段只允许字母 / 数字 / 汉字 / 空格 / `_ . -`，
 *    拒绝 `..` 与空段，最多 4 层；
 * 3. **不越界**：对最近存在的祖先做 `realpath`，结果必须仍在 root 的真实路径内
 *    （挡「子目录是指向别处的软链接」）；
 * 4. **文件名**：去掉路径分隔符与控制字符，后缀由格式决定，同名不覆盖。
 */

/** 子目录最多几层。 */
const MAX_SUBDIR_DEPTH = 4;
/** 文件名（不含后缀）的字符上限。 */
const MAX_BASE_NAME = 120;
/** 同名自动加 ` (2)` 时最多试到多少。 */
const MAX_DEDUPE = 200;

/** 一段路径允许的字符集合（不跨平台差异；`\ / : * ? " < > |` 与控制字符都挡掉）。 */
const SEGMENT_PATTERN = /^[\p{L}\p{N}\p{M} _.\-]+$/u;
/** 文件名额外允许括号与 & 等常见符号，但仍不含路径分隔符。 */
const BASE_NAME_STRIP = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;

export interface ExportTarget {
  /** 成品所在目录（绝对路径，已经在授权根内）。 */
  dir: string;
  /** 成品文件绝对路径。 */
  filePath: string;
}

/**
 * 解析成品落点：校验子路径、确认不越界、算好一个不冲突的文件名。
 * 只做路径计算，不写盘；写盘走 `writeExportFile`。
 */
export function resolveExportTarget(
  root: ExportFolder,
  subdir: string | undefined,
  fileName: string,
  format: ExportFormat,
): ExportTarget {
  const realRoot = realDirectory(root.path);
  const { dir } = resolveExportDir(realRoot, root.path, subdir);
  const baseName = normalizeBaseName(fileName, format);
  const ext = EXPORT_FORMAT_EXTENSIONS[format];
  return {
    dir,
    filePath: pickFreePath(dir, baseName, ext),
  };
}

/** 只算目录（用于 `export_reveal` 之类的只读场景）。 */
export function resolveExportDir(
  realRoot: string,
  displayRoot: string,
  subdir: string | undefined,
): { dir: string; segments: string[] } {
  const segments = splitSubdir(subdir);
  const dir = segments.length === 0 ? displayRoot : path.join(displayRoot, ...segments);
  const resolved = path.resolve(dir);
  // 子路径本身已经过字符白名单，这里再做一次词法兜底。
  if (!isInside(displayRoot, resolved) && !samePath(displayRoot, resolved)) {
    throw new Error(`导出子路径越界了：${subdir ?? ""}`);
  }
  // 真实路径也必须还在真实根目录内（挡软链接 / 大小写变体）。
  assertExistingAncestorInside(realRoot, resolved);
  return { dir: resolved, segments };
}

/** 把成品写进目标文件：目录 0700、文件 0600，且绝不覆盖已有文件。返回实际写入路径。 */
export function writeExportFile(target: ExportTarget, bytes: Uint8Array): string {
  if (bytes.byteLength > EXPORT_MAX_BYTES) {
    throw new Error(
      `成品超过 ${Math.round(EXPORT_MAX_BYTES / 1024 / 1024)}MB 上限，换个格式或拆成多份再导出。`,
    );
  }
  const existed = fs.existsSync(target.dir);
  fs.mkdirSync(target.dir, { recursive: true, mode: 0o700 });
  if (!existed) {
    try {
      // 只收紧「本次新建」的目录；用户已存在的目录（Downloads / 文稿…）不擅自改权限。
      fs.chmodSync(target.dir, 0o700);
    } catch {
      // 外置盘 / 网盘可能不支持 chmod，不影响写入。
    }
  }

  // `wx` 是最后一道 TOCTOU 兜底：并发或外部抢先建了同名文件就换下一个名字。
  let candidate = target.filePath;
  const ext = path.extname(candidate);
  const base = candidate.slice(0, candidate.length - ext.length);
  for (let index = 0; index <= MAX_DEDUPE; index += 1) {
    try {
      fs.writeFileSync(candidate, bytes, { mode: 0o600, flag: "wx" });
      return candidate;
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw cause;
      candidate = `${base} (${index + 2})${ext}`;
    }
  }
  throw new Error("同名文件太多了，换一个文件名再导出。");
}

/** 只校验目录（write 之前的目标 self-check）。 */
export function realDirectory(folderPath: string): string {
  let real: string;
  try {
    real = fs.realpathSync(folderPath);
  } catch {
    throw new Error(`导出目录不存在了：${folderPath}。去设置里重新选一次。`);
  }
  if (!fs.statSync(real).isDirectory()) throw new Error(`导出目录不是文件夹：${folderPath}`);
  return real;
}

/** 子路径分段：`a/b` → ['a','b']；空 / undefined → []。 */
export function splitSubdir(subdir: string | undefined): string[] {
  if (subdir === undefined) return [];
  const raw = subdir.trim();
  if (raw === "") return [];
  // 绝对路径直接拒绝：不要「剥掉前导 / 之后当相对路径」的静默改写。
  if (path.isAbsolute(raw) || raw.startsWith("/") || raw.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(raw)) {
    throw new Error(`导出子路径必须是相对路径：${subdir}`);
  }
  const normalized = raw.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (normalized === "") return [];
  const segments = normalized.split("/");
  if (segments.length > MAX_SUBDIR_DEPTH) {
    throw new Error(`导出子路径最多 ${MAX_SUBDIR_DEPTH} 层：${subdir}`);
  }
  for (const segment of segments) {
    if (segment === "" || segment === "." || segment === "..") {
      throw new Error(`导出子路径不合法：${subdir}`);
    }
    if (!SEGMENT_PATTERN.test(segment)) {
      throw new Error(`导出子路径含不允许的字符：「${segment}」。`);
    }
  }
  return segments;
}

/** 文件名归一化：去掉路径与控制字符，强制使用格式对应的后缀。 */
export function normalizeBaseName(fileName: string, format: ExportFormat): string {
  const ext = EXPORT_FORMAT_EXTENSIONS[format];
  let name = fileName.replace(BASE_NAME_STRIP, "").replace(/\s+/g, " ").trim();
  // 用户 / 模型可能自己带了后缀：只认最后一个点，且只在它是某个已知导出后缀时剥掉。
  if (name.toLowerCase().endsWith(`.${ext}`)) {
    name = name.slice(0, -(ext.length + 1));
  }
  for (const known of new Set(Object.values(EXPORT_FORMAT_EXTENSIONS))) {
    if (name.toLowerCase().endsWith(`.${known}`)) {
      name = name.slice(0, -(known.length + 1));
      break;
    }
  }
  // Windows 不接受结尾的点与空格。
  name = name.replace(/[. ]+$/g, "").trim();
  if (name === "") throw new Error("文件名是空的：给成品起一个名字再导出。");
  if (name.length > MAX_BASE_NAME) name = name.slice(0, MAX_BASE_NAME).trim();
  return name;
}

/** 从 dir 里找一个还空着的文件名：`报告.pdf` → `报告 (2).pdf`。 */
function pickFreePath(dir: string, baseName: string, ext: string): string {
  let candidate = path.join(dir, `${baseName}.${ext}`);
  if (!fs.existsSync(candidate)) return candidate;
  for (let index = 2; index <= MAX_DEDUPE; index += 1) {
    candidate = path.join(dir, `${baseName} (${index}).${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
  }
  throw new Error("同名文件太多了，换一个文件名再导出。");
}

/**
 * 从 candidate 往上找第一个真实存在的祖先，`realpath` 后必须仍在 realRoot 内。
 *
 * `realRoot` 是 root 的 realpath；candidate 是还没建出来的目标目录。
 * 这样既挡住已存在的软链接子目录，也能处理「目标目录还没 mkdir」的首次导出。
 */
function assertExistingAncestorInside(realRoot: string, candidate: string): void {
  let cursor = path.resolve(candidate);
  for (;;) {
    if (fs.existsSync(cursor)) {
      const real = fs.realpathSync(cursor);
      if (!isInside(realRoot, real) && !samePath(realRoot, real)) {
        throw new Error("导出目录解析到了授权范围之外，已拒绝。");
      }
      return;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) throw new Error("导出目录存在性检查失败。");
    cursor = parent;
  }
}

/** child 是否在 parent 之内（严格子路径，不算 parent 本身）。 */
function isInside(parent: string, child: string): boolean {
  const from = path.resolve(parent);
  const to = path.resolve(child);
  const relative = path.relative(from, to);
  if (relative === "") return true;
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}

function samePath(a: string, b: string): boolean {
  const normalize = (value: string): string =>
    process.platform === "win32" || process.platform === "darwin"
      ? path.resolve(value).toLowerCase()
      : path.resolve(value);
  return normalize(a) === normalize(b);
}
