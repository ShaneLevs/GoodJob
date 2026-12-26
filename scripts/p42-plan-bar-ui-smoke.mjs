/**
 * 任务清单（To Do 清单）界面走查（一次性脚本，不入构建）。
 *
 * 用 CDP 驱动隔离实例，配一个本地假模型服务（OpenAI 兼容，流式 + 非流式都答）：
 * 主 Agent 先用 plan_write 列一份 3 项清单，再整体更新成 1 完成 / 1 进行中 / 1 待办，
 * 最后给正文答复。断言：
 * 1. 清单条出现在输入框上方（不在滚动容器里、在输入框之上），默认展开；
 * 2. 标题 / 进度 / 逐条状态与文案正确，清单写入后界面实时更新（0/3 → 1/3）；
 * 3. 可以折叠 / 展开（折叠后条目隐藏，再点恢复）；
 * 4. 浅色 / 深色各截一张图。
 *
 * 用法（先 `pnpm build`）：
 *   node scripts/p42-plan-bar-ui-smoke.mjs light
 *   node scripts/p42-plan-bar-ui-smoke.mjs dark
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { markOnboardingDone } from "./lib/test-home.mjs";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const theme = process.argv[2] ?? "light";
if (theme !== "light" && theme !== "dark") {
  console.error("用法：node scripts/p42-plan-bar-ui-smoke.mjs [light|dark]");
  process.exit(2);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const PLAN_TITLE = "整理岗位库";
const FINAL_REPLY = "清单上的事都做完了：抓取、建档和评估都过了。";
const PROMPT = "帮我把这几个岗位整理一下";
const BAR_SELECTOR = '[data-slot="plan-bar"]';

function parseBody(body) {
  try {
    return JSON.parse(body);
  } catch {
    return {};
  }
}

function toolNames(body) {
  const tools = Array.isArray(parseBody(body).tools) ? parseBody(body).tools : [];
  return tools
    .map((tool) => tool?.function?.name ?? tool?.name ?? "")
    .filter((name) => typeof name === "string");
}

function toolResultCount(body) {
  const messages = Array.isArray(parseBody(body).messages) ? parseBody(body).messages : [];
  return messages.filter((message) => message?.role === "tool").length;
}

/** 这次该回什么：两次 plan_write（待办 → 进度更新）后再给正文答复。 */
function planResponse(body) {
  if (!toolNames(body).includes("plan_write")) return { text: FINAL_REPLY };
  const step = toolResultCount(body);
  if (step === 0) {
    return {
      toolCall: {
        name: "plan_write",
        arguments: JSON.stringify({
          title: PLAN_TITLE,
          items: [
            { content: "抓取三个岗位的 JD", status: "pending" },
            { content: "写进岗位库", status: "pending" },
            { content: "发起匹配度评估", status: "pending" },
          ],
        }),
      },
    };
  }
  if (step === 1) {
    return {
      toolCall: {
        name: "plan_write",
        arguments: JSON.stringify({
          items: [
            { content: "抓取三个岗位的 JD", status: "done" },
            { content: "写进岗位库", status: "in_progress" },
            { content: "发起匹配度评估", status: "pending" },
          ],
        }),
      },
    };
  }
  return { text: FINAL_REPLY };
}

function replyJson(res, plan) {
  const message =
    plan.toolCall === undefined
      ? { role: "assistant", content: plan.text }
      : {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: `call_${Date.now()}`,
              type: "function",
              function: { name: plan.toolCall.name, arguments: plan.toolCall.arguments },
            },
          ],
        };
  res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
  res.end(
    JSON.stringify({
      id: `chatcmpl-p42-${Date.now()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: "p42-model",
      choices: [
        { index: 0, message, finish_reason: plan.toolCall === undefined ? "stop" : "tool_calls" },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    }),
  );
}

function replyStream(res, plan) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  const base = () => ({
    id: `chatcmpl-p42-${Date.now()}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "p42-model",
  });
  const push = (delta, finishReason = null) => {
    if (res.writableEnded) return;
    res.write(
      `data: ${JSON.stringify({ ...base(), choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`,
    );
  };
  const done = (finishReason) => {
    if (res.writableEnded) return;
    push({}, finishReason);
    res.write("data: [DONE]\n\n");
    res.end();
  };
  if (plan.toolCall !== undefined) {
    push({
      tool_calls: [
        {
          index: 0,
          id: `call_${Date.now()}`,
          type: "function",
          function: { name: plan.toolCall.name, arguments: plan.toolCall.arguments },
        },
      ],
    });
    done("tool_calls");
    return;
  }
  push({ content: plan.text });
  done("stop");
}

