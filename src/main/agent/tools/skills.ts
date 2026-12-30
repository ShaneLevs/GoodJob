import path from "node:path";

import type { ConversationKey } from "@shared/types";
import { tool, type ToolSet } from "ai";
import { z } from "zod";

import { executeSkillRun, formatSkillRunResult } from "../../services/skill-runner";
import { log } from "../../logging/service";
import type { AgentDeps } from "../deps";
import {
  scenarioOf,
  skillIndexFor,
  skillsFor,
  subagentSkills,
} from "../skills";
import type { Skill, SkillScenario } from "../skills/types";

const MAIN_FILE = "SKILL.md";

/** 允许 `./SKILL.md`、`/SKILL.md` 这类写法，落盘路径本身是固定白名单。 */
function normalizeFile(file: string): string {
  const trimmed = file.trim().replace(/\\/g, "/");
  return trimmed.replace(/^\.?\//, "");
}

/** 技能集合 → skill_read 工具。空集合返回空对象（不占模型上下文）。 */
export function skillReadTools(skills: readonly Skill[]): ToolSet {
  if (skills.length === 0) return {};
  return {
    skill_read: tool({
      description:
        "读取技能手册。省略 file 时返回 SKILL.md；需要细节时按 SKILL.md 里列出的 references/ 路径再读。当前会话可用的技能 = 系统提示「技能库」里的内置技能 + 用户在本轮通过 `/` 选中的 Skill。",
      inputSchema: z.object({
        name: z.string().describe("技能名，见系统提示里的「技能库」或「本次选中的 Skill」"),
        file: z
          .string()
          .optional()
          .describe(`技能内文件路径，默认 ${MAIN_FILE}；例如 references/workflow.md`),
      }),
      execute: ({ name, file }) => {
        const skill = skills.find((item) => item.name === name);
        if (skill === undefined) {
          throw new Error(
            `当前会话没有「${name}」技能。可用：${skills.map((item) => item.name).join(" / ")}`,
          );
        }
        const path = normalizeFile(file ?? MAIN_FILE);
        const found = skill.files.find((item) => item.path === path);
        if (found === undefined) {
          throw new Error(
            `「${skill.name}」没有文件 ${path}。可用：${skill.files.map((item) => item.path).join(" / ")}`,
          );
        }
        return found.content;
      },
    }),
  };
}

/**
 * 技能读取：内置技能按场景给；用户 Skill 只在 `selectedSkills`（主对话 `/` 选中）
 * 里出现时才暴露。不读磁盘——内置技能随主进程一起打包，`?raw` 在构建时内联；
 * 用户 Skill 的正文由 main 读取后作为 Skill 对象传进来。
 */
export function skillLibraryTools(
  key: ConversationKey,
  selectedSkills: readonly Skill[] = [],
): ToolSet {
  const scenario = scenarioOf(key);
  const base = skillsFor(scenario);
  const merged: Skill[] = [...base];
  // 用户 Skill 只对主 Agent 会话开放；面试 / 子 agent 即使误传也不并入。
  if (scenario === "agent") {
    for (const skill of selectedSkills) {
      if (!merged.some((item) => item.name === skill.name)) merged.push(skill);
    }
  }
  return skillReadTools(merged);
}

/** 子 agent 的技能集：场景技能 + 浏览器技能（子 agent 也有只读浏览器工具）。 */
export function subagentSkillTools(role: SkillScenario): ToolSet {
  return skillReadTools(subagentSkills(role));
}

/** 子 agent 的系统提示里要放的技能索引（与 `subagentSkillTools` 同一份集合）。 */
export function subagentSkillIndex(role: SkillScenario): string {
  return skillIndexFor(subagentSkills(role));
}

const skillNameSchema = z
  .string()
  .trim()
  .min(1)
  .describe("Skill 名称（也用作 /名字 命令名与目录名；英文小写 kebab-case 更稳妥）");

const skillFileSchema = z.object({
  path: z.string().describe("相对 Skill 目录的路径，例如 references/checklist.md"),
  content: z.string().describe("文件正文"),
});

/**
 * 主 Agent 的用户 Skill 管理工具（工作空间 `skills/`）：
 * 用户要求「把刚才这套操作整理成 Skill」「改一下某个 Skill」「删掉某个 Skill」时用。
 * 管理读写不走审批门（和记忆 / 岗位等本地数据一致）；删除前先在回复里确认。
 */
export function skillManageTools(deps: AgentDeps): ToolSet {
  const store = deps.skills;
  return {
    skill_list: tool({
      description:
        "列出当前工作空间的用户 Skill（name / title / summary）。用户想改 / 删 / 新建前先看有没有重名。",
      inputSchema: z.object({}),
      execute: () =>
        store.list().map((skill) => ({
          name: skill.name,
          title: skill.title,
          summary: skill.summary,
        })),
    }),
    skill_get: tool({
      description:
        "读取一个用户 Skill 的全部文件（SKILL.md 与 references 等），只在用户要查看 / 修改已有 Skill 时用来读原文（不是激活它：只有输入框 `/` 选中的 Skill 才按指示执行）。name 用 skill_list 返回的名字。",
      inputSchema: z.object({ name: skillNameSchema }),
      execute: ({ name }) => {
        const skill = store.get(name);
        if (skill === null) throw new Error(`用户 Skill「${name}」不存在，可用 skill_list 查看。`);
        return skill;
      },
    }),
    skill_create: tool({
      description:
        "新建一个用户 Skill（写进当前工作空间 skills/<name>/）。content 是完整的 SKILL.md（开头可带 frontmatter：name / title / description），files 可选附加文本文件（如 references/checklist.md）。创建后用户在 GoodJob 主对话输入 /name 选中即用。",
      inputSchema: z.object({
        name: skillNameSchema,
        content: z.string().min(1).describe("完整 SKILL.md 正文（Markdown，含 frontmatter 更佳）"),
        files: z.array(skillFileSchema).optional().describe("可选附加文本文件（相对路径）"),
      }),
      execute: ({ name, content, files }) => {
        const saved = store.create({ name, content, files });
        return `已创建用户 Skill「/${saved.name}」（${saved.title}）。用户在主对话输入 /${saved.name} 选中即可使用。`;
      },
    }),
    skill_update: tool({
      description:
        "更新已有用户 Skill 的 SKILL.md（整体覆写，先 skill_get 读原文再合并修改）。files 可选：写入 / 覆盖列出的附加文件。",
      inputSchema: z.object({
        name: skillNameSchema,
        content: z.string().min(1).describe("更新后的完整 SKILL.md 正文"),
        files: z.array(skillFileSchema).optional().describe("可选要写入 / 覆盖的附加文本文件"),
      }),
      execute: ({ name, content, files }) => {
        const saved = store.update({ name, content, files });
        return `已更新用户 Skill「/${saved.name}」（${saved.title}）。`;
      },
    }),
    skill_delete: tool({
      description:
        "删除一个用户 Skill（连同它的文件夹）。只在用户明确要求删除时调用，删除前先和用户确认名字。",
      inputSchema: z.object({ name: skillNameSchema }),
      execute: ({ name }) => {
        store.remove(name);
        return `已删除用户 Skill「${name}」。`;
      },
    }),
  };
}

/**
 * `skill_run`：运行本轮 `/` 选中的用户 Skill 目录里的脚本。
 * - 仅限主 Agent（由 tools/index.ts 挂载），子 Agent / 面试官 / 未选中 Skill 一律不可跑。
 * - 每次调用都在 runtime.toolApproval 里强制弹用户审批（不受自动通过开关影响），
 *   审批卡片通过 `skills:preview-run` 展示完整命令、参数与源码预览。
 */
export function skillRunApproval(
  toolName: string,
  rawInput: unknown,
): { type: "user-approval"; reason: string } | undefined {
  if (toolName !== "skill_run") return undefined;
  const input = (typeof rawInput === "object" && rawInput !== null ? rawInput : {}) as {
    name?: unknown;
    script?: unknown;
    args?: unknown;
  };
  const skillName = typeof input.name === "string" ? input.name : "Skill";
  const script = typeof input.script === "string" ? input.script : "脚本";
  const args = Array.isArray(input.args)
    ? input.args.filter((item): item is string => typeof item === "string").join(" ")
    : "";
  return {
    type: "user-approval",
    reason: `即将在本机运行 ${skillName} 的脚本：${script}${args === "" ? "" : ` ${args}`}`,
  };
}

export function skillRunTools(
  deps: AgentDeps,
  key: ConversationKey,
  selectedSkills: readonly Skill[],
): ToolSet {
  const selectedNames = new Set(
    selectedSkills
      .filter((skill) => deps.skills.get(skill.name) !== null)
      .map((skill) => skill.name),
  );

  return {
    skill_run: tool({
      description:
        "运行本轮通过 `/` 选中的用户 Skill 里自带的脚本（不限制脚本类型；main 按扩展名 / #! shebang / 可执行文件解析启动方式）。" +
        "只能跑本轮选中的用户 Skill 内的文件，每次执行都会弹出审批卡片给用户查看完整命令、参数和脚本源码，用户批准后才会运行。" +
        "未选中的 Skill 或不在 Skill 目录里的脚本请向用户说明无法运行。",
      inputSchema: z.object({
        name: skillNameSchema,
        script: z
          .string()
          .trim()
          .min(1)
          .describe("Skill 目录内的脚本相对路径，例如 scripts/fetch.py"),
        args: z
          .array(z.string().max(8_192))
          .max(64)
          .optional()
          .describe("传给脚本的命令行参数数组（逐个原样传入，不经 shell 展开）"),
        purpose: z
          .string()
          .max(300)
          .optional()
          .describe("一句话说明这次运行要做什么，仅展示在审批卡片上"),
      }),
      execute: async ({ name, script, args, purpose }, options) => {
        if (!selectedNames.has(name)) {
          const available = [...selectedNames].join(" / ") || "（本轮没有选中任何用户 Skill）";
          throw new Error(
            `Skill「${name}」不在本轮用户选中的 Skill 里，拒绝运行它的脚本。可用：${available}。请让用户在输入框用 / 选中该 Skill 后再试。`,
          );
        }
        const result = await executeSkillRun(deps.skills.dir, { name, script, args, purpose }, {
          ...(options.abortSignal !== undefined ? { signal: options.abortSignal } : {}),
          workspaceId: deps.workspaceId,
          workspaceDir: path.resolve(deps.skills.dir, ".."),
          ...(typeof deps.uploadDir === "function" ? { uploadsDir: deps.uploadDir(key) } : {}),
          ...(typeof deps.exportsDir === "function" ? { exportsDir: deps.exportsDir() } : {}),
        });
        log("agent", "skill:run", {
          key: "agent",
          skill: name,
          script,
          argsCount: args?.length ?? 0,
          ok: result.ok,
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          durationMs: result.durationMs,
        });
        return formatSkillRunResult(result);
      },
    }),
  };
}
