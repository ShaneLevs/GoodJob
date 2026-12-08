/**
 * 技能适用的场景：`agent` 是主 Agent 会话（简历 / 岗位 / 公司都在这条对话里做）；
 * `resume` / `job` / `companies` / `jobs` 只给对应角色的子 agent 用；
 * `interview` 是模拟面试官。与 `ConversationKey` 的 scope 不是一一对应（子 agent 的
 * key 是角色名），所以单独一份联合类型。
 */
export type SkillScenario = "agent" | "resume" | "job" | "companies" | "jobs" | "interview";

export interface SkillFileInfo {
  /** 相对技能目录的路径，例如 `SKILL.md` / `references/workflow.md`。 */
  path: string;
  content: string;
}

/** 设置 → Skill 管理里的只读视图：内置技能的元数据与全部文件正文。 */
export interface SkillInfo {
  /** 稳定标识，例如 `resume-writing`。 */
  name: string;
  /** 中文名。 */
  title: string;
  /** 一句话说明什么时候用。 */
  summary: string;
  scenarios: readonly SkillScenario[];
  files: readonly SkillFileInfo[];
}
