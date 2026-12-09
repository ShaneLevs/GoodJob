/**
 * 自绘标题栏需要的窗口状态（Windows 无边框窗口）。
 * macOS 仍用原生交通灯，Linux 仍用系统边框，都不读这份状态。
 */
export interface WindowState {
  /** 窗口当前是否最大化：顶栏按钮据此在「最大化 / 向下还原」之间切换图标。 */
  maximized: boolean;
}
