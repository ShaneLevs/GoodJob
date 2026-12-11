/**
 * P6-A 投递护栏冒烟（jiti 直跑 src/main TS 源码，不启动 Electron，全程无网络）。
 *
 * 覆盖 guard.ts 的确定性行为与 settings-store 的跨重启持久化：
 * - 发送时段：格式 / 跨午夜 / 重叠一律拒绝（fail closed），半开区间 [start, end)
 * - 单站日额度、导航预算（80% 提示、100% 拒绝）
 * - 间隔按「距上次提交已过的时间」扣减；高斯 / 犹豫 / 突发惩罚只会更慢
 * - 连续失败 60 / 120 / 1800 秒退避，第 3 次写 10 分钟锁
 * - 熔断锁与用量跨「重启」（重读磁盘）保留
 * - 安全验证（验证码 / 滑块）当日冻结该站：提交 / 上传 / 导航全拒、按站隔离、
 *   次日自动解除、手动解除生效、跨重启保留；短信登录码不算风控
 * - v1 文件（顶层 usage）升级到 v2 时额度不丢
 * - 历史配置里已下线的后端字段（backend / preferred / embedded / brotherBrowser）
 *   被安全忽略：不抛错、不影响读到的开关与护栏
 *
 * 运行：node scripts/p6-guard-smoke.mjs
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

const guard = await jiti.import("../src/main/browser/automation/guard.ts");
const { BrowserAgentSettingsStore } = await jiti.import(
  "../src/main/browser/automation/settings-store.ts",
);
const { rootPaths } = await jiti.import("../src/main/workspace/paths.ts");

const {
  SubmitGuard,
  emptyGuardState,
  parseSendWindow,
  normalizeSendWindows,
  isWithinWindows,
  localDate,
  endOfLocalDay,
  detectChallengeSignature,
  classifyBrowserError,
} = guard;

// ———————————————— 时段解析：错误必须显式 ————————————————

assert.deepEqual(parseSendWindow("09:00-21:00"), { start: 540, end: 1260 }, "正常时段");
for (const bad of ["9:00-21:00", "24:00-25:00", "09:00", "09:00-21:60", "21:00-09:00", "10:00-10:00"]) {
  assert.throws(() => parseSendWindow(bad), `「${bad}」应被拒绝`);
}
assert.deepEqual(
  normalizeSendWindows(["13:00-18:00", "09:00-12:00"]),
  ["09:00-12:00", "13:00-18:00"],
  "时段按开始时间排序",
);
assert.throws(() => normalizeSendWindows(["09:00-13:00", "12:00-18:00"]), "重叠应被拒绝");
assert.deepEqual(
  normalizeSendWindows(["09:00-12:00", "12:00-18:00"]),
  ["09:00-12:00", "12:00-18:00"],
  "首尾相接允许",
);

/** 本地时间构造（避免测试机器时区影响）。 */
const at = (hour, minute = 0) => {
  const date = new Date(2026, 11, 3, hour, minute, 0, 0);
  return date.getTime();
};
assert.equal(isWithinWindows(["09:00-21:00"], at(9, 0)), true, "开始时刻算在内");
assert.equal(isWithinWindows(["09:00-21:00"], at(20, 59)), true, "结束前一分钟算在内");
assert.equal(isWithinWindows(["09:00-21:00"], at(21, 0)), false, "结束时刻不含");

// ———————————————— 固定随机数：间隔可预期 ————————————————

/** 0.5 落在高斯中位数附近；不触发 5% 犹豫、不触发突发惩罚。 */
const fixedRandom = () => 0.5;

// ———————————————— 额度与时段 ————————————————

