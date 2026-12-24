import { asSchema, jsonSchema, tool, type JSONSchema7, type ToolSet } from "ai";
import { z } from "zod";

import { LOG_SOURCES, type ConversationKey } from "@shared/types";

import {
  browserActActionSchema,
  browserReadActionSchema,
  browserSubmitActionSchema,
  describeSubmitAction,
  tabActionSchema,
} from "../../browser/automation/actions";
import { queryLogs } from "../../logging/service";
import { listUploadFiles, readUploadFile } from "../../workspace/uploads";
import type { MemoryStore } from "../../stores/memory";

import type { AgentDeps } from "../deps";

/** 离场模式的空闲门槛：用户 10 分钟内有操作就不允许走邮件确认门。 */
const OFFLINE_GATE_IDLE_MS = 10 * 60_000;

/**
 * 工具入参 schema：根级必须是 `type: "object"`。
 *
 * `z.discriminatedUnion` 转出来的 JSON Schema 只有根级 `oneOf`、没有 `type`。
 * OpenAI 那套 strict 工具校验（官方与多数兼容网关都会跑）见到这种形状直接 400：
 * `Invalid schema for function 'browser_read': schema must be a JSON Schema of
 * 'type: "object"'` / `"" is not valid under any of the schemas listed in the
 * 'anyOf' keyword`。工具入参本来就该是对象，这里把 `type` 补上，校验仍走 zod——
 * 不补的话浏览器那四个工具一进模型上下文，整个会话在第一次请求就失败。
 */
function objectInputSchema<T>(schema: z.ZodType<T>) {
  const json = asSchema(schema).jsonSchema as JSONSchema7;
  return jsonSchema<T>(
    { ...json, type: "object" },
    {
      validate: (value) => {
        const parsed = schema.safeParse(value);
        return parsed.success
          ? { success: true as const, value: parsed.data }
          : { success: false as const, error: parsed.error };
      },
    },
  );
}

/** 只读的上传文件工具：列目录 + 读正文。目录由调用方给（当前对话自己的 uploads 子目录）。 */
export function uploadToolsAt(dir: string, where: string): ToolSet {
  return {
    upload_list: tool({
      description: `列出用户上传到${where}的参考文件（旧简历、JD 文档、公司资料等）。`,
      inputSchema: z.object({}),
      execute: () => listUploadFiles(dir),
    }),
    upload_read: tool({
      description:
        "读取一份上传文件的文本：PDF / Word / PowerPoint / Excel 自动抽成纯文本，Markdown / 纯文本 / CSV 返回原文。fileName 用 upload_list 里的名字。图片没有可抽取的文字，会返回说明而不是正文。",
      inputSchema: z.object({ fileName: z.string() }),
      execute: ({ fileName }) => readUploadFile(dir, fileName),
    }),
  };
}

/** 上传工具（主 Agent / 子 agent / 面试共用）：各自只读当前对话的 uploads 子目录。 */
export function uploadTools(deps: AgentDeps, key?: ConversationKey): ToolSet {
  return uploadToolsAt(
    deps.uploadDir(key),
    key === undefined ? "工作空间 uploads/ 目录" : "当前对话上传的文件（upload_list / upload_read 只看本对话）",
  );
}

/**
 * 浏览器工具面。**限速不在这里**：提交 / 导航的额度、发送时段、熔断与随机间隔
 * 都由 `browser/automation/controller.ts` 在 `execute` 入口统一执行（P6-A）。
 * 工具层只管两件事：在场判定（离场必须邮件门）与把结果讲成人话。
 *
 * `mode: "read-only"` 给子 agent：它们跑在 AI SDK 的 generate 里，没有
 * `toolApproval`，写动作进来会绕过界面审批（AGENTS.md 硬约束 7）。只读面保留
 * 导航 / 观察 / 标签管理，够抓 JD、查公司、看页面；写动作由主 Agent 在拿到
 * 结果后自己执行，那里有审批门。
 */
