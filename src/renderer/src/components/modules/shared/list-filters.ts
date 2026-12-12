import { PANEL_FILTER_ALL, PANEL_FILTER_EMPTY } from "@shared/types";

/**
 * 岗位 / 公司列表的筛选小工具（纯函数）。
 *
 * 右栏列表是窄表，筛选放在渲染层做：数据量是「一个工作空间的岗位 / 公司」，
 * store 只保证全量可读，不为了几个下拉框加查询参数。
 *
 * 两个哨兵值与 `panel_filter` 工具共用 `shared/types/panel.ts` 里的定义，别再各写一份。
 */

export const FILTER_ALL = PANEL_FILTER_ALL;
export const FILTER_EMPTY = PANEL_FILTER_EMPTY;

export interface FilterOption {
  value: string;
  label: string;
}

/** 城市里的分隔符：区 / 县、括号补充、多城并列都从这里切开。空白不算分隔符。 */
const CITY_SEPARATORS = /[-–—·•/、,，|｜(（]/u;
const CJK_START = /^[\u3400-\u9fff\uf900-\ufaff]/u;

/**
 * 城市归一：Base地是自由文本（「深圳-龙岗区」「杭州·余杭」「北京」），
 * 取第一段作为筛选项，避免每个区 / 县都变成一个选项。
 *
 * 空白只有在中文本地城市里才当分隔（「深圳 南山」→「深圳」）；拉丁地名里的空格
 * 属于名字本身，"New York" 不能被截成 "New"，否则 York / Jersey 会被并成一个选项。
 */
export function cityOf(location: string): string {
  const trimmed = location.trim();
  if (trimmed === "") return "";
  const head = trimmed.split(CITY_SEPARATORS)[0]?.trim() ?? "";
  const base = head === "" ? trimmed : head;
  if (!CJK_START.test(base)) return base;
  const firstToken = base.split(/\s+/u)[0] ?? "";
  return firstToken === "" ? base : firstToken;
}

/** 去重 + 中文排序 + 首项「全部」。空值单独变成「未填写」选项。 */
export function buildFilterOptions(
  values: Iterable<string | null | undefined>,
  allLabel: string,
  fieldLabel: string,
): FilterOption[] {
  const set = new Set<string>();
  let hasEmpty = false;
  for (const value of values) {
    const trimmed = (value ?? "").trim();
    if (trimmed === "") {
      hasEmpty = true;
      continue;
    }
    set.add(trimmed);
  }
  const options: FilterOption[] = [
    { value: FILTER_ALL, label: allLabel },
    ...[...set]
      .sort((a, b) => a.localeCompare(b, "zh-Hans-CN"))
      .map((value) => ({ value, label: `${fieldLabel}：${value}` })),
  ];
  if (hasEmpty) options.push({ value: FILTER_EMPTY, label: `${fieldLabel}：未填写` });
  return options;
}

/** 城市筛选选项：城市为空归到「未填写」。 */
export function buildCityOptions(locations: Iterable<string>): FilterOption[] {
  return buildFilterOptions(
    Array.from(locations, (location) => cityOf(location)),
    "城市：全部",
    "城市",
  );
}

/** 招聘者活跃度 → 最多多少天前活跃；无法识别返回 null。 */
export function parseActiveDays(raw: string): number | null {
  let text = raw.trim().toLowerCase();
  if (text === "") return null;
  for (const noise of [
    "来自boss直聘",
    "boss直聘",
    "来自猎聘",
    "猎聘",
    "来自智联招聘",
    "智联招聘",
    "来自前程无忧",
    "前程无忧",
    "51job",
    "拉勾",
    "kanzhun",
    "直聘",
    "boss",
    "来自",
  ]) {
    text = text.split(noise).join("");
  }
  text = text.replace(/\s+/g, "");
  if (text === "") return null;
  if (text.includes("刚刚") || text.includes("今日") || text.includes("在线")) return 0;

  const patterns: [RegExp, number][] = [
    [/(\d+)\s*日内/, 1],
    [/(\d+)\s*周内/, 7],
    [/(\d+)\s*月内/, 30],
    [/(\d+)\s*年内/, 365],
  ];
  for (const [pattern, unitDays] of patterns) {
    const match = pattern.exec(text);
    if (match?.[1] !== undefined) return Number(match[1]) * unitDays;
  }
  if (text.includes("本周")) return 7;
  if (text.includes("本月")) return 30;
  if (text.includes("半年前")) return 181;
  if (text.includes("半年")) return 180;
  if (text.includes("昨天")) return 1;
  return null;
}

/** 活跃度下拉：值是天数上限；unknown 表示「有原文但识别不了」。 */
export const ACTIVITY_OPTIONS: FilterOption[] = [
  { value: FILTER_ALL, label: "活跃：不限" },
  { value: "1", label: "活跃：1 日内" },
  { value: "3", label: "活跃：3 日内" },
  { value: "7", label: "活跃：7 日内" },
  { value: "14", label: "活跃：14 日内" },
  { value: "30", label: "活跃：30 日内" },
  { value: "unknown", label: "活跃：识别不了" },
];

export function matchesActivity(raw: string, filter: string): boolean {
  if (filter === FILTER_ALL) return true;
  const days = parseActiveDays(raw);
  if (filter === "unknown") return days === null && raw.trim() !== "";
  if (days === null) return false;
  return days <= Number(filter);
}