{
  const state = emptyGuardState();
  state.rules.windowEnabled = true;
  state.rules.sendWindows = ["09:00-21:00"];
  state.rules.dailyLimitPerSite = 2;
  state.rules.minIntervalSeconds = 0;
  const g = new SubmitGuard(state, fixedRandom);

  const outside = g.checkSubmit("zhipin.com", at(3, 0));
  assert.equal(outside.allowed, false, "时段外拒绝");
  assert.match(outside.reason, /不在发送时段/);

  const first = g.checkSubmit("zhipin.com", at(10, 0));
  assert.equal(first.allowed, true, "时段内允许");
  assert.equal(first.remaining, 2);
  g.recordSubmit("zhipin.com", at(10, 0));

  const second = g.checkSubmit("zhipin.com", at(10, 1));
  assert.equal(second.allowed, true);
  assert.equal(second.remaining, 1, "剩余额度递减");
  g.recordSubmit("zhipin.com", at(10, 1));

  const third = g.checkSubmit("zhipin.com", at(10, 2));
  assert.equal(third.allowed, false, "达上限后拒绝");
  assert.equal(third.remaining, 0);
  assert.match(third.reason, /已达上限/);

  // 另一个站不受影响
  assert.equal(g.checkSubmit("liepin.com", at(10, 2)).allowed, true, "额度按站隔离");
}

// 跨日重置
{
  const state = emptyGuardState();
  state.rules.dailyLimitPerSite = 1;
  state.rules.minIntervalSeconds = 0;
  const g = new SubmitGuard(state, fixedRandom);
  g.recordSubmit("zhipin.com", at(10, 0));
  assert.equal(g.checkSubmit("zhipin.com", at(11, 0)).allowed, false, "当天已满");
  assert.equal(g.checkSubmit("zhipin.com", at(10, 0) + 24 * 3600_000).allowed, true, "第二天重置");
}

// ———————————————— 间隔：按已过时间扣减 ————————————————

{
  const state = emptyGuardState();
  state.rules.minIntervalSeconds = 120;
  state.rules.dailyLimitPerSite = 10;
  const g = new SubmitGuard(state, fixedRandom);

  g.recordSubmit("zhipin.com", at(10, 0));
  const immediate = g.checkSubmit("zhipin.com", at(10, 0));
  assert.equal(immediate.allowed, true);
  assert.ok(immediate.waitMs > 0, "刚提交过要等");
  assert.ok(immediate.waitMs <= 120_000, "等待不超过期望间隔");

  const later = g.checkSubmit("zhipin.com", at(10, 5));
  assert.equal(later.waitMs, 0, "超过间隔就不再等");
}

// 突发惩罚：短窗口内连续提交只会更慢
{
  const state = emptyGuardState();
  state.rules.minIntervalSeconds = 0;
  state.rules.dailyLimitPerSite = 20;
  const g = new SubmitGuard(state, fixedRandom);
  const base = at(10, 0);
  for (let index = 0; index < 6; index += 1) g.recordSubmit("zhipin.com", base + index * 1000);
  const burst = g.checkSubmit("zhipin.com", base + 6000);
  assert.ok(burst.waitMs > 0, "突发提交应被追加等待");
}

// ———————————————— 熔断：退避阶梯 + 10 分钟锁 ————————————————

{
  const state = emptyGuardState();
  const g = new SubmitGuard(state, fixedRandom);
  const base = at(10, 0);

  assert.deepEqual(g.recordError(base), { backoffMs: 60_000, locked: false }, "第 1 次退避 60s");
  assert.equal(g.checkSubmit("zhipin.com", base + 1000).allowed, false, "退避期内拒绝");
  assert.match(g.checkSubmit("zhipin.com", base + 1000).reason, /退避/);
  assert.equal(g.checkSubmit("zhipin.com", base + 61_000).allowed, true, "退避结束放行");

  assert.deepEqual(g.recordError(base + 61_000), { backoffMs: 120_000, locked: false }, "第 2 次退避 120s");
  const locked = g.recordError(base + 61_000);
  assert.equal(locked.locked, true, "第 3 次写锁");
  assert.equal(locked.backoffMs, 0);

  const denied = g.checkSubmit("zhipin.com", base + 62_000);
  assert.equal(denied.allowed, false, "锁定后拒绝");
  assert.match(denied.reason, /已锁定/);

  // 10 分钟后自动放行
  assert.equal(g.checkSubmit("zhipin.com", base + 62_000 + 10 * 60_000 + 1).allowed, true, "锁到期放行");

  // 成功一次清零
  g.recordError(base + 700_000);
  g.recordSuccess();
  assert.equal(g.toState().safety.consecutiveErrors, 0, "成功后计数清零");
}