export function browserTools(
  deps: AgentDeps,
  key: ConversationKey,
  lastActivityAt: () => number,
  mode: "full" | "read-only" = "full",
): ToolSet {
  if (!deps.browser.isEnabled()) return {};
  const readOnly = mode === "read-only";
  return {
    browser_read: tool({
      description:
        "在浏览器里执行一条只读动作（导航 / snapshot / get / is / wait / 滚动）。浏览器任务在 EGO LITE 的独立窗口里执行；没检测到 EGO LITE 时任务会直接报错，引导用户去设置安装。先 snapshot 拿到 ref 才能操作元素；open 之后旧 ref 全部失效，必须重新 snapshot。导航（open / reload / 前进后退）按站点计入每日访问预算，超了会被拒绝。EGO LITE 后端下：get 不支持 ref，读元素内容一律带 selector（what=text / value / attr / count / box）；读链接地址用 what=attr、attr=href。is 与 scrollintoview 不可用（click / fill / hover 会自动滚入视口），别调这三个。",
      inputSchema: objectInputSchema(browserReadActionSchema),
      execute: async (action, { abortSignal }) =>
        deps.browser.execute({ tool: "browser_read", action, key, signal: abortSignal }),
    }),
    browser_tab: tool({
      description:
        "管理 EGO LITE 里的浏览器标签（多标签）：list 列出全部标签（id / url / 标题 / 哪个当前）；new 新建一个标签并在其中打开 url（可省）；switch 切换当前操作的标签（target 用 tab list 返回的 id）；close 关闭一个标签（不能关当前那个）。新 / 切标签后旧的 ref 全部失效，必须重新 snapshot。运行多个网站的长时间任务时，一个网站一个标签。",
      inputSchema: objectInputSchema(tabActionSchema),
      execute: async (action, { abortSignal }) =>
        deps.browser.execute({ tool: "browser_tab", action, key, signal: abortSignal }),
    }),
    // 写动作：子 agent 拿不到（没有 toolApproval，见上方注释）。
    ...(readOnly
      ? {}
      : {
          browser_act: tool({
            description:
              "在 EGO LITE 里执行一条写动作（点击 / 填写 / 勾选 / 上传文件）。每一步都会弹界面审批，等用户批准才执行。EGO LITE 的 click / fill / hover 会自动把目标滚入视口，不用先滚。想把链接开到新标签就用 click 的 newTab=true。" +              "上传附件用 kind=upload：ref 指向页面上的「上传 / 选择文件」按钮（mode=chooser，默认，点它再塞文件），或真正的 input[type=file]（mode=input）；file 只能填工作空间里已有的文件名（用户上传的在 uploads/，简历用 resume_pdf_export 先生成），不带路径、只支持 PDF / PNG / JPG、20MB 以内。上传完成后要 snapshot 确认平台回显（附件名 / 解析结果 / 确认弹窗），再决定下一步。",
            inputSchema: objectInputSchema(browserActActionSchema),
            execute: async (action, { abortSignal }) => {
              // 上传前先在本地确认文件合法：路径 / 后缀 / 体积不对就别进护栏，
              // 否则一次手误就白扣该站的每日额度。
              if (action.kind === "upload") deps.resolveAttachment(key, action.file);
              return deps.browser.execute({ tool: "browser_act", action, key, signal: abortSignal });
            },
          }),
          browser_submit: tool({
            description:
              "提交 EGO LITE 里的表单 / 发送消息（投递、主动沟通这类对外副作用）。必须先在回复里展示「将要提交的内容摘要」再调用。双重门：用户在场（默认）用 mode=\"interactive\" 走界面审批；只有用户明确说会离开、或已 10 分钟没有操作才可用 mode=\"offline\" 走邮件确认门——它返回超时就取消并在会话里说明，不要重试。提交受单站每日上限、发送时段与最小间隔限速；被拒绝时如实转告原因，不要换个入口绕。",
            inputSchema: z.object({
              summary: z.string().min(1).max(2000).describe("将要提交的内容摘要：填了什么、提交到哪个页面（会展示给用户审批）"),
              mode: z.enum(["interactive", "offline"]).describe('interactive=用户在场走界面审批（默认）；offline=用户已离场走邮件确认门'),
              action: browserSubmitActionSchema.describe("提交动作：点击提交按钮（@ref）或按回车"),
            }),
            execute: async (input, { abortSignal }) => {
              const { summary, mode: submitMode, action } = input;
              // 在场判定（开放决策 2）：刚有操作就不许绕过界面审批。
              // 限速 / 时段 / 熔断不在这里——它们在 controller.execute 里统一执行。
              if (submitMode === "offline" && Date.now() - lastActivityAt() < OFFLINE_GATE_IDLE_MS) {
                throw new Error(
                  '用户 10 分钟内有操作，离场模式不可用。请改用 mode="interactive"（界面审批），或等用户真的离开。',
                );
              }
              if (submitMode === "offline") {
                const host = deps.browser.currentHostFor(key);
                const outcome = await deps.notify.requestConfirmation(
                  `确认浏览器提交（${host === "" ? "当前页面" : host}）`,
                  `${summary}\n\n放行后将执行：${describeSubmitAction(action)}。`,
                  abortSignal,
                );
                if (outcome === "timeout") {
                  return "邮件确认门超时（一直没收到回信），已按取消处理：没有执行提交。请在会话里告诉用户本次提交已取消。";
                }
              }
              const result = await deps.browser.execute({
                tool: "browser_submit",
                action,
                key,
                signal: abortSignal,
              });
              return [
                `已执行提交动作（${describeSubmitAction(action)}）。`,
                "请立刻 snapshot 确认提交结果（成功页 / 报错提示），把结果如实告诉用户；失败就停下说明，不要盲目重试。",
                `返回：${JSON.stringify(result).slice(0, 400)}`,
              ].join("\n");
            },
          }),
        }),
  };
}

