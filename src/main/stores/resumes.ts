import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";

import { nativeImage } from "electron";

import type {
  IntegrityReport,
  JobMatchDimension,
  ResumeDoc,
  ResumeDocTarget,
  ResumeFileEvent,
  ResumeFinalizeResult,
  ResumeListState,
  ResumeMeta,
  ResumeVersionMeta,
  ScriptDoc,
  TailoredDoc,
} from "@shared/types";
import { resumeDisplayName } from "@shared/resume-name";

import { ensureDir, writeJsonFile, type WorkspacePaths } from "../workspace/paths";
import { RESUME_STARTER } from "../agent/prompts/resume-format";

/** history/ 里最多保留的快照份数，超出删最旧的。 */
const HISTORY_LIMIT = 50;
/** 证件照原图上限；超过就不往渲染层送，避免一次 IPC 塞进几十 MB。 */
const MAX_PHOTO_BYTES = 20 * 1024 * 1024;
/** 预览 / 导出用的人像宽度：320px 足够 96px 的排版尺寸，PDF 也不会糊。 */
const PHOTO_RENDER_WIDTH = 320;

interface ResumeIndex {
  items: ResumeMeta[];
  currentId: string | null;
}

/**
 * 简历模块的持久化：每个工作空间只有一份主简历，文件夹固定是 `resumes/<resumeId>/`。
 *
 * ```
 * resumes/
 *   index.json                 当前唯一主简历的元数据（旧版可能有多条，启动时收敛为一条，
 *                              其余旧文件夹留在磁盘上不再使用）
 *   <resumeId>/
 *     resume.md                当前主简历工作稿（唯一可编辑源，人与 Agent 共编）
 *     history/                 每次覆盖写入前的自动快照（防丢底稿，不曝光为正式版本）
 *     versions/                定稿版本：v1.md / v2.md…（不可变快照）+ index.json 元数据
 *     tailored/<jobId>.md      岗位定制简历（与岗位 1:1，key = jobId；
 *                              P1 的旧 name 版文件仍可按文件名读取）
 *     tailored/history/        定制稿覆盖写入前的快照
 *     scripts/<jobId>.md       岗位话术当前版 + <jobId>.json 定稿 sidecar
 *     scripts/history/         话术版本快照（每次覆盖前 + 每次定稿时）
 *     reports/<ts>-integrity.json   主简历完整性报告（后台任务写入，保留历史）
 *     upload/                  只读兼容位：上传现在统一落工作空间的 uploads/，
 *                              这里留给老数据；正文里的 `upload/x.png` 先找这里
 * ```
 *
 * 定稿生成不可变版本；之后继续编辑只改 resume.md（当前工作稿），不会影响已定稿版本。
 * 对外取用统一走 `readBaseline()`：有定稿取最新定稿，没有才回退当前工作稿。
 *
 * 文件写入会通过 watcher + 直接回调两条路径广播 `ResumeFileEvent`，
 * 编辑器据此热更新；两条路径可能重复触发，渲染层按内容幂等处理。
 */
export class ResumeStore {
  private workspace: WorkspacePaths;
  private doc: ResumeIndex;
  private watcher: fs.FSWatcher | null = null;
  private readonly pendingEvents = new Map<string, NodeJS.Timeout>();
  private readonly onFileChanged: (event: ResumeFileEvent) => void;

  constructor(workspace: WorkspacePaths, onFileChanged: (event: ResumeFileEvent) => void) {
    this.workspace = workspace;
    this.onFileChanged = onFileChanged;
    this.doc = this.readIndex();
    this.ensureDefault();
    this.startWatch();
  }

  useWorkspace(workspace: WorkspacePaths): void {
    this.stopWatch();
    this.workspace = workspace;
    this.doc = this.readIndex();
    this.ensureDefault();
    this.startWatch();
  }

  /** 删除工作空间会话时停掉文件监听与待广播的防抖计时器。 */
  dispose(): void {
    this.stopWatch();
    for (const timer of this.pendingEvents.values()) clearTimeout(timer);
    this.pendingEvents.clear();
  }

  list(): ResumeListState {
    const current = this.current();
    if (current === null) {
      return {
        items: [],
        currentId: null,
        started: false,
        versions: [],
        modifiedSinceFinal: false,
      };
    }
    const mainPath = path.join(this.resumeDir(current.id), "resume.md");
    let content = "";
    try {
      content = fs.readFileSync(mainPath, "utf8");
    } catch {
      content = "";
    }
    this.syncName(current, content);
    // 工作空间刚建时会自动生成一份 starter（ensureDefault）。只有正文被改过
    // （上传后 Agent 写入 / 手动编辑）才算「第一份简历」已经完成。
    const started = content.trim() !== "" && content.trim() !== RESUME_STARTER.trim();
    const versions = this.readVersions(current.id);
    const latest = versions.at(-1);
    const modifiedSinceFinal =
      latest !== undefined && content.trim() !== "" && sha256(content) !== latest.sha256;
    return {
      items: [{ ...current }],
      currentId: current.id,
      started,
      versions,
      modifiedSinceFinal,
    };
  }

