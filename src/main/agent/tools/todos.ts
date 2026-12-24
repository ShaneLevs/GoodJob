import { tool, type ToolSet } from "ai";
import { z } from "zod";

import type { AgentDeps } from "../deps";

const actionSchema = z.object({
  type: z
    .enum(["panel", "interview"])
    .describe("panel=在右栏打开数据面板；interview=前往关联岗位的面试"),
  label: z.string().optional().describe("按钮文案；省略时按类型给默认文案"),
  panel: z
    .enum(["resume", "jobs", "job", "companies", "company", "workflow"])
    .optional()
    .describe("type=panel 时必填：resume / jobs / job / companies / company / workflow"),
  targetId: z
    .string()
    .optional()
    .describe("panel=job 或 company 时必填：对应岗位 id（job_xxx）/ 公司 id（co_xxx）"),
  jobId: z
    .string()
    .optional()
    .describe("type=interview 时必填：要前往面试的岗位 id（job_xxx）"),
});

const prioritySchema = z
  .number()
  .int()
  .min(1)
  .max(3)
  .describe("优先级：1 最高、3 最低，默认 2");

const remindSchema = z
  .union([
    z.literal(30),
    z.literal(60),
    z.literal(120),
    z.literal(240),
    z.literal(1440),
  ])
  .describe("提前提醒分钟数：30（30 分钟）/ 60（1 小时）/ 120（2 小时）/ 240（4 小时）/ 1440（1 天），默认 30");

const statusSchema = z.enum(["open", "done"]).describe("open=未完成，done=已完成");
const actionsSchema = z.array(actionSchema).max(12).optional();

/**
 * 待办事项：主 Agent 拥有完整读写权限（用户要求「几小时后 / 未来某时提醒我做某事」
 * 时直接落一条待办；桌面端左栏「待办」页是同一份数据）。
 */
export function todoTools(deps: AgentDeps): ToolSet {
  const { todos } = deps;
  return {
    todo_list: tool({
      description:
        "列出当前工作空间全部待办（按开始时间升序），同时返回服务端当前时间 now（算「几小时后」这类相对时间时用它）。",
      inputSchema: z.object({}),
      execute: () => ({
        now: new Date().toISOString(),
        timezoneOffsetMinutes: new Date().getTimezoneOffset(),
        todos: todos.list(),
      }),
    }),
    todo_get: tool({
      description: "读取一条待办的完整内容（标题 / 状态 / 优先级 / 备注 / 时间段 / 提前提醒 / 备注按钮）。",
      inputSchema: z.object({ id: z.string().describe("待办 id（todo_xxx，来自 todo_list）") }),
      execute: ({ id }) => {
        const todo = todos.get(id);
        if (todo === null) throw new Error(`待办不存在：${id}（可用 todo_list 查 id）`);
        return todo;
      },
    }),
    todo_create: tool({
      description:
        "新建一条待办。用户在某个未来时间（可以是几小时后，不必按天）要做某件事时直接创建，不用先确认。" +
        "startAt / endAt 用带时区的 ISO 8601（如 2026-12-20T14:00:00+08:00）；endAt 省略默认开始后 1 小时。" +
        "到达开始时间与「开始时间 - remindBeforeMinutes」两个时刻都会发系统通知并尝试发邮件。" +
        "actions 可选：备注里的可点击按钮，打开岗位 / 公司 / 简历等右栏面板，或前往某个岗位的面试。",
      inputSchema: z.object({
        title: z.string().describe("事项标题"),
        startAt: z.string().describe("开始时间（带时区的 ISO 8601）"),
        endAt: z.string().optional().describe("结束时间（带时区的 ISO 8601）；省略默认 1 小时"),
        priority: prioritySchema.optional(),
        status: statusSchema.optional(),
        note: z.string().optional().describe("备注正文"),
        remindBeforeMinutes: remindSchema.optional(),
        actions: actionsSchema.describe("备注按钮列表"),
        jobId: z.string().optional().describe("可选：关联的岗位 id（job_xxx）"),
      }),
      execute: (input) =>
        todos.create({
          ...input,
          priority: input.priority as 1 | 2 | 3 | undefined,
          source: "agent",
        }),
    }),
    todo_update: tool({
      description:
        "更新一条待办，只传要改的字段；actions 传数组会整体替换原有备注按钮，传空数组清空。" +
        "改开始时间或提前提醒后，已发过的提醒标记会清空并按新时间重新提醒。",
      inputSchema: z.object({
        id: z.string(),
        title: z.string().optional(),
        startAt: z.string().optional(),
        endAt: z.string().optional(),
        priority: prioritySchema.optional(),
        status: statusSchema.optional(),
        note: z.string().optional(),
        remindBeforeMinutes: remindSchema.optional(),
        actions: actionsSchema,
        jobId: z.string().nullable().optional(),
      }),
      execute: ({ id, ...patch }) =>
        todos.update(id, {
          ...patch,
          priority: patch.priority as 1 | 2 | 3 | undefined,
        }),
    }),
    todo_delete: tool({
      description: "删除一条待办（不可恢复）。用户明确要删再删，id 先用 todo_list 查准。",
      inputSchema: z.object({ id: z.string() }),
      execute: ({ id }) => {
        todos.remove(id);
        return "已删除这条待办。";
      },
    }),
  };
}
