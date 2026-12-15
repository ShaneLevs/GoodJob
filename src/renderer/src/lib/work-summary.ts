import { formatWorkDuration } from "./format";

/** groups 里参与计数的块：正文块不计数，trace 块统计其中的 part 类型。 */
export interface WorkSummaryGroup {
  kind: string;
  parts?: ReadonlyArray<{ type: string }>;
}

export interface WorkLoad {
  /** 本轮所有 `tool-*` part 的个数（同一种工具调两次算 2）。 */
  toolCount: number;
  /** 本轮所有 `reasoning` part 的个数。 */
  reasoningCount: number;
}

/** 从折叠块的 groups 统计工作量；steering-message（子任务回执）不进计数。 */
export function countWorkLoad(groups: readonly WorkSummaryGroup[]): WorkLoad {
  let toolCount = 0;
  let reasoningCount = 0;
  for (const group of groups) {
    if (group.kind !== "trace" || group.parts === undefined) continue;
    for (const part of group.parts) {
      if (part.type.startsWith("tool-")) toolCount += 1;
      else if (part.type === "reasoning") reasoningCount += 1;
    }
  }
  return { toolCount, reasoningCount };
}

/**
 * 「工作过程」折叠块的标题：工作量摘要 + 用时。
 * 例如「调用了 4 个工具 · 思考了 2 次 · 用时 1 分 20 秒」。
 *
 * 某类计数为 0 就省略那一段；工具和思考都是 0 时退回「工作过程」（有用时就拼上
 * 用时），不显示「调用了 0 个工具」这种空话。`pending` 的「等待批准」由调用方优先处理。
 */
export function workTraceTitle(
  groups: readonly WorkSummaryGroup[],
  elapsedMs: number | null,
): string {
  const { toolCount, reasoningCount } = countWorkLoad(groups);
  const duration = elapsedMs === null ? null : formatWorkDuration(elapsedMs);
  if (toolCount === 0 && reasoningCount === 0) {
    return duration === null ? "工作过程" : `工作过程 · 用时 ${duration}`;
  }
  const parts: string[] = [];
  if (toolCount > 0) parts.push(`调用了 ${toolCount} 个工具`);
  if (reasoningCount > 0) parts.push(`思考了 ${reasoningCount} 次`);
  if (duration !== null) parts.push(`用时 ${duration}`);
  return parts.join(" · ");
}
