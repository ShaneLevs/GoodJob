/**
 * 一个工作空间 = 配置文件夹下的一个子文件夹，目录名用 `id`，`name` 只存在索引里。
 * 切换工作空间会连带换掉模型配置和后续所有数据。
 */
export interface WorkspaceInfo {
  id: string;
  name: string;
  createdAt: string;
}

export interface WorkspacesState {
  items: WorkspaceInfo[];
  /** 始终有值：首次启动会自动创建默认工作空间。 */
  currentId: string;
  /** 正在跑 Agent / 工作流 / 后台任务的逻辑工作空间。 */
  busyIds?: string[];
}

/**
 * 界面主题：跟随系统 / 强制浅色 / 强制深色。
 * 外观设置属于"这台机器上的这个人"，不属于工作空间，所以存在配置根目录而不是工作空间里。
 */
export type ThemeMode = "system" | "light" | "dark";

/**
 * 主题色（强调色）：只换 primary / secondary / sidebar-primary 这几个强调色变量，
 * 背景、边框、正文的中性灰不动。
 * - `neutral`：默认的黑白（本项目原来的样子）；
 * - `blue` / `green` / `orange` / `red` / `rose` / `violet` / `yellow` / `teal` /
 *   `indigo` / `fuchsia` / `lime`：shadcn 官方主题（registry/themes.ts）的同名配色，
 *   深浅色各一套取值；
 * - `custom`：使用 `customColor` 里的自定义色值（`#RRGGBB`）。
 * 内置配色落到 `<html data-color>`，由 globals.css 里的 `html[data-color="..."]`
 * 规则覆盖；自定义色由 ThemeApplier 直接把 CSS 变量写进 `<html>` 的行内样式。
 */
export type ThemeColor =
  | "neutral"
  | "blue"
  | "green"
  | "orange"
  | "red"
  | "rose"
  | "violet"
  | "yellow"
  | "teal"
  | "indigo"
  | "fuchsia"
  | "lime"
  | "custom";

export interface AppearanceSettings {
  themeMode: ThemeMode;
  /** 主题色；`neutral` 时不写 data-color，沿用 globals.css 的中性值。 */
  colorTheme: ThemeColor;
  /** 自定义主题色（`#RRGGBB`），仅 `colorTheme === "custom"` 时生效；切回预设也保留。 */
  customColor: string;
  /** 界面字号（px），10–18。 */
  fontSize: number;
  /**
   * Markdown 预览跟随深色界面：只在深色模式下把文档纸面也切到深色。
   * PDF 导出不受影响——导出路由不挂 App，始终按简历主题的浅色样式排版。
   */
  markdownPreviewDark: boolean;
  /**
   * 关闭窗口时留在后台：窗口隐藏到托盘（Windows） / 菜单栏（macOS），
   * 进程与正在跑的对话不中断。关掉后关窗即退出（macOS 仍是关窗留在 Dock）。
   */
  closeToTray: boolean;
}

export interface AppInfo {
  platform: string;
  version: string;
  /** 配置根目录，例如 ~/.goodjob */
  dataDir: string;
  /** 当前工作空间目录，配置与数据都在里面 */
  workspaceDir: string;
}
