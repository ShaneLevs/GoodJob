/**
 * 运行日志页 UI 走查（一次性脚本，不入构建）。
 *
 * 用 CDP 驱动隔离实例，配一个本地假模型服务（OpenAI 兼容 SSE），走完整的一轮对话，
 * 然后打开 设置 → 运行日志，客观断言：
 * 1. 日志页出现在导航里，能打开；
 * 2. 当天的 runs.jsonl 里能看到 ai:request / ai:response / run:start / run:finish；
 * 3. 页面列出当天的日期，条目数 > 0，来源筛选与关键词过滤生效；
 * 4. 点开一条能展开完整 JSON；「打开日志目录」按钮存在。
 *
 * 运行：node scripts/p10-log-ui-smoke.mjs light|dark
 * 先 `pnpm build`。脚本自起隔离实例（.tmp/log-home-<theme>），跑完清理。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { markOnboardingDone } from "./lib/test-home.mjs";

const theme = process.argv[2] === "dark" ? "dark" : "light";
const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 取请求体里最后一条 user 文本（判断这轮该回什么）。 */
function lastUserText(raw) {
  const match = raw.match(/"content":"((?:[^"\\]|\\.)*)"/g);
  if (!match) return "";
  const last = match[match.length - 1];
  try {
    return JSON.parse(`"${last.slice(11, -1)}"`);
  } catch {
    return "";
  }
}

