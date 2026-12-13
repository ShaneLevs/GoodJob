import { createHash } from "node:crypto";
import { promises as dns } from "node:dns";
import fs from "node:fs";
import { isIP } from "node:net";
import path from "node:path";

import { protocol } from "electron";

/**
 * 站点图标（favicon）：链接前面那枚「浏览器标签页上的小图标」。
 *
 * 渲染层不直接访问外网（CSP 只放行 data:/blob:），所以统一走这里的伪协议：
 * `<img src="goodjob-favicon://www.zhipin.com/">`。协议处理器在 main 抓取 favicon
 * 并缓存到根目录 `cache/favicons/`；抓不到时返回内置的默认地球图标，
 * 这样 Markdown 里由 innerHTML 生成的链接也能自然回退，不需要额外脚本。
 *
 * 抓取纪律：
 * - 只请求 https，先试 `<origin>/favicon.ico`，失败再解析首页的 `<link rel="icon">`；
 * - 8 秒超时、单图标 512KB / 首页 256KB 上限，只接受真正的图片（按魔数判断）；
 * - 拒绝本机 / 内网地址（含 DNS 解析结果），避免 Agent 生成的链接把 main 当内网代理；
 * - 磁盘缓存 14 天、失败记忆 1 小时；断网时用旧缓存，没有旧缓存就用默认图标。
 */

/** 伪协议名：渲染层拼 `<img src>` 与 CSP 的 img-src 都要用到。 */
export const FAVICON_SCHEME = "goodjob-favicon";

const FRESH_MS = 14 * 24 * 60 * 60 * 1000;
/** 抓取失败后 1 小时内不再重试，避免每次渲染都打一遍站点。 */
const MISS_TTL_MS = 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8_000;
const HTML_TIMEOUT_MS = 6_000;
const MAX_ICON_BYTES = 512 * 1024;
const MAX_HTML_BYTES = 256 * 1024;
const USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

interface Icon {
  data: Buffer;
  contentType: string;
  at: number;
}

/** 取不到站点图标（或链接不是 http(s)）时的兜底：中性灰的地球，深浅底色下都看得清。 */
const DEFAULT_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" fill="none"><rect width="32" height="32" rx="8" fill="#e8ecf1"/><circle cx="16" cy="16" r="7.6" stroke="#7c8798" stroke-width="2"/><path d="M8.4 16h15.2M16 8.4c3.1 3.1 3.1 12.1 0 15.2M16 8.4c-3.1 3.1-3.1 12.1 0 15.2" stroke="#7c8798" stroke-width="2" stroke-linecap="round"/></svg>`;

const DEFAULT_ICON: Icon = {
  data: Buffer.from(DEFAULT_ICON_SVG, "utf8"),
  contentType: "image/svg+xml; charset=utf-8",
  at: 0,
};

/**
 * 伪协议必须在 app ready 之前登记为 privileged：standard + secure 才能在文件 /
 * https 页面里当普通图片加载，不被当成不安全来源。
 */
export function registerFaviconScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: FAVICON_SCHEME,
      privileges: { standard: true, secure: true },
    },
  ]);
}

/** ready 之后调用：把 `goodjob-favicon://<host>/` 接到抓取 + 磁盘缓存上。 */
export function installFaviconProtocol(cacheDir: string): void {
  const store = new FaviconStore(cacheDir);
  protocol.handle(FAVICON_SCHEME, (request) => store.respond(request.url));
}

class FaviconStore {
  private readonly dir: string;
  /** 本次运行内的图标缓存：命中后不再碰磁盘。 */
  private readonly memory = new Map<string, Icon>();
  /** 同一站点的并发请求只抓一次（一屏里可能有好几个同域链接）。 */
  private readonly inflight = new Map<string, Promise<Icon | null>>();
  /** 失败记忆：到期前直接回默认图标。 */
  private readonly misses = new Map<string, number>();

  constructor(dir: string) {
    this.dir = dir;
  }

  async respond(rawUrl: string): Promise<Response> {
    const origin = originOf(rawUrl);
    if (origin === null) return iconResponse(DEFAULT_ICON);
    const icon = await this.resolve(origin);
    return iconResponse(icon ?? DEFAULT_ICON);
  }

  private async resolve(origin: string): Promise<Icon | null> {
    const cached = this.memory.get(origin);
    if (cached !== undefined) return cached;

    const missUntil = this.misses.get(origin);
    if (missUntil !== undefined && Date.now() < missUntil) return null;

    const running = this.inflight.get(origin);
    if (running !== undefined) return await running;

    const task = this.load(origin).finally(() => this.inflight.delete(origin));
    this.inflight.set(origin, task);
    return await task;
  }

