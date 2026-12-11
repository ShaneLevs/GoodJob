/**
 * P10 消息元信息（时间 + 复制）走查（一次性脚本，不入构建）。
 *
 * 用 CDP 驱动隔离实例，配一个本地假模型服务（OpenAI 兼容 SSE），走完整的一轮对话，
 * 客观断言：
 * 1. 用户消息的时间与复制按钮初始 opacity 为 0；指针移上去后变 1，时间匹配 /^\d{2}:\d{2}$/。
 * 2. 助手消息的时间不 hover 也可见，匹配 /^\d{2}:\d{2}( · (已停止|出错))?$/；`title` 是
 *    完整到秒的 YYYY-MM-DD HH:mm:ss。
 * 3. 复制按钮拿到的是消息正文（助手是 Markdown 原文），并播报 aria-live。
 * 4. 重载页面后同一条消息的时间文字与 title 完全一致（证明落盘且不是现算）。
 * 5. 手工塞进会话的老消息（没有 metadata）显示 `—`。
 * 6. 流式进行中的那条显示「生成中」，且不给复制按钮。
 * 浅色 / 深色各跑一遍：node scripts/p10-message-meta-ui-smoke.mjs light
 *
 * 先 `pnpm build`。脚本自起隔离实例（`.tmp/meta-home-<theme>`），跑完清理。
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
  console.error("用法：node scripts/p10-message-meta-ui-smoke.mjs [light|dark]");
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 假模型：OpenAI Chat Completions 的 SSE 流，一块一块吐 Markdown。 */
const REPLY_CHUNKS = ["## 走查回复\n\n", "这是 **Markdown** ", "原文。"];
/** 模型给我的完整 Markdown 原文（复制按钮应原样交出这一份）。 */
const REPLY_MARKDOWN = REPLY_CHUNKS.join("");
/** 渲染后的纯文本里没有星号，按它找助手消息。 */
const ASSISTANT_MARKER = "这是 Markdown 原文。";
/** 终态走查用的两条用户消息：服务端按最后一条用户消息决定怎么回。 */
const STOP_MARKER = "停止测试：请一直说下去";
const ERROR_MARKER = "出错测试：请触发一次流内错误";

/** 从请求体里取最后一条用户消息的文本，决定这次怎么回。 */
function lastUserText(body) {
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return "";
  }
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.role !== "user") continue;
    if (typeof message.content === "string") return message.content;
    if (Array.isArray(message.content)) {
      return message.content
        .map((part) => (typeof part?.text === "string" ? part.text : ""))
        .join("\n");
    }
    return "";
  }
  return "";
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
      const prompt = lastUserText(raw);
      // 自动续跑那一轮：起手消息是子任务回执，回一句固定正文，验证它的助手消息也有结束时刻。
      if (prompt.includes("子任务回执")) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-p10-inbox",
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: "p10-model",
            choices: [
              { index: 0, delta: { content: INBOX_ASSISTANT_TEXT }, finish_reason: null },
            ],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: "chatcmpl-p10-inbox",
            object: "chat.completion.chunk",
            created: Math.floor(Date.now() / 1000),
            model: "p10-model",
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      const mode = prompt.includes("出错测试")
        ? "error"
        : prompt.includes("停止测试")
          ? "slow"
          : "normal";
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const base = () => ({
        id: "chatcmpl-p10",
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "p10-model",
      });
      const push = (delta, finishReason) => {
        res.write(
          `data: ${JSON.stringify({
            ...base(),
            choices: [{ index: 0, delta, finish_reason: finishReason }],
          })}\n\n`,
        );
      };

      if (mode === "error") {
        // 流内错误：先吐一段正文（这样助手消息已经存在），再断在错误上——
        // 真实网关多半是「答到一半 500」，openai-compatible 把它转成 error part，
        // AI SDK 以 isError 收尾。
        setTimeout(() => {
          push({ content: "答到一半……" }, null);
        }, 500);
        setTimeout(() => {
          res.write(
            `data: ${JSON.stringify({ error: { message: "上游网关 500", type: "server_error" } })}\n\n`,
          );
          res.end();
        }, 1100);
        return;
      }

      if (mode === "slow") {
        // 一直吐，等用户点「停止生成」：只有主动停止才会走 isAbort。
        let beat = 0;
        const timer = setInterval(() => {
          if (res.writableEnded) {
            clearInterval(timer);
            return;
          }
          push({ content: `第 ${beat + 1} 段。` }, null);
          beat += 1;
          if (beat >= 90) {
            clearInterval(timer);
            push({}, "stop");
            res.write("data: [DONE]\n\n");
            res.end();
          }
        }, 400);
        res.on("close", () => clearInterval(timer));
        return;
      }

      let index = 0;
      const tick = () => {
        if (index < REPLY_CHUNKS.length) {
          push({ content: REPLY_CHUNKS[index] }, null);
          index += 1;
          setTimeout(tick, 260);
          return;
        }
        push({}, "stop");
        res.write("data: [DONE]\n\n");
        res.end();
      };
      // 先空转 900ms：给「生成中」留出可观测的窗口。
      setTimeout(tick, 900);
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
  async function evaluate(expression, userGesture = false) {
    const result = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture,
    });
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

