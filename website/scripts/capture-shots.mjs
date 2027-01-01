/**
 * 用隔离实例 + 固定演示数据，截一组「真实界面」图，给产品首页、README 和用户手册用。
 *
 *   pnpm build && node website/scripts/capture-shots.mjs
 *
 * 输出到 website/public/assets/captures/（全图 1100 宽 JPG，卡片裁切 840 宽 JPG）
 * 以及手册用的 website/public/docs/shots/*.png（2x PNG）。
 * 首页组件直接引用 OUT 下的 JPG，改完跑 npm run build 即自动打包。
 * 每次运行都会重建 .tmp/site-shots 下的数据目录，不碰 ~/.goodjob。
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const REPO = path.resolve(new URL("../..", import.meta.url).pathname);
const HOME = path.join(REPO, ".tmp", "site-shots");
const OUT = path.join(REPO, "website", "public", "assets", "captures");
const DOCS_SHOTS = path.join(REPO, "website", "public", "docs", "shots");
const THEMES = ["light", "dark"];
const KEEP_PANELS = ["简历", "岗位", "高级后端工程师 · 数据平台", "任务流"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function findTarget(port) {
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await res.json();
      const page = targets.find((item) => item.type === "page" && item.url.includes("index.html"));
      if (page) return page;
    } catch {}
    await sleep(500);
  }
  throw new Error("没有找到应用页面 target（Electron 可能没起来）");
}

async function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  const errors = [];
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
      return;
    }
    if (msg.method === "Runtime.exceptionThrown") {
      errors.push(msg.params.exceptionDetails?.exception?.description ?? "unknown exception");
    }
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  function send(method, params = {}) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, (msg) =>
        msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result),
      );
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails !== undefined) {
      throw new Error(`eval failed: ${JSON.stringify(result.exceptionDetails).slice(0, 500)}`);
    }
    return result.result.value;
  }
  return { send, evaluate, errors, ws };
}

const TAP = `(() => {
  window.__tap = (el) => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    el.click();
  };
  return true;
})()`;

const clickRail = (label) => `(() => {
  const button = [...document.querySelectorAll("nav button")].find(
    (node) => (node.textContent ?? "").trim() === ${JSON.stringify(label)},
  );
  if (!button) return false;
  window.__tap(button);
  return true;
})()`;

const clickTab = (label) => `(() => {
  const dock = document.querySelector('section[aria-label="数据面板"]');
  if (!dock) return false;
  const tab = [...dock.querySelectorAll("button")].find((node) => {
    const text = (node.querySelector("span.truncate")?.textContent ?? node.textContent ?? "").trim();
    return text === ${JSON.stringify(label)};
  });
  if (!tab) return false;
  window.__tap(tab);
  return true;
})()`;

/** 通过设置页「外观」下拉真正切换应用 themeMode（React 状态、.dark、Markdown 预览一起切）。 */
const switchThemeViaSettings = (dark) => `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const settingsBtn = document.querySelector('button[aria-label="设置"]');
  if (!settingsBtn) return "no-settings-btn";
  window.__tap(settingsBtn);
  await sleep(700);
  const trigger = document.querySelector('button[aria-label="界面主题"]');
  if (!trigger) return "no-theme-trigger";
  window.__tap(trigger);
  await sleep(400);
  const wanted = ${dark ? '"深色"' : '"浅色"'};
  const option = [...document.querySelectorAll('[role="option"]')].find(
    (node) => (node.textContent ?? "").trim() === wanted,
  );
  if (!option) return "no-option";
  window.__tap(option);
  await sleep(600);
  // 关闭设置弹窗（点「返回工作空间」比合成 Escape 更贴近真实操作）
  const back = [...document.querySelectorAll("button")].find(
    (node) => (node.textContent ?? "").trim() === "返回工作空间",
  );
  if (back) window.__tap(back);
  await sleep(700);
  return document.documentElement.classList.contains("dark") === ${dark ? "true" : "false"};
})()`;

const shoot = async (send, name, dir = OUT) => {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(dir, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`  · ${name}.png`);
};

const rectOf = (expr) => `(() => {
  const el = ${expr};
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
})()`;

const DOCK = `document.querySelector('section[aria-label="数据面板"]')`;
const CARD = `document.querySelector('[data-slot="message-scroller"]')`;