  read(target: ResumeDocTarget): ResumeDoc | null {
    const current = this.current();
    if (current === null) return null;
    if (target.kind === "baseline") {
      const baseline = this.readBaseline();
      if (baseline === null) return null;
      this.syncNameFromDisk(current);
      return {
        resumeId: current.id,
        name: current.name,
        target,
        content: baseline.content,
      };
    }
    if (target.kind === "finalized") {
      const content = this.readVersion(target.version);
      if (content === null) return null;
      this.syncNameFromDisk(current);
      return {
        resumeId: current.id,
        name: current.name,
        target,
        content,
      };
    }
    const file = this.targetFile(current.id, target);
    if (!fs.existsSync(file)) return null;
    const content = fs.readFileSync(file, "utf8");
    if (target.kind === "main") this.syncName(current, content);
    return {
      resumeId: current.id,
      name: current.name,
      target,
      content,
    };
  }

  save(target: ResumeDocTarget, content: string): ResumeDoc | null {
    if (target.kind !== "main" && target.kind !== "tailored") {
      throw new Error("定稿版本只读，不能直接修改；请切回当前稿继续编辑。");
    }
    const current = this.current();
    if (current === null) return null;
    const file = this.targetFile(current.id, target);
    if (target.kind === "main") {
      this.snapshotMain(this.resumeDir(current.id));
      this.writeMainFile(this.resumeDir(current.id), content);
      this.syncName(current, content);
    } else {
      fs.writeFileSync(file, content, { mode: 0o600 });
      fs.chmodSync(file, 0o600);
    }
    this.emitFileChanged({
      resumeId: current.id,
      kind: target.kind === "main" ? "main" : "tailored",
      file: targetFileLabel(target),
    });
    return this.read(target);
  }

  /* ————————— 主简历定稿版本：versions/vN.md + versions/index.json ————————— */

  /**
   * 主简历定稿：把当前内容抽成一个不可变版本（v1 / v2…）。
   *
   * `draft` 可由界面传当前编辑器里的未保存内容：先保存进 resume.md（自动快照旧版），
   * 再生成定稿，保证定稿的就是用户眼前这一版。内容与最新定稿完全一致时不重复生成。
   */
  finalizeMain(draft?: string): ResumeFinalizeResult {
    const current = this.current();
    if (current === null) throw new Error("还没有简历");
    const dir = this.resumeDir(current.id);
    const mainPath = path.join(dir, "resume.md");
    if (draft !== undefined) {
      if (draft.trim() === "" || draft.trim() === RESUME_STARTER.trim()) {
        throw new Error("主简历还没有填写内容，先补充内容再定稿。");
      }
      const existing = fs.existsSync(mainPath) ? fs.readFileSync(mainPath, "utf8") : "";
      if (draft !== existing) {
        this.snapshotMain(dir);
        this.writeMainFile(dir, draft);
        this.syncName(current, draft);
        this.emitFileChanged({ resumeId: current.id, kind: "main", file: "main" });
      }
    }
    const content = fs.existsSync(mainPath) ? fs.readFileSync(mainPath, "utf8") : "";
    if (content.trim() === "" || content.trim() === RESUME_STARTER.trim()) {
      throw new Error("主简历还没有填写内容，先补充内容再定稿。");
    }
    this.syncName(current, content);
    const sha = sha256(content);
    const versions = this.readVersions(current.id);
    const latest = versions.at(-1) ?? null;
    if (latest !== null && latest.sha256 === sha) {
      return { state: this.list(), created: false, version: latest };
    }
    const version = this.nextVersionNumber(current.id, versions);
    const finalizedAt = new Date().toISOString();
    const meta: ResumeVersionMeta = { version, finalizedAt, sha256: sha };
    const versionsDir = this.versionsDir(current.id);
    ensureDir(versionsDir);
    const versionFile = path.join(versionsDir, `v${version}.md`);
    fs.writeFileSync(versionFile, content, { mode: 0o600 });
    fs.chmodSync(versionFile, 0o600);
    writeJsonFile(this.versionsIndexFile(current.id), { versions: [...versions, meta] });
    this.emitFileChanged({ resumeId: current.id, kind: "main", file: "main" });
    return { state: this.list(), created: true, version: meta };
  }

