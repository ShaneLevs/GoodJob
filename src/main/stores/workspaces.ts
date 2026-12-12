import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import type { WorkspaceInfo, WorkspacesState } from "@shared/types";

import { migrateApplicationsToJobs, migrateLegacyMemory } from "../workspace/migrate";
import {
  createRootPaths,
  ensureDir,
  ensureWorkspaceDirs,
  workspacePaths,
  writeJsonFile,
  type RootPaths,
  type WorkspacePaths,
} from "../workspace/paths";

const VERSION = 1;
const DEFAULT_NAME = "默认工作空间";
const MAX_NAME_LENGTH = 24;
/** 目录名只允许 `ws_` 前缀的安全字符：索引文件被手改也不能把路径带出 workspaces/。 */
const WORKSPACE_ID = /^ws_[A-Za-z0-9_-]{1,40}$/;

interface WorkspacesDoc {
  version: number;
  /** 当前工作空间 id；索引里至少有一项，所以读出来不为空。 */
  currentId: string | null;
  items: WorkspaceInfo[];
}

/**
 * 工作空间索引（`~/.goodjob/workspaces.json`）。目录名永远用 ID，人类可读的名字只存在索引里，
 * 这样改名不需要动磁盘。
 */
export class WorkspacesStore {
  readonly root: RootPaths;
  private doc: WorkspacesDoc;

  constructor() {
    this.root = createRootPaths();
    this.doc = this.read();
    this.bootstrap();
  }

  get current(): WorkspaceInfo {
    const current = this.doc.items.find((item) => item.id === this.doc.currentId);
    // bootstrap() 保证有且只有一个可用项，这里是防御性的兜底。
    return current ?? this.doc.items[0] ?? this.createWorkspace(DEFAULT_NAME);
  }

  /** 当前工作空间的目录布局（conversations / resumes / cache / logs）。 */
  get currentPaths(): WorkspacePaths {
    return workspacePaths(this.root.root, this.current.id);
  }

  find(id: string): WorkspaceInfo | null {
    if (typeof id !== "string" || !WORKSPACE_ID.test(id)) return null;
    return this.doc.items.find((item) => item.id === id) ?? null;
  }

  nameOf(id: string): string {
    return this.find(id)?.name ?? "";
  }

  /** 新建一个工作空间（只改索引，不切换；由 manager 接续 activate）。 */
  create(name: string): WorkspaceInfo {
    const normalized = this.normalizeName(name);
    const info = this.createWorkspace(normalized);
    this.doc.items.push(info);
    this.persist();
    return info;
  }

  rename(id: string, name: string): WorkspacesState {
    const target = this.find(id);
    if (target === null) throw new Error(`工作空间不存在：${id}`);
    target.name = this.normalizeName(name, id);
    this.persist();
    return this.state();
  }

  /**
   * 从索引移除。至少保留一个、当前空间必须先切走——这两条是硬约束，
   * main 与界面各挡一次；目录清理由 manager 在 run 收尾后做。
   */
  remove(id: string): WorkspacesState {
    const target = this.find(id);
    if (target === null) throw new Error(`工作空间不存在：${id}`);
    if (this.doc.items.length <= 1) throw new Error("至少保留一个工作空间。");
    if (this.doc.currentId === id) throw new Error("当前工作空间不能直接删除，请先切换到另一个空间。");

    this.doc.items = this.doc.items.filter((item) => item.id !== id);
    this.persist();
    return this.state();
  }

  private normalizeName(raw: string, exceptId?: string): string {
    const name = String(raw).replace(/\s+/g, " ").trim();
    if (name === "") throw new Error("工作空间名称不能为空。");
    if (Array.from(name).length > MAX_NAME_LENGTH) {
      throw new Error(`工作空间名称最多 ${MAX_NAME_LENGTH} 个字符。`);
    }
    const key = name.toLocaleLowerCase();
    const duplicate = this.doc.items.some(
      (item) =>
        item.id !== exceptId &&
        item.name.replace(/\s+/g, " ").trim().toLocaleLowerCase() === key,
    );
    if (duplicate) throw new Error("已有同名工作空间，请换一个名字。");
    return name;
  }

  state(): WorkspacesState {
    return { items: this.doc.items, currentId: this.current.id };
  }

  /** 准备一个工作空间的目录骨架与迁移，并返回它的路径表。 */
  prepare(id: string): WorkspacePaths {
    const target = this.find(id);
    if (target === null) throw new Error(`工作空间不存在：${id}`);

    // 索引可能存在、目录却被手动删掉了：先补回骨架。
    const paths = workspacePaths(this.root.root, target.id);
    ensureWorkspaceDirs(paths);
    migrateApplicationsToJobs(paths);
    migrateLegacyMemory(paths);
    return paths;
  }

