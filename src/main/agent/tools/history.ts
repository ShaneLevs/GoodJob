import { tool, type ToolSet } from "ai";
import { z } from "zod";

import {
  messageMetaOf,
  type ConversationKey,
  type ConversationThreadSummary,
  type WireMessage,
} from "@shared/types";

import type { AgentDeps } from "../deps";

import { clip, messageText, roleLabel, snippetAround } from "./conversation";

/**
 * 历史对话（工作空间里的其他对话）。
 *
 * 与 `conversation_search` / `conversation_read` 的分工：
 * - 那两件只在**当前对话**里回查「已经被压缩掉」的原文；
 * - 这三件跨对话：列对话 / 读指定对话 / 跨对话搜关键词。
 *
 * 数据直接读 `conversations/<key>.json` 的 `messages`：用户原话、工具入参与结果都在，
 * 不像运行日志那样被截断。对话文件永久保留，不受运行日志 7 天保留期影响。
 *
 * 输出纪律：**一次回执最多 10000 字符**。读 / 搜都从新到旧装入预算，装不下就截断并
 * 告诉模型怎么翻页（read 用 before，search 用更精确的 query 或指定 key）。
 */

const OUTPUT_CHARS = 10_000;
const DEFAULT_LIST_LIMIT = 20;
const MAX_LIST_LIMIT = 50;
const DEFAULT_READ_LIMIT = 6;
const MAX_READ_LIMIT = 12;
const DEFAULT_SEARCH_LIMIT = 8;
const MAX_SEARCH_LIMIT = 20;
/** 单条消息写进工具结果的上限；比当前对话回查略小，给多轮消息留预算。 */
const MESSAGE_OUTPUT_CHARS = 2_500;
/** 同一条对话里最多返回几条命中，避免一条长对话吃光整个预算。 */
const MATCHES_PER_THREAD = 3;

function byUpdatedDesc(
  a: ConversationThreadSummary,
  b: ConversationThreadSummary,
): number {
  return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
}

/** 本地时间显示（存储一律 UTC ISO，只在回执里转一次）。 */
function formatTime(iso: string | null | undefined): string {
  if (iso === null || iso === undefined || iso === "") return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number): string => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function messageTime(message: WireMessage): string {
  const meta = messageMetaOf(message.metadata);
  return formatTime(meta.sentAt ?? meta.endedAt ?? null);
}

/** 一条对话的状态：当前对话 / 运行中 / 工作流 / 归档。 */
function statusOf(
  deps: AgentDeps,
  current: ConversationKey,
  thread: { key: ConversationKey; archivedAt: string | null },
): string {
  const bits: string[] = [];
  if (thread.key === current) bits.push("当前对话");
  if (deps.isConversationRunning(thread.key)) bits.push("运行中");
  const workflow = deps.workflow.statusOf(thread.key);
  if (workflow === "running") bits.push("工作流运行中");
  else if (workflow === "queued") bits.push("工作流排队中");
  if (thread.archivedAt !== null) bits.push("已归档");
  return bits.length === 0 ? "空闲" : bits.join(" / ");
}

function titleOf(thread: { title: string | null }): string {
  return thread.title === null || thread.title.trim() === ""
    ? "（还没发消息）"
    : thread.title.trim();
}

interface PagedText {
  text: string;
  /** 预算装不下被丢掉的部分。 */
  dropped: boolean;
}

/** 按顺序装入预算：超出 10000 字符就停，后面的内容算未返回。 */
function fitBudget(blocks: string[], separator: string): PagedText {
  const kept: string[] = [];
  let used = 0;
  for (const block of blocks) {
    const cost = block.length + (kept.length === 0 ? 0 : separator.length);
    if (kept.length > 0 && used + cost > OUTPUT_CHARS) {
      return { text: kept.join(separator), dropped: true };
    }
    kept.push(block);
    used += cost;
  }
  return { text: kept.join(separator), dropped: false };
}

