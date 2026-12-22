/**
 * P6 顶栏浏览器入口分态冒烟（jiti 直跑 renderer TS 源码，不启动 Electron，无网络）。
 *
 * 覆盖 `src/renderer/src/lib/browser-backend.ts` 的纯状态机与文案映射：
 * - 3 行状态矩阵：未测出 / 已装 EGO LITE / 未装 EGO LITE（运行中态各自组合）；
 * - 版本 / 安装路径原样透传给 tooltip（null 保持 null，不编造）；
 * - 文案：已就绪 / 执行中。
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

const { applyAgentStepEvent, resolveTopbarMode, statusLabel } = await jiti.import(
  "../src/renderer/src/lib/browser-backend.ts",
);

/** 造一份 main 会返回的 EGO LITE 状态（字段齐全，避免用 as 掩盖真实形状）。 */
function backendStatus(overrides = {}) {
  return {
    installed: true,
    version: "0.6.4.31",
    command: "/Users/shane/.local/bin/ego-browser",
    error: null,
    installUrl: "https://lite.ego.app/",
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

check("status = null → probing（不画胶囊）", () => {
  assert.equal(resolveTopbarMode({ status: null, running: false }).kind, "probing");
  // null 状态配任何 running 都是 probing：检测没回来就不猜。
  assert.equal(resolveTopbarMode({ status: null, running: true }).kind, "probing");
});

check("未安装 EGO LITE → pill(installed=false)", () => {
  const status = backendStatus({ installed: false, version: null, command: null });
  for (const running of [false, true]) {
    assert.deepEqual(resolveTopbarMode({ status, running }), {
      kind: "pill",
      installed: false,
      running,
    });
  }
});

check("已装 + 无任务 → pill(已就绪)", () => {
  const mode = resolveTopbarMode({ status: backendStatus(), running: false });
  assert.deepEqual(mode, {
    kind: "pill",
    installed: true,
    running: false,
    version: "0.6.4.31",
    command: "/Users/shane/.local/bin/ego-browser",
  });
});

check("已装 + 任务运行中 → pill(running=true)", () => {
  const mode = resolveTopbarMode({ status: backendStatus(), running: true });
  assert.equal(mode.kind, "pill");
  assert.equal(mode.installed, true);
  assert.equal(mode.running, true);
});

check("版本 / 安装路径未知时保持 null（不编造）", () => {
  const status = backendStatus({ version: null, command: null });
  const mode = resolveTopbarMode({ status, running: false });
  assert.equal(mode.kind, "pill");
  assert.equal(mode.version, null);
  assert.equal(mode.command, null);
});

console.log("② 文案映射");

check("运行态：running → 执行中，否则 → 已就绪", () => {
  assert.equal(statusLabel(true), "执行中");
  assert.equal(statusLabel(false), "已就绪");
});

check("默认（本机已装 EGO LITE）胶囊读作「EGO LITE · 已就绪」", () => {
  const mode = resolveTopbarMode({ status: backendStatus(), running: false });
  assert.equal(mode.kind, "pill");
  assert.equal(`EGO LITE · ${statusLabel(mode.running)}`, "EGO LITE · 已就绪");
});

check("运行中胶囊读作「EGO LITE · 执行中」", () => {
  const mode = resolveTopbarMode({ status: backendStatus(), running: true });
  assert.equal(mode.kind, "pill");
  assert.equal(`EGO LITE · ${statusLabel(mode.running)}`, "EGO LITE · 执行中");
});

console.log("③ agent:step 事件归约（status 是唯一真源）");

const sampleStep = {
  id: "step_aaaaaaaaaaaa",
  key: "agent",
  action: "ego.script",
  command: ["ego-browser", "nodejs"],
  ok: true,
  summary: "脚本执行完成",
  error: null,
  durationMs: 10,
  at: "2026-12-22T00:00:00.000Z",
};

check("status 心跳驱动运行态", () => {
  assert.equal(applyAgentStepEvent(false, { type: "status", running: true, key: "agent" }), true);
  assert.equal(applyAgentStepEvent(true, { type: "status", running: false, key: null }), false);
});

check("收尾 status(false) 之后迟到的 step 审计事件不会重新点亮执行中", () => {
  const finished = applyAgentStepEvent(true, { type: "status", running: false, key: "agent" });
  assert.equal(finished, false);
  assert.equal(
    applyAgentStepEvent(finished, { type: "step", step: sampleStep, workspaceId: "ws_1234567890ab" }),
    false,
  );
});

console.log(`\np6-backend-badge-smoke: ${checks} 项全部通过`);