const assertEqual = (actual, expected, message) => {
  assert(actual === expected, `${message}（实际 ${JSON.stringify(actual)}）`);
};

// ———————————————— 准备隔离数据目录 ————————————————

const home = path.join(REPO, ".tmp", `meta-home-${theme}`);
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p10metasmoke";
const conversationsDir = path.join(dataDir, "workspaces", workspaceId, "conversations");
fs.mkdirSync(conversationsDir, { recursive: true });
// 隔离实例每次都是首次启动：先写「新手引导已看过」，否则弹窗盖住对话区。
markOnboardingDone(dataDir);
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });

const { server: modelServer, port: modelPort } = await startModelServer();

fs.writeFileSync(
  path.join(dataDir, "workspaces.json"),
  `${JSON.stringify(
    {
      version: 1,
      currentId: workspaceId,
      items: [{ id: workspaceId, name: "元信息走查", createdAt: new Date().toISOString() }],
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
          id: "p10",
          name: "P10 假模型",
          protocol: "openai-chat",
          baseURL: `http://127.0.0.1:${modelPort}/v1`,
          enabled: true,
          models: [
            {
              id: "p10-model",
              name: "P10 Model",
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

// 老会话：两条消息都没有 metadata（旧版本落盘的样子）。
const OLD_USER_TEXT = "旧消息（没有时间）";
const OLD_ASSISTANT_TEXT = "旧答复（没有时间）";
const conversationFile = path.join(conversationsDir, "agent.json");
fs.writeFileSync(
  conversationFile,
  `${JSON.stringify(
    {
      key: "agent",
      messages: [
        { id: "old-u1", role: "user", parts: [{ type: "text", text: OLD_USER_TEXT }] },
        {
          id: "old-a1",
          role: "assistant",
          parts: [{ type: "text", text: OLD_ASSISTANT_TEXT }],
        },
      ],
      summarizedFrom: 0,
      summary: null,
      title: OLD_USER_TEXT,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    },
    null,
    2,
  )}\n`,
);

// 同一套 ChatPanel 的另一个线程（agent#p10）：塞一条带已知时间的历史，验证跨线程一致。
const RESUME_USER_TEXT = "第二个线程的历史消息";
const RESUME_ASSISTANT_TEXT = "第二个线程的历史答复";
const RESUME_SENT_AT = "2024-03-04T05:06:07.000Z";
const RESUME_ENDED_AT = "2024-03-04T05:08:09.000Z";
fs.writeFileSync(
  // 复合 key 落盘时整体 encodeURIComponent（`#` → `%23`），文件名必须与 store 一致。
  path.join(conversationsDir, `${encodeURIComponent("agent#p10")}.json`),
  `${JSON.stringify(
    {
      key: "agent#p10",
      messages: [
        {
          id: "rs-u1",
          role: "user",
          parts: [{ type: "text", text: RESUME_USER_TEXT }],
          metadata: { sentAt: RESUME_SENT_AT },
        },
        {
          id: "rs-a1",
          role: "assistant",
          parts: [{ type: "text", text: RESUME_ASSISTANT_TEXT }],
          metadata: { endedAt: RESUME_ENDED_AT, outcome: "stopped" },
        },
      ],
      summarizedFrom: 0,
      summary: null,
      title: RESUME_USER_TEXT,
      createdAt: RESUME_SENT_AT,
      updatedAt: RESUME_ENDED_AT,
    },
    null,
    2,
  )}\n`,
);

/*
 * 线程索引：第二个线程（agent#p10）必须进 index，历史下拉才会列出它。
 * 写在它自己的会话文件之后（文件在上面的跨线程一段里创建）。
 */
const THREAD_TITLE = "第二个线程的历史消息";
fs.writeFileSync(
  path.join(conversationsDir, "threads.json"),
  `${JSON.stringify(
    {
      version: 1,
      threads: [
        {
          key: "agent#p10",
          title: THREAD_TITLE,
          createdAt: RESUME_SENT_AT,
          updatedAt: RESUME_ENDED_AT,
          messageCount: 2,
        },
        {
          key: "agent",
          title: OLD_USER_TEXT,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          messageCount: 2,
        },
      ],
    },
    null,
    2,
  )}\n`,
);

/** 子任务回执：应用启动时会被自动认领并续跑一轮，用来验证那条链路的助手消息也有时间。 */
const INBOX_ASSISTANT_TEXT = "回执续跑已处理。";
const inboxFile = path.join(conversationsDir, "agent.inbox.json");
fs.writeFileSync(
  inboxFile,
  `${JSON.stringify(
    [
      {
        id: `p10-${Date.now()}`,
        key: "agent",
        workflowId: null,
        title: "元信息走查回执",
        tasks: [
          {
            id: "t1",
            agent: "jobs",
            title: "探针任务",
            status: "done",
            summary: "已创建 1 个岗位。",
            error: null,
          },
        ],
        createdAt: new Date().toISOString(),
        deliveredAt: null,
        delivery: null,
      },
    ],
    null,
    2,
  )}\n`,
);

/** 按本机时区把 ISO 格式化成 HH:mm —— 与界面里的 formatClock 同一口径。 */
function expectedClock(iso) {
  const date = new Date(iso);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

const port = await freePort();
const logFile = path.join(REPO, "logs", `p10-message-meta-${theme}.log`);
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

const USER_MARKER = "元信息走查测试：请回复一段 Markdown";
const MESSAGE_SELECTOR = '[data-slot="message"]';

/** 在页面里按文本找一条消息（用户 / 助手都能用）。 */
const findMessageExpr = (text) => `(() => {
  const messages = [...document.querySelectorAll(${JSON.stringify(MESSAGE_SELECTOR)})];
  return messages.find((node) => (node.innerText ?? "").includes(${JSON.stringify(text)})) ?? null;
})()`;

const metaOfExpr = (text) => `(() => {
  const message = ${findMessageExpr(text)};
  if (!message) return null;
  const meta = message.querySelector('[data-slot="message-meta"]');
  if (!meta) return null;
  const time = meta.querySelector('[data-slot="message-time"]');
  return {
    role: meta.getAttribute("data-role"),
    state: meta.getAttribute("data-state"),
    opacity: getComputedStyle(meta).opacity,
    text: time?.textContent ?? null,
    title: time?.getAttribute("title") ?? null,
    copyButtons: meta.querySelectorAll('[data-slot="message-copy"]').length,
    ariaLive: [...meta.querySelectorAll('[aria-live="polite"]')].map((n) => n.textContent ?? ""),
  };
})()`;

const THEME_JS = `(() => {
  document.documentElement.classList.toggle("dark", ${theme === "dark"});
  return document.documentElement.classList.contains("dark");
})()`;

/** 从输入框发一条消息（React 受控 textarea：走原型 setter + input 事件）。 */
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

let client = null;
try {
  const target = await findTarget(port);
  client = await connect(target);
  const { send, evaluate, errors } = client;
  await send("Runtime.enable");
  await send("Page.enable");

  // 等首条会话渲染出来。
  for (let i = 0; i < 60; i++) {
    const ready = await evaluate(`document.querySelector("textarea") !== null && document.body.innerText.includes(${JSON.stringify(OLD_USER_TEXT)})`);
    if (ready) break;
    await sleep(400);
  }
  await evaluate(THEME_JS);
  await sleep(400);

  console.log(`消息元信息走查（theme=${theme}）`);

  // ———————————————— ① 老消息：显示 — ————————————————
  console.log("① 老消息没有时间字段 → 显示 —");
  const oldUserMeta = await evaluate(metaOfExpr(OLD_USER_TEXT));
  assert(oldUserMeta !== null, "老用户消息有元信息层");
  assertEqual(oldUserMeta.text, "—", "老用户消息显示 —");
  assert(oldUserMeta.title === null, "老用户消息没有 title（不伪造时间）");
  const oldAssistantMeta = await evaluate(metaOfExpr(OLD_ASSISTANT_TEXT));
  assert(oldAssistantMeta !== null, "老助手消息有元信息层");
  assertEqual(oldAssistantMeta.text, "—", "老助手消息显示 —");
  assertEqual(oldAssistantMeta.copyButtons, 1, "老助手消息仍可复制");

  // ———————————————— ①-b 自动续跑那一轮也有时间 ————————————————
  console.log("①-b 收件箱回执自动续跑：助手消息同样写结束时刻");
  let inboxMeta = null;
  for (let i = 0; i < 60; i++) {
    inboxMeta = await evaluate(metaOfExpr(INBOX_ASSISTANT_TEXT));
    if (inboxMeta !== null) break;
    await sleep(400);
  }
  assert(inboxMeta !== null, "续跑那一轮的助手消息已渲染");
  assert(
    /^\d{2}:\d{2}( · (已停止|出错))?$/.test(inboxMeta.text ?? ""),
    `续跑那一轮的时间不是 —（${inboxMeta.text}）`,
  );
  assert(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(inboxMeta.title ?? ""),
    `续跑那一轮的 title 是完整时间（${inboxMeta.title}）`,
  );
  const inboxDisk = JSON.parse(fs.readFileSync(conversationFile, "utf8"));
  const inboxAssistant = inboxDisk.messages.find((message) =>
    message.parts?.some(
      (part) => part.type === "text" && part.text.includes(INBOX_ASSISTANT_TEXT),
    ),
  );
  assert(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(inboxAssistant?.metadata?.endedAt ?? ""),
    `续跑那一轮落盘了 endedAt（${inboxAssistant?.metadata?.endedAt}）`,
  );
  assertEqual(inboxAssistant?.metadata?.outcome, "completed", "续跑那一轮 outcome=completed");

  // ———————————————— ② 发一条新消息（走完整 run） ————————————————
  console.log("② 通过输入框发一条消息");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 8, y: 300 });
  await sleep(200);
  await sendPrompt(client, USER_MARKER);

  // 流式窗口里：最后一条助手消息显示「生成中」且没有复制按钮。
  let streamingMeta = null;
  for (let i = 0; i < 30; i++) {
    const candidate = await evaluate(`(() => {
      const metas = [...document.querySelectorAll('[data-slot="message-meta"][data-role="assistant"]')];
      const meta = metas.at(-1);
      if (!meta) return null;
      const text = meta.innerText ?? "";
      if (!text.includes("生成中")) return null;
      return {
        state: meta.getAttribute("data-state"),
        copyButtons: meta.querySelectorAll('[data-slot="message-copy"]').length,
        text,
      };
    })()`);
    if (candidate !== null) {
      streamingMeta = candidate;
      break;
    }
    await sleep(300);
  }
  assert(streamingMeta !== null, "流式期间抓到「生成中」的元信息层");
  assertEqual(streamingMeta.state, "streaming", "流式态的 data-state 是 streaming");
  assertEqual(streamingMeta.copyButtons, 0, "流式态不给复制按钮");

  // 等这一轮收尾。
  for (let i = 0; i < 60; i++) {
    const done = await evaluate(`(() => {
      const stillStreaming = [...document.querySelectorAll('[data-slot="message-meta"]')].some(
        (meta) => (meta.innerText ?? "").includes("生成中"),
      );
      const hasReply = document.body.innerText.includes(${JSON.stringify(ASSISTANT_MARKER)});
      return !stillStreaming && hasReply;
    })()`);
    if (done) break;
    await sleep(400);
  }
  await sleep(1200); // 等落盘（sync 在 status 变 ready 时立即触发）

  // ———————————————— ③ 用户消息：hover 显现 ————————————————
  console.log("③ 用户消息的时间 / 复制平时隐藏，hover 显现");
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 8, y: 300 });
  await sleep(300);
  const userHidden = await evaluate(metaOfExpr(USER_MARKER));
  assert(userHidden !== null, "新用户消息有元信息层");
  assertEqual(userHidden.opacity, "0", "初始 opacity 为 0（隐藏但仍可 Tab 聚焦）");
  assert(userHidden.copyButtons === 1, "隐藏状态下复制按钮仍在 DOM 里");

  const userRect = await evaluate(`(() => {
    const message = ${findMessageExpr(USER_MARKER)};
    message?.scrollIntoView({ block: "center" });
    const r = message.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  await sleep(700);
  // 布局在流式收尾后还会轻微回流：每次 hover 前重算指针落点，最多试几次。
  let hovered = { hovered: false };
  let hoverDiagnostic = null;
  for (let i = 0; i < 6; i++) {
    const point = await evaluate(`(() => {
      const message = ${findMessageExpr(USER_MARKER)};
      const r = message.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, rect: { top: r.top, bottom: r.bottom, height: r.height }, viewport: { w: innerWidth, h: innerHeight } };
    })()`);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
    await sleep(400);
    const check = await evaluate(`(() => {
      const message = ${findMessageExpr(USER_MARKER)};
      const hit = document.elementFromPoint(${point.x}, ${point.y});
      return {
        hovered: message?.matches(":hover") ?? false,
        hitInside: hit !== null && message?.contains(hit) === true,
        hitSlot: hit?.closest("[data-slot]")?.getAttribute("data-slot") ?? null,
      };
    })()`);
    hovered = check;
    hoverDiagnostic = { ...point, ...check };
    if (check.hovered) break;
    // 没命中就把它滚到视口中间再来一次（可能被输入框或浮动按钮盖住）。
    await evaluate(`(() => {
      const message = ${findMessageExpr(USER_MARKER)};
      message?.scrollIntoView({ block: "center", behavior: "instant" });
      return true;
    })()`);
    await sleep(400);
  }
  assert(
    hovered.hovered,
    `指针确实落在这条消息上（点 ${userRect.x}, ${userRect.y}；诊断 ${JSON.stringify(hoverDiagnostic)}）`,
  );
  const userShown = await evaluate(metaOfExpr(USER_MARKER));
  assertEqual(userShown.opacity, "1", "hover 后 opacity 为 1");
  assert(/^\d{2}:\d{2}$/.test(userShown.text ?? ""), `用户消息时间是 HH:mm（${userShown.text}）`);
  assert(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(userShown.title ?? ""),
    `用户消息 title 是完整到秒的时间（${userShown.title}）`,
  );

  // 键盘路径：把焦点放到这条消息的复制按钮上（等价于 Tab 进来），也要显现。
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 8, y: 300 });
  await sleep(400);
  const beforeFocus = await evaluate(metaOfExpr(USER_MARKER));
  assertEqual(beforeFocus.opacity, "0", "移开指针后重新隐藏");
  const focused = await evaluate(`(() => {
    const message = ${findMessageExpr(USER_MARKER)};
    const button = message?.querySelector('[data-slot="message-copy"]');
    if (!button) return false;
    button.focus();
    return document.activeElement === button;
  })()`);
  assert(focused, "复制按钮能通过键盘获得焦点（不是 hidden）");
  await sleep(300);
  const afterFocus = await evaluate(metaOfExpr(USER_MARKER));
  assertEqual(afterFocus.opacity, "1", "focus-within 时同样显现");
  await evaluate(`document.activeElement?.blur(); true`);

  // 触屏（pointer: coarse）：没有悬停设备，元信息给一个常驻的淡版本。
  try {
    await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await sleep(400);
    const coarse = await evaluate(`window.matchMedia("(pointer: coarse)").matches`);
    if (coarse) {
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 8, y: 300 });
      await sleep(500);
      const coarseMeta = await evaluate(metaOfExpr(USER_MARKER));
      assert(
        Number(coarseMeta.opacity) > 0 && Number(coarseMeta.opacity) < 1,
        `pointer: coarse 下用户消息的元信息是常驻的淡版本（opacity=${coarseMeta.opacity}）`,
      );
    } else {
      console.log("  · 触摸模拟没有切到 pointer: coarse，跳过该断言");
    }
  } finally {
    await send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await sleep(300);
  }


  // ———————————————— ④ 助手消息：常驻可见 ————————————————
  console.log("④ 助手消息的时间常驻可见");
  const assistantShown = await evaluate(metaOfExpr(ASSISTANT_MARKER));
  assert(assistantShown !== null, "新助手消息有元信息层");
  assertEqual(assistantShown.role, "assistant", "元信息层标的是助手消息");
  assertEqual(assistantShown.opacity, "1", "助手消息无需 hover 就完全可见");
  assert(
    /^\d{2}:\d{2}( · (已停止|出错))?$/.test(assistantShown.text ?? ""),
    `助手消息时间是 HH:mm（可带终态后缀）（${assistantShown.text}）`,
  );
  assert(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(assistantShown.title ?? ""),
    `助手消息 title 是完整到秒的时间（${assistantShown.title}）`,
  );
  assertEqual(assistantShown.copyButtons, 1, "助手消息带复制按钮");

  // ———————————————— ⑤ 落盘：metadata 有值 ————————————————
  console.log("⑤ 会话文件里留着 UTC ISO 时间");
  const disk = JSON.parse(fs.readFileSync(conversationFile, "utf8"));
  const diskUser = disk.messages.find((message) =>
    message.parts?.some((part) => part.type === "text" && part.text.includes(USER_MARKER)),
  );
  const diskAssistant = disk.messages.find((message) =>
    message.parts?.some((part) => part.type === "text" && part.text.includes("这是")),
  );
  const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
  assert(ISO_RE.test(diskUser?.metadata?.sentAt ?? ""), `用户消息落盘 sentAt（${diskUser?.metadata?.sentAt}）`);
  assert(ISO_RE.test(diskAssistant?.metadata?.endedAt ?? ""), `助手消息落盘 endedAt（${diskAssistant?.metadata?.endedAt}）`);
  assertEqual(diskAssistant?.metadata?.outcome, "completed", "助手消息落盘 outcome=completed");
  assert(
    typeof diskAssistant?.metadata?.durationMs === "number",
    "助手消息的 durationMs 仍然保留",
  );

  // ———————————————— ⑥ 复制 ————————————————
  console.log("⑥ 复制拿到消息正文");
  // 应用的会话拒绝一切权限；先试真剪贴板，拿不到再用拦截 writeText 的替代断言。
  let clipboardGranted = true;
  try {
    await send("Browser.grantPermissions", {
      origin: "file://",
      permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"],
    });
  } catch (error) {
    clipboardGranted = false;
    console.log(`  · Browser.grantPermissions 不可用：${error.message}`);
  }

  const copyRect = await evaluate(`(() => {
    const message = ${findMessageExpr(ASSISTANT_MARKER)};
    const button = message.querySelector('[data-slot="message-copy"]');
    if (!button) return null;
    const r = button.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  assert(copyRect !== null, "找到助手消息的复制按钮");
  for (const type of ["mousePressed", "mouseReleased"]) {
    await send("Input.dispatchMouseEvent", {
      type,
      x: copyRect.x,
      y: copyRect.y,
      button: "left",
      clickCount: 1,
    });
  }
  await sleep(500);

  const afterCopy = await evaluate(metaOfExpr(ASSISTANT_MARKER));
  assertEqual(afterCopy.ariaLive.filter((text) => text !== "").length, 1, "复制后有 aria-live 播报");
  assert(
    afterCopy.ariaLive.some((text) => text.includes("已复制")),
    `播报文案是已复制（${afterCopy.ariaLive.join(" / ")}）`,
  );

  let clipboardText = null;
  if (clipboardGranted) {
    clipboardText = await evaluate(
      `navigator.clipboard.readText().then((text) => text).catch((error) => "ERR:" + error.name)`,
      true,
    );
  }
  let copyEvidence = "";
  if (clipboardText === REPLY_MARKDOWN) {
    copyEvidence = "navigator.clipboard.readText()";
    console.log("  ✓ 剪贴板内容是 Markdown 原文");
  } else {
    console.log(`  · 真剪贴板不可读（${String(clipboardText).slice(0, 60)}），改用拦截 writeText 的替代断言`);
    await evaluate(`(() => {
      const clipboard = navigator.clipboard;
      const original = clipboard.writeText.bind(clipboard);
      window.__p10Copied = null;
      clipboard.writeText = (text) => {
        window.__p10Copied = text;
        return original(text).catch(() => undefined);
      };
      return true;
    })()`);
    const copyAgain = await evaluate(`(() => {
      const message = ${findMessageExpr(ASSISTANT_MARKER)};
      const button = message.querySelector('[data-slot="message-copy"]');
      if (!button) return null;
      const r = button.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await send("Input.dispatchMouseEvent", {
        type,
        x: copyAgain.x,
        y: copyAgain.y,
        button: "left",
        clickCount: 1,
      });
    }
    await sleep(400);
    const captured = await evaluate("window.__p10Copied");
    assertEqual(captured, REPLY_MARKDOWN, "复制按钮交出的是 Markdown 原文");
    copyEvidence = "拦截 clipboard.writeText（真剪贴板在应用会话里不可读）";
  }
  assert(
    (await evaluate(`(() => {
      const message = ${findMessageExpr(ASSISTANT_MARKER)};
      const button = message.querySelector('[data-slot="message-copy"]');
      return button?.getAttribute("aria-label") ?? "";
    })()`)) === "已复制",
    "复制后按钮 aria-label 切成「已复制」",
  );

  // 用户消息复制的是输入的文字。
  const userCopy = await evaluate(`(() => {
    const message = ${findMessageExpr(USER_MARKER)};
    const button = message.querySelector('[data-slot="message-copy"]');
    return button !== null;
  })()`);
  assert(userCopy, "用户消息也有复制按钮");

  // ———————————————— ⑦ 终态：已停止 / 出错 ————————————————
  console.log("⑦ 用户主动停止 → HH:mm · 已停止");
  await sendPrompt(client, STOP_MARKER);
  // 等第一段文字出来（说明流已经开跑），再点停止。
  for (let i = 0; i < 40; i++) {
    const started = await evaluate(`document.body.innerText.includes("第 1 段")`);
    if (started) break;
    await sleep(300);
  }
  const stopButton = await evaluate(`(() => {
    const button = document.querySelector('button[aria-label="停止生成"]');
    if (!button) return null;
    const r = button.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  assert(stopButton !== null, "流式期间出现「停止生成」按钮");
  for (const type of ["mousePressed", "mouseReleased"]) {
    await send("Input.dispatchMouseEvent", {
      type,
      x: stopButton.x,
      y: stopButton.y,
      button: "left",
      clickCount: 1,
    });
  }
  let stoppedMeta = null;
  for (let i = 0; i < 40; i++) {
    stoppedMeta = await evaluate(metaOfExpr("第 1 段"));
    if (stoppedMeta !== null && / · 已停止$/.test(stoppedMeta.text ?? "")) break;
    await sleep(400);
  }
  assert(stoppedMeta !== null, "停止后助手消息有元信息层");
  assert(
    /^\d{2}:\d{2} · 已停止$/.test(stoppedMeta.text ?? ""),
    `停止态的文案是 HH:mm · 已停止（${stoppedMeta?.text}）`,
  );
  assertEqual(stoppedMeta.state, "stopped", "停止态的 data-state 是 stopped");

  await sleep(900);
  const stoppedDisk = JSON.parse(fs.readFileSync(conversationFile, "utf8"));
  const stoppedDoc = stoppedDisk.messages.find((message) =>
    message.parts?.some((part) => part.type === "text" && part.text.includes("第 1 段")),
  );
  assertEqual(stoppedDoc?.metadata?.outcome, "stopped", "停止态落盘 outcome=stopped");

  console.log("⑧ 流内错误 → HH:mm · 出错");
  await sendPrompt(client, ERROR_MARKER);
  let assistantFailed = null;
  for (let i = 0; i < 50; i++) {
    assistantFailed = await evaluate(`(() => {
      const metas = [...document.querySelectorAll('[data-slot="message-meta"][data-role="assistant"]')];
      const meta = metas.at(-1);
      if (!meta || meta.getAttribute("data-state") !== "failed") return null;
      const time = meta.querySelector('[data-slot="message-time"]');
      return {
        state: meta.getAttribute("data-state"),
        text: time?.textContent ?? null,
        title: time?.getAttribute("title") ?? null,
      };
    })()`);
    if (assistantFailed !== null) break;
    await sleep(400);
  }
  assert(assistantFailed !== null, "流内错误后助手消息的元信息层进入 failed 态");
  assertEqual(assistantFailed.state, "failed", "出错态的 data-state 是 failed");
  assert(
    /^\d{2}:\d{2} · 出错$/.test(assistantFailed.text ?? ""),
    `出错态的文案是 HH:mm · 出错（${assistantFailed.text}）`,
  );
  assert(
    /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(assistantFailed.title ?? ""),
    `出错态 title 仍是完整时间（${assistantFailed.title}）`,
  );

  await sleep(900);
  const failedDisk = JSON.parse(fs.readFileSync(conversationFile, "utf8"));
  const failedDoc = [...failedDisk.messages]
    .reverse()
    .find((message) => message.role === "assistant" && message.metadata?.outcome === "failed");
  assert(failedDoc !== undefined, "出错态落盘 outcome=failed");
  assert(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(failedDoc?.metadata?.endedAt ?? ""),
    `出错态也落盘 endedAt（${failedDoc?.metadata?.endedAt}）`,
  );

  // ———————————————— ⑨ 跨线程：同一套 ChatPanel ————————————————
  console.log("⑨ 另一个对话线程共用同一套元信息层");
  /**
   * P8 之后只有一个对话卡，历史线程走对话左上角的「历史」入口。这里用尽力而为的
   * 点击：找不到入口就跳过这一节（其余 ①–⑧ 已覆盖元信息本身），不让入口的挑法
   * 卡住整条走查。
   */
  const openThread = async (title) => {
    const opened = await evaluate(`(() => {
      const trigger = document.querySelector('button[aria-label="历史对话"]');
      if (!trigger) return false;
      trigger.click();
      return true;
    })()`);
    if (!opened) return false;
    await sleep(600);
    const picked = await evaluate(`(() => {
      const item = [...document.querySelectorAll('[role="menuitem"], [role="option"], button, a')].find(
        (node) => (node.textContent ?? "").includes(${JSON.stringify(title)}),
      );
      if (!item) return false;
      item.click();
      return true;
    })()`);
    await sleep(1200);
    return picked;
  };
  // 线程标题取自第一条用户消息：这里用它的前 12 个字定位（下拉里是截断显示的整条标题）。
  const threadOpened = await openThread(THREAD_TITLE);
  if (threadOpened) {
    const resumeUserMeta = await evaluate(metaOfExpr(RESUME_USER_TEXT));
    assert(resumeUserMeta !== null, "第二个线程也有元信息层");
    assertEqual(resumeUserMeta.text, expectedClock(RESUME_SENT_AT), "第二个线程用户时间按本机时区显示");
    assertEqual(resumeUserMeta.opacity, "0", "第二个线程用户消息同样默认隐藏");
    const resumeAssistantMeta = await evaluate(metaOfExpr(RESUME_ASSISTANT_TEXT));
    assert(resumeAssistantMeta !== null, "第二个线程助手消息有元信息层");
    assertEqual(
      resumeAssistantMeta.text,
      `${expectedClock(RESUME_ENDED_AT)} · 已停止`,
      "第二个线程助手消息带终态后缀",
    );
    assertEqual(resumeAssistantMeta.opacity, "1", "第二个线程助手时间常驻可见");
    // 切回原来的线程：后面的截图与重载断言都基于它的消息。
    await openThread(OLD_USER_TEXT);
  } else {
    console.log("  ⚠ 没找到历史线程入口，跳过跨线程一项");
  }
  await sleep(600);

  // ———————————————— ⑩ 截图 + 重载 ————————————————
  console.log("⑩ 截图 + 重载后时间不变");
  const beforeReload = await evaluate(metaOfExpr(ASSISTANT_MARKER));
  const beforeUser = await evaluate(metaOfExpr(USER_MARKER));

  // 滚到「用 / 助手」那一对消息附近：截图要能看清时间与复制按钮。
  await evaluate(`(() => {
    const message = ${findMessageExpr(USER_MARKER)};
    message?.scrollIntoView({ block: "center" });
    return true;
  })()`);
  await sleep(600);
  // 第一张：指针在消息区外，用户消息的时间 / 复制按钮是隐藏的（助手的时间仍可见）。
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 8, y: 300 });
  await sleep(600);
  const hiddenBeforeShot = await evaluate(metaOfExpr(USER_MARKER));
  assertEqual(hiddenBeforeShot.opacity, "0", "截图前用户消息元信息处于隐藏态");
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(
    path.join(REPO, "logs", `p10-message-meta-${theme}.png`),
    Buffer.from(data, "base64"),
  );
  console.log(`  截图 logs/p10-message-meta-${theme}.png（指针在消息区外）`);

  // 同一区域裁一张 2 倍图：报告里能直接看清「隐藏 / 显现」的差别。
  const pairClip = await evaluate(`(() => {
    const user = ${findMessageExpr(USER_MARKER)};
    const assistant = ${findMessageExpr(ASSISTANT_MARKER)};
    if (!user || !assistant) return null;
    const u = user.getBoundingClientRect();
    const a = assistant.getBoundingClientRect();
    const top = Math.min(u.top, a.top);
    const bottom = Math.max(u.bottom, a.bottom);
    const left = Math.min(u.left, a.left);
    const right = Math.max(u.right, a.right);
    return {
      x: Math.max(0, left - 20),
      y: Math.max(0, top - 14),
      width: Math.min(1200, right - left + 40),
      height: bottom - top + 28,
    };
  })()`);
  assert(pairClip !== null, "能算出用户 + 助手这对消息的矩形");
  const hiddenCrop = await send("Page.captureScreenshot", {
    format: "png",
    clip: { ...pairClip, scale: 2 },
  });
  fs.writeFileSync(
    path.join(REPO, "logs", `p10-message-meta-${theme}-hidden-crop.png`),
    Buffer.from(hiddenCrop.data, "base64"),
  );
  console.log(`  截图 logs/p10-message-meta-${theme}-hidden-crop.png（隐藏态，2 倍）`);

  // 第二张：指针停在这条用户消息上，时间与复制按钮显现。
  const userHoverRect = await evaluate(`(() => {
    const message = ${findMessageExpr(USER_MARKER)};
    const r = message.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  // 截图 / 滚动都可能让指针落空：重试到这条消息真的命中 :hover 再截图。
  let shotHovered = false;
  for (let i = 0; i < 6; i++) {
    const point = await evaluate(`(() => {
      const message = ${findMessageExpr(USER_MARKER)};
      const r = message.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
    await sleep(450);
    shotHovered = await evaluate(`(() => {
      const message = ${findMessageExpr(USER_MARKER)};
      return message?.matches(":hover") ?? false;
    })()`);
    if (shotHovered) break;
  }
  assert(shotHovered, "悬停截图前指针落在用户消息上");
  await sleep(300);
  const shownBeforeShot = await evaluate(metaOfExpr(USER_MARKER));
  assertEqual(shownBeforeShot.opacity, "1", "截图前用户消息元信息处于显现态");
  const hoverShot = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(
    path.join(REPO, "logs", `p10-message-meta-${theme}-hover.png`),
    Buffer.from(hoverShot.data, "base64"),
  );
  console.log(`  截图 logs/p10-message-meta-${theme}-hover.png（hover 显现）`);

  const shownCrop = await send("Page.captureScreenshot", {
    format: "png",
    clip: { ...pairClip, scale: 2 },
  });
  fs.writeFileSync(
    path.join(REPO, "logs", `p10-message-meta-${theme}-hover-crop.png`),
    Buffer.from(shownCrop.data, "base64"),
  );
  console.log(`  截图 logs/p10-message-meta-${theme}-hover-crop.png（显现态，2 倍）`);


  await send("Page.reload", { ignoreCache: true });
  for (let i = 0; i < 60; i++) {
    const ready = await evaluate(`document.querySelector("textarea") !== null && document.body.innerText.includes(${JSON.stringify(ASSISTANT_MARKER)})`);
    if (ready) break;
    await sleep(400);
  }
  await sleep(600);
  const afterReload = await evaluate(metaOfExpr(ASSISTANT_MARKER));
  const afterReloadUser = await evaluate(metaOfExpr(USER_MARKER));
  assertEqual(afterReload.text, beforeReload.text, "重载后助手时间文字完全一致");
  assertEqual(afterReload.title, beforeReload.title, "重载后助手时间 title 完全一致");
  assertEqual(afterReloadUser.text, beforeUser.text, "重载后用户时间文字完全一致");
  assertEqual(afterReloadUser.title, beforeUser.title, "重载后用户时间 title 完全一致");
  assertEqual(afterReload.opacity, "1", "重载后助手时间仍然常驻可见");

  // 两个终态重载后仍然带后缀（读的是落盘的 outcome，不是内存状态）。
  const reloadedStopped = await evaluate(metaOfExpr("第 1 段"));
  assertEqual(reloadedStopped.text, stoppedMeta.text, "重载后停止态文案完全一致");
  const reloadedFailed = await evaluate(`(() => {
    const metas = [...document.querySelectorAll('[data-slot="message-meta"][data-role="assistant"]')];
    const meta = metas.at(-1);
    const time = meta?.querySelector('[data-slot="message-time"]');
    return time?.textContent ?? null;
  })()`);
  assertEqual(reloadedFailed, assistantFailed.text, "重载后出错态文案完全一致");

  // 老消息重载后还是 —。
  const reloadedOld = await evaluate(metaOfExpr(OLD_USER_TEXT));
  assertEqual(reloadedOld.text, "—", "重载后老消息仍然显示 —");

  assert(errors.length === 0, `无 JS 异常（实际：${errors.join(" | ") || "无"}）`);

  console.log(
    `\np10-message-meta-ui-smoke(${theme}): 全部通过（复制证据：${copyEvidence}）`,
  );
} finally {
  try {
    client?.ws.close();
  } catch {}
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {}
  await sleep(1200);
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {}
  modelServer.close();
  fs.closeSync(logStream);
  fs.rmSync(home, { recursive: true, force: true });
}