  /** 读取某个定稿版本的正文；不存在返回 null。 */
  readVersion(version: number): string | null {
    const current = this.current();
    if (current === null) return null;
    if (!Number.isInteger(version) || version <= 0) return null;
    const meta = this.readVersions(current.id).find((item) => item.version === version);
    if (meta === undefined) return null;
    const file = path.join(this.versionsDir(current.id), `v${version}.md`);
    if (!fs.existsSync(file)) return null;
    return fs.readFileSync(file, "utf8");
  }

  /**
   * 对外取用的简历基准：有定稿取最新定稿，没有任何定稿时回退当前工作稿。
   * 岗位匹配 / 招呼语 / 自我介绍 / 语料优化 / 面试基准 / 导出等都走这里，
   * 保证「后面再改当前稿只是改副本」，不会影响已定稿投递口径。
   */
  readBaseline(): { content: string; version: number | null } | null {
    const current = this.current();
    if (current === null) return null;
    const versions = this.readVersions(current.id);
    const latest = versions.at(-1);
    if (latest !== undefined) {
      const content = this.readVersion(latest.version);
      if (content !== null) return { content, version: latest.version };
    }
    const file = path.join(this.resumeDir(current.id), "resume.md");
    if (!fs.existsSync(file)) return null;
    return { content: fs.readFileSync(file, "utf8"), version: null };
  }

  private readVersions(resumeId: string): ResumeVersionMeta[] {
    try {
      const raw: unknown = JSON.parse(
        fs.readFileSync(this.versionsIndexFile(resumeId), "utf8"),
      );
      if (typeof raw !== "object" || raw === null) return [];
      const record = raw as Record<string, unknown>;
      if (!Array.isArray(record.versions)) return [];
      const versions: ResumeVersionMeta[] = [];
      for (const entry of record.versions) {
        if (typeof entry !== "object" || entry === null) continue;
        const item = entry as Record<string, unknown>;
        const version = typeof item.version === "number" ? item.version : 0;
        if (!Number.isInteger(version) || version <= 0) continue;
        if (versions.some((existing) => existing.version === version)) continue;
        const finalizedAt = typeof item.finalizedAt === "string" ? item.finalizedAt : "";
        const sha256Value = typeof item.sha256 === "string" ? item.sha256 : "";
        if (finalizedAt === "" || sha256Value === "") continue;
        if (!fs.existsSync(path.join(this.versionsDir(resumeId), `v${version}.md`))) continue;
        versions.push({ version, finalizedAt, sha256: sha256Value });
      }
      return versions.sort((a, b) => a.version - b.version);
    } catch {
      return [];
    }
  }

  private nextVersionNumber(resumeId: string, versions: readonly ResumeVersionMeta[]): number {
    let max = versions.at(-1)?.version ?? 0;
    try {
      const entries = fs.readdirSync(this.versionsDir(resumeId));
      for (const name of entries) {
        const match = name.match(/^v(\d+)\.md$/);
        if (match === null) continue;
        const value = Number(match[1]);
        if (Number.isInteger(value) && value > max) max = value;
      }
    } catch {
      // versions/ 还不存在时按索引里的最大版本号递增即可。
    }
    return max + 1;
  }

  private versionsDir(resumeId: string): string {
    return path.join(this.resumeDir(resumeId), "versions");
  }

  private versionsIndexFile(resumeId: string): string {
    return path.join(this.versionsDir(resumeId), "index.json");
  }

  private syncName(meta: ResumeMeta, content: string): void {
    const next = resumeDisplayName(content);
    if (meta.name === next) return;
    meta.name = next;
    this.persistIndex();
  }

  private syncNameFromDisk(meta: ResumeMeta): void {
    try {
      const file = path.join(this.resumeDir(meta.id), "resume.md");
      if (fs.existsSync(file)) this.syncName(meta, fs.readFileSync(file, "utf8"));
    } catch {
      // 读不到正文时保留索引里的名字。
    }
  }

