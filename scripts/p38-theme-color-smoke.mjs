/**
 * P38 自定义主题色冒烟（纯函数级，jiti 直跑 TS，不启动 Electron）。
 *
 * 覆盖：
 * 1. 色值归一化：大小写 / 可选 # / 3 位缩写展开，非法值与 alpha 拒绝；
 * 2. 前景对比色与主题自适应：实底前景在白 / 黑之间自动切换（任意底色 >=4.5）；
 *    浅 / 深底分别校正强调色对比度（>=4.5）；
 * 3. preferences.json 归一化：缺 customColor 回落默认、custom 落盘、非法色值与未知主题色归一化。
 * 4. CSS 变量只覆盖四个强调色变量。
 *
 * 运行：node scripts/p38-theme-color-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-p38-stub-"));
const electronStub = path.join(stubDir, "electron-stub.mjs");
const dataDir = path.join(stubDir, "data");

fs.writeFileSync(
  electronStub,
  `export const app = {
  isPackaged: false,
  getPath: () => ${JSON.stringify(stubDir)},
  getVersion: () => "0.3.18",
  whenReady: () => Promise.resolve(),
};
export const ipcMain = new Proxy({}, { get: () => () => {} });
export class BrowserWindow {}
`,
);

const jiti = createJiti(here, {
  alias: {
    electron: electronStub,
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const {
  CUSTOM_THEME_VAR_NAMES,
  DEFAULT_CUSTOM_COLOR,
  contrastRatio,
  customThemeColorVars,
  normalizeHexColor,
  readableOnColor,
} = await jiti.import("../src/shared/theme-color.ts");
const { PreferencesStore } = await jiti.import("../src/main/stores/preferences.ts");

let passed = 0;
const check = (label, fn) => {
  fn();
  passed += 1;
  console.log(`  ✓ ${label}`);
};

console.log("P38 自定义主题色（纯函数级）");
console.log("① 色值归一化与对比色");

check("接受大小写 / 可选 # / 3 位缩写，统一成大写 #RRGGBB", () => {
  assert.equal(normalizeHexColor("#3b82f6"), "#3B82F6");
  assert.equal(normalizeHexColor("3B82F6"), "#3B82F6");
  assert.equal(normalizeHexColor(" #abc "), "#AABBCC");
});

check("非法色值 / alpha / 颜色名一律返回 null", () => {
  for (const value of ["", "#12", "#12345", "#1234567", "#12345678", "red", "rgb(0,0,0)", null, 123]) {
    assert.equal(normalizeHexColor(value), null, `应拒绝：${String(value)}`);
  }
});

check("前景对比色：蓝底选白字，亮黄底选黑字，任意底色与所选前景对比 >= 4.5", () => {
  assert.equal(readableOnColor("#2563EB"), "#FFFFFF");
  assert.equal(readableOnColor("#FACC15"), "#000000");
  assert.equal(readableOnColor("#000000"), "#FFFFFF");
  assert.equal(readableOnColor("#FFFFFF"), "#000000");
  for (let channel = 0; channel <= 255; channel += 17) {
    const hex = `#${channel.toString(16).padStart(2, "0").repeat(3)}`.toUpperCase();
    assert.ok(
      contrastRatio(hex, readableOnColor(hex)) >= 4.5,
      `${hex} 的前景对比度不足（${contrastRatio(hex, readableOnColor(hex)).toFixed(2)}）`,
    );
  }
});

check("浅色主题：过浅的自定义色自动压暗到白底可读，已达标颜色原样保留", () => {
  const normal = customThemeColorVars("#0F766E", false);
  assert.equal(normal["--primary"], "#0F766E", "达标颜色不改动");
  assert.equal(normal["--primary-foreground"], "#FFFFFF");

  const light = customThemeColorVars("#FFFFFF", false);
  assert.notEqual(light["--primary"], "#FFFFFF", "纯白不能原样当浅底上的强调文字");
  assert.ok(
    contrastRatio(light["--primary"], "#FFFFFF") >= 4.5,
    `压暗后对白底对比度应 >= 4.5（实际 ${contrastRatio(light["--primary"], "#FFFFFF").toFixed(2)}）`,
  );
  assert.equal(light["--primary-foreground"], "#000000");
});

check("深色主题：过深的自定义色自动提亮到深底可读，亮色原样保留", () => {
  const darkVars = customThemeColorVars("#0F172A", true);
  assert.notEqual(darkVars["--primary"], "#0F172A", "深色底上深色强调字必须提亮");
  assert.ok(
    contrastRatio(darkVars["--primary"], "#171717") >= 4.5,
    `提亮后对深底对比度应 >= 4.5（实际 ${contrastRatio(darkVars["--primary"], "#171717").toFixed(2)}）`,
  );
  // 提亮后的强调色（偏亮）作为按钮底时应换黑字。
  assert.equal(darkVars["--primary-foreground"], "#000000");

  const bright = customThemeColorVars("#FACC15", true);
  assert.equal(bright["--primary"], "#FACC15", "深底上已够亮的颜色不强行改");
  assert.equal(bright["--primary-foreground"], "#000000");
});

check("同一色值在浅 / 深主题下自动取不同变体，实底前景始终高对比", () => {
  const color = "#3B82F6";
  const light = customThemeColorVars(color, false);
  const dark = customThemeColorVars(color, true);
  assert.notEqual(light["--primary"], dark["--primary"]);
  assert.ok(contrastRatio(light["--primary"], "#FFFFFF") >= 4.5);
  assert.ok(contrastRatio(dark["--primary"], "#171717") >= 4.5);
  assert.ok(contrastRatio(light["--primary-foreground"], light["--primary"]) >= 4.5);
  assert.ok(contrastRatio(dark["--primary-foreground"], dark["--primary"]) >= 4.5);
});

check("CSS 变量覆盖 primary / sidebar-primary 及成对前景色，非法值回落默认", () => {
  assert.deepEqual([...CUSTOM_THEME_VAR_NAMES].sort(), [
    "--primary",
    "--primary-foreground",
    "--sidebar-primary",
    "--sidebar-primary-foreground",
  ]);
  assert.deepEqual(customThemeColorVars("#0f766e"), {
    "--primary": "#0F766E",
    "--primary-foreground": "#FFFFFF",
    "--sidebar-primary": "#0F766E",
    "--sidebar-primary-foreground": "#FFFFFF",
  });
  assert.equal(customThemeColorVars("not-a-color")["--primary"], DEFAULT_CUSTOM_COLOR);
});

console.log("② PreferencesStore 归一化与持久化");

process.env.GOODJOB_DATA_DIR = dataDir;
const prefsFile = path.join(dataDir, "preferences.json");

check("首次无文件：默认 neutral + 默认自定义色值", () => {
  fs.rmSync(prefsFile, { force: true });
  const store = new PreferencesStore();
  assert.equal(store.appearance.colorTheme, "neutral");
  assert.equal(store.appearance.customColor, DEFAULT_CUSTOM_COLOR);
});

check("旧 preferences.json 缺 customColor 时保留内置主题色并补默认值", () => {
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(
    prefsFile,
    JSON.stringify({
      version: 1,
      appearance: { themeMode: "dark", colorTheme: "blue", fontSize: 14 },
    }),
  );
  const store = new PreferencesStore();
  assert.equal(store.appearance.colorTheme, "blue");
  assert.equal(store.appearance.customColor, DEFAULT_CUSTOM_COLOR);
  assert.equal(store.appearance.themeMode, "dark");
});

check("保存 custom 主题色：归一化落盘、重启读回", () => {
  const store = new PreferencesStore();
  const saved = store.saveAppearance({ colorTheme: "custom", customColor: "#0f766e" });
  assert.equal(saved.colorTheme, "custom");
  assert.equal(saved.customColor, "#0F766E");
  const disk = JSON.parse(fs.readFileSync(prefsFile, "utf8"));
  assert.equal(disk.appearance.customColor, "#0F766E");
  const reopened = new PreferencesStore();
  assert.equal(reopened.appearance.colorTheme, "custom");
  assert.equal(reopened.appearance.customColor, "#0F766E");
});

check("内置主题色全部可保存并重启读回，新扩展主题色在白名单里", () => {
  const builtin = [
    "neutral",
    "blue",
    "green",
    "orange",
    "red",
    "rose",
    "violet",
    "yellow",
    "teal",
    "indigo",
    "fuchsia",
    "lime",
  ];
  const store = new PreferencesStore();
  for (const color of builtin) {
    assert.equal(store.saveAppearance({ colorTheme: color }).colorTheme, color, `${color} 应被白名单接受`);
    assert.equal(new PreferencesStore().appearance.colorTheme, color);
  }
});

check("非法 customColor / 未知主题色回落默认，不把脏值写进界面", () => {
  fs.writeFileSync(
    prefsFile,
    JSON.stringify({
      version: 1,
      appearance: { colorTheme: "neon-green", customColor: "javascript:alert(1)" },
    }),
  );
  const store = new PreferencesStore();
  assert.equal(store.appearance.colorTheme, "neutral");
  assert.equal(store.appearance.customColor, DEFAULT_CUSTOM_COLOR);
});

console.log(`\np38-theme-color-smoke: ok（${passed} 项检查）`);
fs.rmSync(stubDir, { recursive: true, force: true });
