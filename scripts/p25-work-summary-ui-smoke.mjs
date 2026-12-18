/**
 * P25 聊天「工作过程」标题工作量摘要界面走查（一次性脚本，不入构建）。
 *
 * 用 CDP 驱动隔离实例，配一个本地假模型服务（OpenAI 兼容 SSE，含 reasoning_content +
 * tool_calls），走两轮对话，浅色 / 深色各跑一遍并截图：
 * 1. 运行中默认收起：标题显示「调用了 N 个工具 · 思考了 N 次 · 用时 N 秒」，折叠内容不可见；
 * 2. 点标题展开后能看到步骤行，流式期间手动展开状态保持；再点收起；
 * 3. 结束后仍然收起、标题保留摘要与用时；点标题能重新展开（不是「点了没反应」）；
 * 4. 等待批准：仍然收起（不自动展开工作过程），标题显示「等待批准」，审批卡片可见。
 * 截图落在 `.tmp/p25-work-summary-shots/<theme>-<state>.png`，文件名标明默认收起状态。
 *
 * 先 `pnpm build`。脚本自起隔离实例（`.tmp/work-summary-home-<theme>`），跑完清理。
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
  console.error("用法：node scripts/p25-work-summary-ui-smoke.mjs [light|dark]");
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const RUN_PROMPT = "标题摘要走查：先思考再调几个工具，最后给答复";
const PENDING_PROMPT = "等待批准走查：执行一段浏览器脚本";
const ANSWER_TEXT = "工具都跑完了，这是最终答复。";
const SHOTS_DIR = path.join(REPO, ".tmp", "p25-work-summary-shots");

function parseBody(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function lastUserText(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role !== "user") continue;
    return typeof messages[i].content === "string"
      ? messages[i].content
      : JSON.stringify(messages[i].content ?? "");
  }
  return "";
}

function countToolMessages(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  return messages.filter((message) => message?.role === "tool").length;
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
      const body = parseBody(raw);
      const prompt = lastUserText(body);
      const toolMessages = countToolMessages(body);
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const base = () => ({
        id: `chatcmpl-p25-${Date.now()}`,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "p25-model",
      });
      const push = (delta, finishReason = null) => {
        if (res.writableEnded) return;
        res.write(
          `data: ${JSON.stringify({
            ...base(),
            choices: [{ index: 0, delta, finish_reason: finishReason }],
          })}\n\n`,
        );
      };
      const finish = (finishReason) => {
        push({}, finishReason);
        res.write("data: [DONE]\n\n");
        res.end();
      };

      if (prompt.includes("等待批准走查")) {
        push({ reasoning_content: "这个脚本需要用户批准。" });
        push({
          tool_calls: [
            {
              index: 0,
              id: "call_pending_1",
              type: "function",
              function: {
                name: "ego_run",
                arguments: JSON.stringify({
                  code: "console.log('pending')",
                  purpose: "走查等待批准",
                }),
              },
            },
          ],
        });
        setTimeout(() => finish("tool_calls"), 250);
        return;
      }

      // 第一轮：3 次思考 + 3 次工具调用分 3 个 step 完成，最后慢吐最终答复，
      // 让「运行中」状态有足够的窗口观察实时用时。
      if (toolMessages === 0) {
        push({ reasoning_content: "第一步：先盘点公司和岗位。" });
        push({
          tool_calls: [
            {
              index: 0,
              id: "call_p25_1",
              type: "function",
              function: { name: "company_list", arguments: "{}" },
            },
            {
              index: 1,
              id: "call_p25_2",
              type: "function",
              function: { name: "job_list", arguments: "{}" },
            },
          ],
        });
        setTimeout(() => finish("tool_calls"), 350);
        return;
      }
      if (toolMessages < 3) {
        push({ reasoning_content: "第二步：再查一次岗位列表。" });
        push({
          tool_calls: [
            {
              index: 0,
              id: "call_p25_3",
              type: "function",
              function: { name: "job_list", arguments: "{}" },
            },
          ],
        });
        setTimeout(() => finish("tool_calls"), 350);
        return;
      }

      const chunks = ["第三步：", "已核对结果", "并整理完毕。", ANSWER_TEXT];
      let index = 0;
      const tick = () => {
        if (res.writableEnded) return;
        if (index === 0) {
          push({ reasoning_content: "第三步：核对结果后给出答复。" });
          index += 1;
          setTimeout(tick, 300);
          return;
        }
        push({ content: chunks[index - 1] });
        index += 1;
        if (index - 1 >= chunks.length) {
          setTimeout(() => finish("stop"), 300);
          return;
        }
        setTimeout(tick, 1100);
      };
      setTimeout(tick, 150);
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
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await res.json();
      const page = targets.find((item) => item.type === "page" && item.url.includes("index.html"));
      if (page) return page;
    } catch {
      // 实例还没起来，继续等。
    }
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

async function sendPrompt(client, text) {
  const typed = await client.evaluate(`(() => {
    const textarea = document.querySelector("textarea");
    if (!textarea) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(textarea, ${JSON.stringify(text)});
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  if (!typed) throw new Error("找不到输入框");
  await sleep(200);
  const button = await client.evaluate(`(() => {
    const button = document.querySelector('button[aria-label="发送"]');
    if (!button || button.disabled) return null;
    const r = button.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  })()`);
  if (button === null) throw new Error("发送按钮不可用");
  for (const type of ["mousePressed", "mouseReleased"]) {
    await client.send("Input.dispatchMouseEvent", {
      type,
      x: button.x,
      y: button.y,
      button: "left",
      clickCount: 1,
    });
  }
}

const TITLE_EXPR = `(() => {
  const messages = [...document.querySelectorAll('[data-slot="message"]')];
  const message = messages.at(-1);
  if (!message) return null;
  const trigger = message.querySelector('[data-slot="trace-collapsible-trigger"]');
  if (!trigger) return null;
  const title = trigger.querySelector('[data-slot="trace-title"]');
  return {
    text: title?.textContent ?? null,
    attrTitle: title?.getAttribute("title") ?? null,
    expanded: trigger.getAttribute("aria-expanded"),
    rect: (() => {
      const r = trigger.getBoundingClientRect();
      return { x: r.x + Math.min(r.width / 2, 60), y: r.y + r.height / 2 };
    })(),
  };
})()`;

const WAIT_TITLE = async (client, label, predicate, timeoutMs = 20_000) => {
  const start = Date.now();
  let title = null;
  while (Date.now() - start < timeoutMs) {
    title = await client.evaluate(TITLE_EXPR);
    if (title !== null && predicate(title)) return title;
    await sleep(150);
  }
  throw new Error(`${label} 超时，最后标题：${JSON.stringify(title)}`);
};

async function clickAt(client, point) {
  for (const type of ["mousePressed", "mouseReleased"]) {
    await client.send("Input.dispatchMouseEvent", {
      type,
      x: point.x,
      y: point.y,
      button: "left",
      clickCount: 1,
    });
  }
}

async function shot(client, name) {
  await sleep(250);
  const data = await client.send("Page.captureScreenshot", { format: "png" });
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  const file = path.join(SHOTS_DIR, `${theme}-${name}.png`);
  fs.writeFileSync(file, Buffer.from(data.data, "base64"));
  console.log(`  截图：${path.relative(REPO, file)}`);
}

// ———————————————— 准备隔离数据目录 ————————————————

const home = path.join(REPO, ".tmp", `work-summary-home-${theme}`);
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p25summary";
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
      items: [{ id: workspaceId, name: "工作摘要走查", createdAt: new Date().toISOString() }],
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
          id: "p25",
          name: "P25 假模型",
          protocol: "openai-chat",
          baseURL: `http://127.0.0.1:${modelPort}/v1`,
          enabled: true,
          models: [
            {
              id: "p25-model",
              name: "P25 Model",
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
const logFile = path.join(REPO, "logs", `p25-work-summary-${theme}.log`);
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

  for (let i = 0; i < 60; i += 1) {
    if (await evaluate(`document.querySelector("textarea") !== null`)) break;
    await sleep(400);
  }
  await evaluate(`(() => {
    document.documentElement.classList.toggle("dark", ${theme === "dark"});
    return document.documentElement.classList.contains("dark");
  })()`);
  await sleep(400);

  console.log(`聊天工作过程标题摘要走查（theme=${theme}）`);
  console.log(`  截图目录：${path.relative(REPO, SHOTS_DIR)}`);
  // 清掉这个主题的旧截图，避免旧口径（运行中默认展开）的图留在目录里。
  if (fs.existsSync(SHOTS_DIR)) {
    for (const file of fs.readdirSync(SHOTS_DIR)) {
      if (file.startsWith(`${theme}-`)) fs.rmSync(path.join(SHOTS_DIR, file));
    }
  }

  // ———————————————— ① 运行中默认收起 ————————————————
  console.log("① 运行中默认收起：标题是工作量摘要，折叠内容不可见");
  await sendPrompt(client, RUN_PROMPT);
  const SUMMARY_RE = /^调用了 3 个工具 · 思考了 3 次 · 用时 \d+( 分 \d+)? 秒$/;
  const running = await WAIT_TITLE(
    client,
    "运行中标题",
    (title) => SUMMARY_RE.test(title.text ?? "") && title.expanded === "false",
  );
  assert(SUMMARY_RE.test(running.text ?? ""), `运行中标题：${running.text}`);
  assertEqual(running.attrTitle, running.text, "标题带完整的 title 属性（截断时仍可看全）");
  assertEqual(running.expanded, "false", "运行中折叠块默认收起");
  const runningText = await evaluate(`document.body.innerText`);
  assert(
    !runningText.includes("运行 查看公司") && !runningText.includes("思考完成"),
    "运行中折叠内容不可见（步骤行未展开）",
  );
  await shot(client, "running-default-collapsed");

  // ———————————————— ② 运行中点标题展开 / 收起 ————————————————
  console.log("② 运行中点标题：展开后能看到步骤行，再点收起");
  await clickAt(client, running.rect);
  const runningExpanded = await WAIT_TITLE(client, "运行中点击展开", (title) => title.expanded === "true");
  assertEqual(runningExpanded.expanded, "true", "运行中点标题能展开");
  const expandedText = await evaluate(`document.body.innerText`);
  assert(
    expandedText.includes("运行 查看公司") && expandedText.includes("运行 查看岗位"),
    "展开后能看到工具步骤行",
  );
  await shot(client, "running-expanded-by-click");
  await sleep(1200);
  const stillExpanded = await evaluate(TITLE_EXPR);
  assertEqual(stillExpanded?.expanded, "true", "流式期间用户手动展开的状态保持，不被重渲染合上");

  await clickAt(client, stillExpanded.rect);
  const runningCollapsed = await WAIT_TITLE(client, "运行中再点收起", (title) => title.expanded === "false");
  assertEqual(runningCollapsed.expanded, "false", "运行中再点标题能收起");

  // ———————————————— ③ 结束后仍然收起 + 可重新展开 ————————————————
  console.log("③ 结束后：仍然收起，保留摘要；点标题可展开");
  let ended = null;
  for (let i = 0; i < 120; i += 1) {
    const candidate = await evaluate(TITLE_EXPR);
    const bodyText = await evaluate(`document.body.innerText`);
    if (
      candidate !== null &&
      SUMMARY_RE.test(candidate.text ?? "") &&
      candidate.expanded === "false" &&
      bodyText.includes(ANSWER_TEXT)
    ) {
      ended = candidate;
      break;
    }
    await sleep(200);
  }
  if (ended === null) throw new Error("等待结束收起超时");
  assertEqual(ended.expanded, "false", "结束后折叠块收起");
  assert(SUMMARY_RE.test(ended.text ?? ""), `结束后标题：${ended.text}`);
  assert(!/已工作/.test(ended.text ?? ""), "标题不再出现「已工作」");
  const endedText = await evaluate(`document.body.innerText`);
  assert(endedText.includes(ANSWER_TEXT), "结束后正文答复可见");
  assert(!endedText.includes("运行 查看公司"), "结束后折叠内容不可见");
  await shot(client, "ended-default-collapsed");

  await clickAt(client, ended.rect);
  const reopened = await WAIT_TITLE(client, "点击展开", (title) => title.expanded === "true");
  assertEqual(reopened.expanded, "true", "结束后的折叠块点标题能重新展开");
  const contentVisible = await evaluate(`(() => {
    const message = [...document.querySelectorAll('[data-slot="message"]')].at(-1);
    return (message?.innerText ?? "").includes("运行 查看公司") || (message?.innerText ?? "").includes("运行 查看岗位");
  })()`);
  assert(contentVisible, "展开后能看到思考 / 工具行内容");
  await shot(client, "ended-expanded-by-click");

  // ———————————————— ④ 等待批准 ————————————————
  console.log("④ 等待批准：保持收起，标题显示「等待批准」，审批卡片可见");
  await sendPrompt(client, PENDING_PROMPT);
  const pending = await WAIT_TITLE(
    client,
    "等待批准标题",
    (title) => title.text === "等待批准" && title.expanded === "false",
  );
  assertEqual(pending.text, "等待批准", "等待批准时标题是「等待批准」");
  assertEqual(pending.expanded, "false", "等待批准时工作过程不自动展开");
  const approvalCard = await evaluate(`(() => {
    const text = document.body.innerText ?? "";
    const buttons = [...document.querySelectorAll("button")].map((node) => node.textContent?.trim() ?? "");
    return text.includes("等待批准") && buttons.some((label) => label.includes("批准") || label.includes("拒绝"));
  })()`);
  assert(approvalCard, "审批卡片可见（批准 / 拒绝按钮）");
  await shot(client, "pending-approval-collapsed");

  if (client.errors.length > 0) {
    throw new Error(`页面出现运行时错误：${client.errors.join(" | ")}`);
  }
  console.log("\n全部界面断言通过");
} finally {
  try {
    client?.ws.close();
  } catch {
    // ignore
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  modelServer.close();
  fs.closeSync(logStream);
  await sleep(500);
  fs.rmSync(home, { recursive: true, force: true });
}
