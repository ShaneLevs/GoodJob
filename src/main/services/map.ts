import {
  type CommuteMode,
  type CommuteRoute,
  type GeoPoint,
  type MapPlace,
  type MapRouteRequest,
  type TransitLeg,
  type TransitLegMode,
  type TransitStation,
} from "@shared/types";

import type { MapSettingsStore } from "../stores/map-settings";

const API_BASE = "https://restapi.amap.com";
const REQUEST_TIMEOUT_MS = 12_000;
const MAX_PLACE_CACHE = 60;
const MAX_ROUTE_CACHE = 40;

const MODES: readonly CommuteMode[] = ["transit", "bicycling", "driving"];

/** 通勤路线统一按早上 8 点出发规划（公交接口支持 date / time，避免深夜请求时地铁停运）。 */
export const PLANNED_DEPARTURE_TIME = "08:00";

/** 算出下一个早上 08:00 对应的出发日期（YYYY-MM-DD）；已过 08:00 则用次日。 */
export function plannedDeparture(now: Date): { date: string; time: string } {
  const target = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const minutes = now.getHours() * 60 + now.getMinutes();
  if (minutes >= 8 * 60) target.setDate(target.getDate() + 1);
  const year = target.getFullYear();
  const month = String(target.getMonth() + 1).padStart(2, "0");
  const day = String(target.getDate()).padStart(2, "0");
  return { date: `${year}-${month}-${day}`, time: PLANNED_DEPARTURE_TIME };
}

/** 高德常见错误码 → 用户能照着处理的提示。 */
const ERROR_HINTS: Record<string, string> = {
  INVALID_USER_KEY:
    "高德 Web 服务 Key 无效。请到「设置 → 地图与通勤」检查 Key 是否填对（服务平台要选 Web服务）。",
  INVALID_USER_SCODE:
    "高德 Web 服务 Key 校验失败。请到高德控制台确认 Key 状态，或重新创建一个 Web服务 类型的 Key。",
  USERKEY_PLAT_NOMATCH:
    "这个 Key 不是 Web 服务平台的 Key。请到高德控制台创建「Web服务」类型的 Key 再填。",
  INVALID_USER_IP: "高德拒绝了当前出口 IP，请检查网络代理后重试。",
  INVALID_USER_DOMAIN: "高德拒绝了这个请求来源，请确认 Key 的绑定设置。",
  DAILY_QUERY_OVER_LIMIT: "高德地图接口今日配额已用完，请明天再试或在控制台提高配额。",
  ACCESS_TOO_FREQUENT: "高德地图接口调用过于频繁，请稍后再试。",
  QPS_HAS_EXCEEDED_THE_LIMIT: "高德地图接口调用过于频繁，请稍后再试。",
  CUQPS_HAS_EXCEEDED_THE_LIMIT: "高德地图接口调用过于频繁，请稍后再试。",
  SERVICE_NOT_AVAILABLE: "高德地图服务暂时不可用，请稍后再试。",
  INVALID_PARAMS: "请求参数不合法，请检查地址是否完整。",
  ENGINE_RESPONSE_DATA_ERROR:
    "高德地图没有找到匹配结果，请检查地址是否写完整（城市 + 街道 / 写字楼），或换个起终点再试。",
};

/**
 * 高德 Web 服务封装（只跑在 main）：
 * - 地理编码（地址 → GCJ-02 坐标）
 * - 驾车 / 骑行 / 公交路径规划
 *
 * Key 每次调用前从 MapSettingsStore 解密；请求 URL 不写日志。
 * 成功结果做进程内小缓存，切换交通方式、反复开关弹窗不会重复消耗配额。
 */
export class MapService {
  private readonly placeCache = new Map<string, MapPlace>();
  private readonly routeCache = new Map<string, CommuteRoute>();

