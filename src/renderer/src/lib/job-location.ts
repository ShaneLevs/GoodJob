import type { Job } from "@shared/types";

type LocationFields = Pick<Job, "mapUrl" | "locationDetail" | "baseLocation">;

/**
 * 岗位的地图跳转链接。
 *
 * 优先用岗位自带的 mapUrl（招聘页的「查看地图 / 导航」，或 Agent 在百度地图
 * 搜到的 POI 详情页）；没有就用详细工作地点（缺省时用 Base地）拼一个百度地图
 * 搜索链接——不需要 API Key。两处地点都为空时返回 null（界面不显示入口）。
 */
export function jobMapUrl(job: LocationFields): string | null {
  const explicit = job.mapUrl.trim();
  if (explicit !== "") return explicit;
  const keyword = [job.locationDetail, job.baseLocation]
    .map((part) => part.trim())
    .filter((part) => part !== "")
    .join(" ");
  if (keyword === "") return null;
  return `https://map.baidu.com/search/${encodeURIComponent(keyword)}`;
}

/** 「杭州·余杭 · 余杭区文一西路 969 号」这样的展示串：Base地 与详细地址都不为空才用分隔点。 */
export function formatJobLocation(job: LocationFields): string {
  const parts = [job.baseLocation.trim(), job.locationDetail.trim()].filter(
    (part) => part !== "",
  );
  return parts.join(" · ");
}
