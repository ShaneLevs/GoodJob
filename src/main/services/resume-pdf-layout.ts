import {
  RESUME_PDF_RANGES,
  normalizeResumePdfSettings,
  type PdfFitResult,
  type ResumePdfSettings,
} from "@shared/types";

/**
 * 简历 PDF 版式的纯函数部分：页数解析 + 「压到一页」的参数搜索。
 * 不 import electron，冒烟脚本可以 jiti 直跑（渲染交给调用方注入 `measure`）。
 */

/** 测量一档设置会排出多少页（main 里是真实 printToPDF 后数页）。 */
export type PdfPageMeasure = (settings: ResumePdfSettings) => Promise<number>;

function round(value: number, step: number): number {
  const digits = step < 1 ? String(step).split(".")[1]?.length ?? 0 : 0;
  return Number(value.toFixed(digits));
}

function ascendingValues(min: number, max: number, step: number): number[] {
  const values: number[] = [];
  for (let value = min; value <= max + step / 2; value += step) {
    values.push(round(Math.min(max, value), step));
  }
  return values;
}

/** 从 PDF 字节里数页对象；Chromium 的 PDF 每页一个 `/Type /Page`。 */
export function countPdfPages(data: Uint8Array): number {
  const text = Buffer.from(data).toString("latin1");
  const pages = text.match(/\/Type\s*\/Page\b/g);
  if (pages !== null && pages.length > 0) return pages.length;
  // 兜底：页树根上的 `/Count n`（对象流里的 PDF 可能没有明文页对象）。
  const counts = Array.from(text.matchAll(/\/Count\s+(\d+)/g)).map((match) =>
    Number(match[1]),
  );
  return counts.length > 0 ? Math.max(...counts) : 0;
}

interface SearchOutcome {
  settings: ResumePdfSettings;
  pages: number;
}

/**
 * 在 [min, 当前值] 里找**最大**的一档仍能排进 1 页的设置。
 * 到最小值仍压不到 1 页时返回最小档的页数（调用方决定是否继续下一类参数）。
 */
async function shrinkNumeric(
  current: ResumePdfSettings,
  key: "fontSize" | "lineHeight" | "blockGap",
  measure: (settings: ResumePdfSettings) => Promise<number>,
  cache: Map<string, number>,
): Promise<SearchOutcome | null> {
  const range = RESUME_PDF_RANGES[key];
  const currentValue = current[key];
  if (currentValue <= range.min) return null;
  const values = ascendingValues(range.min, currentValue, range.step);
  const withValue = (value: number): ResumePdfSettings => ({ ...current, [key]: value });

  const cachedMeasure = async (settings: ResumePdfSettings): Promise<number> => {
    const cacheKey = JSON.stringify(settings);
    const hit = cache.get(cacheKey);
    if (hit !== undefined) return hit;
    const pages = await measure(settings);
    cache.set(cacheKey, pages);
    return pages;
  };

  // 先看下界：下界都压不进 1 页就整档落到下界，换下一类参数。
  const minPages = await cachedMeasure(withValue(range.min));
  if (minPages > 1) {
    return { settings: withValue(range.min), pages: minPages };
  }

  let low = 0;
  let high = values.length - 1;
  let best = 0;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const pages = await cachedMeasure(withValue(values[mid]!));
    if (pages <= 1) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return { settings: withValue(values[best]!), pages: 1 };
}

/** 页边距按「向 10mm 收敛的比例」压缩：0 = 四边都是下界，1 = 原样。 */
async function shrinkMargins(
  current: ResumePdfSettings,
  measure: (settings: ResumePdfSettings) => Promise<number>,
  cache: Map<string, number>,
): Promise<SearchOutcome | null> {
  const min = RESUME_PDF_RANGES.marginMm.min;
  const margins = current.margins;
  const atMin = margins.top === min && margins.right === min && margins.bottom === min && margins.left === min;
  if (atMin) return null;

  const applyFactor = (factor: number): ResumePdfSettings => {
    const side = (value: number): number =>
      round(min + (value - min) * factor, RESUME_PDF_RANGES.marginMm.step);
    return {
      ...current,
      margins: {
        top: side(margins.top),
        right: side(margins.right),
        bottom: side(margins.bottom),
        left: side(margins.left),
      },
    };
  };
  const cachedMeasure = async (settings: ResumePdfSettings): Promise<number> => {
    const cacheKey = JSON.stringify(settings);
    const hit = cache.get(cacheKey);
    if (hit !== undefined) return hit;
    const pages = await measure(settings);
    cache.set(cacheKey, pages);
    return pages;
  };

  const factors = ascendingValues(0, 1, 0.1);
  const zeroPages = await cachedMeasure(applyFactor(0));
  if (zeroPages > 1) return { settings: applyFactor(0), pages: zeroPages };

  let low = 0;
  let high = factors.length - 1;
  let best = 0;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const pages = await cachedMeasure(applyFactor(factors[mid]!));
    if (pages <= 1) {
      best = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return { settings: applyFactor(factors[best]!), pages: 1 };
}

/**
 * 「压到一页」：按 字号 → 行高 → 段间距 → 页边距 的顺序收敛。
 *
 * - 已经 1 页：原样返回（fitted = true）。
 * - 能压到 1 页：返回收敛后的设置（fitted = true）。
 * - 到下界仍压不到：回退用户原来的设置，返回原页数（fitted = false）。
 */
export async function fitResumePdfToOnePage(
  original: ResumePdfSettings,
  measure: PdfPageMeasure,
): Promise<PdfFitResult> {
  const start = normalizeResumePdfSettings(original);
  const cache = new Map<string, number>();
  const originalPages = await measure(start);
  if (originalPages <= 1) {
    return { settings: start, pages: originalPages, fitted: true };
  }

  let current = start;
  let pages = originalPages;

  const steps: ((
    settings: ResumePdfSettings,
  ) => Promise<SearchOutcome | null>)[] = [
    (settings) => shrinkNumeric(settings, "fontSize", measure, cache),
    (settings) => shrinkNumeric(settings, "lineHeight", measure, cache),
    (settings) => shrinkNumeric(settings, "blockGap", measure, cache),
    (settings) => shrinkMargins(settings, measure, cache),
  ];

  for (const step of steps) {
    if (pages <= 1) break;
    const outcome = await step(current);
    if (outcome === null) continue;
    current = outcome.settings;
    pages = outcome.pages;
  }

  if (pages <= 1) {
    // 压实后的设置必须保住「已自定义」语义：用户是在已保存设置上继续压的。
    return {
      settings: { ...current, customized: true },
      pages,
      fitted: true,
    };
  }
  return { settings: start, pages: originalPages, fitted: false };
}
