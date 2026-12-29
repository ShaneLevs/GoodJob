/**
 * 岗位评估单按钮 UI 冒烟（隔离实例 + CDP + 本地假模型，不连真实模型）。
 *
 * 覆盖 7d4b7db 的 JobPanel 可见改动：
 * 1. 已跳过且无报告：只有一个「强制重跑」，提示文案完整，标「未评估」、无匹配度徽标；
 * 2. 已跳过且已有旧报告：仍只显示「强制重跑」（跳过态优先），旧报告徽标仍可见；
 * 3. 普通未评估：只有一个「简历评估」；
 * 4. 普通有报告：只有一个「重新评估」；
 * 5. 点击「强制重跑」：立刻「评估中…」并禁用、只新增一个任务、重复点击不再起任务，
 *    且即使岗位标题命中硬筛禁用词仍会调模型（证明确实带 force=true）；
 * 6. 强制评估失败：保留跳过标记与完整提示，按钮回到「强制重跑」；
 * 7. 再次点击成功：清掉跳过标记、写回 88 分报告，按钮变成「重新评估」，提示消失；
 * 8. 已跳过有旧报告重跑成功：旧报告被覆盖并清跳过态；
 * 9. 浅色 / 深色静态状态截图 + 浅色 / 深色「评估中…」截图；
 * 10. 普通岗位在深色下正常评估成功，仍可「重新评估」。
 * 11. 简历完整性报告弹窗：长报告 iframe 跟随内容全高、只有外层一根滚动条。
 *
 * 截图：.tmp/p29-job-eval-ui-shots/；运行日志：logs/p29-job-eval-ui-smoke.log。
 * 用法：pnpm build && node scripts/p29-job-eval-ui-smoke.mjs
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

const VALID_REPORT = {
  roleSummary: "负责前端性能与跨端体验",
  coreDuties: { evidence: "负责编辑器性能优化，首屏从 2s 降到 800ms", score: 35 },
  transferableEvidence: { evidence: "跨端项目经验可迁移", score: 22 },
  hardRequirements: { evidence: "本科，5 年经验", score: 15 },
  toolsIndustry: { evidence: "React / Electron", score: 8 },
  practicalFit: { evidence: "同城，薪资有交集", score: 8 },
  caps: [],
  hardGaps: [],
  summaryReason: "职责高度对口，经验可直接迁移",
  missing: "",
};

/** 假模型：请求挂起，按测试步骤手动释放成功 / 失败响应。 */
function startModelServer() {
  const pending = [];
  let requests = 0;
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
      requests += 1;
      pending.push({ res, bytes: raw.length });
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        server,
        port: typeof address === "object" && address !== null ? address.port : 0,
        pendingCount: () => pending.length,
        requestCount: () => requests,
        releaseNext: (outcome) => {
          const item = pending.shift();
          if (item === undefined) return false;
          if (outcome === "ok") {
            item.res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
            item.res.end(
              JSON.stringify({
                id: `chatcmpl-p29ui-${Date.now()}`,
                object: "chat.completion",
                created: Math.floor(Date.now() / 1000),
                model: "p29-job-eval-ui-model",
                choices: [
                  {
                    index: 0,
                    message: {
                      role: "assistant",
                      content: null,
                      tool_calls: [
                        {
                          id: `call_p29ui_${Date.now()}`,
                          type: "function",
                          function: {
                            name: "submit_match_report",
                            arguments: JSON.stringify(VALID_REPORT),
                          },
                        },
                      ],
                    },
                    finish_reason: "tool_calls",
                  },
                ],
                usage: { prompt_tokens: 120, completion_tokens: 180, total_tokens: 300 },
              }),
            );
          } else {
            item.res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
            item.res.end(
              JSON.stringify({
                error: { message: "模拟模型调用失败", type: "invalid_request_error" },
              }),
            );
          }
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
        `eval failed: ${JSON.stringify(result.exceptionDetails).slice(0, 500)}\n${expression.slice(0, 300)}`,
      );
    }
    return result.result.value;
  }
  return { send, evaluate, errors, ws };
}

// ———————————————— 隔离数据（预置四种岗位状态） ————————————————

const modelServer = await startModelServer();
const home = path.join(REPO, ".tmp", "p29-job-eval-ui-home");
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p29evalui";
const workspaceDir = path.join(dataDir, "workspaces", workspaceId);
fs.mkdirSync(path.join(workspaceDir, "jobs"), { recursive: true });
fs.mkdirSync(path.join(workspaceDir, "resumes", "rs_integrity0001", "reports"), { recursive: true });
fs.mkdirSync(path.join(dataDir, "cache"), { recursive: true });
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });
fs.writeFileSync(
  path.join(dataDir, "workspaces.json"),
  `${JSON.stringify(
    {
      version: 1,
      currentId: workspaceId,
      items: [{ id: workspaceId, name: "评估按钮走查", createdAt: new Date().toISOString() }],
    },
    null,
    2,
  )}\n`,
  { mode: 0o600 },
);
const writeJson = (file, value) =>
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });

writeJson(path.join(workspaceDir, "resumes", "index.json"), {
  items: [{ id: "rs_integrity0001", name: "完整性弹窗走查", createdAt: "2026-12-16T00:00:00.000Z" }],
  currentId: "rs_integrity0001",
});
fs.writeFileSync(
  path.join(workspaceDir, "resumes", "rs_integrity0001", "resume.md"),
  "<table><tr><td><strong>完整性弹窗走查</strong></td></tr></table>\n\n- 主简历正文\n",
  { mode: 0o600 },
);
const longIntegrityBodies = Array.from(
  { length: 140 },
  (_, index) => `<p>第 ${index + 1} 段：这是一段刻意拉长的报告正文，用来验证弹窗只有外层一根滚动条。</p>`,
).join("\n");
writeJson(
  path.join(workspaceDir, "resumes", "rs_integrity0001", "reports", "20261216010000-integrity.json"),
  {
    score: 82,
    html:
      "<!doctype html><html><head><style>body{margin:0;padding:24px;font-family:sans-serif}.page{max-width:720px;margin:0 auto}</style></head>" +
      `<body><div class="page"><h1>简历完整性评估报告</h1><div class="verdict">长报告正文</div>${longIntegrityBodies}` +
      '<table><tr><td>七维评分</td><td>82</td></tr></table></div></body></html>',
    dimensions: [{ name: "基本信息完整性", score: 82, comment: "信息齐全" }],
    conclusion: "长报告验证",
    createdAt: "2026-12-16T01:00:00.000Z",
  },
);

const SKIP_REASON = "触发标题排除词：外包测试";
const oldReport = (score, conclusion) => ({
  score,
  dimensions: [{ name: "核心职责", score: Math.min(score, 40), comment: "旧报告评语" }],
  conclusion,
  evaluatedAt: "2026-12-16T01:00:00.000Z",
});
const baseJob = (id, title, patch = {}) => ({
  id,
  companyId: null,
  title,
  jd: "# JD\n\n负责前端性能优化与跨端体验。",
  url: "",
  salaryBand: "",
  baseLocation: "",
  hrActive: "",
  matchReport: null,
  matchFallback: null,
  prefilterSkip: null,
  greeting: null,
  timeline: [],
  note: "",
  starred: false,
  createdAt: "2026-12-16T00:00:00.000Z",
  updatedAt: "2026-12-16T00:00:00.000Z",
  ...patch,
});
const SEED = {
  skipPlain: {
    id: "job_aaaaaaaa0001",
    title: "外包测试｜已跳过无报告",
    patch: { prefilterSkip: { reason: SKIP_REASON, at: "2026-12-16T00:10:00.000Z" } },
  },
  skipOld: {
    id: "job_aaaaaaaa0002",
    title: "外包测试｜已跳过有旧报告",
    patch: {
      prefilterSkip: { reason: SKIP_REASON, at: "2026-12-16T00:20:00.000Z" },
      matchReport: oldReport(76, "旧报告：建议先补项目量化。"),
    },
  },
  normalPlain: { id: "job_aaaaaaaa0003", title: "普通岗位｜未评估", patch: {} },
  normalOld: {
    id: "job_aaaaaaaa0004",
    title: "普通岗位｜有报告",
    patch: { matchReport: oldReport(82, "旧报告：匹配度不错。") },
  },
  textFallback: {
    id: "job_aaaaaaaa0005",
    title: "普通岗位｜纯文本兜底",
    patch: {
      matchFallback: {
        text: '{\n  "roleSummary": "纯文本兜底原文",\n  "coreDuties": { "evidence": "负责性能优化" }\n}',
        evaluatedAt: "2026-12-16T02:00:00.000Z",
        resumeSource: "main",
        reason: "模型连续多次未通过评分工具的结构与完整性校验",
      },
    },
  },
};
for (const item of Object.values(SEED)) {
  writeJson(
    path.join(workspaceDir, "jobs", `${item.id}.json`),
    baseJob(item.id, item.title, item.patch),
  );
}
markOnboardingDone(dataDir);

const shotsDir = path.join(REPO, ".tmp", "p29-job-eval-ui-shots");
fs.rmSync(shotsDir, { recursive: true, force: true });
fs.mkdirSync(shotsDir, { recursive: true });