export function notifyTools(deps: AgentDeps): ToolSet {
  return {
    notify: tool({
      description:
        "把一段摘要发到用户自己配置的邮箱（设置 → 邮箱配置）。会弹界面审批，用户批准后才会真正发出。",
      inputSchema: z.object({
        summary: z.string().describe("要发送的正文（Markdown）"),
      }),
      execute: async ({ summary }, { abortSignal }) => {
        if (summary.trim() === "") throw new Error("summary 是空的，没有什么可发。");
        return deps.notify.sendNotification(summary, abortSignal);
      },
    }),
    request_confirmation: tool({
      description:
        "发起邮件确认门（用户不在场时的审批通道）：给用户发一封带确认码的邮件并等待回信，返回 \"approved\"（放行）或 \"timeout\"（未放行，立即走取消分支，不要重试、不要换别的方式执行）。任何回信内容都代表同意。只在用户明确说会离开 / 让你稍后再确认时使用。",
      inputSchema: z.object({
        subject: z.string().describe("确认邮件主题：说清楚要让用户确认什么"),
        body: z.string().describe("确认邮件正文：待放行的具体操作与影响"),
      }),
      execute: async ({ subject, body }, { abortSignal }) =>
        deps.notify.requestConfirmation(subject, body, abortSignal),
    }),
  };
}

/**
 * 记忆的**只读面**：主 Agent 与所有子 Agent 共用这一份 `Memory/`。
 *
 * 子 agent 只拿这三个（没有写入口）：AI SDK 的子 agent 没有审批门，让它们改写
 * 跨会话记忆的风险远大于收益。写入只发生在主 Agent，并且只在用户明确要求时。
 */
export function memoryReadTools(deps: AgentDeps): ToolSet {
  const { memory } = deps;
  return {
    memory_read: tool({
      description:
        "读取长期记忆（Memory/Memory.md）的原文。系统提示里已经注入过一份，这里用于确认当前内容或查看别人刚改过的版本。",
      inputSchema: z.object({}),
      execute: () => {
        const text = memory.read();
        return text.trim() === "" ? "（记忆还是空的）" : text;
      },
    }),
    worklog_list: tool({
      description:
        "列出已有工作日志的日期（最新在前）。工作日志在 Memory/worklog/<日期>.md，一天一份，由后台任务生成；需要回顾「上周做了什么」时先列日期，再按日期读。",
      inputSchema: z.object({}),
      execute: () => {
        const days = memory.listWorklogs();
        if (days.length === 0) {
          return "（还没有工作日志。它由后台任务在每天结束时自动生成，也可以让用户在右栏「记忆」页签里手动生成。）";
        }
        return days
          .map((day) => `${day.date}　${day.bytes} 字节　更新于 ${day.updatedAt}`)
          .join("\n");
      },
    }),
    worklog_read: tool({
      description:
        "读某一天的工作日志正文。date 用 worklog_list 给出的 YYYY-MM-DD。",
      inputSchema: z.object({ date: z.string().describe("YYYY-MM-DD") }),
      execute: ({ date }) => {
        const key = date.trim();
        const text = memory.readWorklog(key);
        return text.trim() === "" ? `（${key} 还没有工作日志）` : text;
      },
    }),
  };
}

