/**
 * 为官网「模拟面试」板块实拍隔离实例截图：语音模式面试、逐题复盘参考思路、面试语料库。
 * 用法：先 pnpm build，再 node website/scripts/capture-interview-shots.mjs（只写 .tmp/site-shots 隔离数据）。
 */
import fs from "node:fs";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { markOnboardingDone } from "../../scripts/lib/test-home.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../..");
const HOME = path.join(REPO, ".tmp", "site-shots");
const DATA = path.join(HOME, "data");
const WS = path.join(DATA, "workspaces", "ws_demo0000site");
const OUT = path.join(REPO, "website", "public", "assets", "captures");

const freePort = () =>
  new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });

fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(HOME, { recursive: true });

await new Promise((resolve, reject) => {
  const seed = spawn(process.execPath, [path.join(HERE, "seed-demo-workspace.mjs"), HOME]);
  seed.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`seed exited ${code}`))));
});

const prefsPath = path.join(DATA, "preferences.json");
markOnboardingDone(DATA);
const prefs = JSON.parse(fs.readFileSync(prefsPath, "utf8"));
prefs.appearance = { ...(prefs.appearance || {}), themeMode: "light" };
fs.writeFileSync(prefsPath, JSON.stringify(prefs, null, 2));

// 占位语音配置（密文占位只让界面判定为已配置，绝不请求真实服务）
fs.writeFileSync(path.join(DATA, "voice.json"), JSON.stringify({
  version: 1,
  tts: { provider: "bailian", endpoint: "trial.cn-beijing.maas.aliyuncs.com", model: "qwen-audio-3.0-tts-flash", voice: "longanlingxi", speed: 1, apiKeyEncrypted: "demo-placeholder" },
  asr: { provider: "bailian", endpoint: "trial.cn-beijing.maas.aliyuncs.com", model: "qwen-audio-3.1-asr-flash-streaming", voice: "", speed: 1, apiKeyEncrypted: "demo-placeholder" },
}, null, 2), { mode: 0o600 });

fs.writeFileSync(path.join(DATA, "exports.json"), JSON.stringify({
  version: 1,
  folders: [{ key: "demo", label: "导出", path: path.join(HOME, "exports") }],
  defaultKey: "demo",
}, null, 2), { mode: 0o600 });

// 语音面试记录（进行中）
const ivVoice = "iv_7a1c9e3b5d2f";
const baseIv = JSON.parse(fs.readFileSync(path.join(WS, "interviews", "iv_4b8f21c05d7a.json"), "utf8"));
const voiceIv = {
  ...baseIv,
  id: ivVoice,
  config: { mode: "voice", focus: "指标口径设计取舍、ClickHouse 性能优化与跨团队推进" },
  review: null,
  reviewStatus: "pending",
  reviewError: null,
  status: "running",
  createdAt: "2026-12-08T13:00:00.000Z",
  finishedAt: null,
};
fs.writeFileSync(path.join(WS, "interviews", `${ivVoice}.json`), JSON.stringify(voiceIv, null, 2));

const convDir = path.join(WS, "conversations");
const baseConv = JSON.parse(fs.readFileSync(path.join(convDir, `${encodeURIComponent("interview:iv_4b8f21c05d7a")}.json`), "utf8"));
const voiceConv = {
  ...baseConv,
  key: `interview:${ivVoice}`,
  title: "观澜数据 · 语音模拟面试",
  messages: baseConv.messages.slice(0, 4),
};
fs.writeFileSync(path.join(convDir, `${encodeURIComponent(voiceConv.key)}.json`), JSON.stringify(voiceConv, null, 2));

const fakeEgo = path.join(HOME, "fake-ego-browser");
fs.writeFileSync(fakeEgo, "#!/bin/sh\necho 'ego-browser 1.0.0'\n", { mode: 0o755 });