// 手动解锁
{
  const state = emptyGuardState();
  const g = new SubmitGuard(state, fixedRandom);
  g.lock("测试", at(10, 0) + 30 * 60_000);
  assert.equal(g.checkSubmit("zhipin.com", at(10, 1)).allowed, false);
  g.unlock();
  assert.equal(g.checkSubmit("zhipin.com", at(10, 1)).allowed, true, "解锁后立即放行");
}

// ———————————————— 导航预算 ————————————————

{
  const state = emptyGuardState();
  state.rules.navigateDailyLimit = 10;
  const g = new SubmitGuard(state, fixedRandom);
  const base = at(10, 0);

  for (let index = 0; index < 7; index += 1) {
    const decision = g.checkNavigate("zhipin.com", base);
    assert.equal(decision.allowed, true);
    assert.equal(decision.warning, null, "80% 之前不提示");
    g.recordNavigate("zhipin.com", base);
  }
  // 第 8 次使用正好到 80%（ceil(10 * 0.8) = 8）
  const warn = g.checkNavigate("zhipin.com", base);
  assert.equal(warn.allowed, true);
  assert.match(warn.warning ?? "", /接近上限/, "80% 提示");

  for (let index = 7; index < 10; index += 1) g.recordNavigate("zhipin.com", base);
  const blocked = g.checkNavigate("zhipin.com", base);
  assert.equal(blocked.allowed, false, "达上限拒绝");
  assert.match(blocked.reason, /访问已达上限/);
}

// 0 = 不限制
{
  const state = emptyGuardState();
  state.rules.navigateDailyLimit = 0;
  const g = new SubmitGuard(state, fixedRandom);
  for (let index = 0; index < 50; index += 1) g.recordNavigate("zhipin.com", at(10, 0));
  const decision = g.checkNavigate("zhipin.com", at(10, 0));
  assert.equal(decision.allowed, true);
  assert.equal(decision.warning, null);
}

// ———————————————— 安全验证：当日冻结该站 ————————————————

{
  const state = emptyGuardState();
  state.rules.minIntervalSeconds = 0;
  const g = new SubmitGuard(state, fixedRandom);
  const base = at(10, 0);

  const { untilMs } = g.recordChallenge("zhipin.com", base);
  assert.equal(untilMs, endOfLocalDay(base), "冻结到本地当天结束");
  assert.equal(localDate(untilMs - 1), localDate(base), "到期前一毫秒仍是同一天");
  assert.equal(localDate(untilMs), localDate(base + 24 * 3600_000), "到期即次日");

  const submit = g.checkSubmit("zhipin.com", base + 1000);
  assert.equal(submit.allowed, false, "冻结期内拒绝提交");
  assert.match(submit.reason, /安全验证/);
  assert.equal(g.checkUpload("zhipin.com", base + 1000).allowed, false, "冻结期内拒绝上传");
  assert.equal(g.checkNavigate("zhipin.com", base + 1000).allowed, false, "冻结期内拒绝导航");
  assert.equal(g.checkSubmit("liepin.com", base + 1000).allowed, true, "冻结按站隔离");
  assert.equal(g.toState().safety.consecutiveErrors, 0, "验证码不计入连败次数");

  // 次日：用量行按日重置，冻结跟着消失
  assert.equal(g.checkSubmit("zhipin.com", base + 24 * 3600_000).allowed, true, "次日恢复");

  // 手动解除
  g.recordChallenge("zhipin.com", base);
  assert.equal(g.checkSubmit("zhipin.com", base + 1000).allowed, false);
  g.unlock();
  assert.equal(g.checkSubmit("zhipin.com", base + 1000).allowed, true, "手动解除后放行");
}