const shootClip = async (send, name, rect) => {
  const { data } = await send("Page.captureScreenshot", {
    format: "png",
    clip: { ...rect, scale: 2 },
    captureBeyondViewport: false,
  });
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`  · ${name}.png`);
};

/** 只保留固定的 4 个右栏页签（清掉公司详情等临时页签），并关闭弹窗。 */
const resetPanels = `(() => {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
  const dock = document.querySelector('section[aria-label="数据面板"]');
  if (dock) {
    for (const label of ["关闭公司面板", "关闭公司详情面板"]) {
      for (const b of dock.querySelectorAll('button[aria-label="' + label + '"]')) window.__tap(b);
    }
    // 按标题判断：关闭文本不在固定列表里的页签
    const keep = ${JSON.stringify(KEEP_PANELS)};
    for (const closeBtn of dock.querySelectorAll('button[aria-label="关闭岗位面板"], button[aria-label="关闭公司面板"]')) {
      const holder = closeBtn.closest('[class*="group"]') || closeBtn.parentElement;
      const text = (holder?.textContent ?? "").replace(/×|关闭.*/g, "").trim();
      if (holder && !keep.some((k) => text.includes(k))) window.__tap(closeBtn);
    }
  }
  return true;
})()`;

/** 把主对话滚到底部，并选中主对话线程（避免历史消息顶部被悬浮工具条压住）。 */
const scrollChatToBottom = `(() => {
  const vp = document.querySelector('[data-slot="message-scroller-viewport"]');
  if (vp) vp.scrollTop = vp.scrollHeight;
  return vp ? { top: vp.scrollTop, height: vp.scrollHeight } : null;
})()`;

const selectThread = (title) => `(async () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const trigger = document.querySelector('button[aria-label="历史对话"]');
  if (!trigger) return "no-history";
  window.__tap(trigger);
  await sleep(500);
  const row = [...document.querySelectorAll('[data-radix-popper-content-wrapper] button, [role="dialog"] button')].find(
    (node) => (node.textContent ?? "").includes(${JSON.stringify(title)}),
  );
  if (!row) { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); return "no-row"; }
  window.__tap(row);
  await sleep(1000);
  return true;
})()`;

function toJpeg(png, jpg, maxWidth) {
  if (process.platform === "darwin") {
    execFileSync("sips", ["-Z", String(maxWidth), "-s", "format", "jpeg", "-s", "formatOptions", "80", png, "--out", jpg]);
    return;
  }
  execFileSync("python3", ["-c", `
from PIL import Image
im = Image.open(${JSON.stringify(png)})
w, h = im.size
if w > ${maxWidth}:
    im = im.resize((${maxWidth}, round(h * ${maxWidth} / w)), Image.LANCZOS)
im.convert("RGB").save(${JSON.stringify(jpg)}, quality=84)
`]);
}

const port = await freePort();
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(DOCS_SHOTS, { recursive: true });
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });

const seed = spawn(process.execPath, [path.join(REPO, "website", "scripts", "seed-demo-workspace.mjs"), HOME], {
  stdio: "inherit",
});
await new Promise((resolve, reject) => {
  seed.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`seed exited ${code}`))));
});
const prefsPath = path.join(HOME, "data", "preferences.json");
const prefs = JSON.parse(fs.readFileSync(prefsPath, "utf8"));
prefs.onboarding = { version: 1, completed: true, completedAt: new Date().toISOString() };
fs.writeFileSync(prefsPath, JSON.stringify(prefs, null, 2));
// 截图演示数据不连真实服务：给语音与导出目录写占位配置，避免设置页显示「新手引导 2/5」
// （无需真实 Key，密文占位只用于让界面判定为已配置，绝不用于任何真实请求）。
fs.writeFileSync(path.join(HOME, "data", "voice.json"), JSON.stringify({
  version: 1,
  tts: { provider: "bailian", endpoint: "trial.cn-beijing.maas.aliyuncs.com", model: "qwen-audio-3.0-tts-flash", voice: "longanlingxi", speed: 1, apiKeyEncrypted: "demo-placeholder" },
  asr: { provider: "bailian", endpoint: "trial.cn-beijing.maas.aliyuncs.com", model: "qwen-audio-3.1-asr-flash-streaming", voice: "", speed: 1, apiKeyEncrypted: "demo-placeholder" },
}, null, 2), { mode: 0o600 });
fs.writeFileSync(path.join(HOME, "data", "exports.json"), JSON.stringify({
  version: 1,
  folders: [{ key: "demo", label: "导出", path: path.join(HOME, "exports") }],
  defaultKey: "demo",
}, null, 2), { mode: 0o600 });
fs.mkdirSync(path.join(HOME, "exports"), { recursive: true });

