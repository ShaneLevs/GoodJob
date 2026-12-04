/**
 * 一个工作区 = 配置文件夹下的一个子文件夹，目录名用 `id`，`name` 只存在索引里。
 * 切换工作区会连带换掉模型配置和后续所有数据。
 */
export interface WorkspaceInfo {
  id: string;
  name: string;
  createdAt: string;
}

export interface WorkspacesState {
  items: WorkspaceInfo[];
  /** 始终有值：首次启动会自动创建默认工作区。 */
  currentId: string;
}

/**
 * 界面主题：跟随系统 / 强制浅色 / 强制深色。
 * 外观设置属于"这台机器上的这个人"，不属于工作区，所以存在配置根目录而不是工作区里。
 */
export type ThemeMode = "system" | "light" | "dark";

export interface AppearanceSettings {
  themeMode: ThemeMode;
  /** 界面字号（px），10–18。 */
  fontSize: number;
  /**
   * Markdown 预览跟随深色界面：只在深色模式下把文档纸面也切到深色。
   * PDF 导出不受影响——导出路由不挂 App，始终按简历主题的浅色样式排版。
   */
  markdownPreviewDark: boolean;
}

/**
 * 子任务（后台派发的子 agent）行为设置。机器级：它描述这个人希望 Agent
 * 多主动，与具体工作区无关。
 */
export interface SubtaskSettings {
  /**
   * 子任务回执到达、而主对话那一轮已经结束时，自动开一轮让 Agent 处理结果。
   * 关掉后回执只留在收件箱里，用户发下一条消息时一并带上。
   */
  autoContinue: boolean;
}

export const SUBTASK_DEFAULTS: SubtaskSettings = { autoContinue: true };

export interface AppInfo {
  platform: string;
  version: string;
  /** 配置根目录，例如 ~/.goodjob */
  dataDir: string;
  /** 当前工作区目录，配置与数据都在里面 */
  workspaceDir: string;
}
