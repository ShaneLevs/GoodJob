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

/** `skill_run` 工具入参（也是 `skills:preview-run` IPC 的入参）。 */
export interface SkillRunRequest {
  /** 用户 Skill 名（必须是本轮 `/` 选中的用户 Skill）。 */
  name: string;
  /** Skill 目录内的脚本相对路径，例如 `scripts/run.py`。 */
  script: string;
  /** 原样逐个传给进程的命令行参数（不经 shell 展开）。 */
  args?: readonly string[];
  /** 一句话说明用途，仅展示给审批人。 */
  purpose?: string;
}

/**
 * 审批卡片展示用：main 按 `skill_run` 同一套解析规则算出的实际启动命令、
 * 脚本源码预览与工作目录。渲染层只读展示，不自行拼路径。
 */
export interface SkillRunPreview {
  skillName: string;
  /** 脚本在 Skill 目录内的规范相对路径。 */
  script: string;
  scriptPath: string;
  cwd: string;
  /** 实际启动的可执行文件绝对路径（解释器或脚本自身）。 */
  command: string;
  /** 实际传给子进程的完整参数数组（含脚本绝对路径与用户 args）。 */
  commandArgs: string[];
  args: string[];
  /** 人类可读的完整命令行（仅展示用；真正执行不经 shell 拼接）。 */
  commandLine: string;
  /** 脚本源码前若干行（不可读文本 / 二进制时给提示）。 */
  scriptPreview: string;
  /** 脚本源码是否被截断。 */
  scriptTruncated: boolean;
}
