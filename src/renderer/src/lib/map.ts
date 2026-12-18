import type { CommuteMode } from "@shared/types";

export const COMMUTE_MODES: readonly { value: CommuteMode; label: string }[] = [
  { value: "transit", label: "公共交通" },
  { value: "bicycling", label: "骑行" },
  { value: "driving", label: "驾车" },
];

export function commuteModeLabel(mode: CommuteMode): string {
  return COMMUTE_MODES.find((item) => item.value === mode)?.label ?? "公共交通";
}

/** 城市名归一化：「杭州市」「杭州·余杭」「杭州」都归到 `杭州`，用于判断是否跨城。 */
export function normalizeCityKey(city: string): string {
  const compact = city.normalize("NFKC").toLowerCase().replace(/[\s\u3000]+/g, "");
  const first = compact.split(/[·•/,，]/)[0] ?? compact;
  return first.replace(/市$/u, "");
}

/** 居住地与工作地是否明确不在同一城市（任意一方没解析出城市时不拦）。 */
export function citiesDiffer(a: string, b: string): boolean {
  const left = normalizeCityKey(a);
  const right = normalizeCityKey(b);
  return left !== "" && right !== "" && left !== right;
}

/** 距离：米 → "800 米" / "1.2 公里" / "12 公里"。 */
export function formatMapDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return "—";
  if (meters < 1000) return `${Math.round(meters)} 米`;
  const km = meters / 1000;
  if (km < 100) return `${km.toFixed(1).replace(/\.0$/, "")} 公里`;
  return `${Math.round(km)} 公里`;
}

/** 耗时：秒 → "8 分钟" / "1 小时 10 分钟" / "2 小时 5 分钟"。 */
export function formatMapDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分钟`;
}
