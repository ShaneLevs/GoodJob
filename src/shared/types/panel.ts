/**
 * 数据面板：简历 / 岗位 / 公司都挂在右栏页签里，不再各自占一个左侧模块。
 *
 * `PanelRef.id` 是页签的稳定标识，也是落盘 `ui.json` 里记的那一项：
 * - `resume` / `jobs` / `companies` / `workflow` 是单例页；
 * - `job:<jobId>` / `company:<companyId>` 是某个实体的详情页。
 */
export type PanelKind = "resume" | "jobs" | "job" | "companies" | "company" | "workflow";

export interface PanelRef {
  /** `resume` / `jobs` / `companies` / `job:job_xxx` / `company:co_xxx`。 */
  id: string;
  kind: PanelKind;
  /** 实体详情页才有；列表页与简历面板没有。 */
  targetId?: string;
}

/** 拼一个页签 id（唯一性的唯一来源，别在别处手拼字符串）。 */
export function panelIdFor(kind: PanelKind, targetId?: string | null): string {
  return kind === "job"
    ? `job:${targetId ?? ""}`
    : kind === "company"
      ? `company:${targetId ?? ""}`
      : kind;
}

export function isPanelKind(value: unknown): value is PanelKind {
  return (
    value === "resume" ||
    value === "jobs" ||
    value === "job" ||
    value === "companies" ||
    value === "company" ||
    value === "workflow"
  );
}

/**
 * 右栏的开合、宽度与页签。跟着工作空间走（每个工作空间看的面板不同），
 * 落盘在 `workspaces/<id>/ui.json`。
 */
export interface WorkspaceUiState {
  sidebarOpen: boolean;
  panelOpen: boolean;
  /** `⤢` 临时放大：右栏占满主区，对话仍在（invisible）不卸载。 */
  panelExpanded: boolean;
  /** 右栏宽度（px），420–760；`panelWidthAuto=true` 时这个值只作为拖拽起点 / 兜底。 */
  panelWidth: number;
  /**
   * 右栏按默认比例（剩余空间 60%）排布。用户拖动过手柄后为 false，
   * 改用 `panelWidth` 的像素宽度；双击手柄恢复比例排布。
   */
  panelWidthAuto: boolean;
  panels: PanelRef[];
  activePanelId: string | null;
}

export const DEFAULT_PANEL_WIDTH = 600;
export const MIN_PANEL_WIDTH = 420;
export const MAX_PANEL_WIDTH = 760;
/** 默认比例：右侧面板占主区剩余空间的 60%，对话 40%。 */
export const DEFAULT_PANEL_RATIO = 0.6;

/**
 * 列表筛选的哨兵值：渲染层的下拉与 Agent 的 `panel_filter` 工具共用这一套。
 * `PANEL_FILTER_ALL` = 不限；`PANEL_FILTER_EMPTY` = 未填写。
 */
export const PANEL_FILTER_ALL = "__all__";
export const PANEL_FILTER_EMPTY = "__empty__";

/** 岗位列表的进度筛选值（除「不限」外）。 */
export type JobsStatusFilter =
  | "unapplied"
  | "applied"
  | "offer"
  | "unscored"
  | "scored"
  | "skipped";

/**
 * 岗位列表的筛选状态（渲染层内存过滤，不落盘、不改数据）。
 * Agent 通过 `panel_filter` 整体替换它；省略 / 不限用 `PANEL_FILTER_ALL`。
 */
export interface JobsPanelFilter {
  query: string;
  city: string;
  /** 岗位来源 key（zhipin / zhaopin / liepin / … / official）或 `PANEL_FILTER_EMPTY`（手工录入）。 */
  source: string;
  /** 招聘者活跃度上限（1 / 3 / 7 / 14 / 30 天）或 `unknown`。 */
  activity: string;
  companyScale: string;
  status: typeof PANEL_FILTER_ALL | JobsStatusFilter;
}

