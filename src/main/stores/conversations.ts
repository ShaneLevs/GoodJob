import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  conversationKeyFor,
  conversationScope,
  MAX_PLAN_ITEM_CHARS,
  MAX_PLAN_ITEMS,
  type ConversationKey,
  type ConversationScope,
  type ConversationThreadSummary,
  type PlanItem,
  type PlanItemStatus,
  type TaskPlan,
  type WireMessage,
} from "@shared/types";

import { writeJsonFile, type WorkspacePaths } from "../workspace/paths";

/** 历史对话索引：只存列表需要的元数据，正文仍是一条对话一个文件。 */
const INDEX_FILE = "threads.json";
/** 列表标题上限（按字符数，中文不会被截半个字）。 */
const TITLE_LIMIT = 30;

/**
 * 滚动会话：一条对话一个文件，存 `<workspace>/conversations/<key>.json`。
 * key 是 `<scope>`（旧版单会话 / 默认对话）或 `<scope>#<threadId>`（新建对话）。
 * 文件名对 key 做 encodeURIComponent，`:` / `#` 等不安全字符编码掉。
 * 完整历史始终保留（UI 展示用）；模型输入只取 `summarizedFrom` 之后的尾部，
 * 之前的部分由 AgentRuntime 压缩成 `summary`（模拟面试不写摘要，只用 `trimHistory`
 * 把 `summarizedFrom` 往前推）。
 */
export interface ConversationDoc {
  key: ConversationKey;
  messages: WireMessage[];
  /** 已被压缩进摘要的部分之前的起点（messages 数组下标）。 */
  summarizedFrom: number;
  summary: string | null;
  /** 第一条用户消息的摘要；还没发消息时为 null。 */
  title: string | null;
  /** 标题是否已经由模型生成过（第一轮结束后）。只生成一次，不再覆盖用户手改的标题。 */
  titleGenerated: boolean;
  createdAt: string | null;
  updatedAt: string | null;
  /** 归档时间（ISO）。归档对话不出现在普通列表，只在设置 → 归档记录里。 */
  archivedAt: string | null;
  /**
   * To Do 清单（主 Agent 长任务的工作计划，见 `shared/types/plan.ts`）。
   * 跟对话走：存在同一个会话文件里，删除 / 归档连带走；旧文件没有这个字段时读成 null。
   */
  plan: TaskPlan | null;
}

interface ThreadIndex {
  version: 1;
  threads: ConversationThreadSummary[];
}

export class ConversationsStore {
  private workspace: WorkspacePaths;
  private cache = new Map<string, ConversationDoc>();
  private index: ThreadIndex | null = null;
  /**
   * 被删除的 key：删除后页面卸载 / run 收尾仍可能再发一次 sync，
   * 不挡住的话文件会原地复活。只活到应用退出，重启时文件已经不在。
   */
  private deleted = new Set<string>();
  /**
   * 对话元数据变更（归档 / 恢复 / 自动标题）：renderer 的列表与状态提示据此刷新。
   * 由 WorkspaceSession 注入，带上工作空间 id 后单向推给界面。
   */
  onMetaChange:
    | ((event: { key: ConversationKey; kind: "archive" | "restore" | "title" | "created" }) => void)
    | null = null;

  constructor(
    workspace: WorkspacePaths,
    /** 真实写入（消息 / 压缩 / 删除）后通知会话：工作日志的「当天有改动」靠它。 */
    private readonly onChange?: () => void,
  ) {
    this.workspace = workspace;
    this.migrateLegacyApplications();
  }

  private notifyChanged(): void {
    try {
      this.onChange?.();
    } catch {
      // 活动标记失败不影响写入本身。
    }
  }

  useWorkspace(workspace: WorkspacePaths): void {
    this.workspace = workspace;
    this.cache.clear();
    this.index = null;
    this.deleted.clear();
    this.migrateLegacyApplications();
  }

  get(key: ConversationKey): ConversationDoc {
    if (this.deleted.has(key)) return emptyDoc(key);
    const cached = this.cache.get(key);
    if (cached !== undefined) return cached;

    const doc = this.read(key);
    this.cache.set(key, doc);
    return doc;
  }

  /** 单条对话的元数据（按 key 直接算，不依赖索引）：Agent 读指定对话时用。 */
  threadSummary(key: ConversationKey): ConversationThreadSummary {
    return this.summaryOf(this.get(key));
  }