// 页面特征识别：只认风控页，不认短信登录
{
  assert.equal(
    detectChallengeSignature({ url: "https://www.zhipin.com/web/user/safe/verify" }),
    "安全验证页",
    "URL 命中",
  );
  assert.equal(detectChallengeSignature({ url: "https://x.com/jobs", title: "安全验证" }), "安全验证页", "标题命中");
  assert.equal(
    detectChallengeSignature({ url: "https://x.com/jobs", text: "请完成下方滑块验证后继续" }),
    "安全验证（滑块 / 人机校验）",
    "正文命中",
  );
  assert.equal(
    detectChallengeSignature({ url: "https://x.com/login", title: "短信验证码登录" }),
    null,
    "短信登录码不是风控",
  );
  assert.equal(
    detectChallengeSignature({ url: "https://x.com/web/geek/job?query=1", title: "职位列表", text: "BOSS直聘" }),
    null,
    "正常页面不误伤",
  );
}

// ———————————————— 失败分类与结构暂停 ————————————————

{
  // 分类：结构失败不能混进网络退避，短信验证码页不能当成风控
  assert.equal(
    classifyBrowserError("click 失败：元素不存在 [ref=12]"),
    "structure",
    "元素找不到算结构失败",
  );
  assert.equal(
    classifyBrowserError("Error: locator.waitFor: Timeout 30000ms — waiting for element to be visible"),
    "structure",
    "等元素超时算结构失败",
  );
  assert.equal(classifyBrowserError("page.goto: net::ERR_CONNECTION_RESET"), "network", "连接错误算网络");
  assert.equal(classifyBrowserError("Timeout 60000ms exceeded."), "network", "超时算网络");
  assert.equal(classifyBrowserError("已取消（用户停止了本次运行或中止了浏览器任务）。"), "aborted", "用户中止单独一类");
  assert.equal(classifyBrowserError("页面要求安全验证"), "challenge", "验证页优先");
  assert.equal(classifyBrowserError("??? "), "other", "判不出来不计数");
}

{
  const state = emptyGuardState();
  state.rules.minIntervalSeconds = 0;
  const g = new SubmitGuard(state, fixedRandom);
  const base = at(10, 0);
  const host = "zhipin.com";

  const first = g.recordStructureError(host, base);
  assert.deepEqual(first, { count: 1, blockedUntil: null }, "第 1 次只计数");
  assert.equal(g.checkAction(host, base + 1000).allowed, true, "未到阈值不拦写动作");
  assert.equal(g.toState().safety.consecutiveErrors, 0, "结构失败不碰网络连败计数");
  assert.equal(g.toState().safety.blockedUntil, null, "结构失败不写退避");

  g.recordStructureError(host, base + 1000);
  const third = g.recordStructureError(host, base + 2000);
  assert.equal(third.count, 3, "第 3 次到达阈值");
  assert.notEqual(third.blockedUntil, null, "第 3 次写暂停");

  const blocked = g.checkAction(host, base + 3000);
  assert.equal(blocked.allowed, false, "暂停期内拒绝写动作");
  assert.match(blocked.reason, /页面结构对不上/);
  assert.equal(g.checkSubmit(host, base + 3000).allowed, false, "提交也被暂停拦住");
  assert.equal(g.checkNavigate(host, base + 3000).allowed, true, "导航不受结构暂停影响（读页面仍可用）");
  assert.equal(g.checkAction("liepin.com", base + 3000).allowed, true, "按站隔离");

  // 暂停到期：prune 清掉计数，回到可写
  const after = base + 3000 + 10 * 60_000 + 1;
  g.prune(after);
  assert.equal(g.checkAction(host, after).allowed, true, "暂停到期自动恢复");
  assert.deepEqual(
    { count: g.toState().usage[host].structureErrors, blocked: g.toState().usage[host].structureBlockedUntil },
    { count: 0, blocked: null },
    "到期同时清零",
  );
}

// 写动作成功一次就把结构连败清零
{
  const state = emptyGuardState();
  const g = new SubmitGuard(state, fixedRandom);
  const base = at(10, 0);
  g.recordStructureError("zhipin.com", base);
  g.recordStructureError("zhipin.com", base);
  g.recordActionSuccess("zhipin.com");
  assert.equal(g.toState().usage["zhipin.com"].structureErrors, 0, "成功后清零");
  assert.deepEqual(
    g.recordStructureError("zhipin.com", base + 1000),
    { count: 1, blockedUntil: null },
    "重新从 1 数起",
  );
}