  constructor(
    private readonly settings: MapSettingsStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** 用已保存的 Key 试一次地理编码（设置页「测试 Key」）。 */
  async test(): Promise<{ ok: boolean; message: string }> {
    try {
      await this.locate("北京市天安门", "北京");
      return { ok: true, message: "Key 可用，地理编码正常。" };
    } catch (cause) {
      return { ok: false, message: errorMessage(cause) };
    }
  }

  async locate(address: string, city?: string): Promise<MapPlace> {
    const trimmed = address.trim();
    if (trimmed === "") throw new Error("请先填写地址。");
    const cityHint = (city ?? "").trim();
    const cacheKey = `${normalizeKey(cityHint)}|${normalizeKey(trimmed)}`;
    const cached = this.placeCache.get(cacheKey);
    if (cached !== undefined) return cached;

    const params: Record<string, string> = { address: trimmed };
    if (cityHint !== "") params.city = cityHint;
    const body = await this.request("/v3/geocode/geo", params);
    const geocodes = Array.isArray(body.geocodes) ? body.geocodes : [];
    const first = isRecord(geocodes[0]) ? geocodes[0] : null;
    if (first === null) {
      throw new Error(
        `没有找到「${trimmed}」这个地址，请写得更完整一些（城市 + 街道 / 写字楼）。`,
      );
    }
    const location = parsePoint(str(first.location));
    if (location === null) {
      throw new Error("高德没有返回可用的坐标，请把地址写完整后再试。");
    }
    const place: MapPlace = {
      address: trimmed,
      formattedAddress: str(first.formatted_address) || trimmed,
      location,
      city: str(first.city) || str(first.province),
    };
    this.remember(this.placeCache, cacheKey, place, MAX_PLACE_CACHE);
    return place;
  }

  async route(request: MapRouteRequest): Promise<CommuteRoute> {
    const mode = MODES.includes(request.mode) ? request.mode : "transit";
    const origin = validPoint(request.origin);
    const destination = validPoint(request.destination);
    if (origin === null || destination === null) {
      throw new Error("起点或终点的坐标不合法，无法规划路线。");
    }
    const originCity = (request.originCity ?? "").trim();
    const destinationCity = (request.destinationCity ?? "").trim();
    // 公交路线受出发时刻影响（深夜可能地铁停运）；统一按早上 8 点规划，
    // 驾车 / 骑行接口没有时间参数，保持原样。缓存键带上班日期，跨天后重新请求。
    const transitPlan = mode === "transit" ? plannedDeparture(this.now()) : null;
    const cacheKey = [
      mode,
      pointKey(origin),
      pointKey(destination),
      normalizeKey(originCity),
      normalizeKey(destinationCity),
      transitPlan?.date ?? "",
    ].join("|");
    const cached = this.routeCache.get(cacheKey);
    if (cached !== undefined) return cached;

    let result: CommuteRoute;
    if (mode === "driving") {
      result = await this.driving(origin, destination);
    } else if (mode === "bicycling") {
      result = await this.bicycling(origin, destination);
    } else {
      result = await this.transit(
        origin,
        destination,
        originCity,
        destinationCity,
        transitPlan ?? plannedDeparture(this.now()),
      );
    }
    this.remember(this.routeCache, cacheKey, result, MAX_ROUTE_CACHE);
    return result;
  }

  private async driving(origin: GeoPoint, destination: GeoPoint): Promise<CommuteRoute> {
    const body = await this.request("/v3/direction/driving", {
      origin: pointParam(origin),
      destination: pointParam(destination),
      strategy: "0",
      extensions: "base",
    });
    const route = isRecord(body.route) ? body.route : {};
    const paths = Array.isArray(route.paths) ? route.paths : [];
    const path = isRecord(paths[0]) ? paths[0] : null;
    if (path === null) throw new Error("没有找到可用的驾车路线，请检查起点和终点是否在同一可驾车区域。");
    const polylines = collectStepPolylines(path.steps);
    const distanceMeters = num(path.distance) || sumStepDistance(path.steps);
    const durationSeconds = num(path.duration);
    return {
      mode: "driving",
      distanceMeters,
      durationSeconds,
      polylines,
      summary: "驾车路线",
      legs: [],
    };
  }

  private async bicycling(origin: GeoPoint, destination: GeoPoint): Promise<CommuteRoute> {
    const body = await this.request(
      "/v4/direction/bicycling",
      { origin: pointParam(origin), destination: pointParam(destination) },
      true,
    );
    const data = isRecord(body.data) ? body.data : {};
    const paths = Array.isArray(data.paths) ? data.paths : [];
    const path = isRecord(paths[0]) ? paths[0] : null;
    if (path === null) throw new Error("没有找到可用的骑行路线，可能距离过近或该区域不支持骑行规划。");
    const polylines = collectStepPolylines(path.steps);
    const distanceMeters = num(path.distance) || sumStepDistance(path.steps);
    const durationSeconds = num(path.duration);
    return {
      mode: "bicycling",
      distanceMeters,
      durationSeconds,
      polylines,
      summary: "骑行路线",
      legs: [],
    };
  }

  private async transit(
    origin: GeoPoint,
    destination: GeoPoint,
    originCity: string,
    destinationCity: string,
    departure: { date: string; time: string },
  ): Promise<CommuteRoute> {
    const params: Record<string, string> = {
      origin: pointParam(origin),
      destination: pointParam(destination),
      strategy: "0",
      nightflag: "0",
      date: departure.date,
      time: departure.time,
    };
    if (originCity !== "") params.city = originCity;
    if (destinationCity !== "") params.cityd = destinationCity;
    const body = await this.request("/v3/direction/transit/integrated", params);
    const route = isRecord(body.route) ? body.route : {};
    const transits = Array.isArray(route.transits) ? route.transits : [];
    const transit = isRecord(transits[0]) ? transits[0] : null;
    if (transit === null) {
      throw new Error(
        "没有找到可用的公共交通路线（可能需要跨城，或地址附近没有公交 / 地铁线路）。",
      );
    }

    const polylines: GeoPoint[][] = [];
    const legs: TransitLeg[] = [];
    const names: string[] = [];
    let computedDistance = 0;
    let computedDuration = 0;
    const segments = Array.isArray(transit.segments) ? transit.segments : [];
    for (const rawSegment of segments) {
      if (!isRecord(rawSegment)) continue;
      const walking = isRecord(rawSegment.walking) ? rawSegment.walking : null;
      if (walking !== null) {
        const walkPolylines = collectStepPolylines(walking.steps);
        const walkDistance = num(walking.distance);
        const walkDuration = num(walking.duration);
        computedDistance += walkDistance;
        computedDuration += walkDuration;
        if (walkPolylines.length > 0) {
          polylines.push(...walkPolylines);
          const from = firstPoint(walkPolylines) ?? parsePoint(str(walking.origin));
          const to = lastPoint(walkPolylines) ?? parsePoint(str(walking.destination));
          legs.push({
            mode: "walking",
            name: "步行",
            distanceMeters: walkDistance,
            durationSeconds: walkDuration,
            polylines: walkPolylines,
            stations: [],
            from,
            to,
          });
        }
      }
      const bus = isRecord(rawSegment.bus) ? rawSegment.bus : null;
      const buslines = bus !== null && Array.isArray(bus.buslines) ? bus.buslines : [];
      const busline = isRecord(buslines[0]) ? buslines[0] : null;
      if (busline !== null) {
        const linePolyline = parsePolyline(str(busline.polyline));
        const mode = classifyBusline(str(busline.type), str(busline.name));
        const stations = parseBusStations(busline);
        const lineName =
          str(busline.name) || (mode === "subway" ? "地铁" : mode === "railway" ? "铁路" : "公交");
        const lineDistance = num(busline.distance);
        const lineDuration = num(busline.duration);
        computedDistance += lineDistance;
        computedDuration += lineDuration;
        if (linePolyline.length >= 2) polylines.push(linePolyline);
        names.push(lineName);
        legs.push({
          mode,
          name: lineName,
          distanceMeters: lineDistance,
          durationSeconds: lineDuration,
          polylines: linePolyline.length >= 2 ? [linePolyline] : [],
          stations,
          from:
            stations.find((station) => station.role === "departure")?.location ??
            firstPoint([linePolyline]),
          to:
            stations.find((station) => station.role === "arrival")?.location ??
            lastPoint([linePolyline]),
        });
      }
      const railway = isRecord(rawSegment.railway) ? rawSegment.railway : null;
      if (railway !== null) {
        const railwayName = str(railway.name);
        const railwayPolyline = parsePolyline(str(railway.polyline));
        const railwayStops = Array.isArray(railway.via_stops) ? railway.via_stops : [];
        const hasRailwayData =
          railwayName !== "" || railwayPolyline.length >= 2 || railwayStops.length > 0;
        if (hasRailwayData) {
          const stations = parseBusStations(railway);
          const railwayDistance = num(railway.distance);
          const railwayDuration = num(railway.duration);
          computedDistance += railwayDistance;
          computedDuration += railwayDuration;
          if (railwayPolyline.length >= 2) {
            polylines.push(railwayPolyline);
            legs.push({
              mode: "railway",
              name: railwayName || "铁路",
              distanceMeters: railwayDistance,
              durationSeconds: railwayDuration,
              polylines: [railwayPolyline],
              stations,
              from:
                stations.find((station) => station.role === "departure")?.location ??
                firstPoint([railwayPolyline]),
              to:
                stations.find((station) => station.role === "arrival")?.location ??
                lastPoint([railwayPolyline]),
            });
          }
          if (railwayName !== "") names.push(railwayName);
        }
      }
    }
    const cost = isRecord(transit.cost) ? transit.cost : {};
    const distanceMeters = num(transit.distance) || computedDistance;
    const durationSeconds = num(transit.duration) || num(cost.duration) || computedDuration;
    return {
      mode: "transit",
      distanceMeters,
      durationSeconds,
      polylines,
      summary: names.length > 0 ? names.join(" → ") : "公共交通",
      legs,
    };
  }

  private async request(
    path: string,
    params: Record<string, string>,
    v4 = false,
  ): Promise<Record<string, unknown>> {
    const key = await this.settings.resolveKey();
    if (key === null) {
      throw new Error(
        "尚未配置高德地图 Key。请到「设置 → 地图与通勤」填写高德 Web 服务 Key。",
      );
    }
    const url = new URL(path, API_BASE);
    url.searchParams.set("key", key);
    for (const [name, value] of Object.entries(params)) {
      if (value !== "") url.searchParams.set(name, value);
    }

    // 新 Key 的 QPS 较低（连续定位 + 路线规划很容易撞上），限流类错误短暂退避重试；
    // 配额用完 / Key 无效这类错误不重试，直接给中文提示。
    const maxAttempts = 3;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const body = await this.fetchJson(url);
      let info: string | null = null;
      if (v4) {
        if (num(body.errcode) !== 0) {
          info = str(body.errmsg) || `ERRCODE_${String(body.errcode ?? "")}`;
        }
      } else if (str(body.status) !== "1") {
        info = str(body.info) || `UNKNOWN_${String(body.infocode ?? "")}`;
      }
      if (info === null) return body;
      if (attempt + 1 < maxAttempts && isRateLimitInfo(info)) {
        await delay(600 * (attempt + 1));
        continue;
      }
      throw mapApiError(info);
    }
    throw new Error("高德地图接口调用过于频繁，请稍后再试。");
  }

