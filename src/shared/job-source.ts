/**
 * 岗位来源（BOSS 直聘 / 智联招聘 / 猎聘 / 企业官网…）的共用词表。
 *
 * `sourcePlatform` 存规范化后的 key；老数据 / Agent 传中文名称时用
 * `normalizeJobSource` 归一。主进程判重、导出与渲染层展示共用同一套标签，
 * 避免各处各写一份 PLATFORM_LABELS 导致「企业官网」显示成 official。
 */
export interface JobSourceOption {
  value: string;
  label: string;
}

export const JOB_SOURCE_OPTIONS: readonly JobSourceOption[] = [
  { value: "zhipin", label: "BOSS 直聘" },
  { value: "zhaopin", label: "智联招聘" },
  { value: "liepin", label: "猎聘" },
  { value: "51job", label: "前程无忧" },
  { value: "lagou", label: "拉勾" },
  { value: "maimai", label: "脉脉" },
  { value: "linkedin", label: "领英" },
  { value: "indeed", label: "Indeed" },
  { value: "kanzhun", label: "看准网" },
  { value: "official", label: "企业官网" },
];

export const JOB_SOURCE_OFFICIAL = "official";

const LABELS = new Map(JOB_SOURCE_OPTIONS.map((option) => [option.value, option.label]));

const ALIASES = new Map<string, string>([
  ["zhipin", "zhipin"],
  ["boss", "zhipin"],
  ["boss直聘", "zhipin"],
  ["直聘", "zhipin"],
  ["zhaopin", "zhaopin"],
  ["zhilian", "zhaopin"],
  ["智联", "zhaopin"],
  ["智联招聘", "zhaopin"],
  ["liepin", "liepin"],
  ["猎聘", "liepin"],
  ["猎聘网", "liepin"],
  ["51job", "51job"],
  ["前程无忧", "51job"],
  ["lagou", "lagou"],
  ["拉勾", "lagou"],
  ["拉勾网", "lagou"],
  ["maimai", "maimai"],
  ["脉脉", "maimai"],
  ["linkedin", "linkedin"],
  ["领英", "linkedin"],
  ["indeed", "indeed"],
  ["kanzhun", "kanzhun"],
  ["看准", "kanzhun"],
  ["看准网", "kanzhun"],
  ["official", JOB_SOURCE_OFFICIAL],
  ["官网", JOB_SOURCE_OFFICIAL],
  ["企业官网", JOB_SOURCE_OFFICIAL],
  ["公司官网", JOB_SOURCE_OFFICIAL],
  ["company", JOB_SOURCE_OFFICIAL],
  ["careers", JOB_SOURCE_OFFICIAL],
]);

/** 规范化来源 key：常见平台名（中英文）映射成 key，空串保持空串。 */
export function normalizeJobSource(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed === "") return "";
  return ALIASES.get(trimmed) ?? trimmed;
}

/** 给人看的来源名称；空串沿用「手工录入」口径。 */
export function jobSourceLabel(value: string): string {
  const key = normalizeJobSource(value);
  if (key === "") return "手工录入";
  return LABELS.get(key) ?? value.trim();
}