  private async load(origin: string): Promise<Icon | null> {
    const file = this.cacheFile(origin);
    const disk = readDisk(file);
    if (disk !== null && Date.now() - disk.at < FRESH_MS) {
      this.memory.set(origin, disk);
      return disk;
    }

    const fetched = await fetchIcon(origin);
    if (fetched !== null) {
      this.memory.set(origin, fetched);
      writeDisk(file, fetched.data);
      return fetched;
    }

    if (disk !== null) {
      // 断网 / 站点改版：旧图标总比默认地球有用。
      this.memory.set(origin, disk);
      return disk;
    }
    this.misses.set(origin, Date.now() + MISS_TTL_MS);
    return null;
  }

  private cacheFile(origin: string): string {
    const hash = createHash("sha1").update(origin).digest("hex");
    return path.join(this.dir, `${hash}.img`);
  }
}

/** `goodjob-favicon://host/` → `https://host`（只认规范域名与端口，IP / 内网在后一步再拒）。 */
function originOf(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== `${FAVICON_SCHEME}:`) return null;
    const host = url.host.toLowerCase();
    if (host === "" || !/^[a-z0-9.-]+(?::\d+)?$/.test(host)) return null;
    return `https://${host}`;
  } catch {
    return null;
  }
}

async function fetchIcon(origin: string): Promise<Icon | null> {
  const direct = await fetchImage(`${origin}/favicon.ico`);
  if (direct !== null) return direct;

  const iconUrls = await discoverIconUrls(new URL(`${origin}/`));
  for (const iconUrl of iconUrls.slice(0, 4)) {
    const icon = await fetchImage(iconUrl);
    if (icon !== null) return icon;
  }
  return null;
}

/** 首页里的 `<link rel="icon">`：按声明的尺寸从大到小排，优先大图（缩小后更清楚）。 */
async function discoverIconUrls(site: URL): Promise<string[]> {
  try {
    const response = await safeFetch(site.toString(), {
      headers: {
        accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
        "user-agent": USER_AGENT,
      },
      signal: AbortSignal.timeout(HTML_TIMEOUT_MS),
    });
    if (response === null || !response.ok) return [];

    const finalUrl = new URL(response.url === "" ? site : response.url);
    const html = (await readCapped(response, MAX_HTML_BYTES, true))?.toString("utf8") ?? "";
    return iconHrefs(html, finalUrl);
  } catch {
    return [];
  }
}

function iconHrefs(html: string, base: URL): string[] {
  const candidates: Array<{ href: string; score: number; order: number }> = [];
  let order = 0;
  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    const rel = attribute(tag, "rel")?.toLowerCase() ?? "";
    const tokens = rel.split(/\s+/);
    const standard = tokens.includes("icon");
    // apple-touch-icon 常见于没有 favicon 的站点：作低优先级候选。
    const apple = tokens.includes("apple-touch-icon");
    if (!standard && !apple) continue;
    const raw = attribute(tag, "href");
    if (raw === null || raw.trim() === "" || raw.startsWith("data:")) continue;

    let href: string;
    try {
      const resolved = new URL(raw.trim(), base);
      if (resolved.protocol !== "https:" && resolved.protocol !== "http:") continue;
      href = resolved.toString();
    } catch {
      continue;
    }

    const sizes = (attribute(tag, "sizes") ?? "").toLowerCase();
    const largest = Math.max(
      0,
      ...sizes
        .split(/\s+/)
        .map((size) => Number.parseInt(size.split("x")[0] ?? "", 10))
        .filter((value) => Number.isFinite(value)),
    );
    // 先按类型分组，再在同组里挑大图；小数部分不改变组别。
    const score = (standard ? 1000 : 500) + Math.min(largest, 512) / 1024;
    candidates.push({ href, score, order: order++ });
  }

  return candidates
    .sort((left, right) => right.score - left.score || left.order - right.order)
    .map((candidate) => candidate.href);
}

function attribute(tag: string, name: string): string | null {
  const pattern = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i");
  const match = pattern.exec(tag);
  if (match === null) return null;
  const value = match[1] ?? match[2] ?? match[3];
  return value === undefined ? null : value;
}

