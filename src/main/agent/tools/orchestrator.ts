import crypto from "node:crypto";

import { tool, type ToolSet } from "ai";
import { z } from "zod";

import {
  MAX_WORKFLOW_TASKS,
  type ConversationKey,
  type SubagentRole,
} from "@shared/types";

import type { AgentDeps } from "../deps";
import { jobSummaries } from "../instructions";

const roleSchema = z.enum(["resume", "companies", "jobs", "job"]);

/**
 * `job` 角色必须带 targetId。以前只在执行层校验：模型漏填时派发成功、任务跑
 * 到一半才失败，回执只有一句「job 角色的子任务必须指定 targetId」。前移到
 * 工具入参校验，模型当场就能看到字段级报错并补上。
 */
function requireTargetForJob(
  value: { agent: string; targetId?: string },
  context: z.core.$RefinementCtx,
): void {
  if (value.agent !== "job") return;
  if ((value.targetId ?? "").trim() !== "") return;
  context.addIssue({
    code: "custom",
    message: "job 角色必须传 targetId（要操作的岗位 id，先用 workspace_overview 查）",
    path: ["targetId"],
  });
}

const subagentTaskSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(32)
      .regex(/^[A-Za-z0-9_-]+$/)
      .describe("任务 id：短英文 / 数字 / 连字符，dependsOn 用它引用"),
    agent: roleSchema.describe(
      "执行角色：resume=简历，companies=公司档案，jobs=岗位档案与投递状态，job=某个岗位的定制简历 / 话术",
    ),
    title: z.string().min(1).max(80).describe("给用户看的短标题"),
    instruction: z
      .string()
      .min(1)
      .max(12000)
      .describe("完整任务说明。子 agent 看不到当前对话，必须自带目标、对象 id、范围和交付物要求；要用上传文件就写清文件名，子 agent 能只读本次对话上传目录里的文件。长 JD / 简历原文请让用户先上传成文件，只在这里写文件名，不要整段粘贴"),
    dependsOn: z
      .array(z.string())
      .max(8)
      .optional()
      .describe("前置任务 id 列表；没有先后关系就省略或传空数组"),
    targetId: z
      .string()
      .optional()
      .describe("仅 job 角色需要：要操作的岗位 id（先用 workspace_overview 查真实 id）"),
    parallelKey: z
      .string()
      .regex(/^[A-Za-z0-9_-]{1,32}$/)
      .optional()
      .describe(
        "并行隔离键：同一角色下，不同 parallelKey 的任务并行、相同（或都不填）的串行。" +
          "把大批调研按对象 / 分片拆开时，每个任务给一个稳定短键（如公司 id / co_xxx）；" +
          "会改同一份数据（同一简历、同一个实体）的任务必须不填，让它串行。",
      ),
  })
  .superRefine(requireTargetForJob);

/**
 * 主 Agent 的派发工具（原 orchestratorTools）：
 * - workspace_overview 只读盘点当前工作空间，帮 Agent 决定拆不拆、拆给谁；
 * - subagent_dispatch / workflow_dispatch 后台派发，立刻返回；
 * - subagent_run / workflow_run 阻塞派发，只给「这一轮必须拿到结果」的场景；
 * - subagent_status / subagent_cancel 对应「进行到哪了」「停下来」。
 */
