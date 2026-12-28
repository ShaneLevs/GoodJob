/**
 * P32 面试语料库隔离 UI 走查（Electron + CDP + 本地假模型，不连真实模型、不碰真实数据目录）。
 * 用法：pnpm build && node scripts/p32-corpus-ui-smoke.mjs
 *
 * 覆盖：左栏菜单进入语料库 → 空态（浅/深）→ 新增校验 / 保存 / 编辑 / 取消 / 删除确认 →
 * 本地种子 65 条单列一行一条列表、首批 20、滚动分批 20 / 20 / 5 与「没有更多了」→
 * 条目优化弹窗填写方向 / 要求并进入提示词、运行中禁用、另条并行、建议到达待确认、失败人话报错不改旧稿 →
 * 弹窗原文只读 / 建议可编辑 / 覆盖取消丢弃 / 二次编辑覆盖 →
 * 已结束面试页「整理到面试语料库」运行态、完成「已整理 N 题」、语料库出现带来源的条目。
 * 浅色 / 深色截图：.tmp/p32-corpus-ui-shots/；运行日志：logs/p32-corpus-ui-smoke.log。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";

import { markOnboardingDone } from "./lib/test-home.mjs";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let passed = 0;
const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  passed += 1;
  console.log(`  ✓ ${message}`);
};

function promptText(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role !== "user") continue;
    const content = messages[i].content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
        .join("\n");
    }
  }
  return "";
}
function kindOf(prompt) {
  if (prompt.includes("你是面试语料整理助手")) return "import";
  if (prompt.includes("你是面试回答优化助手")) return "optimize";
  return "unknown";
}

/** 本地假模型：按测试步骤挂起请求，由 release / releaseFail 手动放行。 */
function startModelServer() {
  const pending = [];
  const requests = [];
  const prompts = [];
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
      const prompt = promptText(body);
      const kind = kindOf(prompt);
      requests.push(kind);
      prompts.push(prompt);
      pending.push({ kind, res });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        server,
        port: typeof address === "object" && address !== null ? address.port : 0,
        pending,
        requests,
        prompts,
        pendingCount: (kind) => pending.filter((entry) => entry.kind === kind).length,
        release: (kind, content) => {
          const index = pending.findIndex((entry) => entry.kind === kind);
          if (index < 0) return false;
          const [entry] = pending.splice(index, 1);
          if (entry.res.writableEnded || entry.res.destroyed) return true;
          entry.res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
          entry.res.end(
            JSON.stringify({
              id: `chatcmpl-p32ui-${Date.now()}`,
              object: "chat.completion",
              created: Math.floor(Date.now() / 1000),
              model: "p32-corpus-ui-model",
              choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
              usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 },
            }),
          );
          return true;
        },
        releaseFail: (kind) => {
          const index = pending.findIndex((entry) => entry.kind === kind);
          if (index < 0) return false;
          const [entry] = pending.splice(index, 1);
          if (entry.res.writableEnded || entry.res.destroyed) return true;
          entry.res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
          entry.res.end(
            JSON.stringify({ error: { message: "模拟模型调用失败", type: "invalid_request_error" } }),
          );
          return true;
        },
      });
    });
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

const modelServer = await startModelServer();
const home = path.join(REPO, ".tmp", "p32-corpus-ui-home");
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p32corpusui";
const workspaceDir = path.join(dataDir, "workspaces", workspaceId);
fs.mkdirSync(path.join(workspaceDir, "jobs"), { recursive: true });
fs.mkdirSync(path.join(workspaceDir, "interviews"), { recursive: true });
fs.mkdirSync(path.join(dataDir, "cache"), { recursive: true });
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });
fs.writeFileSync(
  path.join(dataDir, "workspaces.json"),
  `${JSON.stringify(
    {
      version: 1,
      currentId: workspaceId,
      items: [{ id: workspaceId, name: "语料库走查", createdAt: new Date().toISOString() }],
    },
    null,
    2,
  )}\n`,
  { mode: 0o600 },
);
const writeJson = (file, value) =>
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });

const JOB_ID = "job_aaaaaaaa0101";
const JOB_TITLE = "高级前端工程师（语料走查）";
const INTERVIEW_ID = "iv_a1b2c3d4e5f6";
writeJson(path.join(workspaceDir, "jobs", `${JOB_ID}.json`), {
  id: JOB_ID,
  companyId: null,
  title: JOB_TITLE,
  jd: "负责支付平台前端性能优化与架构，React + TypeScript。",
  url: "",
  salaryBand: "",
  baseLocation: "",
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
  createdAt: "2026-12-16T08:00:00.000Z",
  updatedAt: "2026-12-16T08:00:00.000Z",
});
writeJson(path.join(workspaceDir, "interviews", `${INTERVIEW_ID}.json`), {
  id: INTERVIEW_ID,
  jobId: JOB_ID,
  resumeRef: "main/resume.md",
  config: { mode: "text", focus: "" },
  rounds: [
    {
      no: 1,
      question: "请介绍一个你主导的性能优化项目。",
      followUps: ["首屏指标是怎么测的？"],
      answer: "主问题摘要：搜索首屏从 2 秒降到 800 毫秒。",
    },
  ],
  review: null,
  reviewStatus: "idle",
  reviewError: null,
  status: "finished",
  createdAt: "2026-12-16T09:00:00.000Z",
  finishedAt: "2026-12-16T09:12:00.000Z",
});
markOnboardingDone(dataDir);

const shotsDir = path.join(REPO, ".tmp", "p32-corpus-ui-shots");
fs.rmSync(shotsDir, { recursive: true, force: true });
fs.mkdirSync(shotsDir, { recursive: true });

const port = await freePort();
const logFile = path.join(REPO, "logs", "p32-corpus-ui-smoke.log");
const logStream = fs.openSync(logFile, "w");
const env = {
  ...process.env,
  GOODJOB_HOME: home,
  GOODJOB_DATA_DIR: dataDir,
  GOODJOB_EGO_BROWSER: "/nonexistent",
};
delete env.ELECTRON_RUN_AS_NODE;
let child = null;
child = spawn(path.join(REPO, "node_modules", ".bin", "electron"), [".", `--remote-debugging-port=${port}`], {
  cwd: REPO,
  env,
  detached: true,
  stdio: ["ignore", logStream, logStream],
});
child.unref();

