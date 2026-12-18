/**
 * P34 Token 用量统计冒烟（jiti 直跑 src/main 与 renderer 纯函数，不启动 Electron）。
 *
 * 覆盖：
 * 1. usage 归一化：AI SDK v7 嵌套形态（inputTokens.noCache / cacheRead / cacheWrite）、
 *    高层数字形态、缺失 / 非法值兜底；
 * 2. 记账与合并：按工作空间落盘 `usage.json`（0600）、多工作空间合并、同日同模型累加、
 *    重载后从磁盘恢复、请求次数递增；
 * 3. 渲染层统计：日期筛选（默认空 = 全部、反向区间为空）、顶部 4 项汇总、缓存命中率、
 *    各模型总量排序、热力图分档与月份标签、趋势序列补 0、紧凑数字格式。
 *
 * 运行：node scripts/p34-usage-stats-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const {
  initUsageStats,
  normalizeModelUsage,
  recordModelUsage,
  flushUsageStats,
  readUsageStats,
} = await jiti.import("../src/main/services/usage-stats.ts");
const { setLogWorkspace } = await jiti.import("../src/main/logging/service.ts");
const { workspacePaths } = await jiti.import("../src/main/workspace/paths.ts");
const {
  buildUsageHeatmap,
  buildUsageTrend,
  filterUsageDays,
  formatCompactTokenCount,
  formatPercent,
  partPercent,
  summarizeUsage,
} = await jiti.import("../src/renderer/src/lib/usage-stats.ts");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p34-"));
const wsA = "ws_usageaaaaaa";
const wsB = "ws_usagebbbbbb";
const at = new Date(2026, 11, 18, 10, 0, 0).getTime();

try {
  console.log("① usage 归一化");
  assert.deepEqual(
    normalizeModelUsage({
      inputTokens: { total: 1000, noCache: 700, cacheRead: 250, cacheWrite: 50 },
      outputTokens: { total: 200, text: 150, reasoning: 50 },
    }),
    { input: 750, output: 200, cache: 250 },
    "v7 嵌套形态：输入 = noCache + cacheWrite，缓存 = cacheRead",
  );
  assert.deepEqual(
    normalizeModelUsage({
      inputTokens: 500,
      inputTokenDetails: { noCacheTokens: 300, cacheReadTokens: 200, cacheWriteTokens: 0 },
      outputTokens: 80,
      outputTokenDetails: { textTokens: 60, reasoningTokens: 20 },
    }),
    { input: 300, output: 80, cache: 200 },
    "高层数字形态",
  );
  assert.deepEqual(normalizeModelUsage(undefined), { input: 0, output: 0, cache: 0 });
  assert.deepEqual(
    normalizeModelUsage({ inputTokens: { total: 100 }, outputTokens: { total: 20 } }),
    { input: 100, output: 20, cache: 0 },
    "没有明细时按 total 兜底",
  );

  console.log("② 记账 / 落盘 / 多空间合并");
  initUsageStats(tmp);
  setLogWorkspace(wsA);
  recordModelUsage({
    providerName: "DeepSeek",
    modelId: "deepseek-chat",
    at,
    usage: {
      inputTokens: { total: 1000, noCache: 700, cacheRead: 250, cacheWrite: 50 },
      outputTokens: { total: 200 },
    },
  });
  recordModelUsage({
    providerName: "DeepSeek",
    modelId: "deepseek-chat",
    at,
    usage: {
      inputTokens: { total: 400, noCache: 300, cacheRead: 100, cacheWrite: 0 },
      outputTokens: { total: 100 },
    },
  });
  recordModelUsage({
    providerName: "OpenAI",
    modelId: "gpt-5",
    at: new Date(2026, 11, 17, 9, 0, 0).getTime(),
    usage: {
      inputTokens: { total: 200, noCache: 100, cacheRead: 100, cacheWrite: 0 },
      outputTokens: { total: 50 },
    },
  });
  setLogWorkspace(wsB);
  recordModelUsage({
    providerName: "DeepSeek",
    modelId: "deepseek-chat",
    at,
    usage: {
      inputTokens: { total: 300, noCache: 200, cacheRead: 100, cacheWrite: 0 },
      outputTokens: { total: 60 },
    },
  });

  flushUsageStats();
  const fileA = workspacePaths(tmp, wsA).usage;
  const fileB = workspacePaths(tmp, wsB).usage;
  assert(fs.existsSync(fileA), "工作空间 A 落盘 usage.json");
  assert(fs.existsSync(fileB), "工作空间 B 落盘 usage.json");
  assert.equal(fs.statSync(fileA).mode & 0o777, 0o600, "usage.json 权限 0600");

  // 重载：清空内存缓存后仍能从磁盘读回来。
  initUsageStats(tmp);
  const merged = readUsageStats([wsA, wsB]);
  assert.equal(merged.days.length, 2, "两个日期合并");
  assert.deepEqual(
    merged.days.map((day) => day.date),
    ["2026-12-17", "2026-12-18"],
    "按日期升序",
  );
  const day18 = merged.days[1];
  assert.equal(day18.models.length, 1, "同日同模型跨空间合并成一条");
  assert.deepEqual(day18.models[0], {
    provider: "DeepSeek",
    model: "deepseek-chat",
    input: 750 + 300 + 200,
    output: 200 + 100 + 60,
    cache: 250 + 100 + 100,
    requests: 3,
  });
  assert.equal(merged.days[0].models[0].model, "gpt-5");
  assert.deepEqual(
    readUsageStats([wsB]).days[0].models[0].requests,
    1,
    "指定单个工作空间时只读自己的文件",
  );

  console.log("③ 渲染层筛选 / 汇总 / 热力图 / 趋势");
  const days = merged.days;
  assert.equal(filterUsageDays(days, "", "").length, 2, "默认空筛选 = 全部");
  assert.equal(filterUsageDays(days, "2026-12-18", "").length, 1, "只填开始日期");
  assert.equal(filterUsageDays(days, "", "2026-12-17").length, 1, "只填结束日期");
  assert.equal(filterUsageDays(days, "2026-12-18", "2026-12-17").length, 0, "反向区间为空");

  const summary = summarizeUsage(days);
  assert.equal(summary.totals.total, 750 + 200 + 250 + 300 + 100 + 100 + 200 + 60 + 100 + 100 + 50 + 100);
  assert.equal(summary.totals.input, 1350);
  assert.equal(summary.totals.output, 410);
  assert.equal(summary.totals.cache, 550);
  assert.equal(summary.totals.requests, 4);
  assert.equal(summary.activeDays, 2);
  const inputWithCache = summary.totals.input + summary.totals.cache;
  assert(
    Math.abs(summary.cacheHitRate - (summary.totals.cache / inputWithCache) * 100) < 1e-9,
    "缓存命中率 = cache / (input + cache)",
  );
  assert.equal(summary.models[0].model, "deepseek-chat", "模型总量降序");
  assert.equal(summary.models.length, 2);

  const heatmap = buildUsageHeatmap(days, { today: "2026-12-18" });
  assert.equal(heatmap.end, "2026-12-18");
  assert.equal(heatmap.start, "2025-12-19");
  assert(heatmap.columns.length >= 52, "默认约一年 52+ 列");
  assert(heatmap.columns.every((column) => column.length === 7), "每列 7 天");
  const allCells = heatmap.columns.flat();
  const cell18 = allCells.find((cell) => cell.date === "2026-12-18");
  const cell17 = allCells.find((cell) => cell.date === "2026-12-17");
  assert(cell18 !== undefined && cell17 !== undefined, "日期格子存在");
  assert(cell18.level > cell17.level, "当天用量更多 → 热力档位更高");
  assert(cell18.requests === 3 && cell17.requests === 1, "格子带请求次数");
  assert(
    heatmap.columns[0].some((cell) => cell.date === null),
    "首周对齐星期留有空格",
  );
  assert(heatmap.monthLabels.length >= 10, "有月份标签");
  assert.equal(heatmap.monthLabels.reduce((sum, label) => sum + label.span, 0), heatmap.columns.length, "月份标签列数覆盖全部列");

  const filteredHeatmap = buildUsageHeatmap(
    filterUsageDays(days, "2026-12-17", "2026-12-18"),
    { from: "2026-12-17", to: "2026-12-18", today: "2026-12-18" },
  );
  assert.equal(filteredHeatmap.columns.length, 1, "短筛选区间只有一列");
  assert.equal(filteredHeatmap.start, "2026-12-17");
  assert.equal(filteredHeatmap.end, "2026-12-18");

  const trend = buildUsageTrend(days, "", "");
  assert.equal(trend.length, 2, "无筛选按已有数据首尾");
  assert.equal(trend[0].date, "2026-12-17");
  const filteredTrend = buildUsageTrend(days, "2026-12-15", "2026-12-18");
  assert.deepEqual(
    filteredTrend.map((point) => point.date),
    ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"],
    "趋势补全没有数据的日子",
  );
  assert.equal(filteredTrend[0].total, 0, "补 0");

  assert.equal(partPercent(25, 100), 25);
  assert.equal(formatCompactTokenCount(1234), "1.23K");
  assert.equal(formatCompactTokenCount(12_345), "12.3K");
  assert.equal(formatCompactTokenCount(1_234_567), "1.23M");
  assert.equal(formatCompactTokenCount(999), "999");
  assert.equal(formatPercent(66.666), "66.7%");

  console.log("\n全部断言通过");
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
