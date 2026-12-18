import skillMd from "./SKILL.md?raw";

import type { Skill } from "../types";

/**
 * 预制的主对话可选中 Skill（输入 `/skill-creator`）：
 * 根据上下文把重复操作整理成用户 Skill，并通过 skill_create / skill_update 落盘。
 * 不在内置自动技能库 `SKILLS` 里——只有用户用 `/` 选中后才进入当轮上下文与 skill_read。
 */
export const skillCreatorSkill: Skill = {
  name: "skill-creator",
  title: "创建 Skill",
  summary: "根据当前对话上下文，把一套重复操作整理成可复用的用户 Skill（/名字 选中即用）",
  scenarios: ["agent"],
  files: [{ path: "SKILL.md", content: skillMd }],
};
