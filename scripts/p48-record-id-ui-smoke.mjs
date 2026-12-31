/**
 * P48 对话里的记录 ID 可点击跳转走查（Electron + CDP + 本地假模型）。
 *
 * 用 CDP 驱动隔离实例，假模型回复里带多类实体 ID（语料卡片 ci_、模拟面试 iv_、
 * 待办 todo_、岗位 job_、公司 co_），验证：
 * 1. 回复正文里的 ID 渲染成可点击按钮（data-slot="record-link"），代码块 / 行内代码里的 ID 不变；
 * 2. 点语料卡片 ID → 切到面试语料库并打开该卡片详情弹窗；
 * 3. 点模拟面试 ID → 切到模拟面试页并选中该场面试；
 * 4. 点待办 ID → 切到待办页并打开该待办编辑浮窗；
 * 5. 点岗位 ID → 切回主 Agent 并在右栏打开该岗位面板；
 * 6. 浅色 / 深色截图（.tmp/p48-record-id-ui-shots/）。
 *
 * 用法（先 `pnpm build`）：node scripts/p48-record-id-ui-smoke.mjs light|dark
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";

import { markOnboardingDone } from "./lib/test-home.mjs";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const theme = process.argv[2] === "dark" ? "dark" : "light";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let passed = 0;
const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  passed += 1;
  console.log(`  ✓ ${message}`);
};

const JOB_ID = "job_aaaaaaaa0101";
const COMPANY_ID = "co_aaaaaaaa0102";
const CORPUS_ID = "ci_aaaaaaaa0103";
const INTERVIEW_ID = "iv_aaaaaaaa0104";
const TODO_ID = "todo_aaaaaaaa0105";

const ANSWER = [
  "整理好了，相关记录如下：",
  "",
  `- 语料卡片：${CORPUS_ID}`,
  `- 模拟面试：${INTERVIEW_ID}`,
  `- 待办事项：${TODO_ID}`,
  `- 岗位：${JOB_ID}`,
  `- 公司：${COMPANY_ID}`,
  "",
  "模型常把 ID 写在行内代码里（`ci_aaaaaaaa0103`），这种也要能点；",
  "但代码块里夹在语句中的 ID 不应变成链接：",
  "",
  "```",
  "const id = 'todo_aaaaaaaa0105';",
  "```",
].join("\n");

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
      let body = {};
      try {
        body = JSON.parse(raw);
      } catch {}
      const prompt = lastUserText(body);
      const content = prompt.includes("记录 ID 走查") ? ANSWER : "好的。";
      if (body.stream === true) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        const base = {
          id: `chatcmpl-p48-${Date.now()}`,
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: "p48-model",
        };
        res.write(
          `data: ${JSON.stringify({
            ...base,
            choices: [{ index: 0, delta: { content }, finish_reason: null }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            ...base,
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
          })}\n\n`,
        );
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          id: `chatcmpl-p48-${Date.now()}`,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: "p48-model",
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        }),
      );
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
  for (let i = 0; i < 120; i += 1) {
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
    if (result.exceptionDetails !== undefined) {
      throw new Error(
        `eval failed: ${JSON.stringify(result.exceptionDetails).slice(0, 600)}\n${expression.slice(0, 300)}`,
      );
    }
    return result.result.value;
  }
  return { send, evaluate, errors, ws };
}

const home = path.join(REPO, ".tmp", "p48-record-id-home");
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p48recordid";
const workspaceDir = path.join(dataDir, "workspaces", workspaceId);
fs.mkdirSync(path.join(workspaceDir, "jobs"), { recursive: true });
fs.mkdirSync(path.join(workspaceDir, "companies"), { recursive: true });
fs.mkdirSync(path.join(workspaceDir, "interviews"), { recursive: true });
fs.mkdirSync(path.join(dataDir, "cache"), { recursive: true });
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });
const writeJson = (file, value) =>
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });

writeJson(path.join(dataDir, "workspaces.json"), {
  version: 1,
  currentId: workspaceId,
  items: [{ id: workspaceId, name: "记录 ID 走查", createdAt: new Date().toISOString() }],
});
writeJson(path.join(dataDir, "preferences.json"), {
  version: 1,
  appearance: {
    themeMode: theme,
    colorTheme: "neutral",
    fontSize: 13,
    markdownPreviewDark: false,
    closeToTray: true,
  },
  markdown: { themeId: "mint" },
  updates: { autoCheck: false, prerelease: false },
  onboarding: { version: 1, completed: true, completedAt: new Date().toISOString() },
});
markOnboardingDone(dataDir);

const nowIso = new Date().toISOString();
writeJson(path.join(workspaceDir, "companies", `${COMPANY_ID}.json`), {
  id: COMPANY_ID,
  name: "记录跳转测试公司",
  industry: "互联网",
  scale: "100-499 人",
  city: "杭州",
  website: "",
  source: "招聘平台",
  registration: {},
  links: { boss: "", wenshu: "" },
  legal: { checkedAt: null, laborDisputeCount: null, summary: "" },
  research: "",
  researchedAt: null,
  createdAt: nowIso,
  updatedAt: nowIso,
});
writeJson(path.join(workspaceDir, "jobs", `${JOB_ID}.json`), {
  id: JOB_ID,
  companyId: COMPANY_ID,
  title: "记录跳转测试岗位",
  jd: "## 职责\n- 测试",
  url: "",
  salaryBand: "30-50k",
  baseLocation: "杭州",
  locationDetail: "",
  mapUrl: "",
  sourcePlatform: "",
  sourceJobId: "",
  hrActive: "",
  matchReport: null,
  prefilterSkip: null,
  greeting: null,
  selfIntro: null,
  timeline: [],
  offer: null,
  note: "",
  starred: false,
  createdAt: nowIso,
  updatedAt: nowIso,
});
writeJson(path.join(workspaceDir, "interviews", `${INTERVIEW_ID}.json`), {
  id: INTERVIEW_ID,
  jobId: JOB_ID,
  resumeRef: "main/resume.md",
  config: { mode: "text", focus: "" },
  rounds: [],
  review: null,
  reviewStatus: "idle",
  reviewError: null,
  status: "finished",
  createdAt: nowIso,
  finishedAt: nowIso,
});
writeJson(path.join(workspaceDir, "corpus.json"), {
  version: 1,
  items: [
    {
      id: CORPUS_ID,
      question: "记录跳转测试问题",
      answer: "记录跳转测试回答",
      tags: [],
      source: "manual",
      sourceInterviewId: null,
      sourceJobId: null,
      suggestion: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ],
  importedInterviews: {},
});
writeJson(path.join(workspaceDir, "todos.json"), {
  version: 1,
  items: [
    {
      id: TODO_ID,
      title: "记录跳转测试待办",
      priority: 2,
      status: "open",
      note: "测试备注",
      startAt: nowIso,
      endAt: new Date(Date.now() + 3600_000).toISOString(),
      remindBeforeMinutes: 30,
      actions: [],
      jobId: null,
      source: "manual",
      remindedAdvanceAt: null,
      remindedStartAt: null,
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  ],
});

const { server: modelServer, port: modelPort } = await startModelServer();
writeJson(path.join(dataDir, "models.json"), {
  version: 1,
  defaultModel: { providerId: "p48", modelId: "p48-model" },
  providers: [
    {
      id: "p48",
      name: "P48 假模型",
      protocol: "openai-chat",
      baseURL: `http://127.0.0.1:${modelPort}/v1`,
      enabled: true,
      models: [
        {
          id: "p48-model",
          name: "P48 Model",
          enabled: true,
          contextWindow: 200000,
          maxOutputTokens: 64000,
        },
      ],
      apiKeyEncrypted: null,
    },
  ],
});

const shotsDir = path.join(REPO, ".tmp", "p48-record-id-ui-shots");
fs.mkdirSync(shotsDir, { recursive: true });
const port = await freePort();
const logFile = path.join(REPO, "logs", `p48-record-id-${theme}.log`);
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
    if ((await evaluate(`document.querySelector("textarea") !== null`)) === true) break;
    await sleep(400);
  }
  const shot = async (name) => {
    await sleep(350);
    const data = await send("Page.captureScreenshot", { format: "png" });
    const file = path.join(shotsDir, `${theme}-${name}.png`);
    fs.writeFileSync(file, Buffer.from(data.data, "base64"));
    console.log(`  截图 ${path.relative(REPO, file)}`);
  };
  const tap = (selector) => evaluate(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node) return false;
    node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true }));
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    node.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, isPrimary: true }));
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    node.click();
    return true;
  })()`);
  const waitFor = async (expr, timeout, label) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (await evaluate(expr)) return;
      await sleep(150);
    }
    throw new Error(`等待超时：${label}`);
  };

  // 发送触发消息。
  await evaluate(`(() => {
    const textarea = document.querySelector("textarea");
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(textarea, "记录 ID 走查");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  })()`);
  await sleep(200);
  await tap('button[aria-label="发送"]');
  await waitFor(
    `[...document.querySelectorAll('[data-slot="message"]')].some((node) => node.innerText.includes("整理好了，相关记录如下"))`,
    30_000,
    "助手回复出现",
  );

  // 1. 记录 ID 渲染成可点击按钮，代码里的不变。
  const linkInfo = await evaluate(`(() => {
    const links = [...document.querySelectorAll('[data-slot="record-link"]')].map((node) => ({
      id: node.getAttribute("data-record-id"),
      kind: node.getAttribute("data-record-kind"),
      text: node.textContent,
      hasCodeChild: node.querySelector("code") !== null,
    }));
    return { links };
  })()`);
  assert(
    linkInfo.links.filter((item) => !item.hasCodeChild).length === 5 &&
      linkInfo.links.some((item) => item.kind === "corpus" && item.id === CORPUS_ID) &&
      linkInfo.links.some((item) => item.kind === "interview" && item.id === INTERVIEW_ID) &&
      linkInfo.links.some((item) => item.kind === "todo" && item.id === TODO_ID) &&
      linkInfo.links.some((item) => item.kind === "job" && item.id === JOB_ID) &&
      linkInfo.links.some((item) => item.kind === "company" && item.id === COMPANY_ID),
    "回复正文里的 5 类 ID 都渲染成可点击的记录链接",
  );
  assert(
    linkInfo.links.some((item) => item.hasCodeChild && item.id === CORPUS_ID),
    "整段就是 ID 的行内代码也能点击",
  );
  const codeTexts = await evaluate(
    `[...document.querySelectorAll('[data-slot="message"] pre code')].map((node) => node.textContent)`,
  );
  assert(
    codeTexts.some((text) => text.includes("todo_aaaaaaaa0105")) &&
      (await evaluate(`document.querySelector('pre [data-slot="record-link"]') === null`)),
    "代码块里夹在语句中的 ID 保持纯文本、没有变成链接",
  );
  await shot("chat-links");

  // 2. 点语料卡片 ID → 语料库页并打开详情弹窗。
  assert(
    await tap(`[data-slot="record-link"][data-record-id="${CORPUS_ID}"]`),
    "点击语料卡片 ID",
  );
  await waitFor(
    `[...document.querySelectorAll('[role="dialog"]')].some((node) => (node.textContent ?? "").includes("问答详情"))`,
    8000,
    "跳到语料库并打开问答详情弹窗",
  );
  const corpusDialog = await evaluate(
    `[...document.querySelectorAll('[role="dialog"]')].find((node) => (node.textContent ?? "").includes("问答详情"))?.innerText ?? ""`,
  );
  assert(corpusDialog.includes("记录跳转测试问题"), "语料详情弹窗定位到对应卡片");
  await shot("corpus-detail");
  await evaluate(`(() => {
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find((node) => (node.textContent ?? "").includes("问答详情"));
    dialog?.querySelector('[data-slot="dialog-close"]')?.click();
    return true;
  })()`);
  await waitFor(`!document.querySelector('[role="dialog"]')`, 4000, "关闭语料详情弹窗");

  // 3. 回主 Agent 再点模拟面试 ID → 面试页选中该场面试。
  assert(
    await tap(`aside nav button`),
    "回主 Agent 页",
  );
  await sleep(300);
  // 消息可能被切走时还在，点记录链接前确认它在。
  await waitFor(
    `document.querySelector('[data-slot="record-link"][data-record-id="${INTERVIEW_ID}"]') !== null`,
    6000,
    "回到主 Agent 后消息里的记录链接仍在",
  );
  assert(
    await tap(`[data-slot="record-link"][data-record-id="${INTERVIEW_ID}"]`),
    "点击模拟面试 ID",
  );
  await waitFor(
    `(() => {
      const active = document.querySelector('[aria-hidden="false"]');
      return (document.body.innerText ?? "").includes("模拟面试") &&
        [...document.querySelectorAll('button[aria-current="true"]')].length > 0;
    })()`,
    8000,
    "跳到模拟面试页并选中该场面试",
  );
  const interviewSelected = await evaluate(`(() => {
    const active = [...document.querySelectorAll("button[aria-current='true']")].some((node) => (node.innerText ?? "").includes("记录跳转测试岗位"));
    return active;
  })()`);
  assert(interviewSelected, "面试列表选中了对应的那场面试");

  // 4. 回主 Agent 再点待办 ID → 待办页并打开编辑浮窗。
  await evaluate(`(() => { document.querySelector('aside nav button')?.click(); return true; })()`);
  await sleep(300);
  await waitFor(
    `document.querySelector('[data-slot="record-link"][data-record-id="${TODO_ID}"]') !== null`,
    6000,
    "回主 Agent 后待办记录链接仍在",
  );
  assert(
    await tap(`[data-slot="record-link"][data-record-id="${TODO_ID}"]`),
    "点击待办 ID",
  );
  await waitFor(
    `[...document.querySelectorAll('[role="dialog"]')].some((node) => (node.textContent ?? "").includes("编辑待办"))`,
    8000,
    "跳到待办页并打开编辑浮窗",
  );
  const todoDialog = await evaluate(`(() => {
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find((node) => (node.textContent ?? "").includes("编辑待办"));
    return dialog?.querySelector("#todo-title")?.value ?? "";
  })()`);
  assert(todoDialog === "记录跳转测试待办", "待办浮窗定位到对应待办");
  await shot("todo-editor");
  await evaluate(`(() => {
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find((node) => (node.textContent ?? "").includes("编辑待办"));
    dialog?.querySelector('[data-slot="dialog-close"]')?.click();
    return true;
  })()`);
  await sleep(300);

  // 5. 回主 Agent 再点岗位 ID → 右栏打开该岗位面板。
  await evaluate(`(() => { document.querySelector('aside nav button')?.click(); return true; })()`);
  await sleep(300);
  await waitFor(
    `document.querySelector('[data-slot="record-link"][data-record-id="${JOB_ID}"]') !== null`,
    6000,
    "回主 Agent 后岗位记录链接仍在",
  );
  assert(
    await tap(`[data-slot="record-link"][data-record-id="${JOB_ID}"]`),
    "点击岗位 ID",
  );
  await waitFor(
    `(() => {
      const panel = document.querySelector('section[aria-label="数据面板"]');
      return panel !== null && (panel.innerText ?? "").includes("记录跳转测试岗位");
    })()`,
    8000,
    "右栏打开对应岗位面板",
  );
  assert(true, "右栏定位到对应岗位");
  await shot("job-panel");

  if (client.errors.length > 0) {
    throw new Error(`页面出现运行时错误：${client.errors.join(" | ")}`);
  }
  console.log(`\np48-record-id-ui-smoke(${theme}): ok（${passed} 项检查）`);
} finally {
  try {
    client?.ws.close();
  } catch {}
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {}
  }
  modelServer.closeAllConnections?.();
  modelServer.close();
  fs.closeSync(logStream);
  setTimeout(() => process.exit(0), 100).unref();
}
