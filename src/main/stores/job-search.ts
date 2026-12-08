import fs from "node:fs";

import type {
  JobSearchFilters,
  JobSearchPreferences,
  JobSearchPreferencesDraft,
  JobSearchScoring,
} from "@shared/types";

import { writeJsonFile, type WorkspacePaths } from "../workspace/paths";
import { isRecord } from "./json-collection";

/* ————————————————————————— 求职偏好 ————————————————————————— */

/**
 * 偏好变化广播：Agent 工具与 IPC 写的是同一个 store，装配时注册一次，
 * 页面（求职偏好 / 岗位表）据此重拉，不用等切模块重挂载。
 * 与 `json-collection` 的集合广播同一个套路：模块级监听，省得每个构造点传回调。
 */
let changeListener: ((prefs: JobSearchPreferences) => void) | null = null;

export function onJobSearchChanged(
  listener: ((prefs: JobSearchPreferences) => void) | null,
): void {
  changeListener = listener;
}

function notifyChanged(prefs: JobSearchPreferences): void {
  try {
    changeListener?.(prefs);
  } catch {
    // 广播失败不影响这次写入本身。
  }
}

/** 偏好里的五个自由列表（Agent 的 add / remove 只动它们）。 */
export type PreferenceListKey =
  | "keywords"
  | "cities"
  | "excludeCompanies"
  | "excludeTitleWords"
  | "excludeJdWords";

export type PreferenceListOperations = Partial<Record<PreferenceListKey, string[]>>;

export interface PreferenceOperations {
  /** 整字段替换（与设置页保存同语义）：数组整体替换，标量直接覆盖。 */
  patch?: JobSearchPreferencesDraft;
  /** 优先于 patch 之前的增量：去重后追加。 */
  add?: PreferenceListOperations;
  /** 与 add 一起生效：先删后加。 */
  remove?: PreferenceListOperations;
}

/**
 * 求职偏好（`<workspace>/job-search.json`，0600）：跟着工作区走。
 * 不同求职方向（后端 / 产品 / 换城市）应该是不同工作区，共用一份偏好会互相打架。
 *
 * 这是 Agent 可直接编辑的**独立配置文件**：Agent 通过 `job_search_preferences` /
 * `job_search_preferences_update` 读写它，用户通过左栏「求职偏好」页读写它，
 * 两侧始终落在同一个文件、同一套归一化规则上。
 *
 * 读取永远给一份完整、合法的配置：文件缺失 / 坏了就回默认值（全放行），
 * 不主动落盘覆盖——用户可能有半份手写配置等着修。
 */
export class JobSearchStore {
  private workspace: WorkspacePaths;
  private doc: JobSearchPreferences;
  /**
   * 保存后的广播出口（实例级，可选）。应用装配只用模块级的 `onJobSearchChanged`
   * （它能带整份配置、并顺带广播 `domain:changed`）；这个字段留给冒烟脚本
   * 与将来需要绑单个 store 实例的调用方。
   */
  onChange: ((prefs: JobSearchPreferences) => void) | null = null;

  constructor(workspace: WorkspacePaths) {
    this.workspace = workspace;
    this.doc = this.read();
  }

  useWorkspace(workspace: WorkspacePaths): void {
    this.workspace = workspace;
    this.doc = this.read();
  }

  get(): JobSearchPreferences {
    return this.doc;
  }

  /** 整字段保存（设置页走这里）：省略 = 保持原值，数组整体替换。 */
  save(draft: JobSearchPreferencesDraft): JobSearchPreferences {
    this.doc = normalizePreferences({
      version: 1,
      filters: { ...this.doc.filters, ...(draft.filters ?? {}) },
      scoring: { ...this.doc.scoring, ...(draft.scoring ?? {}) },
    });
    writeJsonFile(this.file(), this.doc);
    this.broadcast();
    return this.doc;
  }

  /** Agent 的增量更新：先删后加的列表操作，再叠加整字段 patch。 */
  apply(ops: PreferenceOperations): JobSearchPreferences {
    this.doc = applyPreferenceOperations(this.doc, ops);
    writeJsonFile(this.file(), this.doc);
    this.broadcast();
    return this.doc;
  }

  private broadcast(): void {
    notifyChanged(this.doc);
    this.onChange?.(this.doc);
  }

  private file(): string {
    return this.workspace.jobSearch;
  }

  private read(): JobSearchPreferences {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.file(), "utf8"));
      if (!isRecord(raw)) return defaultPreferences();
      return normalizePreferences({
        version: 1,
        filters: isRecord(raw.filters) ? raw.filters : {},
        scoring: isRecord(raw.scoring) ? raw.scoring : {},
      });
    } catch {
      return defaultPreferences();
    }
  }
}

