/**
 * 设置 → 归档记录「全部删除」UI 走查（隔离实例 + CDP）。
 *
 * 覆盖：
 * - 两个工作空间各有归档对话，另一个工作空间里还有未归档对话；
 * - 打开设置 → 归档记录，能看到当前工作空间的归档与「全部删除」按钮；
 * - 浅色 / 深色各截一张图，按钮可见、页面对比度正常，无 JS 异常；
 * - 点「全部删除」→ 二次确认 → 两个工作空间的归档都被永久删除，未归档对话保留。
 *
 * 用法（先 `pnpm build`）：node scripts/p39-archive-ui-smoke.mjs
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { markOnboardingDone } from "./lib/test-home.mjs";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function stopChild(child) {
  const groupAlive = () => {
    try {
      process.kill(-child.pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  if (!groupAlive()) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {}
  for (let i = 0; i < 12 && groupAlive(); i++) await sleep(200);
  if (groupAlive()) {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {}
    for (let i = 0; i < 12 && groupAlive(); i++) await sleep(200);
  }
}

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

async function findTarget(port, logFile) {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await res.json();
      const page = targets.find((item) => item.type === "page" && item.url.includes("index.html"));
      if (page) return page;
    } catch {}
    await sleep(500);
  }
  let tail = "（日志为空或读不到）";
  try {
    tail = fs.readFileSync(logFile, "utf8").trimEnd().split("\n").slice(-20).join("\n");
  } catch {}
  throw new Error(`没有找到应用页面 target。\n日志最后 20 行：\n${tail}`);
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
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
      errors.push(msg.params.args.map((arg) => arg.value ?? arg.description ?? "").join(" "));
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
      throw new Error(
        (result.exceptionDetails.text ?? "eval failed") +
          " " +
          (result.result?.description ?? "") +
          `\n${expression.slice(0, 200)}`,
      );
    }
    return result.result?.value;
  }
  return { ws, send, evaluate, errors };
}

const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  console.log(`  ✓ ${message}`);
};

const port = await freePort();
const home = path.join(REPO, ".tmp", `archive-ui-home-${process.pid}`);
fs.rmSync(home, { recursive: true, force: true });
fs.mkdirSync(path.join(home, "data"), { recursive: true });
markOnboardingDone(path.join(home, "data"));
const logFile = path.join(REPO, "logs", "p39-archive-ui.log");
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });
const logStream = fs.openSync(logFile, "w");

const child = spawn(
  path.join(REPO, "node_modules", ".bin", "electron"),
  [".", `--remote-debugging-port=${port}`],
  {
    cwd: REPO,
    env: { ...process.env, GOODJOB_HOME: home, GOODJOB_DATA_DIR: path.join(home, "data") },
    detached: true,
    stdio: ["ignore", logStream, logStream],
  },
);
child.unref();

let client = null;
try {
  const target = await findTarget(port, logFile);
  client = await connect(target);
  const { send, evaluate, errors } = client;
  await send("Runtime.enable");
  await send("Page.enable");

  for (let i = 0; i < 40; i++) {
    if (await evaluate(`Boolean(document.querySelector("nav"))`)) break;
    await sleep(400);
  }

  console.log("\n归档记录「全部删除」走查");

  const seeded = await evaluate(`(async () => {
    const first = await window.goodjob.workspace.get();
    const firstId = first.currentId;
    const msg = (text) => [{ id: "m-" + Math.random().toString(16).slice(2), role: "user", parts: [{ type: "text", text }] }];
    const live = await window.goodjob.conversations.create("agent");
    await window.goodjob.conversations.sync(live.key, msg("保留的对话"), firstId);
    const archivedA = await window.goodjob.conversations.create("agent");
    await window.goodjob.conversations.sync(archivedA.key, msg("归档 A"), firstId);
    await window.goodjob.conversations.archive(archivedA.key);

    const second = await window.goodjob.workspace.create("归档 B 空间");
    const secondId = second.currentId;
    const archivedB = await window.goodjob.conversations.create("agent");
    await window.goodjob.conversations.sync(archivedB.key, msg("归档 B"), secondId);
    await window.goodjob.conversations.archive(archivedB.key);
    await window.goodjob.workspace.switchTo(firstId);
    return { firstId, secondId, liveKey: live.key };
  })()`);
  await sleep(800);

  await evaluate(`(() => {
    const button = document.querySelector('button[aria-label="设置"]');
    if (!button) throw new Error("设置按钮不存在");
    button.click();
    return true;
  })()`);
  await sleep(600);
  await evaluate(`(() => {
    const item = [...document.querySelectorAll('button')].find((n) => n.textContent.trim() === "归档记录");
    if (!item) throw new Error("导航里没有「归档记录」");
    item.click();
    return true;
  })()`);
  await sleep(800);

  const pageText = await evaluate(`document.body.innerText`);
  assert(pageText.includes("归档记录"), "设置 → 归档记录页打开");
  assert(pageText.includes("1 条归档"), `当前工作空间显示 1 条归档（实际：${pageText.match(/\d+ 条归档/)?.[0] ?? "无"}）`);
  assert(pageText.includes("全部删除"), "「全部删除」按钮可见");
  const archiveCounts = await evaluate(`(async () => {
    const first = await window.goodjob.conversations.archived(${JSON.stringify(seeded.firstId)});
    const second = await window.goodjob.conversations.archived(${JSON.stringify(seeded.secondId)});
    return { first: first.length, second: second.length };
  })()`);
  assert(archiveCounts.first === 1 && archiveCounts.second === 1, "两个工作空间各有一条归档");

  for (const theme of ["light", "dark"]) {
    await evaluate(`(() => {
      document.documentElement.classList.toggle("dark", ${theme === "dark"});
      return true;
    })()`);
    await sleep(500);
    const look = await evaluate(`(() => {
      const button = [...document.querySelectorAll("button")].find((n) => n.textContent.trim().includes("全部删除"));
      const rect = button?.getBoundingClientRect();
      return {
        visible: button !== undefined && rect.width > 0 && rect.height > 0,
        color: button === undefined ? null : getComputedStyle(button).color,
      };
    })()`);
    assert(look.visible, `${theme}：「全部删除」按钮可见`);
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    const shotPath = path.join(REPO, "logs", `p39-archive-${theme}.png`);
    fs.writeFileSync(shotPath, Buffer.from(data, "base64"));
    console.log(`  截图 ${path.relative(REPO, shotPath)}（按钮颜色 ${String(look.color)}）`);
  }

  await evaluate(`(() => {
    const button = [...document.querySelectorAll("button")].find((n) => n.textContent.trim().includes("全部删除"));
    if (!button) throw new Error("找不到全部删除按钮");
    button.click();
    return true;
  })()`);
  await sleep(400);
  const dialogText = await evaluate(`(() => {
    const dialog = document.querySelector('[role="alertdialog"]');
    return dialog?.textContent ?? "";
  })()`);
  assert(dialogText.includes("永久删除全部归档对话"), "弹出二次确认弹窗");
  assert(dialogText.includes("所有工作空间") && dialogText.includes("无法恢复"), "确认文案说明跨空间且不可恢复");

  await evaluate(`(() => {
    const dialog = document.querySelector('[role="alertdialog"]');
    const button = [...dialog.querySelectorAll("button")].find((n) => n.textContent.trim() === "全部删除");
    if (!button) throw new Error("确认弹窗里没有全部删除按钮");
    button.click();
    return true;
  })()`);
  await sleep(800);

  const after = await evaluate(`(async () => {
    const first = await window.goodjob.conversations.archived(${JSON.stringify(seeded.firstId)});
    const second = await window.goodjob.conversations.archived(${JSON.stringify(seeded.secondId)});
    const live = await window.goodjob.conversations.list("agent");
    return {
      first: first.length,
      second: second.length,
      liveKept: live.some((thread) => thread.key === ${JSON.stringify(seeded.liveKey)}),
      dialogOpen: Boolean(document.querySelector('[role="alertdialog"]')),
      text: document.body.innerText,
    };
  })()`);
  assert(after.first === 0 && after.second === 0, "两个工作空间的归档全部删除");
  assert(after.liveKept, "未归档对话保留");
  assert(!after.dialogOpen, "确认弹窗关闭");
  assert(after.text.includes("这个工作空间还没有归档对话"), "当前列表刷新为空态");

  assert(errors.length === 0, `无 JS 异常（实际：${errors.join(" | ") || "无"}）`);
  console.log("\np39-archive-ui-smoke: 全部通过");
} finally {
  try {
    client?.ws.close();
  } catch {}
  await stopChild(child);
  fs.closeSync(logStream);
  fs.rmSync(home, { recursive: true, force: true });
}
