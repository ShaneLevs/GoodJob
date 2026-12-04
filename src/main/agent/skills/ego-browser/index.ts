import skillMd from "./SKILL.md?raw";
import troubleshootingMd from "./references/troubleshooting.md?raw";
import workflowMd from "./references/workflow.md?raw";

import type { Skill } from "../types";

export const egoBrowserSkill: Skill = {
  name: "ego-browser",
  title: "浏览器操作",
  summary: "要打开网页 / 读页面 / 点按钮 / 填表 / 提交时先读它（EGO LITE 与内嵌浏览器共用同一套动作）",
  // 与 `tools/index.ts` 的 browserAllowed 一致：只有拿到浏览器工具的会话才挂这个技能。
  // 岗位工作台（job）与简历会话没有浏览器工具，靠 `subagentSkills` 给子 agent 单独追加。
  scenarios: ["orchestrator", "companies", "jobs"],
  files: [
    { path: "SKILL.md", content: skillMd },
    { path: "references/workflow.md", content: workflowMd },
    { path: "references/troubleshooting.md", content: troubleshootingMd },
  ],
};
