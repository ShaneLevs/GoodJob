import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import {
  EXPORT_MAX_FOLDERS,
  type ExportFolder,
  type ExportSettings,
} from "@shared/types";

import { ensureDir, writeJsonFile, type RootPaths } from "../workspace/paths";

const VERSION = 1;

interface ExportSettingsDoc {
  version: number;
  folders: ExportFolder[];
  defaultKey: string | null;
}

/**
 * 用户授权的导出目录（`~/.goodjob/exports.json`，0600）。
 *
 * Agent 能写文件的前提是「目录先被用户授权过」：这里只存用户用系统选目录对话框
 * 挑出来的绝对路径，模型只认 `key`。删除只是一处索引操作——不会动磁盘上的文件。
 */
export class ExportSettingsStore {
  private doc: ExportSettingsDoc;

  constructor(private readonly root: RootPaths) {
    this.doc = this.read();
  }

  /** 公开形态：给渲染层显示目录名与路径（不含任何密钥）。 */
  public(): ExportSettings {
    return {
      folders: this.doc.folders.map((folder) => ({ ...folder })),
      defaultKey: this.doc.defaultKey,
    };
  }

  /** 缺省目录；还没设过就是第一个，空列表返回 null。 */
  defaultFolder(): ExportFolder | null {
    const key = this.doc.defaultKey ?? this.doc.folders[0]?.key ?? null;
    if (key === null) return null;
    return this.doc.folders.find((folder) => folder.key === key) ?? null;
  }

  /** 按 key 取目录；key 为空时回退缺省目录。 */
  folder(key: string | null | undefined): ExportFolder | null {
    if (key === undefined || key === null || key.trim() === "") return this.defaultFolder();
    return this.doc.folders.find((folder) => folder.key === key) ?? null;
  }

  /** 授权一个新目录：路径必须真实存在且是目录；重复路径不重复建档。 */
  add(folderPath: string, label?: string): ExportSettings {
    const trimmed = folderPath.trim();
    if (trimmed === "") throw new Error("没有选择文件夹。");
    let real: string;
    try {
      real = fs.realpathSync(path.resolve(trimmed));
    } catch {
      throw new Error(`这个文件夹不存在：${trimmed}`);
    }
    if (!fs.statSync(real).isDirectory()) throw new Error(`不是文件夹：${trimmed}`);

    // 同一个目录（含软链接）只留一条：用户重复点选不该出现两个入口。
    if (this.doc.folders.some((folder) => samePath(folder.path, real))) {
      return this.public();
    }
    if (this.doc.folders.length >= EXPORT_MAX_FOLDERS) {
      throw new Error(`最多授权 ${EXPORT_MAX_FOLDERS} 个导出目录，先删掉不用的。`);
    }

    const key = `ex_${randomUUID().replace(/-/g, "").slice(0, 8)}`;
    this.doc.folders.push({
      key,
      label: normalizeLabel(label) ?? (path.basename(real) || "根目录"),
      path: real,
    });
    if (this.doc.defaultKey === null) this.doc.defaultKey = key;
    this.save();
    return this.public();
  }

  /** 移除一个授权（只动索引，不删磁盘上的文件）。 */
  remove(key: string): ExportSettings {
    const before = this.doc.folders.length;
    this.doc.folders = this.doc.folders.filter((folder) => folder.key !== key);
    if (this.doc.folders.length === before) return this.public();
    if (this.doc.defaultKey === key) {
      this.doc.defaultKey = this.doc.folders[0]?.key ?? null;
    }
    this.save();
    return this.public();
  }

  /** 设置缺省目录；null 表示跟随第一个。 */
  setDefault(key: string | null): ExportSettings {
    if (key !== null && !this.doc.folders.some((folder) => folder.key === key)) {
      throw new Error(`导出目录不存在：${key}`);
    }
    this.doc.defaultKey = key;
    this.save();
    return this.public();
  }

  private save(): void {
    ensureDir(this.root.root);
    writeJsonFile(this.root.exportsConfig, this.doc);
  }

  private read(): ExportSettingsDoc {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(this.root.exportsConfig, "utf8"));
    } catch {
      return { version: VERSION, folders: [], defaultKey: null };
    }
    const doc = raw as Partial<ExportSettingsDoc> | null;
    const folders: ExportFolder[] = [];
    for (const entry of Array.isArray(doc?.folders) ? doc.folders : []) {
      if (entry === null || typeof entry !== "object") continue;
      const folder = entry as Partial<ExportFolder>;
      if (typeof folder.key !== "string" || folder.key.trim() === "") continue;
      if (typeof folder.path !== "string" || !path.isAbsolute(folder.path)) continue;
      folders.push({
        key: folder.key,
        label: typeof folder.label === "string" && folder.label.trim() !== ""
          ? folder.label
          : path.basename(folder.path),
        path: folder.path,
      });
    }
    const defaultKey =
      typeof doc?.defaultKey === "string" &&
      folders.some((folder) => folder.key === doc.defaultKey)
        ? doc.defaultKey
        : folders[0]?.key ?? null;
    return { version: VERSION, folders, defaultKey };
  }
}

/** 两个路径是否指向同一个真实位置（大小写不敏感的平台也按小写比较）。 */
function samePath(a: string, b: string): boolean {
  const normalize = (value: string): string => {
    let real = value;
    try {
      real = fs.realpathSync(value);
    } catch {
      // 已经失效的授权目录就按原字符串比较，别因为读不到而丢掉重复检测。
    }
    return process.platform === "win32" || process.platform === "darwin"
      ? real.toLowerCase()
      : real;
  };
  return normalize(a) === normalize(b);
}

function normalizeLabel(label: string | undefined): string | null {
  if (label === undefined) return null;
  const trimmed = label.replace(/\s+/g, " ").trim();
  if (trimmed === "") return null;
  return trimmed.length > 40 ? trimmed.slice(0, 40) : trimmed;
}
