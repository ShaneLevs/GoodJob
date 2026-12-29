import { useCallback, useLayoutEffect, useRef, type RefObject, type UIEvent } from "react";

/**
 * 右栏一次只挂载当前页签：点开详情页签时列表组件会卸载，回来重新挂载，
 * 浏览器的滚动位置跟着 DOM 一起丢了。滚动位置按页签 id 记在这个模块级 Map 里
 * （类似列表筛选放在 App 里，但不需要让 main 感知），挂载后等数据渲染出来再写回。
 */
const scrollTops = new Map<string, number>();

export function useRestoredListScroll(
  panelId: string,
  ready: boolean,
): {
  ref: RefObject<HTMLDivElement | null>;
  onScroll: (event: UIEvent<HTMLDivElement>) => void;
} {
  const ref = useRef<HTMLDivElement | null>(null);

  const onScroll = useCallback(
    (event: UIEvent<HTMLDivElement>): void => {
      scrollTops.set(panelId, event.currentTarget.scrollTop);
    },
    [panelId],
  );

  // 刚挂载时列表还在「正在加载…」，没有高度可滚；等 rows 就绪（ready）后再恢复。
  useLayoutEffect(() => {
    if (!ready) return;
    const node = ref.current;
    const saved = scrollTops.get(panelId) ?? 0;
    if (node === null || saved <= 0) return;
    node.scrollTop = saved;
  }, [panelId, ready]);

  return { ref, onScroll };
}