const port = await freePort();
const logStream = fs.openSync(path.join(REPO, "logs", "capture-interview.log"), "w");
const child = spawn(path.join(REPO, "node_modules", ".bin", "electron"), [".", `--remote-debugging-port=${port}`], {
  cwd: REPO,
  env: { ...process.env, GOODJOB_HOME: HOME, GOODJOB_DATA_DIR: DATA, GOODJOB_EGO_BROWSER: fakeEgo },
  detached: true,
  stdio: ["ignore", logStream, logStream],
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let target = null;
for (let i = 0; i < 60; i++) {
  await sleep(500);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`);
    const list = await res.json();
    target = list.find((t) => t.type === "page" && t.url.startsWith("file://"));
    if (target) break;
  } catch {}
}
if (!target) { console.error("no target"); process.exit(1); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => { ws.onopen = r; });
let seq = 0;
const pending = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
};
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++seq;
  pending.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  return r.result?.value;
};
const clickByText = (tag, text) => evaluate(`(() => {
  const els = [...document.querySelectorAll(${JSON.stringify(tag)})];
  const el = els.find(e => (e.textContent || '').trim() === ${JSON.stringify(text)});
  if (el) { el.click(); return true; }
  return false;
})()`);

async function shootJpg(name, maxWidth = 1600) {
  await sleep(900);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const tmpPng = path.join(HOME, `${name}.png`);
  fs.writeFileSync(tmpPng, Buffer.from(data, "base64"));
  const jpg = path.join(OUT, `${name}.jpg`);
  execFileSync("sips", ["-Z", String(maxWidth), "-s", "format", "jpeg", "-s", "formatOptions", "82", tmpPng, "--out", jpg], { stdio: "ignore" });
  console.log("saved", jpg);
}

await send("Page.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
await sleep(5000);
await evaluate(`localStorage.setItem('goodjob.ui.v3', JSON.stringify({ ...(JSON.parse(localStorage.getItem('goodjob.ui.v3') || '{}')), theme: 'light', interviewModuleInitialized: true }))`);
await sleep(500);

// 1. 语音模式面试详情（进行中的那场）
await clickByText("button", "模拟面试");
await sleep(1500);
await evaluate(`(() => {
  const rows = [...document.querySelectorAll('button, div, li')].filter(el => (el.textContent || '').includes('语音') && (el.textContent || '').includes('指标口径'));
  rows.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
  rows[0]?.click();
})()`);
await sleep(1500);
await shootJpg("interview-voice-live");

// 2. 复盘完成的面试：滚动右侧复盘卡到「逐题复盘」并展开参考回答思路
const pos = await evaluate(`(() => {
  const candidates = [...document.querySelectorAll('button, div, li')].filter(el => (el.textContent || '').includes('共 3 题') && (el.textContent || '').includes('文本'));
  candidates.sort((a, b) => (a.textContent || '').length - (b.textContent || '').length);
  const el = candidates[0];
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
})()`);
console.log('pos', pos);
await send("Input.dispatchMouseEvent", { type: "mousePressed", x: pos.x, y: pos.y, button: "left", clickCount: 1 });
await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: pos.x, y: pos.y, button: "left", clickCount: 1 });
await sleep(1800);
console.log('open ref:', await evaluate(`(() => {
  const triggers = [...document.querySelectorAll('button')].filter(b => (b.textContent || '').includes('参考回答思路'));
  triggers.forEach(b => { if (b.getAttribute('aria-expanded') !== 'true') b.click(); });
  const target = triggers[triggers.length - 1];
  if (!target) return 'none';
  let scroller = target.parentElement;
  while (scroller && scroller.scrollHeight <= scroller.clientHeight + 20) scroller = scroller.parentElement;
  if (scroller) {
    const top = target.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 210;
    scroller.scrollTop = top;
  }
  return { count: triggers.length, scrollerFound: Boolean(scroller) };
})()`));
await sleep(900);
await shootJpg("interview-review-rounds");

// 3. 面试语料库
await clickByText("button", "面试语料库");
await sleep(1800);
await shootJpg("corpus-light");

try { process.kill(-child.pid); } catch {}
ws.close();
process.exit(0);
