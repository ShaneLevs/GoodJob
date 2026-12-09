import { tool, type ToolSet } from "ai";
import { z } from "zod";

import { panelIdFor, type PanelRef } from "@shared/types";

import type { AgentDeps } from "../deps";

const panelKindSchema = z
  .enum(["resume", "jobs", "job", "companies", "company", "workflow"])
  .describe(
    "面板：resume=主简历，jobs=岗位列表，companies=公司列表，job=某个岗位的档案与定制简历，company=某家公司的档案与调研，workflow=这条对话的任务流",
  );

/**
 * 面板工具（P8）：让主 Agent 能把用户注意力引到右栏的某个面板上。
 *
 * 纪律（代码与指令双保险）：
 * - **幂等**：同 (kind, id) 只保留一个页签，重复开等于高亮；
 * - **不抢焦点**：只广播，不改 `activePanelId`——用户正在打字时绝不切走；
 * - **不关当前聚焦那个**：`panel_close` 只关其它页签；
 * - **只挂主 Agent**：子 agent 没有这两个工具（后台任务弹面板会打断用户阅读）。
 */
export function panelTools(deps: AgentDeps): ToolSet {
  return {
    panel_open: tool({
      description:
        "在右栏打开（或高亮）一个数据面板，让用户立刻看到你正在说的对象。幂等：已经打开就只是高亮，不会改掉用户正在看的那个页签，也不会抢输入框焦点。对象必须真实存在（岗位 / 公司 id 用 workspace_overview 查）。",
      inputSchema: z.object({
        kind: panelKindSchema,
        id: z
          .string()
          .optional()
          .describe("job / company 面板必填：岗位 id（job_xxx）或公司 id（co_xxx）；其余面板省略"),
      }),
      execute: ({ kind, id }) => {
        const targetId = id?.trim() ?? "";
        if (kind === "job" || kind === "company") {
          if (targetId === "") throw new Error(`${kind} 面板需要一个 id。`);
          const exists =
            kind === "job"
              ? deps.jobs.get(targetId) !== null
              : deps.companies.get(targetId) !== null;
          if (!exists) {
            throw new Error(
              `${kind === "job" ? "岗位" : "公司"}不存在：${targetId}（先用 workspace_overview 查真实 id）`,
            );
          }
        }
        const panel: PanelRef =
          kind === "job" || kind === "company"
            ? { id: panelIdFor(kind, targetId), kind, targetId }
            : { id: panelIdFor(kind), kind };
        deps.openPanel(panel);
        return `已把「${describePanel(panel)}」面板亮出来（不会切走用户正在看的页签）。`;
      },
    }),

    panel_close: tool({
      description:
        "关掉右栏里一个已经打开的面板。不会关用户当前正在看的那个（那种情况会如实说明并保持不动）。",
      inputSchema: z.object({
        kind: panelKindSchema,
        id: z.string().optional().describe("job / company 面板必填：岗位 / 公司 id"),
      }),
      execute: ({ kind, id }) => {
        const targetId = id?.trim() ?? "";
        if ((kind === "job" || kind === "company") && targetId === "") {
          throw new Error(`${kind} 面板需要一个 id。`);
        }
        const panel: PanelRef =
          kind === "job" || kind === "company"
            ? { id: panelIdFor(kind, targetId), kind, targetId }
            : { id: panelIdFor(kind), kind };
        // 关闭动作由渲染层执行（它才知道哪个是当前聚焦页签）；这里只广播意图。
        deps.closePanel(panel);
        return `已请求关闭「${describePanel(panel)}」面板；如果它正被用户看着，会保持打开。`;
      },
    }),
  };
}

/** 给模型看的页签名（只用于回执文案，界面上的标题由渲染层自己取实体名）。 */
function describePanel(panel: PanelRef): string {
  switch (panel.kind) {
    case "resume":
      return "简历";
    case "jobs":
      return "岗位";
    case "companies":
      return "公司";
    case "job":
      return `岗位 ${panel.targetId ?? ""}`;
    case "company":
      return `公司 ${panel.targetId ?? ""}`;
    case "workflow":
      return "任务流";
  }
}
