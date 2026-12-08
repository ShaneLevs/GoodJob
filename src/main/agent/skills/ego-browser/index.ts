import skillMd from "./SKILL.md?raw";
import troubleshootingMd from "./references/troubleshooting.md?raw";
import workflowMd from "./references/workflow.md?raw";

import type { Skill } from "../types";

export const egoBrowserSkill: Skill = {
  name: "ego-browser",
  title: "浏览器操作",
  summary: "要打开网页 / 读页面 / 点按钮 / 填表 / 提交时先读它（任务在 EGO LITE 里执行）",
  // 与 `tools/index.ts` 的 browserAllowed 一致：只有拿到浏览器工具的会话才挂这个技能。
  // 主 Agent（agent）拿完整浏览器工具面；子 agent 靠 `subagentSkills` 单独追加。
  scenarios: ["agent"],
  files: [
    { path: "SKILL.md", content: skillMd },
    { path: "references/workflow.md", content: workflowMd },
    { path: "references/troubleshooting.md", content: troubleshootingMd },
  ],
};
