/*
 * 地图与通勤（高德 Web 服务）：
 * - 高德 Web 服务 Key 是机器级凭据（`~/.goodjob/map.json`，safeStorage 密文），只在 main 解密；
 * - 居住位置 / 常用交通方式是工作空间级偏好（`<workspace>/commute.json`），跟着工作空间走；
 * - 所有 API 调用都在 main，渲染层只拿归一化后的地点、路线与错误文案。
 */

/** 常用交通方式：对应高德路径规划的公交 / 骑行 / 驾车。 */
export type CommuteMode = "transit" | "bicycling" | "driving";

/** 高德坐标（GCJ-02）经纬度。 */
export interface GeoPoint {
  lng: number;
  lat: number;
}

/** 地理编码后的地点。`city` 为空串表示接口没给城市（跨城规划时省略 city 参数）。 */
export interface MapPlace {
  /** 用户输入的原始地址。 */
  address: string;
  /** 高德返回的规范地址。 */
  formattedAddress: string;
  location: GeoPoint;
  city: string;
}

/** 高德设置（公开视图：Key 明文不回渲染层）。 */
export interface MapSettings {
  hasApiKey: boolean;
  /** false 表示系统钥匙串不可用，保存 Key 会失败。 */
  canStoreKey: boolean;
}

export interface MapSettingsDraft {
  /** undefined = 保持原值；null / 空串 = 清除；非空 = 保存新 Key。 */
  apiKey?: string | null;
}

export interface MapTestResult {
  ok: boolean;
  message: string;
}

/** 路径规划入参：起终点用已定位的坐标，跨城公交需要各自的 city。 */
export interface MapRouteRequest {
  origin: GeoPoint;
  destination: GeoPoint;
  originCity?: string;
  destinationCity?: string;
  mode: CommuteMode;
}

/** 路径规划的输出类型：步行 / 地铁 / 公交 / 铁路。 */
export type TransitLegMode = "walking" | "subway" | "bus" | "railway";

/** 地铁 / 公交 / 铁路线路上的站点。 */
export interface TransitStation {
  name: string;
  location: GeoPoint;
  role: "departure" | "via" | "arrival";
}

/** 公共交通的一段：步行一段、坐一段地铁 / 公交 / 铁路。 */
export interface TransitLeg {
  mode: TransitLegMode;
  /** 展示名：步行 / 地铁19号线(...) / 31路。 */
  name: string;
  distanceMeters: number;
  durationSeconds: number;
  /** 折线分段：步行按 step，线路一条；同一段不强行首尾相连。 */
  polylines: GeoPoint[][];
  /** 线路站点（含起终点与途经站）；步行段为空。 */
  stations: TransitStation[];
  from: GeoPoint | null;
  to: GeoPoint | null;
}

/** 归一化路线：距离（米）、耗时（秒）、若干段折线（每段是一串经纬度，不强行首尾相连）。 */
export interface CommuteRoute {
  mode: CommuteMode;
  distanceMeters: number;
  durationSeconds: number;
  polylines: GeoPoint[][];
  /** 公交线路摘要（"地铁2号线 → 公交31路"）；驾车 / 骑行给方式名。 */
  summary: string;
  /** 公交路线的分段（步行 / 地铁 / 公交 / 铁路）；驾车 / 骑行给空数组。 */
  legs: TransitLeg[];
}

/** 一条保存过的居住地址（定位成功后才进历史列表）。 */
export interface SavedHomeAddress {
  address: string;
  city: string;
  location: GeoPoint;
}

/** 工作空间级通勤偏好。 */
export interface CommuteProfile {
  /** 当前选中的居住地址（也同步在 savedHomes 里）。 */
  homeAddress: string;
  homeCity: string;
  homeLocation: GeoPoint | null;
  mode: CommuteMode;
  /** 保存过的居住地址列表：可多个、可切换、可删除后重新录入。 */
  savedHomes: SavedHomeAddress[];
}

export interface CommuteProfileDraft {
  homeAddress?: string;
  homeCity?: string;
  /** 地址变更时传 null 清掉旧坐标，避免旧坐标配新地址。 */
  homeLocation?: GeoPoint | null;
  mode?: CommuteMode;
  /** 整组保存过的居住地址替换；省略 = 保持原值。 */
  savedHomes?: SavedHomeAddress[];
}