function startModelServer() {
  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || !req.url?.includes("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
    });
    req.on("end", () => {
      const plan = planResponse(raw);
      if (parseBody(raw).stream === true) replyStream(res, plan);
      else replyJson(res, plan);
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

/** 清单条几何、标题行文字、条目文字与展开态。 */
const BAR_EXPR = `(() => {
  const bar = document.querySelector(${JSON.stringify(BAR_SELECTOR)});
  if (!bar) return null;
  const me = bar.getBoundingClientRect();
  const trigger = bar.querySelector("button");
  const textarea = document.querySelector("textarea");
  const input = textarea?.getBoundingClientRect() ?? null;
  return {
    triggerText: (trigger?.innerText ?? "").replace(/\\s+/g, " ").trim(),
    expanded: trigger?.getAttribute("aria-expanded") ?? null,
    items: [...bar.querySelectorAll("li")].map((item) =>
      (item.innerText ?? "").replace(/\\s+/g, " ").trim(),
    ),
    top: Math.round(me.top),
    bottom: Math.round(me.bottom),
    inputTop: input === null ? null : Math.round(input.top),
    insideScroller: bar.closest('[data-slot="message-scroller"]') !== null,
  };
})()`;

async function sendPrompt({ send, evaluate }, text) {
  const typed = await evaluate(`(() => {
    const textarea = document.querySelector("textarea");
    if (!textarea) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(textarea, ${JSON.stringify(text)});
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  if (!typed) throw new Error("找不到输入框");
  await sleep(200);
  const button = await evaluate(`(() => {
    const button = document.querySelector('button[aria-label="发送"]');
    if (!button || button.disabled) return null;
    const r = button.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  if (button === null) throw new Error("发送按钮不可用");
  for (const type of ["mousePressed", "mouseReleased"]) {
    await send("Input.dispatchMouseEvent", {
      type,
      x: button.x,
      y: button.y,
      button: "left",
      clickCount: 1,
    });
  }
}

const home = path.join(REPO, ".tmp", `plan-home-${theme}`);
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p42plan";
fs.mkdirSync(path.join(dataDir, "workspaces", workspaceId, "conversations"), { recursive: true });
markOnboardingDone(dataDir);
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });

const { server: modelServer, port: modelPort } = await startModelServer();
fs.writeFileSync(
  path.join(dataDir, "workspaces.json"),
  `${JSON.stringify(
    {
      version: 1,
      currentId: workspaceId,
      items: [{ id: workspaceId, name: "任务清单走查", createdAt: new Date().toISOString() }],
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
          id: "p42",
          name: "P42 假模型",
          protocol: "openai-chat",
          baseURL: `http://127.0.0.1:${modelPort}/v1`,
          enabled: true,
          models: [
            {
              id: "p42-model",
              name: "P42 Model",
              enabled: true,
              contextWindow: 200000,
              maxOutputTokens: 64000,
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
const logFile = path.join(REPO, "logs", `p42-plan-bar-${theme}.log`);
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
  await sleep(500);

  console.log(`任务清单界面走查（theme=${theme}）`);

  // ① 第一次 plan_write：清单条出现，默认展开、显示标题与条目。
  console.log("① 清单写入后，输入框上方出现可折叠清单");
  await sendPrompt(client, PROMPT);
  let bar = null;
  for (let i = 0; i < 80; i++) {
    bar = await evaluate(BAR_EXPR);
    if (bar !== null && bar.items.length > 0) break;
    await sleep(150);
  }
  assert(bar !== null, "清单条出现在界面上");
  assert(bar.triggerText.includes(PLAN_TITLE), `清单条显示标题（${bar.triggerText}）`);
  assert(bar.expanded === "true", "清单默认展开");
  assert(bar.items.length === 3, `展开后逐条列出清单（${bar.items.length} 项）`);
  assert(
    bar.items.some((text) => text.includes("抓取三个岗位的 JD")),
    "清单条目文案正确",
  );
  assert(!bar.insideScroller, "清单条不在滚动容器里（钉在输入框上方）");
  assert(
    bar.inputTop !== null && bar.bottom <= bar.inputTop + 1,
    `清单条在输入框之上（bar.bottom=${bar.bottom}, input.top=${bar.inputTop}）`,
  );

  // ② 第二次 plan_write：进度实时刷新成 1/3 + 进行中。
  console.log("② 第二次写入后进度实时刷新");
  for (let i = 0; i < 80; i++) {
    bar = await evaluate(BAR_EXPR);
    if (bar !== null && bar.triggerText.includes("1/3")) break;
    await sleep(150);
  }
  assert(bar.triggerText.includes("1/3"), `折叠行显示已完成进度（${bar.triggerText}）`);
  assert(
    bar.triggerText.includes("进行中：写进岗位库"),
    "折叠行显示当前进行中条目",
  );
  assert(
    bar.items.some((text) => text.includes("已完成")),
    "条目上标出已完成状态",
  );
  assert(bar.items.some((text) => text.includes("进行中")), "条目上标出进行中状态");
  assert(bar.items.some((text) => text.includes("待办")), "条目上标出待办状态");

  // 展开态截图（浅色 / 深色各一张）。
  {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    const shot = path.join(REPO, "logs", `p42-plan-bar-${theme}.png`);
    fs.writeFileSync(shot, Buffer.from(data, "base64"));
    console.log(`  截图 logs/p42-plan-bar-${theme}.png`);
  }

  // ③ 折叠 / 展开。
  console.log("③ 可折叠、可展开");
  const collapsed = await evaluate(`(() => {
    const bar = document.querySelector(${JSON.stringify(BAR_SELECTOR)});
    const trigger = bar?.querySelector("button");
    if (!trigger) return false;
    trigger.click();
    return true;
  })()`);
  assert(collapsed, "点折叠把手");
  let folded = null;
  for (let i = 0; i < 40; i++) {
    folded = await evaluate(BAR_EXPR);
    if (folded !== null && folded.expanded === "false" && folded.items.length === 0) break;
    await sleep(150);
  }
  assert(folded.expanded === "false", "折叠态生效（aria-expanded=false）");
  assert(folded.items.length === 0, "折叠后条目收起");
  assert(folded.triggerText.includes("展开"), "折叠后把手文案变成「展开」");
  assert(folded.triggerText.includes("1/3"), "折叠时仍显示进度");

  await evaluate(`(() => {
    const bar = document.querySelector(${JSON.stringify(BAR_SELECTOR)});
    bar?.querySelector("button")?.click();
    return true;
  })()`);
  let reopened = null;
  for (let i = 0; i < 40; i++) {
    reopened = await evaluate(BAR_EXPR);
    if (reopened !== null && reopened.expanded === "true" && reopened.items.length === 3) break;
    await sleep(150);
  }
  assert(reopened.expanded === "true" && reopened.items.length === 3, "再点可以重新展开");

  // ④ 本轮收尾：答复出现、清单条仍在（记录本轮完成情况）。
  console.log("④ 本轮结束后清单保留");
  let body = "";
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    body = await evaluate("document.body.innerText");
    if (body.includes(FINAL_REPLY)) break;
    await sleep(400);
  }
  assert(body.includes(FINAL_REPLY), "主 Agent 答复出现在对话里");
  const after = await evaluate(BAR_EXPR);
  assert(after !== null, "本轮结束后清单条仍在（可回看本轮步骤）");

  console.log(`\n全部通过（${theme}）`);
} finally {
  client?.ws.close();
  modelServer.closeAllConnections?.();
  modelServer.close();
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
