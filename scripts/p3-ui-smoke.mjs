/**
 * P3 模拟面试改版 UI 冒烟（隔离实例 + CDP，本地假模型，不连真实模型）。
 *
 * 覆盖：
 * 1. 发起弹窗：无定制稿中性提示 + 「去生成」保留且「开始面试」可用；JD 缺失禁用开始；
 *    模型门控不回归；语音面试排第一位、未配置语音时默认文本；不再有「面试形式」与轮次选择；
 *    侧重点多行大段输入；语音入口仍在。
 * 2. 发起面试（自由提问 + 独立复盘 + 结构化总评）：记录 focus 原样落盘 / 无定制稿 resumeRef=main/resume.md；
 *    开场指令要求自由提问并包含侧重点；面试页头部无轮次进度、无形式标签、侧重点摘要与全文 title；
 *    列表行「已记录 n 题」；逐题落账后「结束并出总评」保存总评；总评卡显示「问答记录 / 第 n 题」。
 * 3. 有定制稿岗位再发起一场：绑定定制稿、侧重点摘要，无追问式/轮次进度；结束后结构化复盘卡。
 * 4. 浅色 / 深色各截图到 .tmp/p3-ui-shots/。
 *
 * 用法：pnpm build && node scripts/p3-ui-smoke.mjs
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

const FOCUS_TEXT =
  "重点考察我在大模型应用项目上的深度，行为面少问一些；\n也可以写这次想重点练的方向或薄弱项。\n\n第三行：还想少问八股题。";
const SECOND_FOCUS = "第二场侧重点：深挖项目细节，少问概念题。";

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

/** 根据评估器提示词里的轮次记录生成一份结构化复盘 JSON（供 UI 冒烟验证新复盘卡）。 */
function buildMockReview(promptText) {
  const uniqueRoundNos = [...new Set([...promptText.matchAll(/roundNo=(\d+)/g)].map((match) => Number(match[1])))];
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
        evidence: [{ roundNo: uniqueRoundNos.at(-1), quote: "做过企业知识库项目。" }],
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

/** 本地 OpenAI 兼容假模型：聊天走 SSE + 工具调用；评估器请求（非流式）返回结构化复盘 JSON。 */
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

      // 独立复盘评估器走 generateText（非流式，带 response_format: json_object）。
      if (body.stream !== true) {
        const messages = Array.isArray(body.messages) ? body.messages : [];
        const promptText = messages
          .map((message) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content ?? "")))
          .join("\n");
        const review = buildMockReview(promptText);
        res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
        res.end(
          JSON.stringify({
            id: `chatcmpl-p3ui-eval-${Date.now()}`,
            object: "chat.completion",
            created: Math.floor(Date.now() / 1000),
            model: "p3-ui-model",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: JSON.stringify(review) },
                finish_reason: "stop",
              },
            ],
            usage: { prompt_tokens: 200, completion_tokens: 300, total_tokens: 500 },
          }),
        );
        return;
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
        id: `chatcmpl-p3ui-${Date.now()}`,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "p3-ui-model",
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
        text("面试结束，复盘正在生成。");
        return;
      }
      if (lastUser.includes("我选择提前结束")) {
        toolCall("interview_finish", {}, 60);
        return;
      }
      if (lastUser.includes("自由提问")) {
        // 自由提问开场：连续记 2 题，之后不再主动记录，等待用户点结束。
        if (roundLogs === 0) {
          toolCall(
            "interview_round_log",
            {
              question: "请先做个自我介绍。",
              followUps: ["能展开讲讲你的项目吗？", "结果怎么量化？"],
              answer: "做过企业知识库项目。",
            },
            1400,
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
      resolve({ server, port: typeof address === "object" && address !== null ? address.port : 0 });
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

// ———————————————— 隔离数据 ————————————————

const modelServer = await startModelServer();
const home = path.join(REPO, ".tmp", "p3-ui-smoke-home");
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p3interview";
const workspaceDir = path.join(dataDir, "workspaces", workspaceId);
fs.mkdirSync(workspaceDir, { recursive: true });
fs.mkdirSync(path.join(dataDir, "cache"), { recursive: true });
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });
fs.writeFileSync(
  path.join(dataDir, "workspaces.json"),
  `${JSON.stringify(
    {
      version: 1,
      currentId: workspaceId,
      items: [{ id: workspaceId, name: "模拟面试走查", createdAt: new Date().toISOString() }],
    },
    null,
    2,
  )}\n`,
  { mode: 0o600 },
);
markOnboardingDone(dataDir);

const shotsDir = path.join(REPO, ".tmp", "p3-ui-shots");
fs.rmSync(shotsDir, { recursive: true, force: true });
fs.mkdirSync(shotsDir, { recursive: true });

const port = await freePort();
const logFile = path.join(REPO, "logs", "p3-ui-smoke.log");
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
  window.__clickButton = (text, opts = {}) => {
    const root = opts.within
      ? [...document.querySelectorAll(opts.within)].find((node) => (!opts.title || (node.textContent ?? "").includes(opts.title)))
      : document;
    if (!root) return "no-root";
    const buttons = [...root.querySelectorAll("button")].filter(window.__visible);
    const node =
      buttons.find((item) => (item.textContent ?? "").trim() === text) ??
      (opts.includes ? buttons.find((item) => (item.textContent ?? "").includes(text)) : undefined);
    if (!node) return "no-button";
    window.__tap(node);
    return "ok";
  };
  window.__startDialog = () =>
    [...document.querySelectorAll('[role="dialog"]')].find((node) =>
      (node.textContent ?? "").includes("模拟面试"),
    ) ?? null;
  window.__setTextarea = (selector, value) => {
    const node = document.querySelector(selector);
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

  const waitFor = async (expression, timeoutMs = 12000, interval = 150) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      try {
        if (await evaluate(expression)) return true;
      } catch {
        // 页面 reload 期间上下文会短暂销毁。
      }
      await sleep(interval);
    }
    return false;
  };
  const install = async () => {
    await evaluate(TAP_SETUP);
  };
  const shot = async (name) => {
    await sleep(500);
    const image = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(shotsDir, name), Buffer.from(image.data, "base64"));
  };

  for (let i = 0; i < 100; i += 1) {
    const ready = await evaluate(
      `document.querySelector("nav") !== null && window.goodjob?.workspace !== undefined`,
    ).catch(() => false);
    if (ready) break;
    await sleep(400);
  }
  await install();
  await evaluate(`document.documentElement.classList.remove("dark")`);
  await sleep(800);

  // ———————————————— 造数：有定制稿岗位 / 无定制稿岗位 / 无 JD 岗位 ————————————————
  const seed = await evaluate(`(async () => {
    const g = window.goodjob;
    await g.resume.save({ kind: "main" }, "# 主简历\\n\\n- 做过企业知识库项目\\n- 熟悉前端工程化");
    const co = await g.companies.create({
      name: "字节跳动",
      industry: "互联网",
      city: "北京",
      research: "## 基础信息\\n\\n- 测试公司调研快照",
    });
    const jobA = (await g.jobs.create({
      title: "资深前端工程师",
      companyId: co.id,
      salaryBand: "35-60k·15薪",
      jd: "## 职责\\n- 负责跨端编辑器\\n## 要求\\n- 5 年以上前端经验",
    })).job;
    await g.resume.save({ kind: "tailored", name: jobA.id }, "# 定制简历\\n\\n- 针对 JD 的取舍");
    const jobB = (await g.jobs.create({
      title: "AI 产品经理（无定制稿）",
      companyId: co.id,
      jd: "## 职责\\n- 负责 B 端大模型产品\\n## 要求\\n- 3 年以上产品经验",
    })).job;
    const jobC = (await g.jobs.create({ title: "缺 JD 岗位" })).job;
    return { jobA: jobA.id, jobB: jobB.id, jobC: jobC.id, companyId: co.id };
  })()`);
  console.log("  · seeded", JSON.stringify(seed));

  // 打开岗位列表（右栏 + 菜单 → 「岗位列表」）。
  const openJobsList = async () => {
    const plus = await evaluate(`(() => {
      const node = document.querySelector('[aria-label="打开数据面板"]');
      if (!node) return false;
      window.__tap(node);
      return true;
    })()`);
    if (!plus) throw new Error("找不到右栏 + 按钮");
    await sleep(300);
    const picked = await evaluate(`(() => {
      const item = [...document.querySelectorAll('[role="menuitem"]')].find((n) =>
        (n.textContent ?? "").includes("岗位列表"),
      );
      if (!item) return false;
      window.__tap(item);
      return true;
    })()`);
    if (!picked) throw new Error("找不到「岗位列表」菜单项");
    await sleep(400);
    if (
      !(await waitFor(
        `[...document.querySelectorAll('section[aria-label="数据面板"]')].some((node) => window.__visible(node) && (node.textContent ?? "").includes("资深前端工程师"))`,
      ))
    ) {
      throw new Error("岗位列表没有渲染");
    }
  };
  const openJobPanel = async (title) => {
    await openJobsList();
    const ok = await evaluate(`(() => {
      const node = [...document.querySelectorAll('section[aria-label="数据面板"] button')].find(
        (item) => (item.textContent ?? "").trim() === ${JSON.stringify(title)},
      );
      if (!node) return false;
      window.__tap(node);
      return true;
    })()`);
    if (!ok) throw new Error(`找不到岗位行：${title}`);
    await sleep(350);
  };
  const openStartDialog = async (title) => {
    await openJobPanel(title);
    const clicked = await evaluate(`(() => {
      const button = [...document.querySelectorAll('section[aria-label="数据面板"] button')].find(
        (item) => (item.textContent ?? "").trim() === "模拟面试",
      );
      if (!button) return false;
      window.__tap(button);
      return true;
    })()`);
    if (!clicked) throw new Error("岗位面板找不到「模拟面试」按钮");
    if (!(await waitFor(`window.__startDialog() !== null`))) {
      throw new Error("发起弹窗没有打开");
    }
    await sleep(250);
  };
  const closeDialog = async () => {
    const ok = await evaluate(`(() => {
      const dialog = window.__startDialog();
      if (!dialog) return false;
      const button = [...dialog.querySelectorAll("button")].find(
        (item) => (item.textContent ?? "").trim() === "取消",
      );
      if (!button) return false;
      window.__tap(button);
      return true;
    })()`);
    if (!ok) throw new Error("发起弹窗找不到取消按钮");
    await sleep(300);
  };
  const goAgentPage = async () => {
    const ok = await evaluate(`(() => {
      const button = [...document.querySelectorAll("button")].find((item) =>
        (item.textContent ?? "").trim() === "GoodJob",
      );
      if (!button) return false;
      window.__tap(button);
      return true;
    })()`);
    if (!ok) throw new Error("找不到左栏 GoodJob 入口");
    await sleep(350);
  };

  // ———————————————— 1. 发起弹窗：语音第一 / 未配置语音默认文本 / 无形式与轮次 / 无 JD 禁用 / 模型门 ————————————————

  await openStartDialog("资深前端工程师");
  let dialogState = await evaluate(`(() => {
    const dialog = window.__startDialog();
    const buttons = [...dialog.querySelectorAll("button")];
    const find = (text) => buttons.find((item) => (item.textContent ?? "").trim().startsWith(text));
    const pressed = (text) => find(text)?.getAttribute("aria-pressed") === "true";
    const voiceButton = find("语音面试");
    const textButton = find("文本面试");
    const start = buttons.find((item) => (item.textContent ?? "").includes("开始面试"));
    const text = dialog.textContent ?? "";
    return {
      voiceFirst: Boolean(voiceButton && textButton && (voiceButton.compareDocumentPosition(textButton) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0),
      voicePressed: pressed("语音面试"),
      textPressed: pressed("文本面试"),
      hasFormatLabel: [...dialog.querySelectorAll('[data-slot="label"]')].some((node) => (node.textContent ?? "").includes("面试形式")),
      hasFormatButtons: buttons.some((item) => /追问式|自由提问/.test((item.textContent ?? "").trim())),
      hasRoundsSelect: dialog.querySelector('[data-slot="select-trigger"]') !== null,
      hasRoundsLabel: [...dialog.querySelectorAll('[data-slot="label"]')].some((node) => (node.textContent ?? "").trim() === "轮次"),
      hasFocusInput: dialog.querySelector("#interview-focus") !== null,
      placeholder: dialog.querySelector("#interview-focus")?.getAttribute("placeholder") ?? "",
      startDisabled: start?.disabled === true,
      hasVoiceButton: buttons.some((item) => (item.textContent ?? "").includes("语音面试")),
      hasTailoredNotice: text.includes("还没有定制简历"),
    };
  })()`);
  console.log("  · dialog(default):", JSON.stringify(dialogState));
  assert(dialogState.voiceFirst, "语音面试排在文本面试前面");
  assert(!dialogState.voicePressed && dialogState.textPressed, "未配置语音时默认选中文本面试");
  assert(!dialogState.hasFormatLabel && !dialogState.hasFormatButtons, "弹窗不再提供「面试形式」选择（无追问式 / 自由提问）");
  assert(!dialogState.hasRoundsSelect && !dialogState.hasRoundsLabel, "弹窗没有轮次下拉与标签");
  assert(dialogState.hasFocusInput, "弹窗提供「本次面试侧重点（选填）」多行输入框");
  assert(dialogState.placeholder.includes("重点考察我在大模型应用项目上的深度"), "侧重点 placeholder 符合规格");
  assert(!dialogState.startDisabled, "有 JD 且有定制稿时「开始面试」可用");
  assert(dialogState.hasVoiceButton, "文本 / 语音模式入口仍在");
  assert(!dialogState.hasTailoredNotice, "已有定制稿时不显示主简历基准提示");

  // 语音入口：未配置语音时点语音面试给出设置引导（不回归）。
  await evaluate(`window.__clickButton("语音面试", { within: '[role="dialog"]', includes: true })`);
  await sleep(200);
  const voiceNotice = await evaluate(`(window.__startDialog()?.textContent ?? "").includes("语音面试需要 TTS")`);
  assert(voiceNotice, "未配置语音模型时选择语音面试提示去设置");
  await evaluate(`window.__clickButton("文本面试", { within: '[role="dialog"]', includes: true })`);
  await sleep(150);

  // 模型门控：未配置模型点开始面试 → 模型门弹窗，不建记录。
  const beforeGateCount = await evaluate(`window.goodjob.interviews.list().then((list) => list.length)`);
  await evaluate(`window.__clickButton("开始面试", { within: '[role="dialog"]', includes: true })`);
  if (!(await waitFor(`document.body.textContent.includes("还没有可用的模型")`))) {
    throw new Error("未配置模型时没有出现模型门");
  }
  const gateShown = await evaluate(
    `[...document.querySelectorAll('[role="dialog"]')].some((node) => (node.textContent ?? "").includes("还没有可用的模型"))`,
  );
  assert(gateShown, "模型门控弹窗出现");
  await shot("dialog-model-gate-light.png");
  await evaluate(`(() => {
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find((node) =>
      (node.textContent ?? "").includes("还没有可用的模型"),
    );
    const button = dialog && [...dialog.querySelectorAll("button")].find((item) => (item.textContent ?? "").trim() === "取消");
    if (button) window.__tap(button);
    return Boolean(button);
  })()`);
  await sleep(200);
  const afterGateCount = await evaluate(`window.goodjob.interviews.list().then((list) => list.length)`);
  assert(afterGateCount === beforeGateCount, "模型门拦下发起，不建面试记录");
  await closeDialog();

  // 无 JD 岗位：提示「去补 JD」且开始按钮禁用。
  await openStartDialog("缺 JD 岗位");
  const jdState = await evaluate(`(() => {
    const dialog = window.__startDialog();
    const buttons = [...dialog.querySelectorAll("button")];
    return {
      text: dialog.textContent ?? "",
      startDisabled: buttons.find((item) => (item.textContent ?? "").includes("开始面试"))?.disabled === true,
      hasGoJd: buttons.some((item) => (item.textContent ?? "").trim() === "去补 JD"),
    };
  })()`);
  assert(jdState.text.includes("这个岗位还没有 JD"), "缺 JD 时提示需要补 JD");
  assert(jdState.hasGoJd, "缺 JD 时有「去补 JD」入口");
  assert(jdState.startDisabled, "缺 JD 时「开始面试」禁用");
  await closeDialog();

  // 配置本地假模型（写入后 reload 让 App 重新读取 activeModel）。
  await evaluate(`window.goodjob.models.save({
    providers: [{
      id: "mock",
      name: "Mock",
      protocol: "openai-chat",
      baseURL: "http://127.0.0.1:${modelServer.port}/v1",
      enabled: true,
      apiKey: "test-key",
      models: [{
        id: "p3-ui-model", name: "P3 UI Model", enabled: true,
        contextWindow: 200000, maxOutputTokens: 64000,
        toolCall: true, structuredOutput: false
      }]
    }],
    defaultModel: { providerId: "mock", modelId: "p3-ui-model" },
    autoFallback: false
  })`);
  await sleep(300);
  await send("Page.reload");
  await sleep(1200);
  await waitFor(`document.querySelector("nav") !== null && window.goodjob?.workspace !== undefined`, 15000, 300);
  await install();
  await evaluate(`document.documentElement.classList.remove("dark")`);
  await sleep(800);

  // ———————————————— 2. 自由提问：无定制稿可发起 + 侧重点 + 逐题记录 + 提前结束总评 ————————————————

  await openStartDialog("AI 产品经理（无定制稿）");
  const noTailored = await evaluate(`(() => {
    const dialog = window.__startDialog();
    const buttons = [...dialog.querySelectorAll("button")];
    const text = dialog.textContent ?? "";
    return {
      hasNeutralNotice: text.includes("这个岗位还没有定制简历，本次会以主简历为基准。"),
      hasGenerate: buttons.some((item) => (item.textContent ?? "").trim() === "去生成"),
      startDisabled: buttons.find((item) => (item.textContent ?? "").includes("开始面试"))?.disabled === true,
      textPressed: buttons.find((item) => (item.textContent ?? "").trim().startsWith("文本面试"))?.getAttribute("aria-pressed") === "true",
      hasFormatButtons: buttons.some((item) => /追问式|自由提问/.test((item.textContent ?? "").trim())),
      hasRoundsSelect: dialog.querySelector('[data-slot="select-trigger"]') !== null,
    };
  })()`);
  assert(noTailored.hasNeutralNotice, "无定制稿时显示中性提示（以主简历为基准）");
  assert(noTailored.hasGenerate, "无定制稿时保留「去生成」入口");
  assert(!noTailored.startDisabled, "无定制稿时「开始面试」仍可用");
  assert(noTailored.textPressed && !noTailored.hasFormatButtons && !noTailored.hasRoundsSelect, "无定制稿时默认文本面试且无形式 / 轮次选择");

  // 侧重点输入仍在，且没有轮次下拉。
  const focusDialog = await evaluate(`(() => {
    const dialog = window.__startDialog();
    return {
      hasFocusInput: dialog.querySelector("#interview-focus") !== null,
      hasRoundsSelect: dialog.querySelector('[data-slot="select-trigger"]') !== null,
      hasRoundsLabel: [...dialog.querySelectorAll('[data-slot="label"]')].some((node) => (node.textContent ?? "").trim() === "轮次"),
    };
  })()`);
  assert(focusDialog.hasFocusInput, "面试弹窗提供侧重点输入框");
  assert(!focusDialog.hasRoundsSelect && !focusDialog.hasRoundsLabel, "面试弹窗没有轮次下拉与标签");

  // 输入多行大段侧重点。
  const filled = await evaluate(`window.__setTextarea("#interview-focus", ${JSON.stringify(FOCUS_TEXT)})`);
  assert(filled, "可填写侧重点多行文本");
  await sleep(200);
  await shot("dialog-free-no-tailored-light.png");

  // 点开始面试：走模型门（已就绪）→ 建记录 → 跳到面试页。
  await evaluate(`window.__clickButton("开始面试", { within: '[role="dialog"]', includes: true })`);
  if (
    !(await waitFor(
      `window.goodjob.interviews.list().then((list) => list.some((item) => item.config.focus === ${JSON.stringify(FOCUS_TEXT)}))`,
      10000,
      150,
    ))
  ) {
    throw new Error("自由提问面试没有创建成功");
  }
  const freeRecord = await evaluate(
    `window.goodjob.interviews.list().then((list) => list.find((item) => item.config.focus === ${JSON.stringify(FOCUS_TEXT)}))`,
  );
  assert(!("format" in freeRecord.config), "记录不再保存面试形式字段");
  assert(!("rounds" in freeRecord.config), "记录不再保存轮次字段");
  assert(freeRecord.config.focus === FOCUS_TEXT, "侧重点多行文本原样保存");
  assert(freeRecord.config.mode === "text", "文本模式保存");
  assert(freeRecord.resumeRef === "main/resume.md", "无定制稿记录以主简历为基准");

  // 进入面试页：假模型首题延迟期间检查运行中头部（无轮次进度 / 无形式标签 / 侧重点摘要）。
  if (!(await waitFor(`window.__activeText().includes("结束并出总评")`, 10000))) {
    throw new Error("发起后没有进入面试页");
  }
  await sleep(450);
  const freeRunning = await evaluate(`(() => {
    const text = window.__activeText();
    const focusNode = [...document.querySelectorAll("[title]")].find(
      (node) => node.getAttribute("title") === ${JSON.stringify(FOCUS_TEXT)} && (node.textContent ?? "").includes("侧重点"),
    );
    const buttons = [...document.querySelectorAll("button")].filter(window.__visible);
    return {
      text,
      hasFormatBadge: buttons.some((item) => /追问式|自由提问/.test((item.textContent ?? "").trim())),
      hasRoundProgress: /第 \\d+ \\/ \\d+ 轮/.test(text),
      hasProgressBar: (window.__activeModule()?.querySelectorAll("div.h-1.overflow-hidden.rounded-full.bg-muted").length ?? 0) > 0,
      hasFinish: text.includes("结束并出总评"),
      hasFocusSummary: focusNode !== undefined,
      focusText: focusNode?.textContent ?? "",
      listZero: text.includes("已记录 0 题"),
    };
  })()`);
  assert(!freeRunning.hasFormatBadge, "面试页不再显示追问式 / 自由提问形式标签");
  assert(!freeRunning.hasRoundProgress, "头部没有「第 x / y 轮」进度");
  assert(!freeRunning.hasProgressBar, "头部没有轮次进度条");
  assert(freeRunning.hasFinish, "仍有「结束并出总评」按钮");
  assert(freeRunning.hasFocusSummary, "侧重点摘要显示在头部且 title 为全文（悬停看全文）");
  assert(freeRunning.focusText.includes("侧重点：重点考察我在大模型应用项目上的深度"), "侧重点摘要文案可见");

  const freeConversationPrompt = await evaluate(`(async () => {
    const id = ${JSON.stringify(freeRecord.id)};
    for (let i = 0; i < 20; i += 1) {
      const state = await window.goodjob.conversations.get("interview:" + id);
      const first = state.messages.find((message) => message.role === "user");
      if (first) {
        return first.parts.filter((part) => part.type === "text").map((part) => part.text).join("\\n");
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return "";
  })()`);
  assert(freeConversationPrompt.includes("自由提问"), "开场指令要求开始自由提问");
  assert(freeConversationPrompt.includes("company_info"), "开场指令要求查公司档案与调研");
  assert(freeConversationPrompt.includes("重点考察我在大模型应用项目上的深度"), "侧重点随开场指令一起生效");
  await shot("page-free-running-light.png");

  // 等待假模型逐题落账 2 题（仍进行中）。
  if (
    !(await waitFor(
      `window.goodjob.interviews.list().then((list) => {
        const item = list.find((entry) => entry.id === ${JSON.stringify(freeRecord.id)});
        return item && item.rounds.length >= 2 && item.status === "running";
      })`,
      15000,
      200,
    ))
  ) {
    throw new Error("自由提问没有逐题落账 2 题");
  }
  await sleep(700);
  const freeTwo = await evaluate(`(() => {
    const text = window.__activeText();
    return {
      text,
      listProgress: text.includes("已记录 2 题"),
      noRoundProgress: !/第 \\d+ \\/ \\d+ 轮/.test(text),
    };
  })()`);
  assert(freeTwo.listProgress, "自由提问列表行显示「已记录 2 题」");
  assert(freeTwo.noRoundProgress, "逐题落账后仍不显示轮次进度");

  // 点「结束并出总评」提前结束。
  const finishClick = await evaluate(
    `window.__clickButton("结束并出总评", { within: "body", includes: true })`,
  );
  assert(finishClick === "ok", "点击「结束并出总评」");
  if (
    !(await waitFor(
      `window.goodjob.interviews.list().then((list) => {
        const item = list.find((entry) => entry.id === ${JSON.stringify(freeRecord.id)});
        return item && item.status === "finished" && item.reviewStatus === "ready" && item.review !== null;
      })`,
      15000,
      200,
    ))
  ) {
    throw new Error("自由提问结束没有保存总评");
  }
  const freeFinishedRecord = await evaluate(
    `window.goodjob.interviews.list().then((list) => list.find((entry) => entry.id === ${JSON.stringify(freeRecord.id)}))`,
  );
  assert(freeFinishedRecord.review.score === 86, "自由提问总评保存分数");
  assert(freeFinishedRecord.rounds.length === 2, "自由提问保留逐题记录");
  await sleep(500);
  const freeFinishedUi = await evaluate(`(() => {
    const text = window.__activeText();
    const textarea = [...document.querySelectorAll("textarea")].find((node) => window.__visible(node));
    return {
      text,
      finishedBadge: text.includes("已结束 · 86 分"),
      listTotal: text.includes("共 2 题"),
      reviewTitle: text.includes("复盘总评"),
      overviewTitle: text.includes("四维总览"),
      roundTitle: text.includes("逐题复盘"),
      hasRoundAssessment: text.includes("第 1 题/轮复盘") && text.includes("第 2 题/轮复盘"),
      hasUnassessed: text.includes("未考察到"),
      hasReferenceLabel: text.includes("参考回答思路（不是标准答案）"),
      hasAiHint: text.includes("复盘由 AI 根据本场问答生成，仅供参考"),
      placeholder: textarea?.getAttribute("placeholder") ?? "",
      inputDisabled: textarea?.disabled === true,
    };
  })()`);
  assert(freeFinishedUi.finishedBadge, "结束后头部显示「已结束 · 86 分」");
  assert(freeFinishedUi.listTotal, "结束后列表行显示「共 2 题」");
  assert(freeFinishedUi.reviewTitle && freeFinishedUi.overviewTitle, "自由提问复盘卡显示「复盘总评」与「四维总览」");
  assert(freeFinishedUi.roundTitle && freeFinishedUi.hasRoundAssessment, "自由提问复盘卡显示逐题复盘与逐题 summary");
  assert(freeFinishedUi.hasUnassessed, "四维证据不足显示「未考察到」");
  assert(freeFinishedUi.hasReferenceLabel, "关键失分题显示「参考回答思路（不是标准答案）」折叠块标注");
  assert(freeFinishedUi.hasAiHint, "显示 AI 参考提示");
  assert(!freeFinishedUi.inputDisabled && freeFinishedUi.placeholder === "复盘已生成，可继续追问改进建议", "完成后输入恢复可用并显示对应占位提示");
  assert(!freeFinishedUi.text.includes("重新评估"), "新复盘卡不出现重新评估入口");
  await shot("page-free-finished-light.png");

  // ———————————————— 3. 有定制稿岗位：绑定定制稿 + 侧重点 + 结构化复盘卡 ————————————————

  await goAgentPage();
  await openStartDialog("资深前端工程师");
  const secondDialog = await evaluate(`(() => {
    const dialog = window.__startDialog();
    const buttons = [...dialog.querySelectorAll("button")];
    return {
      hasText: dialog.textContent ?? "",
      hasNeutralNotice: (dialog.textContent ?? "").includes("还没有定制简历"),
      textPressed: buttons.find((item) => (item.textContent ?? "").trim().startsWith("文本面试"))?.getAttribute("aria-pressed") === "true",
      hasFormatButtons: buttons.some((item) => /追问式|自由提问/.test((item.textContent ?? "").trim())),
      hasRoundsSelect: dialog.querySelector('[data-slot="select-trigger"]') !== null,
    };
  })()`);
  assert(!secondDialog.hasNeutralNotice, "有定制稿岗位不显示主简历基准中性提示");
  assert(secondDialog.textPressed && !secondDialog.hasFormatButtons && !secondDialog.hasRoundsSelect, "有定制稿岗位同样只有文本 / 语音模式，无形式与轮次选择");
  assert(await evaluate(`window.__setTextarea("#interview-focus", ${JSON.stringify(SECOND_FOCUS)})`), "可填侧重点");
  await evaluate(`window.__clickButton("开始面试", { within: '[role="dialog"]', includes: true })`);
  if (
    !(await waitFor(
      `window.goodjob.interviews.list().then((list) => list.some((item) => item.config.focus === ${JSON.stringify(SECOND_FOCUS)}))`,
      10000,
      150,
    ))
  ) {
    throw new Error("第二场面试没有创建成功");
  }
  const secondRecord = await evaluate(
    `window.goodjob.interviews.list().then((list) => list.find((item) => item.config.focus === ${JSON.stringify(SECOND_FOCUS)}))`,
  );
  assert(secondRecord.resumeRef === `tailored/${seed.jobA}.md`, "有定制稿时 resumeRef 指向定制稿");
  assert(secondRecord.config.mode === "text", "第二场保存文本模式");
  assert(!("format" in secondRecord.config) && !("rounds" in secondRecord.config), "第二场记录不含面试形式 / 轮次字段");

  if (
    !(await waitFor(
      `window.goodjob.interviews.list().then((list) => {
        const item = list.find((entry) => entry.id === ${JSON.stringify(secondRecord.id)});
        return item && item.rounds.length >= 1 && item.status === "running";
      })`,
      10000,
      200,
    ))
  ) {
    throw new Error("第二场面试没有记录第 1 题");
  }
  await sleep(600);
  const secondRunning = await evaluate(`(() => {
    const text = window.__activeText();
    const focusNode = [...document.querySelectorAll("[title]")].find(
      (node) => node.getAttribute("title") === ${JSON.stringify(SECOND_FOCUS)},
    );
    return {
      text,
      hasRoundProgress: /第 \\d+ \\/ \\d+ 轮/.test(text),
      hasListProgress: /已记录 \\d+ 题/.test(text),
      hasFocus: focusNode !== undefined,
      hasFinish: text.includes("结束并出总评"),
    };
  })()`);
  assert(!secondRunning.hasRoundProgress, "第二场头部没有轮次进度");
  assert(secondRunning.hasListProgress, "列表行显示「已记录 n 题」");
  assert(secondRunning.hasFocus, "头部显示侧重点摘要");
  assert(secondRunning.hasFinish, "存在「结束并出总评」按钮");
  await shot("page-second-running-light.png");

  await evaluate(`window.__clickButton("结束并出总评", { within: "body", includes: true })`);
  if (
    !(await waitFor(
      `window.goodjob.interviews.list().then((list) => {
        const item = list.find((entry) => entry.id === ${JSON.stringify(secondRecord.id)});
        return item && item.status === "finished" && item.reviewStatus === "ready" && item.review !== null;
      })`,
      15000,
      200,
    ))
  ) {
    throw new Error("第二场面试结束没有保存总评");
  }
  await sleep(600);
  const secondFinished = await evaluate(`(() => {
    const text = window.__activeText();
    return {
      text,
      reviewTitle: text.includes("复盘总评"),
      roundLabel: text.includes("第 1 题"),
      question: text.includes("请先做个自我介绍。"),
      hasVerdict: text.includes("表现突出"),
      hasSummary: text.includes("第 1 题/轮复盘"),
      noOldTimeline: !text.includes("逐轮记录") && !text.includes("问答记录"),
    };
  })()`);
  assert(secondFinished.reviewTitle && secondFinished.roundLabel, "复盘卡显示「复盘总评 / 第 1 题」");
  assert(secondFinished.question && secondFinished.hasSummary, "复盘卡展示主问题与逐题复盘");
  assert(secondFinished.hasVerdict, "逐题复盘显示判定徽标（表现突出 / 表现一般 / 待提升）");
  assert(secondFinished.noOldTimeline, "新结构化复盘卡不再以旧时间线为主展示");
  await shot("page-second-finished-light.png");

  // ———————————————— 4. 深色：面试页总评 + 发起弹窗各看一眼 ————————————————

  await evaluate(`window.goodjob.appearance.save({ themeMode: "dark" })`);
  await evaluate(`document.documentElement.classList.add("dark")`);
  await sleep(600);
  const isDark = await evaluate(`document.documentElement.classList.contains("dark")`);
  assert(isDark, "切换到深色主题");
  await shot("page-second-finished-dark.png");

  // 深色下回到另一场面试总评页截图（左栏选 AI 产品经理面试行）。
  const selectFree = await evaluate(`(() => {
    const button = [...document.querySelectorAll("button")].find((item) => {
      if (!window.__visible(item)) return false;
      const text = item.textContent ?? "";
      return text.includes("AI 产品经理（无定制稿）") && text.includes("共 2 题");
    });
    if (!button) return false;
    window.__tap(button);
    return true;
  })()`);
  assert(selectFree, "面试列表能按岗位行选回另一场面试");
  await sleep(500);
  await shot("page-free-finished-dark.png");

  await goAgentPage();
  await openStartDialog("资深前端工程师");
  await shot("dialog-default-dark.png");
  await evaluate(`window.__setTextarea("#interview-focus", ${JSON.stringify(FOCUS_TEXT)})`);
  await sleep(200);
  await shot("dialog-free-dark.png");
  // 深色下断言：没有面试形式 / 轮次，侧重点输入仍在，语音卡片排第一。
  const darkDialog = await evaluate(`(() => {
    const dialog = window.__startDialog();
    const buttons = [...dialog.querySelectorAll("button")];
    const find = (text) => buttons.find((item) => (item.textContent ?? "").trim().startsWith(text));
    const voiceButton = find("语音面试");
    const textButton = find("文本面试");
    return {
      voiceFirst: Boolean(voiceButton && textButton && (voiceButton.compareDocumentPosition(textButton) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0),
      textPressed: textButton?.getAttribute("aria-pressed") === "true",
      hasFormatButtons: buttons.some((item) => /追问式|自由提问/.test((item.textContent ?? "").trim())),
      hasRoundsSelect: dialog.querySelector('[data-slot="select-trigger"]') !== null,
      hasFocus: dialog.querySelector("#interview-focus") !== null,
    };
  })()`);
  assert(darkDialog.voiceFirst && darkDialog.textPressed, "深色下语音面试仍排第一、未配置语音默认文本");
  assert(!darkDialog.hasFormatButtons && !darkDialog.hasRoundsSelect && darkDialog.hasFocus, "深色下无形式 / 轮次选择且侧重点输入正常");
  await closeDialog();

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
