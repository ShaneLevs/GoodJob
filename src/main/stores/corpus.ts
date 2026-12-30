import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

import type {
  CorpusDraft,
  CorpusImportedInterview,
  CorpusItem,
  CorpusOverwriteDraft,
  CorpusSnapshot,
  CorpusSuggestion,
} from "@shared/types";

import { normalizeCorpusQuestionKey } from "../services/corpus";
import { ensureDir, writeJsonFile, type WorkspacePaths } from "../workspace/paths";

/*
 * 面试语料库（工作空间级 corpus.json）：
 * - 卡片 CRUD：question trim 后必填，answer 可为空字符串；
 * - 待确认建议与覆盖回答分开：任务只写 suggestion，弹窗确认才写 answer；
 * - importedInterviews 记录整理过的面试：删除卡片不清理它，避免重复导入复活；
 * - 所有写入都先组装完整文档再落盘，失败不破坏内存里的旧状态。
 */

interface CorpusDoc {
  version: 1;
  items: CorpusItem[];
  importedInterviews: Record<string, CorpusImportedInterview>;
}

function nowIso(): string {
  return new Date().toISOString();
}

function newCorpusId(): string {
  return `ci_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

function newSuggestionId(): string {
  return `cgs_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function nullableStr(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function strList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const text = str(entry).trim();
    return text === "" ? [] : [text];
  });
}

/** 标签归一化：去首尾与多余空白、忽略大小写去重（保留第一次出现的写法）。 */
function normalizeTags(value: unknown): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of strList(value)) {
    const tag = raw.replace(/\s+/g, " ").trim();
    if (tag === "") continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(tag);
  }
  return result;
}

function reviveSuggestion(raw: unknown): CorpusSuggestion | null {
  if (!isRecord(raw)) return null;
  const text = str(raw.text).trim();
  const id = str(raw.id).trim();
  if (text === "" || id === "") return null;
  const source = isRecord(raw.source) ? raw.source : {};
  const jobIds = strList(source.jobIds);
  const jobTitles = strList(source.jobTitles);
  const otherRaw = Number(source.otherCount);
  const direction = str(source.direction).trim();
  return {
    id,
    text,
    generatedAt: str(raw.generatedAt) || nowIso(),
    taskId: str(raw.taskId),
    source: {
      resumeUsed: source.resumeUsed === true,
      jobIds,
      jobTitles,
      otherCount: Number.isFinite(otherRaw) && otherRaw > 0 ? Math.round(otherRaw) : 0,
      ...(direction === "" ? {} : { direction }),
    },
  };
}

function reviveItem(raw: unknown, file: string): CorpusItem | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id).trim() || file.slice(0, -".json".length);
  const question = str(raw.question).trim();
  if (question === "") return null;
  const fallback = nowIso();
  return {
    id,
    question,
    answer: str(raw.answer),
    tags: normalizeTags(raw.tags),
    source: raw.source === "interview" ? "interview" : "manual",
    sourceInterviewId: nullableStr(raw.sourceInterviewId),
    sourceJobId: nullableStr(raw.sourceJobId),
    suggestion: reviveSuggestion(raw.suggestion),
    createdAt: str(raw.createdAt) || fallback,
    updatedAt: str(raw.updatedAt) || str(raw.createdAt) || fallback,
  };
}

function reviveImported(raw: unknown): Record<string, CorpusImportedInterview> {
  const result: Record<string, CorpusImportedInterview> = {};
  if (!isRecord(raw)) return result;
  for (const [key, value] of Object.entries(raw)) {
    const id = key.trim();
    if (id === "" || !isRecord(value)) continue;
    const countRaw = Number(value.count);
    result[id] = {
      importedAt: str(value.importedAt) || nowIso(),
      count: Number.isFinite(countRaw) && countRaw >= 0 ? Math.round(countRaw) : 0,
    };
  }
  return result;
}

export class CorpusStore {
  private workspace: WorkspacePaths;
  private doc: CorpusDoc = { version: 1, items: [], importedInterviews: {} };

  constructor(
    workspace: WorkspacePaths,
    private readonly onChange?: () => void,
  ) {
    this.workspace = workspace;
    this.reload();
  }

  useWorkspace(workspace: WorkspacePaths): void {
    this.workspace = workspace;
    this.reload();
  }