/**
 * 记忆工具（主 Agent）：只读面 + 唯一的写入口。
 *
 * **写入规则是硬约定**（AGENTS.md）：Agent 不主动沉淀记忆，只有用户明确说
 * 「记住……」时才写 Memory.md。所以 description 就把这条写死，指令里也再提醒一次。
 */
export function memoryTools(deps: AgentDeps): ToolSet {
  const { memory } = deps;
  return {
    ...memoryReadTools(deps),
    memory_write: tool({
      description:
        "整体覆写长期记忆（Memory/Memory.md）。**只在用户明确要求记住某事时调用**，不要主动沉淀、不要顺手记流水账。写入前先 memory_read，把新内容合并进原文后写完整内容。",
      inputSchema: z.object({ content: z.string() }),
      execute: ({ content }) => {
        memory.write(content);
        return "已保存到 Memory/Memory.md，之后的会话会自动带上。";
      },
    }),
  };
}

/**
 * 工作日志生成任务的工具面（后台定时任务派出的子 Agent 专用）。
 *
 * 三个工具，边界都收紧到「这一天」：
 * - system_log_read：只读目标日期的运行日志（logs/<date>/runs.jsonl，已脱敏 + 截断）；
 * - worklog_read_current：看这一天已经写好的内容（重跑时先读，别覆盖）；
 * - worklog_write：写到 Memory/worklog/<date>.md，**日期由 main 注入**，模型改不了文件名。
 *
 * 它没有记忆写入口，也没有别的业务工具：这个任务的交付物只有一份日志文件。
 */
export function worklogTools(memory: MemoryStore, date: string): ToolSet {
  return {
    system_log_read: tool({
      description: `读 ${date} 的运行日志（runs.jsonl）：主 / 子 Agent、工作流、后台任务、单次 AI 调用、浏览器动作的记录，正文已脱敏截断。最新在前，一次返回 120 条。`,
      inputSchema: z.object({
        source: z
          .string()
          .optional()
          .describe("按来源筛选：agent / subagent / workflow / task / digest / browser / crash / app"),
        keyword: z.string().optional().describe("关键词，在整行 JSON 上做大小写不敏感匹配"),
        offset: z.number().optional().describe("跳过多少条，翻页用（返回 hasMore 为 true 时再取）"),
      }),
      execute: ({ source, keyword, offset }) => {
        const sourceFilter = LOG_SOURCES.find((item) => item === source);
        const skip = Math.max(0, Math.round(offset ?? 0));
        const page = queryLogs({
          date,
          // 运行日志跨工作空间统一一份：只整理当前工作空间这一天的事。
          workspace: memory.workspaceId(),
          ...(sourceFilter === undefined ? {} : { source: sourceFilter }),
          ...(keyword === undefined ? {} : { keyword }),
          offset: skip,
          limit: 120,
        });
        if (page.total === 0) return `（${date} 没有可读的运行日志）`;
        return [
          `共 ${page.total} 条，本次返回第 ${skip + 1} 条起的 ${page.entries.length} 条${page.hasMore ? "（还有更多，传 offset 继续）" : ""}：`,
          JSON.stringify(page.entries, null, 1),
        ].join("\n");
      },
    }),
    worklog_read_current: tool({
      description: "读这一天已经写好的工作日志；还没生成时返回空提示（重跑时先读，别覆盖已有内容）。",
      inputSchema: z.object({}),
      execute: () => {
        const text = memory.readWorklog(date);
        return text.trim() === "" ? `（${date} 还没有日志，可以从头写）` : text;
      },
    }),
    worklog_write: tool({
      description: `把整理好的工作日志写入 Memory/worklog/${date}.md（整体覆写这一天）。重跑时先用 worklog_read_current 看现有内容，别丢之前写的部分。`,
      inputSchema: z.object({
        content: z.string().describe('Markdown 全文，第一行形如 "# 工作日志 2026-12-10"'),
      }),
      execute: ({ content }) => {
        const body = content.trim();
        if (body === "") return "内容为空，没有写入。";
        memory.writeWorklog(date, `${body}\n`);
        return `已写入 Memory/worklog/${date}.md（${body.length} 字符）。`;
      },
    }),
  };
}

