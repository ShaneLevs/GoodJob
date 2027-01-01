import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import {
  Briefcase,
  Building2,
  FileText,
  PanelRightOpen,
  Plus,
  Workflow as WorkflowIcon,
  X,
} from "lucide-react";

import type {
  ConversationKey,
  PanelFilterUpdate,
  PanelFilters,
  PanelRef,
  WorkspaceUiState,
} from "@shared/types";
import {
  DEFAULT_PANEL_WIDTH,
  MAX_PANEL_WIDTH,
  MIN_PANEL_WIDTH,
  defaultJobsPanelFilter,
} from "@shared/types";

import { SubagentLiveDialog } from "@/components/chat/SubagentLiveDialog";
import { useDispatchBoard } from "@/components/chat/use-dispatch-board";
import { CompaniesPanel, CompanyPanel } from "@/components/modules/companies/CompaniesPanel";
import { JobPanel, type PanelHostActions } from "@/components/modules/jobs/JobPanel";
import { JobsPanel } from "@/components/modules/jobs/JobsPanel";
import { useWorkflow } from "@/components/modules/orchestrator/use-workflow";
import { WorkflowPanel } from "@/components/modules/orchestrator/WorkflowPanel";
import { ResumePanel } from "@/components/modules/resume/ResumePanel";
import { Button } from "@/components/ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

const PANEL_LABELS: Record<PanelRef["kind"], string> = {
  resume: "简历",
  jobs: "岗位",
  job: "岗位",
  companies: "公司",
  company: "公司",
  workflow: "任务流",
};

const PANEL_ICONS: Record<PanelRef["kind"], typeof FileText> = {
  resume: FileText,
  jobs: Briefcase,
  job: Briefcase,
  companies: Building2,
  company: Building2,
  workflow: WorkflowIcon,
};

/** 指针移动超过这个距离才算拖动页签；轻微抖动仍然按点击切页签处理。 */
const TAB_DRAG_THRESHOLD = 4;
/** 其它页签让位时的补间时长与缓动（FLIP）。 */
const TAB_FLIP_DURATION = 220;
const TAB_REORDER_EASING = "cubic-bezier(0.2, 0.8, 0.2, 1)";
/** 松手 / 取消后被拖动的页签落回槽位的补间。 */
const TAB_SETTLE_DURATION = 240;
const TAB_SETTLE_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
/** 拖到页签条左右边缘时的自动横滚。 */
const TAB_SCROLL_EDGE = 28;

interface TabDragSession {
  panel: PanelRef;
  pointerId: number;
  startX: number;
  startY: number;
  /** 最近一次指针的 clientX，重排 / 自动横滚后据此重新摆正被拖动的页签。 */
  pointerX: number;
  /** 按下时指针离页签左边缘的距离，拖动时保持这个抓取点不跳。 */
  grabOffset: number;
  width: number;
  started: boolean;
  originalOrder: PanelRef[];
  /** 拖动开始那一刻每个页签的中心（相对滚动内容）：换位判定只认它，避免来回抖动。 */
  centers: Map<string, number>;
  previousCursor: string;
  previousUserSelect: string;
}

function samePanelOrder(a: readonly PanelRef[], b: readonly PanelRef[]): boolean {
  return a.length === b.length && a.every((panel, index) => panel.id === b[index]?.id);
}

function prefersReducedTabMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * 右栏数据面板（P8）。
 *
 * 三个约束写在结构里：
 * 1. **页签状态归 main**（`ui.json`）：这里只是它的编辑器，任何变更都整份交回。
 * 2. **对话与面板解耦**：面板切换只换这一块的内容，App 里的对话卡不动；
 *    `⤢` 放大时对话用 `invisible` 藏着（不卸载），流式与滚动锚定都不丢。
 * 3. **Agent 开面板会切过去**：`panel_open` 打开并激活页签，只在真的换页签时闪一次；
 *    列表筛选由 App 持有，切页签 / 收起右栏都不丢。
 */