// 演示 EGO LITE 已安装（只回 --version，不执行任何浏览器动作），
// 让顶栏胶囊显示「EGO LITE · 已就绪」、设置页「新手引导 5/5」。
const fakeEgo = path.join(HOME, "fake-ego-browser");
fs.writeFileSync(fakeEgo, "#!/bin/sh\necho 'ego-browser 1.0.0'\n", { mode: 0o755 });

// 先写几条像样的运行日志，让手册「运行日志」截图有真实可读的事件
const today = new Date().toISOString().slice(0, 10);
const logDir = path.join(HOME, "data", "logs", today);
fs.rmSync(logDir, { recursive: true, force: true });
fs.mkdirSync(logDir, { recursive: true });
const traceId = "9f3a12c8-4d2e-4b1a-9c8d-2e7f5a1b3c4d";
const logLines = [
  { source: "app", event: "app:ready", level: "info", version: "0.4.5", platform: "darwin" },
  { source: "agent", event: "run:start", trace: traceId, key: "agent", runId: traceId, model: "claude-sonnet-4-6" },
  { source: "agent", event: "ai:request", trace: traceId, key: "agent", model: "claude-sonnet-4-6", messages: 6, tools: 42 },
  { source: "agent", event: "ai:response", trace: traceId, key: "agent", ms: 1820, toolCalls: 2, finishReason: "tool-calls" },
  { source: "task", event: "task:finish", trace: traceId, type: "job-match", target: "job_a10f7c3e9b21", status: "ok", ms: 6840, score: 85 },
  { source: "agent", event: "run:finish", trace: traceId, key: "agent", runId: traceId, status: "ok", ms: 41200, firstChunkMs: 920, steps: 3, tokens: { input: 18420, output: 1264 } },
].map((entry, i) => JSON.stringify({ at: new Date(Date.now() - (6 - i) * 42000).toISOString(), ...entry }));
fs.writeFileSync(path.join(logDir, "runs.jsonl"), logLines.join("\n") + "\n");

const logFile = path.join(REPO, "logs", "site-shots.log");
const logStream = fs.openSync(logFile, "w");
const child = spawn(
  path.join(REPO, "node_modules", ".bin", "electron"),
  [".", `--remote-debugging-port=${port}`],
  {
    cwd: REPO,
    env: {
      ...process.env,
      GOODJOB_HOME: HOME,
      GOODJOB_DATA_DIR: path.join(HOME, "data"),
      GOODJOB_EGO_BROWSER: fakeEgo,
    },
    detached: true,
    stdio: ["ignore", logStream, logStream],
  },
);
child.unref();