/** 下载一枚图标：跟随跳转（逐跳校验内网）、校验魔数，失败返回 null。 */
async function fetchImage(rawUrl: string): Promise<Icon | null> {
  try {
    const response = await safeFetch(rawUrl, {
      headers: {
        accept: "image/avif,image/webp,image/png,image/svg+xml,image/*,*/*;q=0.8",
        "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
        "user-agent": USER_AGENT,
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (response === null || !response.ok) return null;

    const data = await readCapped(response, MAX_ICON_BYTES, false);
    if (data === null || data.length === 0) return null;
    const contentType = imageTypeOf(data);
    if (contentType === null) return null;
    return { data, contentType, at: Date.now() };
  } catch {
    return null;
  }
}

/**
 * 手动跟随跳转：每一跳都先确认目标仍是公网 http(s)。
 * 用 `redirect: "follow"` 的话，站点可以 302 到内网地址，主进程会替它发请求。
 */
async function safeFetch(rawUrl: string, init: RequestInit): Promise<Response | null> {
  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return null;
  }

  for (let hop = 0; hop < 5; hop++) {
    if (target.protocol !== "https:" && target.protocol !== "http:") return null;
    if (!(await isPublicHost(target.hostname))) return null;

    const response = await fetch(target, { ...init, redirect: "manual" });
    if (response.status < 300 || response.status >= 400) return response;
    const location = response.headers.get("location");
    if (location === null) return null;
    try {
      target = new URL(location, target);
    } catch {
      return null;
    }
  }
  return null;
}

/** 按魔数判断图片类型：很多站点把 .ico 当 octet-stream 发，不能只看响应头。 */
function imageTypeOf(data: Buffer): string | null {
  if (data.length >= 4 && data[0] === 0x00 && data[1] === 0x00 && data[2] === 0x01 && data[3] === 0x00) {
    return "image/x-icon";
  }
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return "image/png";
  }
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (data.length >= 6) {
    const head = data.subarray(0, 6).toString("latin1");
    if (head === "GIF87a" || head === "GIF89a") return "image/gif";
  }
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString("latin1") === "RIFF" &&
    data.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "image/webp";
  }
  if (data.length >= 12 && data.subarray(4, 8).toString("latin1") === "ftyp") {
    const brand = data.subarray(8, 12).toString("latin1");
    if (brand === "avif" || brand === "avis") return "image/avif";
  }
  if (data.length >= 2 && data[0] === 0x42 && data[1] === 0x4d) return "image/bmp";
  const text = data.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  if ((text.startsWith("<svg") || text.startsWith("<?xml")) && text.includes("<svg")) {
    return "image/svg+xml";
  }
  return null;
}

/** 读响应体并限制大小：图标超限直接失败；HTML 超限只读前一段（<head> 就够了）。 */
async function readCapped(
  response: Response,
  limit: number,
  allowTruncate: boolean,
): Promise<Buffer | null> {
  if (response.body === null) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value === undefined) continue;
      total += value.byteLength;
      if (total > limit) {
        if (!allowTruncate) {
          await reader.cancel();
          return null;
        }
        const remaining = value.byteLength - (total - limit);
        if (remaining > 0) chunks.push(value.subarray(0, remaining));
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  return Buffer.concat(chunks);
}

/** 只放行公网域名：IP 字面量、本机 / 内网别名与解析到内网的域名一律拒绝。 */
async function isPublicHost(hostname: string): Promise<boolean> {
  const name = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (name === "") return false;
  if (
    name === "localhost" ||
    name.endsWith(".localhost") ||
    name.endsWith(".local") ||
    name.endsWith(".internal") ||
    name.endsWith(".home.arpa")
  ) {
    return false;
  }

  const bare = name.replace(/^\[|\]$/g, "");
  if (isIP(bare) !== 0) return !isPrivateAddress(bare);

  try {
    const records = await dns.lookup(name, { all: true, verbatim: true });
    if (records.length === 0) return false;
    return records.every((record) => !isPrivateAddress(record.address));
  } catch {
    return false;
  }
}

function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) {
    const parts = address.split(".").map((part) => Number.parseInt(part, 10));
    const [a, b] = parts;
    if (a === undefined || b === undefined) return true;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  if (version === 6) {
    const lower = address.toLowerCase();
    if (lower === "::" || lower === "::1") return true;
    if (
      lower.startsWith("fe8") ||
      lower.startsWith("fe9") ||
      lower.startsWith("fea") ||
      lower.startsWith("feb")
    ) {
      return true;
    }
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true;
    // IPv4-mapped（::ffff:10.0.0.1 / ::ffff:7f00:1）：统一当内网，不做十六进制拆解。
    if (lower.startsWith("::ffff:")) return true;
    return false;
  }
  return true;
}

function readDisk(file: string): Icon | null {
  try {
    const stat = fs.statSync(file);
    const data = fs.readFileSync(file);
    if (data.length === 0) return null;
    const contentType = imageTypeOf(data);
    if (contentType === null) return null;
    return { data, contentType, at: stat.mtimeMs };
  } catch {
    return null;
  }
}

function writeDisk(file: string, data: Buffer): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, data, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
  } catch {
    // 缓存写不进去不影响本次显示；下次再抓即可。
  }
}

function iconResponse(icon: Icon): Response {
  return new Response(new Uint8Array(icon.data), {
    headers: {
      "content-type": icon.contentType,
      "cache-control": "public, max-age=86400",
      "x-content-type-options": "nosniff",
    },
  });
}
