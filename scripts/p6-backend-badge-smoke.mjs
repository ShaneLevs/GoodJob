/**
 * P6 顶栏浏览器入口分态冒烟（jiti 直跑 renderer TS 源码，不启动 Electron，无网络）。
 *
 * 覆盖 `src/renderer/src/lib/browser-backend.ts` 的纯状态机与文案映射：
 * - 5 行状态矩阵：未测出 / 未装 EGO LITE / EGO LITE 空闲 / EGO LITE 运行中 /
 *   EGO LITE 可用但实际跑的是内嵌；
 * - 不明来源的 runtime 回落成 ego-lite，但**不吞掉 running**；
 * - 胶囊文案：ego-lite → EGO LITE、embedded → 内嵌浏览器；running → 执行中、
 *   否则 → 已就绪；
 * - 版本 / 安装路径原样透传给 tooltip（null 保持 null，不编造）。
 *
 * 运行：node scripts/p6-backend-badge-smoke.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
    "@": path.join(here, "..", "src", "renderer", "src"),
  },
});

const { resolveTopbarMode, backendLabel, statusLabel } = await jiti.import(
  "../src/renderer/src/lib/browser-backend.ts",
);

/** 造一份 main 会返回的后端状态（字段齐全，避免用 as 掩盖真实形状）。 */
function backendStatus(overrides = {}) {
  return {
    preferred: "ego-lite",
    activeTaskBackend: null,
    egoLite: {
      installed: true,
      version: "0.6.4.31",
      command: "/Users/shane/.local/bin/ego-browser",
      error: null,
      installUrl: "https://lite.ego.app/",
    },
    embedded: { available: true },
    ...overrides,
  };
}

let checks = 0;
function check(name, fn) {
  fn();
  checks += 1;
  console.log(`  ✓ ${name}`);
}

console.log("① 状态矩阵（lib/browser-backend.ts）");

check("status = null → probing（不画按钮也不画胶囊）", () => {
  const mode = resolveTopbarMode({ status: null, runningBackend: null });
  assert.equal(mode.kind, "probing");
  // null 状态配任何 running 都是 probing：检测没回来就不猜后端。
  assert.equal(
    resolveTopbarMode({ status: null, runningBackend: "ego-lite" }).kind,
    "probing",
  );
  assert.equal(
    resolveTopbarMode({ status: null, runningBackend: "embedded" }).kind,
    "probing",
  );
});

check("preferred = embedded → embedded-entry（保留地球按钮）", () => {
  const embeddedStatus = backendStatus({
    preferred: "embedded",
    egoLite: {
      installed: false,
      version: null,
      command: null,
      error: null,
      installUrl: "https://lite.ego.app/",
    },
  });
  for (const runningBackend of [null, "ego-lite", "embedded"]) {
    assert.deepEqual(resolveTopbarMode({ status: embeddedStatus, runningBackend }), {
      kind: "embedded-entry",
    });
  }
});

check("preferred = ego-lite + 无任务 → pill(ego-lite, running=false)", () => {
  const mode = resolveTopbarMode({ status: backendStatus(), runningBackend: null });
  assert.deepEqual(mode, {
    kind: "pill",
    backend: "ego-lite",
    running: false,
    version: "0.6.4.31",
    command: "/Users/shane/.local/bin/ego-browser",
  });
});

check("preferred = ego-lite + ego-lite 心跳 → pill(ego-lite, running=true)", () => {
  const mode = resolveTopbarMode({ status: backendStatus(), runningBackend: "ego-lite" });
  assert.equal(mode.kind, "pill");
  assert.equal(mode.backend, "ego-lite");
  assert.equal(mode.running, true);
});

check("preferred = ego-lite + embedded 心跳 → pill(embedded, running=true)", () => {
  // 用户装了 EGO LITE，但这一轮任务是在切换前 / 检测缓存期间落到内嵌后端的：
  // 胶囊必须如实显示当前执行路径，不能拿 preferred 冒充运行后端。
  const mode = resolveTopbarMode({ status: backendStatus(), runningBackend: "embedded" });
  assert.equal(mode.kind, "pill");
  assert.equal(mode.backend, "embedded");
  assert.equal(mode.running, true);
});

check("不明 runtime 按 ego-lite 处理，且不吞掉 running", () => {
  const mode = resolveTopbarMode({ status: backendStatus(), runningBackend: "agent-browser" });
  assert.equal(mode.kind, "pill");
  assert.equal(mode.backend, "ego-lite");
  assert.equal(mode.running, true);
});

check("版本 / 安装路径未知时保持 null（不编造）", () => {
  const status = backendStatus({
    egoLite: {
      installed: true,
      version: null,
      command: null,
      error: null,
      installUrl: "https://lite.ego.app/",
    },
  });
  const mode = resolveTopbarMode({ status, runningBackend: null });
  assert.equal(mode.kind, "pill");
  assert.equal(mode.version, null);
  assert.equal(mode.command, null);
});

console.log("② 文案映射");

check("后端名：ego-lite → EGO LITE，embedded → 内嵌浏览器", () => {
  assert.equal(backendLabel("ego-lite"), "EGO LITE");
  assert.equal(backendLabel("embedded"), "内嵌浏览器");
});

check("运行态：running → 执行中，否则 → 已就绪", () => {
  assert.equal(statusLabel(true), "执行中");
  assert.equal(statusLabel(false), "已就绪");
});

check("默认（本机已装 EGO LITE）胶囊读作「EGO LITE · 已就绪」", () => {
  const mode = resolveTopbarMode({ status: backendStatus(), runningBackend: null });
  assert.equal(mode.kind, "pill");
  const text = `${backendLabel(mode.backend)} · ${statusLabel(mode.running)}`;
  assert.equal(text, "EGO LITE · 已就绪");
});

check("运行中胶囊读作「EGO LITE · 执行中」", () => {
  const mode = resolveTopbarMode({ status: backendStatus(), runningBackend: "ego-lite" });
  assert.equal(mode.kind, "pill");
  const text = `${backendLabel(mode.backend)} · ${statusLabel(mode.running)}`;
  assert.equal(text, "EGO LITE · 执行中");
});

console.log(`\np6-backend-badge-smoke: ${checks} 项全部通过`);
