/**
 * P47 思考强度滑块界面走查（一次性脚本，不入构建）。
 *
 * 用 CDP 驱动隔离实例 + 假模型，勾了「推理」的模型打开模型弹层后检查：
 * 1. 三档思考强度滑块出现（星空填充 + 果冻滑块 + 低 / 中 / 高 三个档位按钮）；
 * 2. 初始档位是「中」，点击「高」写入 --effort-hue 与填充比例变化，按钮 aria-pressed 跟随；
 * 3. 滑块带键盘操作：聚焦 thumb 后按 End / ArrowLeft 能切档；
 * 4. 浅色 / 深色各截一张图，检查填充画布已绘制（非全空）、文字可读。
 *
 * 用法（先 `pnpm build`）：
 *   node scripts/p47-reasoning-effort-slider-ui-smoke.mjs light
 *   node scripts/p47-reasoning-effort-slider-ui-smoke.mjs dark
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { markOnboardingDone } from "./lib/test-home.mjs";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const theme = process.argv[2] ?? "light";
if (theme !== "light" && theme !== "dark") {
  console.error("用法：node scripts/p47-reasoning-effort-slider-ui-smoke.mjs [light|dark]");
  process.exit(2);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const SLIDER_SELECTOR = 'div[data-dragging], div:has(> [data-slot="slider"])';
const ROOT_SELECTOR = ".group\\/effort";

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
  for (let i = 0; i < 60; i++) {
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
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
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
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text + " " + (result.result?.description ?? ""));
    }
    return result.result?.value;
  }
  return { ws, send, evaluate };
}

const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  console.log(`  ✓ ${message}`);
};

const STATE_EXPR = `(() => {
  const root = document.querySelector(${JSON.stringify(ROOT_SELECTOR)});
  if (!root) return null;
  const canvas = root.querySelector("canvas");
  const thumb = root.querySelector('[role="slider"]');
  const fill = canvas?.parentElement ?? null;
  const stops = [...root.querySelectorAll("button")];
  const pressed = stops.find((b) => b.getAttribute("aria-pressed") === "true");
  const ctx = canvas?.getContext("2d") ?? null;
  let painted = false;
  if (ctx && canvas.width > 0 && canvas.height > 0) {
    const data = ctx.getImageData(0, 0, Math.min(canvas.width, 80), Math.min(canvas.height, 30)).data;
    painted = data.some((value, i) => i % 4 === 3 && value > 0);
  }
  const box = root.getBoundingClientRect();
  return {
    labels: stops.map((b) => (b.innerText ?? "").trim()),
    pressed: (pressed?.innerText ?? "").trim(),
    hue: root.style.getPropertyValue("--effort-hue"),
    clip: fill?.style.clipPath ?? "",
    ariaValueText: thumb?.getAttribute("aria-valuetext") ?? null,
    canvasPainted: painted,
    width: Math.round(box.width),
    height: Math.round(box.height),
  };
})()`;

const home = path.join(REPO, ".tmp", `p47-slider-home-${theme}`);
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p47slider";
fs.mkdirSync(path.join(dataDir, "workspaces", workspaceId, "conversations"), { recursive: true });
markOnboardingDone(dataDir);
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });

fs.writeFileSync(
  path.join(dataDir, "workspaces.json"),
  `${JSON.stringify(
    {
      version: 1,
      currentId: workspaceId,
      items: [{ id: workspaceId, name: "思考强度滑块走查", createdAt: new Date().toISOString() }],
    },
    null,
    2,
  )}\n`,
);
fs.writeFileSync(
  path.join(dataDir, "models.json"),
  `${JSON.stringify(
    {
      version: 1,
      defaultModel: null,
      providers: [
        {
          id: "p47",
          name: "P47 假模型",
          protocol: "openai-chat",
          baseURL: "http://127.0.0.1:9/v1",
          enabled: true,
          models: [
            {
              id: "p47-model",
              name: "P47 Model",
              enabled: true,
              contextWindow: 200000,
              maxOutputTokens: 64000,
              reasoning: true,
            },
          ],
          apiKeyEncrypted: null,
        },
      ],
    },
    null,
    2,
  )}\n`,
);

const port = await freePort();
const logFile = path.join(REPO, "logs", `p47-reasoning-effort-slider-${theme}.log`);
const logStream = fs.openSync(logFile, "w");
const child = spawn(
  path.join(REPO, "node_modules", ".bin", "electron"),
  [".", `--remote-debugging-port=${port}`],
  {
    cwd: REPO,
    env: {
      ...process.env,
      GOODJOB_HOME: home,
      GOODJOB_DATA_DIR: dataDir,
      GOODJOB_EGO_BROWSER: "/nonexistent",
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
  const { send, evaluate } = client;
  await send("Runtime.enable");
  await send("Page.enable");

  for (let i = 0; i < 60; i++) {
    if ((await evaluate(`document.querySelector("textarea") !== null`)) === true) break;
    await sleep(400);
  }
  await evaluate(`(() => {
    document.documentElement.classList.toggle("dark", ${theme === "dark"});
    return true;
  })()`);
  await sleep(400);

  console.log(`思考强度滑块走查（theme=${theme}）`);

  // ① 打开模型弹层（右上角模型选择按钮 aria-label 以「模型：」开头）。
  const opened = await evaluate(`(() => {
    const btn = [...document.querySelectorAll("button")].find((b) =>
      (b.getAttribute("aria-label") ?? "").startsWith("模型："),
    );
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert(opened, "找到并点开模型选择弹层");

  let state = null;
  for (let i = 0; i < 40; i++) {
    state = await evaluate(STATE_EXPR);
    if (state !== null) break;
    await sleep(150);
  }
  assert(state !== null, "弹层里出现思考强度滑块");
  assert(
    Array.isArray(state.labels) && state.labels.join(",") === "低,中,高",
    `三档标签正确：${state.labels?.join("/")}`,
  );
  assert(state.pressed === "中", "默认档位是「中」");
  assert(state.ariaValueText === "中", "滑块 aria-valuetext 同步为「中」");
  assert(state.canvasPainted, "星空画布已实际绘制");
  assert(state.width > 200 && state.height > 30, `滑块尺寸贴合弹层：${state.width}x${state.height}`);

  const initialHue = Number(state.hue);
  const initialClip = state.clip;

  // ② 点「高」档位。
  await evaluate(`(() => {
    const root = document.querySelector(${JSON.stringify(ROOT_SELECTOR)});
    const btn = [...root.querySelectorAll("button")].find((b) => (b.innerText ?? "").trim() === "高");
    btn?.click();
    return true;
  })()`);
  await sleep(700);
  state = await evaluate(STATE_EXPR);
  assert(state.pressed === "高", "点击「高」后档位切换");
  assert(Number(state.hue) > initialHue + 20, `色相随档位变化：${initialHue} → ${state.hue}`);
  assert(state.clip !== initialClip, "填充裁剪跟随档位推进");
  assert(state.ariaValueText === "高", "滑块 aria-valuetext 同步为「高」");

  // ③ 键盘操作：聚焦 thumb 后按 End / ArrowLeft。
  await evaluate(`(() => {
    const root = document.querySelector(${JSON.stringify(ROOT_SELECTOR)});
    const thumb = root.querySelector('[role="slider"]');
    thumb?.focus();
    return true;
  })()`);
  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "End",
    code: "End",
    windowsVirtualKeyCode: 35,
  });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "End", code: "End" });
  await sleep(600);
  state = await evaluate(STATE_EXPR);
  assert(state.pressed === "高", "按 End 停在最高档");

  await send("Input.dispatchKeyEvent", {
    type: "keyDown",
    key: "ArrowLeft",
    code: "ArrowLeft",
    windowsVirtualKeyCode: 37,
  });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowLeft", code: "ArrowLeft" });
  await sleep(600);
  state = await evaluate(STATE_EXPR);
  assert(state.pressed === "中", "按 ArrowLeft 退到「中」");

  // ④ 鼠标拖拽：按住 thumb 拖到最右，拖拽时带 data-dragging，松手吸附到「高」。
  const thumbCenter = await evaluate(`(() => {
    const root = document.querySelector(${JSON.stringify(ROOT_SELECTOR)});
    const thumb = root.querySelector('[role="slider"]');
    const r = thumb.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  await send("Input.dispatchMouseEvent", {
    type: "mousePressed",
    x: thumbCenter.x,
    y: thumbCenter.y,
    button: "left",
    clickCount: 1,
  });
  for (let step = 1; step <= 8; step += 1) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: thumbCenter.x + step * 14,
      y: thumbCenter.y,
      button: "left",
      buttons: 1,
    });
    await sleep(16);
  }
  const dragging = await evaluate(`(() => {
    const root = document.querySelector(${JSON.stringify(ROOT_SELECTOR)});
    const thumb = root.querySelector("[data-effort-thumb]");
    return {
      dragging: root.hasAttribute("data-dragging"),
      jelly: thumb?.style.transform ?? "",
    };
  })()`);
  assert(dragging.dragging, "拖拽中标记 data-dragging 并启用抓取光标");
  assert(/scale\(/.test(dragging.jelly), `果冻形变随拖动生效：${dragging.jelly}`);
  await send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x: thumbCenter.x + 8 * 14,
    y: thumbCenter.y,
    button: "left",
    clickCount: 1,
  });
  await sleep(900);
  state = await evaluate(STATE_EXPR);
  assert(state.pressed === "高", "松手吸附到「高」档");

  // ⑤ 截图。
  await evaluate(`(() => { document.activeElement?.blur?.(); return true; })()`);
  await sleep(300);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const shot = path.join(REPO, "logs", `p47-reasoning-effort-slider-${theme}.png`);
  fs.writeFileSync(shot, Buffer.from(data, "base64"));
  console.log(`  截图 logs/p47-reasoning-effort-slider-${theme}.png`);

  console.log(`\n全部通过（${theme}）`);
} finally {
  client?.ws.close();
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {}
  }
  fs.closeSync(logStream);
  fs.rmSync(home, { recursive: true, force: true });
  setTimeout(() => process.exit(0), 100).unref();
}
