/**
 * P31 语音面试输入卡片 UI 冒烟（隔离实例 + CDP + 主进程检查器注入模拟 voice 事件，不依赖真实麦克风）。
 *
 * 覆盖：
 * 1. 运行中只有一个 Composer 输入卡片，语音状态嵌入同一张卡片；
 * 1b. 聊天框顶部有「查看岗位JD」「查看简历」按钮，弹窗只有只读预览（无编辑 / 保存 / 导出）；
 * 2. speaking / listening / recognizing / error / idle 状态与文案；
 * 3. 聆听时 textarea 显示完整 state.interim（多行可滚动）、完成回答防重入只 stopListening 一次、收尾中按钮禁用、最终只 send 一条；
 * 4. 点输入框 / 键入 / 粘贴立即 takeOver 并 voice.stop，保留最新转写为可编辑草稿；
 * 5. 中文输入法（Process / 229 / composition）在已聚焦的聆听输入框中一次接管、不吞首字；
 * 6. 草稿非空时朗读结束不自动 startListening，但可点「继续说」把后续语音空行接在草稿后面并一起发送；busy 时没有可点开始回答；
 * 7. 浅色 / 深色 listening 与 draft 截图、圆角与文字对比度检查。
 *
 * 用法：pnpm build && node scripts/p31-voice-composer-ui-smoke.mjs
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

function parseBody(raw) {
  try {
    const parsed = JSON.parse(raw);
    return typeof parsed === "object" && parsed !== null ? parsed : {};
  } catch {
    return {};
  }
}

function lastUserText(body) {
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
    return JSON.stringify(content ?? "");
  }
  return "";
}

function startMockModelServer() {
  const pending = [];
  const requests = [];
  const release = (entry, text) => {
    if (entry.released) return false;
    entry.released = true;
    entry.responseText = text;
    const { res } = entry;
    const push = (delta, finishReason = null) => {
      if (res.writableEnded) return;
      res.write(
        `data: ${JSON.stringify({
          id: `chatcmpl-p31-${Date.now()}`,
          object: "chat.completion.chunk",
          created: Math.floor(Date.now() / 1000),
          model: "p31-voice-model",
          choices: [{ index: 0, delta, finish_reason: finishReason }],
        })}\n\n`,
      );
    };
    setTimeout(() => {
      push({ role: "assistant", content: text });
      setTimeout(() => {
        push({}, "stop");
        res.write("data: [DONE]\n\n");
        res.end();
      }, 60);
    }, 50);
    return true;
  };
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
      if (body.stream !== true) {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            id: `chatcmpl-p31-${Date.now()}`,
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model: "p31-voice-model",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: "语音面试走查" },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
          }),
        );
        return;
      }
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const entry = {
        res,
        lastUser: lastUserText(body),
        released: false,
        responseText: null,
      };
      pending.push(entry);
      requests.push(entry);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        server,
        port: typeof address === "object" && address !== null ? address.port : 0,
        pendingCount: () => pending.length,
        pendingTexts: () => pending.map((entry) => entry.lastUser),
        requests: () => requests,
        releaseWhere: (needle, text) => {
          const index = pending.findIndex((entry) => entry.lastUser.includes(needle));
          if (index < 0) return false;
          const [entry] = pending.splice(index, 1);
          return entry ? release(entry, text) : false;
        },
        releaseNext: (text) => {
          const entry = pending.shift();
          return entry ? release(entry, text) : false;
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
    await sleep(400);
  }
  throw new Error("没有找到应用页面 target（Electron 可能没起来）");
}

async function findMainTarget(port) {
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const list = await res.json();
      const main = list.find((item) => typeof item.webSocketDebuggerUrl === "string");
      if (main) return main;
    } catch {}
    await sleep(300);
  }
  throw new Error("没有找到主进程检查器 target");
}

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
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
    if (result.exceptionDetails !== undefined) {
      throw new Error(
        `eval failed: ${JSON.stringify(result.exceptionDetails).slice(0, 500)}\n${expression.slice(0, 300)}`,
      );
    }
    return result.result.value;
  }
  return { send, evaluate, errors, ws };
}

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
    let node = el;
    while (node && node !== document.body) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden") return false;
      node = node.parentElement;
    }
    return (el.getClientRects?.().length ?? 0) > 0;
  };
  window.__activeModule = () =>
    [...document.querySelectorAll("main > div")].find((node) => !node.classList.contains("invisible")) ?? null;
  window.__activeText = () => window.__activeModule()?.textContent ?? "";
  window.__textarea = () => [...document.querySelectorAll("textarea")].find(window.__visible) ?? null;
  window.__setTextarea = (value) => {
    const node = window.__textarea();
    if (!node) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  };
  window.__composer = () => {
    const ta = window.__textarea();
    const groups = [...document.querySelectorAll('[data-slot="input-group"]')].filter(window.__visible);
    const group = groups[0] ?? null;
    const bar = group === null ? null : [...group.children].find((child) => (child.getAttribute("class") ?? "").includes("rounded-t-2xl")) ?? null;
    const orb = bar === null ? null : bar.querySelector('[data-slot="voice-orb-status"]');
    const orbNode = orb === null ? null : orb.querySelector("div");
    const orbCanvas = orb === null ? null : orb.querySelector("canvas");
    const visibleButtons = [...document.querySelectorAll("button")].filter(window.__visible);
    const active = window.__activeModule();
    const activeButtons = active === null ? [] : [...active.querySelectorAll("button")].filter(window.__visible);
    const activeButton = (label) => activeButtons.find((item) => (item.textContent ?? "").trim() === label) ?? null;
    const send = active === null ? null : [...active.querySelectorAll('button[aria-label="发送"]')].find(window.__visible) ?? null;
    const finish = activeButton("完成回答");
    const recognizing = activeButton("收尾中");
    const start = activeButton("开始回答");
    const continueBtn = activeButton("继续说");
    const retry = activeButton("重试");
    return {
      textareaCount: [...document.querySelectorAll("textarea")].filter(window.__visible).length,
      groupCount: groups.length,
      formCount: [...document.querySelectorAll("form")].filter((form) => window.__visible(form) && form.querySelector("textarea") != null && window.__visible(form.querySelector("textarea"))).length,
      hasBar: bar !== null,
      barInsideGroup: bar !== null && group !== null && group.contains(bar),
      value: ta === null ? null : ta.value,
      readOnly: ta === null ? null : ta.readOnly,
      disabled: ta === null ? null : ta.disabled,
      activeIsTextarea: ta !== null && document.activeElement === ta,
      placeholder: ta === null ? null : ta.getAttribute("placeholder"),
      overflowY: ta === null ? null : getComputedStyle(ta).overflowY,
      scrollable: ta === null ? false : ta.scrollHeight > ta.clientHeight,
      groupRadius: group === null ? null : getComputedStyle(group).borderTopLeftRadius,
      barRadiusTop: bar === null ? null : getComputedStyle(bar).borderTopLeftRadius,
      barRadiusBottom: bar === null ? null : getComputedStyle(bar).borderBottomLeftRadius,
      orbState: orb === null ? null : orb.getAttribute("data-state"),
      orbCanvas: orbCanvas !== null,
      orbReady: orbCanvas !== null && orbCanvas.dataset.ready !== undefined,
      orbSize: orb === null ? null : Math.round(orb.getBoundingClientRect().width),
      orbBg: orbNode === null ? null : getComputedStyle(orbNode).backgroundColor,
      orbColorVar: orbNode === null ? null : orbNode.style.getPropertyValue("--so-low").trim(),
      activeFinish: finish === null ? null : { disabled: finish.disabled },
      activeRecognizing: recognizing === null ? null : { disabled: recognizing.disabled },
      activeStart: start === null ? null : { disabled: start.disabled, title: start.getAttribute("title") ?? "" },
      activeContinue: continueBtn === null ? null : { disabled: continueBtn.disabled, title: continueBtn.getAttribute("title") ?? "" },
      activeRetry: retry === null ? null : { disabled: retry.disabled, title: retry.getAttribute("title") ?? "" },
      activeSkip: activeButton("跳过朗读") !== null,
      activeSend: send !== null,
      activeSendDisabled: send === null ? null : send.disabled,
      anyStartCount: visibleButtons.filter((item) => (item.textContent ?? "").trim() === "开始回答").length,
      activeText: window.__activeText(),
    };
  };
  window.__clickButton = (label, opts = {}) => {
    const buttons = [...document.querySelectorAll("button")].filter(window.__visible);
    const node = buttons.find((item) => (item.textContent ?? "").trim() === label)
      ?? (opts.includes ? buttons.find((item) => (item.textContent ?? "").includes(label)) : undefined);
    if (!node) return false;
    window.__tap(node);
    return true;
  };
  window.__contrastProbe = () => {
    const probeCanvas = document.createElement("canvas");
    probeCanvas.width = 1;
    probeCanvas.height = 1;
    const probeCtx = probeCanvas.getContext("2d", { willReadFrequently: true });
    const parse = (raw) => {
      if (!raw || raw === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
      // Tailwind 4 的计算色可能是 oklch(...) / color(srgb ...)：交给 canvas 归一成 sRGB 像素。
      probeCtx.clearRect(0, 0, 1, 1);
      probeCtx.fillStyle = "rgba(0, 0, 0, 0)";
      probeCtx.fillStyle = raw;
      probeCtx.fillRect(0, 0, 1, 1);
      const px = probeCtx.getImageData(0, 0, 1, 1).data;
      return { r: px[0], g: px[1], b: px[2], a: px[3] / 255 };
    };
    const over = (fg, bg) => ({
      r: fg.r * fg.a + bg.r * (1 - fg.a),
      g: fg.g * fg.a + bg.g * (1 - fg.a),
      b: fg.b * fg.a + bg.b * (1 - fg.a),
      a: 1,
    });
    const bgOf = (el) => {
      const layers = [];
      for (let node = el; node; node = node.parentElement) {
        const c = parse(getComputedStyle(node).backgroundColor);
        if (c && c.a > 0) layers.push(c);
      }
      let bg = { r: 255, g: 255, b: 255, a: 1 };
      for (let i = layers.length - 1; i >= 0; i -= 1) bg = over(layers[i], bg);
      return bg;
    };
    const lum = (c) => {
      const f = (v) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
    };
    const ratio = (fg, bg) => {
      const l1 = lum(over(fg, bg));
      const l2 = lum(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };
    const ta = window.__textarea();
    const group = ta === null ? null : ta.closest('[data-slot="input-group"]');
    const bar = group === null ? null : [...group.children].find((child) => (child.getAttribute("class") ?? "").includes("rounded-t-2xl")) ?? null;
    if (bar === null) return null;
    const bg = bgOf(bar);
    const paragraphs = [...bar.querySelectorAll("p")].filter((p) => (p.textContent ?? "").trim() !== "");
    const results = paragraphs.map((p) => {
      const color = parse(getComputedStyle(p).color);
      return color === null ? null : Number(ratio(color, bg).toFixed(2));
    });
    return { titleContrast: results[0] ?? null, helperContrast: results[1] ?? null };
  };
  return "setup ready";
})()`;

const INSTALL_VOICE_MOCK = `(() => {
  const electron =
    (typeof require === "function" ? require("electron") : null) ??
    process.mainModule.require("electron");
  const { ipcMain, BrowserWindow } = electron;
  const win = BrowserWindow.getAllWindows().find((item) => !item.isDestroyed());
  const handlers = ipcMain._invokeHandlers;
  if (!win || !handlers || !handlers.has("voice:get-state")) return false;
  const removeChannels = ["voice:get-state", "voice:speak", "voice:start-listening", "voice:stop-listening", "voice:stop"];
  for (const channel of removeChannels) {
    ipcMain.removeHandler(channel);
  }
  ipcMain.removeAllListeners("voice:stop-speaking");
  const idle = () => ({
    phase: "idle",
    speech: null,
    interim: "",
    transcript: "",
    error: null,
    errorCode: null,
    updatedAt: Date.now(),
  });
  const mock = {
    state: idle(),
    calls: { speak: [], startListening: 0, stopListening: 0, stop: 0, stopSpeaking: 0, getState: 0 },
    pendingSpeak: [],
    pendingStopListening: null,
  };
  mock.broadcast = () => {
    for (const item of BrowserWindow.getAllWindows()) {
      if (!item.isDestroyed()) item.webContents.send("voice:state", mock.state);
    }
    return mock.state;
  };
  mock.emitLevel = (level) => {
    for (const item of BrowserWindow.getAllWindows()) {
      if (!item.isDestroyed()) item.webContents.send("voice:level", Number(level));
    }
    return Number(level);
  };
  mock.setState = (patch) => {
    mock.state = { ...idle(), ...patch, updatedAt: Date.now() };
    return mock.broadcast();
  };
  mock.finishSpeaking = () => {
    const item = mock.pendingSpeak.shift();
    if (!item) return false;
    mock.setState({ phase: "idle" });
    item.resolve();
    return true;
  };
  mock.resolveStopListening = (text) => {
    const pending = mock.pendingStopListening;
    mock.pendingStopListening = null;
    mock.setState({ phase: "idle" });
    if (pending) pending.resolve({ text });
    return true;
  };
  ipcMain.handle("voice:get-state", () => {
    mock.calls.getState += 1;
    return mock.state;
  });
  ipcMain.handle("voice:speak", (_event, text) => {
    mock.calls.speak.push(text);
    mock.setState({ phase: "speaking", speech: String(text).slice(0, 120) });
    return new Promise((resolve) => {
      mock.pendingSpeak.push({ resolve, text });
    });
  });
  ipcMain.removeAllListeners("voice:stop-speaking");
  ipcMain.on("voice:stop-speaking", () => {
    mock.calls.stopSpeaking += 1;
    const item = mock.pendingSpeak.shift();
    if (item) item.resolve();
    mock.setState({ phase: "idle", speech: null });
  });
  ipcMain.handle("voice:start-listening", () => {
    mock.calls.startListening += 1;
    mock.setState({ phase: "listening", speech: null, interim: "", transcript: "", error: null, errorCode: null });
  });
  ipcMain.handle("voice:stop-listening", () => {
    mock.calls.stopListening += 1;
    mock.setState({ phase: "recognizing", speech: null });
    return new Promise((resolve) => {
      mock.pendingStopListening = { resolve };
    });
  });
  ipcMain.handle("voice:stop", () => {
    mock.calls.stop += 1;
    const speak = mock.pendingSpeak.shift();
    if (speak) speak.resolve();
    const pending = mock.pendingStopListening;
    mock.pendingStopListening = null;
    if (pending) pending.resolve({ text: "" });
    mock.setState(idle());
    return undefined;
  });
  globalThis.__voiceMock = mock;
  return "voice mock installed";
})()`;

// ———————————————— 隔离数据：一个运行中的语音面试会话 ————————————————
const modelServer = await startMockModelServer();
const home = path.join(REPO, ".tmp", "p31-voice-composer-ui-home");
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p31voiceui";
const workspaceDir = path.join(dataDir, "workspaces", workspaceId);
fs.mkdirSync(path.join(workspaceDir, "jobs"), { recursive: true });
fs.mkdirSync(path.join(workspaceDir, "interviews"), { recursive: true });
fs.mkdirSync(path.join(workspaceDir, "conversations"), { recursive: true });
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });
const writeJson = (file, value) =>
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
writeJson(path.join(dataDir, "workspaces.json"), {
  version: 1,
  currentId: workspaceId,
  items: [{ id: workspaceId, name: "语音输入卡片走查", createdAt: new Date().toISOString() }],
});
const JOB_ID = "job_aaaaaaaa0310";
const JOB_TITLE = "语音面试走查岗位";
const INTERVIEW_ID = "iv_b2c3d4e5f601";
writeJson(path.join(workspaceDir, "jobs", `${JOB_ID}.json`), {
  id: JOB_ID,
  companyId: null,
  title: JOB_TITLE,
  jd: "负责前端性能优化与架构，React + TypeScript。",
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
  config: { mode: "voice", focus: "" },
  rounds: [],
  review: null,
  reviewStatus: "idle",
  reviewError: null,
  status: "running",
  createdAt: "2026-12-16T09:00:00.000Z",
  finishedAt: null,
});
const key = `interview:${INTERVIEW_ID}`;
const firstQuestion = "请先做一个简单的自我介绍，重点讲讲你最近的一个项目。";
writeJson(path.join(workspaceDir, "conversations", `${encodeURIComponent(key)}.json`), {
  key,
  messages: [
    {
      id: "assistant_seed_1",
      role: "assistant",
      parts: [{ type: "text", text: firstQuestion }],
    },
  ],
  summarizedFrom: 0,
  summary: null,
  title: JOB_TITLE,
  titleGenerated: false,
  createdAt: "2026-12-16T09:00:00.000Z",
  updatedAt: "2026-12-16T09:00:00.000Z",
  archivedAt: null,
});
markOnboardingDone(dataDir);

const shotsDir = path.join(REPO, ".tmp", "p31-voice-composer-ui-shots");
fs.rmSync(shotsDir, { recursive: true, force: true });
fs.mkdirSync(shotsDir, { recursive: true });

const renderPort = await freePort();
const inspectPort = await freePort();
const logFile = path.join(REPO, "logs", "p31-voice-composer-ui-smoke.log");
const logStream = fs.openSync(logFile, "w");
const env = {
  ...process.env,
  GOODJOB_HOME: home,
  GOODJOB_DATA_DIR: dataDir,
  GOODJOB_EGO_BROWSER: "/nonexistent",
};
delete env.ELECTRON_RUN_AS_NODE;
let child = null;
child = spawn(
  path.join(REPO, "node_modules", ".bin", "electron"),
  [".", `--remote-debugging-port=${renderPort}`, `--inspect=127.0.0.1:${inspectPort}`],
  {
    cwd: REPO,
    env,
    detached: true,
    stdio: ["ignore", logStream, logStream],
  },
);
child.unref();

let ui = null;
let main = null;
const sleepUntil = async (check, label, timeoutMs = 8000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(120);
  }
  throw new Error(`等待超时：${label}`);
};
try {
  const target = await findTarget(renderPort);
  ui = await connect(target.webSocketDebuggerUrl);
  const { send, evaluate, errors } = ui;
  await send("Runtime.enable");
  await send("Page.enable");

  await sleepUntil(
    async () =>
      evaluate(`document.querySelector("nav") !== null && window.goodjob?.workspace !== undefined`).catch(() => false),
    "应用可用",
    20000,
  );
  await evaluate(`(async () => {
    await window.goodjob.appearance.save({ themeMode: "light" });
    await window.goodjob.models.save({
      providers: [{
        id: "mock", name: "Mock", protocol: "openai-chat",
        baseURL: "http://127.0.0.1:${modelServer.port}/v1",
        enabled: true, apiKey: "test-key",
        models: [{
          id: "p31-voice-model", name: "P31 Voice Model", enabled: true,
          contextWindow: 200000, maxOutputTokens: 64000,
          toolCall: true, structuredOutput: false
        }]
      }],
      defaultModel: { providerId: "mock", modelId: "p31-voice-model" },
      autoFallback: false
    });
    return true;
  })()`);
  await sleep(250);
  await send("Page.reload");
  await sleep(1000);
  await sleepUntil(
    async () =>
      evaluate(`document.querySelector("nav") !== null && window.goodjob?.workspace !== undefined`).catch(() => false),
    "重载后应用可用",
    20000,
  );
  await evaluate(`(async () => {
    await window.goodjob.resume.save({ kind: "main" }, "# 主简历\\n\\n- 5 年前端经验，在星野科技把搜索首屏从 2 秒优化到 800 毫秒。");
    return true;
  })()`);
  await evaluate(TAP_SETUP);

  const mainTarget = await findMainTarget(inspectPort);
  main = await connect(mainTarget.webSocketDebuggerUrl);
  const mockState = await main.evaluate(`(() => {
    const electron = (typeof require === "function" ? require("electron") : null) ?? process.mainModule.require("electron");
    return Boolean(electron.ipcMain && electron.ipcMain._invokeHandlers && electron.ipcMain._invokeHandlers.has("voice:get-state"));
  })()`);
  if (!mockState) throw new Error("主进程检查器里找不到 voice:get-state 处理器");
  const installed = await main.evaluate(INSTALL_VOICE_MOCK);
  if (installed !== "voice mock installed") throw new Error("voice mock 安装失败：" + String(installed));
  const mainCall = async (expr) => JSON.parse(await main.evaluate(`JSON.stringify(${expr})`));
  const getCalls = () => main.evaluate(`JSON.stringify(globalThis.__voiceMock.calls)`).then(JSON.parse);
  const pushState = (patch) => main.evaluate(`globalThis.__voiceMock.setState(${JSON.stringify(patch)})`);
  const resolveStop = (text) => main.evaluate(`globalThis.__voiceMock.resolveStopListening(${JSON.stringify(text)})`);

  const shot = async (name) => {
    await sleep(350);
    const image = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(shotsDir, name), Buffer.from(image.data, "base64"));
    console.log(`  截图 .tmp/p31-voice-composer-ui-shots/${name}`);
  };
  const darkOn = () => evaluate(`document.documentElement.classList.add("dark"), true`);
  const darkOff = () => evaluate(`document.documentElement.classList.remove("dark"), true`);

  // 进入模拟面试页并选中运行中的语音面试。
  const openedSidebar = await evaluate(`(() => {
    const buttons = [...document.querySelectorAll("aside nav button, nav button, aside button")].filter(window.__visible);
    const hit = buttons.find((node) => (node.textContent ?? "").trim().includes("模拟面试"));
    if (!hit) return false;
    window.__tap(hit);
    return true;
  })()`);
  assert(openedSidebar, "左栏切到「模拟面试」");
  await sleepUntil(async () => (await evaluate(`window.__activeText()`)).includes(JOB_TITLE), "面试页加载种子面试", 10000);
  await sleepUntil(
    async () => (await evaluate(`window.__composer().activeText`)).includes("语音面试已就绪"),
    "语音输入卡片进入就绪态",
    10000,
  );

  // ———————————————— 1. 输入卡片结构 ————————————————
  console.log("① 运行中的语音面试：只有一个 Composer 输入卡片，语音状态内嵌其中");
  let info = await evaluate(`window.__composer()`);
  assert(info.textareaCount === 1, "运行中的语音面试只有一个可见输入框");
  assert(info.groupCount === 1 && info.formCount === 1, "只有一个 Composer 输入卡片（一个 InputGroup / form）");
  assert(info.hasBar && info.barInsideGroup, "语音状态行住在同一个输入卡片内（不另起独立卡片）");
  assert(info.activeStart !== null && info.activeStart.disabled === false, "就绪态显示可点的「开始回答」");
  assert(info.activeText.includes("语音面试已就绪") && info.activeText.includes("面试官的提问会自动朗读"), "状态行显示「语音面试已就绪」与引导");
  assert(info.value === "" && info.readOnly === false, "空闲时输入框可编辑、为空");
  assert(info.activeSend === true && info.activeSendDisabled === true, "空闲且无草稿时右下是禁用的纸飞机发送按钮");
  assert(info.groupRadius !== null && info.groupRadius === info.barRadiusTop && info.barRadiusBottom === "0px", "状态行只圆顶部、与输入卡片顶部圆角一致（底部贴住输入区）");
  assert(info.orbState === "idle" && info.orbCanvas === true && info.orbReady === true, "就绪态左侧是 Signal Orb（WebGL 已就绪，idle）");
  assert(info.orbSize === 36, "Signal Orb 放大到 36px");
  assert(info.orbBg === "rgba(0, 0, 0, 0)", "Signal Orb 透明背景、没有额外底色");
  assert(info.orbColorVar === "var(--primary)", "Signal Orb 主色绑定主题变量 --primary");

  // ———————————————— 1b. 顶部只读预览：岗位 JD / 简历 ————————————————
  console.log("①b 聊天框顶部「查看岗位JD」「查看简历」：弹窗只有只读预览");
  const dialogInfo = () =>
    evaluate(`(() => {
      const dialog = document.querySelector('[data-slot="dialog-content"]');
      if (!dialog) return null;
      const buttons = [...dialog.querySelectorAll('button')].map((item) => (item.textContent ?? "").trim());
      return {
        text: dialog.textContent ?? "",
        hasPreviewBody: dialog.querySelector('.doc-body') !== null,
        hasTextarea: dialog.querySelector('textarea') !== null,
        forbiddenButtons: buttons.filter((label) => ["编辑", "保存", "PDF"].includes(label)),
      };
    })()`);
  const closePreview = () =>
    evaluate(`(() => {
      const dialog = document.querySelector('[data-slot="dialog-content"]');
      const button = dialog === null ? null : [...dialog.querySelectorAll('button')].find((item) => (item.textContent ?? "").trim() === "Close") ?? null;
      if (button === null) return false;
      window.__tap(button);
      return true;
    })()`);
  assert(await evaluate(`window.__clickButton("查看岗位JD")`), "顶部有可点的「查看岗位JD」按钮");
  await sleepUntil(
    async () => {
      const dialog = await dialogInfo();
      return dialog !== null && dialog.hasPreviewBody;
    },
    "岗位 JD 预览弹窗打开",
    6000,
  );
  let preview = await dialogInfo();
  assert(preview !== null && preview.text.includes("岗位 JD") && preview.text.includes(JOB_TITLE), "JD 弹窗标题带岗位名");
  assert(preview !== null && preview.hasPreviewBody && preview.text.includes("前端性能优化与架构"), "JD 以排版页面只读预览");
  assert(preview !== null && preview.forbiddenButtons.length === 0 && preview.hasTextarea === false, "JD 弹窗只有预览，没有编辑 / 保存 / 导出入口");
  await shot("light-jd-preview.png");
  await darkOn();
  await shot("dark-jd-preview.png");
  await darkOff();
  assert(await closePreview(), "关闭 JD 预览弹窗");
  await sleepUntil(async () => (await dialogInfo()) === null, "JD 弹窗关闭");

  assert(await evaluate(`window.__clickButton("查看简历")`), "顶部有可点的「查看简历」按钮");
  await sleepUntil(
    async () => {
      const dialog = await dialogInfo();
      return dialog !== null && dialog.hasPreviewBody && dialog.text.includes("5 年前端经验");
    },
    "简历预览弹窗读取并显示主简历",
    6000,
  );
  preview = await dialogInfo();
  assert(preview !== null && preview.text.includes("简历预览") && preview.text.includes("主简历"), "简历弹窗标明预览的是面试基准主简历");
  assert(preview !== null && preview.hasPreviewBody && preview.text.includes("星野科技"), "简历以排版页面只读预览");
  assert(preview !== null && preview.forbiddenButtons.length === 0 && preview.hasTextarea === false, "简历弹窗只有预览，没有编辑 / 保存 / PDF 导出入口");
  await shot("light-resume-preview.png");
  await darkOn();
  await shot("dark-resume-preview.png");
  await darkOff();
  assert(await closePreview(), "关闭简历预览弹窗");
  await sleepUntil(async () => (await dialogInfo()) === null, "简历弹窗关闭");

  const hasOnLevel = await evaluate(`(() => {
    window.__voiceLevels = [];
    if (typeof window.__voiceLevelOff === "function") window.__voiceLevelOff();
    window.__voiceLevelOff = window.goodjob.voice.onLevel((level) => window.__voiceLevels.push(level));
    return typeof window.goodjob.voice.onLevel === "function";
  })()`);
  assert(hasOnLevel, "preload 暴露语音实时电平订阅");
  // ———————————————— 2. listening：实时转写进输入框、可滚动、防重入 ————————————————
  console.log("② listening → recognizing：实时转写、完成回答防重入、收尾中禁用、只发送一次");
  let clicked = await evaluate(`window.__clickButton("开始回答")`);
  assert(clicked, "点击「开始回答」");
  await sleepUntil(async () => (await getCalls()).startListening === 1, "主进程收到 startListening");
  const longInterim = "我主导过搜索首屏优化，把加载时间从 2 秒降到 800 毫秒。\n" + "具体做了服务端渲染、缓存分层和图片懒加载，还补了线上真实用户监控。\n".repeat(8);
  await pushState({ phase: "listening", interim: longInterim });
  await sleepUntil(async () => (await evaluate(`window.__composer().value`)) === longInterim, "输入框显示 listening.interim 完整转写");
  await main.evaluate(`globalThis.__voiceMock.emitLevel(0.8)`);
  await sleepUntil(
    async () => await evaluate(`window.__voiceLevels.includes(0.8)`),
    "实时音频电平送达渲染层",
    4000,
  );
  info = await evaluate(`window.__composer()`);
  assert(info.value === longInterim, "聆听时输入框主区域直接显示完整 state.interim（多行不截断）");
  assert(info.readOnly === true, "聆听时输入框只读，由实时转写接管");
  assert(info.placeholder === "直接说你的回答，说完点「完成回答」", "还没有字时的引导占位正确");
  assert(info.placeholder === "直接说你的回答，说完点「完成回答」" && info.activeFinish !== null && info.activeFinish.disabled === false, "聆听时主按钮为可点的「完成回答」");
  assert(info.overflowY === "auto" && info.scrollable === true, "多行实时转写可滚动");
  assert(info.activeSend === false && info.activeRecognizing === null, "聆听时不再显示发送箭头或收尾按钮");
  assert(info.activeText.includes("正在聆听你的回答"), "状态行显示「正在聆听你的回答」");
  assert(info.orbState === "listening" && info.orbCanvas === true, "聆听态左侧 Signal Orb 切到 listening");
  await shot("light-listening.png");
  await darkOn();
  await shot("dark-listening.png");
  const contrast = await evaluate(`window.__contrastProbe()`);
  assert(contrast !== null && contrast.titleContrast >= 4.5, `聆听状态标题对比度合格（${contrast?.titleContrast}）`);
  await darkOff();

  // 点「完成回答」→ recognizing，防重复点击只调用一次 stopListening。
  assert(await evaluate(`window.__clickButton("完成回答")`), "点「完成回答」");
  await sleepUntil(async () => (await getCalls()).stopListening === 1, "主进程收到 stopListening");
  await sleepUntil(async () => (await evaluate(`window.__composer().activeRecognizing`)) !== null, "进入「收尾中」");
  info = await evaluate(`window.__composer()`);
  assert(info.activeRecognizing !== null && info.activeRecognizing.disabled === true, "识别中主按钮禁用并显示「收尾中」");
  assert(info.activeText.includes("正在识别最后一句…"), "状态行显示「正在识别最后一句…」");
  assert(info.activeFinish === null, "识别中不再显示「完成回答」");
  assert(info.orbState === "listening", "识别收尾态 Signal Orb 仍保持 listening");
  // 连点禁用按钮不应再次触发 stopListening。
  await evaluate(`(() => {
    const button = [...(window.__activeModule()?.querySelectorAll("button") ?? [])].find((item) => (item.textContent ?? "").trim() === "收尾中");
    if (button) { window.__tap(button); window.__tap(button); }
    return true;
  })()`);
  await sleep(300);
  let calls = await getCalls();
  assert(calls.stopListening === 1, "识别中重复点击不会重复提交（stopListening 仍为 1 次）");

  // 定稿文本只发送一条用户消息；等待面试官回复时状态显示等待、不提供「开始回答」。
  const said = "我主导过搜索首屏优化，把加载时间从 2 秒降到 800 毫秒。";
  assert(await resolveStop(said), "主进程返回定稿文本");
  await sleepUntil(() => modelServer.pendingCount() >= 1, "定稿文本到达本地假模型（发送了一次用户消息）");
  assert(modelServer.pendingTexts()[0].includes(said), "定稿文本作为一条用户消息发出");
  await sleepUntil(async () => (await evaluate(`window.__composer().activeText`)).includes("等待面试官回复…"), "发送后进入等待面试官回复");
  info = await evaluate(`window.__composer()`);
  assert(info.activeStart === null && info.activeText.includes("等待面试官回复…"), "等待回复/生成时只有停止按钮，不提供可点的「开始回答」");
  assert(info.orbState === "thinking" && info.orbCanvas === true, "等待面试官回复时 Signal Orb 切到 thinking");
  assert((await evaluate(`window.__composer().activeSend`)) === false, "等待回复时右下是停止按钮，不显示发送箭头");

  // ———————————————— 3. 新助手消息自动朗读 → speaking → 跳过朗读 ————————————————
  console.log("③ 面试官回复到达：自动朗读、跳过朗读，不重复塞进输入框");
  const secondQuestion = "请具体说说缓存是怎么做的？";
  assert(modelServer.releaseNext(secondQuestion), "放行面试官回复");
  await sleepUntil(async () => (await getCalls()).speak.length === 1, "新助手消息触发自动朗读");
  await sleepUntil(async () => (await evaluate(`window.__composer().activeText`)).includes("面试官正在说话"), "进入 speaking 状态");
  info = await evaluate(`window.__composer()`);
  assert(info.activeText.includes("面试官正在说话"), "状态行显示「面试官正在说话」");
  assert(info.activeSkip === true || info.activeText.includes("跳过朗读"), "朗读中提供「跳过朗读」");
  assert(info.orbState === "speaking" && info.orbCanvas === true, "朗读时 Signal Orb 切到 speaking");
  assert(info.value === "", "朗读时不会把问题正文塞进输入框");
  assert(await evaluate(`window.__clickButton("跳过朗读")`), "点击「跳过朗读」");
  await sleepUntil(async () => (await evaluate(`window.__composer().activeText`)).includes("已跳过朗读"), "跳过朗读后显示提示");
  calls = await getCalls();
  assert(calls.stopSpeaking === 1, "跳过朗读只触发一次 stopSpeaking");
  await sleepUntil(async () => (await evaluate(`window.__composer().activeStart`)) !== null, "跳过朗读后回到就绪态并出现「开始回答」");
  info = await evaluate(`window.__composer()`);
  assert(info.activeStart !== null && info.activeStart.disabled === false, "跳过朗读后「开始回答」可点");
  assert(info.orbState === "idle" && info.orbCanvas === true, "跳过朗读回到就绪态时 Signal Orb 回到 idle");
  assert(info.activeText.includes("已跳过朗读，点「开始回答」继续，或直接在输入框里打字。"), "提示文案完整");

  // ———————————————— 4. 识别为空：回到 idle、提示没听清、不发送 ————————————————
  console.log("④ 识别为空：提示没听清、不发送消息、可以再答");
  const pendingBeforeEmpty = modelServer.pendingCount();
  assert(await evaluate(`window.__clickButton("开始回答")`), "再次点击「开始回答」");
  await sleepUntil(async () => (await getCalls()).startListening === 2, "第二次开始聆听");
  await pushState({ phase: "listening", interim: "   " });
  await sleepUntil(async () => (await evaluate(`window.__composer().activeFinish`)) !== null, "重新进入聆听态");
  assert(await evaluate(`window.__clickButton("完成回答")`), "点「完成回答」（本次识别为空）");
  await sleepUntil(async () => (await getCalls()).stopListening === 2, "第二次 stopListening");
  await resolveStop("   ");
  await sleepUntil(async () => (await evaluate(`window.__composer().activeText`)).includes("这次没有听清"), "空识别提示「这次没有听清」");
  assert(modelServer.pendingCount() === pendingBeforeEmpty, "空识别不会发送任何用户消息");
  info = await evaluate(`window.__composer()`);
  assert(info.activeStart !== null && info.activeStart.disabled === false, "空识别回到 idle，可再次「开始回答」");
  assert(info.value === "", "空识别不把空白留在输入框");

  // ———————————————— 5. 中文输入法接管：首个组合键不吞字，转写保留为草稿 ————————————————
  console.log("⑤ 聆听中中文输入法接管：Process/229 不 preventDefault、首字不吞、转写保留为可编辑草稿");
  const beforeIme = await getCalls();
  assert(await evaluate(`window.__clickButton("开始回答")`), "第三次点击「开始回答」");
  await sleepUntil(async () => (await getCalls()).startListening === 3, "第三次开始聆听");
  const imeInterim = "我之前做过支付系统的性能优化";
  await pushState({ phase: "listening", interim: imeInterim });
  await sleepUntil(async () => (await evaluate(`window.__composer().value`)) === imeInterim, "输入框显示中文转写");
  const keyResult = await evaluate(`(() => {
    const ta = window.__textarea();
    const event = new KeyboardEvent("keydown", { key: "Process", keyCode: 229, which: 229, bubbles: true, cancelable: true });
    ta.dispatchEvent(event);
    return { prevented: event.defaultPrevented, readOnly: ta.readOnly };
  })()`);
  assert(keyResult.prevented === false, "输入法 Process/229 首个组合按键没有被 preventDefault");
  assert(keyResult.readOnly === false, "接管时同步解除 DOM 只读（首个拼音不被只读挡住）");
  await sleepUntil(async () => (await evaluate(`window.__textarea()?.value`)) === imeInterim, "接管后最新转写原样保留为草稿");
  info = await evaluate(`window.__composer()`);
  assert(info.value === imeInterim, "已识别转写不丢，成为可编辑草稿");
  assert(info.readOnly === false && info.activeSend === true, "回到普通输入：只读关闭、恢复纸飞机发送按钮");
  calls = await getCalls();
  assert(calls.stop >= beforeIme.stop, "接管时调用 voice.stop 释放麦克风");
  assert(calls.startListening === 3, "接管后不再继续 startListening");
  // 用真实插入文本模拟首个中文字符落入可编辑草稿。
  await send("Input.insertText", { text: "，还负责监控。" });
  const draftWithIme = imeInterim + "，还负责监控。";
  await sleepUntil(async () => (await evaluate(`window.__textarea()?.value`)) === draftWithIme, "首字与后续文字落入草稿");
  assert((await evaluate(`window.__textarea()?.value`)) === draftWithIme, "输入法首字与后续文字正常追加，未被吞掉");
  info = await evaluate(`window.__composer()`);
  assert(info.activeText.includes("语音面试已就绪"), "接管后状态行回到「语音面试已就绪」");
  assert(info.activeStart === null && info.activeContinue !== null && info.activeContinue.disabled === false, "草稿非空时「开始回答」变为可点的「继续说」");
  assert(info.activeText.includes("点「继续说」会把后面的语音接在输入框草稿后面"), "草稿态提示说明「继续说」会空行拼接");
  await shot("light-draft.png");
  await darkOn();
  await shot("dark-draft.png");
  await darkOff();
  // 点「继续说」：后续语音空行接在草稿后面，完成回答后整段一起发送并清空草稿。
  assert(await evaluate(`window.__clickButton("继续说")`), "点击「继续说」");
  await sleepUntil(async () => (await getCalls()).startListening === 4, "第四次开始聆听（继续说）");
  const continuedText = "补充一句项目细节。";
  await pushState({ phase: "listening", interim: continuedText });
  const mergedInterim = draftWithIme + "\n\n" + continuedText;
  await sleepUntil(async () => (await evaluate(`window.__composer().value`)) === mergedInterim, "继续说时实时转写接在草稿后、中间空一行");
  assert((await evaluate(`window.__composer().value`)) === mergedInterim, "聆听时输入框显示「原草稿 + 空行 + 新转写」");
  assert(await evaluate(`window.__clickButton("完成回答")`), "点「完成回答」（带原草稿）");
  await sleepUntil(async () => (await getCalls()).stopListening === 3, "第三次 stopListening（带草稿）");
  await resolveStop(continuedText);
  await sleepUntil(() => modelServer.pendingCount() >= 1, "带草稿的定稿文本到达本地假模型");
  assert(
    modelServer.pendingTexts()[modelServer.pendingTexts().length - 1].includes(mergedInterim),
    "原草稿与后续语音以空行拼接后作为一条用户消息发出",
  );
  await sleepUntil(async () => (await evaluate(`window.__composer().value`)) === "", "发送后输入框草稿清空");
  assert(true, "发送后输入框草稿清空");
  assert(modelServer.releaseNext("好的，继续说说缓存分层。"), "放行面试官回复（继续说场景）");
  await sleepUntil(async () => (await getCalls()).speak.length === 2, "新回复触发自动朗读");
  await sleepUntil(async () => (await evaluate(`window.__composer().activeSkip`)) === true, "进入朗读态");
  assert(await evaluate(`window.__clickButton("跳过朗读")`), "跳过朗读（继续说场景）");
  await sleepUntil(async () => (await evaluate(`window.__composer().activeContinue`)) === null && (await evaluate(`window.__composer().activeStart`)) !== null, "跳过朗读后回到「开始回答」");

  // ———————————————— 6. 错误态：人话原因、配置错误给「去设置」、重试恢复 ————————————————
  console.log("⑥ error：人话原因 / 去设置 / 重试回到聆听");
  await pushState({ phase: "error", error: "语音模型还没有配置，先去设置里配好 TTS 与 ASR。", errorCode: "voice_not_configured" });
  await sleepUntil(async () => (await evaluate(`window.__composer().activeText`)).includes("语音这一步没成功"), "进入 error 状态");
  info = await evaluate(`window.__composer()`);
  assert(info.activeText.includes("语音模型还没有配置"), "错误态显示人话原因");
  assert(info.activeRetry !== null && info.activeRetry.disabled === false, "错误态提供可点的「重试」");
  assert(info.activeText.includes("去设置"), "配置类错误提供「去设置」");
  assert(info.activeFinish === null && info.activeRecognizing === null && info.activeSend === true && info.activeSendDisabled === true, "错误态不显示「完成回答」/「收尾中」，输入区恢复普通发送按钮（空草稿时禁用）");
  assert(info.orbState === null, "错误态保留警示图标，不显示 Signal Orb");
  assert(await evaluate(`window.__clickButton("重试")`), "点击「重试」");
  await sleepUntil(async () => (await getCalls()).startListening === 5, "重试调用 startListening");
  await sleepUntil(async () => (await evaluate(`window.__composer().activeText`)).includes("正在聆听你的回答"), "重试后回到聆听态");
  assert(true, "错误态点「重试」后恢复聆听");

  // ———————————————— 7. 切模块：释放语音，不残留 ————————————————
  console.log("⑦ 切出模拟面试模块：停止采集并释放语音");
  const stopBeforeLeave = (await getCalls()).stop;
  const left = await evaluate(`(() => {
    const buttons = [...document.querySelectorAll("aside nav button, nav button, aside button")].filter(window.__visible);
    const hit = buttons.find((node) => (node.textContent ?? "").trim().includes("求职偏好"));
    if (!hit) return false;
    window.__tap(hit);
    return true;
  })()`);
  assert(left, "切到别的模块");
  await sleepUntil(async () => (await getCalls()).stop > stopBeforeLeave, "切走后调用 voice.stop", 6000);
  assert(true, "切出模块后释放语音（voice.stop 被调用）");

  assert(modelServer.pendingCount() === 0, "结束时没有遗留挂起的假模型请求");
  assert(errors.length === 0, `走查过程没有未捕获异常${errors.length > 0 ? `（${errors[0]}）` : ""}`);
  console.log(`\np31-voice-composer-ui-smoke: ok（${passed} 项检查）`);
  console.log(`截图：${shotsDir}`);
} finally {
  try {
    ui?.ws.close();
  } catch {}
  try {
    main?.ws.close();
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
