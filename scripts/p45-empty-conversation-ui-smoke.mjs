/**
 * 新建空对话不进历史 UI 走查（隔离实例 + CDP，先 `pnpm build`）。
 *
 * 覆盖：
 * - 空对话上反复点「新建对话」不叠出多条空记录；
 * - 打开别的对话再新建、空对话切走都不留下空的历史记录；
 * - 发了第一条消息后该对话才出现在历史列表；
 * - 浅色 / 深色各截一张图，无 JS 异常。
 *
 * 用法：node scripts/p45-empty-conversation-ui-smoke.mjs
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
const home = path.join(REPO, ".tmp", `p45-empty-conv-home-${process.pid}`);
const dataDir = path.join(home, "data");
fs.rmSync(home, { recursive: true, force: true });
fs.mkdirSync(dataDir, { recursive: true });
markOnboardingDone(dataDir);
const logFile = path.join(REPO, "logs", "p45-empty-conversation-ui.log");
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });
const logStream = fs.openSync(logFile, "w");

const child = spawn(path.join(REPO, "node_modules", ".bin", "electron"), [".", `--remote-debugging-port=${port}`], {
  cwd: REPO,
  env: { ...process.env, GOODJOB_HOME: home, GOODJOB_DATA_DIR: dataDir },
  detached: true,
  stdio: ["ignore", logStream, logStream],
});
child.unref();

let client = null;
try {
  const target = await findTarget(port, logFile);
  client = await connect(target);
  const { send, evaluate, errors } = client;
  await send("Runtime.enable");
  await send("Page.enable");
  for (let i = 0; i < 40; i++) {
    if (await evaluate(`Boolean(document.querySelector('button[aria-label="新建对话"]'))`)) break;
    await sleep(400);
  }
  const clickNew = `document.querySelector('button[aria-label="新建对话"]').click()`;
  const openHistory = `document.querySelector('button[aria-label="历史对话"]').click()`;
  const threads = () => evaluate(`window.goodjob.conversations.list("agent")`);

  assert((await threads()).length === 0, "启动后历史对话为空");

  // ① 连续新建：空对话上没有消息，不应叠出新记录。
  await evaluate(clickNew);
  await sleep(300);
  await evaluate(clickNew);
  await sleep(300);
  assert((await threads()).length === 0, "连续点「新建对话」后历史仍为空");

  // ② 首条消息落盘后进入历史列表。
  const seeded = await evaluate(`(async () => {
    const ws = await window.goodjob.workspace.get();
    const created = await window.goodjob.conversations.create("agent");
    await window.goodjob.conversations.sync(created.key, [
      { id: "m-first", role: "user", parts: [{ type: "text", text: "第一条消息" }] },
    ], ws.currentId);
    return { key: created.key, workspaceId: ws.currentId };
  })()`);
  await sleep(400);
  assert((await threads()).length === 1, "首条消息落盘后历史出现 1 条");
  assert((await threads())[0].key === seeded.key, "历史里是真正发过消息的那条");

  // ③ 再新建一条空对话并切回旧对话，空的不留记录。
  await evaluate(clickNew);
  await sleep(300);
  await evaluate(openHistory);
  await sleep(300);
  await evaluate(`(() => {
    const button = [...document.querySelectorAll('[role="dialog"] button')]
      .find((n) => n.textContent.includes("第一条消息"));
    if (!button) throw new Error("历史浮层里找不到第一条消息");
    button.click();
  })()`);
  await sleep(400);
  assert((await threads()).length === 1, "切走空对话后历史仍只有 1 条");

  // ④ 磁盘核对：只有一条非空会话文件。
  const convDir = path.join(dataDir, "workspaces", seeded.workspaceId, "conversations");
  const idx = JSON.parse(fs.readFileSync(path.join(convDir, "threads.json"), "utf8"));
  assert(idx.threads.length === 1, "threads.json 索引只有 1 条");
  assert(
    fs.existsSync(path.join(convDir, `${encodeURIComponent(seeded.key)}.json`)),
    "有消息的会话文件存在",
  );
  assert(
    fs.readdirSync(convDir).filter((f) => f.endsWith(".json") && f !== "threads.json").length === 1,
    "磁盘上没有空对话文件",
  );

  for (const theme of ["light", "dark"]) {
    await evaluate(`document.documentElement.classList.toggle("dark", ${theme === "dark"})`);
    await sleep(300);
    const shot = path.join(REPO, "logs", `p45-empty-conversation-${theme}.png`);
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(shot, Buffer.from(data, "base64"));
  }
  assert(errors.length === 0, `无 JS 异常（${errors.join(" | ")}）`);
  console.log("p45-empty-conversation-ui-smoke: ok（空对话不进历史 / 首条消息落盘 / 浅深色截图）");
} finally {
  if (client !== null) client.ws.close();
  await stopChild(child);
  fs.closeSync(logStream);
}