  /** 某个场景下的历史对话，最近更新的在前。归档的不出现。 */
  list(scope: ConversationScope): ConversationThreadSummary[] {
    this.ensureIndex();
    this.pruneEmptyThreads();
    return this.index!.threads
      .filter((thread) => conversationScope(thread.key) === scope)
      .filter((thread) => (thread.archivedAt ?? null) === null)
      .sort(compareThreads)
      .map(normalizeSummary);
  }

  /** 归档对话：设置 → 归档记录按归档时间倒序展示。 */
  listArchived(scope?: ConversationScope): ConversationThreadSummary[] {
    this.ensureIndex();
    this.pruneEmptyThreads();
    return this.index!.threads
      .filter((thread) => (thread.archivedAt ?? null) !== null)
      .filter((thread) => scope === undefined || conversationScope(thread.key) === scope)
      .sort((a, b) => (b.archivedAt ?? "").localeCompare(a.archivedAt ?? ""))
      .map(normalizeSummary);
  }

  /**
   * 新建一条空对话，只生成 key 与内存里的空文档，不落盘、也不进索引。
   * 用户只是点了「新建对话」又切走（或再点一次新建）时，它不会变成一条
   * 空的历史对话；发第一条消息时由 updateMessages 正式落盘并进索引。
   */
  create(scope: ConversationScope): ConversationThreadSummary {
    const now = new Date().toISOString();
    const key = conversationKeyFor(scope, `thr_${crypto.randomBytes(6).toString("hex")}`);
    // 极低概率撞上旧 key 时，允许重新使用；正常情况这里只是一个空操作。
    this.deleted.delete(key);
    const doc: ConversationDoc = {
      key,
      messages: [],
      summarizedFrom: 0,
      summary: null,
      title: null,
      titleGenerated: false,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
      plan: null,
    };
    this.cache.set(key, doc);
    return { ...this.summaryOf(doc) };
  }

  /**
   * 写入 / 清空当前对话的 To Do 清单（主 Agent 的 plan_write / plan_clear 工具调）。
   * 不动 updatedAt：清单进度变化不改变对话列表排序，也不触发归档状态变化。
   * 返回归一后真正落盘的清单（`deleted` 的对话不复活，返回 null）。
   */
  setPlan(key: ConversationKey, plan: TaskPlan | null): TaskPlan | null {
    if (this.deleted.has(key)) return null;
    const doc = this.get(key);
    const next = plan === null ? null : normalizePlan(plan);
    const before = doc.plan === null ? null : JSON.stringify(doc.plan);
    const after = next === null ? null : JSON.stringify(next);
    if (before === after) return doc.plan;
    doc.plan = next;
    this.cache.set(key, doc);
    this.persist(doc);
    this.notifyChanged();
    return doc.plan;
  }

  /** 一次 run 开始/结束时的落盘：直接以渲染层装配好的完整历史为准。 */
  updateMessages(key: ConversationKey, messages: WireMessage[]): void {
    if (this.deleted.has(key)) return;
    const doc = this.get(key);
    // 页面挂载 / 切回来时会原样 sync 一遍；内容没变就不写盘、也不记「当天有改动」。
    if (
      doc.messages.length === messages.length &&
      JSON.stringify(doc.messages) === JSON.stringify(messages)
    ) {
      return;
    }
    const firstMessage = doc.messages.length === 0 && messages.length > 0;
    doc.messages = messages;
    // 历史被清空（未来功能）时不保留旧摘要。
    if (messages.length === 0) {
      doc.summary = null;
      doc.summarizedFrom = 0;
      // 还没有任何消息、也从未进过索引就别落盘：新建的空对话切走时不该
      // 留下一条空记录（存量空文件由 pruneEmptyThreads 在列表读取时清掉）。
      // 已有历史的对话被清空时仍要正常写盘，不能让旧文件复活。
      this.ensureIndex();
      const listed = this.index!.threads.some((thread) => thread.key === key);
      if (!listed) return;
    }
    const now = new Date().toISOString();
    doc.updatedAt = now;
    if (doc.createdAt === null) doc.createdAt = now;
    if (doc.title === null) doc.title = titleFrom(messages);
    this.cache.set(key, doc);
    this.persist(doc);
    this.upsertMeta(doc);
    // 新建的空对话在首条消息落盘这一刻才进历史列表：通知界面刷新。
    if (firstMessage) this.onMetaChange?.({ key, kind: "created" });
    this.notifyChanged();
  }