const port = await freePort();
const logFile = path.join(REPO, "logs", "p29-job-eval-ui-smoke.log");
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
  window.__panel = {
    root: () => document.querySelector('section[aria-label="数据面板"]'),
    tabs: () => {
      const root = window.__panel.root();
      if (root === null) return [];
      const top = root.getBoundingClientRect().top;
      return [...root.querySelectorAll("button")].filter((node) => {
        const rect = node.getBoundingClientRect();
        return rect.height > 0 && rect.top >= top - 1 && rect.bottom <= top + 46;
      });
    },
    activeLabel: () => {
      const root = window.__panel.root();
      const active = root === null ? null : root.querySelector('button[aria-current="page"]');
      return active === null ? "" : (active.textContent ?? "").trim();
    },
    tapTab: (label) => {
      const hit = window.__panel.tabs().find((node) => (node.textContent ?? "").trim() === label);
      if (hit === undefined) return false;
      window.__tap(hit);
      return true;
    },
  };
  window.__evalButtonInfo = () => {
    const root = window.__panel.root();
    if (root === null) return null;
    const labels = new Set(["简历评估", "重新评估", "强制重跑", "评估中…"]);
    const visible = (node) => {
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
    };
    const evalButtons = [...root.querySelectorAll("button")]
      .filter((node) => visible(node) && labels.has((node.textContent ?? "").trim()))
      .map((node) => ({
        text: (node.textContent ?? "").trim(),
        disabled: node.disabled === true,
        ariaBusy: node.getAttribute("aria-busy"),
        title: node.getAttribute("title") ?? "",
      }));
    const hint = [...root.querySelectorAll("p")].find((node) =>
      (node.textContent ?? "").includes("上次评估已跳过"));
    const scoreBtn = root.querySelector('button[aria-label="查看评分卡"]');
    const fallbackBtn = root.querySelector('button[aria-label="查看纯文本评估"]');
    return {
      evalButtons,
      hintVisible: hint !== undefined && visible(hint),
      hintText: hint === null || hint === undefined ? "" : hint.textContent ?? "",
      scoreText: scoreBtn === null ? null : (scoreBtn.textContent ?? "").trim(),
      fallbackText: fallbackBtn === null ? null : (fallbackBtn.textContent ?? "").trim(),
      text: root.innerText,
    };
  };
  return "setup ready";
})()`;

let evaluate = null;

async function waitFor(expression, timeoutMs = 5000, label = expression) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evaluate(expression)) return true;
    await sleep(150);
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

/** 右栏停在某个列表页签上：右栏关着就点顶栏「展开数据面板」，页签不在就点「+」新开。 */
async function ensurePanelTab(tabLabel, menuText) {
  const open = await evaluate(`(() => {
    if (window.__panel.root() !== null) return true;
    const button = [...document.querySelectorAll("button")].find((node) =>
      (node.getAttribute("aria-label") ?? "").startsWith("展开数据面板"));
    if (button === undefined) return false;
    window.__tap(button);
    return true;
  })()`);
  if (!open) {
    const back = await evaluate(`(() => {
      const hit = [...document.querySelectorAll("aside nav button")].find((node) =>
        (node.textContent ?? "").trim().includes("GoodJob"));
      if (hit === undefined) return false;
      window.__tap(hit);
      return true;
    })()`);
    if (!back) throw new Error("右栏数据面板打不开（左栏也回不到 GoodJob）");
    await sleep(900);
  }
  await sleep(350);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (await evaluate(`window.__panel.tapTab(${JSON.stringify(tabLabel)})`)) {
      await sleep(700);
      return;
    }
    if (attempt > 0) break;
    const opened = await evaluate(`(() => {
      const trigger = document.querySelector('button[aria-label="打开数据面板"]');
      if (trigger === null) return false;
      window.__tap(trigger);
      return true;
    })()`);
    if (!opened) throw new Error("找不到页签条上的「+」按钮");
    await sleep(350);
    const picked = await evaluate(`(() => {
      const item = [...document.querySelectorAll('[role="menuitem"]')].find((node) =>
        (node.textContent ?? "").includes(${JSON.stringify(menuText)}));
      if (item === undefined) return false;
      window.__tap(item);
      return true;
    })()`);
    if (!picked) throw new Error(`「+」下拉里找不到「${menuText}」`);
    await sleep(700);
  }
  throw new Error(`右栏页签里找不到「${tabLabel}」`);
}

async function openJobRow(title) {
  await ensurePanelTab("岗位", "岗位列表");
  const opened = await evaluate(`(() => {
    const root = window.__panel.root();
    if (root === null) return false;
    const row = [...root.querySelectorAll("li button")].find((node) =>
      (node.textContent ?? "").includes(${JSON.stringify(title)}));
    if (row === undefined) return false;
    window.__tap(row);
    return true;
  })()`);
  assert(opened, `岗位列表里有「${title}」这一行`);
  await waitFor(
    `window.__panel.activeLabel().includes(${JSON.stringify(title)})`,
    5000,
    `job 页签标题变成「${title}」`,
  );
  await waitFor(
    `(() => {
      const h2 = window.__panel.root()?.querySelector("h2");
      return h2 !== null && h2 !== undefined && (h2.textContent ?? "").includes(${JSON.stringify(title)});
    })()`,
    5000,
    `详情面板头显示「${title}」`,
  );
  await sleep(150);
}

const expectedSkipHint = `上次评估已跳过：${SKIP_REASON}。点「强制重跑」只在本次忽略这条硬筛，直接调用模型评估，不会修改求职偏好。`;

let client = null;
try {
  const target = await findTarget(port);
  client = await connect(target);
  const { send, evaluate: rawEvaluate, errors } = client;
  evaluate = rawEvaluate;
  await send("Runtime.enable");
  await send("Page.enable");

  const shot = async (name) => {
    await sleep(350);
    const image = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(shotsDir, name), Buffer.from(image.data, "base64"));
    console.log(`  截图 .tmp/p29-job-eval-ui-shots/${name}`);
  };

  for (let i = 0; i < 100; i += 1) {
    const ready = await evaluate(
      `document.querySelector("nav") !== null && window.goodjob?.workspace !== undefined`,
    ).catch(() => false);
    if (ready) break;
    await sleep(400);
  }

  // 配置本地假模型并保存主简历；改完 models.save 后重载一次让顶栏模型状态生效。
  await evaluate(`(async () => {
    await window.goodjob.models.save({
      providers: [{
        id: "mock", name: "Mock", protocol: "openai-chat",
        baseURL: "http://127.0.0.1:${modelServer.port}/v1",
        enabled: true, apiKey: "test-key",
        models: [{
          id: "p29-job-eval-ui-model", name: "P29 Job Eval UI Model", enabled: true,
          contextWindow: 200000, maxOutputTokens: 64000,
          toolCall: true, structuredOutput: false
        }]
      }],
      defaultModel: { providerId: "mock", modelId: "p29-job-eval-ui-model" },
      autoFallback: false
    });
    return true;
  })()`);
  await sleep(250);
  await send("Page.reload");
  await sleep(1000);
  await waitFor(
    `document.querySelector("nav") !== null && window.goodjob?.workspace !== undefined`,
    15000,
    "重载后应用可用",
  );
  await evaluate(TAP_SETUP);
  await evaluate(`document.documentElement.classList.remove("dark")`);
  await sleep(400);
  await evaluate(
    `window.goodjob.resume.save({ kind: "main" }, "# 主简历\\n\\n- 负责编辑器性能优化，首屏从 2s 降到 800ms")`,
  );
  // 两个已跳过岗位的标题命中「外包测试」硬筛词：强制重跑若没带 force 会被直接跳过、不会调模型。
  await evaluate(
    `window.goodjob.jobSearch.save({ filters: { job: { excludeTitleWords: ["外包测试"] } } })`,
  );
  await sleep(250);

  const jobsList = () => evaluate(`window.goodjob.jobs.list()`);
  const jobById = async (id) => (await jobsList()).find((item) => item.id === id) ?? null;
  const detail = () => evaluate(`window.__evalButtonInfo()`);
  const clickEvalButton = async (expectedText) => {
    const clicked = await evaluate(`(() => {
      const root = window.__panel.root();
      if (root === null) return false;
      const button = [...root.querySelectorAll("button")].find((node) =>
        (node.textContent ?? "").trim() === ${JSON.stringify(expectedText)});
      if (button === undefined) return false;
      window.__tap(button);
      return true;
    })()`);
    assert(clicked, `点击「${expectedText}」按钮`);
  };
  const assertOnlyButton = (state, label, prefix) => {
    assert(state !== null, `${prefix}：详情面板可读`);
    assert(state.evalButtons.length === 1, `${prefix}：只出现一个评估按钮（实际 ${state.evalButtons.length} 个）`);
    const button = state.evalButtons[0];
    assert(button.text === label, `${prefix}：评估按钮文案为「${label}」（实际「${button.text}」）`);
    return button;
  };

  // ———————————————— 1. 浅色四种静态状态 ————————————————
  console.log("① 浅色：四种岗位的静态按钮 / 提示 / 徽标");
  await openJobRow(SEED.skipPlain.title);
  let state = await detail();
  let button = assertOnlyButton(state, "强制重跑", "已跳过无报告");
  assert(button.disabled === false, "已跳过无报告：「强制重跑」可点");
  assert(
    button.title === "忽略求职偏好里的硬筛条件，本次强制调用模型评估",
    "已跳过无报告：按钮 title 说明本次强制绕过硬筛",
  );
  assert(state.hintVisible, "已跳过无报告：显示跳过提示且可见");
  assert(state.hintText === expectedSkipHint, "已跳过无报告：提示文案完整（只对本次忽略硬筛、不改求职偏好）");
  assert(state.scoreText === null && state.text.includes("未评估"), "已跳过无报告：标「未评估」且没有匹配度徽标");
  await shot("light-skipped.png");

  await openJobRow(SEED.skipOld.title);
  state = await detail();
  button = assertOnlyButton(state, "强制重跑", "已跳过有旧报告");
  assert(button.disabled === false, "已跳过有旧报告：「强制重跑」可点");
  assert(state.hintVisible && state.hintText === expectedSkipHint, "已跳过有旧报告：提示文案仍完整显示");
  assert(state.scoreText !== null && state.scoreText.includes("76"), "已跳过有旧报告：旧报告 76 分徽标仍可见");
  assert(!state.text.includes("重新评估") && !state.text.includes("简历评估"), "已跳过有旧报告：不显示普通评估按钮");
  await shot("light-skipped-old.png");

  await openJobRow(SEED.normalPlain.title);
  state = await detail();
  button = assertOnlyButton(state, "简历评估", "普通未评估");
  assert(button.disabled === false && button.title === "", "普通未评估：「简历评估」可点且没有强制说明");
  assert(!state.hintVisible && state.hintText === "", "普通未评估：不显示跳过提示");
  assert(state.scoreText === null && state.text.includes("未评估"), "普通未评估：标「未评估」且没有匹配度徽标");
  await shot("light-normal-plain.png");

  await openJobRow(SEED.normalOld.title);
  state = await detail();
  button = assertOnlyButton(state, "重新评估", "普通有报告");
  assert(button.disabled === false && button.title === "", "普通有报告：「重新评估」可点且没有强制说明");
  assert(!state.hintVisible, "普通有报告：不显示跳过提示");
  assert(state.scoreText !== null && state.scoreText.includes("82"), "普通有报告：旧报告 82 分徽标可见");
  await shot("light-normal-old.png");

  // 纯文本兜底：无分数徽标、显示「文本报告」，点开弹窗按纯文本展示原文。
  const openFallbackDialog = async () => {
    const clicked = await evaluate(`(() => {
      const button = window.__panel.root()?.querySelector('button[aria-label="查看纯文本评估"]');
      if (button === null || button === undefined) return false;
      window.__tap(button);
      return true;
    })()`);
    assert(clicked, "点击「文本报告」打开纯文本弹窗");
    await waitFor(
      `(document.querySelector('[data-slot="dialog-content"]')?.innerText ?? "").includes("本次评估未生成匹配度分数")`,
      5000,
      "纯文本兜底弹窗出现",
    );
    const text = await evaluate(`document.querySelector('[data-slot="dialog-content"]')?.innerText ?? ""`);
    assert(text.includes("纯文本兜底原文") && text.includes("模型连续多次未通过评分工具"), "纯文本弹窗展示原文与兜底原因");
  };
  const closeDialog = async () => {
    await evaluate(`document.querySelector('[data-slot="dialog-close"]')?.click()`);
    await waitFor(
      `document.querySelector('[data-slot="dialog-content"]') === null`,
      3000,
      "弹窗关闭",
    );
  };

  await openJobRow(SEED.textFallback.title);
  state = await detail();
  button = assertOnlyButton(state, "重新评估", "纯文本兜底岗位");
  assert(button.disabled === false && !state.hintVisible, "纯文本兜底岗位：「重新评估」可点、无跳过提示");
  assert(state.scoreText === null && state.fallbackText !== null && state.fallbackText.includes("文本报告"), "纯文本兜底岗位：没有分数徽标，显示「文本报告」入口");
  await shot("light-text-fallback.png");
  await openFallbackDialog();
  await shot("light-text-fallback-dialog.png");
  await closeDialog();

  // ———————————————— 2. 深色静态状态 ————————————————
  console.log("② 深色：四种岗位的静态按钮 / 提示 / 徽标");
  await evaluate(`document.documentElement.classList.add("dark")`);
  await sleep(450);

  await openJobRow(SEED.skipPlain.title);
  state = await detail();
  button = assertOnlyButton(state, "强制重跑", "深色已跳过无报告");
  assert(button.disabled === false && state.hintVisible && state.hintText === expectedSkipHint, "深色已跳过无报告：按钮与完整提示可见");
  assert(state.scoreText === null && state.text.includes("未评估"), "深色已跳过无报告：未评估、无徽标");
  await shot("dark-skipped.png");

  await openJobRow(SEED.skipOld.title);
  state = await detail();
  button = assertOnlyButton(state, "强制重跑", "深色已跳过有旧报告");
  assert(button.disabled === false && state.hintVisible, "深色已跳过有旧报告：强制重跑与提示可见");
  assert(state.scoreText !== null && state.scoreText.includes("76"), "深色已跳过有旧报告：旧报告 76 分徽标可见");
  await shot("dark-skipped-old.png");

  await openJobRow(SEED.normalPlain.title);
  state = await detail();
  button = assertOnlyButton(state, "简历评估", "深色普通未评估");
  assert(button.disabled === false && !state.hintVisible && state.scoreText === null, "深色普通未评估：「简历评估」、无提示、无徽标");
  await shot("dark-normal-plain.png");

  await openJobRow(SEED.normalOld.title);
  state = await detail();
  button = assertOnlyButton(state, "重新评估", "深色普通有报告");
  assert(button.disabled === false && !state.hintVisible, "深色普通有报告：「重新评估」、无提示");
  assert(state.scoreText !== null && state.scoreText.includes("82"), "深色普通有报告：旧报告 82 分徽标可见");
  await shot("dark-normal-old.png");

  await openJobRow(SEED.textFallback.title);
  state = await detail();
  button = assertOnlyButton(state, "重新评估", "深色纯文本兜底岗位");
  assert(state.scoreText === null && state.fallbackText !== null && state.fallbackText.includes("文本报告"), "深色纯文本兜底岗位：无分数徽标、显示「文本报告」");
  await openFallbackDialog();
  await shot("dark-text-fallback-dialog.png");
  await closeDialog();

  await evaluate(`document.documentElement.classList.remove("dark")`);
  await sleep(400);

  // ———————————————— 3. 已跳过无报告：点击、进行中、失败保留、重试成功 ————————————————
  console.log("③ 已跳过无报告：强制重跑进行中 → 失败保留跳过态 → 重试成功");
  await openJobRow(SEED.skipPlain.title);
  const tasksBefore = (await evaluate(`window.goodjob.tasks.list()`)).length;
  await clickEvalButton("强制重跑");
  await waitFor(
    `(() => {
      const s = window.__evalButtonInfo();
      return s !== null && s.evalButtons.length === 1
        && s.evalButtons[0].text === "评估中…"
        && s.evalButtons[0].disabled === true
        && s.evalButtons[0].ariaBusy === "true";
    })()`,
    2500,
    "点击后立刻显示「评估中…」并禁用",
  );
  await waitCondition(() => modelServer.pendingCount() === 1, "强制重跑请求到达本地假模型", 5000);
  passed += 3;
  console.log("  ✓ 点击后立刻显示「评估中…」、disabled 与 aria-busy=true");
  console.log("  ✓ 标题命中硬筛词的岗位依然调用了模型（确实带 force=true）");
  console.log("  ✓ 请求只发出 1 次");
  let runningTasks = (await evaluate(`window.goodjob.tasks.list()`)).filter(
    (task) => task.type === "job-match" && task.target === SEED.skipPlain.id,
  );
  assert(runningTasks.length === 1 && runningTasks[0].status === "running", "只新增一个运行中的 job-match 任务");
  await shot("light-evaluating.png");

  // 进行中再点一次（disabled 按钮不会真正触发 click）：任务数、模型请求数都不应增加。
  await clickEvalButton("评估中…");
  await sleep(450);
  const tasksAfterExtra = (await evaluate(`window.goodjob.tasks.list()`)).filter(
    (task) => task.type === "job-match" && task.target === SEED.skipPlain.id,
  );
  assert(
    (await evaluate(`window.goodjob.tasks.list()`)).length === tasksBefore + 1
    && tasksAfterExtra.length === 1
    && modelServer.requestCount() === 1,
    "进行中重复点击不会重复起任务或重复调模型",
  );
  assert(modelServer.pendingCount() === 1, "失败的假模型响应仍挂起（等待释放）");

  // 释放失败响应：跳过标记与提示必须原样保留，按钮回到「强制重跑」。
  assert(modelServer.releaseNext("fail"), "释放模拟失败响应");
  await waitFor(
    `(() => {
      const s = window.__evalButtonInfo();
      return s !== null && s.evalButtons.length === 1
        && s.evalButtons[0].text === "强制重跑"
        && s.evalButtons[0].disabled === false;
    })()`,
    8000,
    "失败后按钮回到可点的「强制重跑」",
  );
  state = await detail();
  assertOnlyButton(state, "强制重跑", "失败后");
  assert(state.hintVisible && state.hintText === expectedSkipHint, "强制评估失败后：完整提示仍在");
  let job = await jobById(SEED.skipPlain.id);
  assert(job.prefilterSkip !== null && job.prefilterSkip.reason === SKIP_REASON, "强制评估失败后：store 里跳过标记与原因原样保留");
  assert(job.matchReport === null, "强制评估失败后：没有伪造匹配度报告");
  const failedTask = (await evaluate(`window.goodjob.tasks.list()`)).find(
    (task) => task.type === "job-match" && task.target === SEED.skipPlain.id,
  );
  assert(failedTask?.status === "failed" && (failedTask.error ?? "") !== "", "失败任务标 failed 并带人话原因");
  await shot("light-after-failure.png");

  // 再次点击（一键重试）→ 释放成功响应：清跳过标记、写回 88 分、按钮变「重新评估」。
  await clickEvalButton("强制重跑");
  await waitFor(
    `(() => {
      const s = window.__evalButtonInfo();
      return s !== null && s.evalButtons.length === 1 && s.evalButtons[0].text === "评估中…" && s.evalButtons[0].disabled === true;
    })()`,
    2500,
    "重试点击后再次进入「评估中…」",
  );
  await waitCondition(() => modelServer.pendingCount() === 1, "重试请求到达本地假模型", 5000);
  assert(modelServer.requestCount() === 2 && modelServer.releaseNext("ok"), "第二次强制重跑成功后返回 88 分报告");
  await waitFor(
    `(() => {
      const s = window.__evalButtonInfo();
      return s !== null && s.evalButtons.length === 1
        && s.evalButtons[0].text === "重新评估"
        && s.evalButtons[0].disabled === false;
    })()`,
    8000,
    "成功后按钮变成可点的「重新评估」",
  );
  state = await detail();
  assertOnlyButton(state, "重新评估", "重试成功后");
  assert(!state.hintVisible, "重试成功后：跳过提示消失");
  assert(state.scoreText !== null && state.scoreText.includes("88"), "重试成功后：显示 88 分匹配度徽标");
  job = await jobById(SEED.skipPlain.id);
  assert(job.prefilterSkip === null, "重试成功后：store 里跳过标记已清除");
  assert(job.matchReport !== null && job.matchReport.score === 88, "重试成功后：匹配度报告落库 88 分");
  await shot("light-after-success.png");

  // ———————————————— 4. 已跳过有旧报告：强制重跑成功覆盖并清跳过态 ————————————————
  console.log("④ 已跳过有旧报告：强制重跑成功覆盖旧报告并清跳过态");
  await openJobRow(SEED.skipOld.title);
  await clickEvalButton("强制重跑");
  await waitFor(
    `(() => {
      const s = window.__evalButtonInfo();
      return s !== null && s.evalButtons.length === 1 && s.evalButtons[0].text === "评估中…" && s.evalButtons[0].disabled === true;
    })()`,
    2500,
    "已跳过有旧报告：点击后进入「评估中…」并禁用",
  );
  await waitCondition(() => modelServer.pendingCount() === 1, "有旧报告的强制请求到达本地假模型", 5000);
  assert(modelServer.requestCount() === 3 && modelServer.releaseNext("ok"), "第三次请求成功返回新报告");
  await waitFor(
    `(() => {
      const s = window.__evalButtonInfo();
      return s !== null && s.evalButtons.length === 1
        && s.evalButtons[0].text === "重新评估"
        && s.evalButtons[0].disabled === false;
    })()`,
    8000,
    "有旧报告重跑成功后按钮变为「重新评估」",
  );
  state = await detail();
  assertOnlyButton(state, "重新评估", "有旧报告重跑成功后");
  assert(!state.hintVisible, "有旧报告重跑成功后：跳过提示消失");
  assert(state.scoreText !== null && state.scoreText.includes("88"), "有旧报告重跑成功后：徽标更新为 88 分");
  job = await jobById(SEED.skipOld.id);
  assert(job.prefilterSkip === null && job.matchReport !== null && job.matchReport.score === 88, "有旧报告重跑成功后：落库 88 分且跳过标记清空");

  // ———————————————— 5. 深色下普通岗位正常评估成功 ————————————————
  console.log("⑤ 深色：普通岗位正常评估进行中 → 成功");
  await evaluate(`document.documentElement.classList.add("dark")`);
  await sleep(450);
  await openJobRow(SEED.normalOld.title);
  state = await detail();
  button = assertOnlyButton(state, "重新评估", "深色普通岗位评估前");
  assert(button.disabled === false && !state.hintVisible, "深色普通岗位：评估前「重新评估」可点、无跳过提示");
  await clickEvalButton("重新评估");
  await waitFor(
    `(() => {
      const s = window.__evalButtonInfo();
      return s !== null && s.evalButtons.length === 1 && s.evalButtons[0].text === "评估中…" && s.evalButtons[0].disabled === true;
    })()`,
    2500,
    "深色普通岗位：点击后进入「评估中…」并禁用",
  );
  await waitCondition(() => modelServer.pendingCount() === 1, "普通岗位评估请求到达本地假模型", 5000);
  assert(modelServer.requestCount() === 4, "普通岗位评估只发起了第四次模型请求");
  await shot("dark-evaluating.png");
  assert(modelServer.releaseNext("ok"), "释放普通岗位评估成功响应");
  await waitFor(
    `(() => {
      const s = window.__evalButtonInfo();
      return s !== null && s.evalButtons.length === 1
        && s.evalButtons[0].text === "重新评估"
        && s.evalButtons[0].disabled === false;
    })()`,
    8000,
    "深色普通岗位评估成功后恢复可点的「重新评估」",
  );
  state = await detail();
  assertOnlyButton(state, "重新评估", "深色普通岗位评估成功后");
  assert(state.scoreText !== null && state.scoreText.includes("88"), "深色普通岗位评估成功后：徽标更新为 88 分");
  job = await jobById(SEED.normalOld.id);
  assert(job.prefilterSkip === null && job.matchReport !== null && job.matchReport.score === 88, "深色普通岗位评估成功后：落库 88 分、无跳过标记");
  await shot("dark-after-success.png");
  await evaluate(`document.documentElement.classList.remove("dark")`);

  // ———————————————— 6. 简历完整性报告弹窗：只有外层一根纵向滚动条 ————————————————
  console.log("⑥ 简历完整性报告弹窗：单滚动条与 iframe 全高");
  await ensurePanelTab("简历", "简历");
  const reportOpened = await evaluate(`(() => {
    const root = window.__panel.root();
    if (root === null) return false;
    const button = [...root.querySelectorAll("button")].find((node) =>
      (node.textContent ?? "").trim() === "报告");
    if (button === undefined) return false;
    window.__tap(button);
    return true;
  })()`);
  assert(reportOpened, "简历面板有「报告」按钮并可打开完整性弹窗");
  await waitFor(
    `(() => {
      const dialog = document.querySelector('[data-slot="dialog-content"]');
      const frame = dialog?.querySelector('iframe[title="简历完整性报告"]');
      if (dialog === null || frame === null || frame === undefined) return false;
      const body = frame.contentDocument?.body;
      if (!body || !(body.innerText ?? "").includes("简历完整性评估报告")) return false;
      const contentHeight = Math.ceil(frame.contentDocument.documentElement.scrollHeight);
      return Math.ceil(frame.getBoundingClientRect().height) >= contentHeight;
    })()`,
    6000,
    "完整性报告弹窗与 iframe 内容加载完成",
  );
  const dialogMetrics = await evaluate(`(() => {
    const dialog = document.querySelector('[data-slot="dialog-content"]');
    const frame = dialog?.querySelector('iframe[title="简历完整性报告"]');
    const shell = frame?.parentElement ?? null;
    if (dialog === null || frame === null || shell === null) return null;
    const doc = frame.contentDocument;
    const scrollHeight = Math.ceil(doc.documentElement.scrollHeight);
    const viewportHeight = Math.ceil(doc.documentElement.clientHeight);
    const measuredHeight = Math.ceil(frame.getBoundingClientRect().height);
    const overflow = getComputedStyle(shell).overflowY;
    return {
      scrollHeight,
      viewportHeight,
      measuredHeight,
      shellOverflow: overflow,
      scrolling: frame.getAttribute("scrolling"),
      dialogScrollable: dialog.scrollHeight > dialog.clientHeight,
      shellScrollable: shell.scrollHeight > shell.clientHeight,
    };
  })()`);
  assert(dialogMetrics !== null, "能读取完整性弹窗与 iframe 的尺寸");
  assert(dialogMetrics.scrollHeight > 4000, `报告内容超过旧 4000px 上限（实际 ${dialogMetrics.scrollHeight}px）`);
  assert(
    dialogMetrics.measuredHeight >= dialogMetrics.scrollHeight,
    `iframe 高度跟随整份报告，不再截断（iframe ${dialogMetrics.measuredHeight}px ≥ 内容 ${dialogMetrics.scrollHeight}px）`,
  );
  assert(dialogMetrics.scrolling === "no", "iframe 填满内容后关闭自身滚动");
  assert(dialogMetrics.shellOverflow === "auto" && dialogMetrics.shellScrollable, "只有 ReportShell 承担纵向滚动");
  assert(
    dialogMetrics.scrollHeight <= dialogMetrics.viewportHeight,
    `iframe 文档视口覆盖全部内容，内部不会出现滚动条（内容 ${dialogMetrics.scrollHeight}px ≤ 视口 ${dialogMetrics.viewportHeight}px）`,
  );
  await shot("light-integrity-report.png");
  await evaluate(`document.documentElement.classList.add("dark")`);
  await sleep(450);
  await shot("dark-integrity-report.png");
  await evaluate(`document.documentElement.classList.remove("dark")`);
  await sleep(300);
  const reportClosed = await evaluate(`(() => {
    const button = document.querySelector('[data-slot="dialog-close"]');
    if (button === null) return false;
    button.click();
    return true;
  })()`);
  assert(reportClosed, "关闭完整性报告弹窗");
  await waitFor(`document.querySelector('[data-slot="dialog-content"]') === null`, 3000, "完整性报告弹窗关闭");

  assert(modelServer.pendingCount() === 0, "结束时没有遗留挂起的假模型请求");
  assert(errors.length === 0, `走查过程没有未捕获异常${errors.length > 0 ? `（${errors[0]}）` : ""}`);

  console.log(`\np29-job-eval-ui-smoke: ok（${passed} 项检查）`);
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
  fs.rmSync(home, { recursive: true, force: true });
}
