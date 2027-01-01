import { tool, type ToolSet } from "ai";
import { z } from "zod";

import {
  describeLocalPath,
  listLocalDirectory,
  LOCAL_READ_MAX_CHARS,
  readLocalFile,
} from "../../services/local-files";

/**
 * 本机文件只读工具（主 Agent 独享）：`local_file_list` / `local_file_read`。
 *
 * 为什么只给主 Agent：这两个工具挂 `toolApproval`（每次强制 user-approval）。
 * AI SDK 的子 Agent 没有 `toolApproval`，放进去会绕过审批门（AGENTS.md 硬约束 7/9）。
 *
 * 为什么需要：Skill 脚本产出的文件可以写在任意位置（/tmp、脚本工作目录、用户目录…），
 * Agent 需要只读的方式读回来，而不是用 `ego_run` 的 `node:fs` 绕浏览器边界。
 */
export function localFileTools(): ToolSet {
  return {
    local_file_list: tool({
      description:
        "列出本机某个目录里的文件（只读，不会修改任何文件）。" +
        "path 传绝对路径（支持 ~/ 开头）；返回目录真实路径与 entries（name / kind / size / modifiedAt）。" +
        "用来查找 Skill 脚本产出的文件（不管脚本写到 /tmp、脚本工作目录还是别处）。" +
        "每次调用都会弹审批卡片，用户批准后才会读取目录。",
      inputSchema: z.object({
        path: z.string().min(1).describe("要列出的目录绝对路径（支持 ~/ 开头）"),
      }),
      execute: ({ path }) => listLocalDirectory(path),
    }),
    local_file_read: tool({
      description:
        "只读读取本机任意文件的文本内容：JSON / Markdown / CSV / 纯文本 / 代码按文本读，PDF / Word / PowerPoint / Excel 自动抽成纯文本；图片与二进制文件返回说明。只读，不能写 / 改 / 删文件。" +
        "path 传绝对路径（支持 ~/ 开头）；大文件用 offset（字符偏移，从 0 开始）与 maxChars（默认 20000，最大 " +
        `${LOCAL_READ_MAX_CHARS}) 分段读，返回 totalChars / truncated / nextOffset。` +
        "Skill 脚本产出的文件（不管放在哪）都用它读回；每次调用都会弹审批卡片，用户批准后才会读取文件内容。",
      inputSchema: z.object({
        path: z.string().min(1).describe("要读取的文件绝对路径（支持 ~/ 开头）"),
        offset: z.number().int().min(0).optional().describe("从第几个字符开始读（默认 0），大文件翻页用"),
        maxChars: z
          .number()
          .int()
          .min(1)
          .max(LOCAL_READ_MAX_CHARS)
          .optional()
          .describe(`最多返回多少字符（默认 20000，最大 ${LOCAL_READ_MAX_CHARS}）`),
      }),
      execute: ({ path, offset, maxChars }) =>
        readLocalFile(path, {
          ...(offset === undefined ? {} : { offset }),
          ...(maxChars === undefined ? {} : { maxChars }),
        }),
    }),
  };
}

/**
 * 本机文件读取的审批规则：永远要求 `user-approval`（每次弹出、不提供永久允许），
 * 并且位于「自动通过所有请求」开关之前——读任意本机文件可能把敏感内容带进模型上下文，
 * 每次都要用户看路径并亲自确认。`runtime.toolApproval` 调这里拿 reason。
 */
export function localFileApproval(
  toolName: string,
  rawInput: unknown,
): { type: "user-approval"; reason: string } | undefined {
  if (toolName !== "local_file_read" && toolName !== "local_file_list") return undefined;
  const input = (typeof rawInput === "object" && rawInput !== null ? rawInput : {}) as {
    path?: unknown;
  };
  const rawPath = typeof input.path === "string" ? input.path.trim() : "";
  const shown = rawPath === "" ? "（未指定路径）" : describeLocalPath(rawPath);
  if (toolName === "local_file_list") {
    return { type: "user-approval", reason: `即将查看本机目录：${shown}（只读）` };
  }
  return { type: "user-approval", reason: `即将读取本机文件：${shown}（只读）` };
}