// 手动解锁也放开结构暂停
{
  const state = emptyGuardState();
  const g = new SubmitGuard(state, fixedRandom);
  const base = at(10, 0);
  for (let i = 0; i < 3; i += 1) g.recordStructureError("zhipin.com", base);
  assert.equal(g.checkAction("zhipin.com", base + 1000).allowed, false);
  g.unlock();
  assert.equal(g.checkAction("zhipin.com", base + 1000).allowed, true, "解锁后可以继续");
}

// ———————————————— 设置存储：校验 / 持久化 / 升级 ————————————————

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-guard-smoke-"));
const root = rootPaths(tmp);
fs.mkdirSync(root.workspaces, { recursive: true, mode: 0o700 });

{
  const store = new BrowserAgentSettingsStore(root);
  assert.equal(store.toPublic().guard.rules.windowEnabled, false, "发送时段默认关闭");
  assert.equal(store.toPublic().guard.rules.dailyLimitPerSite, 10, "默认日上限 10");

  // 非法时段：保存被拒，且不落盘
  assert.throws(
    () => store.save({ guard: { windowEnabled: true, sendWindows: ["21:00-09:00"] } }),
    /不能跨午夜/,
  );
  assert.equal(store.toPublic().guard.rules.windowEnabled, false, "非法保存不生效");

  store.save({
    guard: {
      windowEnabled: true,
      sendWindows: ["08:00-20:00"],
      dailyLimitPerSite: 4,
      minIntervalSeconds: 150,
      navigateDailyLimit: 50,
    },
  });
  const publicView = store.toPublic();
  assert.equal(publicView.guard.rules.dailyLimitPerSite, 4);
  assert.equal(publicView.submit.dailyLimitPerSite, 4, "submit.* 与护栏同步");
  assert.equal(publicView.submit.minIntervalSeconds, 150);

  // 额度 / 锁定跨重启：新建 store 读同一个文件
  store.recordSubmit("zhipin.com", Date.now());
  store.recordSubmit("zhipin.com", Date.now());
  store.recordGuardError(Date.now());
  store.recordGuardError(Date.now());
  store.recordGuardError(Date.now());

  const reopened = new BrowserAgentSettingsStore(root);
  const status = reopened.guardStatus(Date.now(), "zhipin.com");
  assert.equal(status.today[0]?.submissions, 2, "提交次数跨重启保留");
  assert.notEqual(status.lock, null, "熔断锁跨重启保留");
  assert.equal(status.currentHost, "zhipin.com");

  const locked = reopened.checkSubmit("zhipin.com", Date.now());
  assert.equal(locked.allowed, false, "重开后仍在锁定期");

  reopened.unlockGuard();
  assert.equal(reopened.guardStatus(Date.now(), null).lock, null, "手动解锁后放开");
}

// v1 文件（顶层 usage）升级到 v2：额度不丢
{
  const legacyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-guard-legacy-"));
  const paths = rootPaths(legacyRoot);
  fs.mkdirSync(paths.workspaces, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    paths.agentBrowser,
    JSON.stringify({
      version: 1,
      enabled: true,
      autoApprove: false,
      submit: { dailyLimitPerSite: 5, minIntervalSeconds: 30 },
      usage: { "zhipin.com": { date: localDate(Date.now()), count: 3, lastAtMs: Date.now() - 1000 } },
    }),
    { mode: 0o600 },
  );
  const store = new BrowserAgentSettingsStore(paths);
  const status = store.guardStatus(Date.now(), "zhipin.com");
  assert.equal(status.today[0]?.submissions, 3, "旧 usage 迁进 guard.usage");
  assert.equal(status.rules.dailyLimitPerSite, 10, "旧文件没有 guard 时用默认规则");
}