  /**
   * 压缩落点：把 messages[summarizedFrom..nextFrom) 并入 summary。
   * nextFrom 由调用方（AgentRuntime）按阈值和保留条数算好。
   */
  applySummary(key: ConversationKey, summary: string, nextFrom: number): void {
    if (this.deleted.has(key)) return;
    const doc = this.get(key);
    doc.summary = summary;
    doc.summarizedFrom = Math.max(0, Math.min(nextFrom, doc.messages.length));
    doc.updatedAt = new Date().toISOString();
    this.persist(doc);
    this.upsertMeta(doc);
    this.notifyChanged();
  }

  /**
   * 不写摘要的截尾（模拟面试用）：只把 `summarizedFrom` 推到 nextFrom，
   * 摘要保持不变。原文仍在 `messages` 里，需要时可用 conversation_read / conversation_search 回查。
   */
  trimHistory(key: ConversationKey, nextFrom: number): void {
    if (this.deleted.has(key)) return;
    const doc = this.get(key);
    const clamped = Math.max(doc.summarizedFrom, Math.min(nextFrom, doc.messages.length));
    if (clamped === doc.summarizedFrom) return;
    doc.summarizedFrom = clamped;
    doc.updatedAt = new Date().toISOString();
    this.persist(doc);
    this.upsertMeta(doc);
    this.notifyChanged();
  }

  /**
   * 第一轮结束后的模型标题：覆盖首条消息截断出来的临时标题。
   * 只写一次（`titleGenerated`），不把 updatedAt 往前挪——标题变化不代表有新消息。
   */
  setTitle(key: ConversationKey, title: string, generated: boolean): void {
    if (this.deleted.has(key)) return;
    const doc = this.get(key);
    const next = clipTitle(title.trim());
    if (next === "" || (generated && doc.titleGenerated)) return;
    doc.title = next;
    if (generated) doc.titleGenerated = true;
    this.persist(doc);
    this.upsertMeta(doc);
    this.onMetaChange?.({ key, kind: "title" });
  }

  /** 归档：从普通列表隐藏。调用方负责先中止这条对话的 run / 工作流。 */
  archive(key: ConversationKey): void {
    if (this.deleted.has(key)) return;
    const doc = this.get(key);
    // 空对话归档等于删除：还没发过任何消息就别在归档记录里再留一条空记录。
    if (doc.messages.length === 0) {
      this.dropThread(key);
      return;
    }
    if (doc.archivedAt !== null) return;
    doc.archivedAt = new Date().toISOString();
    this.persist(doc);
    this.upsertMeta(doc);
    this.onMetaChange?.({ key, kind: "archive" });
  }

  /** 恢复归档：回到普通列表。 */
  restore(key: ConversationKey): void {
    if (this.deleted.has(key)) return;
    const doc = this.get(key);
    if (doc.archivedAt === null) return;
    doc.archivedAt = null;
    this.persist(doc);
    this.upsertMeta(doc);
    this.onMetaChange?.({ key, kind: "restore" });
  }

  /** 删除一条会话：内存 + 磁盘一起清。 */
  remove(key: ConversationKey): void {
    this.deleted.add(key);
    this.cache.delete(key);
    try {
      fs.rmSync(this.file(key), { force: true });
    } catch {
      // 文件已被手动删掉之类：内存才是事实，忽略磁盘错误。
    }
    this.ensureIndex();
    const before = this.index!.threads.length;
    this.index!.threads = this.index!.threads.filter((thread) => thread.key !== key);
    if (this.index!.threads.length !== before) this.persistIndex();
  }

  /** 永久删除当前工作空间里的全部归档对话：内存、索引与磁盘文件一起清。 */
  removeArchived(): number {
    this.ensureIndex();
    const archived = this.index!.threads.filter((thread) => (thread.archivedAt ?? null) !== null);
    if (archived.length === 0) return 0;
    for (const thread of archived) {
      this.deleted.add(thread.key);
      this.cache.delete(thread.key);
      try {
        fs.rmSync(this.file(thread.key), { force: true });
      } catch {
        // 文件已经不在之类：索引与内存清掉即可。
      }
    }
    const keys = new Set(archived.map((thread) => thread.key));
    this.index!.threads = this.index!.threads.filter((thread) => !keys.has(thread.key));
    this.persistIndex();
    return keys.size;
  }

