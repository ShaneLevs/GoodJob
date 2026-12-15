/**
 * P26 预览版更新（Beta）偏好与状态机冒烟（纯函数级，jiti 直跑 main 侧 TS，不启动 Electron）。
 *
 * 覆盖：
 * 1. preferences.json 归一化：缺 prerelease 字段回落 false、存 true 能读回、非法值回落 false；
 * 2. 初始化时把 autoUpdater.allowPrerelease 显式设为偏好值（覆盖 Beta 版本号的自动推断）；
 * 3. 打开预览版开关：落盘、回显、立刻检查一次（即使 autoCheck 关着），且不改 autoCheck；
 * 4. 正在 checking / downloading / downloaded 时切换开关不叠加请求，状态机不被打断；
 * 5. 关闭时只有当前展示的版本号是预览版才重查；预览版开关决策纯函数边界齐全；
 * 6. 未打包（supported=false）时只落盘偏好，不碰 autoUpdater、不发起检查。
 *
 * 运行：node scripts/p26-prerelease-update-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p26-stub-"));
const electronStub = path.join(stubDir, "electron-stub.mjs");
const updaterStub = path.join(stubDir, "electron-updater-stub.mjs");

fs.writeFileSync(
  electronStub,
  `export const app = {
  isPackaged: true,
  getPath: () => ${JSON.stringify(stubDir)},
  getVersion: () => "0.3.10",
  whenReady: () => Promise.resolve(),
};
export const ipcMain = new Proxy({}, { get: () => () => {} });
export class BrowserWindow {}
`,
);

// electron-updater 桩：记录属性赋值与检查次数，事件由测试手动 emit。
fs.writeFileSync(
  updaterStub,
  `const listeners = new Map();
export const autoUpdater = {
  autoDownload: false,
  autoInstallOnAppQuit: false,
  autoRunAppAfterInstall: false,
  allowPrerelease: false,
  on(event, listener) {
    listeners.set(event, listener);
    return this;
  },
  emit(event, payload) {
    const listener = listeners.get(event);
    if (listener) listener(payload);
  },
  checkForUpdates() {
    stats.checkCalls += 1;
    return Promise.resolve(null);
  },
  downloadUpdate() {
    stats.downloadCalls += 1;
    return Promise.resolve(null);
  },
  quitAndInstall() {
    stats.quitCalls += 1;
  },
};
export const stats = { checkCalls: 0, downloadCalls: 0, quitCalls: 0 };
export function resetStats() {
  stats.checkCalls = 0;
  stats.downloadCalls = 0;
  stats.quitCalls = 0;
}
export default { autoUpdater };
`,
);

const jiti = createJiti(here, {
  alias: {
    electron: electronStub,
    "electron-updater": updaterStub,
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const { app } = await jiti.import(electronStub);
const stubModule = await jiti.import(updaterStub);
const { autoUpdater } = stubModule.default;
const { stats, resetStats } = stubModule;
const { PreferencesStore } = await jiti.import("../src/main/stores/preferences.ts");
const {
  UpdateService,
  isPrereleaseVersion,
  shouldCheckAfterPrereleaseChange,
} = await jiti.import("../src/main/services/updater.ts");

let passed = 0;
const check = (label, fn) => {
  fn();
  passed += 1;
  console.log(`  ✓ ${label}`);
};

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p26-data-"));
process.env.GOODJOB_DATA_DIR = dataDir;
const prefsFile = path.join(dataDir, "preferences.json");

console.log("P26 预览版更新偏好与状态机（纯函数级）");

// ———————————————— 1. preferences 归一化 ————————————————
console.log("① preferences 归一化");
{
  fs.rmSync(prefsFile, { force: true });
  const fresh = new PreferencesStore();
  assert.deepEqual(
    { ...fresh.updates },
    { autoCheck: true, prerelease: false },
    "首次没有 preferences.json 时默认 autoCheck=true / prerelease=false",
  );

  fs.writeFileSync(prefsFile, JSON.stringify({ version: 1, updates: { autoCheck: false } }));
  const oldDoc = new PreferencesStore();
  assert.equal(oldDoc.updates.autoCheck, false, "保留已有 autoCheck");
  assert.equal(oldDoc.updates.prerelease, false, "旧 preferences.json 缺 prerelease 回落 false");

  oldDoc.saveUpdates({ prerelease: true });
  const disk = JSON.parse(fs.readFileSync(prefsFile, "utf8"));
  assert.equal(disk.updates.prerelease, true, "启用后落盘 true");
  assert.equal(disk.updates.autoCheck, false, "只改 prerelease 不动 autoCheck");
  const reopened = new PreferencesStore();
  assert.equal(reopened.updates.prerelease, true, "重启后能读回 true");
  assert.equal(fs.statSync(prefsFile).mode & 0o777, 0o600, "preferences.json 仍是 0600");

  fs.writeFileSync(
    prefsFile,
    JSON.stringify({ version: 1, updates: { autoCheck: true, prerelease: "yes" } }),
  );
  assert.equal(new PreferencesStore().updates.prerelease, false, "非法值回落 false");
  check("缺字段 / 非法值回落 false，存 true 能读回", () => {});
}

// ———————————————— 2. 初始化与开关 ————————————————
const freshPrefs = (updates) => {
  fs.rmSync(prefsFile, { force: true });
  const prefs = new PreferencesStore();
  prefs.saveUpdates(updates);
  return prefs;
};

const makeService = ({ packaged = true, updates = {} } = {}) => {
  app.isPackaged = packaged;
  resetStats();
  const preferences = freshPrefs({ autoCheck: true, prerelease: false, ...updates });
  autoUpdater.allowPrerelease = false;
  const sent = [];
  const service = new UpdateService({ preferences, send: (state) => sent.push(state) });
  return { service, preferences, sent };
};

console.log("② 初始化与 allowPrerelease 赋值");
{
  const off = makeService({ updates: { prerelease: false } });
  assert.equal(off.service.getState().prerelease, false);
  assert.equal(off.service.getState().supported, true);
  assert.equal(autoUpdater.allowPrerelease, false, "默认关闭 → allowPrerelease=false");

  const on = makeService({ updates: { prerelease: true } });
  assert.equal(on.service.getState().prerelease, true);
  assert.equal(autoUpdater.allowPrerelease, true, "偏好 true → 初始化时 allowPrerelease=true");
  assert.equal(on.service.getState().autoCheck, true);
  check("初始化按偏好显式设置 allowPrerelease 并回显 prerelease", () => {});
}

console.log("③ 打开开关立即检查一次（autoCheck 关着也查）");
{
  const { service, preferences } = makeService({ updates: { autoCheck: false } });
  assert.equal(stats.checkCalls, 0, "构造时不检查");
  const next = service.setPrerelease(true);
  assert.equal(autoUpdater.allowPrerelease, true, "打开后 allowPrerelease=true");
  assert.equal(stats.checkCalls, 1, "打开后立刻发起一次检查");
  assert.equal(next.prerelease, true, "返回值回显 prerelease=true");
  assert.equal(next.autoCheck, false, "不改变 autoCheck");
  assert.equal(next.phase, "checking", "立刻进入 checking 状态");
  assert.equal(preferences.updates.prerelease, true, "prerelease 落盘");
  assert.equal(preferences.updates.autoCheck, false, "autoCheck 保持 false");
  assert.equal(
    JSON.parse(fs.readFileSync(prefsFile, "utf8")).updates.autoCheck,
    false,
    "磁盘上的 autoCheck 也没变",
  );
  assert.equal(service.getState().phase, "checking", "getState 同步看到 checking");
  check("autoCheck=false 时打开开关仍检查一次且不改 autoCheck", () => {});
}

console.log("④ checking / downloading / downloaded 并发保护");
{
  const { service } = makeService({ updates: { autoCheck: false } });
  service.setPrerelease(true);
  assert.equal(stats.checkCalls, 1);
  // checking 中再关掉：只落盘 / 改 allowPrerelease，不叠加检查。
  autoUpdater.emit("checking-for-update");
  const whileChecking = service.setPrerelease(false);
  assert.equal(whileChecking.prerelease, false);
  assert.equal(autoUpdater.allowPrerelease, false);
  assert.equal(stats.checkCalls, 1, "checking 中切换不重复检查");
  assert.equal(service.getState().phase, "checking", "正在检查的状态不被覆盖");

  autoUpdater.emit("update-available", {
    version: "0.3.11-beta.1",
    releaseName: "GoodJob v0.3.11-beta.1",
    releaseNotes: "beta notes",
  });
  assert.equal(service.getState().phase, "downloading");
  const whileDownloading = service.setPrerelease(true);
  assert.equal(whileDownloading.phase, "downloading");
  assert.equal(stats.checkCalls, 1, "downloading 中切换不叠加检查");
  assert.equal(service.getState().phase, "downloading", "下载状态不被覆盖");

  autoUpdater.emit("update-downloaded", {
    version: "0.3.11-beta.1",
    releaseName: "GoodJob v0.3.11-beta.1",
  });
  assert.equal(service.getState().phase, "downloaded");
  const whileDownloaded = service.setPrerelease(false);
  assert.equal(whileDownloaded.phase, "downloaded");
  assert.equal(stats.checkCalls, 1, "downloaded 中切换不叠加检查");
  assert.equal(service.getState().phase, "downloaded", "待安装状态保留");
  check("busy 阶段切换开关不改状态机、不叠加 check", () => {});
}

console.log("⑤ 关闭开关后必要时重查");
{
  const { service } = makeService({ updates: { prerelease: true, autoCheck: false } });
  autoUpdater.emit("update-not-available", { version: "0.3.11-beta.1" });
  assert.equal(service.getState().phase, "up-to-date");
  assert.equal(service.getState().latestVersion, "0.3.11-beta.1");
  resetStats();
  service.setPrerelease(false);
  assert.equal(autoUpdater.allowPrerelease, false);
  assert.equal(stats.checkCalls, 1, "最新预览版还挂在状态上 → 关闭后重查一次");
  assert.equal(service.getState().phase, "checking");

  const stable = makeService({ updates: { prerelease: true, autoCheck: false } });
  autoUpdater.emit("update-not-available", { version: "0.3.10" });
  resetStats();
  stable.service.setPrerelease(false);
  assert.equal(stats.checkCalls, 0, "稳定版最新号 → 关闭后不重查");
  assert.equal(stable.service.getState().phase, "up-to-date");

  const neverChecked = makeService({ updates: { prerelease: true, autoCheck: false } });
  resetStats();
  neverChecked.service.setPrerelease(false);
  assert.equal(stats.checkCalls, 0, "从未查过（idle）→ 关闭后不重查");
  check("关闭时只在最新号带预览版标记时重查一次", () => {});
}

console.log("⑥ 纯函数边界");
{
  assert.equal(isPrereleaseVersion("0.3.11-beta.1"), true);
  assert.equal(isPrereleaseVersion("0.3.11"), false);
  assert.equal(isPrereleaseVersion(null), false);

  const base = { supported: true, phase: "up-to-date", latestVersion: null };
  assert.equal(shouldCheckAfterPrereleaseChange(true, { ...base, latestVersion: null }), true);
  assert.equal(shouldCheckAfterPrereleaseChange(true, { ...base, phase: "idle" }), true);
  assert.equal(shouldCheckAfterPrereleaseChange(false, { ...base, latestVersion: null }), false);
  assert.equal(
    shouldCheckAfterPrereleaseChange(false, { ...base, latestVersion: "0.3.11-beta.1" }),
    true,
  );
  assert.equal(
    shouldCheckAfterPrereleaseChange(false, { ...base, latestVersion: "0.3.10" }),
    false,
  );
  for (const phase of ["checking", "downloading", "downloaded"]) {
    assert.equal(
      shouldCheckAfterPrereleaseChange(true, { ...base, phase, latestVersion: "0.3.11-beta.1" }),
      false,
      `${phase} 时打开也不检查`,
    );
    assert.equal(
      shouldCheckAfterPrereleaseChange(false, { ...base, phase, latestVersion: "0.3.11-beta.1" }),
      false,
      `${phase} 时关闭也不检查`,
    );
  }
  assert.equal(
    shouldCheckAfterPrereleaseChange(true, { ...base, supported: false }),
    false,
    "unsupported 不检查",
  );
  check("isPrereleaseVersion / shouldCheckAfterPrereleaseChange 全边界", () => {});
}

console.log("⑦ 未打包（supported=false）");
{
  const { service, preferences } = makeService({ packaged: false, updates: { autoCheck: false } });
  assert.equal(service.getState().supported, false);
  assert.equal(service.getState().phase, "unsupported");
  autoUpdater.allowPrerelease = false;
  const next = service.setPrerelease(true);
  assert.equal(next.prerelease, true, "仍回显 prerelease");
  assert.equal(preferences.updates.prerelease, true, "仍落盘");
  assert.equal(stats.checkCalls, 0, "dev 下不检查");
  assert.equal(autoUpdater.allowPrerelease, false, "dev 下不碰 autoUpdater");
}

console.log(`\n全部 ${passed} 项断言通过`);
