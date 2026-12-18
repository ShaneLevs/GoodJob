import { ipcMain } from "electron";

import { IPC } from "@shared/types";
import type {
  CommuteProfileDraft,
  MapRouteRequest,
  MapSettingsDraft,
} from "@shared/types";

import type { IpcDeps } from "./deps";

export function registerMapIpc(deps: IpcDeps): void {
  const active = () => deps.manager.active();

  // 机器级设置：高德 Web 服务 Key（safeStorage 密文）。
  ipcMain.handle(IPC.mapSettingsGet, () => deps.mapSettings.toPublic());
  ipcMain.handle(IPC.mapSettingsSave, (_event, draft: MapSettingsDraft) =>
    deps.mapSettings.save(draft),
  );
  ipcMain.handle(IPC.mapTest, () => deps.map.test());

  // 地理编码与路径规划：Key 只在 main 解密，渲染层只拿归一化结果。
  ipcMain.handle(IPC.mapLocate, (_event, address: string, city?: string) =>
    deps.map.locate(typeof address === "string" ? address : "", typeof city === "string" ? city : undefined),
  );
  ipcMain.handle(IPC.mapRoute, (_event, request: MapRouteRequest) => deps.map.route(request));

  // 工作空间级通勤偏好：居住地 + 坐标 + 常用交通方式。
  ipcMain.handle(IPC.commuteGet, () => active().commute.get());
  ipcMain.handle(IPC.commuteSave, (_event, draft: CommuteProfileDraft) =>
    active().commute.save(draft),
  );
}