  /** 删除一个场景下的全部对话（如删除面试时连带 `interview:<id>` 的所有线程）。 */
  removeScope(scope: ConversationScope): void {
    this.ensureIndex();
    const keys = new Set<string>([scope]);
    for (const thread of this.index!.threads) {
      if (conversationScope(thread.key) === scope) keys.add(thread.key);
    }
    for (const key of keys) {
      this.deleted.add(key);
      this.cache.delete(key);
      try {
        fs.rmSync(this.file(key), { force: true });
      } catch {
        // 同上：删不掉就交给下次重建索引时自然消失。
      }
    }
    this.index!.threads = this.index!.threads.filter(
      (thread) => conversationScope(thread.key) !== scope,
    );
    this.persistIndex();
  }

  /**
   * 旧版的「投递」独立模块（scope = applications）已并入岗位模块：
   * 把它的对话文件改名到 jobs scope，历史消息继续可读。
   * 默认对话 `applications` 变成 `jobs#legacy-applications`，独立线程
   * `applications#<threadId>` 变成 `jobs#<threadId>`；撞名时加后缀。
   */
  private migrateLegacyApplications(): void {
    const dir = this.workspace.conversations;
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return;
    }

    let changed = false;
    for (const name of names) {
      if (!name.endsWith(".json") || name === INDEX_FILE) continue;
      let oldKey: string;
      try {
        oldKey = decodeURIComponent(name.slice(0, -".json".length));
      } catch {
        continue;
      }
      // 旧 scope 已从联合类型里移除，这里按字符串比较做一次性迁移。
      if ((conversationScope(oldKey) as string) !== "applications") continue;

      const delimiter = oldKey.indexOf("#");
      const threadId = delimiter < 0 ? "legacy-applications" : oldKey.slice(delimiter + 1);
      const newKey = this.uniqueJobsKey(threadId);
      try {
        const raw: unknown = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
        if (!isRecord(raw)) continue;
        writeJsonFile(this.file(newKey as ConversationKey), { ...raw, key: newKey });
        fs.rmSync(path.join(dir, name), { force: true });
        changed = true;
      } catch {
        // 单条坏文件不拖垮迁移，留在原处。
      }
    }