let client = null;
try {
  const target = await findTarget(port);
  client = await connect(target);
  const { send, evaluate, errors } = client;
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });

  for (let i = 0; i < 100; i++) {
    const ready = await evaluate(
      `document.querySelector("nav") !== null && document.querySelector("textarea") !== null`,
    );
    if (ready) break;
    await sleep(400);
  }
  await evaluate(TAP);
  await sleep(1500);

  for (const theme of THEMES) {
    const dark = theme === "dark";
    const ok = await evaluate(switchThemeViaSettings(dark));
    if (ok !== true) throw new Error(`切换 ${theme} 主题失败：${ok}`);
    await evaluate(`(() => {
      const dark = ${dark};
      const sel = [...document.querySelectorAll('[aria-label]')].find(n => n.getAttribute('aria-label') === '界面主题');
      return true;
    })()`);
    await sleep(600);

    // 主 Agent + 岗位详情
    await evaluate(clickRail("GoodJob"));
    await sleep(600);
    await evaluate(selectThread("按观澜数据的 JD"));
    await evaluate(clickTab("高级后端工程师 · 数据平台"));
    await sleep(800);
    await evaluate(scrollChatToBottom);
    await sleep(400);
    await shoot(send, `agent-job-${theme}`);

    // 岗位表（同时导出 README / 手册用的整页 PNG）
    await evaluate(clickTab("岗位"));
    await sleep(800);
    await shoot(send, `jobs-list-${theme}`);
    if (theme === "light") {
      fs.copyFileSync(path.join(OUT, "jobs-list-light.png"), path.join(DOCS_SHOTS, "jobs-light.png"));
    } else {
      fs.copyFileSync(path.join(OUT, "jobs-list-dark.png"), path.join(DOCS_SHOTS, "jobs-dark.png"));
    }

    // 简历面板（预览）
    await evaluate(clickTab("简历"));
    await sleep(900);
    await shoot(send, `resume-${theme}`);

    // 任务流页签
    await evaluate(clickTab("任务流"));
    await sleep(900);
    await shoot(send, `workflow-${theme}`);

    if (theme === "light") {
      // 卡片裁切（README 2x2 宫格 + 官网下载区）：趁 4 个固定页签还在、还没打开公司页签
      for (const [tab, slug] of [["岗位", "jobs"], ["简历", "resume"], ["任务流", "workflow"]]) {
        const hit = await evaluate(clickTab(tab));
        await sleep(700);
        const dock = await evaluate(rectOf(DOCK));
        if (dock && hit) {
          await shootClip(send, `card-${slug}`, {
            x: dock.x,
            y: dock.y,
            width: dock.width,
            height: Math.round(dock.width * 0.75),
          });
        } else {
          console.warn(`  ! 未截到 card-${slug}（tab=${hit}, dock=${JSON.stringify(dock)}）`);
        }
      }
      await evaluate(clickTab("高级后端工程师 · 数据平台"));
      await sleep(500);

      // 公司列表与公司详情（调研快照）
      await evaluate(clickRail("GoodJob"));
      await sleep(600);
      await evaluate(clickTab("高级后端工程师 · 数据平台"));
      await sleep(500);
      await evaluate(`(() => {
        const trigger = document.querySelector('button[aria-label="打开数据面板"]');
        if (trigger) window.__tap(trigger);
        return true;
      })()`);
      await sleep(500);
      await evaluate(`(() => {
        const item = [...document.querySelectorAll('[role="menuitem"]')].find(
          (node) => (node.textContent ?? "").trim() === "公司",
        );
        if (item) window.__tap(item);
        return true;
      })()`);
      await sleep(900);
      await shoot(send, "companies-light");

      // 点开观澜数据公司详情
      await evaluate(`(() => {
        const row = [...document.querySelectorAll('section[aria-label="数据面板"] button')].find(
          (node) => (node.textContent ?? "").includes("观澜数据"),
        );
        if (row) window.__tap(row);
        return true;
      })()`);
      await sleep(1000);
      await evaluate(`(() => {
        const tab = [...document.querySelectorAll('section[aria-label="数据面板"] [role="tab"]')].find(
          (node) => (node.textContent ?? "").trim() === "调研快照",
        );
        if (tab) window.__tap(tab);
        return true;
      })()`);
      await sleep(800);
      await evaluate(clickTab("高级后端工程师 · 数据平台"));
      await sleep(600);
      await evaluate(scrollChatToBottom);
      await sleep(300);
      await shoot(send, "company-light");

      // 手册：干净的岗位详情浅色图（无脏测试岗位名）
      await shoot(send, "detail-light", DOCS_SHOTS);

      // 求职偏好页（先滚到包含排除词的卡片位置，完整展示偏好条件）
      await evaluate(clickRail("求职偏好"));
      await sleep(1000);
      await shoot(send, "preferences-light");

      // 模拟面试页
      await evaluate(clickRail("模拟面试"));
      await sleep(1200);
      await shoot(send, "interview-light");

      // 手册：运行日志设置页
      await evaluate(clickRail("GoodJob"));
      await sleep(500);
      await evaluate(`(() => {
        const btn = document.querySelector('button[aria-label="设置"]');
        if (btn) window.__tap(btn);
        return true;
      })()`);
      await sleep(900);
      await evaluate(`(() => {
        const item = [...document.querySelectorAll('button')].find((n) => (n.textContent ?? "").trim() === "运行日志");
        if (item) window.__tap(item);
        return true;
      })()`);
      await sleep(1000);
      // 点最后一条 run:finish（演示日志里唯一的完整一行），展开详情
      await evaluate(`(() => {
        const rows = [...document.querySelectorAll('button, [role="button"]')].filter(
          (n) => (n.textContent ?? "").includes("run:finish"),
        );
        const row = rows[rows.length - 1];
        if (row) window.__tap(row);
        return true;
      })()`);
      await sleep(600);
      await shoot(send, "runtime-log", DOCS_SHOTS);
      await evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }))`);
      await sleep(700);

      // 回到岗位详情页签，准备卡片审批裁切
      await evaluate(clickTab("高级后端工程师 · 数据平台"));
      await sleep(500);
    }

    // 深色轮：关掉浅色轮临时打开的公司页签，回到干净的岗位详情
    if (theme === "dark") {
      await evaluate(clickRail("GoodJob"));
      await sleep(500);
      // 顶栏「展开数据面板」只在 panelOpen=false 时点，避免把已打开的面板点关
      await evaluate(`(() => {
        const btn = [...document.querySelectorAll('button')].find((b) =>
          b.getAttribute("aria-label") === "展开数据面板" ||
          b.getAttribute("aria-label") === "展开数据面板（浮层）",
        );
        if (btn) window.__tap(btn);
        return btn?.getAttribute("aria-label") ?? "already-open";
      })()`);
      await sleep(600);
      // 深色轮起点与浅色轮起点一致（干净 4 个页签、岗位详情聚焦）：
      // 关掉深色轮临时打开的「公司」页签并重新切回岗位详情，再截两张深色图。
      await evaluate(clickTab("简历"));
      await sleep(500);
      await evaluate(clickTab("岗位"));
      await sleep(500);
      await evaluate(selectThread("按观澜数据的 JD"));
      await evaluate(clickTab("高级后端工程师 · 数据平台"));
      await sleep(800);
      await evaluate(scrollChatToBottom);
      await sleep(400);
      await shoot(send, "agent-job-dark-clean");
      fs.copyFileSync(path.join(OUT, "agent-job-dark-clean.png"), path.join(OUT, "agent-job-dark.png"));
      await sleep(200);
      await shoot(send, "detail-dark", DOCS_SHOTS);
      fs.rmSync(path.join(OUT, "agent-job-dark-clean.png"), { force: true });
    }

    // 审批对话（ego_run 审批卡）
    await evaluate(selectThread("把观澜数据这个岗位投出去"));
    await sleep(500);
    await shoot(send, `approval-${theme}`);

    if (theme === "light") {
      const chatCard = await evaluate(rectOf(CARD));
      if (chatCard) {
        await shootClip(send, "card-approval", {
          x: chatCard.x,
          y: chatCard.y,
          width: chatCard.width,
          height: Math.round(chatCard.width * 0.75),
        });
      }
    }
  }

  // 恢复浅色并写回偏好，避免临时设置残留（下一轮跑前也会重建）
  await evaluate(switchThemeViaSettings(false));
  if (errors.length > 0) console.warn("页面异常：", errors.join(" | "));

  const pageShots = new Map([
    ["agent-job-light", 1100],
    ["jobs-list-light", 1100],
    ["interview-light", 1100],
    ["preferences-light", 1100],
    ["approval-dark", 1100],
    ["company-light", 1100],
    ["card-resume", 840],
    ["card-jobs", 840],
    ["card-workflow", 840],
    ["card-approval", 840],
  ]);
  for (const [name, width] of pageShots) {
    const png = path.join(OUT, `${name}.png`);
    if (!fs.existsSync(png)) {
      console.warn(`缺少截图：${name}.png`);
      continue;
    }
    toJpeg(png, path.join(OUT, `${name}.jpg`), width);
  }
  for (const entry of fs.readdirSync(OUT)) {
    if (entry.endsWith(".png")) fs.rmSync(path.join(OUT, entry));
  }
  console.log(`captures → ${path.relative(REPO, OUT)}`);
  console.log(`docs shots → ${path.relative(REPO, DOCS_SHOTS)}`);
} finally {
  client?.ws?.close();
  child.kill?.();
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {}
}
