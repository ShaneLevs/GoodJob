/**
 * 面试语料库（工作空间级 corpus.json）：收集面试问题与回答。
 *
 * 独立于模拟面试记录：删除岗位或面试都不会连带删语料卡片；
 * 同一场面试是否整理过记录在 importedInterviews，之后即使卡片被删也不能重复导入。
 */

export type CorpusSource = "manual" | "interview";

/** 优化建议引用的材料摘要：主简历、最多 5 个岗位 JD、最多 30 条其它语料问答。 */
export interface CorpusSuggestionSource {
  resumeUsed: boolean;
  jobIds: string[];
  jobTitles: string[];
  otherCount: number;
  /** 用户本次填写的优化方向与要求（填写了才记录）。 */
  direction?: string;
}

/** 待确认的优化建议：只存在卡片身上，不覆盖 answer，用户确认弹窗才写回。 */
export interface CorpusSuggestion {
  id: string;
  text: string;
  generatedAt: string;
  taskId: string;
  source: CorpusSuggestionSource;
}

export interface CorpusItem {
  id: string;
  question: string;
  /** 可为空字符串；展示时显示「还没有回答」。 */
  answer: string;
  /** 用户自定义标签：去首尾空白、去重，旧卡片缺省为空数组。 */
  tags: string[];
  source: CorpusSource;
  sourceInterviewId: string | null;
  sourceJobId: string | null;
  suggestion: CorpusSuggestion | null;
  createdAt: string;
  updatedAt: string;
}

/** 整理过的面试记录（interview id → 整理时间与题数）。 */
export interface CorpusImportedInterview {
  importedAt: string;
  count: number;
}

export interface CorpusSnapshot {
  items: CorpusItem[];
  importedInterviews: Record<string, CorpusImportedInterview>;
}

/** 新增 / 编辑卡片：question trim 后必填，answer 可为空；tags 不传表示不改动现有标签。 */
export interface CorpusDraft {
  question?: string;
  answer?: string;
  tags?: string[];
}

/** 用当前建议正文覆盖回答：必须带正在查看的建议 id，防止覆盖新状态。 */
export interface CorpusOverwriteDraft {
  suggestionId: string;
  text: string;
}
