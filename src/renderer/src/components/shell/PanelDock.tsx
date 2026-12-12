import { useCallback, useEffect, useRef, useState } from "react";

import {
  Briefcase,
  Building2,
  FileText,
  PanelRightOpen,
  Plus,
  Workflow as WorkflowIcon,
  X,
} from "lucide-react";

import type { ConversationKey, PanelRef, WorkspaceUiState } from "@shared/types";
import { DEFAULT_PANEL_WIDTH, MAX_PANEL_WIDTH, MIN_PANEL_WIDTH } from "@shared/types";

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

/**
 * 右栏数据面板（P8）。
 *
 * 三个约束写在结构里：
 * 1. **页签状态归 main**（`ui.json`）：这里只是它的编辑器，任何变更都整份交回。
 * 2. **对话与面板解耦**：面板切换只换这一块的内容，App 里的对话卡不动；
 *    `⤢` 放大时对话用 `invisible` 藏着（不卸载），流式与滚动锚定都不丢。
 * 3. **Agent 开面板不抢焦点**：`panel_open` 只入表 + 高亮，绝不改 `activePanelId`。
 */
export function PanelDock({
  state,
  onChange,
  host,
  narrow = false,
  /* 当前主对话的 key：任务流页签据此订阅工作流。 */
  conversationKey,
}: {
  state: WorkspaceUiState;
  onChange: (next: WorkspaceUiState) => void;
  /** 面板内部的钩子；`onCloseSelf` / `onOpenCompany` 由这里按当前页签补上，父级不用关心。 */
  host: Omit<PanelHostActions, "onCloseSelf" | "onOpenCompany">;
  /** 窄窗浮层抽屉形态：没有可拖的宽度，拖宽手柄不渲染。 */
  narrow?: boolean;
  /** 主 Agent 页当前选中的对话 key；null 表示还没加载出来。 */
  conversationKey: ConversationKey | null;
}) {
  /** 刚被 Agent 亮出来的页签：闪一下边框让用户看见，不切走。 */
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
      const rest = state.panels.filter((item) => item.id !== id);
      onChange({
        ...state,
        panels: rest,
        activePanelId:
          state.activePanelId === id ? (rest[0]?.id ?? null) : state.activePanelId,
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

  // —— Agent 的 panel_open / panel_close：入表 / 高亮 / 关非当前 ——
  useEffect(
    () =>
      window.goodjob.ui.onPanelOpen((panel) => {
        flash(panel.id);
        // 只入表 + 展开右栏（如果关着），**不改 activePanelId**：用户正在看的不被切走。
        const known = state.panels.some((item) => item.id === panel.id);
        if (!known || !state.panelOpen) {
          onChange({
            ...state,
            panelOpen: true,
            panels: known ? state.panels : [...state.panels, panel],
            activePanelId: known ? state.activePanelId : (state.activePanelId ?? panel.id),
          });
        }
      }),
    [flash, onChange, state],
  );

  useEffect(
    () =>
      window.goodjob.ui.onPanelClose((panel) => {
        // 不关当前聚焦那个：那会在用户眼皮底下抽走他正在看的东西。
        if (state.activePanelId === panel.id) return;
        if (!state.panels.some((item) => item.id === panel.id)) return;
        const rest = state.panels.filter((item) => item.id !== panel.id);
        onChange({ ...state, panels: rest });
      }),
    [onChange, state],
  );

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
        onOpenJob={(jobId) => openPanel({ id: `job:${jobId}`, kind: "job", targetId: jobId })}
        onOpenCompany={panelHost.onOpenCompany}
      />
    ) : active.kind === "job" && active.targetId !== undefined ? (
      <JobPanel jobId={active.targetId} host={panelHost} />
    ) : active.kind === "companies" ? (
      <CompaniesPanel
        onOpenCompany={(companyId) =>
          openPanel({ id: `company:${companyId}`, kind: "company", targetId: companyId })
        }
      />
    ) : active.kind === "company" && active.targetId !== undefined ? (
      <CompanyPanel companyId={active.targetId} onCloseSelf={panelHost.onCloseSelf} />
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
        className="flex h-full min-w-0 flex-1 flex-col overflow-hidden rounded-2xl bg-card shadow-sm"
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
              className="flex min-w-0 flex-1 items-center overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              <div ref={stripContentRef} className="flex items-center gap-1">
                {state.panels.map((panel) => {
                  const isActive = panel.id === state.activePanelId;
                  const Icon = PANEL_ICONS[panel.kind];
                  return (
                    <ContextMenu key={panel.id}>
                      <ContextMenuTrigger asChild>
                        <div
                          data-tab-id={panel.id}
                          ref={(node) => {
                            if (node === null) tabRefs.current.delete(panel.id);
                            else tabRefs.current.set(panel.id, node);
                          }}
                          className={cn(
                            "group/tab flex shrink-0 items-center rounded-lg pl-2 transition-colors",
                            isActive
                              ? "bg-foreground/[0.07] text-foreground"
                              : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                            pulseId === panel.id && "ring-2 ring-primary/40",
                          )}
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
                          <button
                            type="button"
                            className="flex max-w-40 items-center gap-1.5 py-1.5 text-xs outline-none"
                            aria-current={isActive ? "page" : undefined}
                            onClick={() => onChange({ ...state, activePanelId: panel.id })}
                          >
                            <Icon className="size-3.5 shrink-0" />
                            <span className="truncate">
                              <PanelTitle panel={panel} />
                            </span>
                          </button>
                          <button
                            type="button"
                            className="mr-0.5 grid size-5 place-items-center rounded-md opacity-0 transition-opacity group-hover/tab:opacity-100 focus-visible:opacity-100"
                            aria-label={`关闭${PANEL_LABELS[panel.kind]}面板`}
                            onClick={(event) => {
                              event.stopPropagation();
                              closePanel(panel.id);
                            }}
                          >
                            <X className="size-3" />
                          </button>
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