  private async fetchJson(url: URL): Promise<Record<string, unknown>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const response = await fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`高德地图接口请求失败（HTTP ${response.status}），请稍后再试。`);
      }
      const parsed: unknown = await response.json();
      return isRecord(parsed) ? parsed : {};
    } catch (cause) {
      if (controller.signal.aborted) {
        throw new Error("高德地图接口超时，请检查网络后重试。");
      }
      if (cause instanceof Error && cause.message.startsWith("高德地图接口")) throw cause;
      throw new Error(
        `高德地图接口请求失败，请检查网络后重试：${cause instanceof Error ? cause.message : String(cause)}`,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private remember<V>(cache: Map<string, V>, key: string, value: V, max: number): void {
    cache.set(key, value);
    if (cache.size > max) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }
}

function isRateLimitInfo(info: string): boolean {
  return /QPS|EXCEEDED_THE_LIMIT|ACCESS_TOO_FREQUENT|TOO_FREQUENT/i.test(info);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function mapApiError(info: string): Error {
  const hint = ERROR_HINTS[info];
  if (hint !== undefined) return new Error(hint);
  return new Error(`高德地图接口返回错误：${info}`);
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function num(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

function pointParam(point: GeoPoint): string {
  return `${point.lng},${point.lat}`;
}

function pointKey(point: GeoPoint): string {
  return `${point.lng.toFixed(6)},${point.lat.toFixed(6)}`;
}

function normalizeKey(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

function validPoint(value: unknown): GeoPoint | null {
  if (!isRecord(value)) return null;
  const lng = typeof value.lng === "number" ? value.lng : Number.NaN;
  const lat = typeof value.lat === "number" ? value.lat : Number.NaN;
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  if (lng < -180 || lng > 180 || lat < -90 || lat > 90) return null;
  return { lng, lat };
}

/** 高德的 polyline 是 "lng,lat;lng,lat" 形式的字符串。 */
export function parsePolyline(raw: string): GeoPoint[] {
  const points: GeoPoint[] = [];
  for (const pair of raw.split(";")) {
    const [lngText, latText] = pair.trim().split(",");
    if (lngText === undefined || latText === undefined) continue;
    const lng = Number(lngText);
    const lat = Number(latText);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    if (lng < -180 || lng > 180 || lat < -90 || lat > 90) continue;
    points.push({ lng, lat });
  }
  return points;
}

function parsePoint(raw: string): GeoPoint | null {
  const points = parsePolyline(raw);
  return points.length === 1 ? (points[0] ?? null) : null;
}

function pushPolyline(target: GeoPoint[][], raw: string): void {
  const points = parsePolyline(raw);
  if (points.length >= 2) target.push(points);
}

function firstPoint(polylines: GeoPoint[][]): GeoPoint | null {
  for (const line of polylines) {
    const first = line[0];
    if (first !== undefined) return first;
  }
  return null;
}

function lastPoint(polylines: GeoPoint[][]): GeoPoint | null {
  for (let i = polylines.length - 1; i >= 0; i -= 1) {
    const line = polylines[i];
    const last = line === undefined ? undefined : line[line.length - 1];
    if (last !== undefined) return last;
  }
  return null;
}

function classifyBusline(type: string, name: string): TransitLegMode {
  if (type !== "") {
    if (/地铁|轻轨|磁浮|有轨电车|城际|市域/.test(type)) return "subway";
    return "bus";
  }
  if (/地铁|轻轨|磁浮|有轨电车|城际|市域/.test(name)) return "subway";
  return "bus";
}

function parseStop(
  value: unknown,
  role: TransitStation["role"],
): TransitStation | null {
  if (!isRecord(value)) return null;
  const name = str(value.name);
  const location = parsePoint(str(value.location));
  if (name === "" || location === null) return null;
  return { name, location, role };
}

function parseBusStations(line: Record<string, unknown>): TransitStation[] {
  const stations: TransitStation[] = [];
  const seen = new Set<string>();
  const add = (station: TransitStation | null): void => {
    if (station === null) return;
    const key = `${station.name}|${pointKey(station.location)}`;
    if (seen.has(key)) return;
    seen.add(key);
    stations.push(station);
  };
  add(parseStop(line.departure_stop, "departure"));
  const via = Array.isArray(line.via_stops) ? line.via_stops : [];
  for (const stop of via) add(parseStop(stop, "via"));
  add(parseStop(line.arrival_stop, "arrival"));
  return stations;
}

function collectStepPolylines(steps: unknown): GeoPoint[][] {
  if (!Array.isArray(steps)) return [];
  const polylines: GeoPoint[][] = [];
  for (const step of steps) {
    if (!isRecord(step)) continue;
    pushPolyline(polylines, str(step.polyline));
  }
  return polylines;
}

function sumStepDistance(steps: unknown): number {
  if (!Array.isArray(steps)) return 0;
  let total = 0;
  for (const step of steps) {
    if (isRecord(step)) total += num(step.distance);
  }
  return total;
}
