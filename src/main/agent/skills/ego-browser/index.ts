import skillMd from "./SKILL.md?raw";
import troubleshootingMd from "./references/troubleshooting.md?raw";
import workflowMd from "./references/workflow.md?raw";

import type { Skill } from "../types";

export const egoBrowserSkill: Skill = {
  name: "ego-browser",
  title: "浏览器操作",
  summary: "要打开网页 / 读页面 / 点按钮 / 填表 / 提交时先读它（用 ego_skill + ego_run 在 EGO LITE 里跑）",
  // 与 `tools/index.ts` 的注册一致：主 Agent（agent）拿 ego_skill / ego_run；
  // 子 agent 靠 `subagentSkills` 追加，用的是只读的 browser_read / browser_tab。
  scenarios: ["agent"],
  files: [
    { path: "SKILL.md", content: skillMd },
    { path: "references/workflow.md", content: workflowMd },
    { path: "references/troubleshooting.md", content: troubleshootingMd },
  ],
};