export function PanelDock({
  state,
  onChange,
  host,
  filters,
  onFilterChange,
  pulse,
  narrow = false,
  /* 当前主对话的 key：任务流页签据此订阅工作流。 */
  conversationKey,
  interviewRequest = null,
  onInterviewRequestConsumed,
}: {
  state: WorkspaceUiState;
  onChange: (next: WorkspaceUiState) => void;
  /** 面板内部的钩子；`onCloseSelf` / `onOpenCompany` 由这里按当前页签补上，父级不用关心。 */
  host: Omit<PanelHostActions, "onCloseSelf" | "onOpenCompany">;
  /** 岗位 / 公司列表的筛选条件（App 持有，切页签不丢）。 */
  filters: PanelFilters;
  onFilterChange: (update: PanelFilterUpdate) => void;
  /** Agent 刚点亮的页签：闪一次，不重复闪。 */
  pulse: { id: string; token: number } | null;
  /** 窄窗浮层抽屉形态：没有可拖的宽度，拖宽手柄不渲染。 */
  narrow?: boolean;
  /** 主 Agent 页当前选中的对话 key；null 表示还没加载出来。 */
  conversationKey: ConversationKey | null;
  /** 待办「前往面试」的一次性请求：切到对应岗位面板后自动打开模拟面试弹窗。 */
  interviewRequest?: { jobId: string; token: number } | null;
  onInterviewRequestConsumed?: (token: number) => void;
}) {
  /** 刚被 Agent 亮出来的页签：闪一下边框让用户看见（是否切过去由 App 的 panel:open 决定）。 */
  const [pulseId, setPulseId] = useState<string | null>(null);
  const pulseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Agent 刚打开的页签 id：页签条横向溢出时把它滚进可见。 */
  const [revealId, setRevealId] = useState<string | null>(null);
  const tabRefs = useRef(new Map<string, HTMLDivElement>());
  /** 页签条横向溢出时的端点阴影：滚到头的那一侧就不显示。 */
  const [tabOverflow, setTabOverflow] = useState({ start: false, end: false });
  const stripRef = useRef<HTMLDivElement | null>(null);
  const stripContentRef = useRef<HTMLDivElement | null>(null);
  /** 面板实际渲染宽度：比例模式（60%）下也要给拖拽手柄一个真实起点。 */
  const sectionRef = useRef<HTMLElement | null>(null);
  const [actualWidth, setActualWidth] = useState(state.panelWidth);

  // —— 页签拖动排序（浏览器标签页式）——
  const stateRef = useRef(state);
  stateRef.current = state;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const dragRef = useRef<TabDragSession | null>(null);
  /** 拖动中页签顺序的权威副本：实时提交给 App，也供每次越过页签时比较。 */
  const orderRef = useRef<PanelRef[]>(state.panels);
  if (dragRef.current === null) orderRef.current = state.panels;
  const [draggingId, setDraggingId] = useState<string | null>(null);
  /** 重排前其它页签的视觉左边缘（相对滚动内容），交给 layout effect 做 FLIP。 */
  const flipFromRef = useRef<Map<string, number> | null>(null);
  /** 松手 / 取消后等待落位动画的那一次拖动。 */
  const settleRef = useRef<TabDragSession | null>(null);
  const suppressTabClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(
    () => () => {
      dragCleanupRef.current?.();
    },
    [],
  );

  const positionDraggedTab = (session: TabDragSession): void => {
    const content = stripContentRef.current;
    const el = tabRefs.current.get(session.panel.id);
    if (content === null || el === undefined) return;
    const contentRect = content.getBoundingClientRect();
    const visualLeft = session.pointerX - contentRect.left - session.grabOffset;
    el.style.transform = `translate3d(${visualLeft - el.offsetLeft}px, 0, 0)`;
  };

  const captureFlipLefts = (
    content: HTMLElement | null,
    order: readonly PanelRef[],
    excludeId?: string,
  ): void => {
    if (content === null) return;
    const contentRect = content.getBoundingClientRect();
    const lefts = new Map<string, number>();
    for (const panel of order) {
      if (panel.id === excludeId) continue;
      const el = tabRefs.current.get(panel.id);
      if (el === undefined) continue;
      lefts.set(panel.id, el.getBoundingClientRect().left - contentRect.left);
    }
    flipFromRef.current = lefts;
  };

  /** 按指针位置保持被拖页签贴在指针下，并决定它应该插到第几位。 */
  const evaluateTabDrag = (session: TabDragSession): void => {
    const content = stripContentRef.current;
    if (content === null) return;
    positionDraggedTab(session);
    const contentRect = content.getBoundingClientRect();
    const visualLeft = session.pointerX - contentRect.left - session.grabOffset;
    const center = visualLeft + session.width / 2;
    const without = session.originalOrder.filter((panel) => panel.id !== session.panel.id);
    let insert = 0;
    for (const other of without) {
      const otherCenter = session.centers.get(other.id);
      if (otherCenter !== undefined && center > otherCenter) insert += 1;
    }
    const next = [...without];
    next.splice(insert, 0, session.panel);
    if (samePanelOrder(next, orderRef.current)) return;
    captureFlipLefts(content, orderRef.current, session.panel.id);
    orderRef.current = next;
    onChangeRef.current({ ...stateRef.current, panels: next });
  };

  /**
   * 每次重排后：其它页签从旧视觉位置滑到新槽位（FLIP）；被拖动的页签继续贴在
   * 指针下面；松手后它自己带着缓动落回槽位。用 offsetLeft 读布局位置，不受
   * 正在跑的 transform 动画干扰；视觉位置用内容坐标系，页签条横滚时也跟着走。
   */
  useLayoutEffect(() => {
    const content = stripContentRef.current;
    if (content === null) return;

    const prevLefts = flipFromRef.current;
    if (prevLefts !== null) {
      flipFromRef.current = null;
      const reduce = prefersReducedTabMotion();
      for (const [id, oldLeft] of prevLefts) {
        const el = tabRefs.current.get(id);
        if (el === undefined) continue;
        for (const anim of el.getAnimations()) anim.cancel();
        if (reduce || id === dragRef.current?.panel.id) continue;
        const newLeft = el.offsetLeft;
        const delta = oldLeft - newLeft;
        if (Math.abs(delta) <= 0.5) continue;
        el.animate(
          [
            { transform: `translate3d(${delta}px, 0, 0)` },
            { transform: "translate3d(0, 0, 0)" },
          ],
          { duration: TAB_FLIP_DURATION, easing: TAB_REORDER_EASING },
        );
      }
    }

    const active = dragRef.current;
    if (active !== null && active.started) {
      positionDraggedTab(active);
    }

    const settle = settleRef.current;
    if (settle !== null) {
      settleRef.current = null;
      const el = tabRefs.current.get(settle.panel.id);
      if (el !== undefined) {
        for (const anim of el.getAnimations()) anim.cancel();
        const contentRect = content.getBoundingClientRect();
        const oldVisualLeft = settle.pointerX - contentRect.left - settle.grabOffset;
        const delta = oldVisualLeft - el.offsetLeft;
        el.style.transform = "";
        if (!prefersReducedTabMotion() && Math.abs(delta) > 0.5) {
          el.style.zIndex = "20";
          const anim = el.animate(
            [
              { transform: `translate3d(${delta}px, 0, 0)` },
              { transform: "translate3d(0, 0, 0)" },
            ],
            { duration: TAB_SETTLE_DURATION, easing: TAB_SETTLE_EASING },
          );
          void anim.finished
            .catch(() => undefined)
            .then(() => {
              if (dragRef.current?.panel.id === settle.panel.id) return;
              el.style.zIndex = "";
              if (dragRef.current === null) el.style.transform = "";
            });
        } else {
          el.style.zIndex = "";
        }
      }
    }
  });

  const handleTabPointerDown = (
    event: ReactPointerEvent<HTMLDivElement>,
    panel: PanelRef,
  ): void => {
    if (event.button !== 0 || !event.isPrimary) return;
    if (dragRef.current !== null) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("[data-tab-close]")) return;
    const content = stripContentRef.current;
    const el = tabRefs.current.get(panel.id);
    if (content === null || el === undefined) return;

    const rect = el.getBoundingClientRect();
    const session: TabDragSession = {
      panel,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      pointerX: event.clientX,
      grabOffset: event.clientX - rect.left,
      width: rect.width,
      started: false,
      originalOrder: [...orderRef.current],
      centers: new Map(),
      previousCursor: document.body.style.cursor,
      previousUserSelect: document.body.style.userSelect,
    };
    dragRef.current = session;
    let rafId = 0;

    function cleanupListeners(): void {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("keydown", onKeyDown);
      if (rafId !== 0) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    }

    function finishDrag(cancelled: boolean): void {
      cleanupListeners();
      dragCleanupRef.current = null;
      if (session.started) {
        document.body.style.cursor = session.previousCursor;
        document.body.style.userSelect = session.previousUserSelect;
      }
      dragRef.current = null;
      setDraggingId(null);
      if (!session.started) return;
      suppressTabClickRef.current = true;
      window.setTimeout(() => {
        suppressTabClickRef.current = false;
      }, 0);
      if (cancelled) {
        const current = orderRef.current;
        const restored = [...session.originalOrder];
        if (!samePanelOrder(current, restored)) {
          captureFlipLefts(stripContentRef.current, current, session.panel.id);
          orderRef.current = restored;
          onChangeRef.current({ ...stateRef.current, panels: restored });
        }
      }
      settleRef.current = session;
    }

    function scrollTick(): void {
      rafId = 0;
      if (dragRef.current !== session) return;
      const strip = stripRef.current;
      if (strip !== null) {
        const max = strip.scrollWidth - strip.clientWidth;
        if (max > 1) {
          const rect = strip.getBoundingClientRect();
          let step = 0;
          if (session.pointerX < rect.left + TAB_SCROLL_EDGE && strip.scrollLeft > 0) {
            const ratio = Math.min(
              1,
              (rect.left + TAB_SCROLL_EDGE - session.pointerX) / TAB_SCROLL_EDGE,
            );
            step = -Math.ceil(4 + 14 * ratio);
          } else if (
            session.pointerX > rect.right - TAB_SCROLL_EDGE &&
            strip.scrollLeft < max
          ) {
            const ratio = Math.min(
              1,
              (session.pointerX - (rect.right - TAB_SCROLL_EDGE)) / TAB_SCROLL_EDGE,
            );
            step = Math.ceil(4 + 14 * ratio);
          }
          if (step !== 0) {
            const before = strip.scrollLeft;
            strip.scrollLeft = Math.max(0, Math.min(max, before + step));
            if (strip.scrollLeft !== before) evaluateTabDrag(session);
          }
        }
      }
      rafId = window.requestAnimationFrame(scrollTick);
    }

    function onMove(ev: PointerEvent): void {
      if (ev.pointerId !== session.pointerId) return;
      session.pointerX = ev.clientX;
      if (!session.started) {
        const dx = ev.clientX - session.startX;
        const dy = ev.clientY - session.startY;
        if (Math.hypot(dx, dy) < TAB_DRAG_THRESHOLD) return;
        for (const item of session.originalOrder) {
          const tabEl = tabRefs.current.get(item.id);
          if (tabEl !== undefined) {
            session.centers.set(item.id, tabEl.offsetLeft + tabEl.offsetWidth / 2);
          }
        }
        session.started = true;
        setDraggingId(session.panel.id);
        document.body.style.cursor = "grabbing";
        document.body.style.userSelect = "none";
        const dragged = tabRefs.current.get(session.panel.id);
        if (dragged !== undefined) {
          for (const anim of dragged.getAnimations()) anim.cancel();
        }
        rafId = window.requestAnimationFrame(scrollTick);
      }
      if (ev.cancelable) ev.preventDefault();
      evaluateTabDrag(session);
    }

    function onUp(ev: PointerEvent): void {
      if (ev.pointerId !== session.pointerId) return;
      session.pointerX = ev.clientX;
      if (session.started) evaluateTabDrag(session);
      finishDrag(false);
    }

    function onCancel(ev: PointerEvent): void {
      if (ev.pointerId !== session.pointerId) return;
      finishDrag(true);
    }

    function onKeyDown(ev: KeyboardEvent): void {
      if (ev.key !== "Escape" || !session.started) return;
      ev.preventDefault();
      finishDrag(true);
    }

    dragCleanupRef.current = () => {
      cleanupListeners();
      if (session.started) {
        document.body.style.cursor = session.previousCursor;
        document.body.style.userSelect = session.previousUserSelect;
      }
      dragRef.current = null;
    };
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("keydown", onKeyDown);
  };

  const handleTabClick = (event: ReactMouseEvent<HTMLButtonElement>, panel: PanelRef): void => {
    if (suppressTabClickRef.current) {
      suppressTabClickRef.current = false;
      event.preventDefault();
      return;
    }
    onChangeRef.current({ ...stateRef.current, activePanelId: panel.id });
  };

  useEffect(() => {
    const node = sectionRef.current;
    if (node === null) return;
    const update = (): void => setActualWidth(Math.round(node.getBoundingClientRect().width));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // 阴影取自滚动位置 + 内容宽度（标题异步加载会改宽度，所以要观测内容）。
  useEffect(() => {
    const strip = stripRef.current;
    const content = stripContentRef.current;
    if (strip === null || content === null) return;
    const update = (): void => {
      const max = strip.scrollWidth - strip.clientWidth;
      const start = strip.scrollLeft > 1;
      const end = max - strip.scrollLeft > 1;
      setTabOverflow((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
    };
    update();
    strip.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(strip);
    observer.observe(content);
    return () => {
      strip.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, []);

  // 鼠标竖滚等效于页签条横滚；真正横向滚动与捏合缩放不拦。
  useEffect(() => {
    const strip = stripRef.current;
    if (strip === null) return;
    const onWheel = (event: WheelEvent): void => {
      if (event.ctrlKey) return;
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      if (strip.scrollWidth <= strip.clientWidth + 1) return;
      strip.scrollLeft += event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      event.preventDefault();
    };
    strip.addEventListener("wheel", onWheel, { passive: false });
    return () => strip.removeEventListener("wheel", onWheel);
  }, []);

  const flash = useCallback((id: string): void => {
    setPulseId(id);
    setRevealId(id);
    if (pulseTimer.current !== null) clearTimeout(pulseTimer.current);
    pulseTimer.current = setTimeout(() => {
      setPulseId(null);
      setRevealId(null);
    }, 1600);
  }, []);

  // 滚入可见：只滚页签条（横向），不碰对话区与消息滚动。
  useEffect(() => {
    if (revealId === null) return;
    tabRefs.current
      .get(revealId)
      ?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "smooth" });
  }, [revealId]);

  useEffect(
    () => () => {
      if (pulseTimer.current !== null) clearTimeout(pulseTimer.current);
    },
    [],
  );

  /** 打开（或高亮）一个页签；已存在时只切过去。 */
  const openPanel = useCallback(
    (panel: PanelRef): void => {
      const existing = state.panels.some((item) => item.id === panel.id);
      onChange({
        ...state,
        panelOpen: true,
        panels: existing ? state.panels : [...state.panels, panel],
        activePanelId: panel.id,
        // 用户从「+」里主动挑的：退出放大模式，回到三栏。
        panelExpanded: false,
      });
    },
    [onChange, state],
  );

  const closePanel = useCallback(
    (id: string): void => {
      const index = state.panels.findIndex((item) => item.id === id);
      const rest = state.panels.filter((item) => item.id !== id);
      // 关掉当前页签时回到上一个（左边那个）；左边没有了才用右边那个。
      const neighbor = index > 0 ? state.panels[index - 1] : state.panels[index + 1];
      onChange({
        ...state,
        panels: rest,
        activePanelId:
          state.activePanelId === id ? (neighbor?.id ?? null) : state.activePanelId,
      });
    },
    [onChange, state],
  );

  /** 只留这一个页签（右键菜单）。 */
  const closeOtherPanels = useCallback(
    (id: string): void => {
      const keep = state.panels.find((item) => item.id === id);
      if (keep === undefined) return;
      onChange({ ...state, panels: [keep], activePanelId: keep.id });
    },
    [onChange, state],
  );

  /** 清空页签条（右键菜单）；右栏本身不关，留空态提示。 */
  const closeAllPanels = useCallback((): void => {
    if (state.panels.length === 0) return;
    onChange({ ...state, panels: [], activePanelId: null });
  }, [onChange, state]);

  // —— Agent 点亮页签：只在令牌变化时闪一次（App 决定哪个事件值得强调） ——
  const lastPulseToken = useRef(0);
  useEffect(() => {
    if (pulse === null || pulse.token === lastPulseToken.current) return;
    lastPulseToken.current = pulse.token;
    flash(pulse.id);
  }, [pulse, flash]);

  const active = state.panels.find((item) => item.id === state.activePanelId) ?? null;

  // 任务流页签：按当前对话订阅；没有对话 / 没有工作流时给空态。
  const workflow = useWorkflow(conversationKey);

  // 子 Agent 实时运行弹窗（任务流页签里点节点 / 详情卡进来）：记录只在派发活动表里，
  // 与落盘的 WorkflowState 同 id 对上；活动退场后弹窗自己保留最后一份快照。
  const dispatchActivities = useDispatchBoard(conversationKey ?? undefined)?.activities ?? [];
  const [liveFocus, setLiveFocus] = useState<{ activityId: string; taskId: string | null } | null>(
    null,
  );
  const liveActivity =
    dispatchActivities.find((activity) => activity.id === liveFocus?.activityId) ?? null;
  const liveWorkflowActivityId =
    workflow === null
      ? null
      : (dispatchActivities.find((activity) => activity.id === workflow.id)?.id ?? null);
  const abortDispatchTask = useCallback(
    (activityId: string, taskId: string): void => {
      if (conversationKey === null) return;
      window.goodjob.dispatch.abort({ key: conversationKey, activityId, taskId });
    },
    [conversationKey],
  );

  const panelHost: PanelHostActions = {
    ...host,
    onOpenCompany: (companyId) => {
      openPanel({ id: `company:${companyId}`, kind: "company", targetId: companyId });
    },
    onCloseSelf: () => {
      if (state.activePanelId !== null) closePanel(state.activePanelId);
    },
  };

  const content =
    active === null ? (
      <EmptyDock onPick={openPanel} />
    ) : active.kind === "resume" ? (
      <ResumePanel host={host} />
    ) : active.kind === "jobs" ? (
      <JobsPanel
        filter={filters.jobs}
        onFilterChange={(filter) => onFilterChange({ kind: "jobs", filter })}
        onOpenJob={(jobId) => openPanel({ id: `job:${jobId}`, kind: "job", targetId: jobId })}
        onOpenCompany={panelHost.onOpenCompany}
      />
    ) : active.kind === "job" && active.targetId !== undefined ? (
      <JobPanel
        jobId={active.targetId}
        host={panelHost}
        interviewRequest={interviewRequest}
        onInterviewRequestConsumed={onInterviewRequestConsumed}
      />
    ) : active.kind === "companies" ? (
      <CompaniesPanel
        filter={filters.companies}
        onFilterChange={(filter) => onFilterChange({ kind: "companies", filter })}
        onOpenCompany={(companyId) =>
          openPanel({ id: `company:${companyId}`, kind: "company", targetId: companyId })
        }
      />
    ) : active.kind === "company" && active.targetId !== undefined ? (
      <CompanyPanel
        companyId={active.targetId}
        onCloseSelf={panelHost.onCloseSelf}
        onOpenJobs={(companyName) => {
          // 跳到岗位列表：搜索框里填公司名，其余筛选复位，避免旧筛选把这家公司的岗位藏掉。
          onFilterChange({
            kind: "jobs",
            filter: { ...defaultJobsPanelFilter(), query: companyName },
          });
          openPanel({ id: "jobs", kind: "jobs" });
        }}
      />
    ) : active.kind === "workflow" ? (
      <WorkflowPanel
        workflow={workflow}
        liveActivityId={liveWorkflowActivityId}
        onOpenLive={(activityId, taskId) =>
          setLiveFocus({ activityId, taskId: taskId ?? null })
        }
      />
    ) : (
      <EmptyDock onPick={openPanel} />
    );

  return (
    <>
    <div className="flex h-full min-h-0 items-stretch">
      {/* 拖宽的手柄：不可见，但仍占 4px 的拖拽热区。放大时面板本来就占满整块，
          没有可拖的宽度；窄窗浮层抽屉同理。 */}
      {!state.panelExpanded && !narrow && (
        <ResizeGrip
          width={actualWidth}
          onWidth={(panelWidth) =>
            onChange({ ...state, panelWidth, panelWidthAuto: false })
          }
          onReset={() =>
            onChange({
              ...state,
              panelWidth: DEFAULT_PANEL_WIDTH,
              panelWidthAuto: true,
            })
          }
        />
      )}

      <section
        ref={sectionRef}
        className="flex h-full min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-card shadow-sm"
        aria-label="数据面板"
      >
        {/*
          页签条本身**不是**卡片头：它是这块区域的导航，item 选中态用 foreground
          透明度（bg-accent 在 shell 上不可见，这里是 card 上，沿用同一套语言）。
        */}
        <div className="flex h-11 shrink-0 items-center gap-1 border-b border-border/60 px-2">
          {/* 滚动容器 + 两侧渐隐阴影：溢出提示跟着滚动位置走，滚到头就消失。 */}
          <div className="relative flex min-w-0 flex-1 items-center">
            <div
              ref={stripRef}
              // 上下多留 6px 的裁切余量：被拖起的页签会轻微放大并带阴影，
              // 不在页签条里被削掉。负外边距让它在 44px 高的栏里仍居中。
              className="flex min-w-0 flex-1 items-center overflow-x-auto py-1.5 -my-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              <div ref={stripContentRef} className="relative flex items-center gap-1">
                {state.panels.map((panel) => {
                  const isActive = panel.id === state.activePanelId;
                  const isDragging = draggingId === panel.id;
                  const Icon = PANEL_ICONS[panel.kind];
                  return (
                    <ContextMenu key={panel.id}>
                      <ContextMenuTrigger asChild>
                        <div
                          data-tab-id={panel.id}
                          data-dragging={isDragging || undefined}
                          ref={(node) => {
                            if (node === null) tabRefs.current.delete(panel.id);
                            else tabRefs.current.set(panel.id, node);
                          }}
                          className={cn(
                            "group/tab relative shrink-0 cursor-grab rounded-lg active:cursor-grabbing",
                            isDragging && "z-10",
                          )}
                          onPointerDown={(event) => handleTabPointerDown(event, panel)}
                          // 中键 = 关掉这个页签。mousedown 先吞掉默认行为，
                          // 否则 Windows / Linux 上会弹出自动滚动十字。
                          onMouseDown={(event) => {
                            if (event.button === 1) event.preventDefault();
                          }}
                          onAuxClick={(event) => {
                            if (event.button !== 1) return;
                            event.preventDefault();
                            closePanel(panel.id);
                          }}
                        >
                          <div
                            className={cn(
                              "flex items-center rounded-lg pl-2 transition-[color,background-color,transform,box-shadow] duration-200 ease-out motion-reduce:transition-none",
                              isActive
                                ? "bg-foreground/[0.07] text-foreground"
                                : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                              pulseId === panel.id && "ring-2 ring-primary/40",
                              isDragging &&
                                "scale-[1.03] shadow-lg ring-1 ring-foreground/10 motion-reduce:scale-100",
                            )}
                          >
                            <button
                              type="button"
                              className="flex max-w-40 cursor-grab items-center gap-1.5 py-1.5 text-xs outline-none active:cursor-grabbing"
                              aria-current={isActive ? "page" : undefined}
                              title="按住拖动调整页签顺序"
                              onClick={(event) => handleTabClick(event, panel)}
                            >
                              <Icon className="size-3.5 shrink-0" />
                              <span className="truncate">
                                <PanelTitle panel={panel} />
                              </span>
                            </button>
                            <button
                              type="button"
                              data-tab-close
                              className="mr-0.5 grid size-5 cursor-pointer place-items-center rounded-md opacity-0 transition-opacity group-hover/tab:opacity-100 focus-visible:opacity-100"
                              aria-label={`关闭${PANEL_LABELS[panel.kind]}面板`}
                              onClick={(event) => {
                                event.stopPropagation();
                                closePanel(panel.id);
                              }}
                            >
                              <X className="size-3" />
                            </button>
                          </div>
                        </div>
                      </ContextMenuTrigger>
                      <ContextMenuContent className="w-48">
                        <ContextMenuItem
                          disabled={state.panels.length <= 1}
                          onSelect={() => closeOtherPanels(panel.id)}
                        >
                          关掉其他标签
                        </ContextMenuItem>
                        <ContextMenuItem onSelect={closeAllPanels}>关掉所有标签</ContextMenuItem>
                      </ContextMenuContent>
                    </ContextMenu>
                  );
                })}
              </div>
            </div>
            <div
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-card to-transparent transition-opacity duration-150",
                tabOverflow.start ? "opacity-100" : "opacity-0",
              )}
            />
            <div
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-y-0 right-0 w-6 bg-gradient-to-l from-card to-transparent transition-opacity duration-150",
                tabOverflow.end ? "opacity-100" : "opacity-0",
              )}
            />
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-xs"
                className="shrink-0 text-muted-foreground"
                aria-label="打开数据面板"
              >
                <Plus />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-48">
              <DropdownMenuLabel className="text-xs text-muted-foreground">打开</DropdownMenuLabel>
              <DropdownMenuItem onSelect={() => openPanel({ id: "resume", kind: "resume" })}>
                <FileText />
                简历
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openPanel({ id: "jobs", kind: "jobs" })}>
                <Briefcase />
                岗位列表
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openPanel({ id: "companies", kind: "companies" })}>
                <Building2 />
                公司列表
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openPanel({ id: "workflow", kind: "workflow" })}>
                <WorkflowIcon />
                任务流
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

        </div>

        <div className="min-h-0 flex-1">{content}</div>
      </section>
    </div>

    {/* 任务流页签的子 Agent 实时运行弹窗：只读看运行输出，正在跑的任务可终止。 */}
    <SubagentLiveDialog
      open={liveFocus !== null}
      onOpenChange={(open) => {
        if (!open) setLiveFocus(null);
      }}
      activity={liveActivity}
      focusTaskId={liveFocus?.taskId ?? null}
      onAbortTask={abortDispatchTask}
    />
    </>
  );
}