export function historyTools(deps: AgentDeps, key: ConversationKey): ToolSet {
  return {
    history_list: tool({
      description:
        "列出工作空间里的历史对话（不只是当前这条）：key、标题、消息数、更新时间与状态（当前对话 / 运行中 / 工作流 / 已归档）。用户问「之前那次对话」「以前聊过什么」时先用它拿到 key，再用 history_read 读正文或 history_search 搜关键词。",
      inputSchema: z.object({
        includeArchived: z
          .boolean()
          .optional()
          .describe("是否连已归档的对话一起列（默认 false）"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_LIST_LIMIT)
          .optional()
          .describe(`最多列几条，默认 ${DEFAULT_LIST_LIMIT}，最多 ${MAX_LIST_LIMIT}`),
      }),
      execute: ({ includeArchived, limit }) => {
        const all = [
          ...deps.conversations.list("agent"),
          ...(includeArchived === true ? deps.conversations.listArchived("agent") : []),
        ].sort(byUpdatedDesc);
        if (all.length === 0) {
          return "（还没有其他历史对话。用户在当前对话里的内容不在这里查——它就在上下文里。）";
        }
        const shown = all.slice(0, limit ?? DEFAULT_LIST_LIMIT);
        const lines = shown.map((thread, index) => {
          const archived = thread.archivedAt === null ? "" : "（已归档）";
          return [
            `${index + 1}. ${formatTime(thread.updatedAt)}　${thread.key}${archived}`,
            `   标题：${titleOf(thread)}　消息 ${thread.messageCount} 条　状态：${statusOf(deps, key, thread)}`,
          ].join("\n");
        });
        const page = fitBudget(lines, "\n");
        return [
          `共 ${all.length} 条对话${page.dropped ? `，本次返回最近 ${shown.length} 条（输出过长，已截断）` : ""}：`,
          page.text,
          "读正文用 history_read({ key })，找关键词用 history_search({ query })。",
        ].join("\n\n");
      },
    }),

    history_read: tool({
      description:
        "按时间顺序读某一条历史对话的原文（key 来自 history_list）。省略 before 时从最新一条开始往回读，before 传上一页返回的最小下标用于翻页；一次最多 10000 字符。用户问「那条对话具体说了什么」时用它。",
      inputSchema: z.object({
        key: z.string().min(1).describe("history_list 返回的会话 key"),
        before: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("只读取这个下标之前的消息（翻页用）；省略时从最新一条开始"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_READ_LIMIT)
          .optional()
          .describe(`返回条数，默认 ${DEFAULT_READ_LIMIT}，最多 ${MAX_READ_LIMIT}`),
      }),
      execute: ({ key: target, before, limit }) => {
        const threadKey = target.trim() as ConversationKey;
        const doc = deps.conversations.get(threadKey);
        const total = doc.messages.length;
        if (total === 0) return `（对话 ${threadKey} 还没有消息）`;

        const end = Math.min(total, Math.max(0, before ?? total));
        if (end === 0) return "已经到这条对话最早的消息了。";

        const wanted = limit ?? DEFAULT_READ_LIMIT;
        const start = Math.max(0, end - wanted);
        const blocks: string[] = [];
        let used = 0;
        let first = end;
        for (let index = end - 1; index >= start; index -= 1) {
          const message = doc.messages[index];
          if (message === undefined) continue;
          const text = messageText(message);
          const time = messageTime(message);
          const block = `[#${index}] ${roleLabel(message.role)}${time === "—" ? "" : ` · ${time}`}\n${clip(text === "" ? "（无文本内容）" : text, MESSAGE_OUTPUT_CHARS)}`;
          const cost = block.length + (blocks.length === 0 ? 0 : 2);
          if (blocks.length > 0 && used + cost > OUTPUT_CHARS) break;
          blocks.push(block);
          used += cost;
          first = index;
        }
        blocks.reverse();
        const last = end - 1;
        return [
          `对话「${titleOf(doc)}」（${threadKey}）· 共 ${total} 条消息 · 状态：${statusOf(deps, key, doc)}`,
          `本次返回下标 ${first}–${last}（按时间顺序）：`,
          blocks.join("\n\n---\n\n"),
          first > 0
            ? `还有更早的消息：history_read({ key: ${JSON.stringify(threadKey)}, before: ${first} })`
            : "已经到这条对话最早的消息。",
        ].join("\n\n");
      },
    }),

    history_search: tool({
      description:
        "在工作空间的历史对话里按关键词搜索（默认搜除当前对话外的所有未归档对话，也可以用 key 只搜某一条）。当前对话自己的内容用 conversation_search 回查。多个词用空格分隔表示同时包含；返回命中的对话、消息下标与片段。用户描述不清在聊哪条对话时先用它。一次最多 10000 字符。",
      inputSchema: z.object({
        query: z.string().trim().min(1).describe("关键词；多个词用空格分隔，表示需要同时包含"),
        key: z
          .string()
          .min(1)
          .optional()
          .describe("只搜这一条对话（history_list 返回的 key）；省略时搜除当前对话外的全部未归档对话"),
        includeArchived: z
          .boolean()
          .optional()
          .describe("是否连已归档的对话一起搜（默认 false）"),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_SEARCH_LIMIT)
          .optional()
          .describe(`最多返回几条命中，默认 ${DEFAULT_SEARCH_LIMIT}，最多 ${MAX_SEARCH_LIMIT}`),
      }),
      execute: ({ query, key: only, includeArchived, limit }) => {
        const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
        const threads: ConversationThreadSummary[] =
          only !== undefined
            ? [deps.conversations.threadSummary(only.trim() as ConversationKey)]
            : [
                ...deps.conversations.list("agent"),
                ...(includeArchived === true ? deps.conversations.listArchived("agent") : []),
              ]
                // 当前对话已经在上下文里（压缩段用 conversation_search），不占搜索预算。
                .filter((thread) => thread.key !== key)
                .sort(byUpdatedDesc);

        const max = limit ?? DEFAULT_SEARCH_LIMIT;
        const blocks: string[] = [];
        let truncated = false;

        for (const thread of threads) {
          if (blocks.length >= max) {
            truncated = true;
            break;
          }
          const doc = deps.conversations.get(thread.key);
          let perThread = 0;
          for (let index = doc.messages.length - 1; index >= 0; index -= 1) {
            if (blocks.length >= max) {
              truncated = true;
              break;
            }
            if (perThread >= MATCHES_PER_THREAD) {
              truncated = true;
              break;
            }
            const message = doc.messages[index];
            if (message === undefined) continue;
            const text = messageText(message);
            const lower = text.toLowerCase();
            if (!terms.every((term) => lower.includes(term))) continue;
            const time = messageTime(message);
            blocks.push(
              [
                `### ${titleOf(thread)}（${thread.key}）· 更新 ${formatTime(thread.updatedAt)}`,
                `[#${index}] ${roleLabel(message.role)}${time === "—" ? "" : ` · ${time}`}\n${snippetAround(text, terms)}`,
              ].join("\n"),
            );
            perThread += 1;
          }
        }

        if (blocks.length === 0) {
          return `没有找到包含「${query}」的历史消息。换个关键词，或先用 history_list 看看有哪些对话。`;
        }

        const page = fitBudget(blocks, "\n\n---\n\n");
        return [
          `关键词「${query}」命中 ${blocks.length} 条消息${truncated || page.dropped ? "（还有更多未返回）" : ""}，按对话更新时间从新到旧：`,
          page.text,
          "读完整上下文：history_read({ key, before: 下标 + 1 })；缩小范围可以指定 key 或换更精确的关键词。",
        ].join("\n\n");
      },
    }),
  };
}
