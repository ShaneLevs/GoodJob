/**
 * 派发活动条界面走查（一次性脚本，不入构建）。
 *
 * 用 CDP 驱动隔离实例，配一个本地假模型服务（OpenAI 兼容，流式 + 非流式都答）：
 * 主 Agent 第一步调 `subagent_dispatch`，子 Agent 跑一个工具后给结论。断言：
 * 1. 派发一返回，对话区顶部就出现活动条（不用等子任务跑完）；
 * 2. 活动条钉在消息区上方、默认收起，点开是逐任务详情（角色 / 标题 / 状态）；
 * 3. 子 Agent 调工具时活动条显示「正在读取简历」；
 * 4. 结果以回执带进对话后活动条退场，回执里能读到结论。
 * 浅色 / 深色各跑一遍：node scripts/p11-dispatch-bar-ui-smoke.mjs light
 *
 * 先 `pnpm build`。脚本自起隔离实例（`.tmp/dispatch-home-<theme>`），跑完清理。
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
  console.error("用法：node scripts/p11-dispatch-bar-ui-smoke.mjs [light|dark]");
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 场景：单任务派发（subagent_dispatch）或工作流（workflow_dispatch，两个任务）。 */
const scenario = process.argv[3] ?? "single";
if (scenario !== "single" && scenario !== "workflow") {
  console.error("用法：node scripts/p11-dispatch-bar-ui-smoke.mjs [light|dark] [single|workflow]");
  process.exit(2);
}
const isWorkflow = scenario === "workflow";

const ACTIVITY_TITLE = isWorkflow ? "简历与公司一起整理" : "登录主简历并完善";
const TASK_TITLES = isWorkflow ? ["登录主简历并完善", "调研目标公司"] : [ACTIVITY_TITLE];
const SUBAGENT_SUMMARY = "主简历已补齐六章：顶部信息表、专业技能、工作经历、项目经历、教育背景、自我评价。";
const COMPANIES_SUMMARY = "已整理 3 家公司档案：字节跳动、美团、小红书。";
const MAIN_REPLY = isWorkflow
  ? "已经拆成两个子任务派下去了，跑完我把结果带回来。"
  : "已经把简历的事派给简历子 Agent 了，跑完我把结果带回来。";
const PROMPT = "帮我登录一下主简历，并把它补完整";
const BAR_SELECTOR = '[data-slot="dispatch-bar"]';

// ———————————————— 假模型 ————————————————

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

function hasToolResult(body) {
  const messages = Array.isArray(parseBody(body).messages) ? parseBody(body).messages : [];
  return messages.some((message) => message?.role === "tool");
}

/**
 * 这次该回什么：一条工具调用，或一段正文。
 * 编排侧两条消息：「派发」→ 一句收尾答复；子 agent 侧：「读简历」→ 结论。
 */