/** 公司列表的筛选状态；research = all / has / none。 */
export interface CompaniesPanelFilter {
  query: string;
  city: string;
  industry: string;
  scale: string;
  research: typeof PANEL_FILTER_ALL | "has" | "none";
}

/** 右栏两个列表页签各自的筛选状态（按工作空间在当前会话里保留）。 */
export interface PanelFilters {
  jobs: JobsPanelFilter;
  companies: CompaniesPanelFilter;
}

/** Agent 设置筛选时推送的事件：只针对岗位列表 / 公司列表。 */
export type PanelFilterUpdate =
  | { kind: "jobs"; filter: JobsPanelFilter }
  | { kind: "companies"; filter: CompaniesPanelFilter };

export function defaultJobsPanelFilter(): JobsPanelFilter {
  return {
    query: "",
    city: PANEL_FILTER_ALL,
    source: PANEL_FILTER_ALL,
    activity: PANEL_FILTER_ALL,
    companyScale: PANEL_FILTER_ALL,
    status: PANEL_FILTER_ALL,
  };
}

export function defaultCompaniesPanelFilter(): CompaniesPanelFilter {
  return {
    query: "",
    city: PANEL_FILTER_ALL,
    industry: PANEL_FILTER_ALL,
    scale: PANEL_FILTER_ALL,
    research: PANEL_FILTER_ALL,
  };
}

export function defaultPanelFilters(): PanelFilters {
  return {
    jobs: defaultJobsPanelFilter(),
    companies: defaultCompaniesPanelFilter(),
  };
}

/**
 * 用户此刻在看什么：渲染层在界面状态变化时推给 main（不落盘），
 * 主 Agent 的 `panel_list` 工具按需实时查询，不再在每条用户消息末尾贴一段易变上下文。
 *
 * - active：右栏当前选中的页签；
 * - open：右栏打开的全部页签；
 * - filters：岗位 / 公司列表此刻的筛选条件（只影响界面过滤）；
 * - visible：右栏此刻是否真的显示（展开且在 GoodJob 页）。
 */
export interface ChatFocus {
  active: PanelRef | null;
  open: PanelRef[];
  filters?: PanelFilters;
  visible?: boolean;
}

/** 单个页签引用的宽松读取：类型不合法或实体页缺 targetId 时返回 null。 */
export function revivePanelRef(raw: unknown): PanelRef | null {
  if (typeof raw !== "object" || raw === null) return null;
  const item = raw as Record<string, unknown>;
  const kind = item.kind;
  if (!isPanelKind(kind)) return null;
  const targetId = typeof item.targetId === "string" ? item.targetId.trim() : "";
  if ((kind === "job" || kind === "company") && targetId === "") return null;
  return kind === "job" || kind === "company"
    ? { id: panelIdFor(kind, targetId), kind, targetId }
    : { id: panelIdFor(kind), kind };
}

function reviveJobsFilter(raw: unknown): JobsPanelFilter {
  const base = defaultJobsPanelFilter();
  if (typeof raw !== "object" || raw === null) return base;
  const record = raw as Record<string, unknown>;
  const status =
    record.status === "unapplied" ||
    record.status === "applied" ||
    record.status === "offer" ||
    record.status === "unscored" ||
    record.status === "scored" ||
    record.status === "skipped" ||
    record.status === PANEL_FILTER_ALL
      ? (record.status as JobsPanelFilter["status"])
      : base.status;
  return {
    query: typeof record.query === "string" ? record.query : base.query,
    city: typeof record.city === "string" ? record.city : base.city,
    source: typeof record.source === "string" ? record.source : base.source,
    activity: typeof record.activity === "string" ? record.activity : base.activity,
    companyScale:
      typeof record.companyScale === "string" ? record.companyScale : base.companyScale,
    status,
  };
}

