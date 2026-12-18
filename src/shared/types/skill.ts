/**
 * 内置技能名（随应用发布、不显示在设置 → Skill 管理里）：主 Agent / 子 Agent /
 * 面试官按场景自动加载，`skill-creator` 是主 Agent 输入框里用 `/` 选中的预制 Skill。
 * 用户 Skill 不能用这些名字，避免 `skill_read` 与斜杠命令冲突。
 */
export const BUILTIN_SKILL_NAMES = [
  "resume-writing",
  "resume-review",
  "interview-prep",
  "ego-browser",
  "skill-creator",
] as const;

/**
 * 内置技能适用的场景：`agent` 是主 Agent 会话（简历 / 岗位 / 公司都在这条对话里做）；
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

/**
 * 设置 → Skill 管理与主对话 `/` 选择框里的 Skill 视图：工作空间 `skills/` 目录下
 * 一个文件夹一个 Skill（`SKILL.md` + 可选其他文本文件）。`skill-creator` 是内置
 * 预制项，`builtin: true`。
 */
export interface SkillInfo {
  /** 稳定标识，也是主对话里 `/名字` 的命令名与目录名。 */
  name: string;
  /** 中文名 / 给人看的标题。 */
  title: string;
  /** 一句话说明什么时候用。 */
  summary: string;
  files: readonly SkillFileInfo[];
  /** 预制内置（目前只有 skill-creator），不来自工作空间 skills/ 目录。 */
  builtin?: boolean;
}

/** 消息里 `data-skill` part 的载荷：界面展示选中 Skill 的迷你卡片。 */
export interface SelectedSkillMeta {
  name: string;
  title: string;
  summary: string;
}

/** 主 Agent 新建 / 更新 Skill 时附带的额外文本文件。 */
export interface SkillFileInput {
  path: string;
  content: string;
}
