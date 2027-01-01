import { useCallback, useState } from "react";

import { ChevronDown, ChevronUp, TriangleAlert } from "lucide-react";

import { TableHead, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/**
 * 三张领域表的公共小件（P2）：内存排序状态 + 可点击列头。
 * 排序约定（计划已拍板）：store 的 list() 只给确定性顺序，
 * 一切业务排序（更新时间 / 匹配度 / 薪资带 / 状态…）在渲染层做。
 */

export type SortDirection = "asc" | "desc";

export interface TableSort<K extends string> {
  sortKey: K;
  direction: SortDirection;
  /** 列头点击：同列切换 asc/desc，换列从 asc 开始。 */
  toggle: (key: K) => void;
}

/**
 * 排序状态按 key 留一份在内存里：右栏切到详情页签会把列表卸载，回来时
 * 排序不应跟着组件重新挂载一起回到默认值。
 */
const savedSorts = new Map<string, { sortKey: string; direction: SortDirection }>();

export function useTableSort<K extends string>(
  defaultKey: K,
  defaultDirection: SortDirection = "desc",
  persistKey?: string,
): TableSort<K> {
  const [state, setState] = useState<{ sortKey: K; direction: SortDirection }>(() => {
    if (persistKey !== undefined) {
      const saved = savedSorts.get(persistKey);
      if (saved !== undefined) return { sortKey: saved.sortKey as K, direction: saved.direction };
    }
    return { sortKey: defaultKey, direction: defaultDirection };
  });

  const toggle = useCallback(
    (key: K) => {
      setState((prev) => {
        const next: { sortKey: K; direction: SortDirection } =
          key === prev.sortKey
            ? { sortKey: prev.sortKey, direction: prev.direction === "asc" ? "desc" : "asc" }
            : { sortKey: key, direction: "asc" };
        if (persistKey !== undefined) savedSorts.set(persistKey, next);
        return next;
      });
    },
    [persistKey],
  );

  return { sortKey: state.sortKey, direction: state.direction, toggle };
}

/** 可排序列头：当前排序列给方向箭头，其余悬停时给淡淡的提示。 */
export function SortableHead<K extends string>({
  label,
  sortKey,
  table,
  className,
}: {
  label: string;
  sortKey: K;
  table: TableSort<K>;
  className?: string;
}) {
  const active = table.sortKey === sortKey;
  return (
    <TableHead className={className}>
      <button
        type="button"
        className={cn(
          "inline-flex items-center gap-0.5 rounded-md text-xs font-medium transition-colors outline-none",
          "focus-visible:ring-[3px] focus-visible:ring-ring/30",
          active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
        )}
        aria-label={`按${label}排序`}
        onClick={() => table.toggle(sortKey)}
      >
        {label}
        {active ? (
          table.direction === "asc" ? (
            <ChevronUp className="size-3" />
          ) : (
            <ChevronDown className="size-3" />
          )
        ) : (
          <ChevronDown className="size-3 opacity-0 transition-opacity group-hover:opacity-40" />
        )}
      </button>
    </TableHead>
  );
}

/**
 * 整行可点：点击 / 回车 / 空格打开详情。
 * 行内还有勾选框、徽标按钮时，它们自己 stopPropagation，键盘事件按 target 判定。
 */
export function ClickableRow({
  onOpen,
  className,
  children,
  ...props
}: React.ComponentProps<typeof TableRow> & { onOpen: () => void }) {
  return (
    <TableRow
      {...props}
      tabIndex={0}
      className={cn(
        "cursor-pointer outline-none focus-visible:bg-muted/50 focus-visible:ring-[3px] focus-visible:ring-ring/30 focus-visible:ring-inset",
        className,
      )}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        onOpen();
      }}
    >
      {children}
    </TableRow>
  );
}

/** 中文字符串排序（薪资带 / 名称这类自由文本列用它即可）。 */
export function cmpText(a: string, b: string): number {
  return a.localeCompare(b, "zh-Hans-CN");
}

/** 数值列排序：null（未评估 / 未填写）永远排最后，不随方向翻转。 */
export function cmpNumber(a: number | null, b: number | null, direction: SortDirection): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return direction === "asc" ? a - b : b - a;
}

/** ISO 时间列排序：空值最后；direction 已在内部处理。 */
export function cmpTime(a: string | null, b: string | null, direction: SortDirection): number {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const result = a.localeCompare(b);
  return direction === "asc" ? result : -result;
}

/**
 * 「当前状态」列的可分组着色（看板预留）：按阶段在流水线里的序号取色。
 * 固定的 class 列表，Tailwind 才能静态收集；超过 8 个阶段循环使用。
 */
const STAGE_DOT_CLASSES = [
  "bg-sky-500",
  "bg-violet-500",
  "bg-teal-500",
  "bg-amber-500",
  "bg-rose-500",
  "bg-indigo-500",
  "bg-emerald-500",
  "bg-orange-500",
] as const;

export function stageDotClass(stageIndex: number): string {
  if (stageIndex < 0) return "bg-muted-foreground/40";
  return STAGE_DOT_CLASSES[stageIndex % STAGE_DOT_CLASSES.length] ?? "bg-muted-foreground/40";
}

/** 终态标记（Offer / 未通过等 final 阶段）：小三角 + 「终态」文字，比单发一个符号好认。 */
export function FinalStageTag() {
  return (
    <span
      className="inline-flex items-center gap-0.5 text-[10px] text-warning"
      title="终态：到达后不再顺流推进"
    >
      <TriangleAlert className="size-3" />
      终态
    </span>
  );
}
