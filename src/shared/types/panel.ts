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
 * 用户此刻在看什么：随每条消息带给主 Agent，免得它在"这个岗位""那份简历"上猜。
 * 只有 active 才写进指令；open 用来理解"那几份"指什么。
 */
export interface ChatFocus {
  active: PanelRef | null;
  open: PanelRef[];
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
      if (typeof entry !== "object" || entry === null) continue;
      const item = entry as Record<string, unknown>;
      const kind = item.kind;
      if (!isPanelKind(kind)) continue;
      const targetId = typeof item.targetId === "string" ? item.targetId.trim() : "";
      if ((kind === "job" || kind === "company") && targetId === "") continue;
      const ref: PanelRef =
        kind === "job" || kind === "company"
          ? { id: panelIdFor(kind, targetId), kind, targetId }
          : { id: panelIdFor(kind), kind };
      if (panels.some((panel) => panel.id === ref.id)) continue;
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