// 旧配置里已下线的浏览器后端字段：安全忽略，不抛错
{
  const legacyRoot = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-guard-backend-"));
  const paths = rootPaths(legacyRoot);
  fs.mkdirSync(paths.workspaces, { recursive: true, mode: 0o700 });
  fs.writeFileSync(
    paths.agentBrowser,
    JSON.stringify({
      version: 2,
      enabled: false,
      autoApprove: true,
      backend: "embedded",
      preferred: "embedded",
      brotherBrowser: { binary: "/opt/agent-brother", cdpPort: 9222 },
      embedded: { available: true },
      submit: { dailyLimitPerSite: 7, minIntervalSeconds: 45 },
    }),
    { mode: 0o600 },
  );
  const store = new BrowserAgentSettingsStore(paths);
  const settings = store.toPublic();
  assert.equal(settings.enabled, false, "读回总开关");
  assert.equal(settings.autoApprove, true, "读回自动通过");
  // 护栏规则以 guard 一节为准；旧文件只有 submit.* 时用默认规则（10），不因旧字段报错。
  assert.equal(settings.guard.rules.dailyLimitPerSite, 10, "旧字段不干扰护栏默认值");
  // 已下线的字段不会出现在公开投影里。
  assert.equal("backend" in settings, false, "投影里没有 backend 字段");
  assert.equal("embedded" in settings, false, "投影里没有 embedded 字段");
  // 写一次再读也正常（旧字段不会被写回）。
  store.save({ enabled: true });
  const reread = new BrowserAgentSettingsStore(paths).toPublic();
  assert.equal(reread.enabled, true, "保存后重新读取正常");
  assert.equal(reread.guard.rules.dailyLimitPerSite, 10, "旧字段不干扰护栏");
}

// 坏文件：不崩，回退默认
{
  const brokenRoot = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-guard-broken-"));
  const paths = rootPaths(brokenRoot);
  fs.mkdirSync(paths.workspaces, { recursive: true, mode: 0o700 });
  fs.writeFileSync(paths.agentBrowser, "{ not json", { mode: 0o600 });
  const store = new BrowserAgentSettingsStore(paths);
  assert.equal(store.toPublic().guard.rules.dailyLimitPerSite, 10, "坏文件回退默认");
}

// 验证码冻结跨重启：写盘后在新的 store 里仍然生效，解锁能清掉
{
  const challengeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-guard-challenge-"));
  const paths = rootPaths(challengeRoot);
  fs.mkdirSync(paths.workspaces, { recursive: true, mode: 0o700 });
  const now = Date.now();
  const store = new BrowserAgentSettingsStore(paths);
  const { untilMs } = store.recordChallenge("zhipin.com", now);
  assert.equal(untilMs, endOfLocalDay(now));

  const reopened = new BrowserAgentSettingsStore(paths);
  const status = reopened.guardStatus(now, "zhipin.com");
  const row = status.today.find((site) => site.host === "zhipin.com");
  assert.notEqual(row, undefined, "零用量但被冻结的站也要出现在今日用量里");
  assert.notEqual(row.challengedUntil, null, "冻结跨重启保留");
  assert.equal(reopened.checkSubmit("zhipin.com", now).allowed, false, "重开后仍冻结");

  reopened.unlockGuard();
  assert.equal(
    reopened.guardStatus(now, null).today.find((site) => site.host === "zhipin.com") ?? null,
    null,
    "解锁后零用量行不再露面",
  );
  fs.rmSync(challengeRoot, { recursive: true, force: true });
}

// 结构暂停跨重启保留
{
  const structureRoot = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-guard-structure-"));
  const paths = rootPaths(structureRoot);
  fs.mkdirSync(paths.workspaces, { recursive: true, mode: 0o700 });
  const store = new BrowserAgentSettingsStore(paths);
  const now = Date.now();
  for (let i = 0; i < 3; i += 1) store.recordStructureError("zhipin.com", now);
  const reopened = new BrowserAgentSettingsStore(paths);
  assert.equal(reopened.checkAction("zhipin.com", now + 1000).allowed, false, "结构暂停跨重启保留");
  reopened.unlockGuard();
  assert.equal(reopened.checkAction("zhipin.com", now + 1000).allowed, true, "解锁清掉结构暂停");
  fs.rmSync(structureRoot, { recursive: true, force: true });
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(
  "p6-guard-smoke: ok（时段 / 额度 / 导航 / 熔断 / 验证码当日冻结 / 结构失败暂停 / 跨重启 / 升级 / 旧后端字段 / 坏文件）",
);
