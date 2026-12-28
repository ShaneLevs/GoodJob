/*
 * —— 岗位身份（P6-B）——
 *
 * 同一岗位会被反复建档：用户手点一次、Agent 抓 JD 一次、自动搜索回填一次。
 * 判重不能靠标题（同名岗位很多），要靠平台 + 平台内 id 或归一化后的链接。
 *
 * 纯函数、零依赖（除 @shared/types 的类型），可在 jiti 冒烟里直跑。
 *
 * 口径（对齐 BossHunter 的 `INSERT OR IGNORE ON (source_platform, source_job_id)`）：
 * - 身份优先用 `平台 + 平台内 id`；
 * - 没有平台 id 时退回归一化 URL；
 * - 两者都没有（手工录入）→ 无身份，**永不判重**（宁可重复，也不要把两条人工记录合并）。
 * - 不做跨平台归一：同一岗位在 BOSS / 智联各存一行，是 BossHunter 也接受的口径。
 */

/** 已知招聘站的 host 后缀 → 平台名。第一个匹配的生效（越具体越靠前）。 */
const PLATFORM_HOSTS: { suffix: string; platform: string }[] = [
  { suffix: "zhipin.com", platform: "zhipin" },
  { suffix: "liepin.com", platform: "liepin" },
  { suffix: "51job.com", platform: "51job" },
  { suffix: "zhaopin.com", platform: "zhaopin" },
  { suffix: "lagou.com", platform: "lagou" },
  { suffix: "maimai.cn", platform: "maimai" },
  { suffix: "linkedin.com", platform: "linkedin" },
  { suffix: "indeed.com", platform: "indeed" },
  { suffix: "kanzhun.com", platform: "kanzhun" },
];

/** 追踪参数：只影响归因，不改变「是哪个岗位」，判重前一律丢掉。 */
const TRACKING_PARAMS = new Set([
  "from",
  "ka",
  "source",
  "spm",
  "ref",
  "share",
  "sharefrom",
  "sharesource",
  "channel",
  "trackid",
  "traceid",
  "lid",
  "sessionid",
  // BOSS 的 securityId 是每次会话重新签发的加密串：同一条岗位每次不同，留着会让归一化失效。
  "securityid",
]);

/**
 * 各平台的「岗位 id 在哪个参数里 / 在路径的哪一段」。
 *
 * BOSS 直聘有三种形态：`/job_detail/<id>.html`、`/job_detail/?securityId=<id>`、
 * 以及小程序用的 `jobId=<id>`；后者的 securityId 是加密串，同一条岗位每次不同，
 * 所以优先用路径里的数字 id。
 */
const PLATFORM_ID_RULES: Record<string, { path?: RegExp; params?: string[] }> = {
  zhipin: { path: /\/job_detail\/([A-Za-z0-9_-]{4,})\.html?/i, params: ["jobid", "securityid"] },
  liepin: { path: /\/job\/(\d{4,})\.shtml/i, params: ["jobid", "dqs"] },
  // 51job 有两种路径：新版 `/job/<id>.html`、旧版 `/<city>/<id>.html`。
  "51job": { path: /\/(?:job|pcjob|[^/]+)\/(\d{4,})(?:\.html?)?/i, params: ["jobid"] },
  zhaopin: { path: /\/jobdetail\/([A-Za-z0-9]{4,})/i, params: ["jobid", "number"] },
  lagou: { path: /\/jobs\/(\d{4,})\.html/i, params: ["positionid"] },
};

/** 已知平台 → 平台名；未知 host 返回空字符串（= 不参与判重）。 */
export function platformOfHost(host: string): string {
  const normalized = host.trim().toLowerCase().replace(/^www\./, "");
  if (normalized === "") return "";
  for (const { suffix, platform } of PLATFORM_HOSTS) {
    if (normalized === suffix || normalized.endsWith(`.${suffix}`)) return platform;
  }
  return "";
}

function parseUrl(raw: string): URL | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  // 用户常贴不带协议的链接；补一个 https 再解析，失败就当没有。
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    return new URL(candidate);
  } catch {
    return null;
  }
}

/**
 * 链接归一化：小写 host、去 `www.`、丢 fragment、丢追踪参数、其余参数按 key 排序。
 * 归一化不了的（空串 / 非 URL）返回空字符串。
 */
export function normalizeJobUrl(raw: string): string {
  const parsed = parseUrl(raw);
  if (parsed === null) return "";
  const host = parsed.host.toLowerCase().replace(/^www\./, "");
  if (host === "") return "";

  const params = [...parsed.searchParams.entries()]
    .filter(([key]) => {
      const lower = key.toLowerCase();
      return !lower.startsWith("utm_") && !TRACKING_PARAMS.has(lower);
    })
    .sort(([left], [right]) => left.localeCompare(right));

  const path = parsed.pathname.replace(/\/+$/, "");
  const query = params.map(([key, value]) => `${key}=${value}`).join("&");
  return `${host}${path}${query === "" ? "" : `?${query}`}`;
}

/** 从链接里取平台内岗位 id；取不到返回空字符串。 */
export function platformJobId(url: string, platform: string): string {
  const parsed = parseUrl(url);
  if (parsed === null) return "";
  const rule = PLATFORM_ID_RULES[platform];
  if (rule === undefined) return "";

  if (rule.path !== undefined) {
    const hit = rule.path.exec(parsed.pathname);
    if (hit?.[1] !== undefined) return hit[1];
  }
  const params = new Map<string, string>();
  for (const [key, value] of parsed.searchParams.entries()) {
    params.set(key.toLowerCase(), value);
  }
  for (const name of rule.params ?? []) {
    const value = params.get(name);
    if (value !== undefined && value.trim() !== "") return value.trim();
  }
  return "";
}

/** 一条记录的判重身份：平台 id 优先，其次归一化 URL；都没有返回 null。 */
export interface JobIdentity {
  /** `platform:jobId` 或 `url:<normalized>`；直接当索引 key 用。 */
  key: string;
  kind: "platform" | "url";
}

export function jobIdentity(input: {
  url: string;
  sourcePlatform?: string;
  sourceJobId?: string;
}): JobIdentity | null {
  const platform = (input.sourcePlatform ?? "").trim().toLowerCase();
  const jobId = (input.sourceJobId ?? "").trim();
  if (platform !== "" && jobId !== "") {
    return { key: `platform:${platform}:${jobId}`, kind: "platform" };
  }
  const normalized = normalizeJobUrl(input.url);
  if (normalized !== "") return { key: `url:${normalized}`, kind: "url" };
  return null;
}

/**
 * 建档时的身份推导：从链接现算平台与平台内 id（旧数据与手工补链接都走这里）。
 * 已知招聘站归到平台 key；其他有效链接归为「企业官网」（official），
 * 解析不出域名的空链接 / 非法链接仍为手工录入（空串）。
 */
export function deriveSource(url: string): { sourcePlatform: string; sourceJobId: string } {
  const parsed = parseUrl(url);
  const host = parsed?.host ?? "";
  if (host === "") return { sourcePlatform: "", sourceJobId: "" };
  const platform = platformOfHost(host);
  if (platform === "") return { sourcePlatform: "official", sourceJobId: "" };
  return { sourcePlatform: platform, sourceJobId: platformJobId(url, platform) };
}
