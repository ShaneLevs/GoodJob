import fs from "node:fs";

import type {
  CompanyFilters,
  JobSearchFilters,
  JobSearchPreferences,
  JobSearchPreferencesDraft,
  JobSearchScoring,
  NumberRange,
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

/**
 * 偏好里的五个自由列表（Agent 的 add / remove 只动它们）。
 *
 * 落点分两个模块：`excludeCompanies` 在企业模块，其余四个在岗位模块；
 * key 对调用方仍然平铺，映射由 `listOf` / `withList` 负责。
 */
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
      version: 2,
      filters: {
        job: { ...this.doc.filters.job, ...(draft.filters?.job ?? {}) },
        company: { ...this.doc.filters.company, ...(draft.filters?.company ?? {}) },
      },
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
        version: typeof raw.version === "number" ? raw.version : 1,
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

/** 读列表：五个 key 各自落在哪个模块。 */
function listOf(filters: JobSearchFilters, key: PreferenceListKey): string[] {
  return key === "excludeCompanies" ? filters.company.excludeCompanies : filters.job[key];
}

/** 写回列表：同样按 key 落模块，返回新的 filters（不原地改）。 */
function withList(
  filters: JobSearchFilters,
  key: PreferenceListKey,
  list: string[],
): JobSearchFilters {
  if (key === "excludeCompanies") {
    return { ...filters, company: { ...filters.company, excludeCompanies: list } };
  }
  return { ...filters, job: { ...filters.job, [key]: list } };
}

/**
 * 把「补几条 / 删几条 / 整体替换」合到当前偏好上（纯函数，冒烟可直跑）。
 * remove 先执行、add 后执行，最后才应用 patch——patch 里的同名字段是最终裁决。
 */
export function applyPreferenceOperations(
  current: JobSearchPreferences,
  ops: PreferenceOperations,
): JobSearchPreferences {
  let filters: JobSearchFilters = current.filters;

  for (const key of LIST_KEYS) {
    let list = listOf(filters, key);
    const drop = ops.remove?.[key];
    if (drop !== undefined && drop.length > 0) {
      const blocked = new Set(drop.map((item) => item.trim().toLowerCase()).filter((item) => item !== ""));
      if (blocked.size > 0) list = list.filter((item) => !blocked.has(item.trim().toLowerCase()));
    }
    const add = ops.add?.[key];
    if (add !== undefined && add.length > 0) list = [...list, ...add];
    filters = withList(filters, key, list);
  }

  return normalizePreferences({
    version: 2,
    filters: {
      job: { ...filters.job, ...(ops.patch?.filters?.job ?? {}) },
      company: { ...filters.company, ...(ops.patch?.filters?.company ?? {}) },
    },
    scoring: { ...current.scoring, ...(ops.patch?.scoring ?? {}) },
  });
}

/** 默认：所有硬筛关闭（不误杀任何已有岗位），二次复核关闭（多一次模型调用）。 */
export function defaultPreferences(): JobSearchPreferences {
  return {
    version: 2,
    filters: {
      job: {
        keywords: [],
        cities: [],
        matchCities: false,
        salary: null,
        allowUnparsedSalary: true,
        allowInternship: true,
        allowOutsourcing: true,
        excludeTitleWords: [],
        excludeJdWords: [],
        hrActiveMaxDays: null,
      },
      company: {
        excludeCompanies: [],
        scale: null,
        weekend: "any",
        latestOffWork: null,
        maxLaborDisputes: null,
        allowUnknown: true,
      },
    },
    scoring: {
      minMatchScore: null,
      secondReview: false,
    },
  };
}

/**
 * 读取 filters：同时接受新结构（job / company 两个子对象）与旧平铺结构。
 *
 * 旧文件（version 1）里所有字段都在 filters 顶层，`excludeCompanies` 也在顶层；
 * 这里把它抬进 company 模块，其它字段整体当作 job 模块。用户不需要手动迁移，
 * 下次保存时自然写成新结构。
 */
function readFilters(raw: Record<string, unknown>): JobSearchFilters {
  const defaults = defaultPreferences().filters;
  const nested = isRecord(raw.job) || isRecord(raw.company);
  const jobRaw: Record<string, unknown> = nested ? (isRecord(raw.job) ? raw.job : {}) : raw;
  const companyRaw: Record<string, unknown> = nested
    ? isRecord(raw.company)
      ? raw.company
      : {}
    : { excludeCompanies: raw.excludeCompanies };

  return {
    job: {
      keywords: readStringList(jobRaw.keywords, 20, 40),
      cities: readStringList(jobRaw.cities, 20, 40),
      matchCities: readBool(jobRaw.matchCities, false),
      salary: readSalary(jobRaw.salary),
      allowUnparsedSalary: readBool(jobRaw.allowUnparsedSalary, defaults.job.allowUnparsedSalary),
      allowInternship: readBool(jobRaw.allowInternship, defaults.job.allowInternship),
      allowOutsourcing: readBool(jobRaw.allowOutsourcing, defaults.job.allowOutsourcing),
      excludeTitleWords: readStringList(jobRaw.excludeTitleWords, 200, 40),
      excludeJdWords: readStringList(jobRaw.excludeJdWords, 200, 40),
      hrActiveMaxDays: readOptionalInt(jobRaw.hrActiveMaxDays, 0, 3650),
    },
    company: {
      excludeCompanies: readStringList(companyRaw.excludeCompanies, 200, 80),
      scale: readNumberRange(companyRaw.scale, 0, 1000000),
      weekend: readWeekend(companyRaw.weekend),
      latestOffWork: readOptionalInt(companyRaw.latestOffWork, 0, 24 * 60 - 1),
      maxLaborDisputes: readOptionalInt(companyRaw.maxLaborDisputes, 0, 1000),
      allowUnknown: readBool(companyRaw.allowUnknown, defaults.company.allowUnknown),
    },
  };
}

/** 清洗 + 校验：数组去空去重、数值夹到合理区间、非法值回退默认。 */
export function normalizePreferences(input: {
  version?: number;
  filters?: Record<string, unknown> | Partial<JobSearchFilters>;
  scoring?: Partial<JobSearchScoring> | Record<string, unknown>;
}): JobSearchPreferences {
  const defaults = defaultPreferences();
  const rawFilters = (isRecord(input.filters) ? input.filters : {}) as Record<string, unknown>;
  const rawScoring = input.scoring ?? {};

  return {
    version: 2,
    filters: readFilters(rawFilters),
    scoring: {
      minMatchScore: readOptionalInt(rawScoring.minMatchScore, 0, 100),
      secondReview: readBool(rawScoring.secondReview, defaults.scoring.secondReview),
    },
  };
}

/** 双休开关：只认 "double"，其它值（含旧数据里没有这个字段）都按「不限」处理。 */
function readWeekend(value: unknown): CompanyFilters["weekend"] {
  return value === "double" ? "double" : "any";
}

/**
 * 薪资区间：允许单边为空（只填下限 / 只填上限）；两边都没有时记作 null（不限）。
 * 0 与「不限」同义——只填了一边 0 时那一边按未设置处理（老数据里出现过 0）。
 */
function readSalary(value: unknown): JobSearchFilters["job"]["salary"] {
  const range = readNumberRange(value, 0, 100000);
  if (range === null) return null;
  const min = range.min === 0 ? null : range.min;
  const max = range.max === 0 ? null : range.max;
  if (min === null && max === null) return null;
  return { min, max };
}

/** 人数区间：与薪资同一套「单边可空 + 写反自动交换」的规则。 */
function readNumberRange(value: unknown, min: number, max: number): NumberRange | null {
  if (!isRecord(value)) return null;
  const read = (item: unknown): number | null =>
    typeof item === "number" && Number.isFinite(item)
      ? Math.min(max, Math.max(min, Math.round(item)))
      : null;
  let low = read(value.min);
  let high = read(value.max);
  if (low === null && high === null) return null;
  if (low !== null && high !== null && low > high) [low, high] = [high, low];
  return { min: low, max: high };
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
