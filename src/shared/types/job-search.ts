/*
 * —— 求职偏好（P6-C）——
 *
 * 工作区级单例 `<workspace>/job-search.json`（0600）：不同求职方向应该是不同工作区，
 * 所以不跟机器级设置放一起（对齐 `pipeline.json` 的口径）。
 *
 * 这是**一份可被 Agent 直接编辑的独立配置文件**：左栏「求职偏好」页与 Agent
 * （`job_search_preferences` 读 / `job_search_preferences_update` 写）读写同一份
 * 归一化结果，不会出现「界面一套、对话一套」的漂移。
 *
 * 这份偏好只被「预筛 + 评分」读取：硬筛在调模型之前完成，零模型成本；
 * 关键词 / 城市是给自动搜索留的字段（本期只存不用）。
 */

/**
 * 月薪区间（单位 K）。null = 不限。
 *
 * 单边留空表示「那一边不限」：只填下限 = 至少这么多，只填上限 = 至多这么多。
 * 两边都为空时整个 salary 记作 null（用户没有薪资要求）。
 */
export interface SalaryRange {
  min: number | null;
  max: number | null;
}

/**
 * 硬筛条件。任何一个命中都会跳过模型评估，并在岗位表上显示原因。
 * 空白项不参与判断；「全空」意味着所有岗位都放行。
 */
export interface JobSearchFilters {
  /** 关键词（自动搜索用；本期只存）。 */
  keywords: string[];
  /** 城市（自动搜索用；本期只存）。 */
  cities: string[];
  /** 期望月薪区间；岗位薪资带无法解析时按 allowUnparsedSalary 决定。 */
  salary: SalaryRange | null;
  /** 薪资面议 / 日薪周薪这类无法与月薪比较的写法是否放行（默认放行，不误杀）。 */
  allowUnparsedSalary: boolean;
  /** 允许实习 / 管培岗位。 */
  allowInternship: boolean;
  /** 允许外包 / 驻场岗位（启发式：标题或 JD 出现外包类词）。 */
  allowOutsourcing: boolean;
  /** 屏蔽公司（归一化后完整相等才算，避免「法本」命中「法本文化传媒」）。 */
  excludeCompanies: string[];
  /** 标题排除词。 */
  excludeTitleWords: string[];
  /** JD 排除词。 */
  excludeJdWords: string[];
  /** 招聘者活跃度上限（天，null = 不限）；超过就跳过。 */
  hrActiveMaxDays: number | null;
}

export interface JobSearchScoring {
  /** 低于此分在岗位表上标警示色（不改数据）；null = 不标。 */
  minMatchScore: number | null;
  /** 临界分（68–79）二次复核：多一次模型调用，默认关。 */
  secondReview: boolean;
}

export interface JobSearchPreferences {
  version: 1;
  filters: JobSearchFilters;
  scoring: JobSearchScoring;
}

/** 保存入参：字段可省略（省略 = 保持原值），数组整体替换。 */
export interface JobSearchPreferencesDraft {
  filters?: Partial<JobSearchFilters>;
  scoring?: Partial<JobSearchScoring>;
}

/*
 * —— Agent 编辑偏好 ——
 *
 * 求职偏好是 Agent 能直接编辑的独立配置文件：读用 `job_search_preferences`，
 * 写用 `job_search_preferences_update`。写入口分两层：
 * - `patch`：整字段替换（与设置页保存同语义），适合「把期望薪资改成 30-45」；
 * - `add` / `remove`：列表增量，适合「以后别给我推外包」「把这几个城市加上」，
 *   不必先把整份数组读出来再写回去（少一次覆盖别人改动的手滑）。
 * 两者可以一起传：先 remove → add，再叠加 patch（patch 里的同名字段最终裁决）。
 */

/** 偏好里的五个自由列表。 */
export type PreferenceListKey =
  | "keywords"
  | "cities"
  | "excludeCompanies"
  | "excludeTitleWords"
  | "excludeJdWords";

export interface PreferenceOperations {
  /** 整字段替换。 */
  patch?: JobSearchPreferencesDraft;
  /** 列表增量：去重后追加。 */
  add?: Partial<Record<PreferenceListKey, string[]>>;
  /** 列表增量：按归一化后的值删除（先删后加）。 */
  remove?: Partial<Record<PreferenceListKey, string[]>>;
}

/** 预筛结果（纯函数回执；reason 只在 pass=false 时有值）。 */
export interface PrefilterDecision {
  pass: boolean;
  reason: string | null;
}

/*
 * —— 招呼语（P6-E）——
 *
 * 生成 → 人工确认 → 锁定。确认后 AI 重生成不得覆盖；编辑走 CAS（带 expected）。
 */

export interface GreetingDraft {
  /** 要保存的正文（40–90 字为宜，硬上限 300 字）。 */
  text: string;
  source: "ai" | "manual";
  /** CAS：只有当前正文等于它时才写（省略 = 不校验）。 */
  expectedText?: string;
  /**
   * CAS：只有当前 confirmedAt 等于它时才写（省略 = 不校验）。
   * 传 null 表示「只允许改尚未确认的草稿」。
   */
  expectedConfirmedAt?: string | null;
  /** true = 这次保存同时标记为人工确认。 */
  confirm?: boolean;
}

/** 招呼语视图：岗位本体 + 最近 N 条已确认招呼语的开头签名（供模型避开重复）。 */
export interface GreetingContext {
  jobTitle: string;
  company: string;
  greeting: import("./domain").JobGreeting | null;
  /** 最近已确认招呼语的首个分句（24 字内），最近的在前。 */
  recentOpeners: string[];
}