    if (changed) {
      // 索引里还是旧 key：删掉让它从文件重建（标题与时间都在正文里）。
      try {
        fs.rmSync(this.indexPath(), { force: true });
      } catch {
        // 删不掉就下次重建索引时以文件为准。
      }
      this.index = null;
    }
  }

  private uniqueJobsKey(threadId: string): string {
    const base = threadId === "" ? "legacy-applications" : threadId;
    let candidate = `jobs#${base}`;
    for (let n = 2; fs.existsSync(this.file(candidate as ConversationKey)); n += 1) {
      candidate = `jobs#${base}-${n}`;
    }
    return candidate;
  }

  private persist(doc: ConversationDoc): void {
    writeJsonFile(this.file(doc.key), doc);
  }

  private file(key: string): string {
    // 复合 key 含 ':' / '#' 等文件系统不安全字符：整体 encodeURIComponent（可逆）。
    return path.join(this.workspace.conversations, `${encodeURIComponent(key)}.json`);
  }

  private indexPath(): string {
    return path.join(this.workspace.conversations, INDEX_FILE);
  }

  private ensureIndex(): void {
    if (this.index !== null) return;
    try {
      const raw = fs.readFileSync(this.indexPath(), "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (isThreadIndex(parsed)) {
        this.index = parsed;
        return;
      }
    } catch {
      // 没有索引 / 内容坏了：从会话文件重建。
    }
    this.index = this.rebuildIndex();
  }

  /** 首次升级或索引损坏时扫一遍会话文件；旧 key 自然成为默认对话。 */
  private rebuildIndex(): ThreadIndex {
    const threads: ConversationThreadSummary[] = [];
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.workspace.conversations);
    } catch {
      // 工作空间目录还没建好：当成空索引。
    }
    for (const name of names) {
      if (!name.endsWith(".json") || name === INDEX_FILE) continue;
      try {
        const raw = fs.readFileSync(path.join(this.workspace.conversations, name), "utf8");
        const parsed: unknown = JSON.parse(raw);
        const key = readKey(parsed) ?? decodeURIComponent(name.slice(0, -".json".length));
        const doc = parseDoc(key as ConversationKey, parsed);
        threads.push(this.summaryOf(doc));
      } catch {
        // 单个文件坏了不影响其他对话。
      }
    }
    const index: ThreadIndex = { version: 1, threads };
    this.index = index;
    this.persistIndex();
    return index;
  }

  /**
   * 清理存量空对话（旧版本新建即落盘留下的空记录）。只删「零消息」的线程：
   * 内存、索引与磁盘文件一起清；有消息的对话一行不动。每次 list / listArchived
   * 先跑一遍，列表读取时自动把历史里残留的空对话收敛掉。
   */
  private pruneEmptyThreads(): void {
    let changed = false;
    for (const thread of [...this.index!.threads]) {
      const doc = this.cache.get(thread.key);
      const messages = (doc?.messages.length ?? thread.messageCount) || 0;
      if (messages > 0) continue;
      // 缓存里没有这条时内容只能靠线程摘要（messageCount 0 即空）；摘要若
      // 非空，保险起见读一次文件确认，避免误删有消息的对话。
      if (doc === undefined) {
        const disk = this.read(thread.key as ConversationKey);
        if (disk.messages.length > 0) continue;
      }
      this.cache.delete(thread.key);
      this.index!.threads = this.index!.threads.filter((entry) => entry.key !== thread.key);
      try {
        fs.rmSync(this.file(thread.key), { force: true });
      } catch {
        // 文件已不在之类：索引清掉即可。
      }
      changed = true;
    }
    if (changed) this.persistIndex();
  }

  /** 丢弃一条尚未落盘（或不值得落盘）的空对话：内存/索引/文件一起清，不留 tombstone。 */
  private dropThread(key: ConversationKey): void {
    this.cache.delete(key);
    try {
      fs.rmSync(this.file(key), { force: true });
    } catch {
      // 文件不存在（新建的空对话从未落盘）：清内存即可。
    }
    if (this.index !== null) {
      const next = this.index.threads.filter((thread) => thread.key !== key);
      if (next.length !== this.index.threads.length) {
        this.index.threads = next;
        this.persistIndex();
      }
    }
  }

  private upsertMeta(doc: ConversationDoc): void {
    this.ensureIndex();
    const summary = this.summaryOf(doc);
    const at = this.index!.threads.findIndex((thread) => thread.key === doc.key);
    if (at >= 0) this.index!.threads[at] = summary;
    else this.index!.threads.push(summary);
    this.persistIndex();
  }

  private persistIndex(): void {
    if (this.index === null) return;
    writeJsonFile(this.indexPath(), this.index);
  }

  private summaryOf(doc: ConversationDoc): ConversationThreadSummary {
    return {
      key: doc.key,
      title: doc.title ?? titleFrom(doc.messages),
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
      messageCount: doc.messages.length,
      archivedAt: doc.archivedAt,
    };
  }

  private read(key: ConversationKey): ConversationDoc {
    try {
      const raw = fs.readFileSync(this.file(key), "utf8");
      return parseDoc(key, JSON.parse(raw));
    } catch {
      return emptyDoc(key);
    }
  }
}

function emptyDoc(key: ConversationKey): ConversationDoc {
  return {
    key,
    messages: [],
    summarizedFrom: 0,
    summary: null,
    title: null,
    titleGenerated: false,
    createdAt: null,
    updatedAt: null,
    archivedAt: null,
    plan: null,
  };
}