const TAP_SETUP = `(() => {
  window.__tap = (el) => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    el.click();
  };
  window.__visible = (el) => {
    if (!el) return false;
    const rect = el.getClientRects?.();
    if (!rect || rect.length === 0) return false;
    const box = el.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return false;
    let node = el;
    while (node && node !== document.body) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
      node = node.parentElement;
    }
    return true;
  };
  window.__activeModule = () =>
    [...document.querySelectorAll("main > div")].find((node) => !node.classList.contains("invisible")) ?? null;
  window.__activeText = () => window.__activeModule()?.innerText ?? "";
  window.__openSidebar = (label) => {
    const buttons = [...document.querySelectorAll("aside nav button, nav button, aside button")].filter(window.__visible);
    const hit = buttons.find((node) => (node.textContent ?? "").trim().includes(label));
    if (!hit) return false;
    window.__tap(hit);
    return true;
  };
  window.__activeButtons = () =>
    [...(window.__activeModule()?.querySelectorAll("button") ?? [])].filter(window.__visible);
  window.__activeButton = (label) =>
    window.__activeButtons().find((node) => (node.textContent ?? "").trim() === label) ?? null;
  window.__clickActive = (label) => {
    const hit = window.__activeButton(label);
    if (!hit) return false;
    window.__tap(hit);
    return true;
  };
  window.__cards = () => {
    const root = window.__activeModule();
    return root === null ? [] : [...root.querySelectorAll('article[data-testid^="corpus-card-"]')].filter(window.__visible);
  };
  window.__cardByQuestion = (question) =>
    window.__cards().find((node) => (node.querySelector("h2")?.textContent ?? "").includes(question)) ?? null;
  window.__cardInfo = (question) => {
    const card = window.__cardByQuestion(question);
    if (!card) return null;
    const box = card.getBoundingClientRect();
    const buttons = [...card.querySelectorAll("button")].map((node) => ({
      text: (node.textContent ?? "").trim(),
      disabled: node.disabled === true,
      title: node.getAttribute("title") ?? "",
      visible: window.__visible(node),
    }));
    return {
      id: card.getAttribute("data-testid") ?? "",
      text: card.innerText ?? "",
      question: card.querySelector("h2")?.textContent ?? "",
      buttons,
      box: { left: box.left, top: box.top, width: box.width, height: box.height },
      suggestion: card.querySelector('[data-testid="corpus-suggestion-banner"]') !== null,
      alert: card.querySelector('[role="alert"]')?.textContent ?? null,
    };
  };
  window.__clickCardButton = (question, label) => {
    const card = window.__cardByQuestion(question);
    if (!card) return false;
    const hit = [...card.querySelectorAll("button")].find(
      (node) => window.__visible(node) && (node.textContent ?? "").trim() === label,
    );
    if (!hit) return false;
    window.__tap(hit);
    return true;
  };
  window.__dialog = (role = "dialog") => {
    const nodes = [...document.querySelectorAll('[role="' + role + '"]')].filter(window.__visible);
    return nodes[nodes.length - 1] ?? null;
  };
  window.__dialogButton = (label, role = "dialog") => {
    const dialog = window.__dialog(role);
    if (!dialog) return false;
    const hit = [...dialog.querySelectorAll("button")].find(
      (node) => window.__visible(node) && (node.textContent ?? "").trim() === label,
    );
    if (!hit) return false;
    window.__tap(hit);
    return true;
  };
  window.__fill = (selector, value) => {
    const node = document.querySelector(selector);
    if (!node) return false;
    const proto = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value").set;
    setter.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  };
  window.__scrollInfo = () => {
    const root = window.__activeModule();
    const scroller = root?.querySelector('[data-testid="corpus-scroll"]') ?? null;
    if (!scroller) return null;
    const cards = window.__cards();
    const boxes = cards.map((node) => {
      const rect = node.getBoundingClientRect();
      return { left: Math.round(rect.left), top: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) };
    });
    return {
      cardCount: cards.length,
      total: Number(root.querySelector('[data-testid="corpus-count"]')?.textContent ?? 0),
      columns: [...new Set(boxes.map((box) => box.left))],
      widths: [...new Set(boxes.map((box) => box.width))],
      heights: [...new Set(boxes.map((box) => box.height))],
      boxes,
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      scrollWidth: scroller.scrollWidth,
      clientWidth: scroller.clientWidth,
      loadingMore: root.querySelector('[data-testid="corpus-loading-more"]') !== null,
      endText: root.querySelector('[data-testid="corpus-end"]')?.textContent ?? "",
      bodyOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
    };
  };
  return "setup ready";
})()`;

let evaluate = null;
async function waitFor(expression, timeoutMs = 6000, label = expression) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate(expression)) return true;
    await sleep(120);
  }
  throw new Error(`等待超时：${label}`);
}
async function waitCondition(check, label, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(100);
  }
  throw new Error(`等待超时：${label}`);
}

/** 给种子数据里的 65 条语料准备不同长度、多段落与空回答，验证单行预览截断。 */
const WATERFALL = Array.from({ length: 65 }, (_, index) => {
  const n = index + 1;
  const tag = String(n).padStart(2, "0");
  let answer = `回答 ${tag}：按真实经历简要作答。`;
  if (n % 4 === 0) {
    answer = `回答 ${tag} 第一段：先讲结论与职责。\n\n第二段：展开做法与取舍，说明为什么这样做。\n\n第三段：给出真实数字，例如把首屏从 2 秒降到 800 毫秒。\n\n第四段：补充团队协作和复盘收获。\n\n第五段：补充上线后的监控、回滚预案与灰度节奏，说明如何控制风险并确认收益。\n\n第六段：复盘时具体分析收益、成本与后续改进方向，以及哪些做法可以沉淀成团队规范。\n\n第七段：说明自己在这件事里的个人贡献与关键决策，区分个人产出和团队协作。\n\n第八段：总结可复用的方法论与对团队的影响。`;
  } else if (n % 5 === 0 && n !== 65) {
    answer = "";
  }
  return { question: `瀑布流问题 ${tag}`, answer };
});