  private reload(): void {
    const file = this.workspace.corpus;
    ensureDir(path.dirname(file));
    if (!fs.existsSync(file)) {
      this.doc = { version: 1, items: [], importedInterviews: {} };
      return;
    }
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
      if (!isRecord(raw)) throw new Error("bad corpus document");
      const items = Array.isArray(raw.items)
        ? raw.items.flatMap((entry, index): CorpusItem[] => {
            const item = reviveItem(entry, `item-${index}`);
            return item === null ? [] : [item];
          })
        : [];
      this.doc = {
        version: 1,
        items,
        importedInterviews: reviveImported(raw.importedInterviews),
      };
    } catch {
      // 坏文件 / 旧版空文件：按空语料处理，不让整个工作空间打不开。
      this.doc = { version: 1, items: [], importedInterviews: {} };
    }
  }

  /** 整体落盘：先序列化写入，成功后才替换内存里的文档。 */
  private commit(next: CorpusDoc): void {
    writeJsonFile(this.workspace.corpus, next);
    this.doc = next;
    try {
      this.onChange?.();
    } catch {
      // 广播失败不影响已成功的写入。
    }
  }

  list(): CorpusItem[] {
    return this.doc.items.map((item) => ({
      ...item,
      tags: [...item.tags],
      suggestion: item.suggestion === null ? null : { ...item.suggestion, source: { ...item.suggestion.source } },
    }));
  }

  get(id: string): CorpusItem | null {
    return this.list().find((item) => item.id === id) ?? null;
  }

  snapshot(): CorpusSnapshot {
    return {
      items: this.list().sort(
        (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
      ),
      importedInterviews: { ...this.doc.importedInterviews },
    };
  }

  importedOf(interviewId: string): CorpusImportedInterview | null {
    return this.doc.importedInterviews[interviewId] ?? null;
  }

  isInterviewImported(interviewId: string): boolean {
    return this.doc.importedInterviews[interviewId] !== undefined;
  }

  private mustGet(id: string): CorpusItem {
    const item = this.doc.items.find((entry) => entry.id === id);
    if (item === undefined) throw new Error("语料卡片不存在或已被删除。");
    return item;
  }

  private nextDocWith(updater: (items: CorpusItem[]) => CorpusItem[]): CorpusDoc {
    return {
      version: 1,
      items: updater(this.doc.items),
      importedInterviews: this.doc.importedInterviews,
    };
  }

  create(draft: CorpusDraft): CorpusItem {
    const question = str(draft.question).trim();
    if (question === "") throw new Error("问题不能为空。");
    const now = nowIso();
    const item: CorpusItem = {
      id: newCorpusId(),
      question,
      answer: str(draft.answer),
      tags: normalizeTags(draft.tags),
      source: "manual",
      sourceInterviewId: null,
      sourceJobId: null,
      suggestion: null,
      createdAt: now,
      updatedAt: now,
    };
    this.commit(this.nextDocWith((items) => [...items, item]));
    return this.get(item.id) as CorpusItem;
  }

  /**
   * 批量新增卡片：全部校验通过后一次性落盘，避免批量生成到一半留下半批数据。
   * 类似 importInterview，最前面的条目 createdAt 更新，界面按新到旧显示时保持传入顺序。
   */
  createMany(drafts: CorpusDraft[]): CorpusItem[] {
    if (drafts.length === 0) throw new Error("至少需要一条问答。");
    const cleaned = drafts.map((draft, index) => {
      const question = str(draft.question).trim();
      if (question === "") throw new Error(`第 ${index + 1} 条的问题不能为空。`);
      return { question, answer: str(draft.answer), tags: normalizeTags(draft.tags) };
    });
    const base = Date.now();
    const created: CorpusItem[] = cleaned.map((entry, index) => {
      const stamp = new Date(base - index).toISOString();
      return {
        id: newCorpusId(),
        question: entry.question,
        answer: entry.answer,
        tags: entry.tags,
        source: "manual",
        sourceInterviewId: null,
        sourceJobId: null,
        suggestion: null,
        createdAt: stamp,
        updatedAt: stamp,
      };
    });
    this.commit(this.nextDocWith((items) => [...items, ...created]));
    return this.list().filter((item) => created.some((entry) => entry.id === item.id));
  }

  update(id: string, draft: CorpusDraft): CorpusItem {
    const current = this.mustGet(id);
    const question = str(draft.question).trim();
    if (question === "") throw new Error("问题不能为空。");
    const next: CorpusItem = {
      ...current,
      question,
      answer: draft.answer === undefined ? current.answer : str(draft.answer),
      tags: draft.tags === undefined ? [...current.tags] : normalizeTags(draft.tags),
      updatedAt: nowIso(),
    };
    this.commit(this.nextDocWith((items) => items.map((item) => (item.id === id ? next : item))));
    return this.get(id) as CorpusItem;
  }

  remove(id: string): void {
    const current = this.mustGet(id);
    void current;
    this.commit(this.nextDocWith((items) => items.filter((item) => item.id !== id)));
  }

  /** 「忽略」：只清待确认建议，不动回答。 */
  discardSuggestion(id: string): CorpusItem {
    const current = this.mustGet(id);
    if (current.suggestion === null) return this.get(id) as CorpusItem;
    const next: CorpusItem = { ...current, suggestion: null, updatedAt: nowIso() };
    this.commit(this.nextDocWith((items) => items.map((item) => (item.id === id ? next : item))));
    return this.get(id) as CorpusItem;
  }

  /**
   * 「覆盖当前回答」：核对正在查看的建议 id，只有仍指向当前待确认建议才写回。
   * 正文非空；问题 / 来源 / createdAt 不变，只改 answer、清 suggestion、更新 updatedAt。
   */
  overwriteSuggestion(id: string, draft: CorpusOverwriteDraft): CorpusItem {
    const current = this.mustGet(id);
    if (current.suggestion === null) {
      throw new Error("这条优化建议已经不存在了（可能已被忽略或覆盖），卡片未改动。");
    }
    if (draft.suggestionId.trim() !== current.suggestion.id) {
      throw new Error("这条优化建议已经过期（可能已被新的建议替换），卡片未改动，请刷新后再试。");
    }
    const text = str(draft.text).trim();
    if (text === "") throw new Error("优化后的回答不能为空。");
    const now = nowIso();
    const next: CorpusItem = {
      ...current,
      answer: text,
      suggestion: null,
      updatedAt: now,
    };
    this.commit(this.nextDocWith((items) => items.map((item) => (item.id === id ? next : item))));
    return this.get(id) as CorpusItem;
  }

  /** 后台优化成功：只写入待确认建议，不动原回答与 updatedAt。 */
  setSuggestion(id: string, suggestion: CorpusSuggestion): CorpusItem {
    const current = this.mustGet(id);
    if (current.suggestion !== null) {
      throw new Error("这张卡片已有一条待确认的优化建议，本次结果未写入。");
    }
    const next: CorpusItem = {
      ...current,
      suggestion: { ...suggestion, source: { ...suggestion.source } },
    };
    this.commit(this.nextDocWith((items) => items.map((item) => (item.id === id ? next : item))));
    return this.get(id) as CorpusItem;
  }

  newSuggestion(input: Omit<CorpusSuggestion, "id">): CorpusSuggestion {
    return { ...input, id: newSuggestionId() };
  }

  /**
   * 整理面试：跳过语料库里已有问题（trim + 空白归一 + 忽略大小写）与同批重复问题后一次性写入新卡片，
   * 并记录 importedInterviews（即使全部重复、没有新增卡片也记录，避免反复整理）。
   * 同一场面试只能整理一次（即使旧卡片后来被删）；零有效问答直接拒绝。
   */
  importInterview(
    interviewId: string,
    entries: Array<{ question: string; answer: string; duplicate?: boolean }>,
    sourceJobId: string | null,
  ): CorpusItem[] {
    const key = interviewId.trim();
    if (key === "") throw new Error("面试 id 不能为空。");
    if (this.doc.importedInterviews[key] !== undefined) {
      throw new Error("这场面试已经整理过了，不能重复整理到语料库。");
    }
    const cleaned = entries.flatMap((entry) => {
      const question = str(entry.question).trim();
      const answer = str(entry.answer).trim();
      return question === "" || answer === ""
        ? []
        : [{ question, answer, duplicate: entry.duplicate === true }];
    });
    if (cleaned.length === 0) {
      throw new Error("这场面试没有整理出有效的问答，没有写入语料库。");
    }
    const seen = new Set(this.doc.items.map((item) => normalizeCorpusQuestionKey(item.question)));
    const fresh = cleaned.filter((entry) => {
      const questionKey = normalizeCorpusQuestionKey(entry.question);
      if (entry.duplicate) {
        seen.add(questionKey);
        return false;
      }
      if (seen.has(questionKey)) return false;
      seen.add(questionKey);
      return true;
    });
    const base = Date.now();
    const created: CorpusItem[] = fresh.map((entry, index) => {
      // 题号越靠前 createdAt 越新：显示按 createdAt 新到旧，导入后在顶部保持提问顺序。
      const stamp = new Date(base - index).toISOString();
      return {
        id: newCorpusId(),
        question: entry.question,
        answer: entry.answer,
        tags: [],
        source: "interview",
        sourceInterviewId: key,
        sourceJobId,
        suggestion: null,
        createdAt: stamp,
        updatedAt: stamp,
      };
    });
    const next: CorpusDoc = {
      version: 1,
      items: [...this.doc.items, ...created],
      importedInterviews: {
        ...this.doc.importedInterviews,
        [key]: { importedAt: new Date(base).toISOString(), count: created.length },
      },
    };
    this.commit(next);
    return this.list().filter((item) => created.some((entry) => entry.id === item.id));
  }
}