/** 旧索引里没有归档 / 自动标题字段：读出来时补默认值，避免列表拿到 undefined。 */
function normalizeSummary(thread: ConversationThreadSummary): ConversationThreadSummary {
  return {
    ...thread,
    archivedAt: thread.archivedAt ?? null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isThreadIndex(value: unknown): value is ThreadIndex {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record.version === 1 &&
    Array.isArray(record.threads) &&
    record.threads.every(
      (thread: unknown) =>
        typeof thread === "object" &&
        thread !== null &&
        typeof (thread as Record<string, unknown>).key === "string",
    )
  );
}

function readKey(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const key = (value as Record<string, unknown>).key;
  return typeof key === "string" ? key : null;
}

function parseDoc(key: ConversationKey, value: unknown): ConversationDoc {
  if (typeof value !== "object" || value === null) throw new Error("bad doc");
  const record = value as Record<string, unknown>;
  const messages = Array.isArray(record.messages)
    ? (record.messages as WireMessage[]).filter(
        (message) => typeof message?.id === "string" && Array.isArray(message?.parts),
      )
    : [];
  const updatedAt = typeof record.updatedAt === "string" ? record.updatedAt : null;
  return {
    key,
    messages,
    summarizedFrom:
      typeof record.summarizedFrom === "number"
        ? Math.max(0, Math.min(record.summarizedFrom, messages.length))
        : 0,
    summary: typeof record.summary === "string" ? record.summary : null,
    title: typeof record.title === "string" ? record.title : titleFrom(messages),
    titleGenerated: record.titleGenerated === true,
    createdAt: typeof record.createdAt === "string" ? record.createdAt : updatedAt,
    updatedAt,
    archivedAt: typeof record.archivedAt === "string" ? record.archivedAt : null,
    plan: parsePlan(record.plan),
  };
}

/** 旧的对话文件没有 `plan` 字段；内容不对就当成没有清单。 */
function parsePlan(value: unknown): TaskPlan | null {
  if (!isRecord(value)) return null;
  if (!Array.isArray(value.items)) return null;
  const items: PlanItem[] = [];
  for (const raw of value.items) {
    if (!isRecord(raw)) continue;
    const id = typeof raw.id === "string" ? raw.id : "";
    const content = typeof raw.content === "string" ? raw.content : "";
    const status = raw.status;
    if (id === "" || content === "") continue;
    if (status !== "pending" && status !== "in_progress" && status !== "done") continue;
    items.push({ id, content, status });
  }
  if (items.length === 0) return null;
  return normalizePlan({
    title: typeof value.title === "string" ? value.title : null,
    items,
    updatedAt: typeof value.updatedAt === "string" ? value.updatedAt : new Date(0).toISOString(),
  });
}

/** 清单归一：项数 / 内容长度裁剪、id 去重、最多保留一条 in_progress。 */
function normalizePlan(plan: TaskPlan): TaskPlan | null {
  const seen = new Set<string>();
  const items: PlanItem[] = [];
  let active = false;
  for (const item of plan.items) {
    if (items.length >= MAX_PLAN_ITEMS) break;
    const content = clipPlanItem(item.content);
    if (content === "") continue;
    let id = item.id;
    if (id === "" || seen.has(id)) id = `p${items.length + 1}`;
    while (seen.has(id)) id = `${id}_`;
    seen.add(id);
    let status: PlanItemStatus = item.status;
    if (status === "in_progress") {
      if (active) status = "pending";
      else active = true;
    }
    items.push({ id, content, status });
  }
  if (items.length === 0) return null;
  const title = typeof plan.title === "string" ? plan.title.trim().slice(0, 60) : "";
  return {
    title: title === "" ? null : title,
    items,
    updatedAt:
      typeof plan.updatedAt === "string" && plan.updatedAt !== ""
        ? plan.updatedAt
        : new Date().toISOString(),
  };
}

function clipPlanItem(text: string): string {
  const chars = Array.from(text.replace(/\s+/g, " ").trim());
  if (chars.length === 0) return "";
  return chars.length <= MAX_PLAN_ITEM_CHARS
    ? chars.join("")
    : `${chars.slice(0, MAX_PLAN_ITEM_CHARS - 1).join("")}…`;
}

function compareThreads(a: ConversationThreadSummary, b: ConversationThreadSummary): number {
  return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
}

/** 第一条用户消息 → 列表标题：正文优先，纯附件时用文件名。 */
function titleFrom(messages: WireMessage[]): string | null {
  for (const message of messages) {
    if (message.role !== "user") continue;
    const texts: string[] = [];
    const files: string[] = [];
    const skills: string[] = [];
    for (const raw of message.parts) {
      if (typeof raw !== "object" || raw === null) continue;
      const part = raw as { type?: unknown; text?: unknown; data?: unknown };
      if (part.type === "text" && typeof part.text === "string") {
        const text = part.text.replace(/\s+/g, " ").trim();
        if (text !== "") texts.push(text);
      }
      if (part.type === "data-upload" && typeof part.data === "object" && part.data !== null) {
        const fileName = (part.data as { fileName?: unknown }).fileName;
        if (typeof fileName === "string" && fileName !== "") files.push(fileName);
      }
      if (part.type === "data-skill" && typeof part.data === "object" && part.data !== null) {
        const name = (part.data as { name?: unknown }).name;
        if (typeof name === "string" && name !== "") skills.push(name);
      }
    }
    const text = texts.join(" ").trim();
    if (text !== "") return clipTitle(text);
    if (files.length > 0) return clipTitle(`上传：${files[0]}`);
    if (skills.length > 0) return clipTitle(`/${skills[0]}`);
  }
  return null;
}

function clipTitle(text: string): string {
  const chars = Array.from(text);
  return chars.length <= TITLE_LIMIT ? text : `${chars.slice(0, TITLE_LIMIT).join("")}…`;
}
