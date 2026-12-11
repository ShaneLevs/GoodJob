/**
 * 关闭窗口 → 留在托盘（P12）走查（一次性脚本，不入构建）。
 *
 * 用隔离实例 + macOS 辅助功能点窗口的关闭按钮（渲染进程的 `window.close()`
 * 不走 BrowserWindow 的 `close` 事件，不能用来验这条路径）。断言：
 *
 * 1. 默认偏好 closeToTray=true。
 * 2. 点关闭按钮后进程仍在、页面能重新连上（窗口只是藏起来，不是销毁）。
 * 3. 再启动一次（second-instance）窗口回来，页面照旧可交互。
 * 4. 关掉偏好后点关闭按钮，窗口真的销毁（macOS 上进程按原生习惯保留，不算失败）。
 *
 * 用法：pnpm build && node scripts/p12-tray-smoke.mjs
 */
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { markOnboardingDone } from "./lib/test-home.mjs";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (process.platform !== "darwin") {
  console.log("p12-tray-smoke 靠 macOS 辅助功能驱动窗口关闭按钮，其他平台跳过。");
  process.exit(0);
}

let passed = 0;
const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  passed += 1;
  console.log(`  ✓ ${message}`);
};

const osascript = (script) =>
  execFileSync("osascript", ["-e", script], { encoding: "utf8" }).trim();

/** 按下所有 Electron 进程里窗口的关闭按钮（隔离实例不带 bundle id，只能按进程名找）。 */
function pressCloseButtons() {
  osascript(`
tell application "System Events"
  repeat with p in (every process whose name is "Electron")
    try
      repeat with w in (every window of p)
        try
          perform action "AXPress" of (first button whose subrole is "AXCloseButton") of w
        end try
      end repeat
    end try
  end repeat
end tell`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address !== null ? address.port : 0));
    });
  });
}

const pages = async (port) => {
  try {
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return targets.filter((item) => item.type === "page" && item.url.includes("index.html"));
  } catch {
    return [];
  }
};

async function findPage(port) {
  for (let i = 0; i < 80; i++) {
    const [page] = await pages(port);
    if (page) return page;
    await sleep(400);
  }
  return null;
}

async function connect(page) {
  const ws = new WebSocket(page.webSocketDebuggerUrl);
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
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, (msg) =>
        msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result),
      );
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails !== undefined) {
      throw new Error(`eval failed: ${JSON.stringify(result.exceptionDetails).slice(0, 300)}`);
    }
    return result.result.value;
  };
  return { send, evaluate, ws };
}

/** 页面可以重新连上并读到 DOM：窗口还活着（不是销毁后重开）。 */
async function pageInteractive(port) {
  for (let i = 0; i < 30; i++) {
    const page = await findPage(port);
    if (page) {
      try {
        const client = await connect(page);
        const ok = await client.evaluate(`document.querySelector("nav") !== null`);
        client.ws.close();
        if (ok) return true;
      } catch {}
    }
    await sleep(500);
  }
  return false;
}

const home = path.join(REPO, ".tmp", "p12-tray");
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
fs.mkdirSync(dataDir, { recursive: true });
// 隔离实例每次都是首次启动：先写「新手引导已看过」，别让弹窗挡住窗口操作。
markOnboardingDone(dataDir);
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });

const port = await freePort();
const logFile = path.join(REPO, "logs", "p12-tray.log");
const logStream = fs.openSync(logFile, "w");
const env = {
  ...process.env,
  GOODJOB_HOME: home,
  GOODJOB_DATA_DIR: dataDir,
  GOODJOB_EGO_BROWSER: "/nonexistent",
};

const child = spawn(
  path.join(REPO, "node_modules", ".bin", "electron"),
  [".", `--remote-debugging-port=${port}`],
  { cwd: REPO, env, detached: true, stdio: ["ignore", logStream, logStream] },
);
child.unref();

const alive = () => {
  try {
    process.kill(child.pid, 0);
    return true;
  } catch {
    return false;
  }
};

let client = null;
try {
  const target = await findPage(port);
  assert(target !== null, "应用窗口起来了");
  client = await connect(target);
  const { evaluate } = client;
  for (let i = 0; i < 60; i++) {
    if (await evaluate(`document.querySelector("nav") !== null`)) break;
    await sleep(400);
  }

  console.log("P12 托盘走查");
  const prefs = await evaluate(`window.goodjob.appearance.get()`);
  assert(prefs.closeToTray === true, "默认偏好 closeToTray=true");
  client.ws.close();
  client = null;

  // ① 点关闭按钮：只隐藏
  console.log("① 关窗进托盘");
  await sleep(800);
  pressCloseButtons();
  await sleep(1800);
  assert(alive(), "关窗后进程仍在（托盘模式）");
  assert(await pageInteractive(port), "窗口只是藏起来，页面仍可交互");

  // ② 再启动一次：窗口回来
  console.log("② 单实例把窗口叫回来");
  const second = spawn(path.join(REPO, "node_modules", ".bin", "electron"), ["."], {
    cwd: REPO,
    env,
    stdio: "ignore",
  });
  await new Promise((resolve) => second.on("exit", resolve));
  assert(alive(), "第二个实例自己退出，主实例活着");
  assert(await pageInteractive(port), "窗口被叫回来，页面照旧可交互");

  // ③ 窗口藏在托盘时关掉偏好：窗口自动回到前台（否则没有入口）
  console.log("③ 藏在托盘时关掉偏好");
  await sleep(600);
  pressCloseButtons();
  await sleep(1500);
  assert((await pages(port)).length === 1, "再次关窗，窗口又藏进托盘");
  const hiddenPage = await findPage(port);
  const hiddenClient = await connect(hiddenPage);
  const saved = await hiddenClient.evaluate(`window.goodjob.appearance.save({ closeToTray: false })`);
  hiddenClient.ws.close();
  assert(saved.closeToTray === false, "偏好能改成 false");
  await sleep(1200);
  assert(await pageInteractive(port), "关掉偏好后窗口自动回到前台");

  // ④ 托盘关闭后关窗：窗口销毁
  console.log("④ 托盘关闭后关窗");
  pressCloseButtons();
  await sleep(2000);
  assert((await pages(port)).length === 0, "托盘关闭后关窗，窗口销毁");
  assert(alive() === (process.platform === "darwin"), "macOS 关窗留进程是原生行为，进程仍在");

  console.log(`\np12-tray-smoke: 全部通过（${passed} 项）`);
} finally {
  try {
    client?.ws.close();
  } catch {}
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {}
  await sleep(800);
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {}
  fs.closeSync(logStream);
  fs.rmSync(home, { recursive: true, force: true });
}
