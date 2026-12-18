import fs from "node:fs";
import path from "node:path";

import {
  BUILTIN_SKILL_NAMES,
  type SkillFileInfo,
  type SkillFileInput,
  type SkillInfo,
} from "@shared/types";

import { ensureDir, type WorkspacePaths } from "../workspace/paths";

const SKILL_FILE = "SKILL.md";
const MAX_SKILL_NAME = 64;
/** 一个 Skill 最多展示 / 读取多少个文件，防止拖一个巨型目录把上下文撑爆。 */
const MAX_FILES = 100;
/** 单个文本文件上限（超出跳过，不读进内存）。 */
const MAX_FILE_BYTES = 512 * 1024;
/** 导入整个 Skill 目录的总大小上限。 */
const MAX_IMPORT_BYTES = 20 * 1024 * 1024;
const MAX_IMPORT_FILES = 300;

const RESERVED_NAMES = new Set<string>(BUILTIN_SKILL_NAMES);

const NAME_PATTERN = /^[\p{L}\p{N}][\p{L}\p{N}._-]*$/u;

function clip(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}…`;
}

function normalizeName(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("Skill 名称必须是文本。");
  const name = raw.trim();
  if (name === "") throw new Error("Skill 名称不能为空。");
  if (name.length > MAX_SKILL_NAME) {
    throw new Error(`Skill 名称不能超过 ${MAX_SKILL_NAME} 个字符。`);
  }
  if (!NAME_PATTERN.test(name) || name.includes("..")) {
    throw new Error(
      `不合法的 Skill 名称「${name}」：只能用中英文、数字、点、短横线、下划线，且不能以符号开头。`,
    );
  }
  if (RESERVED_NAMES.has(name)) {
    throw new Error(`「${name}」是内置 Skill 的名字，请换一个名称。`);
  }
  return name;
}

interface Frontmatter {
  data: Record<string, string>;
  body: string;
}

function stripQuotes(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return trimmed.slice(1, -1).trim();
    }
  }
  return trimmed;
}

/** 极简 frontmatter 解析：只认 `key: value` 单行（够 SKILL.md 的 name/title/description 用）。 */
function parseFrontmatter(content: string): Frontmatter {
  const text = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) return { data: {}, body: text };
  const end = text.indexOf("\n---", 4);
  if (end < 0) return { data: {}, body: text };
  const header = text.slice(4, end);
  const rest = text.slice(end + 4).replace(/^\n/, "");
  const data: Record<string, string> = {};
  for (const line of header.split("\n")) {
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line.trim());
    if (match === null) continue;
    data[match[1]!.toLowerCase()] = stripQuotes(match[2] ?? "");
  }
  return { data, body: rest };
}

function summarizeBody(body: string): string {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const collected: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") {
      if (collected.length > 0) break;
      continue;
    }
    if (trimmed.startsWith("#")) continue;
    collected.push(trimmed);
  }
  return clip(collected.join(" "), 200);
}

function metadataFromContent(name: string, content: string): { title: string; summary: string } {
  const { data, body } = parseFrontmatter(content);
  const heading = /^#\s+(.+)$/m.exec(body)?.[1]?.trim();
  const title = clip(data.title || heading || data.name || name, 80);
  const summary = clip(data.description || data.summary || summarizeBody(body) || "用户 Skill", 200);
  return { title, summary };
}

function isInside(base: string, candidate: string): boolean {
  const rel = path.relative(base, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function readTextIfSafe(file: string, baseDir: string): string | null {
  let stat: fs.Stats;
  let real: string;
  try {
    real = fs.realpathSync(file);
    if (!isInside(baseDir, real)) return null;
    stat = fs.statSync(real);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
  let buffer: Buffer;
  try {
    buffer = fs.readFileSync(real);
  } catch {
    return null;
  }
  // 二进制文件（含 NUL）不读进 Skill 列表，避免乱码与上下文浪费。
  if (buffer.subarray(0, 4096).includes(0)) return null;
  return buffer.toString("utf8");
}

function readSkillDir(base: string, name: string): SkillInfo | null {
  const skillDir = path.join(base, name);
  let realDir: string;
  try {
    const realBase = fs.realpathSync(base);
    realDir = fs.realpathSync(skillDir);
    if (!isInside(realBase, realDir) || realDir === realBase) return null;
    if (!fs.statSync(realDir).isDirectory()) return null;
  } catch {
    return null;
  }
  const main = readTextIfSafe(path.join(realDir, SKILL_FILE), realDir);
  if (main === null) return null;

  const files: SkillFileInfo[] = [{ path: SKILL_FILE, content: main }];
  let total = 1;
  const walk = (relDir: string): void => {
    if (files.length >= MAX_FILES) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(realDir, relDir), { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (files.length >= MAX_FILES) return;
      if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
      const rel = relDir === "" ? entry.name : `${relDir}/${entry.name}`;
      if (rel === SKILL_FILE) continue;
      if (entry.isDirectory()) {
        walk(rel);
        continue;
      }
      if (!entry.isFile()) continue;
      const content = readTextIfSafe(path.join(realDir, rel), realDir);
      if (content === null) continue;
      files.push({ path: rel, content });
      total += 1;
      if (total >= MAX_FILES) return;
    }
  };
  walk("");

  const { title, summary } = metadataFromContent(name, main);
  return { name, title, summary, files };
}

function normalizeRelativeFile(rawPath: unknown): string {
  if (typeof rawPath !== "string") throw new Error("Skill 文件路径必须是文本。");
  const normalized = rawPath.trim().replace(/\\/g, "/").replace(/^\.?\//, "");
  if (
    normalized === "" ||
    normalized.startsWith("/") ||
    normalized === "." ||
    normalized === ".." ||
    normalized.includes("\0") ||
    normalized.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    throw new Error(`不合法的 Skill 文件路径：${String(rawPath)}`);
  }
  return normalized;
}

function writeExtraFiles(dir: string, files: readonly SkillFileInput[]): void {
  for (const file of files) {
    const rel = normalizeRelativeFile(file.path);
    if (rel === SKILL_FILE) {
      throw new Error(`SKILL.md 请写在 content 字段里，不要放进 files。`);
    }
    if (typeof file.content !== "string" || file.content.length > MAX_FILE_BYTES) {
      throw new Error(`Skill 文件「${rel}」内容为空或超过 ${MAX_FILE_BYTES} 字节上限。`);
    }
    const target = path.join(dir, rel);
    if (!isInside(dir, target)) throw new Error(`不合法的 Skill 文件路径：${rel}`);
    ensureDir(path.dirname(target));
    fs.writeFileSync(target, file.content, { mode: 0o600 });
    fs.chmodSync(target, 0o600);
  }
}

function normalizeContent(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new Error("SKILL.md 内容不能为空。");
  }
  if (raw.length > MAX_FILE_BYTES) {
    throw new Error(`SKILL.md 内容不能超过 ${MAX_FILE_BYTES} 字节。`);
  }
  return raw;
}

/**
 * 工作空间级用户 Skill 库：`<workspace>/skills/<name>/SKILL.md`（可选额外文件）。
 *
 * 数据跟着工作空间走：每个空间一个文件夹，目录名就是 `/` 命令名。每次读写都直接看
 * 磁盘，用户在访达里增删文件也会立刻生效。写操作统一在这里做路径校验（禁止越界 /
 * 软链接 / 内置重名 / 超大文件）。
 */
export class SkillStore {
  constructor(
    private readonly paths: WorkspacePaths,
    private readonly onChange?: () => void,
  ) {}

  get dir(): string {
    return this.paths.skills;
  }

  list(): SkillInfo[] {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.paths.skills, { withFileTypes: true });
    } catch {
      return [];
    }
    const result: SkillInfo[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith(".") || entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const skill = readSkillDir(this.paths.skills, entry.name);
      if (skill !== null && !RESERVED_NAMES.has(skill.name)) result.push(skill);
    }
    result.sort((a, b) => a.name.localeCompare(b.name));
    return result;
  }

  get(name: string): SkillInfo | null {
    let safe: string;
    try {
      safe = normalizeName(name);
    } catch {
      return null;
    }
    if (!fs.existsSync(this.paths.skills)) return null;
    return readSkillDir(this.paths.skills, safe);
  }

  create(input: { name: string; content: string; files?: readonly SkillFileInput[] }): SkillInfo {
    const name = normalizeName(input.name);
    const content = normalizeContent(input.content);
    const dir = path.join(this.paths.skills, name);
    if (fs.existsSync(dir)) throw new Error(`Skill「${name}」已经存在，请换一个名字或直接更新。`);
    ensureDir(this.paths.skills);
    ensureDir(dir);
    try {
      fs.writeFileSync(path.join(dir, SKILL_FILE), content, { mode: 0o600 });
      fs.chmodSync(path.join(dir, SKILL_FILE), 0o600);
      if (input.files !== undefined) writeExtraFiles(dir, input.files);
    } catch (cause) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw cause;
    }
    this.onChange?.();
    const saved = readSkillDir(this.paths.skills, name);
    if (saved === null) throw new Error(`Skill「${name}」写入后无法读取。`);
    return saved;
  }

  update(input: { name: string; content: string; files?: readonly SkillFileInput[] }): SkillInfo {
    const name = normalizeName(input.name);
    const content = normalizeContent(input.content);
    const dir = path.join(this.paths.skills, name);
    if (!fs.existsSync(path.join(dir, SKILL_FILE))) {
      throw new Error(`Skill「${name}」不存在，可用 skill_list 查看已有 Skill。`);
    }
    fs.writeFileSync(path.join(dir, SKILL_FILE), content, { mode: 0o600 });
    fs.chmodSync(path.join(dir, SKILL_FILE), 0o600);
    if (input.files !== undefined) writeExtraFiles(dir, input.files);
    this.onChange?.();
    const saved = readSkillDir(this.paths.skills, name);
    if (saved === null) throw new Error(`Skill「${name}」更新后无法读取。`);
    return saved;
  }

  remove(name: string): void {
    const safe = normalizeName(name);
    const dir = path.join(this.paths.skills, safe);
    if (!fs.existsSync(dir)) throw new Error(`Skill「${safe}」不存在。`);
    const realBase = fs.realpathSync(this.paths.skills);
    const realDir = fs.realpathSync(dir);
    if (!isInside(realBase, realDir) || realDir === realBase) {
      throw new Error(`拒绝删除越界目录：${safe}`);
    }
    fs.rmSync(realDir, { recursive: true, force: true });
    this.onChange?.();
  }

  /**
   * 从本机文件夹导入一个 Skill（文件夹根部必须有 SKILL.md）。
   * 目录名优先用 SKILL.md frontmatter 里的 name（要求合法且非内置名），否则用文件夹名。
   */
  importFolder(srcDir: string): SkillInfo {
    let srcReal: string;
    let srcStat: fs.Stats;
    try {
      srcReal = fs.realpathSync(srcDir);
      srcStat = fs.statSync(srcReal);
    } catch {
      throw new Error(`找不到要导入的文件夹：${srcDir}`);
    }
    if (!srcStat.isDirectory()) throw new Error("请选择一个包含 SKILL.md 的 Skill 文件夹。");
    const mainFile = path.join(srcReal, SKILL_FILE);
    if (!fs.existsSync(mainFile) || !fs.statSync(mainFile).isFile()) {
      throw new Error("这个文件夹里没有 SKILL.md。请选择一个 Skill 文件夹（根部有 SKILL.md）。");
    }
    const mainContent = fs.readFileSync(mainFile, "utf8");
    const frontmatterName = parseFrontmatter(mainContent).data.name?.trim();
    const folderName = path.basename(srcReal);
    let name: string;
    if (frontmatterName !== undefined && frontmatterName !== "") {
      name = normalizeName(frontmatterName);
    } else {
      const cleaned = folderName.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[^\p{L}\p{N}]+/u, "");
      if (cleaned === "") throw new Error("无法从文件夹名得到合法的 Skill 名称。");
      name = normalizeName(cleaned);
    }
    const dest = path.join(this.paths.skills, name);
    if (fs.existsSync(dest)) {
      throw new Error(`Skill「${name}」已经存在，请先删除或在设置里直接编辑它。`);
    }
    ensureDir(this.paths.skills);
    ensureDir(dest);

    let totalFiles = 0;
    let totalBytes = 0;
    const copyTree = (relDir: string): void => {
      const from = relDir === "" ? srcReal : path.join(srcReal, relDir);
      const entries = fs.readdirSync(from, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.name.startsWith(".") || entry.isSymbolicLink()) continue;
        const rel = relDir === "" ? entry.name : `${relDir}/${entry.name}`;
        const src = path.join(srcReal, rel);
        const target = path.join(dest, rel);
        if (entry.isDirectory()) {
          if (rel === "node_modules") continue;
          ensureDir(target);
          copyTree(rel);
          continue;
        }
        if (!entry.isFile()) continue;
        totalFiles += 1;
        if (totalFiles > MAX_IMPORT_FILES) {
          throw new Error(`Skill 文件夹内文件过多（超过 ${MAX_IMPORT_FILES} 个）。`);
        }
        const size = fs.statSync(src).size;
        totalBytes += size;
        if (totalBytes > MAX_IMPORT_BYTES) {
          throw new Error(
            `Skill 文件夹总大小超过 ${Math.round(MAX_IMPORT_BYTES / 1024 / 1024)}MB 上限。`,
          );
        }
        ensureDir(path.dirname(target));
        fs.copyFileSync(src, target);
        fs.chmodSync(target, 0o600);
      }
    };
    try {
      copyTree("");
    } catch (cause) {
      fs.rmSync(dest, { recursive: true, force: true });
      throw cause;
    }
    this.onChange?.();
    const saved = readSkillDir(this.paths.skills, name);
    if (saved === null) throw new Error(`导入的 Skill「${name}」缺少可读的 SKILL.md。`);
    return saved;
  }
}