  switchTo(id: string): WorkspacesState {
    this.prepare(id);
    this.doc.currentId = id;
    this.persist();
    return this.state();
  }

  /**
   * 首次启动（或索引丢失）时补一个默认工作空间；顺手把旧版本直接放在根目录的数据搬进来，
   * 免得升级后用户看到"配置全空了"。
   */
  private bootstrap(): void {
    const usable = this.doc.items.filter((item) => item.id.trim() !== "");
    if (usable.length === 0) {
      const created = this.createWorkspace(DEFAULT_NAME);
      this.doc = { version: VERSION, currentId: created.id, items: [created] };
      const paths = workspacePaths(this.root.root, created.id);
      ensureWorkspaceDirs(paths);
      migrateApplicationsToJobs(paths);
      migrateLegacyMemory(paths);
      this.migrateLegacyRoot(paths);
      this.migrateGlobalSettings(paths);
      this.persist();
      return;
    }

    this.doc.items = usable;
    const currentId = this.doc.currentId;
    if (currentId === null || !usable.some((item) => item.id === currentId)) {
      this.doc.currentId = usable[0]?.id ?? null;
    }
    for (const item of usable) {
      const paths = workspacePaths(this.root.root, item.id);
      ensureWorkspaceDirs(paths);
      migrateApplicationsToJobs(paths);
      migrateLegacyMemory(paths);
    }
    // 设置改存根目录后：把当前工作空间里的旧副本搬到根目录（见 migrateGlobalSettings）。
    this.migrateGlobalSettings(this.currentPaths);
    this.persist();
  }

  /** 旧版本把 conversations / cache / logs 直接放在 ~/.goodjob 下，迁移进默认工作空间。 */
  private migrateLegacyRoot(target: WorkspacePaths): void {
    for (const name of ["conversations", "cache", "logs"] as const) {
      const legacyDir = path.join(this.root.root, name);
      if (!fs.existsSync(legacyDir)) continue;
      for (const entry of fs.readdirSync(legacyDir)) {
        const from = path.join(legacyDir, entry);
        const to = path.join(target[name], entry);
        if (fs.existsSync(to)) continue;
        fs.renameSync(from, to);
      }
      // 只删空目录，防止误删用户仍主动放在那里的东西。
      if (fs.readdirSync(legacyDir).length === 0) fs.rmdirSync(legacyDir);
    }
  }

  /**
   * 设置全部改为机器级：模型 / 通知 / 浏览器曾经存在 `<workspace>/` 里，
   * 升级后把它们搬到根目录（根目录没有、工作空间里有才搬，不覆盖已有设置）。
   */
  private migrateGlobalSettings(from: WorkspacePaths): void {
    const pairs: { legacy: string; target: string }[] = [
      { legacy: "models.json", target: this.root.models },
      { legacy: "notifications.json", target: this.root.notifications },
      { legacy: "agent-browser.json", target: this.root.agentBrowser },
      { legacy: "browser-playbooks.md", target: this.root.browserPlaybooks },
    ];
    for (const { legacy, target } of pairs) {
      const source = path.join(from.dir, legacy);
      if (!fs.existsSync(source) || fs.existsSync(target)) continue;
      fs.renameSync(source, target);
    }
  }

  private createWorkspace(name: string): WorkspaceInfo {
    // 目录名只用 ID：名字可以改，ID 不会变。
    const id = `ws_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    ensureDir(path.join(this.root.workspaces, id));
    return { id, name, createdAt: new Date().toISOString() };
  }

  private persist(): void {
    writeJsonFile(this.root.index, this.doc);
  }

  private read(): WorkspacesDoc {
    try {
      const raw = fs.readFileSync(this.root.index, "utf8");
      const parsed: unknown = JSON.parse(raw);
      const record = isRecord(parsed) ? parsed : {};

      const items: WorkspaceInfo[] = [];
      if (Array.isArray(record.items)) {
        for (const entry of record.items) {
          if (!isRecord(entry)) continue;
          const id = typeof entry.id === "string" ? entry.id.trim() : "";
          if (!WORKSPACE_ID.test(id) || items.some((item) => item.id === id)) continue;
          items.push({
            id,
            name:
              typeof entry.name === "string" && entry.name.trim() !== ""
                ? entry.name.replace(/\s+/g, " ").trim()
                : id,
            createdAt:
              typeof entry.createdAt === "string" ? entry.createdAt : new Date().toISOString(),
          });
        }
      }

      return {
        version: VERSION,
        currentId: typeof record.currentId === "string" ? record.currentId : null,
        items,
      };
    } catch {
      return { version: VERSION, currentId: null, items: [] };
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
