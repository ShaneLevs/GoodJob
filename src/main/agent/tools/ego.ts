import { tool, type ToolSet } from "ai";
import { z } from "zod";

import type { AgentDeps } from "../deps";

/**
 * 浏览器（EGO LITE 原始脚本模式）。
 *
 * 主 Agent 不再走动作白名单，而是像 EGO 官方 skill 那样：
 * 1. `ego_skill` 拉当前安装版本的用法指南；
 * 2. `ego_run` 执行一段 JS，脚本在 EGO 自带的 Node 运行时里跑，
 *    可以直接用 `createTaskSpace / useTaskSpace / page.goto / snapshot / click`。
 *
 * main 在这里只负责：审批（runtime 的 toolApproval）、同会话串行、超时 / 中止、
 * 环境变量注入、输出截断与审计。脚本内容不再经过动作翻译。
 */

/** 指南可能有 20k+ 字符；整份给模型，但要有个上限兜底。 */
const GUIDE_OUTPUT_CHARS = 40_000;

export function egoTools(deps: AgentDeps, key: string): ToolSet {
  return {
    ego_skill: tool({
      description:
        "读取当前安装的 EGO LITE 版本的官方用法指南（`ego-browser skill` 的输出）。开始浏览器任务前先调它，按里面的 TaskSpace / Page API 写 ego_run 脚本；指南可能在升级后变化，每次任务重新读一次。",
      inputSchema: z.object({}),
      execute: async () => {
        if (!deps.browser.isEnabled()) {
          return "浏览器自动化已在设置里停用。请用户到设置 → 浏览器里开启后再试。";
        }
        const guide = await deps.browser.guide();
        return guide.length > GUIDE_OUTPUT_CHARS
          ? `${guide.slice(0, GUIDE_OUTPUT_CHARS)}\n…（指南过长已截断，共 ${guide.length} 字符）`
          : guide;
      },
    }),

    ego_run: tool({
      description:
        "在 EGO LITE 的 Node 运行时里执行一段 JavaScript（等价于 `ego-browser nodejs`）。脚本可以直接调官方指南里的 createTaskSpace / useTaskSpace / task.page / page.goto / page.snapshot / page.click 等；一次可以连续做多步，最后把页面状态（snapshot 或 EGO 输出的 TaskSpace 摘要）打印出来。任务空间名以 process.env.GOODJOB_EGO_SPACE_PREFIX 开头；**任务收尾必须在脚本里 `task.finish({ keep: [] })` 关掉自己开的 TaskSpace**（成功 / 放弃都要关，只有用户明确要留结果页看才 keep）。每次调用都会弹审批。附件路径只用 process.env.GOODJOB_UPLOADS_DIR / process.env.GOODJOB_EXPORTS_DIR 下的文件。",
      inputSchema: z.object({
        code: z
          .string()
          .min(1)
          .max(200_000)
          .describe("要执行的 JavaScript 源码；按 ego_skill 返回的指南写"),
        purpose: z
          .string()
          .max(300)
          .optional()
          .describe("一句话说明这段脚本要做什么，审批卡片与审计日志会显示"),
      }),
      execute: async ({ code, purpose }, options) => {
        if (!deps.browser.isEnabled()) {
          return "浏览器自动化已在设置里停用。请用户到设置 → 浏览器里开启后再试。";
        }
        const result = await deps.browser.runScript({
          key,
          script: code,
          ...(purpose === undefined ? {} : { purpose }),
          ...(options.abortSignal === undefined ? {} : { signal: options.abortSignal }),
        });
        const parts = [
          `退出码：${String(result.exitCode ?? "—")}（${result.ok ? "成功" : "失败"}，${result.durationMs}ms）`,
        ];
        if (result.stdout.trim() !== "") parts.push(`--- stdout ---\n${result.stdout.trimEnd()}`);
        if (result.stderr.trim() !== "") parts.push(`--- stderr ---\n${result.stderr.trimEnd()}`);
        if (result.stdout.trim() === "" && result.stderr.trim() === "") {
          parts.push("（脚本没有输出。需要看页面时记得打印 snapshot 或 EGO 的最后一行 TaskSpace 摘要。）");
        }
        return parts.join("\n\n");
      },
    }),
  };
}
