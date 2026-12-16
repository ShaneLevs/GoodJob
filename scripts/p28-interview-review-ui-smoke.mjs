/**
 * P28 复盘评价升级 UI 冒烟（隔离实例 + CDP，本地假模型，不连真实模型）。
 *
 * 覆盖规格 §3 / §5 的界面与交互状态：
 * 1. 进行中：两栏、无复盘卡、列表「进行中」、输入可用；
 * 2. 生成中：右栏「复盘生成中…」占位（无假分数）、列表「复盘中」、输入禁用与占位文案、
 *    「结束并出总评」不再显示；
 * 3. 完成：结构化复盘卡（复盘总评 / 综合参考分 / AI 参考提示 / overall / 四维含未考察到灰态 /
 *    证据引用 / 逐题判定徽标 / summary / gaps / 参考回答思路默认折叠并可展开 / 亮点风险建议）、
 *    列表参考分徽标、输入恢复与占位文案、可继续追问且不改写分数；
 * 4. 失败：右栏人话原因 +「重试」、列表「复盘失败」、输入禁用与对应占位；点重试 → 生成中 →
 *    成功进入完成态，期间无半成品评分；
 * 5. 旧记录：旧 Markdown 总评仍走旧样式，不展示四维结构、不出现重新评估入口；
 *    无有效回答的复盘 record score=null 显示「未评分」与四维「未考察到」；
 * 6. 浅色 / 深色截图 + 右栏拖拽宽度变化不溢出检查，截图保存在 .tmp/p28-review-ui-shots/。
 *
 * 用法：pnpm build && node scripts/p28-interview-review-ui-smoke.mjs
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

function countToolCalls(body, name) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  let count = 0;
  for (const message of messages) {
    if (!Array.isArray(message?.tool_calls)) continue;
    for (const call of message.tool_calls) {
      if (call?.function?.name === name) count += 1;
    }
  }
  return count;
}

function buildMockReview(promptText) {
  const uniqueRoundNos = [
    ...new Set([...promptText.matchAll(/roundNo=(\d+)/g)].map((match) => Number(match[1]))),
  ];
  if (uniqueRoundNos.length === 0) {
    return {
      score: null,
      overall: "本场没有可复盘的问答。",
      strengths: [],
      weaknesses: [],
      suggestions: [],
      dimensions: [
        { id: "expression", name: "表达", score: null, comment: "本场未考察到：没有有效回答。", evidence: [] },
        { id: "depth", name: "深度", score: null, comment: "本场未考察到：没有有效回答。", evidence: [] },
        { id: "structure", name: "结构", score: null, comment: "本场未考察到：没有有效回答。", evidence: [] },
        { id: "match", name: "岗位匹配", score: null, comment: "本场未考察到：没有有效回答。", evidence: [] },
      ],
      roundAssessments: [],
    };
  }
  const firstNo = uniqueRoundNos[0];
  const lastNo = uniqueRoundNos.at(-1);
  return {
    score: 86,
    overall: "整体表达清楚、有项目数据；最值得改进的是补充量化结果与方案取舍说明。",
    strengths: ["表达清楚", "有项目数据"],
    weaknesses: ["反驳追问时略慢", "第 2 题缺少量化结果"],
    suggestions: ["准备一个失败复盘案例", "用 STAR 重写第 2 题，补充个人行动与结果数字"],
    dimensions: [
      {
        id: "expression",
        name: "表达",
        score: 84,
        comment: "表达清楚，能先给结论。",
        evidence: [{ roundNo: firstNo, quote: "负责编辑器核心模块。" }],
      },
      {
        id: "depth",
        name: "深度",
        score: 82,
        comment: "项目细节较充分，取舍说明还可再展开。",
        evidence: [{ roundNo: firstNo, quote: "负责编辑器核心模块。", note: "有明确职责" }],
      },
      {
        id: "structure",
        name: "结构",
        score: 86,
        comment: "回答结构稳定，顺序清楚。",
        evidence: [{ roundNo: lastNo, quote: "做过企业知识库项目。" }],
      },
      {
        id: "match",
        name: "岗位匹配",
        score: null,
        comment: "本场未考察到：没有针对 JD 核心要求的具体回答证据。",
        evidence: [],
      },
    ],
    roundAssessments: uniqueRoundNos.map((roundNo, index) => ({
      roundNo,
      verdict: index === 0 ? "strong" : "mixed",
      summary: `第 ${roundNo} 题/轮复盘：表达清楚，下一次补充量化结果与取舍。`,
      gaps: index === 0 ? [] : ["缺少量化结果", "缺少方案权衡"],
      ...(index === 1
        ? {
            referenceAnswer:
              "参考回答思路（不是标准答案）：基于真实项目用 STAR 重排，补上个人行动与结果数字。",
          }
        : {}),
    })),
  };
}

function startModelServer() {
  const pendingEvaluator = [];
  let lastChatSystem = "";

  const respondCompletion = (res, content) => {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(
      JSON.stringify({
        id: `chatcmpl-p28eval-${Date.now()}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: "p28-review-model",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 200, completion_tokens: 300, total_tokens: 500 },
      }),
    );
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
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const promptText = messages
          .map((message) =>
            typeof message.content === "string"
              ? message.content
              : JSON.stringify(message.content ?? ""),
          )
          .join("\n");
        if (!promptText.includes("独立复盘评估器")) {
          // 自动标题等其他非流式文本调用：返回普通文本，不当作复盘评估器。
          respondCompletion(res, "模拟面试复盘");
          return;
        }
        pendingEvaluator.push({ res, review: buildMockReview(promptText) });
        return;
      }

      const messages = Array.isArray(body.messages) ? body.messages : [];
      const systemMessage = messages.find((message) => message.role === "system");
      if (systemMessage !== undefined) {
        lastChatSystem =
          typeof systemMessage.content === "string"
            ? systemMessage.content
            : JSON.stringify(systemMessage.content ?? "");
      }
      const lastUser = lastUserText(body);
      const roundLogs = countToolCalls(body, "interview_round_log");
      const finishes = countToolCalls(body, "interview_finish");

      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      const base = () => ({
        id: `chatcmpl-p28ui-${Date.now()}`,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "p28-review-model",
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
      const finish = (reason) => {
        push({}, reason);
        res.write("data: [DONE]\n\n");
        res.end();
      };
      const toolCall = (name, args, delay = 80) => {
        setTimeout(() => {
          push({
            tool_calls: [
              {
                index: 0,
                id: `call_${name}_${Date.now()}`,
                type: "function",
                function: { name, arguments: JSON.stringify(args) },
              },
            ],
          });
          finish("tool_calls");
        }, delay);
      };
      const text = (content, delay = 80) => {
        setTimeout(() => {
          push({ content });
          finish("stop");
        }, delay);
      };

      if (finishes > 0) {
        if (lastUser.includes("我选择提前结束")) {
          text("面试结束，复盘正在生成。");
        } else {
          text("基于已保存的复盘：建议按复盘第 2 题补充真实项目数字，复盘分数保持不变。");
        }
        return;
      }
      if (lastUser.includes("我选择提前结束")) {
        toolCall("interview_finish", {}, 60);
        return;
      }
      if (lastUser.includes("自由提问")) {
        if (roundLogs === 0) {
          toolCall(
            "interview_round_log",
            {
              question: "请先做个自我介绍。",
              followUps: ["能展开讲讲你的项目吗？", "结果怎么量化？"],
              answer: "做过企业知识库项目。",
            },
            200,
          );
        } else if (roundLogs === 1) {
          toolCall(
            "interview_round_log",
            {
              question: "说说你最有成就的一个项目。",
              followUps: ["最大的难点是什么？"],
              answer: "负责检索链路，命中率提升到 82%。",
            },
            120,
          );
        } else {
          text("（等待候选人回答，或点「结束并出总评」）");
        }
        return;
      }
      text("好的。");
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        server,
        port: typeof address === "object" && address !== null ? address.port : 0,
        pendingCount: () => pendingEvaluator.length,
        releaseNext: () => {
          const item = pendingEvaluator.shift();
          if (item !== undefined) respondCompletion(item.res, JSON.stringify(item.review));
          return item !== undefined;
        },
        lastChatSystem: () => lastChatSystem,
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

// ———————————————— 隔离数据（预置失败 / 旧记录 / 空场次） ————————————————

const modelServer = await startModelServer();
const home = path.join(REPO, ".tmp", "p28-review-ui-home");
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p28review";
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
      items: [{ id: workspaceId, name: "复盘走查", createdAt: new Date().toISOString() }],
    },
    null,
    2,
  )}\n`,
  { mode: 0o600 },
);

const writeJson = (file, value) =>
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });

const seedJobId = "job_aaaaaaaaaaaa";
writeJson(path.join(workspaceDir, "jobs", `${seedJobId}.json`), {
  id: seedJobId,
  companyId: null,
  title: "复盘状态测试岗位",
  jd: "# JD\n\n- 负责前端性能优化\n- 要求跨端经验",
  url: "",
  createdAt: "2026-12-16T00:00:00.000Z",
  updatedAt: "2026-12-16T00:00:00.000Z",
});

const failedId = "iv_aaaaaaaaaaaa";
writeJson(path.join(workspaceDir, "interviews", `${failedId}.json`), {
  id: failedId,
  jobId: seedJobId,
  resumeRef: "main/resume.md",
  config: { format: "followup", rounds: 2, mode: "text", focus: "" },
  rounds: [{ no: 1, question: "失败前的题", answer: "我负责核心模块。", followUps: [] }],
  review: null,
  reviewStatus: "failed",
  reviewError: "服务异常或超时：模型服务暂时不可用（HTTP 500），请稍后重试。",
  status: "finished",
  createdAt: "2026-12-16T02:00:00.000Z",
  finishedAt: "2026-12-16T02:10:00.000Z",
});

const legacyId = "iv_bbbbbbbbbbbb";
writeJson(path.join(workspaceDir, "interviews", `${legacyId}.json`), {
  id: legacyId,
  jobId: seedJobId,
  resumeRef: "main/resume.md",
  config: { rounds: 2, mode: "text" },
  rounds: [
    {
      no: 1,
      question: "旧记录题目",
      answer: "旧记录回答",
      note: "旧记录小结",
      followUps: ["旧追问"],
    },
  ],
  review: {
    score: 72,
    overall: "## 旧版总评\n\n这是旧 Markdown 总评。",
    strengths: ["旧亮点"],
    weaknesses: ["旧风险"],
    suggestions: ["旧建议"],
  },
  status: "finished",
  createdAt: "2026-12-16T01:00:00.000Z",
  finishedAt: "2026-12-16T01:10:00.000Z",
});

const blankId = "iv_cccccccccccc";
writeJson(path.join(workspaceDir, "interviews", `${blankId}.json`), {
  id: blankId,
  jobId: seedJobId,
  resumeRef: "main/resume.md",
  config: { format: "followup", rounds: 2, mode: "text", focus: "" },
  rounds: [],
  review: {
    score: null,
    overall: "本场没有可复盘的问答。",
    strengths: [],
    weaknesses: [],
    suggestions: [],
    dimensions: [
      { id: "expression", name: "表达", score: null, comment: "本场未考察到：没有有效回答。", evidence: [] },
      { id: "depth", name: "深度", score: null, comment: "本场未考察到：没有有效回答。", evidence: [] },
      { id: "structure", name: "结构", score: null, comment: "本场未考察到：没有有效回答。", evidence: [] },
      { id: "match", name: "岗位匹配", score: null, comment: "本场未考察到：没有有效回答。", evidence: [] },
    ],
    roundAssessments: [],
  },
  reviewStatus: "ready",
  reviewError: null,
  status: "finished",
  createdAt: "2026-12-16T03:00:00.000Z",
  finishedAt: "2026-12-16T03:10:00.000Z",
});

markOnboardingDone(dataDir);

const shotsDir = path.join(REPO, ".tmp", "p28-review-ui-shots");
fs.rmSync(shotsDir, { recursive: true, force: true });
fs.mkdirSync(shotsDir, { recursive: true });

const port = await freePort();
const logFile = path.join(REPO, "logs", "p28-review-ui-smoke.log");
const logStream = fs.openSync(logFile, "w");
const env = {
  ...process.env,
  GOODJOB_HOME: home,
  GOODJOB_DATA_DIR: dataDir,
  GOODJOB_EGO_BROWSER: "/nonexistent",
};
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(
  path.join(REPO, "node_modules", ".bin", "electron"),
  [".", `--remote-debugging-port=${port}`],
  {
    cwd: REPO,
    env,
    detached: true,
    stdio: ["ignore", logStream, logStream],
  },
);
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
    let node = el;
    while (node && node !== document.body) {
      const style = getComputedStyle(node);
      if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none") return false;
      node = node.parentElement;
    }
    return (el.getClientRects?.().length ?? 0) > 0;
  };
  window.__activeModule = () =>
    [...document.querySelectorAll("main > div")].find((node) => !node.classList.contains("invisible")) ?? null;
  window.__activeText = () => window.__activeModule()?.textContent ?? "";
  window.__card = (needle) =>
    [...document.querySelectorAll("div.rounded-2xl.bg-card")]
      .filter((node) => window.__visible(node) && (node.textContent ?? "").includes(needle))
      .at(-1) ?? null;
  window.__cardText = (needle) => window.__card(needle)?.textContent ?? "";
  window.__textarea = () => [...document.querySelectorAll("textarea")].find(window.__visible) ?? null;
  window.__clickButton = (text, opts = {}) => {
    const root = opts.within
      ? [...document.querySelectorAll(opts.within)].find(
          (node) => !opts.title || (node.textContent ?? "").includes(opts.title),
        )
      : document;
    if (!root) return "no-root";
    const buttons = [...root.querySelectorAll("button")].filter(window.__visible);
    const node =
      buttons.find((item) => (item.textContent ?? "").trim() === text) ??
      (opts.includes
        ? buttons.find((item) => (item.textContent ?? "").includes(text))
        : undefined);
    if (!node) return "no-button";
    window.__tap(node);
    return "ok";
  };
  window.__clickCardButton = (needle, text) => {
    const card = window.__card(needle);
    if (!card) return "no-card";
    const button = [...card.querySelectorAll("button")].find(
      (item) => window.__visible(item) && (item.textContent ?? "").trim() === text,
    );
    if (!button) return "no-button";
    window.__tap(button);
    return "ok";
  };
  window.__rows = () =>
    [...document.querySelectorAll("button")].filter(
      (item) => window.__visible(item) && (item.textContent ?? "").includes("复盘状态测试岗位"),
    );
  window.__clickRow = (matcher) => {
    const row = window.__rows().find((item) => {
      const text = item.textContent ?? "";
      if (matcher.badge !== undefined && !text.includes(matcher.badge)) return false;
      if (matcher.progress !== undefined && !text.includes(matcher.progress)) return false;
      if (matcher.all !== undefined) return matcher.all.every((part) => text.includes(part));
      return true;
    });
    if (!row) return false;
    window.__tap(row);
    return true;
  };
  window.__setTextarea = (value) => {
    const node = window.__textarea();
    if (!node) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
    setter.call(node, value);
    node.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  };
  return "setup ready";
})()`;

let client = null;
try {
  const target = await findTarget(port);
  client = await connect(target);
  const { send, evaluate, errors } = client;
  await send("Runtime.enable");
  await send("Page.enable");

  const waitFor = async (expression, timeoutMs = 15000, interval = 150) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        if (await evaluate(expression)) return true;
      } catch {}
      await sleep(interval);
    }
    return false;
  };
  const waitCondition = async (check, label, timeoutMs = 15000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await check()) return;
      await sleep(100);
    }
    throw new Error(`等待超时：${label}`);
  };
  const install = async () => {
    await evaluate(TAP_SETUP);
  };
  const shot = async (name) => {
    await sleep(350);
    const image = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(shotsDir, name), Buffer.from(image.data, "base64"));
  };
  const textareaState = () =>
    evaluate(`(() => {
      const node = window.__textarea();
      return {
        exists: Boolean(node),
        disabled: node?.disabled === true,
        placeholder: node?.getAttribute("placeholder") ?? "",
        value: node?.value ?? "",
      };
    })()`);

  for (let i = 0; i < 100; i += 1) {
    const ready = await evaluate(
      `document.querySelector("nav") !== null && window.goodjob?.workspace !== undefined`,
    ).catch(() => false);
    if (ready) break;
    await sleep(400);
  }
  await install();
  await evaluate(`document.documentElement.classList.remove("dark")`);
  await sleep(500);

  // 配置本地假模型（同时供面试官聊天与独立复盘评估器使用），并保存主简历。
  await evaluate(`window.goodjob.models.save({
    providers: [{
      id: "mock",
      name: "Mock",
      protocol: "openai-chat",
      baseURL: "http://127.0.0.1:${modelServer.port}/v1",
      enabled: true,
      apiKey: "test-key",
      models: [{
        id: "p28-review-model", name: "P28 Review Model", enabled: true,
        contextWindow: 200000, maxOutputTokens: 64000,
        toolCall: true, structuredOutput: false
      }]
    }],
    defaultModel: { providerId: "mock", modelId: "p28-review-model" },
    autoFallback: false
  })`);
  await sleep(250);
  await send("Page.reload");
  await sleep(1200);
  await waitFor(`document.querySelector("nav") !== null && window.goodjob?.workspace !== undefined`, 15000, 300);
  await install();
  await evaluate(`document.documentElement.classList.remove("dark")`);
  await sleep(600);
  await evaluate(
    `window.goodjob.resume.save({ kind: "main" }, "# 主简历\\n\\n- 负责编辑器性能优化，首屏从 2s 降到 800ms")`,
  );

  // 新建一场自由提问面试（在进入面试页之前创建，进入时默认选中进行中的那一场）。
  const createdFree = await evaluate(`window.goodjob.interviews.create({
    jobId: ${JSON.stringify(seedJobId)},
    format: "free",
    mode: "text"
  })`);
  const freeId = createdFree.id;

  // 切换到左栏「模拟面试」。
  const enterInterviewPage = await evaluate(`(() => {
    const button = [...document.querySelectorAll("button")].find((item) =>
      window.__visible(item) && (item.textContent ?? "").trim() === "模拟面试",
    );
    if (!button) return false;
    window.__tap(button);
    return true;
  })()`);
  assert(enterInterviewPage, "能从左栏进入模拟面试页");
  if (!(await waitFor(`window.__activeText().includes("结束并出总评")`, 12000))) {
    throw new Error("面试页没有进入进行中状态");
  }
  if (
    !(await waitFor(
      `window.goodjob.interviews.list().then((list) => {
        const item = list.find((entry) => entry.id === ${JSON.stringify(freeId)});
        return item && item.rounds.length >= 2 && item.status === "running";
      })`,
      15000,
      200,
    ))
  ) {
    throw new Error("新面试没有完成 2 轮落账");
  }
  await sleep(400);

  // ———————————————— 1. 进行中 ————————————————
  const runningState = await evaluate(`(() => {
    const text = window.__activeText();
    return {
      hasFinish: text.includes("结束并出总评"),
      rowBadge: window.__rows().some((row) => row.textContent.includes("进行中") && row.textContent.includes("已记录 2 题")),
      noReviewCard: window.__card("复盘总评") === null && window.__card("复盘生成中") === null,
      cardCount: document.querySelectorAll("div.rounded-2xl.bg-card").length,
    };
  })()`);
  assert(runningState.hasFinish, "进行中显示「结束并出总评」按钮");
  assert(runningState.rowBadge, "进行中列表行显示「进行中」徽标");
  assert(runningState.noReviewCard, "进行中不显示复盘卡（两栏）");
  const runningInput = await textareaState();
  assert(!runningInput.disabled && runningInput.placeholder.includes("回答面试官的问题"), "进行中输入可用并显示回答占位提示");

  // ———————————————— 2. 点击结束 -> 生成中占位 ————————————————
  const finishClick = await evaluate(`window.__clickButton("结束并出总评", { within: "body", includes: true })`);
  assert(finishClick === "ok", "点击「结束并出总评」");
  await waitCondition(() => modelServer.pendingCount() > 0, "评估器请求被挂起");
  await waitFor(`window.__card("复盘生成中…") !== null`, 12000);
  await sleep(300);
  const generatingRecord = await evaluate(
    `window.goodjob.interviews.list().then((list) => list.find((entry) => entry.id === ${JSON.stringify(freeId)}))`,
  );
  assert(generatingRecord.status === "finished" && generatingRecord.review === null, "结束时 status=finished、review=null");
  assert(generatingRecord.reviewStatus === "generating", "结束时复盘状态进入生成中");
  const generatingUi = await evaluate(`(() => {
    const cardText = window.__cardText("复盘生成中…");
    const row = window.__rows().find((item) => item.textContent.includes("已记录 2 题") || item.textContent.includes("共 2 题"));
    return {
      cardText,
      rowText: row?.textContent ?? "",
      finishVisible: window.__activeText().includes("结束并出总评"),
      hasScoreInCard: /\\b\\d{2,3}\\s*分/.test(cardText) || cardText.includes("复盘总评"),
    };
  })()`);
  assert(generatingUi.cardText.includes("复盘生成中…") && generatingUi.cardText.includes("独立评估器正在复盘本场问答"), "右栏显示「复盘生成中…」占位与说明");
  assert(!generatingUi.hasScoreInCard, "生成中占位不显示假分数 / 半成品评分");
  assert(generatingUi.rowText.includes("复盘中") && !generatingUi.rowText.includes("进行中"), "列表行显示「复盘中」");
  const generatingInput = await textareaState();
  assert(generatingInput.disabled, "生成中输入禁用");
  assert(generatingInput.placeholder === "复盘生成中，稍后可继续追问改进建议", "生成中输入占位文案符合规格");
  await shot("review-generating-light.png");

  // release 评估器 -> 完成
  assert(modelServer.releaseNext(), "释放挂起的评估器响应");
  await waitFor(`window.__card("复盘总评") !== null`, 12000);
  await sleep(450);
  const completedRecord = await evaluate(
    `window.goodjob.interviews.list().then((list) => list.find((entry) => entry.id === ${JSON.stringify(freeId)}))`,
  );
  assert(completedRecord.reviewStatus === "ready" && completedRecord.review !== null, "评估器完成后复盘状态为已完成");
  assert(completedRecord.review.score === 86, "完成后落库综合参考分 86");
  assert(completedRecord.review.dimensions.length === 4, "完成后落库四维结构");
  assert(completedRecord.review.roundAssessments.length === 2, "完成后落库逐题复盘");
  assert(
    completedRecord.rounds.every((round, index) =>
      round.note === completedRecord.review.roundAssessments[index].summary,
    ),
    "roundAssessments summary 同步回写 rounds[].note",
  );

  // ———————————————— 3. 完成：结构化复盘卡 ————————————————
  const completedUi = await evaluate(`(() => {
    const cardText = window.__cardText("复盘总评");
    const card = window.__card("复盘总评");
    const row = window.__rows().find((item) => item.textContent.includes("共 2 题"));
    const quoteButton = card && [...card.querySelectorAll("button")].find(
      (item) => (item.textContent ?? "").includes("参考回答思路（不是标准答案）"),
    );
    const referenceContent = card && [...card.querySelectorAll("p")].find(
      (node) => (node.textContent ?? "").includes("基于真实项目用 STAR 重排"),
    );
    const dimCards = card ? [...card.querySelectorAll("div.rounded-xl.border")].filter((node) => {
      const text = node.textContent ?? "";
      return ["表达", "深度", "结构", "岗位匹配"].some((name) => text.includes(name));
    }) : [];
    const overflow = card
      ? { scrollWidth: card.scrollWidth, clientWidth: card.clientWidth, innerScroll: [...card.querySelectorAll("div")].some((node) => node.scrollWidth > node.clientWidth + 2 && window.__visible(node) && node.clientWidth > 0) }
      : null;
    return {
      cardText,
      rowText: row?.textContent ?? "",
      quoteButtonVisible: Boolean(quoteButton && window.__visible(quoteButton)),
      referenceVisible: Boolean(referenceContent && window.__visible(referenceContent)),
      overflow,
      dimCount: dimCards.length,
    };
  })()`);
  assert(completedUi.cardText.includes("复盘总评"), "完成态右栏标题为「复盘总评」");
  assert(/86/.test(completedUi.cardText), "头部显示综合参考分 86");
  assert(completedUi.cardText.includes("复盘由 AI 根据本场问答生成，仅供参考"), "显示 AI 参考提示");
  assert(completedUi.cardText.includes("整体表达清楚、有项目数据"), "显示总体结论 overall");
  for (const name of ["表达", "深度", "结构", "岗位匹配"]) {
    assert(completedUi.cardText.includes(name), `四维显示「${name}」`);
  }
  for (const score of ["84/100", "82/100", "86/100"]) {
    assert(completedUi.cardText.includes(score), `四维显示分数 ${score}`);
  }
  assert(completedUi.cardText.includes("未考察到"), "证据不足的维度显示灰色「未考察到」");
  assert(completedUi.cardText.includes("负责编辑器核心模块。"), "证据引用显示候选人原话");
  assert(completedUi.cardText.includes("第 1 题 · 原话"), "证据引用带题号与原话标注");
  assert(completedUi.cardText.includes("表达清楚，能先给结论。"), "四维显示评语");
  assert(completedUi.cardText.includes("逐题复盘"), "显示逐题复盘列表");
  assert(completedUi.cardText.includes("第 1 题") && completedUi.cardText.includes("第 2 题"), "逐题复盘按题号展示");
  assert(completedUi.cardText.includes("表现突出") && completedUi.cardText.includes("表现一般"), "逐题复盘显示判定徽标（三档语义）");
  assert(completedUi.cardText.includes("第 1 题/轮复盘") && completedUi.cardText.includes("第 2 题/轮复盘"), "逐题复盘显示 summary");
  assert(completedUi.cardText.includes("缺少量化结果"), "逐题复盘显示 gaps");
  assert(completedUi.quoteButtonVisible, "显示「参考回答思路（不是标准答案）」折叠块触发器");
  assert(!completedUi.referenceVisible, "参考回答思路默认折叠");
  assert(completedUi.cardText.includes("亮点") && completedUi.cardText.includes("风险与不足") && completedUi.cardText.includes("改进建议"), "显示亮点 / 风险与不足 / 改进建议分组");
  assert(completedUi.cardText.includes("表达清楚") && completedUi.cardText.includes("反驳追问时略慢"), "亮点 / 风险条目展示");
  assert(completedUi.rowText.includes("86") && !completedUi.rowText.includes("复盘中"), "完成后列表行显示参考分徽标");
  assert(completedUi.overflow !== null && completedUi.overflow.scrollWidth <= completedUi.overflow.clientWidth + 2, "默认宽度下复盘卡不横向溢出");
  assert(!completedUi.overflow.innerScroll, "默认宽度下四维与逐题卡不溢出");

  const expandResult = await evaluate(`(() => {
    const card = window.__card("复盘总评");
    const trigger = card && [...card.querySelectorAll("button")].find(
      (item) => (item.textContent ?? "").includes("参考回答思路（不是标准答案）"),
    );
    if (!trigger) return false;
    window.__tap(trigger);
    return true;
  })()`);
  assert(expandResult, "点击「参考回答思路（不是标准答案）」折叠块");
  await sleep(250);
  const expanded = await evaluate(`(() => {
    const content = window.__card("复盘总评") && [...window.__card("复盘总评").querySelectorAll("p")].find(
      (node) => (node.textContent ?? "").includes("基于真实项目用 STAR 重排"),
    );
    return Boolean(content && window.__visible(content));
  })()`);
  assert(expanded, "折叠块展开后显示参考回答思路正文");

  const completedInput = await textareaState();
  assert(!completedInput.disabled && completedInput.placeholder === "复盘已生成，可继续追问改进建议", "完成后输入恢复可用并显示对应占位提示");

  // 拖拽右栏宽度 / 窄窗不溢出。
  const dragHandle = async (deltaX) => {
    const rect = await evaluate(`(() => {
      const handles = [...document.querySelectorAll('[data-slot="resizable-handle"]')].filter(window.__visible);
      const node = handles.at(-1);
      if (!node) return null;
      const r = node.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    if (!rect) return false;
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rect.x - 4, y: rect.y });
    await send("Input.dispatchMouseEvent", { type: "mousePressed", x: rect.x, y: rect.y, button: "left", clickCount: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rect.x + deltaX, y: rect.y, button: "left", buttons: 1 });
    await send("Input.dispatchMouseEvent", { type: "mouseReleased", x: rect.x + deltaX, y: rect.y, button: "left", clickCount: 1 });
    await sleep(250);
    return true;
  };
  const widthBefore = await evaluate(`window.__card("复盘总评")?.getBoundingClientRect().width ?? 0`);
  const draggedLeft = await dragHandle(-120);
  const widthAfterExpand = await evaluate(`window.__card("复盘总评")?.getBoundingClientRect().width ?? 0`);
  assert(draggedLeft && widthAfterExpand > widthBefore + 20, "拖拽右栏手柄可加宽复盘栏");
  await dragHandle(180);
  const widthAfterShrink = await evaluate(`window.__card("复盘总评")?.getBoundingClientRect().width ?? 0`);
  assert(widthAfterShrink < widthAfterExpand - 20, "拖拽右栏手柄可收窄复盘栏");
  const afterDrag = await evaluate(`(() => {
    const card = window.__card("复盘总评");
    if (!card) return null;
    const overflowing = [...card.querySelectorAll("*")].filter(
      (node) => window.__visible(node) && node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 2,
    ).map((node) => (node.textContent ?? "").slice(0, 30));
    return {
      scrollWidth: card.scrollWidth,
      clientWidth: card.clientWidth,
      overflowing,
    };
  })()`);
  assert(afterDrag !== null && afterDrag.scrollWidth <= afterDrag.clientWidth + 2, "右栏拖拽宽度变化后复盘卡不横向溢出");
  assert(afterDrag.overflowing.length === 0, `拖拽后四维 / 逐题卡不溢出（${JSON.stringify(afterDrag.overflowing)}）`);

  // 追问：完成后可继续基于已保存复盘追问，不改写分数、不重新提问。
  assert(await evaluate(`window.__setTextarea("请基于刚才的复盘给我两条改进建议")`), "完成后可在输入框填写追问");
  await sleep(150);
  const sendFollow = await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find(
      (item) => window.__visible(item) && item.getAttribute("aria-label") === "发送",
    );
    if (!button || button.disabled) return false;
    window.__tap(button);
    return true;
  })()`);
  assert(sendFollow, "完成后发送追问");
  if (!(await waitFor(`window.__activeText().includes("基于已保存的复盘")`, 12000))) {
    throw new Error("追问没有收到面试官回复");
  }
  await sleep(300);
  const afterFollowup = await evaluate(
    `window.goodjob.interviews.list().then((list) => list.find((entry) => entry.id === ${JSON.stringify(freeId)}))`,
  );
  assert(afterFollowup.review.score === 86, "追问后复盘分数保持不变");
  assert(afterFollowup.status === "finished" && afterFollowup.rounds.length === 2, "追问不重新提问 / 不改写面试记录");
  assert(
    modelServer.lastChatSystem().includes("已保存的复盘") &&
      modelServer.lastChatSystem().includes("不改写或编造复盘分数"),
    "追问时面试官指令注入了已保存复盘作为依据",
  );
  assert(await evaluate(`window.__activeText().includes("请基于刚才的复盘给我两条改进建议")`), "追问消息进入对话");
  await shot("review-completed-light.png");
  const scrolledLight = await evaluate(`(() => {
    const card = window.__card("复盘总评");
    const scroller = card && [...card.querySelectorAll("div")].find((node) => {
      const style = getComputedStyle(node);
      return (style.overflowY === "auto" || style.overflow === "auto") && node.scrollHeight > node.clientHeight;
    });
    if (!scroller) return false;
    scroller.scrollTop = scroller.scrollHeight;
    return true;
  })()`);
  assert(scrolledLight, "可滚动查看逐题复盘 / 参考回答思路 / 亮点风险建议");
  await shot("review-rounds-light.png");
  await evaluate(`(() => {
    const card = window.__card("复盘总评");
    const scroller = card && [...card.querySelectorAll("div")].find((node) => {
      const style = getComputedStyle(node);
      return (style.overflowY === "auto" || style.overflow === "auto") && node.scrollHeight > node.clientHeight;
    });
    if (scroller) scroller.scrollTop = 0;
    return true;
  })()`);
  await sleep(150);

  // ———————————————— 4. 失败 -> 重试 -> 生成中 -> 完成 ————————————————
  const clickFailedRow = await evaluate(`window.__clickRow({ badge: "复盘失败" })`);
  assert(clickFailedRow, "能选中「复盘失败」的面试");
  await waitFor(`window.__card("复盘生成失败") !== null`, 8000);
  await sleep(300);
  const failedUi = await evaluate(`(() => {
    const cardText = window.__cardText("复盘生成失败");
    const row = window.__rows().find((item) => item.textContent.includes("复盘失败"));
    return {
      cardText,
      rowText: row?.textContent ?? "",
      hasFakeScore: cardText.includes("复盘总评") || /\\d{2,3}\\s*分/.test(cardText),
      hasRetryButton: (() => {
        const card = window.__card("复盘生成失败");
        return Boolean(card && [...card.querySelectorAll("button")].some((item) => (item.textContent ?? "").trim() === "重试"));
      })(),
    };
  })()`);
  assert(failedUi.cardText.includes("复盘生成失败"), "失败态右栏显示「复盘生成失败」");
  assert(failedUi.cardText.includes("服务异常或超时：模型服务暂时不可用（HTTP 500）"), "失败态显示人话原因");
  assert(failedUi.hasRetryButton, "失败态显示「重试」按钮");
  assert(!failedUi.hasFakeScore, "失败态不显示半成品评分");
  assert(failedUi.rowText.includes("复盘失败"), "失败列表行显示「复盘失败」徽标");
  const failedInput = await textareaState();
  assert(failedInput.disabled && failedInput.placeholder === "复盘未生成，重试成功后可继续追问改进建议", "失败态输入禁用并显示对应占位文案");
  await shot("review-failed-light.png");

  const retryClick = await evaluate(`window.__clickCardButton("复盘生成失败", "重试")`);
  assert(retryClick === "ok", "点击「重试」");
  await waitCondition(() => modelServer.pendingCount() > 0, "重试触发评估器请求");
  await waitFor(`window.__card("复盘生成中…") !== null`, 8000);
  await sleep(250);
  const retryGenerating = await evaluate(`(() => {
    const text = window.__activeText();
    const row = window.__rows().find((item) => item.textContent.includes("复盘中"));
    const cardText = window.__cardText("复盘生成中…");
    return {
      cardText,
      rowText: row?.textContent ?? "",
      hasRetryButton: cardText.includes("重试"),
      noHalfScore: cardText.includes("复盘总评") === false,
    };
  })()`);
  assert(retryGenerating.cardText.includes("复盘生成中…"), "重试后回到生成中占位");
  assert(!retryGenerating.hasRetryButton, "生成中不显示重试按钮");
  assert(retryGenerating.noHalfScore, "重试生成中不显示半成品评分");
  assert(retryGenerating.rowText.includes("复盘中"), "重试生成中列表行显示「复盘中」");
  // 重复点击重试不重复启动（生成中卡片无重试按钮可直接断言）。
  const retryGeneratingInput = await textareaState();
  assert(retryGeneratingInput.disabled && retryGeneratingInput.placeholder === "复盘生成中，稍后可继续追问改进建议", "重试生成中禁用输入并更新占位");
  assert(modelServer.releaseNext(), "释放重试评估器响应");
  await waitFor(`window.__card("复盘总评") !== null`, 12000);
  await sleep(450);
  const retriedRecord = await evaluate(
    `window.goodjob.interviews.list().then((list) => list.find((entry) => entry.id === ${JSON.stringify(failedId)}))`,
  );
  assert(retriedRecord.reviewStatus === "ready" && retriedRecord.review !== null, "重试成功后进入完成态");
  const retriedUi = await evaluate(`window.__cardText("复盘总评")`);
  assert(retriedUi.includes("复盘总评") && retriedUi.includes("86"), "重试成功后展示结构化复盘卡与参考分");
  const retriedInput = await textareaState();
  assert(!retriedInput.disabled && retriedInput.placeholder === "复盘已生成，可继续追问改进建议", "重试成功后输入恢复并更新占位");
  await shot("review-retried-light.png");

  // ———————————————— 5. 旧记录 / 空场次 ————————————————
  const clickLegacyRow = await evaluate(`(() => {
    const row = window.__rows().find((item) =>
      [...item.querySelectorAll('[data-slot="badge"]')].some((badge) => (badge.textContent ?? "").trim() === "72"),
    );
    if (!row) return false;
    window.__tap(row);
    return true;
  })()`);
  assert(clickLegacyRow, "能选中旧总评记录");
  await waitFor(`window.__card("旧版总评") !== null`, 8000);
  await sleep(250);
  const legacyUi = await evaluate(`(() => {
    const cardText = window.__cardText("旧版总评");
    const row = window.__rows().find((item) =>
      [...item.querySelectorAll('[data-slot="badge"]')].some((badge) => (badge.textContent ?? "").trim() === "72"),
    );
    return {
      cardText,
      rowText: row?.textContent ?? "",
      activeText: window.__activeText(),
    };
  })()`);
  assert(legacyUi.cardText.includes("旧版总评") && legacyUi.cardText.includes("这是旧 Markdown 总评。"), "旧记录显示旧 Markdown 总评");
  assert(legacyUi.cardText.includes("旧亮点") && legacyUi.cardText.includes("旧风险") && legacyUi.cardText.includes("旧建议"), "旧记录显示亮点 / 风险 / 建议");
  assert(legacyUi.cardText.includes("逐轮记录") && legacyUi.cardText.includes("旧记录题目") && legacyUi.cardText.includes("旧记录小结"), "旧记录保留逐轮时间线");
  assert(!legacyUi.cardText.includes("四维总览") && !legacyUi.cardText.includes("逐题复盘"), "旧记录不展示新四维结构");
  assert(!legacyUi.activeText.includes("重新评估"), "旧记录不出现「重新评估」入口");
  assert(legacyUi.rowText.includes("72"), "旧记录列表行显示分数徽标");
  await shot("review-legacy-light.png");

  const clickBlankRow = await evaluate(`window.__clickRow({ badge: "未评分" })`);
  assert(clickBlankRow, "能选中未评分的复盘记录");
  await waitFor(`window.__card("复盘总评") !== null`, 8000);
  await sleep(250);
  const blankUi = await evaluate(`(() => {
    const cardText = window.__cardText("复盘总评");
    const row = window.__rows().find((item) => item.textContent.includes("未评分"));
    return { cardText, rowText: row?.textContent ?? "" };
  })()`);
  assert(blankUi.cardText.includes("未评分"), "空场次复盘卡头部显示「未评分」");
  const unassessedCount = (blankUi.cardText.match(/未考察到/g) ?? []).length;
  assert(unassessedCount >= 4, `空场次四维全部显示「未考察到」（实际 ${unassessedCount} 处）`);
  assert(!blankUi.cardText.includes("/100"), "未评分卡不显示 0 分或数字进度");
  assert(blankUi.cardText.includes("本场没有可复盘的问答。"), "空场次展示如实说明");
  assert(blankUi.rowText.includes("未评分"), "空场次列表行显示「未评分」");
  await shot("review-blank-light.png");

  // ———————————————— 6. 深色：结构化卡各元素清晰可读 ————————————————
  await evaluate(`window.goodjob.appearance.save({ themeMode: "dark" })`);
  await evaluate(`document.documentElement.classList.add("dark")`);
  await sleep(600);
  assert(await evaluate(`document.documentElement.classList.contains("dark")`), "切换到深色主题");
  const clickCompleted = await evaluate(`(() => {
    const row = window.__rows().find((item) => item.textContent.includes("共 2 题") && item.textContent.includes("86"));
    if (!row) return false;
    window.__tap(row);
    return true;
  })()`);
  assert(clickCompleted, "深色下选回已完成的结构化复盘");
  await waitFor(`window.__card("复盘总评") !== null`, 8000);
  await sleep(450);
  const darkScreenshot = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(shotsDir, "review-completed-dark.png"), Buffer.from(darkScreenshot.data, "base64"));
  const darkUi = await evaluate(`(() => {
    const card = window.__card("复盘总评");
    if (!card) return null;
    const text = card.textContent ?? "";
    return {
      text,
      overflow: card.scrollWidth <= card.clientWidth + 2,
      verdicts: document.querySelectorAll('[data-slot="badge"]').length,
    };
  })()`);
  assert(darkUi !== null && darkUi.text.includes("未考察到") && darkUi.text.includes("表现突出"), "深色下判定三档语义 / 未考察到灰态 / 证据引用均可见");
  assert(darkUi.overflow, "深色下窄栏不溢出");
  const scrolledDark = await evaluate(`(() => {
    const card = window.__card("复盘总评");
    const scroller = card && [...card.querySelectorAll("div")].find((node) => {
      const style = getComputedStyle(node);
      return (style.overflowY === "auto" || style.overflow === "auto") && node.scrollHeight > node.clientHeight;
    });
    if (!scroller) return false;
    scroller.scrollTop = scroller.scrollHeight;
    return true;
  })()`);
  assert(scrolledDark, "深色下可滚动查看逐题复盘 / 参考回答思路 / 亮点风险建议");
  await shot("review-rounds-dark.png");

  assert(!errors.some((line) => line.includes("Uncaught")), "走查过程没有未捕获异常");

  console.log(`\n${passed} checks passed`);
  console.log(`截图：${shotsDir}`);
} finally {
  try {
    client?.ws.close();
  } catch {}
  try {
    modelServer.server.close();
    modelServer.server.closeAllConnections?.();
  } catch {}
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {}
  }
  await sleep(600);
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {}
  fs.rmSync(home, { recursive: true, force: true });
}
