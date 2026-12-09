/**
 * 运行日志（统一日志层）冒烟：纯函数级，jiti 直跑 main 侧 TS，不启动 Electron。
 *
 * 覆盖：
 * 1. 正文截断：超过 ENTRY_TEXT_LIMIT 的字符串截断并标注原长；data URL 换成占位；
 * 2. 脱敏：apiKey / authorization / password / cookie 等字段落盘前替换为 [redacted]；
 * 3. 7 天保留：早于 cutoff 的按天目录被删，边界那天保留；
 * 4. 查询：按日期 / 来源 / 关键词过滤，倒序返回，total / hasMore 正确。
 *
 * 运行：node scripts/p10-log-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const service = await jiti.import("../src/main/logging/service.ts");

let passed = 0;
const check = (label, fn) => {
  fn();
  passed += 1;
  console.log(`  ✓ ${label}`);
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p10-log-"));
const logsRoot = path.join(tmp, "logs");
service.initRunLog(logsRoot);

console.log("P10 运行日志冒烟（纯函数级）");

// ———————————————— 1. 截断 / 脱敏 ————————————————

console.log("① 正文截断与 data URL 占位");
{
  const longText = "x".repeat(5_000);
  const sanitized = service.sanitizeEntry({
    at: new Date().toISOString(),
    source: "agent",
    event: "ai:request",
    text: longText,
  });
  check("超长字符串被截断到 3000 并标注原长", () => {
    assert(sanitized.text.length < longText.length);
    assert(sanitized.text.startsWith("x".repeat(3_000)));
    assert(sanitized.text.includes("共 5000 字符"));
  });

  const dataUrl = `data:image/png;base64,${"A".repeat(4_000)}`;
  const sanitized2 = service.sanitizeEntry({
    at: new Date().toISOString(),
    source: "agent",
    event: "ai:request",
    image: dataUrl,
  });
  check("data URL 换成 <binary N chars> 占位", () => {
    assert(sanitized2.image.startsWith("<binary"));
    assert(!sanitized2.image.includes("base64"));
  });
}

console.log("② 敏感字段脱敏");
{
  const sanitized = service.sanitizeEntry({
    at: new Date().toISOString(),
    source: "agent",
    event: "ai:request",
    apiKey: "sk-secret",
    headers: { authorization: "Bearer sk-secret", cookie: "session=abc" },
    password: "hunter2",
    model: "deepseek-flash",
  });
  check("apiKey / authorization / cookie / password 都替换为 [redacted]", () => {
    assert.equal(sanitized.apiKey, "[redacted]");
    assert.equal(sanitized.headers.authorization, "[redacted]");
    assert.equal(sanitized.headers.cookie, "[redacted]");
    assert.equal(sanitized.password, "[redacted]");
    assert.equal(sanitized.model, "deepseek-flash");
  });
}

// ———————————————— 2. 落盘与查询 ————————————————

console.log("③ 按天落盘与查询");
{
  service.log("agent", "run:start", { trace: "run-1", provider: "agentdeck" });
  service.log("task", "task:start", { trace: "task-1", type: "job-match" });
  service.log("agent", "run:finish", { trace: "run-1", status: "ok" });

  const days = service.listLogDays();
  check("列出当天、条数与字节数正确", () => {
    assert(days.length >= 1);
    assert(days[0].date === new Date().toISOString().slice(0, 10));
    assert(days[0].entries === 3);
    assert(days[0].bytes > 0);
  });

  const all = service.queryLogs({ date: days[0].date });
  check("整体查询倒序返回三条", () => {
    assert.equal(all.total, 3);
    assert.equal(all.entries[0].event, "run:finish");
    assert.equal(all.entries[2].event, "run:start");
  });

  const agentOnly = service.queryLogs({ date: days[0].date, source: "agent" });
  check("按来源过滤只留 agent", () => {
    assert.equal(agentOnly.total, 2);
    assert(agentOnly.entries.every((entry) => entry.source === "agent"));
  });

  const keyword = service.queryLogs({ date: days[0].date, keyword: "job-match" });
  check("按关键词过滤命中任务", () => {
    assert.equal(keyword.total, 1);
    assert.equal(keyword.entries[0].source, "task");
  });

  const paged = service.queryLogs({ date: days[0].date, limit: 2 });
  check("分页 hasMore / total 正确", () => {
    assert.equal(paged.entries.length, 2);
    assert.equal(paged.total, 3);
    assert.equal(paged.hasMore, true);
  });

  const missing = service.queryLogs({ date: "2000-01-01" });
  check("不存在的日期返回空页", () => {
    assert.equal(missing.total, 0);
    assert.equal(missing.entries.length, 0);
  });
}

// ———————————————— 3. 7 天保留 ————————————————

console.log("④ 7 天保留边界");
{
  const dayKey = (offsetDays) =>
    new Date(Date.now() - offsetDays * 24 * 60 * 60_000).toISOString().slice(0, 10);
  const makeDay = (date) => {
    const dir = path.join(logsRoot, date);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "runs.jsonl"), "{}\n");
    return dir;
  };
  const stale = makeDay(dayKey(9));
  const fresh = makeDay(dayKey(2));

  service.cleanupOldLogs();

  check("9 天前的目录被清理", () => {
    assert(!fs.existsSync(stale), "老目录应被删掉");
  });
  check("2 天前的目录保留", () => {
    assert(fs.existsSync(fresh), "近期目录应保留");
  });
}

// 清理临时目录。
fs.rmSync(tmp, { recursive: true, force: true });

console.log(`\n✓ 全部通过（${passed} 项）`);
