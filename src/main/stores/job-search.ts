import { randomUUID } from "node:crypto";
import fs from "node:fs";

import type {
  CityProfile,
  CityProfileOperations,
  CompanyFilters,
  JobFilters,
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
  /** 只改一个城市的覆盖项；与 patch.cityProfiles（整组替换）二选一。 */
  cityProfile?: CityProfileOperations;
}

/**
 * 求职偏好（`<workspace>/job-search.json`，0600）：跟着工作空间走。
 * 不同求职方向（后端 / 产品 / 换城市）应该是不同工作空间，共用一份偏好会互相打架。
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
  /** 保存后的广播出口（实例级）：每个工作空间会话绑自己的出口。 */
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
      version: 3,
      filters: {
        job: { ...this.doc.filters.job, ...(draft.filters?.job ?? {}) },
        company: { ...this.doc.filters.company, ...(draft.filters?.company ?? {}) },
      },
      scoring: { ...this.doc.scoring, ...(draft.scoring ?? {}) },
      cityProfiles: draft.cityProfiles === undefined ? this.doc.cityProfiles : draft.cityProfiles,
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
    try {
      this.onChange?.(this.doc);
    } catch {
      // 广播失败不影响这次写入本身。
    }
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
        cityProfiles: raw.cityProfiles,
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

  // 城市方案：先做单城市的增量，再让 patch.cityProfiles（整组替换）最终裁决。
  const cityProfiles =
    ops.cityProfile === undefined
      ? current.cityProfiles
      : applyCityProfileOperations(current.cityProfiles, ops.cityProfile);

  return normalizePreferences({
    version: 3,
    filters: {
      job: { ...filters.job, ...(ops.patch?.filters?.job ?? {}) },
      company: { ...filters.company, ...(ops.patch?.filters?.company ?? {}) },
    },
    scoring: { ...current.scoring, ...(ops.patch?.scoring ?? {}) },
    cityProfiles: ops.patch?.cityProfiles ?? cityProfiles,
  });
}

/* ————————————————————————— 城市方案 ————————————————————————— */

/**
 * 城市名归一化：NFKC、小写、去空白、去掉末尾的「市」。
 * 「杭州市」「杭州·余杭」「杭州」都归到 `杭州`，避免用户写法不同导致方案不命中。
 */
export function normalizeCityName(raw: string): string {
  return raw
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/市$/u, "");
}

/** 找到岗位 Base 地命中的城市方案：优先城市名更长的，仍相同取靠前的。 */
export function matchCityProfile(
  profiles: readonly CityProfile[],
  baseLocation: string,
): CityProfile | null {
  const location = normalizeCityName(baseLocation);
  if (location === "") return null;

  let best: { profile: CityProfile; length: number } | null = null;
  for (const profile of profiles) {
    for (const city of profile.cities) {
      const key = normalizeCityName(city);
      if (key === "" || !location.includes(key)) continue;
      if (best === null || key.length > best.length) best = { profile, length: key.length };
    }
  }
  return best?.profile ?? null;
}

/**
 * 解析某个岗位该用哪套硬筛条件：命中城市方案就合并覆盖项，否则用默认方案。
 *
 * 合并只发生在第一层：`job` / `company` 里出现的字段整体替换（数组、区间也一样），
 * 没出现的字段沿用默认。`undefined` 在归一化时不会写进覆盖，所以不会误伤默认值。
 */
export function resolveFilters(
  preferences: Pick<JobSearchPreferences, "filters" | "cityProfiles">,
  baseLocation: string,
): JobSearchFilters {
  const profile = matchCityProfile(preferences.cityProfiles, baseLocation);
  if (profile === null) return preferences.filters;
  return {
    job: { ...preferences.filters.job, ...profile.job },
    company: { ...preferences.filters.company, ...profile.company },
  };
}

/**
 * 城市方案增量编辑（纯函数）：按城市名定位，没有就新建。
 *
 * `inherit` 先删覆盖，`job` / `company` 再写回；同一字段同时出现时以覆盖为准。
 */
export function applyCityProfileOperations(
  current: readonly CityProfile[],
  op: CityProfileOperations,
): CityProfile[] {
  const cityKey = normalizeCityName(op.city);
  if (cityKey === "") return [...current];

  const index = current.findIndex((profile) =>
    profile.cities.some((city) => normalizeCityName(city) === cityKey),
  );
  if (op.remove === true) {
    return index === -1 ? [...current] : current.filter((_, item) => item !== index);
  }

  const profiles = current.map((profile) => ({
    ...profile,
    cities: [...profile.cities],
    job: { ...profile.job },
    company: { ...profile.company },
  }));

  let target: CityProfile;
  if (index === -1) {
    target = {
      id: newCityProfileId(profiles),
      cities: [op.city.trim()],
      job: {},
      company: {},
    };
    profiles.push(target);
  } else {
    target = profiles[index]!;
  }

  if (op.cities !== undefined) {
    const cities = readStringList(op.cities, 20, 40);
    if (cities.length > 0) target.cities = cities;
  }

  for (const key of op.inherit?.job ?? []) delete target.job[key];
  for (const key of op.inherit?.company ?? []) delete target.company[key];
  assignDefined(target.job, op.job);
  assignDefined(target.company, op.company);

  return profiles;
}

