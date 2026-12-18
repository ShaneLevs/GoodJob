import type { Job } from "@shared/types";

type LocationFields = Pick<Job, "mapUrl" | "locationDetail" | "baseLocation">;

/** Base地（如「杭州·余杭」）里的城市名：第一段非空文本（「杭州」）。 */
export function jobCityName(baseLocation: string): string {
  const first = baseLocation
    .replace(/[·•/]/g, " ")
    .split(/\s+/)
    .map((part) => part.trim())
    .find((part) => part !== "");
  return first ?? "";
}

/**
 * 地理编码用的完整地址：优先「城市 + 详细工作地点」；没有详细地址时退到 Base地。
 * 之前的顺序是「详细地址 + Base地（带 ·）」，百度 / 高德的关键字搜索很容易偏，
 * 这里改为城市在前、去掉分隔符。
 */
export function jobAddressForMap(job: LocationFields): string {
  const city = jobCityName(job.baseLocation);
  const detail = job.locationDetail.trim();
  const base = job.baseLocation
    .replace(/[·•/]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (detail === "") return base;
  if (city === "" || detail.includes(city)) return detail;
  return `${city}${detail}`;
}

/**
 * 岗位的地图跳转链接（外部浏览器兜底）。
 *
 * 优先用岗位自带的 mapUrl（招聘页的「查看地图 / 导航」，或百度地图 POI 详情页）；
 * 没有就按完整地址拼一个高德地图搜索链接——不需要 API Key。两处地点都为空时返回 null。
 */
export function jobMapUrl(job: LocationFields): string | null {
  const explicit = job.mapUrl.trim();
  if (explicit !== "") return explicit;
  const keyword = jobAddressForMap(job);
  if (keyword === "") return null;
  const url = new URL("https://uri.amap.com/search");
  url.searchParams.set("keyword", keyword);
  const city = jobCityName(job.baseLocation);
  if (city !== "") url.searchParams.set("city", city);
  return url.toString();
}

/** 「杭州·余杭 · 余杭区文一西路 969 号」这样的展示串：Base地 与详细地址都不为空才用分隔点。 */
export function formatJobLocation(job: LocationFields): string {
  const parts = [job.baseLocation.trim(), job.locationDetail.trim()].filter(
    (part) => part !== "",
  );
  return parts.join(" · ");
}