const LIST_KEYS: readonly PreferenceListKey[] = [
  "keywords",
  "cities",
  "excludeCompanies",
  "excludeTitleWords",
  "excludeJdWords",
];

/**
 * 把「补几条 / 删几条 / 整体替换」合到当前偏好上（纯函数，冒烟可直跑）。
 * remove 先执行、add 后执行，最后才应用 patch——patch 里的同名字段是最终裁决。
 */
export function applyPreferenceOperations(
  current: JobSearchPreferences,
  ops: PreferenceOperations,
): JobSearchPreferences {
  const filters: JobSearchFilters = { ...current.filters };

  for (const key of LIST_KEYS) {
    let list = filters[key];
    const drop = ops.remove?.[key];
    if (drop !== undefined && drop.length > 0) {
      const blocked = new Set(drop.map((item) => item.trim().toLowerCase()).filter((item) => item !== ""));
      if (blocked.size > 0) list = list.filter((item) => !blocked.has(item.trim().toLowerCase()));
    }
    const add = ops.add?.[key];
    if (add !== undefined && add.length > 0) list = [...list, ...add];
    filters[key] = list;
  }

  return normalizePreferences({
    version: 1,
    filters: { ...filters, ...(ops.patch?.filters ?? {}) },
    scoring: { ...current.scoring, ...(ops.patch?.scoring ?? {}) },
  });
}

/** 默认：所有硬筛关闭（不误杀任何已有岗位），二次复核关闭（多一次模型调用）。 */
export function defaultPreferences(): JobSearchPreferences {
  return {
    version: 1,
    filters: {
      keywords: [],
      cities: [],
      salary: null,
      allowUnparsedSalary: true,
      allowInternship: true,
      allowOutsourcing: true,
      excludeCompanies: [],
      excludeTitleWords: [],
      excludeJdWords: [],
      hrActiveMaxDays: null,
    },
    scoring: {
      minMatchScore: null,
      secondReview: false,
    },
  };
}

/** 清洗 + 校验：数组去空去重、数值夹到合理区间、非法值回退默认。 */
export function normalizePreferences(input: {
  version?: number;
  filters?: Partial<JobSearchFilters> | Record<string, unknown>;
  scoring?: Partial<JobSearchScoring> | Record<string, unknown>;
}): JobSearchPreferences {
  const defaults = defaultPreferences();
  const rawFilters = input.filters ?? {};
  const rawScoring = input.scoring ?? {};

  const salary = readSalary(rawFilters.salary);
  const hrActiveMaxDays = readOptionalInt(rawFilters.hrActiveMaxDays, 0, 3650);

  return {
    version: 1,
    filters: {
      keywords: readStringList(rawFilters.keywords, 20, 40),
      cities: readStringList(rawFilters.cities, 20, 40),
      salary,
      allowUnparsedSalary: readBool(rawFilters.allowUnparsedSalary, defaults.filters.allowUnparsedSalary),
      allowInternship: readBool(rawFilters.allowInternship, defaults.filters.allowInternship),
      allowOutsourcing: readBool(rawFilters.allowOutsourcing, defaults.filters.allowOutsourcing),
      excludeCompanies: readStringList(rawFilters.excludeCompanies, 200, 80),
      excludeTitleWords: readStringList(rawFilters.excludeTitleWords, 200, 40),
      excludeJdWords: readStringList(rawFilters.excludeJdWords, 200, 40),
      hrActiveMaxDays,
    },
    scoring: {
      minMatchScore: readOptionalInt(rawScoring.minMatchScore, 0, 100),
      secondReview: readBool(rawScoring.secondReview, defaults.scoring.secondReview),
    },
  };
}

/** 区间读取：允许单边为空（只填下限 / 只填上限）；两边都没有时记作 null（不限）。 */
function readSalary(value: unknown): JobSearchPreferences["filters"]["salary"] {
  if (!isRecord(value)) return null;
  const min = typeof value.min === "number" && Number.isFinite(value.min) ? Math.max(0, Math.round(value.min)) : null;
  const max = typeof value.max === "number" && Number.isFinite(value.max) ? Math.max(0, Math.round(value.max)) : null;
  if (min === null && max === null) return null;
  // 上下限写反了：交换回来（上限为 null 时不需要交换）。
  if (min !== null && max !== null && min > max) return { min: max, max: min };
  // 0 等于「不限」：只填了一个 0 时按未设置处理。
  if ((min ?? 0) === 0 && (max ?? 0) === 0) return null;
  return { min: min === 0 ? null : min, max: max === 0 ? null : max };
}

function readOptionalInt(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(max, Math.max(min, Math.round(value)));
}

function readBool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function readStringList(value: unknown, maxItems: number, maxLength: number): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (trimmed === "") continue;
    const clipped = trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
    const key = clipped.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clipped);
    if (out.length >= maxItems) break;
  }
  return out;
}