  listTailored(): TailoredDoc[] {
    const current = this.current();
    if (current === null) return [];
    const dir = path.join(this.resumeDir(current.id), "tailored");
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => {
        let updatedAt: string | null = null;
        try {
          updatedAt = fs.statSync(path.join(dir, entry.name)).mtime.toISOString();
        } catch {
          // 文件刚好被删掉：保底给个 null
        }
        return { name: entry.name.slice(0, -3), updatedAt };
      })
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  }

  /**
   * Agent 的定制稿工具入口：按 key（现在约定是 jobId，旧 name 文件名同样可读可写）
   * 写入当前简历文件夹，覆盖前自动快照进 `tailored/history/`。
   * `migrateFrom`：P1 旧 name 版文件名——给了就在写入成功后删除旧文件，
   * 完成「旧 name 键 → jobId 键」的一次性迁移（旧内容已由调用方读取使用）。
   */
  writeTailored(key: string, content: string, migrateFrom?: string): { key: string } {
    const safe = normalizeTailoredName(key);
    const current = this.current();
    if (current === null) throw new Error("还没有简历");
    const dir = path.join(this.resumeDir(current.id), "tailored");
    ensureDir(dir);
    this.snapshotTailored(dir, safe);
    const file = path.join(dir, `${safe}.md`);
    fs.writeFileSync(file, content, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    if (migrateFrom !== undefined) {
      const legacy = path.join(dir, `${normalizeTailoredName(migrateFrom)}.md`);
      if (legacy !== file) {
        try {
          fs.rmSync(legacy, { force: true });
        } catch {
          // 旧文件删不掉不阻塞迁移：内容已并入新 key，残留无害。
        }
      }
    }
    this.emitFileChanged({ resumeId: current.id, kind: "tailored", file: safe });
    return { key: safe };
  }

  /** 按 key 读取定制稿（jobId 或 P1 的旧文件名，兼容读取）。 */
  readTailored(key: string): string | null {
    const current = this.current();
    if (current === null) return null;
    const file = path.join(this.resumeDir(current.id), "tailored", `${normalizeTailoredName(key)}.md`);
    if (!fs.existsSync(file)) return null;
    return fs.readFileSync(file, "utf8");
  }

  listTailoredNames(): string[] {
    return this.listTailored().map((doc) => doc.name);
  }

  /**
   * 删除岗位时清理与它 1:1 的简历副产物：定制稿与话术按当前主简历文件夹写入，
   * 但旧版工作空间里可能还留着不再展示的多余主简历文件夹——当前与旧文件夹里的
   * `tailored/<jobId>.md`、`scripts/<jobId>.md` / `.json` 连同历史快照一并清掉，
   * 避免磁盘上留下悬空的定制稿 / 话术（当前简历改动时广播事件刷新界面）。
   */
  removeJobArtifacts(jobId: string): void {
    let key: string;
    try {
      key = normalizeTailoredName(jobId);
    } catch {
      return;
    }
    const currentId = this.doc.currentId;
    let currentTailored = false;
    let currentScript = false;
    // 旧版工作空间可能还留着多份主简历的孤儿文件夹（已不展示）；删除岗位时
    // 连同这些旧文件夹里的同名产物一起清掉，避免磁盘上留下悬空定制稿 / 话术。
    for (const resumeId of this.resumeDirIds()) {
      const tailoredDir = path.join(this.resumeDir(resumeId), "tailored");
      const scriptsDir = path.join(this.resumeDir(resumeId), "scripts");
      const tailoredFile = removeFileIfExists(path.join(tailoredDir, `${key}.md`));
      const tailoredHistory = removePrefixedFiles(path.join(tailoredDir, "history"), key);
      const scriptFile = removeFileIfExists(path.join(scriptsDir, `${key}.md`));
      const scriptSidecar = removeFileIfExists(path.join(scriptsDir, `${key}.json`));
      const scriptHistory = removePrefixedFiles(path.join(scriptsDir, "history"), key);
      const tailored = tailoredFile || tailoredHistory;
      const script = scriptFile || scriptSidecar || scriptHistory;
      if (resumeId !== currentId) continue;
      currentTailored = currentTailored || tailored;
      currentScript = currentScript || script;
    }
    if (currentId === null) return;
    if (currentTailored) {
      this.emitFileChanged({ resumeId: currentId, kind: "tailored", file: key });
    }
    if (currentScript) {
      this.emitFileChanged({ resumeId: currentId, kind: "script", file: key });
    }
  }

  /** 指定 id 的主简历正文（后台任务用；不存在的简历返回 null）。 */
  readMainById(id: string): string | null {
    if (!this.doc.items.some((item) => item.id === id)) return null;
    const file = path.join(this.resumeDir(id), "resume.md");
    if (!fs.existsSync(file)) return null;
    return fs.readFileSync(file, "utf8");
  }

  /**
   * 正文引用的 upload/ 图片 → data URL（预览与 PDF 导出共用）。
   *
   * 三级查找，正文写法始终是 `upload/<文件名>`：
   * 1. `resumes/<当前简历>/upload/`（老数据，以及将来可能的"仅这份简历"图）；
   * 2. 工作空间 `uploads/` 根（旧版兼容位）；
   * 3. 工作空间 `uploads/<对话 key>/` 子目录（按对话隔离后上传的图）。
   *
   * 每一级都做 realpath 越界校验；main 侧缩到 320px，渲染层只拿到小图，
   * 不需要为它开自定义协议。
   */
  readPhotoDataUrl(relPath: string): string | null {
    const current = this.current();
    if (current === null) return null;

    const normalized = relPath.trim().replace(/\\/g, "/");
    if (!normalized.startsWith("upload/")) return null;

    const name = normalized.slice("upload/".length);
    if (name === "" || name.includes("/") || name.includes("\\")) return null;

    const file =
      this.resolveUploadPhoto(this.uploadDir(current.id), name) ??
      this.resolveUploadPhoto(this.workspace.uploads, name) ??
      this.resolveUploadPhotoInConversationDir(name);
    if (file === null) return null;

    const ext = path.extname(file).toLowerCase();
    if (ext !== ".png" && ext !== ".jpg" && ext !== ".jpeg") return null;

    try {
      const stat = fs.statSync(file);
      if (!stat.isFile() || stat.size > MAX_PHOTO_BYTES) return null;
    } catch {
      return null;
    }

    const image = nativeImage.createFromPath(file);
    if (image.isEmpty()) return null;
    const scaled =
      image.getSize().width > PHOTO_RENDER_WIDTH
        ? image.resize({ width: PHOTO_RENDER_WIDTH, quality: "good" })
        : image;
    const isPng = ext === ".png";
    const bytes = isPng ? scaled.toPNG() : scaled.toJPEG(85);
    return `data:image/${isPng ? "png" : "jpeg"};base64,${bytes.toString("base64")}`;
  }

  /** 在 `uploads/<对话 key>/` 子目录里找一份图片（按对话分割后的落点）。 */
  private resolveUploadPhotoInConversationDir(fileName: string): string | null {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.workspace.uploads, { withFileTypes: true });
    } catch {
      return null;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const found = this.resolveUploadPhoto(
        path.join(this.workspace.uploads, entry.name),
        fileName,
      );
      if (found !== null) return found;
    }
    return null;
  }

  /**
   * 在一个上传目录里定位图片并做越界校验：realpath 之后必须仍落在该目录内
   * （挡掉符号链接指到工作空间外面）。目录不存在 / 文件不存在都返回 null。
   */
  private resolveUploadPhoto(dir: string, fileName: string): string | null {
    const candidate = path.join(dir, fileName);
    try {
      const realDir = fs.realpathSync(dir);
      const realFile = fs.realpathSync(candidate);
      if (!realFile.startsWith(`${realDir}${path.sep}`)) return null;
      return realFile;
    } catch {
      return null;
    }
  }

  /* ————————— 岗位话术：scripts/<jobId>.md + 定稿 sidecar ————————— */

  /** 当前简历的话术列表（含定稿状态；modifiedSinceFinal 提示「待重新定稿」）。 */
  listScripts(): ScriptDoc[] {
    const current = this.current();
    if (current === null) return [];
    const dir = this.scriptsDir(current.id);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
      .map((entry) => {
        const jobId = entry.name.slice(0, -3);
        const file = path.join(dir, entry.name);
        let updatedAt: string | null = null;
        try {
          updatedAt = fs.statSync(file).mtime.toISOString();
        } catch {
          // 文件刚好被删掉：保底给个 null
        }
        return { ...this.scriptDoc(jobId, file), updatedAt };
      })
      .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
  }

  readScript(jobId: string): { jobId: string; content: string; doc: ScriptDoc } | null {
    const current = this.current();
    if (current === null) return null;
    const key = normalizeTailoredName(jobId);
    const file = path.join(this.scriptsDir(current.id), `${key}.md`);
    if (!fs.existsSync(file)) return null;
    return {
      jobId: key,
      content: fs.readFileSync(file, "utf8"),
      doc: this.scriptDoc(key, file),
    };
  }

  /** 覆盖写话术当前版（旧内容快照进 scripts/history/；定稿状态保留由指纹判断）。 */
  writeScript(jobId: string, content: string): ScriptDoc {
    const current = this.current();
    if (current === null) throw new Error("还没有简历");
    const key = normalizeTailoredName(jobId);
    const dir = this.scriptsDir(current.id);
    ensureDir(dir);
    this.snapshotScript(dir, key);
    const file = path.join(dir, `${key}.md`);
    fs.writeFileSync(file, content, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    this.emitFileChanged({ resumeId: current.id, kind: "script", file: key });
    return this.scriptDoc(key, file);
  }

  /**
   * 话术定稿：锁定「供引用的版本」（当前内容进 scripts/history/，sidecar 记录指纹
   * 与时间）。定稿不锁编辑——之后仍可 writeScript 继续改，改过会显示
   * modifiedSinceFinal，重新定稿即可；旧定稿永远留在 history/ 里。
   */
  finalizeScript(jobId: string): ScriptDoc {
    const current = this.current();
    if (current === null) throw new Error("还没有简历");
    const key = normalizeTailoredName(jobId);
    const dir = this.scriptsDir(current.id);
    const file = path.join(dir, `${key}.md`);
    if (!fs.existsSync(file)) throw new Error(`还没有「${key}」的话术，先 script_write 生成一版。`);

    const content = fs.readFileSync(file, "utf8");
    this.snapshotScript(dir, key);
    writeJsonFile(path.join(dir, `${key}.json`), {
      final: true,
      finalizedAt: new Date().toISOString(),
      finalSha: sha256(content),
    });
    this.emitFileChanged({ resumeId: current.id, kind: "script", file: key });
    return this.scriptDoc(key, file);
  }

  /** 读 sidecar + 算指纹，拼出对外的话术状态。 */
  private scriptDoc(jobId: string, file: string): ScriptDoc {
    const sidecarFile = path.join(path.dirname(file), `${jobId}.json`);
    let final = false;
    let finalizedAt: string | null = null;
    let modifiedSinceFinal = false;
    try {
      const sidecar: unknown = JSON.parse(fs.readFileSync(sidecarFile, "utf8"));
      if (typeof sidecar === "object" && sidecar !== null) {
        const record = sidecar as Record<string, unknown>;
        final = record.final === true;
        finalizedAt = typeof record.finalizedAt === "string" ? record.finalizedAt : null;
        if (final && typeof record.finalSha === "string") {
          modifiedSinceFinal = sha256(fs.readFileSync(file, "utf8")) !== record.finalSha;
        }
      }
    } catch {
      // 没有 sidecar = 从未定稿，全部保持默认值。
    }
    return { jobId, updatedAt: null, final, finalizedAt, modifiedSinceFinal };
  }

  private scriptsDir(resumeId: string): string {
    return path.join(this.resumeDir(resumeId), "scripts");
  }

  /* ———————— 完整性报告：reports/<ts>-integrity.json（保留历史） ———————— */

  saveIntegrityReport(resumeId: string, report: {
    score: number;
    html: string;
    dimensions?: JobMatchDimension[];
  }): IntegrityReport {
    if (!this.doc.items.some((item) => item.id === resumeId)) throw new Error(`简历不存在：${resumeId}`);
    const dir = path.join(this.resumeDir(resumeId), "reports");
    ensureDir(dir);
    const createdAt = new Date().toISOString();
    const stamp = createdAt.replace(/[-:]/g, "").replace(/\..+/, "");
    const file = `${stamp}-integrity.json`;
    writeJsonFile(path.join(dir, file), { ...report, createdAt });
    return { file, ...report, createdAt };
  }

  listIntegrityReports(resumeId: string): IntegrityReport[] {
    const dir = path.join(this.resumeDir(resumeId), "reports");
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((entry) => entry.isFile() && entry.name.endsWith("-integrity.json"))
      .map((entry) => {
        const file = entry.name;
        try {
          const raw: unknown = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
          if (typeof raw !== "object" || raw === null) throw new Error("bad report");
          const record = raw as Record<string, unknown>;
          const dimensions = Array.isArray(record.dimensions)
            ? record.dimensions.flatMap((item): JobMatchDimension[] => {
                if (typeof item !== "object" || item === null) return [];
                const dimension = item as Record<string, unknown>;
                return [
                  {
                    name: typeof dimension.name === "string" ? dimension.name : "维度",
                    score: typeof dimension.score === "number" ? dimension.score : 0,
                    comment: typeof dimension.comment === "string" ? dimension.comment : "",
                  },
                ];
              })
            : undefined;
          const html =
            typeof record.html === "string" && record.html.trim() !== "" ? record.html : undefined;
          const conclusion =
            typeof record.conclusion === "string" ? record.conclusion : undefined;
          return {
            file,
            score: typeof record.score === "number" ? record.score : 0,
            ...(html === undefined ? {} : { html }),
            ...(dimensions === undefined ? {} : { dimensions }),
            ...(conclusion === undefined ? {} : { conclusion }),
            createdAt: typeof record.createdAt === "string" ? record.createdAt : "",
          } satisfies IntegrityReport;
        } catch {
          return null;
        }
      })
      .filter((report): report is IntegrityReport => report !== null)
      .sort((a, b) => b.file.localeCompare(a.file));
  }

  private current(): ResumeMeta | null {
    return this.doc.items.find((item) => item.id === this.doc.currentId) ?? null;
  }

  private resumeDir(id: string): string {
    return path.join(this.workspace.resumes, id);
  }

  private uploadDir(id: string): string {
    return path.join(this.resumeDir(id), "upload");
  }

  private ensureResumeSubdirs(dir: string): void {
    ensureDir(path.join(dir, "history"));
    ensureDir(path.join(dir, "versions"));
    ensureDir(path.join(dir, "tailored"));
    ensureDir(path.join(dir, "scripts"));
    ensureDir(path.join(dir, "reports"));
    ensureDir(path.join(dir, "upload"));
  }

  private resumeDirIds(): string[] {
    try {
      return fs
        .readdirSync(this.workspace.resumes, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name);
    } catch {
      return [];
    }
  }

  private targetFile(id: string, target: ResumeDocTarget): string {
    if (target.kind === "main") {
      return path.join(this.resumeDir(id), "resume.md");
    }
    if (target.kind === "tailored") {
      return path.join(this.resumeDir(id), "tailored", `${normalizeTailoredName(target.name)}.md`);
    }
    throw new Error("这个读取目标不是可编辑文件。");
  }

  private writeMainFile(dir: string, content: string): void {
    const file = path.join(dir, "resume.md");
    fs.writeFileSync(file, content, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
  }

  /** 覆盖主简历前把旧内容快照进 history/，保底保留最近 HISTORY_LIMIT 份。 */
  private snapshotMain(dir: string): void {
    const file = path.join(dir, "resume.md");
    if (!fs.existsSync(file)) return;
    this.snapshotInto(path.join(dir, "history"), file, "");
  }

  /** 覆盖定制稿前把旧内容快照进 tailored/history/。 */
  private snapshotTailored(tailoredDir: string, key: string): void {
    const file = path.join(tailoredDir, `${key}.md`);
    if (!fs.existsSync(file)) return;
    this.snapshotInto(path.join(tailoredDir, "history"), file, `${key}-`);
  }

  /** 覆盖话术 / 话术定稿时把当前版快照进 scripts/history/（定稿的版本也留在这里）。 */
  private snapshotScript(scriptsDir: string, key: string): void {
    const file = path.join(scriptsDir, `${key}.md`);
    if (!fs.existsSync(file)) return;
    this.snapshotInto(path.join(scriptsDir, "history"), file, `${key}-`);
  }

  /** 通用快照：copy 进目标目录（时间戳 + 随机后缀防同刻碰撞），超出上限删最旧。 */
  private snapshotInto(historyDir: string, file: string, prefix: string): void {
    ensureDir(historyDir);
    const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "");
    fs.copyFileSync(file, path.join(historyDir, `${prefix}${stamp}-${randomUUID().slice(0, 4)}.md`));

    const snapshots = fs
      .readdirSync(historyDir)
      .filter((name) => name.endsWith(".md"))
      .sort();
    while (snapshots.length > HISTORY_LIMIT) {
      fs.rmSync(path.join(historyDir, snapshots.shift() as string), { force: true });
    }
  }

  private emitFileChanged(event: ResumeFileEvent): void {
    this.onFileChanged(event);
  }

  /** watcher 事件防抖：编辑器只需要"这个文件变了"这一个事实。 */
  private scheduleEvent(event: ResumeFileEvent): void {
    const key = `${event.resumeId}/${event.kind}/${event.file}`;
    const existing = this.pendingEvents.get(key);
    if (existing !== undefined) clearTimeout(existing);
    this.pendingEvents.set(
      key,
      setTimeout(() => {
        this.pendingEvents.delete(key);
        this.emitFileChanged(event);
      }, 200),
    );
  }

  private startWatch(): void {
    this.stopWatch();
    const current = this.current();
    if (current === null) return;
    try {
      this.watcher = fs.watch(this.resumeDir(current.id), { recursive: true }, (_type, filename) => {
        const rel = (filename?.toString() ?? "").replace(/\\/g, "/");
        if (rel === "resume.md") {
          this.scheduleEvent({ resumeId: current.id, kind: "main", file: "main" });
          return;
        }
        if (rel.startsWith("tailored/")) {
          const name = rel.slice("tailored/".length);
          if (name.endsWith(".md") && !name.includes("/")) {
            this.scheduleEvent({
              resumeId: current.id,
              kind: "tailored",
              file: name.slice(0, -".md".length),
            });
          }
          return;
        }
        if (rel.startsWith("scripts/")) {
          const name = rel.slice("scripts/".length);
          if (name.includes("/")) return;
          // .md 是话术正文，.json 是定稿 sidecar：两者都改变列表状态。
          const base = name.endsWith(".md")
            ? name.slice(0, -".md".length)
            : name.endsWith(".json")
              ? name.slice(0, -".json".length)
              : null;
          if (base !== null) {
            this.scheduleEvent({ resumeId: current.id, kind: "script", file: base });
          }
        }
      });
      this.watcher.on("error", () => this.stopWatch());
    } catch {
      this.watcher = null;
    }
  }

  private stopWatch(): void {
    this.watcher?.close();
    this.watcher = null;
    for (const timer of this.pendingEvents.values()) clearTimeout(timer);
    this.pendingEvents.clear();
  }

  private ensureDefault(): void {
    if (this.doc.items.length === 0) {
      const id = `rs_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const dir = this.resumeDir(id);
      ensureDir(dir);
      this.ensureResumeSubdirs(dir);
      this.writeMainFile(dir, RESUME_STARTER);
      this.doc = {
        items: [{ id, name: resumeDisplayName(RESUME_STARTER), createdAt: new Date().toISOString() }],
        currentId: id,
      };
      this.persistIndex();
      return;
    }
    // 单主简历迁移：旧版索引可能有多条。保留当前选中的那份，其余文件夹留在磁盘
    // 但不再出现在索引里（不删除用户数据）；索引立即收敛为一条。
    const chosen =
      this.doc.items.find((item) => item.id === this.doc.currentId) ?? this.doc.items[0]!;
    const changed =
      this.doc.items.length !== 1 ||
      this.doc.currentId !== chosen.id ||
      this.doc.items[0]?.id !== chosen.id;
    this.doc = { items: [chosen], currentId: chosen.id };
    const dir = this.resumeDir(chosen.id);
    ensureDir(dir);
    this.ensureResumeSubdirs(dir);
    if (changed) this.persistIndex();
  }

  private persistIndex(): void {
    writeJsonFile(path.join(this.workspace.resumes, "index.json"), this.doc);
  }

  private readIndex(): ResumeIndex {
    try {
      const raw = fs.readFileSync(path.join(this.workspace.resumes, "index.json"), "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null) throw new Error("bad index");

      const record = parsed as Record<string, unknown>;
      const items: ResumeMeta[] = [];
      if (Array.isArray(record.items)) {
        for (const entry of record.items) {
          if (typeof entry !== "object" || entry === null) continue;
          const meta = entry as Record<string, unknown>;
          const id = typeof meta.id === "string" ? meta.id.trim() : "";
          if (id === "" || items.some((item) => item.id === id)) continue;
          items.push({
            id,
            name: typeof meta.name === "string" && meta.name.trim() !== "" ? meta.name : id,
            createdAt:
              typeof meta.createdAt === "string" ? meta.createdAt : new Date().toISOString(),
          });
        }
      }
      return {
        items,
        currentId: typeof record.currentId === "string" ? record.currentId : null,
      };
    } catch {
      return { items: [], currentId: null };
    }
  }
}

function targetFileLabel(target: ResumeDocTarget): string {
  return target.kind === "main" ? "main" : target.kind === "tailored" ? normalizeTailoredName(target.name) : target.kind;
}

/** 删文件（不存在算成功）；返回是否真的删掉了。 */
function removeFileIfExists(file: string): boolean {
  try {
    if (!fs.existsSync(file)) return false;
    fs.rmSync(file, { force: true });
    return true;
  } catch {
    return false;
  }
}

/** 删 history/ 里某个 key 的快照（命名固定为 `<key>-<时间戳>-<后缀>.md`）。 */
function removePrefixedFiles(dir: string, key: string): boolean {
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return false;
  }
  let removed = false;
  for (const name of entries) {
    if (!name.endsWith(".md") || !name.startsWith(`${key}-`)) continue;
    if (removeFileIfExists(path.join(dir, name))) removed = true;
  }
  return removed;
}

/** 定稿指纹：判断「定稿之后有没有又改过」。 */
function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/**
 * 定制稿文件名：允许中文/字母/数字/连字符/下划线，禁止路径分隔符和 `..`。
 * 返回裁剪后的安全名；不合法时抛错（工具调用会把错误带回给模型）。
 */
function normalizeTailoredName(name: string): string {
  const trimmed = name.trim();
  if (
    trimmed === "" ||
    trimmed.length > 64 ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    /[<>:"|?*\u0000-\u001f]/.test(trimmed)
  ) {
    throw new Error(`不合法的文件名：${name}`);
  }
  return trimmed;
}

