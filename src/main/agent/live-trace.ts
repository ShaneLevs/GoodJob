import type { ConversationKey, DispatchTraceEntry } from "@shared/types";

import type { DispatchBoard } from "./dispatch-board";

/**
 * 流式正文的合并窗口。子 agent 的 text-delta 每秒可能几十条，每一条都推一次
 * 完整活动快照（含所有任务与已有记录）既费 IPC 又费渲染；攒 160ms 推一次，
 * 人眼看起来仍然是连续的。
 */
const FLUSH_MS = 160;
/** 单个正文块 / 思考块的显示上限：够读完整交付摘要，又不至于把快照撑爆。 */
const MAX_TEXT_CHARS = 16_000;
/** 工具入参 / 结果的显示上限：完整快照动辄 18K 字符，这里只留线索。 */
const MAX_TOOL_DETAIL_CHARS = 700;
/** 错误信息上限。 */
const MAX_ERROR_CHARS = 1_000;

/**
 * 一个子任务的实时运行记录写入器。
 *
 * 只做「展示」这一件事：把子 agent 的流式正文、思考、工具调用与结果写进派发活动
 * （`DispatchBoard`），界面弹窗读取同一份快照。它不落盘、不进收件箱、不影响
 * 子任务本身的返回值。
 *
 * 调用方必须 `dispose()`（`executeSubagent` 的 finally 里）：否则最后一个
 * 合并窗口的定时器会拖着一次已经没必要的推送。
 */
export interface TaskLiveTrace {
  /** 追加一段模型正文 / 思考（按窗口合并进同一个条目）。 */
  text(kind: "text" | "reasoning", delta: string): void;
  /** 工具开始执行：立即落一条 running 记录（入参截断后附加）。 */
  toolStart(toolCallId: string, toolName: string, input: unknown): void;
  /** 工具执行结束：把对应记录收成 done / failed 并附上结果摘要。 */
  toolEnd(toolCallId: string, toolName: string, output: unknown, error?: unknown): void;
  /** 流内错误：单独留一条红字，方便判断任务停在哪一步。 */
  error(text: string): void;
  /** 一步结束：把当前正文 / 思考块收尾，下一步从新条目开始。 */
  stepEnd(): void;
  /** 立刻把攒着的正文推出去。 */
  flush(): void;
  dispose(): void;
}

class BoardTaskLiveTrace implements TaskLiveTrace {
  private readonly toolEntries = new Map<string, string>();
  private block: { id: string; kind: "text" | "reasoning"; text: string; capped: boolean } | null =
    null;
  private timer: NodeJS.Timeout | null = null;
  private seq = 0;
  private closed = false;

  constructor(
    private readonly board: DispatchBoard,
    private readonly key: ConversationKey,
    private readonly activityId: string,
    private readonly taskId: string,
  ) {}

  text(kind: "text" | "reasoning", delta: string): void {
    if (this.closed || delta === "") return;
    if (this.block === null || this.block.kind !== kind) {
      this.endBlock();
      const id = this.nextId(kind);
      this.block = { id, kind, text: "", capped: false };
      this.push({
        id,
        kind,
        at: now(),
        text: "",
        input: null,
        output: null,
        state: "done",
      });
    }
    if (!this.block.capped) {
      this.block.text += delta;
      if (this.block.text.length > MAX_TEXT_CHARS) {
        this.block.text = `${this.block.text.slice(0, MAX_TEXT_CHARS)}\n…（后续输出过长，实时显示已截断）`;
        this.block.capped = true;
      }
      // 截断后再来的 delta 不必再排一次推送：显示已经是最终形态。
      this.schedule();
    }
  }

  toolStart(toolCallId: string, toolName: string, input: unknown): void {
    if (this.closed) return;
    this.endBlock();
    const id = this.nextId("tool");
    this.toolEntries.set(toolCallId, id);
    this.push({
      id,
      kind: "tool",
      at: now(),
      text: toolName,
      input: summarize(input, MAX_TOOL_DETAIL_CHARS),
      output: null,
      state: "running",
    });
  }

  toolEnd(toolCallId: string, toolName: string, output: unknown, error?: unknown): void {
    if (this.closed) return;
    let id = this.toolEntries.get(toolCallId);
    if (id === undefined) {
      // 没看到 tool-call（例如供应商侧执行）：补一条完整记录，别让结果凭空消失。
      id = this.nextId("tool");
      this.push({
        id,
        kind: "tool",
        at: now(),
        text: toolName,
        input: null,
        output: null,
        state: "running",
      });
    }
    this.toolEntries.delete(toolCallId);
    this.patch(
      id,
      error === undefined
        ? { state: "done", output: summarize(output, MAX_TOOL_DETAIL_CHARS) }
        : { state: "failed", output: summarize(error, MAX_TOOL_DETAIL_CHARS) },
    );
  }

  error(text: string): void {
    if (this.closed) return;
    const trimmed = text.trim();
    if (trimmed === "") return;
    this.endBlock();
    this.push({
      id: this.nextId("error"),
      kind: "error",
      at: now(),
      text: clip(trimmed, MAX_ERROR_CHARS),
      input: null,
      output: null,
      state: "failed",
    });
  }

  stepEnd(): void {
    this.endBlock();
  }

  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.flushBlock();
  }

  dispose(): void {
    this.flush();
    this.closed = true;
  }

  /** 结束当前正文块：下一步的正文 / 工具行按新条目重新起一段。 */
  private endBlock(): void {
    this.flush();
    this.block = null;
  }

  private schedule(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flushBlock();
    }, FLUSH_MS);
  }

  private flushBlock(): void {
    const block = this.block;
    if (block === null) return;
    // 条目可能因超过上限被挤掉：找不到就丢掉这段，下一次 delta 会重新起一条。
    if (!this.patch(block.id, { text: block.text })) this.block = null;
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}-${this.seq}`;
  }

  private push(entry: DispatchTraceEntry): void {
    this.board.pushTrace(this.key, this.activityId, this.taskId, entry);
  }

  private patch(entryId: string, patch: Partial<DispatchTraceEntry>): boolean {
    return this.board.patchTrace(this.key, this.activityId, this.taskId, entryId, patch);
  }
}

export function createTaskLiveTrace(
  board: DispatchBoard | null,
  key: ConversationKey,
  activityId: string,
  taskId: string,
): TaskLiveTrace | null {
  if (board === null) return null;
  return new BoardTaskLiveTrace(board, key, activityId, taskId);
}

function now(): string {
  return new Date().toISOString();
}

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit)}…（已截断）` : text;
}

/** 工具入参 / 结果 / 错误转成一段可读文本：JSON 摊平、图片 base64 换成占位。 */
function summarize(value: unknown, limit: number): string {
  if (value === null || value === undefined) return "";
  let text: string;
  if (typeof value === "string") {
    text = value;
  } else {
    try {
      text = JSON.stringify(value);
    } catch {
      text = String(value);
    }
  }
  text = text.replace(/data:[^"'\s]{0,120};base64,[A-Za-z0-9+/=]{40,}/g, "[内嵌图片]");
  return clip(text, limit);
}