function startModelServer() {
  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const base = () => ({
        id: "chatcmpl-log",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "log-model",
      });
      const push = (delta, finish) =>
        res.write(`data: ${JSON.stringify({ ...base(), choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      push({ content: "这是一条日志走查用的回复。" }, null);
      setTimeout(() => {
        push({}, "stop");
        res.write("data: [DONE]\n\n");
        res.end();
      }, 200);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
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

async function findTarget(port) {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await res.json();
      const page = targets.find((item) => item.type === "page" && item.url.includes("index.html"));
      if (page) return page;
    } catch {}
    await sleep(500);
  }
  throw new Error("没有找到应用页面 target");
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
  const send = (method, params = {}) => {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      pending.set(id, (msg) => (msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result)));
      ws.send(JSON.stringify({ id, method, params }));
    });
  };
  async function evaluate(expression) {
    const result = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text + " " + (result.result?.description ?? ""));
    }
    return result.result?.value;
  }
  return { ws, send, evaluate, errors };
}

const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  console.log(`  ✓ ${message}`);
};
const assertEqual = (actual, expected, message) =>
  assert(actual === expected, `${message}（实际 ${JSON.stringify(actual)}）`);

// ———————————————— 准备隔离数据目录 ————————————————

const home = path.join(REPO, ".tmp", `log-home-${theme}`);
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p10logsmoke";
fs.mkdirSync(path.join(dataDir, "workspaces", workspaceId, "conversations"), { recursive: true });
// 隔离实例每次都是首次启动：先写「新手引导已看过」，否则弹窗盖住日志页。
markOnboardingDone(dataDir);
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });

const { server: modelServer, port: modelPort } = await startModelServer();

fs.writeFileSync(
  path.join(dataDir, "workspaces.json"),
  `${JSON.stringify(
    { version: 1, currentId: workspaceId, items: [{ id: workspaceId, name: "日志走查", createdAt: new Date().toISOString() }] },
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
          id: "log",
          name: "日志假模型",
          protocol: "openai-chat",
          baseURL: `http://127.0.0.1:${modelPort}/v1`,
          enabled: true,
          models: [{ id: "log-model", name: "Log Model", enabled: true, contextWindow: 200000, maxOutputTokens: 64000 }],
          apiKeyEncrypted: null,
        },
      ],
    },
    null,
    2,
  )}\n`,
);

const port = await freePort();
const logFile = path.join(REPO, "logs", `p10-log-${theme}.log`);
const logStream = fs.openSync(logFile, "w");
const child = spawn(path.join(REPO, "node_modules", ".bin", "electron"), [".", `--remote-debugging-port=${port}`], {
  cwd: REPO,
  env: { ...process.env, GOODJOB_HOME: home, GOODJOB_DATA_DIR: dataDir, GOODJOB_EGO_BROWSER: "/nonexistent" },
  detached: true,
  stdio: ["ignore", logStream, logStream],
});
child.unref();

let client = null;
try {
  const target = await findTarget(port);
  client = await connect(target);
  const { send, evaluate, errors } = client;
  await send("Runtime.enable");
  await send("Page.enable");

  for (let i = 0; i < 60; i++) {
    const ready = await evaluate(`document.querySelector("textarea") !== null`);
    if (ready) break;
    await sleep(400);
  }
  await evaluate(`document.documentElement.classList.toggle("dark", ${theme === "dark"})`);

  console.log(`运行日志页走查（theme=${theme}）`);

  // ① 发一条消息，产生一轮真实 run（请求 / 响应都进日志）。
  console.log("① 发一条消息产生日志");
  await evaluate(`(() => {
    const textarea = document.querySelector("textarea");
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(textarea, "日志走查：随便回一句");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  await sleep(300);
  await evaluate(`(() => {
    const button = document.querySelector('button[aria-label="发送"]');
    button?.click();
    return true;
  })()`);
  for (let i = 0; i < 80; i++) {
    const done = await evaluate(`document.body.innerText.includes("这是一条日志走查用的回复")`);
    if (done) break;
    await sleep(300);
  }
  await sleep(1200);

  // ② 磁盘上确有当天的 runs.jsonl，含本轮事件。
  console.log("② 磁盘日志文件包含本轮事件");
  const logsDir = path.join(dataDir, "logs");
  const today = new Date().toISOString().slice(0, 10);
  const todayFile = path.join(logsDir, today, "runs.jsonl");
  assert(fs.existsSync(todayFile), `当天日志文件存在（${today}/runs.jsonl）`);
  const content = fs.readFileSync(todayFile, "utf8");
  for (const event of ["ai:request", "ai:response", "run:start", "run:finish"]) {
    assert(content.includes(`"event":"${event}"`), `日志里有 ${event}`);
  }

  // ③ 打开设置 → 运行日志。
  console.log("③ 打开设置里的运行日志页");
  await evaluate(`(() => {
    document.querySelector('button[aria-label="设置"]')?.click();
    return true;
  })()`);
  await sleep(600);
  const clicked = await evaluate(`(() => {
    const btn = [...document.querySelectorAll("button")].find((b) => (b.innerText ?? "").trim() === "运行日志");
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert(clicked, "导航里有「运行日志」并能点击");

  // ④ 列表与筛选。
  console.log("④ 日志列表与筛选");
  let rowCount = 0;
  for (let i = 0; i < 40; i++) {
    rowCount = await evaluate(`document.querySelectorAll('pre').length + [...document.querySelectorAll("li button")].length`);
    const hasDate = await evaluate(`document.body.innerText.includes(${JSON.stringify(today)})`);
    if (hasDate && rowCount > 0) break;
    await sleep(300);
  }
  const summary = await evaluate(`(() => {
    const text = document.body.innerText;
    return {
      hasToday: text.includes(${JSON.stringify(today)}),
      hasOpenDir: text.includes("打开日志目录"),
      listItems: [...document.querySelectorAll("li button")].filter((b) => (b.innerText ?? "").match(/\\d{2}:\\d{2}:\\d{2}/)).length,
    };
  })()`);
  assert(summary.hasToday, "左栏列出当天日期");
  assert(summary.hasOpenDir, "有「打开日志目录」按钮");
  assert(summary.listItems > 0, `列表里有日志条目（${summary.listItems} 条）`);

  // 关键词过滤：搜一个不存在的词，列表应清空。
  const filtered = await evaluate(`(() => {
    const input = [...document.querySelectorAll("input")].find((el) => (el.placeholder ?? "").includes("关键词"));
    if (!input) return null;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, "绝不会命中的关键词zzz");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  assert(filtered === true, "找到关键词输入框");
  await sleep(700);
  const emptyAfterFilter = await evaluate(`(() => {
    const items = [...document.querySelectorAll("li button")].filter((b) => (b.innerText ?? "").match(/\\d{2}:\\d{2}:\\d{2}/));
    return { count: items.length, text: document.body.innerText };
  })()`);
  assert(emptyAfterFilter.count === 0, "不命中关键词时列表为空");
  assert(emptyAfterFilter.text.includes("没有匹配的日志"), "空态提示出现");

  // 清空关键词，改用来源筛选（shadcn Select / Radix，触发器是 combobox）。
  await evaluate(`(() => {
    const input = [...document.querySelectorAll("input")].find((el) => (el.placeholder ?? "").includes("关键词"));
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setter.call(input, "");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  await sleep(700);

  console.log("④' 来源筛选是 shadcn Select");
  const triggerInfo = await evaluate(`(() => {
    const trigger = document.querySelector('[data-slot="select-trigger"]');
    if (!trigger) return null;
    return { text: (trigger.innerText ?? "").trim(), native: document.querySelector("select") !== null };
  })()`);
  assert(triggerInfo !== null, "来源筛选渲染成 Select 触发器");
  assert(triggerInfo.text === "全部来源", `默认显示「全部来源」（实际 ${triggerInfo.text}）`);
  assert(triggerInfo.native === false, "页面里不再有原生 <select>");

  // Radix Select 靠 pointerdown 打开，光 click() 不够。
  const opened = await evaluate(`(() => {
    const trigger = document.querySelector('[data-slot="select-trigger"]');
    if (!trigger) return "missing";
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true, button: 0 }));
    trigger.click();
    return "ok";
  })()`);
  assert(opened === "ok", "能点开来源下拉");
  await sleep(500);

  const picked = await evaluate(`(() => {
    const option = [...document.querySelectorAll('[role="option"]')].find((el) => (el.innerText ?? "").trim() === "主 Agent");
    if (!option) return "missing";
    option.click();
    return "ok";
  })()`);
  assert(picked === "ok", "下拉里有「主 Agent」选项");
  await sleep(800);

  const afterSource = await evaluate(`(() => {
    const trigger = document.querySelector('[data-slot="select-trigger"]');
    const rows = [...document.querySelectorAll("li button")]
      .filter((b) => (b.innerText ?? "").match(/\\d{2}:\\d{2}:\\d{2}/))
      .map((b) => (b.innerText ?? "").replace(/\\s+/g, " ").trim());
    return { trigger: (trigger?.innerText ?? "").trim(), rows };
  })()`);
  assert(afterSource.trigger === "主 Agent", `触发器显示所选来源（实际 ${afterSource.trigger}）`);
  assert(afterSource.rows.length > 0, `筛选后仍有主 Agent 日志（${afterSource.rows.length} 条）`);
  assert(
    afterSource.rows.every((row) => row.includes("主 Agent")),
    "筛选后列表只剩主 Agent 来源",
  );

  // 选回「全部来源」，列表数量不应变少（后续展开仍能拿到条目）。
  await evaluate(`(() => {
    const trigger = document.querySelector('[data-slot="select-trigger"]');
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true, button: 0 }));
    trigger.click();
    return true;
  })()`);
  await sleep(500);
  await evaluate(`(() => {
    const option = [...document.querySelectorAll('[role="option"]')].find((el) => (el.innerText ?? "").trim() === "全部来源");
    option?.click();
    return true;
  })()`);
  await sleep(800);
  const reset = await evaluate(`(() => {
    const trigger = document.querySelector('[data-slot="select-trigger"]');
    const rows = [...document.querySelectorAll("li button")].filter((b) => (b.innerText ?? "").match(/\\d{2}:\\d{2}:\\d{2}/));
    return { trigger: (trigger?.innerText ?? "").trim(), count: rows.length };
  })()`);
  assert(reset.trigger === "全部来源", "能切回「全部来源」");
  assert(reset.count >= afterSource.rows.length, `全部来源的条目不少于筛选结果（${reset.count} ≥ ${afterSource.rows.length}）`);

  // 展开一条看完整 JSON。
  const expanded = await evaluate(`(() => {
    const item = [...document.querySelectorAll("li button")].find((b) => (b.innerText ?? "").match(/\\d{2}:\\d{2}:\\d{2}/));
    if (!item) return false;
    item.click();
    return true;
  })()`);
  assert(expanded, "能点开一条日志");
  await sleep(400);
  const hasJson = await evaluate(`(() => {
    const pre = document.querySelector("li pre");
    return pre !== null && (pre.textContent ?? "").includes('"event"');
  })()`);
  assert(hasJson, "展开后显示完整 JSON");

  assert(errors.length === 0, `页面没有 JS 异常${errors.length ? "：" + errors.join(" | ") : ""}`);

  // 截图留档（浅 / 深各一张）。
  const shot = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(REPO, "logs", `p10-log-${theme}.png`), Buffer.from(shot.data, "base64"));
  console.log(`  · 截图：logs/p10-log-${theme}.png`);
} finally {
  client?.ws?.close();
  child.kill?.();
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {}
  modelServer.close();
  const dataDirPath = path.join(home, "electron-profile");
  if (fs.existsSync(dataDirPath)) fs.rmSync(dataDirPath, { recursive: true, force: true });
}