let client = null;
try {
  const target = await findTarget(port);
  client = await connect(target);
  const { send, evaluate: rawEvaluate, errors } = client;
  evaluate = rawEvaluate;
  await send("Runtime.enable");
  await send("Page.enable");

  const shot = async (name) => {
    await sleep(400);
    const image = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(shotsDir, name), Buffer.from(image.data, "base64"));
    console.log(`  截图 .tmp/p32-corpus-ui-shots/${name}`);
  };
  const darkOn = () => evaluate(`document.documentElement.classList.add("dark"), true`);
  const darkOff = () => evaluate(`document.documentElement.classList.remove("dark"), true`);

  for (let i = 0; i < 120; i += 1) {
    const ready = await evaluate(
      `document.querySelector("nav") !== null && window.goodjob?.workspace !== undefined`,
    ).catch(() => false);
    if (ready) break;
    await sleep(400);
  }
  await evaluate(`(async () => {
    await window.goodjob.appearance.save({ themeMode: "light" });
    await window.goodjob.models.save({
      providers: [{
        id: "mock", name: "Mock", protocol: "openai-chat",
        baseURL: "http://127.0.0.1:${modelServer.port}/v1",
        enabled: true, apiKey: "test-key",
        models: [{
          id: "p32-corpus-ui-model", name: "P32 Corpus UI Model", enabled: true,
          contextWindow: 200000, maxOutputTokens: 64000,
          toolCall: true, structuredOutput: false
        }]
      }],
      defaultModel: { providerId: "mock", modelId: "p32-corpus-ui-model" },
      autoFallback: false
    });
    return true;
  })()`);
  await sleep(250);
  await send("Page.reload");
  await sleep(1200);
  await waitFor(
    `document.querySelector("nav") !== null && window.goodjob?.workspace !== undefined`,
    15000,
    "重载后应用可用",
  );
  await evaluate(TAP_SETUP);
  const setup = await evaluate(`(async () => {
    await window.goodjob.resume.save({ kind: "main" }, "# 主简历\\n\\n- 5 年前端经验，在星野科技把搜索首屏从 2 秒优化到 800 毫秒。\\n- 主导过支付平台的 SSR 与缓存改造。");
    return true;
  })()`);
  assert(setup === true, "隔离实例里保存了主简历");
  await sleep(300);

  // ———————————————— 1. 左栏菜单 + 空态（浅 / 深） ————————————————
  console.log("① 左栏「面试语料库」：进入模块与空态");
  const navText = await evaluate(`[...document.querySelectorAll("aside nav button, nav button, aside button")].map((n) => (n.textContent ?? "").trim()).join("|")`);
  assert(navText.includes("面试语料库"), "左栏出现「面试语料库」菜单项");
  assert(await evaluate(`window.__openSidebar("面试语料库")`), "点击左栏「面试语料库」");
  await waitFor(`window.__activeText().includes("面试语料库") && window.__activeText().includes("还没有面试问答")`, 6000, "进入语料库空态");
  let state = await evaluate(`window.__scrollInfo()`);
  const emptyInfo = await evaluate(`(() => {
    const root = window.__activeModule();
    const text = root?.innerText ?? "";
    return {
      hasTitle: text.includes("面试语料库"),
      count: root?.querySelector('[data-testid="corpus-count"]')?.textContent ?? "",
      hasNew: window.__activeButton("新增问题") !== null,
      hasEmpty: text.includes("还没有面试问答"),
      hasPurpose: text.includes("下一次面试前") && text.includes("模拟面试"),
      cards: window.__cards().length,
    };
  })()`);
  assert(emptyInfo.hasTitle && emptyInfo.count === "0", "顶部显示「面试语料库」与总数 0");
  assert(emptyInfo.hasNew && emptyInfo.hasEmpty && emptyInfo.hasPurpose, "空态说明用途并提供「新增问题」");
  assert(emptyInfo.cards === 0, "空态没有卡片");
  await shot("light-empty.png");
  await darkOn();
  await shot("dark-empty.png");
  await darkOff();

  // ———————————————— 2. 手动新增 / 编辑 / 取消 / 删除确认 ————————————————
  console.log("② 手动新增、校验、编辑、取消不保存、删除二次确认");
  assert(await evaluate(`window.__clickActive("新增问题")`), "点击「新增问题」打开弹窗");
  await waitFor(`window.__dialog("dialog") !== null && window.__dialog("dialog").innerText.includes("新增问题")`, 4000, "新增问题弹窗出现");
  assert(await evaluate(`window.__dialogButton("保存")`), "空问题点「保存」");
  await sleep(200);
  let dialogText = await evaluate(`window.__dialog("dialog")?.innerText ?? ""`);
  assert(dialogText.includes("问题不能为空。"), "空问题被拦截并显示「问题不能为空。」");
  assert(await evaluate(`window.__fill("#corpus-editor-question", "  手测新增问题  ") && window.__fill("#corpus-editor-answer", "第一行\\n第二行")`), "填写问题与多行回答");
  assert(await evaluate(`window.__dialogButton("保存")`), "点击保存新增卡片");
  await waitFor(`window.__cardByQuestion("手测新增问题") !== null && window.__dialog("dialog") === null`, 6000, "新卡片出现且弹窗关闭");
  let info = await evaluate(`window.__cardInfo("手测新增问题")`);
  assert(info.question === "手测新增问题", "问题保存时已 trim 首尾空白");
  assert(info.text.includes("第一行\n第二行") || info.text.includes("第一行") && info.text.includes("第二行"), "回答保留换行完整展示");
  assert(info.text.includes("手动添加"), "来源徽标显示「手动添加」");
  assert(info.text.includes("更新于"), "卡片显示更新时间");
  assert(info.buttons.some((b) => b.text === "优化回答") && info.buttons.some((b) => b.text === "编辑") && info.buttons.some((b) => b.text === "删除"), "卡片底部有「优化回答」「编辑」「删除」");
  assert((await evaluate(`window.__scrollInfo().total`)) === 1, "总数更新为 1");

  // 编辑取消不保存
  assert(await evaluate(`window.__clickCardButton("手测新增问题", "编辑")`), "点击「编辑」打开编辑弹窗");
  await waitFor(`window.__dialog("dialog") !== null && window.__dialog("dialog").innerText.includes("编辑问答")`, 4000, "编辑弹窗出现");
  await evaluate(`window.__fill("#corpus-editor-question", "取消不该保存的问题")`);
  assert(await evaluate(`window.__dialogButton("取消")`), "点击「取消」");
  await waitFor(`window.__dialog("dialog") === null`, 4000, "取消后弹窗关闭");
  info = await evaluate(`window.__cardInfo("手测新增问题")`);
  assert(info !== null && info.question === "手测新增问题", "取消不保存编辑");

  // 编辑保存
  assert(await evaluate(`window.__clickCardButton("手测新增问题", "编辑")`), "再次点击「编辑」");
  await waitFor(`window.__dialog("dialog")?.innerText.includes("编辑问答")`, 4000, "编辑弹窗出现");
  await evaluate(`window.__fill("#corpus-editor-question", "手测新增问题（已编辑）")`);
  await evaluate(`window.__fill("#corpus-editor-answer", "更新后的回答\\n第二段")`);
  assert(await evaluate(`window.__dialogButton("保存")`), "保存编辑");
  await waitFor(`window.__cardByQuestion("手测新增问题（已编辑）") !== null`, 6000, "编辑后的卡片更新");
  info = await evaluate(`window.__cardInfo("手测新增问题（已编辑）")`);
  assert(info.text.includes("更新后的回答") && info.text.includes("第二段"), "编辑后的回答完整展示");
  assert((await evaluate(`window.__scrollInfo().total`)) === 1, "编辑不新增卡片，总数仍为 1");

  // 删除：取消保留，确认后不可恢复
  assert(await evaluate(`window.__clickCardButton("手测新增问题（已编辑）", "删除")`), "点击「删除」");
  await waitFor(`window.__dialog("alertdialog")?.innerText.includes("删除这张语料卡片？")`, 4000, "删除确认弹窗出现");
  assert(await evaluate(`window.__dialog("alertdialog").innerText.includes("不可恢复")`), "删除确认提示不可恢复");
  assert(await evaluate(`window.__dialogButton("取消", "alertdialog")`), "删除确认点「取消」");
  await waitFor(`window.__dialog("alertdialog") === null`, 4000, "删除确认关闭");
  assert((await evaluate(`window.__cardByQuestion("手测新增问题（已编辑）") !== null`)), "取消删除后卡片仍在");
  assert(await evaluate(`window.__clickCardButton("手测新增问题（已编辑）", "删除")`), "再次点击「删除」");
  await waitFor(`window.__dialog("alertdialog") !== null`, 4000, "删除确认再次出现");
  assert(await evaluate(`window.__dialogButton("删除", "alertdialog")`), "确认删除");
  await waitFor(`window.__cards().length === 0 && window.__activeText().includes("还没有面试问答")`, 6000, "确认删除后回到空态");

  // ———————————————— 3. 种子 65 张：列表 / 分批 / 顺序 ————————————————
  console.log("③ 本地种子 65 条：单列一行一条列表、首批 20、滚动分批与「没有更多了」");
  await evaluate(`(async () => {
    const items = ${JSON.stringify(WATERFALL)};
    for (const item of items) {
      await window.goodjob.corpus.create(item);
      await new Promise((resolve) => setTimeout(resolve, 6));
    }
    return true;
  })()`);
  await waitFor(`window.__scrollInfo()?.total === 65 && window.__cards().length === 20`, 8000, "65 张卡片刷新后首批渲染 20 张");
  state = await evaluate(`window.__scrollInfo()`);
  assert(state.total === 65 && state.cardCount === 20, "总数 65，首批只渲染 20 张");
  assert(state.columns.length === 1, `宽屏面板呈单列行列表（实际 ${state.columns.length} 列）`);
  assert(state.widths.length === 1, `各行等宽铺满（宽度集合 ${state.widths.join(",")}）`);
  assert(
    state.boxes.every((box, index) => index === 0 || box.top > state.boxes[index - 1].top),
    "各行自上而下依次排布",
  );
  assert(!state.bodyOverflow && state.scrollWidth <= state.clientWidth + 1, "页面纵向滚动且没有横向溢出");
  assert(!state.endText.includes("没有更多了"), "还有更多时未提前显示「没有更多了」");
  const topQuestion = await evaluate(`window.__cards()[0]?.querySelector("h2")?.textContent ?? ""`);
  assert(topQuestion === "瀑布流问题 65", `卡片按 createdAt 从新到旧，第一张是「${topQuestion}」`);
  const emptyAnswerCard = await evaluate(`(() => {
    const card = window.__cardByQuestion("瀑布流问题 55");
    return card === null ? null : card.innerText;
  })()`);
  assert(emptyAnswerCard !== null && emptyAnswerCard.includes("还没有回答"), "空回答卡片显示「还没有回答」");

  // 滚动到底部哨兵：20 → 40 → 60 → 65。
  const scrollBottom = () => evaluate(`(() => {
    const scroller = window.__activeModule()?.querySelector('[data-testid="corpus-scroll"]');
    if (!scroller) return false;
    scroller.scrollTop = scroller.scrollHeight;
    scroller.dispatchEvent(new Event("scroll", { bubbles: true }));
    return true;
  })()`);
  await scrollBottom();
  await waitFor(`window.__scrollInfo()?.loadingMore === true`, 4000, "滚到底部出现轻量加载占位");
  assert(true, "滚到底部出现「正在加载更多…」轻量占位");
  await waitFor(`window.__cards().length === 40`, 6000, "滚动后自动加载下一批到 40 张");
  await scrollBottom();
  await waitFor(`window.__cards().length === 60`, 6000, "再次滚到底加载到 60 张");
  await scrollBottom();
  await waitFor(`window.__cards().length === 65`, 6000, "最后一批加载到 65 张");
  await waitFor(`window.__activeText().includes("没有更多了")`, 4000, "到底显示「没有更多了」");
  state = await evaluate(`window.__scrollInfo()`);
  assert(state.cardCount === 65 && state.endText.includes("没有更多了"), "全部加载后显示「没有更多了」");

  // 回答单行预览：长回答横向截断、不撑高行；点击行空白处打开大弹窗看全文。
  const previewInfo = await evaluate(`(() => {
    const card = window.__cardByQuestion("瀑布流问题 64");
    const preview = card?.querySelector('[data-testid="corpus-card-answer"]');
    if (!card || !preview) return null;
    const style = getComputedStyle(preview);
    const box = card.getBoundingClientRect();
    return {
      text: card.innerText,
      whiteSpace: style.whiteSpace,
      textOverflow: style.textOverflow,
      clientHeight: preview.clientHeight,
      clientWidth: preview.clientWidth,
      scrollWidth: preview.scrollWidth,
      cardHeight: box.height,
    };
  })()`);
  assert(previewInfo !== null, "找到长回答条目 64");
  assert(
    previewInfo.whiteSpace === "nowrap" && previewInfo.textOverflow === "ellipsis",
    "回答预览单行不换行（nowrap + ellipsis）",
  );
  assert(previewInfo.clientHeight <= 24, `回答预览保持单行行高（实际 ${previewInfo.clientHeight}px）`);
  assert(previewInfo.scrollWidth > previewInfo.clientWidth + 1, "长回答横向溢出被截断");
  assert(!previewInfo.text.includes("点击卡片查看全文"), "不再显示旧的查看全文提示");
  assert(previewInfo.cardHeight < 120, `长回答条目保持紧凑行高（实际 ${Math.round(previewInfo.cardHeight)}px）`);
  const shortPreview = await evaluate(`(() => {
    const card = window.__cardByQuestion("瀑布流问题 65");
    const preview = card?.querySelector('[data-testid="corpus-card-answer"]');
    return card && preview
      ? { scrollWidth: preview.scrollWidth, clientWidth: preview.clientWidth }
      : null;
  })()`);
  assert(
    shortPreview !== null && shortPreview.scrollWidth <= shortPreview.clientWidth + 1,
    "短回答完整显示且不溢出",
  );
  assert(
    await evaluate(`(() => {
      const card = window.__cardByQuestion("瀑布流问题 64");
      if (!card) return false;
      window.__tap(card);
      return true;
    })()`),
    "点击长回答卡片空白处",
  );
  await waitFor(`window.__dialog("dialog")?.innerText.includes("问答详情")`, 4000, "点击卡片打开问答详情弹窗");
  const detailInfo = await evaluate(`(() => {
    const d = window.__dialog("dialog");
    const answer = d?.querySelector('[data-testid="corpus-detail-answer"]');
    const body = d?.querySelector('[data-testid="corpus-detail-body"]');
    const rect = d?.getBoundingClientRect();
    return {
      text: d?.innerText ?? "",
      answerText: answer?.innerText ?? "",
      bodyOverflowY: body ? getComputedStyle(body).overflowY : "",
      width: rect?.width ?? 0,
      height: rect?.height ?? 0,
      viewportHeight: window.innerHeight,
      buttons: d ? [...d.querySelectorAll("button")].map((node) => (node.textContent ?? "").trim()).filter(Boolean) : [],
    };
  })()`);
  assert(
    detailInfo.buttons.includes("优化回答") &&
      detailInfo.buttons.includes("编辑") &&
      detailInfo.buttons.includes("删除"),
    "详情弹窗也带卡片操作按钮",
  );
  assert(detailInfo.text.includes("瀑布流问题 64"), "详情弹窗显示完整问题");
  assert(
    detailInfo.answerText.includes("回答 64 第一段") &&
      detailInfo.answerText.includes("第四段：补充团队协作和复盘收获。"),
    "详情弹窗展示完整回答（不被限高截断）",
  );
  assert(detailInfo.bodyOverflowY === "auto" && detailInfo.width >= 700, "详情弹窗足够大且正文区域可滚动");
  assert(detailInfo.height <= detailInfo.viewportHeight * 0.92, "详情弹窗不超过视口高度");
  await shot("light-corpus-detail.png");
  await darkOn();
  await shot("dark-corpus-detail.png");
  await darkOff();
  assert(await evaluate(`window.__dialogButton("关闭")`), "详情弹窗点「关闭」");
  await waitFor(`window.__dialog("dialog") === null`, 4000, "关闭详情弹窗");

  // 放大详情里的「编辑」也能直接进入编辑弹窗；编辑弹窗更宽，两个多行文本固定高度、内部滚动。
  // 等关闭动画收尾完再点下一张卡片，避免点击落在退出中的弹层上。
  await sleep(250);
  assert(
    await evaluate(`(() => {
      const card = window.__cardByQuestion("瀑布流问题 64");
      if (!card) return false;
      window.__tap(card);
      return true;
    })()`),
    "再次点击卡片 64 打开详情",
  );
  await waitFor(`window.__dialog("dialog")?.innerText.includes("问答详情")`, 4000, "详情弹窗再次打开");
  assert(await evaluate(`window.__dialogButton("编辑")`), "详情弹窗内点「编辑」");
  await waitFor(
    `window.__dialog("dialog")?.innerText.includes("编辑问答") && window.__dialog("dialog")?.querySelector("#corpus-editor-answer") !== null`,
    4000,
    "从详情弹窗进入编辑弹窗",
  );

  const editorInfo = await evaluate(`(() => {
    const d = window.__dialog("dialog");
    const q = d?.querySelector("#corpus-editor-question");
    const a = d?.querySelector("#corpus-editor-answer");
    const body = d?.querySelector('[data-testid="corpus-editor-body"]');
    const rect = d?.getBoundingClientRect();
    return {
      width: rect?.width ?? 0,
      height: rect?.height ?? 0,
      viewportHeight: window.innerHeight,
      bodyOverflowY: body ? getComputedStyle(body).overflowY : "",
      question: q ? { height: q.clientHeight, overflowY: getComputedStyle(q).overflowY } : null,
      answer: a
        ? {
            height: a.clientHeight,
            scrollHeight: a.scrollHeight,
            overflowY: getComputedStyle(a).overflowY,
          }
        : null,
    };
  })()`);
  assert(editorInfo.width >= 700, `编辑弹窗宽度足够大（实际 ${Math.round(editorInfo.width)}px）`);
  assert(editorInfo.height <= editorInfo.viewportHeight * 0.92, "编辑弹窗不超过视口高度");
  assert(editorInfo.bodyOverflowY === "auto", "编辑弹窗内容区可滚动");
  assert(
    editorInfo.question !== null &&
      editorInfo.question.height >= 80 &&
      editorInfo.question.height <= 120 &&
      editorInfo.question.overflowY === "auto",
    "问题多行文本固定高度且内容内部滚动",
  );
  assert(
    editorInfo.answer !== null &&
      editorInfo.answer.height >= 220 &&
      editorInfo.answer.height <= 280 &&
      editorInfo.answer.overflowY === "auto",
    "回答多行文本固定高度",
  );
  assert(
    editorInfo.answer.scrollHeight > editorInfo.answer.height + 1,
    `回答长内容在内部滚动（${editorInfo.answer.scrollHeight} > ${editorInfo.answer.height}）`,
  );
  const longQuestion = Array.from(
    { length: 16 },
    (_, index) => "很长的测试问题第 " + (index + 1) + " 行，用来验证问答框内部可滚动。",
  ).join("\n");
  await evaluate(`window.__fill("#corpus-editor-question", ${JSON.stringify(longQuestion)})`);
  await sleep(120);
  const longQuestionScroll = await evaluate(`(() => {
    const q = window.__dialog("dialog")?.querySelector("#corpus-editor-question");
    return q ? { height: q.clientHeight, scrollHeight: q.scrollHeight } : null;
  })()`);
  assert(
    longQuestionScroll !== null &&
      longQuestionScroll.height <= 120 &&
      longQuestionScroll.scrollHeight > longQuestionScroll.height + 20,
    "问题长内容也能在固定高度内滚动",
  );
  await shot("light-corpus-editor.png");
  await darkOn();
  await shot("dark-corpus-editor.png");
  await darkOff();
  assert(await evaluate(`window.__dialogButton("取消")`), "编辑弹窗点「取消」");
  await waitFor(`window.__dialog("dialog") === null`, 4000, "取消编辑弹窗");

  await evaluate(`(() => {
    const scroller = window.__activeModule()?.querySelector('[data-testid="corpus-scroll"]');
    if (scroller) scroller.scrollTop = 0;
    return true;
  })()`);
  await sleep(400);
  await shot("light-corpus-list.png");
  await darkOn();
  await shot("dark-corpus-list.png");
  await darkOff();

  // ———————————————— 4. 单卡优化：运行、并行、失败、建议弹窗与覆盖 ————————————————
  console.log("④ 单卡后台优化：运行中禁用、另卡并行、待确认、提交编辑后覆盖、丢弃 / 忽略");
  const CARD_A = "瀑布流问题 65";
  const CARD_B = "瀑布流问题 64";
  const CARD_OLD_ANSWER_A = "回答 65：按真实经历简要作答。";
  const CARD_OLD_ANSWER_B = "回答 64 第一段：先讲结论与职责。";
  const OPTIMIZE_DIRECTION = "更简洁，控制在 60 秒内说完，突出性能优化成果";
  assert(await evaluate(`window.__clickCardButton(${JSON.stringify(CARD_A)}, "优化回答")`), "点击卡片 65 的「优化回答」打开方向弹窗");
  await waitFor(
    `window.__dialog("dialog")?.innerText.includes("优化方向和要求") && document.querySelector("#corpus-optimize-direction") !== null`,
    4000,
    "优化弹窗出现，包含优化方向和要求输入框",
  );
  assert(await evaluate(`window.__fill("#corpus-optimize-direction", ${JSON.stringify(OPTIMIZE_DIRECTION)})`), "填写优化方向和要求");
  await shot("light-optimize-dialog.png");
  await darkOn();
  await shot("dark-optimize-dialog.png");
  await darkOff();
  assert(await evaluate(`window.__dialogButton("开始优化")`), "点击「开始优化」发起后台任务");
  await waitCondition(() => modelServer.pendingCount("optimize") === 1, "第一张卡的优化请求到达本地假模型");
  assert((modelServer.prompts.at(-1) ?? "").includes(OPTIMIZE_DIRECTION), "用户优化方向和要求进入模型提示词");
  await waitFor(
    `(() => { const i = window.__cardInfo(${JSON.stringify(CARD_A)}); return i !== null && i.buttons.some((b) => b.text === "优化中…" && b.disabled === true); })()`,
    4000,
    "卡片 65 立刻显示「优化中…」并禁用",
  );
  info = await evaluate(`window.__cardInfo(${JSON.stringify(CARD_A)})`);
  assert(info.text.includes(CARD_OLD_ANSWER_A), "优化运行中不改原回答");
  // 顶栏任务角标显示回答优化进度。
  const badgeOpened = await evaluate(`(() => {
    const badge = [...document.querySelectorAll("button")].find((node) => (node.getAttribute("aria-label") ?? "").startsWith("后台任务"));
    if (!badge) return false;
    window.__tap(badge);
    return true;
  })()`);
  assert(badgeOpened, "打开顶栏「任务」角标");
  await waitFor(`document.body.innerText.includes("回答优化") && document.body.innerText.includes("正在参考岗位 JD 优化回答…")`, 4000, "任务角标菜单显示「回答优化」与进度");
  await evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })), true`);
  await sleep(200);

  // 另一张卡并行，不阻塞。
  assert(await evaluate(`window.__clickCardButton(${JSON.stringify(CARD_B)}, "优化回答")`), "第一张仍在运行时点击卡片 64 的「优化回答」打开弹窗");
  await waitFor(
    `window.__dialog("dialog")?.innerText.includes("优化方向和要求")`,
    4000,
    "卡片 64 的优化弹窗出现",
  );
  assert(await evaluate(`window.__dialogButton("开始优化")`), "卡片 64 不填方向直接开始优化");
  await waitCondition(() => modelServer.pendingCount("optimize") === 2, "第二张卡的优化请求并行到达假模型");
  assert(!(modelServer.prompts.at(-1) ?? "").includes("【用户的优化方向与要求"), "未填写优化方向时不注入方向段");
  const bothRunning = await evaluate(`(() => {
    const a = window.__cardInfo(${JSON.stringify(CARD_A)});
    const b = window.__cardInfo(${JSON.stringify(CARD_B)});
    return a?.buttons.some((x) => x.text === "优化中…" && x.disabled) && b?.buttons.some((x) => x.text === "优化中…" && x.disabled);
  })()`);
  assert(bothRunning === true, "两张不同卡片可并行优化，互相不阻塞");
  const duplicateBlocked = await evaluate(`(() => {
    const b = window.__cardInfo(${JSON.stringify(CARD_A)})?.buttons.find((x) => x.text === "优化中…");
    return b === undefined ? false : b.disabled === true;
  })()`);
  assert(duplicateBlocked, "同卡运行中按钮禁用，防止重复发起");

  // 放行 A 成功建议。
  const SUGGESTION_1 = "建议正文：先给结论，再展开我做过的首屏优化。";
  assert(modelServer.release("optimize", JSON.stringify({ answer: SUGGESTION_1 })), "放行卡片 65 的优化成功响应");
  await waitFor(
    `(() => { const i = window.__cardInfo(${JSON.stringify(CARD_A)}); return i !== null && i.suggestion === true && i.text.includes("优化建议已生成"); })()`,
    8000,
    "卡片 65 显示待确认提示「优化建议已生成」",
  );
  info = await evaluate(`window.__cardInfo(${JSON.stringify(CARD_A)})`);
  assert(info.text.includes(CARD_OLD_ANSWER_A) && !info.text.includes(SUGGESTION_1), "建议到达不自动覆盖原回答");
  const optimizeBtn = info.buttons.find((b) => b.text === "优化回答");
  assert(optimizeBtn !== undefined && optimizeBtn.disabled === true, "有待确认建议时不能再发起优化");
  assert(info.buttons.some((b) => b.text === "查看并编辑" && !b.disabled) && info.buttons.some((b) => b.text === "忽略" && !b.disabled), "卡片提供「查看并编辑」「忽略」");
  await sleep(250);
  await shot("light-suggestion.png");
  await darkOn();
  await shot("dark-suggestion.png");
  await darkOff();

  // 放行 B 失败：人话报错、不改旧回答。
  assert(modelServer.releaseFail("optimize"), "让卡片 64 的优化失败");
  await waitFor(
    `(() => { const i = window.__cardInfo(${JSON.stringify(CARD_B)}); return i !== null && i.alert !== null && i.alert.length > 0; })()`,
    8000,
    "卡片 64 失败后显示人话错误",
  );
  info = await evaluate(`window.__cardInfo(${JSON.stringify(CARD_B)})`);
  assert(info.text.includes(CARD_OLD_ANSWER_B) && info.suggestion === false, "优化失败不改旧回答、不产生待确认建议");
  assert(info.alert.includes("优化回答失败"), `失败人话报错（实际：${info.alert}）`);
  assert(info.buttons.some((b) => b.text === "优化回答" && b.disabled === false), "失败后恢复可重新优化");

  // 待确认弹窗：取消保留建议、丢弃未保存编辑；丢弃建议不改回答。
  assert(await evaluate(`window.__clickCardButton(${JSON.stringify(CARD_A)}, "查看并编辑")`), "点击「查看并编辑」打开弹窗");
  await waitFor(`window.__dialog("dialog")?.innerText.includes("优化后的回答")`, 4000, "弹窗标题「优化后的回答」出现");
  let dialogInfo = await evaluate(`(() => {
    const d = window.__dialog("dialog");
    const ta = d?.querySelector('[data-testid="corpus-review-answer"]');
    const original = d?.querySelector('[data-testid="corpus-original-answer"]');
    return {
      text: d?.innerText ?? "",
      draft: ta?.value ?? "",
      readonlyOriginal: original !== null,
      originalText: original?.innerText ?? "",
      role: d?.getAttribute("role") ?? "",
    };
  })()`);
  assert(dialogInfo.text.includes("当前问题") && dialogInfo.text.includes(CARD_A), "弹窗显示当前问题");
  assert(dialogInfo.readonlyOriginal && dialogInfo.originalText.includes(CARD_OLD_ANSWER_A), "弹窗显示只读的原回答");
  assert(dialogInfo.draft === SUGGESTION_1, "多行输入框预填 Agent 最终建议正文");
  assert(dialogInfo.text.includes("参考来源") && dialogInfo.text.includes("主简历") && dialogInfo.text.includes("岗位 JD（1 个）") && dialogInfo.text.includes(JOB_TITLE) && dialogInfo.text.includes("其它语料问答"), "弹窗显示参考来源摘要（主简历 / 岗位 JD / 其它语料）");
  assert(dialogInfo.text.includes("你的优化要求") && dialogInfo.text.includes(OPTIMIZE_DIRECTION), "弹窗显示本次填写的优化要求");
  assert(dialogInfo.text.includes("覆盖当前回答") && dialogInfo.text.includes("取消") && dialogInfo.text.includes("丢弃这条建议"), "底部有「丢弃这条建议」「取消」「覆盖当前回答」");
  await shot("light-review-dialog.png");
  await darkOn();
  await shot("dark-review-dialog.png");
  await darkOff();
  // 编辑后取消：保留建议、丢弃未保存编辑。
  await evaluate(`window.__fill("#corpus-review-answer", "这次编辑不保存")`);
  assert(await evaluate(`window.__dialogButton("取消")`), "弹窗点「取消」");
  await waitFor(`window.__dialog("dialog") === null`, 4000, "取消后弹窗关闭");
  info = await evaluate(`window.__cardInfo(${JSON.stringify(CARD_A)})`);
  assert(info.suggestion && info.text.includes(CARD_OLD_ANSWER_A), "取消保留待确认建议且不改回答");
  assert(await evaluate(`window.__clickCardButton(${JSON.stringify(CARD_A)}, "查看并编辑")`), "再次打开待确认弹窗");
  await waitFor(`window.__dialog("dialog")?.innerText.includes("优化后的回答")`, 4000, "弹窗再次出现");
  assert((await evaluate(`document.querySelector("#corpus-review-answer")?.value`)) === SUGGESTION_1, "再次打开时丢弃了上次未保存的编辑，重新预填建议原文");
  assert(await evaluate(`window.__dialogButton("丢弃这条建议")`), "点「丢弃这条建议」");
  await waitFor(`window.__dialog("dialog") === null`, 5000, "丢弃后弹窗关闭");
  await waitFor(`(() => { const i = window.__cardInfo(${JSON.stringify(CARD_A)}); return i !== null && i.suggestion === false; })()`, 6000, "丢弃后卡片建议清除");
  info = await evaluate(`window.__cardInfo(${JSON.stringify(CARD_A)})`);
  assert(info.text.includes(CARD_OLD_ANSWER_A), "丢弃建议不改原回答");
  assert(info.buttons.some((b) => b.text === "优化回答" && b.disabled === false), "丢弃后可再次优化");

  // 重新优化 A → 二次编辑 → 覆盖当前回答。
  const SUGGESTION_2 = "第二版建议正文：先结论后展开。";
  assert(await evaluate(`window.__clickCardButton(${JSON.stringify(CARD_A)}, "优化回答")`), "重新发起卡片 65 优化（打开弹窗）");
  await waitFor(
    `window.__dialog("dialog")?.innerText.includes("优化方向和要求")`,
    4000,
    "卡片 65 重新优化的弹窗出现",
  );
  assert(await evaluate(`window.__dialogButton("开始优化")`), "确认重新优化卡片 65");
  await waitCondition(() => modelServer.pendingCount("optimize") === 1, "第二版优化请求到达假模型");
  assert(modelServer.release("optimize", JSON.stringify({ answer: SUGGESTION_2 })), "放行第二版建议");
  await waitFor(`(() => { const i = window.__cardInfo(${JSON.stringify(CARD_A)}); return i !== null && i.suggestion === true; })()`, 8000, "第二版建议到达卡片");
  assert(await evaluate(`window.__clickCardButton(${JSON.stringify(CARD_A)}, "查看并编辑")`), "打开第二版建议弹窗");
  await waitFor(`window.__dialog("dialog")?.innerText.includes("优化后的回答")`, 4000, "第二版弹窗出现");
  const editedAnswer = "覆盖后的回答第一段\n覆盖后的回答第二段";
  await evaluate(`window.__fill("#corpus-review-answer", ${JSON.stringify(editedAnswer)})`);
  assert(await evaluate(`window.__dialogButton("覆盖当前回答")`), "点「覆盖当前回答」");
  await waitFor(`window.__dialog("dialog") === null`, 5000, "覆盖后弹窗关闭");
  await waitFor(`window.__cardByQuestion(${JSON.stringify(CARD_A)})?.innerText.includes("覆盖后的回答第一段")`, 6000, "卡片回答更新为二次编辑后的正文");
  info = await evaluate(`window.__cardInfo(${JSON.stringify(CARD_A)})`);
  assert(info.text.includes("覆盖后的回答第一段") && info.text.includes("覆盖后的回答第二段"), "二次编辑后的回答按换行完整写回");
  assert(!info.text.includes(SUGGESTION_2) && info.suggestion === false, "覆盖后建议清空");
  assert(info.question === CARD_A && info.text.includes("手动添加"), "覆盖不改问题与来源");
  assert(info.box.left === state.columns[0], "覆盖不改变卡片位置");
  const countAfterOverwrite = await evaluate(`window.__scrollInfo().total`);
  assert(countAfterOverwrite === 65, "覆盖不新建卡片、不改变总数");
  const cardBAfter = await evaluate(`window.__cardInfo(${JSON.stringify(CARD_B)})`);
  assert(cardBAfter.text.includes(CARD_OLD_ANSWER_B), "覆盖不改其它卡片");

  // 忽略：给 B 一张新建议后测试「忽略」只清建议不改回答（失败错误仍应消失，回答不动）。
  assert(await evaluate(`window.__clickCardButton(${JSON.stringify(CARD_B)}, "优化回答")`), "卡片 64 重新发起优化（打开弹窗）");
  await waitFor(
    `window.__dialog("dialog")?.innerText.includes("优化方向和要求")`,
    4000,
    "卡片 64 重新优化的弹窗出现",
  );
  assert(await evaluate(`window.__dialogButton("开始优化")`), "确认重新优化卡片 64");
  await waitCondition(() => modelServer.pendingCount("optimize") === 1, "卡片 64 新优化请求到达");
  assert(modelServer.release("optimize", JSON.stringify({ answer: "卡片 64 的待忽略建议" })), "放行卡片 64 建议");
  await waitFor(`(() => { const i = window.__cardInfo(${JSON.stringify(CARD_B)}); return i !== null && i.suggestion === true; })()`, 8000, "卡片 64 显示待确认建议");
  assert(await evaluate(`window.__clickCardButton(${JSON.stringify(CARD_B)}, "忽略")`), "点击「忽略」");
  await waitFor(`(() => { const i = window.__cardInfo(${JSON.stringify(CARD_B)}); return i !== null && i.suggestion === false; })()`, 6000, "忽略后建议清除");
  info = await evaluate(`window.__cardInfo(${JSON.stringify(CARD_B)})`);
  assert(info.text.includes(CARD_OLD_ANSWER_B) && !info.text.includes("卡片 64 的待忽略建议"), "「忽略」只清建议不改原回答");

  // ———————————————— 5. 已结束模拟面试：整理到面试语料库 ————————————————
  console.log("⑤ 已结束模拟面试页「整理到面试语料库」：运行态、完成态与入库卡片");
  assert(await evaluate(`window.__openSidebar("模拟面试")`), "左栏切到「模拟面试」");
  await waitFor(`window.__activeText().includes("模拟面试")`, 5000, "进入模拟面试页");
  await waitFor(`window.__activeText().includes(${JSON.stringify(JOB_TITLE)})`, 6000, "面试列表出现已结束的种子面试");
  const rowClicked = await evaluate(`(() => {
    const root = window.__activeModule();
    const row = [...(root?.querySelectorAll("button") ?? [])].find((node) => window.__visible(node) && (node.textContent ?? "").includes(${JSON.stringify(JOB_TITLE)}));
    if (!row) return false;
    window.__tap(row);
    return true;
  })()`);
  assert(rowClicked, "选中已结束的种子面试");
  await waitFor(
    `window.__activeText().includes("整理到面试语料库") && window.__activeText().includes("已结束")`,
    8000,
    "已结束面试详情头部出现「整理到面试语料库」",
  );
  const importEntry = await evaluate(`(() => {
    const button = window.__activeButton("整理到面试语料库");
    if (!button) return null;
    return { disabled: button.disabled === true, text: button.textContent?.trim() ?? "" };
  })()`);
  assert(importEntry !== null && importEntry.disabled === false, "已结束面试的整理按钮可点");
  await shot("light-interview-entry.png");
  await darkOn();
  await shot("dark-interview-entry.png");
  await darkOff();
  assert(await evaluate(`window.__clickActive("整理到面试语料库")`), "点击「整理到面试语料库」");
  await waitCondition(() => modelServer.pendingCount("import") === 1, "整理请求到达本地假模型");
  await waitFor(
    `(() => { const b = window.__activeButtons().find((node) => (node.textContent ?? "").trim() === "正在整理…"); return b !== undefined && b.disabled === true; })()`,
    5000,
    "整理运行中按钮禁用并显示「正在整理…」",
  );
  const spinnerShown = await evaluate(`(() => {
    const b = window.__activeButtons().find((node) => (node.textContent ?? "").trim() === "正在整理…");
    return b !== undefined && b.querySelector("svg") !== null;
  })()`);
  assert(spinnerShown, "「正在整理…」旁有 spinner");
  const importItems = [
    { question: "请介绍一个你主导的性能优化项目。", answer: "我主导了搜索首屏优化，从 2 秒降到 800 毫秒。" },
    { question: "首屏指标是怎么测的？", answer: "用 Lighthouse 和线上真实用户监控。" },
    { question: "如果缓存失效怎么办？", answer: "不会，这部分我没有接触过。" },
  ];
  assert(modelServer.release("import", JSON.stringify({ items: importItems })), "放行面试整理结果");
  await waitFor(
    `(() => { const b = window.__activeButton("已整理 3 题"); return b !== null && b.disabled === true; })()`,
    10000,
    "整理成功后按钮变为禁用「已整理 3 题」",
  );

  // 回到语料库：导入卡片在顶部、来源徽标带岗位名与时间、总数增加 3。
  assert(await evaluate(`window.__openSidebar("面试语料库")`), "切回「面试语料库」");
  await waitFor(`window.__activeText().includes("面试语料库") && window.__scrollInfo()?.total === 68`, 8000, "语料库总数变为 68");
  await evaluate(`(() => {
    const scroller = window.__activeModule()?.querySelector('[data-testid="corpus-scroll"]');
    if (scroller) scroller.scrollTop = 0;
    return true;
  })()`);
  await sleep(350);
  const importedInfo = await evaluate(`(() => {
    const cards = window.__cards();
    const first = cards[0]?.innerText ?? "";
    const all = cards.map((node) => node.innerText).join("\\n---\\n");
    return { count: cards.length, first, all, total: window.__scrollInfo()?.total ?? 0 };
  })()`);
  assert(importedInfo.total === 68, "导入 3 题后语料总数 65 + 3 = 68");
  assert(importedInfo.first.includes("请介绍一个你主导的性能优化项目。"), "导入的新卡片刷新到顶部");
  assert(importedInfo.first.includes("来自模拟面试 · " + JOB_TITLE + " / "), "导入卡片来源徽标显示「来自模拟面试 · 岗位名 / 时间」");
  assert(importedInfo.all.includes("首屏指标是怎么测的？") && importedInfo.all.includes("如果缓存失效怎么办？"), "追问也各自成为独立卡片");
  assert(importedInfo.all.includes("不会，这部分我没有接触过。"), "候选人「不会」的真实回答如实保留在卡片");
  assert((await evaluate(`window.__activeButton("已整理 3 题") === null`)), "整理按钮只属于已结束面试页");

  // 整理入口在已结束面试完成后保持禁用；切回页面确认。
  assert(await evaluate(`window.__openSidebar("模拟面试")`), "再切到模拟面试页");
  await waitFor(`(() => { const b = window.__activeButtons().find((n) => (n.textContent ?? "").includes("已整理 3 题")); return b !== undefined && b.disabled === true; })()`, 6000, "已整理按钮保持禁用");
  assert(true, "切走再切回「面试语料库」后再回面试页，已整理态仍保留");

  assert(modelServer.pending.length === 0, "结束时没有遗留挂起的假模型请求");
  assert(errors.length === 0, `走查过程没有未捕获异常${errors.length > 0 ? `（${errors[0]}）` : ""}`);
  console.log(`\np32-corpus-ui-smoke: ok（${passed} 项检查）`);
  console.log(`截图：${shotsDir}`);
} finally {
  try {
    client?.ws.close();
  } catch {}
  modelServer.server.close();
  modelServer.server.closeAllConnections?.();
  if (child !== null && child.pid !== undefined) {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      try {
        child.kill("SIGTERM");
      } catch {}
    }
    await sleep(700);
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {}
  }
  try {
    fs.closeSync(logStream);
  } catch {}
  fs.rmSync(home, { recursive: true, force: true });
}