export function mainAgentTools(deps: AgentDeps, key: ConversationKey): ToolSet {
  return {
    workspace_overview: tool({
      description:
        "只读盘点当前工作空间：主简历、公司、岗位（含匹配度）、投递、模拟面试。派发任务前先查真实 id 和现状。",
      inputSchema: z.object({}),
      execute: () => {
        const resume = deps.resumes.list();
        return {
          resumes: {
            current:
              resume.items.find((item) => item.id === resume.currentId)?.name ?? null,
            count: resume.items.length,
            tailored: deps.resumes.listTailoredNames(),
            latestIntegrity: (() => {
              const currentId = resume.currentId;
              if (currentId === null) return null;
              const latest =
                typeof deps.resumes.listIntegrityReports === "function"
                  ? deps.resumes
                      .listIntegrityReports(currentId)
                      .slice()
                      .sort((a, b) => {
                        const byCreated = (b.createdAt ?? "").localeCompare(a.createdAt ?? "");
                        return byCreated !== 0 ? byCreated : b.file.localeCompare(a.file);
                      })[0] ?? null
                  : null;
              return latest === null
                ? null
                : { score: latest.score, createdAt: latest.createdAt };
            })(),
          },
          companies: deps.companies.list().map(({ id, name, industry, city, updatedAt }) => ({
            id,
            name,
            industry,
            city,
            updatedAt,
          })),
          jobs: jobSummaries(deps),
          interviews: deps.interviews.list().map(({ id, jobId, status, review, createdAt }) => ({
            id,
            jobId,
            status,
            score: review?.score ?? null,
            createdAt,
          })),
        };
      },
    }),

    subagent_dispatch: tool({
      description:
        "把单一角色的任务派到后台，立刻返回（不等待）。长任务（多步 / 多对象 / 网页调研 / 大段生成）优先用它派给子 Agent，不要在主对话里一步步硬做；子 agent 跑完后你会收到一条「子任务回执」，在那一轮里继续核对结果并更新 To Do 清单。需要多角色或先后依赖时用 workflow_dispatch。",
      inputSchema: z
        .object({
          agent: roleSchema.describe("执行角色"),
          title: z.string().min(1).max(80).describe("给用户看的短标题"),
          instruction: z
            .string()
            .min(1)
            .max(12000)
            .describe("完整任务说明。子 agent 看不到当前对话，必须自带目标、对象 id、范围和交付物；要用上传文件就写清文件名（长 JD / 简历原文走文件，不要整段粘贴）"),
          targetId: z.string().optional().describe("仅 job 角色需要：岗位 id"),
        })
        .superRefine(requireTargetForJob),
      execute: ({ agent, title, instruction, targetId }) => {
        const taskId = `task_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
        deps.workflow.dispatchSubagent({
          key,
          taskId,
          agent: agent as SubagentRole,
          title,
          instruction,
          targetId: targetId ?? null,
        });
        return {
          taskId,
          status: "dispatched" as const,
          note: "已派到后台。先做别的事或直接回复用户；结果会以「子任务回执」消息回来，不需要轮询。",
        };
      },
    }),

    workflow_dispatch: tool({
      description:
        "把多角色、或有先后依赖的多步任务拆成工作流派到后台，立刻返回。复杂长任务优先用它；右侧流程图会实时更新；整条工作流结束时你会收到一条「子任务回执」。只有一个任务时用 subagent_dispatch。" +
        "大批量 / 耗时的调研可以按对象或分片拆成多个任务，各给不同的 parallelKey 让它们并行跑。",
      inputSchema: z.object({
        title: z.string().min(1).max(100).describe("工作流标题（给用户看）"),
        tasks: z
          .array(subagentTaskSchema)
          .min(2)
          .max(MAX_WORKFLOW_TASKS)
          .describe(
            "任务列表；用 dependsOn 表达先后关系。没有依赖且 parallelKey 不同的任务会并行；" +
              "同一角色相同 parallelKey（或都没填）的任务串行",
          ),
      }),
      execute: ({ title, tasks }) => {
        const result = deps.workflow.dispatchWorkflow({
          key,
          title,
          tasks: tasks.map((task) => ({
            id: task.id,
            agent: task.agent as SubagentRole,
            title: task.title,
            instruction: task.instruction,
            dependsOn: task.dependsOn ?? [],
            targetId: task.targetId ?? null,
            parallelKey: task.parallelKey ?? null,
          })),
        });
        return {
          workflowId: result.workflowId,
          tasks: result.tasks.map((task) => ({ id: task.id, agent: task.agent, title: task.title })),
          status: "dispatched" as const,
          note: "已派到后台，右侧流程图会实时更新。先做别的事或直接回复用户；整条工作流结束时会有「子任务回执」。",
        };
      },
    }),

    subagent_status: tool({
      description:
        "查看这条对话的后台子任务：正在跑的工作流、各任务状态、还没处理完的回执。用户问「进行到哪了」时用它。",
      inputSchema: z.object({}),
      execute: () => {
        const workflow = deps.workflow.get(key);
        const inbox = deps.inbox.state(key);
        return {
          workflow:
            workflow === null
              ? null
              : {
                  id: workflow.id,
                  title: workflow.title,
                  status: workflow.status,
                  tasks: workflow.tasks.map((task) => ({
                    id: task.id,
                    agent: task.agent,
                    title: task.title,
                    status: task.status,
                    error: task.error,
                  })),
                },
          pendingReceipts: inbox.items
            .filter((item) => item.deliveredAt === null)
            .map((item) => ({ id: item.id, title: item.title, tasks: item.tasks.length })),
        };
      },
    }),

    subagent_cancel: tool({
      description:
        "中止这条对话在后台跑的子任务与工作流。用户说「停下来 / 别跑了」时用；已完成的结果不受影响。",
      inputSchema: z.object({}),
      execute: () => {
        const stopped = deps.workflow.abort(key);
        return stopped
          ? { status: "aborted" as const, note: "已发出中止信号，正在跑的任务会标成失败。" }
          : { status: "idle" as const, note: "这条对话没有在跑的后台子任务。" };
      },
    }),

    subagent_run: tool({
      description:
        "派一个单一角色的子任务并等它跑完再返回。只在「这一条回复必须拿到结果才能继续」时用——例如用户问「这份简历和这个 JD 匹配吗，现在告诉我分数」。普通后台任务请用 subagent_dispatch。",
      inputSchema: z
        .object({
          agent: roleSchema.describe("执行角色"),
          title: z.string().min(1).max(80).describe("给用户看的短标题"),
          instruction: z
            .string()
            .min(1)
            .max(12000)
            .describe("完整任务说明。子 agent 看不到当前对话，必须自带目标、对象 id、范围和交付物；要用上传文件就写清文件名（长 JD / 简历原文走文件，不要整段粘贴）"),
          targetId: z.string().optional().describe("仅 job 角色需要：岗位 id"),
        })
        .superRefine(requireTargetForJob),
      execute: async ({ agent, title, instruction, targetId }, { abortSignal }) =>
        deps.workflow.runSubagent({
          key,
          agent: agent as SubagentRole,
          title,
          instruction,
          targetId: targetId ?? null,
          signal: abortSignal,
        }),
    }),

    workflow_run: tool({
      description:
        "派一条多任务工作流并等全部结束再返回。普通情况用 workflow_dispatch（后台跑，不卡对话）；这个只留给「必须在同一轮里拿到全部结果」的场景。",
      inputSchema: z.object({
        title: z.string().min(1).max(100).describe("工作流标题（给用户看）"),
        tasks: z
          .array(subagentTaskSchema)
          .min(2)
          .max(MAX_WORKFLOW_TASKS)
          .describe("任务列表；用 dependsOn 表达先后关系，没有依赖的任务会并行执行"),
      }),
      execute: async ({ title, tasks }, { abortSignal }) =>
        deps.workflow.runWorkflow({
          key,
          title,
          tasks: tasks.map((task) => ({
            id: task.id,
            agent: task.agent as SubagentRole,
            title: task.title,
            instruction: task.instruction,
            dependsOn: task.dependsOn ?? [],
            targetId: task.targetId ?? null,
            parallelKey: task.parallelKey ?? null,
          })),
          signal: abortSignal,
        }),
    }),
  };
}