function planResponse({ isOrchestrator, streamed, tools }) {
  if (isOrchestrator) {
    if (!streamed) {
      if (isWorkflow) {
        return {
          toolCall: {
            name: "workflow_dispatch",
            arguments: JSON.stringify({
              title: ACTIVITY_TITLE,
              tasks: [
                {
                  id: "resume",
                  agent: "resume",
                  title: TASK_TITLES[0],
                  instruction: "读取主简历，补齐六章，保持原有事实与数字不变。",
                },
                {
                  id: "companies",
                  agent: "companies",
                  title: TASK_TITLES[1],
                  instruction: "把工作区里的目标公司整理成公司档案。",
                },
              ],
            }),
          },
        };
      }
      return {
        toolCall: {
          name: "subagent_dispatch",
          arguments: JSON.stringify({
            agent: "resume",
            title: ACTIVITY_TITLE,
            instruction: "读取主简历，补齐六章，保持原有事实与数字不变。",
          }),
        },
      };
    }
    return { text: MAIN_REPLY };
  }

  // 子 agent：按它拿到的工具面认角色（resume 有 resume_read，companies 有 company_list）。
  // generate 是非流式的，响应会立刻返回；这里刻意压慢，给活动条的进度留出可观测窗口。
  const isCompanies = tools.includes("company_list");
  if (!streamed) {
    return {
      toolCall: { name: isCompanies ? "company_list" : "resume_read", arguments: "{}" },
      delayMs: 1200,
    };
  }
  return {
    text: isCompanies ? COMPANIES_SUMMARY : SUBAGENT_SUMMARY,
    delayMs: 2000,
  };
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
      id: `chatcmpl-p11-${Date.now()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: "p11-model",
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
    id: `chatcmpl-p11-${Date.now()}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "p11-model",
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

  // 结论分两段慢吐：给「执行中 / 正在读取简历」留出可观测的窗口。
  const chunks = [plan.text.slice(0, 20), plan.text.slice(20)];
  let index = 0;
  const tick = () => {
    if (index < chunks.length) {
      push({ content: chunks[index] });
      index += 1;
      setTimeout(tick, 900);
      return;
    }
    done("stop");
  };
  setTimeout(tick, 2500);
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
      const plan = planResponse({
        isOrchestrator: toolNames(raw).includes("subagent_dispatch") || toolNames(raw).includes("workflow_dispatch"),
        streamed: hasToolResult(raw),
        tools: toolNames(raw),
      });
      // 主 agent 走 stream，子 agent 走 generate（非流式）：同一个假服务两种都要答。
      // 子 agent 的响应按 plan.delayMs 压慢，否则活动条一闪而过，走查看不到进度。
      const reply = () => {
        if (parseBody(raw).stream === true) replyStream(res, plan);
        else replyJson(res, plan);
      };
      if (plan.delayMs === undefined) reply();
      else setTimeout(reply, plan.delayMs);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

// ———————————————— CDP 小工具 ————————————————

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

// ———————————————— 页面里的探针 ————————————————

/**
 * 活动条的出现 / 内容变化 / 消失用 MutationObserver 记下来：一次假模型调用只要一两秒，
 * 靠轮询会撞上一闪而过的状态。
 */
const WATCH_BAR = `(() => {
  window.__barLog = [];
  const snapshot = () => {
    const bar = document.querySelector(${JSON.stringify(BAR_SELECTOR)});
    if (bar === null) return null;
    return (bar.innerText ?? "").replace(/\\s+/g, " ").trim();
  };
  const record = () => {
    const last = window.__barLog.at(-1)?.text ?? null;
    const now = snapshot();
    if ((now ?? null) === last) return;
    window.__barLog.push({ at: Date.now(), text: now });
  };
  record();
  new MutationObserver(record).observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  return true;
})()`;

/** 活动条的几何 + 每行的文字 / 展开态。 */
const BAR_EXPR = `(() => {
  const bar = document.querySelector(${JSON.stringify(BAR_SELECTOR)});
  if (!bar) return null;
  const me = bar.getBoundingClientRect();
  return {
    rows: [...bar.children].map((row) => {
      const trigger = row.querySelector("button");
      return {
        text: (trigger?.innerText ?? row.innerText ?? "").replace(/\\s+/g, " ").trim(),
        expanded: trigger?.getAttribute("aria-expanded") ?? null,
      };
    }),
    top: Math.round(me.top),
    bottom: Math.round(me.bottom),
    height: Math.round(me.height),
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

// ———————————————— 准备隔离数据目录 ————————————————

const home = path.join(REPO, ".tmp", `dispatch-home-${theme}-${scenario}`);
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p11dispatch";
fs.mkdirSync(path.join(dataDir, "workspaces", workspaceId, "conversations"), { recursive: true });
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
      items: [{ id: workspaceId, name: "派发活动走查", createdAt: new Date().toISOString() }],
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
          id: "p11",
          name: "P11 假模型",
          protocol: "openai-chat",
          baseURL: `http://127.0.0.1:${modelPort}/v1`,
          enabled: true,
          models: [
            {
              id: "p11-model",
              name: "P11 Model",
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
const logFile = path.join(REPO, "logs", `p11-dispatch-bar-${theme}-${scenario}.log`);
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
    if (await evaluate(`document.querySelector("textarea") !== null`)) break;
    await sleep(400);
  }
  await evaluate(`(() => {
    document.documentElement.classList.toggle("dark", ${theme === "dark"});
    return true;
  })()`);
  await sleep(500);

  console.log(`派发活动条走查（theme=${theme}, scenario=${scenario}）`);

  // ———————————————— ① 派发那一刻活动条就出现 ————————————————
  console.log("① 派发一返回，顶部就出现活动条");
  await evaluate(WATCH_BAR);
  await sendPrompt(client, PROMPT);

  let appeared = null;
  for (let i = 0; i < 80; i++) {
    const log = await evaluate("window.__barLog");
    appeared = log.find((entry) => entry.text !== null) ?? null;
    if (appeared !== null) break;
    await sleep(150);
  }
  assert(appeared !== null, "活动条出现在对话区");
  assert(appeared.text.includes(ACTIVITY_TITLE), `活动条写明任务标题（${appeared.text}）`);
  if (isWorkflow) {
    // 多任务：单行里要给出「几 / 共」，让人一眼知道还剩几个。
    assert(/\d+\/\d+ 已完成/.test(appeared.text), `活动条显示任务进度（${appeared.text}）`);
  } else {
    assert(/子任务执行中|正在/.test(appeared.text), `活动条显示任务进度（${appeared.text}）`);
  }

  // ———————————————— ② 位置与展开态 ————————————————
  console.log("② 活动条钉在消息区上方，默认收起");
  let bar = null;
  for (let i = 0; i < 60; i++) {
    bar = await evaluate(BAR_EXPR);
    if (bar !== null && bar.rows.length > 0) break;
    await sleep(150);
  }
  assert(bar !== null && bar.rows.length === 1, `活动条只有一条活动（${bar?.rows.length}）`);
  assert(bar.rows[0].expanded === "false", "活动条默认收起，点开才看详情");
  assert(!bar.insideScroller, "活动条不在滚动容器里（钉在消息区上方）");
  assert(bar.height > 0, "活动条有实际高度");

  // ———————————————— ③ 点开看逐任务详情 ————————————————
  console.log("③ 点开活动条看逐任务详情");
  const opened = await evaluate(`(() => {
    const bar = document.querySelector(${JSON.stringify(BAR_SELECTOR)});
    const trigger = bar?.querySelector("button");
    if (!trigger) return false;
    trigger.click();
    return true;
  })()`);
  assert(opened, "点开活动条");

  let detail = "";
  for (let i = 0; i < 40; i++) {
    detail = await evaluate(
      `document.querySelector(${JSON.stringify(BAR_SELECTOR)})?.innerText ?? ""`,
    );
    if (detail.includes("简历") && /运行中|完成|等待/.test(detail)) break;
    await sleep(150);
  }
  const expandedBar = await evaluate(BAR_EXPR);
  assert(
    expandedBar !== null && expandedBar.rows[0].expanded === "true",
    "详情展开态已生效",
  );
  assert(detail.includes("简历"), "详情里标出子 Agent 角色");
  for (const title of TASK_TITLES) {
    assert(detail.includes(title), `详情里列出任务「${title}」`);
  }
  assert(/运行中|完成|等待/.test(detail), "详情里列出任务状态");
  if (isWorkflow) {
    assert(detail.includes("公司"), "工作流的另一个子 Agent 角色也在详情里");
  }

  // 展开着的活动条留一张图：这是「派发后就能看进度」的直接证据。
  {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(
      path.join(REPO, "logs", `p11-dispatch-bar-${theme}-${scenario}.png`),
      Buffer.from(data, "base64"),
    );
    console.log(`  截图 logs/p11-dispatch-bar-${theme}-${scenario}.png`);
  }

  // ———————————————— ④ 进度随工具调用变化 ————————————————
  console.log("④ 子 Agent 调工具时活动条显示正在做什么");
  // 单任务：子 agent 读简历 →「正在读取简历」；工作流：resume 与 companies 并行，
  // 进度取正在跑的那个任务的工具（「正在读取简历」或「正在查看公司」）。
  const wantedProgress = isWorkflow ? /正在(读取简历|查看公司)/ : /正在读取简历/;
  let progressText = "";
  for (let i = 0; i < 80; i++) {
    const log = await evaluate("window.__barLog");
    const hit = log.find((entry) => wantedProgress.test(entry.text ?? ""));
    if (hit !== undefined) {
      progressText = hit.text;
      break;
    }
    await sleep(200);
  }
  assert(
    wantedProgress.test(progressText),
    `活动条显示出子 Agent 正在做什么（${progressText || "没有进展记录"}）`,
  );

  // ———————————————— ⑤ 回执带进对话后活动条退场 ————————————————
  console.log("⑤ 结果带回对话后活动条退场");
  let body = "";
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    body = await evaluate("document.body.innerText");
    if (body.includes(MAIN_REPLY)) break;
    await sleep(500);
  }
  assert(body.includes(MAIN_REPLY), "主 Agent 的收尾答复出现在对话里");

  let gone = false;
  for (let i = 0; i < 80; i++) {
    gone =
      (await evaluate(`document.querySelector(${JSON.stringify(BAR_SELECTOR)}) === null`)) === true;
    if (gone) break;
    await sleep(300);
  }
  assert(gone, "回执带进对话后活动条退场");

  // 回执落在对话里的两条路：这一轮已经结束 → 回执卡；这一轮还在跑 → steering 行
  // （折在「工作过程」里）。两种形态都带任务标题。用 textContent 而不是 innerText：
  // 消息行带 content-visibility:auto，屏幕外的那条不进 innerText。
  const RECEIPT_EXPR = `(() => {
    const wanted = ${JSON.stringify(ACTIVITY_TITLE.replace(/\s+/g, ""))};
    const hit = [...document.querySelectorAll("button")].find((node) => {
      const text = (node.textContent ?? "").replace(/\\s+/g, "");
      return text.includes(wanted) && (text.includes("个子任务") || text.includes("子任务回执"));
    });
    return hit === undefined ? null : hit.textContent.replace(/\\s+/g, " ").trim();
  })()`;
  let receipt = null;
  for (let i = 0; i < 60; i++) {
    receipt = await evaluate(RECEIPT_EXPR);
    if (receipt !== null) break;
    await sleep(300);
  }
  assert(receipt !== null, "子 Agent 的结果以回执带进对话");

  // 等这一轮收尾（不再「生成中」），再展开 steering 行读回执正文：回执正文里带着
  // 子 Agent 的交付摘要（`inboxItemText` 统管）。
  for (let i = 0; i < 80; i++) {
    const streaming = await evaluate(
      `[...document.querySelectorAll('[data-slot="message-meta"]')].some((node) => (node.innerText ?? "").includes("生成中"))`,
    );
    if (streaming !== true) break;
    await sleep(400);
  }

  const openReceipt = () =>
    evaluate(`(() => {
      const wanted = ${JSON.stringify(ACTIVITY_TITLE.replace(/\s+/g, ""))};
      const hit = [...document.querySelectorAll("button")].find((node) => {
        const text = (node.textContent ?? "").replace(/\\s+/g, "");
        return text.includes(wanted) && (text.includes("个子任务") || text.includes("子任务回执"));
      });
      if (hit === undefined) return "missing";
      if (hit.getAttribute("aria-expanded") === "true") return "open";
      hit.click();
      return "clicked";
    })()`);

  // 回执行在「工作过程」里：先把工作过程展开，再点回执。
  // 工作过程标题现在是工作量摘要（调用了 N 个工具 · 思考了 N 次 · 用时 …），
  // 无工具 / 思考时退回「工作过程」；兼容旧文案「已工作」。
  await evaluate(`(() => {
    const titles = [...document.querySelectorAll('[data-slot="trace-collapsible-trigger"] [data-slot="trace-title"]')];
    const title = titles.find((node) => {
      const text = (node.textContent ?? "").replace(/\\s+/g, "");
      return /^(调用了\\d+个工具|思考了\\d+次|工作过程|已工作)/.test(text);
    });
    const hit = title?.closest("button") ?? null;
    if (hit !== null && hit.getAttribute("aria-expanded") === "false") hit.click();
    return hit !== null;
  })()`);
  await sleep(500);

  let receiptState = "missing";
  for (let i = 0; i < 30; i++) {
    receiptState = await openReceipt();
    if (receiptState === "open") break;
    await sleep(300);
  }
  assert(receiptState === "open", `回执可展开（${receiptState}）`);
  await sleep(600);
  const fullText = await evaluate("document.body.textContent ?? ''");
  const wantedSummaries = isWorkflow
    ? [SUBAGENT_SUMMARY, COMPANIES_SUMMARY]
    : [SUBAGENT_SUMMARY];
  for (const summary of wantedSummaries) {
    const prefix = summary.slice(0, 12).replace(/\s+/g, "");
    assert(fullText.replace(/\s+/g, "").includes(prefix), `回执里能读到结论「${summary.slice(0, 12)}」`);
  }

  // 活动条走完了「在 → 进度变化 → 不在」三段，不是从头到尾没出现过。
  const timeline = await evaluate("window.__barLog");
  console.log(
    `  活动条轨迹：${JSON.stringify(timeline.map((entry) => entry.text?.slice(0, 30) ?? null))}`,
  );
  assert(timeline.length >= 3, "活动条生命周期至少有「出现 / 变化 / 退场」三段");
  assert(
    timeline.some((entry) => entry.text === null),
    "活动条确实退场了（记录里出现过「没有活动条」）",
  );

  console.log(`\n全部通过（${theme}）`);
} finally {
  client?.ws.close();
  // 假模型服务与 Electron 都是本脚本起的：收尾时一并停掉，否则 Node 会一直等句柄。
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
  // Electron 的 detached 子进程组已在上面收掉；这里给事件循环一个明确的出口。
  setTimeout(() => process.exit(0), 100).unref();
}
