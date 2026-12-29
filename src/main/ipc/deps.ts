import type { BrowserWindow } from "electron";

import type { BrowserAutomationService } from "../browser/automation/controller";
import type { BrowserAgentSettingsStore } from "../browser/automation/settings-store";
import type { NotifyService } from "../services/notify";
import type { MapService } from "../services/map";
import type { LiveAssistService } from "../services/live-assist";
import type { VoiceService } from "../services/voice";
import type { WorklogService } from "../services/worklog";
import type { UpdateService } from "../services/updater";
import type { ModelsStore } from "../stores/models";
import type { MapSettingsStore } from "../stores/map-settings";
import type { NotifyStore } from "../stores/notify";
import type { ExportSettingsStore } from "../stores/export-settings";
import type { PreferencesStore } from "../stores/preferences";
import type { VoiceSettingsStore } from "../stores/voice";
import type { WorkspacesStore } from "../stores/workspaces";
import type { WorkspaceActivity } from "../workspace/activity";
import type { WorkspaceManager } from "../workspace/manager";
import type { RootPaths } from "../workspace/paths";

export type SendToUi = (channel: string, payload: unknown) => void;

export interface IpcDeps {
  getWindow: () => BrowserWindow | null;
  /** 根目录路径表（设置 / 缓存 / 日志）。 */
  root: RootPaths;
  /** 多工作空间会话：每次调用时取 `manager.active()`。 */
  manager: WorkspaceManager;
  models: ModelsStore;
  /** 地图服务设置（高德 Web 服务 Key，safeStorage 密文）。 */
  mapSettings: MapSettingsStore;
  /** 地理编码与路径规划（只跑在 main）。 */
  map: MapService;
  preferences: PreferencesStore;
  workspaces: WorkspacesStore;
  notify: NotifyService;
  /** 每日工作日志调度（右栏「记忆」页签的手动生成也走它）。 */ 
  worklog: WorklogService;
  notifyStore: NotifyStore;
  /** 语音模型设置与语音会话（TTS / ASR，原生 AOQ 引擎只在 main）。 */
  voice: VoiceService;
  voiceSettings: VoiceSettingsStore;
  liveAssist: LiveAssistService;
  /** 浏览器自动化（P4）：审计日志 / 中止 / 重放 + 设置读写。 */
  browser: BrowserAutomationService;
  browserSettings: BrowserAgentSettingsStore;
  /** 当前活动工作空间的有改动日期（数据统计页活动热力图）。 */
  activity: WorkspaceActivity;
  /** 用户授权的导出目录（全局设置，Agent 导出与设置页共用）。 */
  exportSettings: ExportSettingsStore;
  updates: UpdateService;
  appInfo: () => { platform: string; version: string; dataDir: string; workspaceDir: string };
}
