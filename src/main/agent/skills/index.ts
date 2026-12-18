import {
  conversationScope,
  interviewKeyTarget,
  jobKeyTarget,
  type ConversationKey,
  type SkillInfo,
  type WireMessage,
} from "@shared/types";

import type { SkillStore } from "../../stores/skills";
import { egoBrowserSkill } from "./ego-browser";
import { interviewPrepSkill } from "./interview-prep";
import { resumeReviewSkill } from "./resume-review";
import { resumeWritingSkill } from "./resume-writing";
import { skillCreatorSkill } from "./skill-creator";
import type { Skill, SkillScenario } from "./types";

export type { Skill, SkillFileInfo, SkillScenario } from "./types";

/**
 * 内置自动技能库。技能是「按需加载的方法论」：系统提示只放一行索引，
 * 正文与 references 由 `skill_read` 在用户的需求真的落到某个场景时读取。
 * 这些技能随应用发布，不出现在设置 → Skill 管理里。
 */
const SKILLS: readonly Skill[] = [
  resumeWritingSkill,
  resumeReviewSkill,
  interviewPrepSkill,
  egoBrowserSkill,
];

/**
 * 主对话里输入 `/` 可选的预制 Skill：只有用户选中后才进入当轮上下文，
 * 平时不自动注入、不在自动索引里。与工作空间 `skills/` 里的用户 Skill
 * 一起构成 `/` 选择框的列表。
 */
const COMMAND_SKILLS: readonly Skill[] = [skillCreatorSkill];

/**
 * 会话 key → 技能场景。
 *
 * 主 Agent 与面试官走 scope（`agent` / `interview:<id>`）；子 agent 的 key 是角色名
 * 或 `job:<id>`（见 `subagentConversationKey`），直接落成对应角色——它本来就等于场景名。
 */
export function scenarioOf(key: ConversationKey): SkillScenario {
  const scope = conversationScope(key) as string;
  if (jobKeyTarget(key) !== null) return "job";
  if (interviewKeyTarget(key) !== null) return "interview";
  switch (scope) {
    case "agent":
      return "agent";
    case "resume":
      return "resume";
    case "companies":
      return "companies";
    case "jobs":
      return "jobs";
    default:
      return "resume";
  }
}

export function skillsFor(scenario: SkillScenario): readonly Skill[] {
  return SKILLS.filter((skill) => skill.scenarios.includes(scenario));
}

/**
 * 子 agent 的技能集：场景技能 + 显式追加。
 *
 * 子 agent 的角色（resume / job）与模块会话同名，但工具集不同——所有子 agent 都
 * 拿到了只读浏览器工具，所以浏览器技能要显式带上，不能靠场景过滤（否则简历 /
 * 岗位工作台的子 agent 读不到它，而模块会话里又会误挂）。
 */
export function subagentSkills(role: SkillScenario): readonly Skill[] {
  const base = skillsFor(role);
  return base.some((skill) => skill.name === egoBrowserSkill.name)
    ? base
    : [...base, egoBrowserSkill];
}

/** 输入框 `/` 选择框的列表：预制的 skill-creator 在前，用户 Skill 在后。 */
export function commandSkillInfos(userSkills: readonly SkillInfo[]): SkillInfo[] {
  return [
    ...COMMAND_SKILLS.map((skill) => ({
      name: skill.name,
      title: skill.title,
      summary: skill.summary,
      files: skill.files.map((file) => ({ path: file.path, content: file.content })),
      builtin: true,
    })),
    ...userSkills.map((skill) => ({ ...skill, builtin: false })),
  ];
}

/**
 * 用户在主对话用 `/` 选中的 Skill 名 → 当轮可读的 Skill 对象。
 * 预制 skill-creator 优先于工作空间同名目录（用户也不能用内置名建 Skill）。
 * 找不到的名字（Skill 刚好被删了）静默跳过。
 */
export function selectedSkillsFor(
  store: Pick<SkillStore, "get">,
  names: readonly string[],
): Skill[] {
  const result: Skill[] = [];
  const seen = new Set<string>();
  for (const raw of names) {
    const name = raw.trim();
    if (name === "" || seen.has(name)) continue;
    seen.add(name);
    const builtin = COMMAND_SKILLS.find((skill) => skill.name === name);
    if (builtin !== undefined) {
      result.push(builtin);
      continue;
    }
    const userSkill = store.get(name);
    if (userSkill === null) continue;
    result.push({
      name: userSkill.name,
      title: userSkill.title,
      summary: userSkill.summary,
      scenarios: ["agent"],
      files: userSkill.files,
    });
  }
  return result;
}

/**
 * 最新一条用户消息里 `data-skill` part 选中的 Skill 名（按出现顺序去重）。
 * 只看最后一条用户消息：上一轮选过、这一轮没选就不再生效。
 */
export function selectedSkillNamesFromMessages(messages: readonly WireMessage[]): string[] {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.role !== "user") continue;
    const names: string[] = [];
    for (const raw of message.parts) {
      if (typeof raw !== "object" || raw === null) continue;
      const part = raw as { type?: unknown; data?: unknown };
      if (part.type !== "data-skill") continue;
      const name =
        typeof part.data === "object" && part.data !== null
          ? (part.data as { name?: unknown }).name
          : undefined;
      if (typeof name === "string" && name.trim() !== "" && !names.includes(name.trim())) {
        names.push(name.trim());
      }
    }
    return names;
  }
  return [];
}

/**
 * 系统提示里的技能索引：只列当前会话可用的内置技能与一句话触发条件。
 * 用户 Skill 不在这里自动列出（只有 `/` 选中后才单独出现「本次选中的 Skill」一节）。
 * 没有适用技能时返回空串，调用方直接跳过。
 */
export function skillIndexSection(key: ConversationKey): string {
  return skillIndexFor(skillsFor(scenarioOf(key)));
}

/** 给定技能集合渲染索引（子 agent 用它拼自己的技能集）。 */
export function skillIndexFor(skills: readonly Skill[]): string {
  if (skills.length === 0) return "";
  const lines = skills.map((skill) => `- ${skill.name}（${skill.title}）：${skill.summary}`);
  return [
    "# 技能库（按需加载）",
    "",
    "用户的需求落到下面某个场景时，先用 skill_read 读取对应技能的 SKILL.md，再按里面的流程做；需要细节时读它列出的 references/ 文件。技能只是方法论，不改变工具权限，也不覆盖本会话的硬规则。",
    "",
    ...lines,
  ].join("\n");
}