/** 只写有值的字段：`undefined` 表示「不动」，`null` 是有效覆盖（如薪资不限）。 */
function assignDefined<T extends object>(target: T, patch: Partial<T> | undefined): void {
  if (patch === undefined) return;
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) (target as Record<string, unknown>)[key] = value;
  }
}

/** 城市方案 id：`cp_` + 12 位 hex，重复时重新取（极低概率）。 */
function newCityProfileId(existing: readonly CityProfile[]): string {
  const used = new Set(existing.map((profile) => profile.id));
  for (;;) {
    const id = `cp_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    if (!used.has(id)) return id;
  }
}

/** 默认：所有硬筛关闭（不误杀任何已有岗位），二次复核关闭（多一次模型调用）。 */
export function defaultPreferences(): JobSearchPreferences {
  return {
    version: 3,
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
    cityProfiles: [],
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
  cityProfiles?: unknown;
}): JobSearchPreferences {
  const defaults = defaultPreferences();
  const rawFilters = (isRecord(input.filters) ? input.filters : {}) as Record<string, unknown>;
  const rawScoring = input.scoring ?? {};
  const filters = readFilters(rawFilters);
  const cityProfiles = readCityProfiles(input.cityProfiles);

  // 城市方案里的城市自动并进「期望城市」：只补城市清单，不改变「只看这些城市」开关。
  // 否则用户给南昌建了方案，却因为全局城市清单里没有南昌，开了 matchCities 后被整片拦掉。
  if (cityProfiles.length > 0) {
    filters.job.cities = readStringList(
      [...filters.job.cities, ...cityProfiles.flatMap((profile) => profile.cities)],
      20,
      40,
    );
  }

  return {
    version: 3,
    filters,
    scoring: {
      minMatchScore: readOptionalInt(rawScoring.minMatchScore, 0, 100),
      secondReview: readBool(rawScoring.secondReview, defaults.scoring.secondReview),
    },
    cityProfiles,
  };
}

/* ———————————————————————— 城市方案读取 ———————————————————————— */

/**
 * 读城市方案：最多 30 个；没有适用城市的方案直接丢弃（无法命中）；
 * 同一个城市只会归到先出现的方案，避免两份规则同时命中时行为看运气。
 */
function readCityProfiles(value: unknown): CityProfile[] {
  if (!Array.isArray(value)) return [];

  const out: CityProfile[] = [];
  const usedCities = new Set<string>();
  const usedIds = new Set<string>();

  for (const item of value) {
    if (!isRecord(item)) continue;

    const cities = readStringList(item.cities, 20, 40).filter((city) => {
      const key = normalizeCityName(city);
      if (key === "" || usedCities.has(key)) return false;
      usedCities.add(key);
      return true;
    });
    if (cities.length === 0) continue;

    let id = typeof item.id === "string" && item.id.trim() !== "" ? item.id.trim().slice(0, 64) : "";
    if (id === "" || usedIds.has(id)) id = newCityProfileId(out);
    usedIds.add(id);

    out.push({
      id,
      cities,
      job: readJobOverrides(isRecord(item.job) ? item.job : {}),
      company: readCompanyOverrides(isRecord(item.company) ? item.company : {}),
    });
    if (out.length >= 30) break;
  }

  return out;
}

/** 只读取「真的出现过」的字段，没出现的字段保持继承默认。 */
function readJobOverrides(raw: Record<string, unknown>): Partial<JobFilters> {
  const out: Partial<JobFilters> = {};
  if (has(raw, "keywords")) out.keywords = readStringList(raw.keywords, 20, 40);
  if (has(raw, "cities")) out.cities = readStringList(raw.cities, 20, 40);
  if (has(raw, "matchCities")) out.matchCities = readBool(raw.matchCities, false);
  if (has(raw, "salary")) out.salary = readSalary(raw.salary);
  if (has(raw, "allowUnparsedSalary")) out.allowUnparsedSalary = readBool(raw.allowUnparsedSalary, true);
  if (has(raw, "allowInternship")) out.allowInternship = readBool(raw.allowInternship, true);
  if (has(raw, "allowOutsourcing")) out.allowOutsourcing = readBool(raw.allowOutsourcing, true);
  if (has(raw, "excludeTitleWords")) out.excludeTitleWords = readStringList(raw.excludeTitleWords, 200, 40);
  if (has(raw, "excludeJdWords")) out.excludeJdWords = readStringList(raw.excludeJdWords, 200, 40);
  if (has(raw, "hrActiveMaxDays")) out.hrActiveMaxDays = readOptionalInt(raw.hrActiveMaxDays, 0, 3650);
  return out;
}

function readCompanyOverrides(raw: Record<string, unknown>): Partial<CompanyFilters> {
  const out: Partial<CompanyFilters> = {};
  if (has(raw, "excludeCompanies")) out.excludeCompanies = readStringList(raw.excludeCompanies, 200, 80);
  if (has(raw, "scale")) out.scale = readNumberRange(raw.scale, 0, 1000000);
  if (has(raw, "weekend")) out.weekend = readWeekend(raw.weekend);
  if (has(raw, "latestOffWork")) out.latestOffWork = readOptionalInt(raw.latestOffWork, 0, 24 * 60 - 1);
  if (has(raw, "maxLaborDisputes")) out.maxLaborDisputes = readOptionalInt(raw.maxLaborDisputes, 0, 1000);
  if (has(raw, "allowUnknown")) out.allowUnknown = readBool(raw.allowUnknown, true);
  return out;
}

function has(raw: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(raw, key);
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
