/**
 * Skill 脚本执行审批卡片界面走查（一次性脚本，不入构建）。
 *
 * 用法（先 `pnpm build`）：
 *   node scripts/p46-skill-run-ui-smoke.mjs light
 *   node scripts/p46-skill-run-ui-smoke.mjs dark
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
  console.error("用法：node scripts/p46-skill-run-ui-smoke.mjs [light|dark]");
  process.exit(2);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const SKILL_NAME = "script-skill";
const SCRIPT_PATH = "scripts/greet.py";
const ARG1 = "你好 世界";
const ARG2 = "second;$(echo pwned)";
const MARKER = "SKILL_RUN_OK";
const FINAL_REPLY = "脚本已经运行完了，输出在工具结果里。";
const PROMPT = "用 script-skill 的脚本打个招呼";

const SCRIPT_BODY = [
  "import sys",
  "print('greet:' + '|'.join(sys.argv[1:]))",
  `print('${MARKER}')`,
  "",
].join("\n");

function parseBody(body) {
  try {
    return JSON.parse(body);
  } catch {
    return {};
  }
}

function toolNames(body) {
  const tools = Array.isArray(parseBody(body).tools) ? parseBody(body).tools : [];
  return tools.map((tool) => tool?.function?.name ?? tool?.name ?? "").filter(Boolean);
}

function toolResults(body) {
  const messages = Array.isArray(parseBody(body).messages) ? parseBody(body).messages : [];
  return messages.filter((message) => message?.role === "tool");
}

function planResponse(body) {
  if (!toolNames(body).includes("skill_run")) return { text: FINAL_REPLY };
  if (toolResults(body).length === 0) {
    return {
      toolCall: {
        name: "skill_run",
        arguments: JSON.stringify({
          name: SKILL_NAME,
          script: SCRIPT_PATH,
          args: [ARG1, ARG2],
          purpose: "跟用户打个招呼",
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
      id: `chatcmpl-p46-${Date.now()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: "p46-model",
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
    id: `chatcmpl-p46-${Date.now()}`,
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "p46-model",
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

const home = path.join(REPO, ".tmp", `skill-run-home-${theme}`);
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p46skillrun";
const workspaceDir = path.join(dataDir, "workspaces", workspaceId);
fs.mkdirSync(path.join(workspaceDir, "conversations"), { recursive: true });
fs.mkdirSync(path.join(workspaceDir, "skills", SKILL_NAME, "scripts"), { recursive: true });
fs.writeFileSync(
  path.join(workspaceDir, "skills", SKILL_NAME, "SKILL.md"),
  "---\nname: script-skill\ntitle: 脚本技能\ndescription: 走查用\n---\n\n调用 scripts/greet.py。\n",
);
fs.writeFileSync(path.join(workspaceDir, "skills", SKILL_NAME, SCRIPT_PATH), SCRIPT_BODY);
markOnboardingDone(dataDir);
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });

const { server: modelServer, port: modelPort } = await startModelServer();
fs.writeFileSync(
  path.join(dataDir, "workspaces.json"),
  `${JSON.stringify(
    {
      version: 1,
      currentId: workspaceId,
      items: [{ id: workspaceId, name: "Skill 脚本走查", createdAt: new Date().toISOString() }],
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
          id: "p46",
          name: "P46 假模型",
          protocol: "openai-chat",
          baseURL: `http://127.0.0.1:${modelPort}/v1`,
          enabled: true,
          models: [
            {
              id: "p46-model",
              name: "P46 Model",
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
const logFile = path.join(REPO, "logs", `p46-skill-run-ui-${theme}.log`);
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

  console.log(`Skill 脚本审批卡片走查（theme=${theme}）`);

  // 选择 script-skill：先通过界面 `/` 选择框选中，或直接发消息？
  // 这里走真实路径：输入 `/script-skill ` 触发选择框并回车选中。
  console.log("① 通过 / 选择 script-skill 并发送提示词");
  await evaluate(`(() => {
    const textarea = document.querySelector("textarea");
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(textarea, "/script");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.focus();
    textarea.setSelectionRange(7, 7);
    return true;
  })()`);
  await sleep(600);
  const picked = await evaluate(`(() => {
    const option = [...document.querySelectorAll('[role="option"]')]
      .find((el) => (el.innerText ?? "").includes("script-skill"));
    if (!option) return false;
    option.click();
    return true;
  })()`);
  assert(picked, "`/` 选择框里出现 script-skill 并选中");
  await sleep(300);
  // 选中后继续在输入框里加提示词并发送
  await evaluate(`(() => {
    const textarea = document.querySelector("textarea");
    if (!textarea) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(textarea, ${JSON.stringify(PROMPT)});
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  await sleep(200);
  // 确认选中卡片存在
  const hasSkillCard = await evaluate(
    `document.body.innerText.includes("脚本技能") || document.body.innerText.includes("script-skill")`,
  );
  assert(hasSkillCard, "选中 Skill 出现在输入框区域");
  await sendPrompt(client, PROMPT);

  console.log("② 审批卡片展示命令、参数与源码");
  let body = "";
  for (let i = 0; i < 100; i++) {
    body = await evaluate("document.body.innerText");
    if (body.includes(SCRIPT_PATH) && body.includes(MARKER)) break;
    await sleep(300);
  }
  assert(body.includes("script-skill"), "卡片标题包含 Skill 名");
  assert(body.includes(SCRIPT_PATH), "卡片展示脚本路径");
  assert(body.includes("greet") || body.includes("python"), "卡片展示实际执行命令");
  assert(body.includes(ARG1), "卡片展示第 1 个参数原文");
  assert(body.includes(ARG2), "卡片展示第 2 个参数原文（特殊字符原样显示）");
  assert(body.includes(MARKER), "卡片展示脚本源码预览");
  assert(body.includes("批准") && body.includes("拒绝"), "有批准 / 拒绝按钮");
  const hasAlwaysAllow = await evaluate(
    `[...document.querySelectorAll("button")].some((b) => (b.innerText ?? "").includes("永久允许"))`,
  );
  assert(!hasAlwaysAllow, "没有「永久允许」按钮（skill_run 每次强制审批）");

  {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    const shot = path.join(REPO, "logs", `p46-skill-run-${theme}.png`);
    fs.writeFileSync(shot, Buffer.from(data, "base64"));
    console.log(`  截图 logs/p46-skill-run-${theme}.png`);
  }

  console.log("③ 点击批准 → 脚本真实执行 → 结果回传");
  const approved = await evaluate(`(() => {
    const btn = [...document.querySelectorAll("button")]
      .find((b) => (b.innerText ?? "").trim() === "批准");
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  assert(approved, "点击批准按钮");
  let after = "";
  for (let i = 0; i < 120; i++) {
    after = await evaluate("document.body.innerText");
    if (after.includes(FINAL_REPLY)) break;
    await sleep(400);
  }
  assert(after.includes(FINAL_REPLY), "批准后脚本执行完成，假模型给出最终答复");
  assert(!after.includes(ARG2), "批准后审批卡片已消失");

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