/** 占位：没有打开任何页签时给出「先开一个」的引导。 */
function EmptyDock({ onPick }: { onPick: (panel: PanelRef) => void }) {
  const picks: Array<{ label: string; panel: PanelRef }> = [
    { label: "打开简历", panel: { id: "resume", kind: "resume" } },
    { label: "打开岗位", panel: { id: "jobs", kind: "jobs" } },
    { label: "打开公司", panel: { id: "companies", kind: "companies" } },
  ];

  return (
    <div className="grid h-full place-items-center p-6">
      <div className="max-w-xs text-center">
        <PanelRightOpen className="mx-auto mb-2 size-6 text-muted-foreground/60" />
        <p className="text-sm text-muted-foreground">
          右栏是数据面板。用上面的「+」打开简历、岗位、公司或任务流，Agent 也会自己打开。
        </p>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          {picks.map(({ label, panel }) => (
            <Button
              key={panel.id}
              variant="outline"
              size="sm"
              onClick={() => onPick(panel)}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * 页签标题：实体面板显示实体名，列表页显示固定名。
 * 名称从列表数据里取（不额外请求），找不到就退化成「岗位 / 公司」。
 */
function PanelTitle({ panel }: { panel: PanelRef }) {
  if (panel.kind === "resume") return <>简历</>;
  if (panel.kind === "jobs") return <>岗位</>;
  if (panel.kind === "companies") return <>公司</>;
  if (panel.kind === "workflow") return <>任务流</>;
  if (panel.kind === "job") return <JobTitle jobId={panel.targetId ?? ""} />;
  return <CompanyTitle companyId={panel.targetId ?? ""} />;
}

function JobTitle({ jobId }: { jobId: string }) {
  const [title, setTitle] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void window.goodjob.jobs.list().then((jobs) => {
      if (alive) setTitle(jobs.find((job) => job.id === jobId)?.title ?? null);
    });
    return () => {
      alive = false;
    };
  }, [jobId]);
  return <>{title ?? "岗位"}</>;
}

function CompanyTitle({ companyId }: { companyId: string }) {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void window.goodjob.companies.list().then((companies) => {
      if (alive) setName(companies.find((item) => item.id === companyId)?.name ?? null);
    });
    return () => {
      alive = false;
    };
  }, [companyId]);
  return <>{name ?? "公司"}</>;
}

/** 拖宽手柄：420–760，拖动时只改本地宽度，松手由上层落盘（onChange 本身很轻）。 */
function ResizeGrip({
  width,
  onWidth,
  onReset,
}: {
  width: number;
  onWidth: (width: number) => void;
  onReset: () => void;
}) {
  const [dragging, setDragging] = useState(false);
  const startX = useRef(0);
  const startWidth = useRef(width);

  useEffect(() => {
    if (!dragging) return;
    const onMove = (event: PointerEvent): void => {
      // 手柄在右栏左侧：往左拖 = 变宽。
      const delta = startX.current - event.clientX;
      onWidth(Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, startWidth.current + delta)));
    };
    const onUp = (): void => setDragging(false);
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp, { once: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
  }, [dragging, onWidth]);

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="调整面板宽度"
      aria-valuenow={Math.round(width)}
      className="w-2 shrink-0 cursor-col-resize bg-transparent"
      onPointerDown={(event) => {
        const section = event.currentTarget.nextElementSibling as HTMLElement | null;
        startX.current = event.clientX;
        startWidth.current = section?.getBoundingClientRect().width ?? width;
        setDragging(true);
      }}
      onDoubleClick={onReset}
    />
  );
}
