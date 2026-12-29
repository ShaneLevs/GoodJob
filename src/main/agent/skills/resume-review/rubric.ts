/**
 * Resume Review 统一评分口径的结构化声明。
 *
 * 这里是同一份细则的「机器可读」部分：后台 `resume-integrity` 任务的提交 schema、
 * 提示词里的维度与满分，以及 `references/scoring-rubric.md` 的维度表都以这里为准。
 * 改维度 / 权重只改这一处，避免任务与技能文本两套分数漂移。
 */
export const RESUME_REVIEW_DIMENSIONS = [
  {
    key: "basicInfo",
    name: "基本信息与定位",
    maxScore: 10,
    focus: "联系方式、城市、求职意向与前 10 秒定位；核心章节完整",
  },
  {
    key: "experience",
    name: "工作经历质量",
    maxScore: 25,
    focus: "可信度、职责深度、成长轨迹；业务复杂度与判断取舍",
  },
  {
    key: "expertise",
    name: "专业深度与广度",
    maxScore: 20,
    focus: "核心专业能力、高阶能力、能力分层与工具链（按岗位方向调整）",
  },
  {
    key: "evidence",
    name: "证据链与可追问性",
    maxScore: 25,
    focus: "量化与规模化结果、证据链公式、强动词、可被追问三层",
  },
  {
    key: "education",
    name: "教育背景",
    maxScore: 5,
    focus: "学历、学校与岗位门槛匹配；成绩 / 论文 / 研究方向",
  },
  {
    key: "influence",
    name: "个人影响力",
    maxScore: 5,
    focus: "可验证的公开成果（开源 / 作品集 / 论文 / 演讲 / 证书）",
  },
  {
    key: "expression",
    name: "表达与结构",
    maxScore: 10,
    focus: "一页优先、章节清楚、格式统一、简洁无套话、重点靠前",
  },
] as const;

export type ResumeReviewDimension = (typeof RESUME_REVIEW_DIMENSIONS)[number];
export type ResumeReviewDimensionKey = ResumeReviewDimension["key"];

/** 七维满分之和（固定 100）。 */
export const RESUME_REVIEW_TOTAL_SCORE = RESUME_REVIEW_DIMENSIONS.reduce(
  (sum, dimension) => sum + dimension.maxScore,
  0,
);

/** 提示词里的一行维度约束：`basicInfo 基本信息与定位 ≤ 10；experience ...`。 */
export function resumeReviewDimensionPromptLine(): string {
  return RESUME_REVIEW_DIMENSIONS.map(
    (dimension) => `${dimension.key} ${dimension.name} ≤ ${dimension.maxScore}`,
  ).join("；");
}