function reviveCompaniesFilter(raw: unknown): CompaniesPanelFilter {
  const base = defaultCompaniesPanelFilter();
  if (typeof raw !== "object" || raw === null) return base;
  const record = raw as Record<string, unknown>;
  const research =
    record.research === "has" ||
    record.research === "none" ||
    record.research === PANEL_FILTER_ALL
      ? (record.research as CompaniesPanelFilter["research"])
      : base.research;
  return {
    query: typeof record.query === "string" ? record.query : base.query,
    city: typeof record.city === "string" ? record.city : base.city,
    industry: typeof record.industry === "string" ? record.industry : base.industry,
    scale: typeof record.scale === "string" ? record.scale : base.scale,
    research,
  };
}

/** 渲染层推送的焦点快照宽松读取：结构不对返回 null（main 回退到 ui.json + 默认筛选）。 */
export function reviveChatFocus(raw: unknown): ChatFocus | null {
  if (typeof raw !== "object" || raw === null) return null;
  const record = raw as Record<string, unknown>;
  const open: PanelRef[] = [];
  if (Array.isArray(record.open)) {
    for (const entry of record.open) {
      const ref = revivePanelRef(entry);
      if (ref === null || open.some((panel) => panel.id === ref.id)) continue;
      open.push(ref);
    }
  }
  const activeRef = revivePanelRef(record.active);
  const active =
    activeRef !== null && open.some((panel) => panel.id === activeRef.id) ? activeRef : null;
  const rawFilters = record.filters;
  const filters =
    typeof rawFilters === "object" && rawFilters !== null
      ? {
          jobs: reviveJobsFilter((rawFilters as Record<string, unknown>).jobs),
          companies: reviveCompaniesFilter((rawFilters as Record<string, unknown>).companies),
        }
      : undefined;
  return {
    active,
    open,
    ...(filters === undefined ? {} : { filters }),
    ...(typeof record.visible === "boolean" ? { visible: record.visible } : {}),
  };
}


/** 首启（或 ui.json 坏了）时的默认布局：右侧停着主简历。 */
export function defaultWorkspaceUi(): WorkspaceUiState {
  return {
    sidebarOpen: true,
    panelOpen: true,
    panelExpanded: false,
    panelWidth: DEFAULT_PANEL_WIDTH,
    panelWidthAuto: true,
    panels: [{ id: "resume", kind: "resume" }],
    activePanelId: "resume",
  };
}

/**
 * 一份 `ui.json` 的宽松读取：字段缺省 / 越界都收敛到合法值。
 * 页签按 id 去重（同 id 只留第一个），实体页缺 targetId 的直接丢掉。
 */
export function reviveWorkspaceUi(raw: unknown): WorkspaceUiState {
  const base = defaultWorkspaceUi();
  if (typeof raw !== "object" || raw === null) return base;
  const record = raw as Record<string, unknown>;

  const panels: PanelRef[] = [];
  if (Array.isArray(record.panels)) {
    for (const entry of record.panels) {
      const ref = revivePanelRef(entry);
      if (ref === null || panels.some((panel) => panel.id === ref.id)) continue;
      panels.push(ref);
    }
  }

  const width = typeof record.panelWidth === "number" ? record.panelWidth : base.panelWidth;
  const panelWidthAuto =
    typeof record.panelWidthAuto === "boolean"
      ? record.panelWidthAuto
      : // 旧 ui.json 没有这个字段：600 视为旧默认宽度，升级后回到 40/60；
        // 其它值视为用户拖过的自定义宽度，保留。
        Math.round(width) === DEFAULT_PANEL_WIDTH;
  const activeId =
    typeof record.activePanelId === "string" ? record.activePanelId : base.activePanelId;

  return {
    sidebarOpen: typeof record.sidebarOpen === "boolean" ? record.sidebarOpen : base.sidebarOpen,
    panelOpen: typeof record.panelOpen === "boolean" ? record.panelOpen : base.panelOpen,
    panelExpanded:
      typeof record.panelExpanded === "boolean" ? record.panelExpanded : base.panelExpanded,
    panelWidth: Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, Math.round(width))),
    panelWidthAuto,
    panels,
    activePanelId: panels.some((panel) => panel.id === activeId)
      ? activeId
      : (panels[0]?.id ?? null),
  };
}
