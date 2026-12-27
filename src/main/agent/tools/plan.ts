import { tool, type ToolSet } from "ai";
import { z } from "zod";

import { MAX_PLAN_ITEMS, type ConversationKey, type TaskPlan } from "@shared/types";

import type { AgentDeps } from "../deps";

const statusSchema = z
  .enum(["pending", "in_progress", "done"])
  .describe("pending=待办，in_progress=进行中（同时最多一条），done=已完成");

const itemSchema = z.object({
  content: z
    .string()
    .min(1)
    .max(200)
    .describe("这一步要做的事：写成可验证的具体产出，不要写「分析一下」「准备准备」这种空条目"),
  status: statusSchema.optional().describe("省略按 pending（待办）"),
  id: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[A-Za-z0-9_-]+$/)
    .optional()
    .describe("可选：沿用旧条目时带原来的 id；省略时 main 会按内容沿用或自动生成"),
});

/** 一行进度摘要：给模型与界面读数用，避免返回整份清单让它自己数。 */
function planSummary(plan: TaskPlan | null): string {
  if (plan === null) return "当前对话没有 To Do 清单。";
  const done = plan.items.filter((item) => item.status === "done").length;
  const active = plan.items.find((item) => item.status === "in_progress");
  const pending = plan.items.length - done - (active === undefined ? 0 : 1);
  const parts = [`共 ${plan.items.length} 项：${done} 已完成`];
  if (active !== undefined) parts.push(`1 进行中（${active.content}）`);
  if (pending > 0) parts.push(`${pending} 待办`);
  const unfinished = plan.items
    .filter((item) => item.status !== "done")
    .map((item) => `- [${item.status === "in_progress" ? "进行中" : "待办"}] ${item.content}`);
  if (unfinished.length > 0) parts.push(`未完成：\n${unfinished.join("\n")}`);
  return parts.join("，");
}

/**
 * 任务清单（To Do 清单）：主 Agent 在对话里执行长任务时自己维护的工作计划。
 *
 * 和左栏「待办」（todo_*，落 todos.json、带时间提醒）不是一回事：这里只写进当前
 * 对话文件（conversations/<key>.json 的 plan 字段），界面对话框上方实时显示可折叠
 * 的清单。只有主 Agent 挂这套工具；子 Agent 只负责执行并把结果交回来，清单由主
 * Agent 核对后更新。
 */
export function planTools(deps: AgentDeps, key: ConversationKey): ToolSet {
  const read = (): TaskPlan | null => deps.conversations.get(key).plan ?? null;

  return {
    plan_write: tool({
      description:
        "整体写入 / 替换当前对话的 To Do 清单（界面对话框上方实时显示，用户可折叠）。" +
        "items 是完整清单：省略的旧条目会被删掉；传空数组清空清单（界面上的清单条随之消失）。" +
        "长任务动手前先列清单（2–7 项，每项是一步可验证的产出），开始做某步改成 in_progress（最多一条），做完立刻改成 done；收尾前逐条核对，清单已全部 done 时用空数组清空，只有还有待用户确认的 pending 才保留。",
      inputSchema: z.object({
        title: z.string().min(1).max(60).optional().describe("可选清单标题（给用户看，如「岗位批量评估」）；省略沿用上一次的标题"),
        items: z
          .array(itemSchema)
          .max(MAX_PLAN_ITEMS)
          .describe("完整清单（每次都是整体替换）；空数组表示清空清单"),
      }),
      execute: ({ title, items }) => {
        const previous = read();
        const used = new Set<string>();
        const normalized = items.map((item, index) => {
          const content = item.content.trim();
          let id = item.id?.trim() ?? "";
          if (id === "") {
            id = previous?.items.find((old) => old.content === content)?.id ?? `p${index + 1}`;
          }
          while (used.has(id)) id = `${id}_`;
          used.add(id);
          return { id, content, status: item.status ?? ("pending" as const) };
        });
        const nextTitle =
          title === undefined
            ? (previous?.title ?? null)
            : title.trim() === ""
              ? null
              : title.trim();
        const plan: TaskPlan | null =
          normalized.length === 0
            ? null
            : { title: nextTitle, items: normalized, updatedAt: new Date().toISOString() };
        const saved = deps.conversations.setPlan(key, plan);
        deps.emitPlan?.(key, saved);
        return {
          saved: saved !== null,
          plan: saved,
          summary: planSummary(saved),
          note:
            saved === null
              ? "清单已清空。"
              : "清单已更新，对话框上方会实时显示；继续按清单推进，别忘了收尾前逐条核对。",
        };
      },
    }),

    plan_read: tool({
      description:
        "读取当前对话的 To Do 清单（每项的内容与状态）。收尾前对账、或需要确认清单现状时调用，不要凭记忆。",
      inputSchema: z.object({}),
      execute: () => {
        const plan = read();
        return { plan, summary: planSummary(plan) };
      },
    }),
  };
}
