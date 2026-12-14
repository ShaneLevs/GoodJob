import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/**
 * 本机可用字体族（只给简历 PDF 的字体下拉用）。
 *
 * Electron 没有跨平台的字体枚举 API，这里按系统调现成命令：
 *   - macOS：`system_profiler SPFontsDataType -json`（typefaces[].family）
 *   - Windows：PowerShell + System.Drawing 的 InstalledFontCollection
 *   - Linux：`fc-list : family`
 * 结果进程内缓存（字体安装后重启应用即可刷新）；命令失败 / 超时回落到常见字体表。
 */

const FALLBACK_FONTS = [
  "PingFang SC",
  "Hiragino Sans GB",
  "Microsoft YaHei",
  "Noto Sans CJK SC",
  "Source Han Sans SC",
  "SimSun",
  "Arial",
  "Helvetica",
  "Times New Roman",
  "Georgia",
  "Verdana",
  "Courier New",
];

let cache: string[] | null = null;
let pending: Promise<string[]> | null = null;

async function run(command: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync(command, args, {
    timeout: 20_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  return stdout;
}

async function listMacFonts(): Promise<string[]> {
  const raw = await run("/usr/sbin/system_profiler", ["SPFontsDataType", "-json"]);
  const parsed: unknown = JSON.parse(raw);
  const families = new Set<string>();
  const items =
    typeof parsed === "object" && parsed !== null && "SPFontsDataType" in parsed
      ? (parsed as { SPFontsDataType: unknown }).SPFontsDataType
      : null;
  if (Array.isArray(items)) {
    for (const item of items) {
      if (typeof item !== "object" || item === null) continue;
      const typefaces = (item as { typefaces?: unknown }).typefaces;
      if (!Array.isArray(typefaces)) continue;
      for (const face of typefaces) {
        if (typeof face !== "object" || face === null) continue;
        const family = (face as { family?: unknown }).family;
        if (typeof family === "string" && family.trim() !== "") {
          families.add(family.trim());
        }
      }
    }
  }
  return [...families];
}

async function listWindowsFonts(): Promise<string[]> {
  const script =
    "Add-Type -AssemblyName System.Drawing; " +
    "(New-Object System.Drawing.Text.InstalledFontCollection).Families | " +
    "ForEach-Object { $_.Name }";
  const raw = await run("powershell.exe", [
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    script,
  ]);
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

async function listLinuxFonts(): Promise<string[]> {
  const raw = await run("fc-list", [":", "family"]);
  const families = new Set<string>();
  for (const line of raw.split(/\r?\n/)) {
    for (const family of line.split(",")) {
      const trimmed = family.trim();
      if (trimmed !== "") families.add(trimmed);
    }
  }
  return [...families];
}

function sortFonts(fonts: string[]): string[] {
  return [...new Set(fonts)].sort((a, b) => a.localeCompare(b, "zh-Hans-CN"));
}

export async function listSystemFonts(): Promise<string[]> {
  if (cache !== null) return cache;
  if (pending !== null) return pending;
  pending = (async () => {
    try {
      const fonts =
        process.platform === "darwin"
          ? await listMacFonts()
          : process.platform === "win32"
            ? await listWindowsFonts()
            : await listLinuxFonts();
      const merged = fonts.length > 0 ? fonts : FALLBACK_FONTS;
      cache = sortFonts(merged);
    } catch {
      cache = sortFonts(FALLBACK_FONTS);
    } finally {
      pending = null;
    }
    return cache;
  })();
  return pending;
}
