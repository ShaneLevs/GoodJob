/**
 * P50 上下文用量分段色条界面走查（一次性脚本，不入构建）。
 *
 * 用 CDP 驱动隔离实例，种子会话包含用户输入、助手正文、思考内容和已有摘要，
 * 不调用模型网关；上下文用量由 main 的估算器真实计算。检查：
 * 1. 悬浮「上下文用量」按钮能打开明细；
 * 2. 进度条按「指令 / 输入 / 输出 / 思考」分成四段，色块与明细行一一对应且互不相同；
 * 3. 每段宽度严格按实际 token 占比，已用部分与总窗口之比正确，未用部分保留轨道色；
 * 4. 总量、百分比、自动压缩提示与手动压缩按钮照旧；
 * 5. 浅色 / 深色各截一张整窗图。
 *
 * 用法（先 `pnpm build`）：
 *   node scripts/p50-context-usage-ui-smoke.mjs light
 *   node scripts/p50-context-usage-ui-smoke.mjs dark
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { markOnboardingDone } from "./lib/test-home.mjs";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const theme = process.argv[2] ?? "light";
if (theme !== "light" && theme !== "dark") {
  console.error("用法：node scripts/p50-context-usage-ui-smoke.mjs [light|dark]");
  process.exit(2);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
  return { ws, send, evaluate, errors };
}

const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  console.log(`  ✓ ${message}`);
};

const approx = (actual, expected, tolerance) => Math.abs(actual - expected) <= tolerance;

const lines = (prefix, count) =>
  Array.from({ length: count }, (_, index) => `${prefix}第 ${index + 1} 条：沟通经历与岗位匹配情况。`).join(
    "\n",
  );

// 摘要抬高「指令」占用；三段消息分别覆盖 input / output / reasoning，四段都有可见宽度。
const SUMMARY_TEXT = lines("已有摘要", 120);
const INPUT_TEXT = lines("输入占用", 260);
const OUTPUT_TEXT = lines("输出占用", 280);
const REASONING_TEXT = lines("思考占用", 240);

// ———————————————— 准备隔离数据目录 ————————————————

const home = path.join(REPO, ".tmp", `p50-context-home-${theme}`);
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p50context";
const conversationsDir = path.join(dataDir, "workspaces", workspaceId, "conversations");
fs.mkdirSync(conversationsDir, { recursive: true });
markOnboardingDone(dataDir);
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });

fs.writeFileSync(
  path.join(dataDir, "workspaces.json"),
  `${JSON.stringify(
    {
      version: 1,
      currentId: workspaceId,
      items: [{ id: workspaceId, name: "上下文用量走查", createdAt: new Date().toISOString() }],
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
          id: "p50",
          name: "P50 本地估算",
          protocol: "openai-chat",
          baseURL: "http://127.0.0.1:9/v1",
          enabled: true,
          models: [
            {
              id: "p50-model",
              name: "P50 Model",
              enabled: true,
              contextWindow: 100000,
              maxOutputTokens: 16000,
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

const now = new Date().toISOString();
fs.writeFileSync(
  path.join(conversationsDir, "agent.json"),
  `${JSON.stringify(
    {
      key: "agent",
      messages: [
        { id: "p50-u1", role: "user", parts: [{ type: "text", text: INPUT_TEXT }] },
        {
          id: "p50-a1",
          role: "assistant",
          parts: [
            { type: "reasoning", text: REASONING_TEXT },
            { type: "text", text: OUTPUT_TEXT },
          ],
        },
      ],
      summarizedFrom: 0,
      summary: SUMMARY_TEXT,
      title: "上下文用量走查",
      titleGenerated: true,
      createdAt: now,
      updatedAt: now,
      archivedAt: null,
    },
    null,
    2,
  )}\n`,
);
fs.writeFileSync(
  path.join(conversationsDir, "threads.json"),
  `${JSON.stringify(
    {
      version: 1,
      threads: [
        {
          key: "agent",
          title: "上下文用量走查",
          createdAt: now,
          updatedAt: now,
          messageCount: 2,
          archivedAt: null,
        },
      ],
    },
    null,
    2,
  )}\n`,
);

// ———————————————— 启动并连接隔离实例 ————————————————

const port = await freePort();
const logFile = path.join(REPO, "logs", `p50-context-usage-${theme}.log`);
const logStream = fs.openSync(logFile, "w");
const childEnv = {
  ...process.env,
  GOODJOB_HOME: home,
  GOODJOB_DATA_DIR: dataDir,
  GOODJOB_EGO_BROWSER: "/nonexistent",
};
// 某些自动化环境会把 Electron 当 Node 跑；桌面走查必须真正启动 GUI。
delete childEnv.ELECTRON_RUN_AS_NODE;
const electronArgs = [".", `--remote-debugging-port=${port}`];
// 受限容器里 Chromium 的子进程沙箱不可用，仅在显式要求时放宽本次走查进程。
if (process.env.GOODJOB_TEST_NO_SANDBOX === "1") electronArgs.push("--no-sandbox");
const child = spawn(
  path.join(REPO, "node_modules", ".bin", "electron"),
  electronArgs,
  {
    cwd: REPO,
    env: childEnv,
    detached: true,
    stdio: ["ignore", logStream, logStream],
  },
);
child.unref();

let client = null;
try {
  const target = await findTarget(port);
  client = await connect(target);
  const { send, evaluate, errors } = client;
  await send("Runtime.enable");
  await send("Page.enable");

  for (let i = 0; i < 75; i++) {
    const ready = await evaluate(`(() => {
      const button = [...document.querySelectorAll("button")].find(
        (b) => b.getAttribute("aria-label") === "上下文用量",
      );
      return Boolean(button);
    })()`);
    if (ready === true) break;
    await sleep(400);
  }
  await evaluate(`(() => {
    document.documentElement.classList.toggle("dark", ${theme === "dark"});
    return true;
  })()`);
  await sleep(500);

  console.log(`上下文用量分段色条走查（theme=${theme}）`);

  // 先把指针移到空处，保证后续是悬停触发而不是焦点触发。
  await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 8, y: 300 });

  const trigger = await evaluate(`(() => {
    const button = [...document.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-label") === "上下文用量",
    );
    if (!button) return null;
    const rect = button.getBoundingClientRect();
    return {
      x: rect.x + rect.width / 2,
      y: rect.y + rect.height / 2,
      text: (button.innerText ?? "").trim(),
    };
  })()`);
  assert(trigger !== null, "找到上下文用量入口");
  assert(/^\d+%$/.test(trigger.text), `入口显示整数百分比（实际「${trigger.text}」）`);

  let opened = false;
  for (let attempt = 0; attempt < 3 && !opened; attempt += 1) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: trigger.x + attempt,
      y: trigger.y,
    });
    for (let i = 0; i < 30; i += 1) {
      opened = await evaluate(
        `document.querySelector('[data-slot="hover-card-content"] [data-slot="context-usage-bar"]') !== null`,
      );
      if (opened) break;
      await sleep(100);
    }
  }
  assert(opened, "悬停后打开上下文明细");

  const OVERVIEW_EXPR = `(async () => {
    const usage = await window.goodjob.chat.context("agent");
    const content = document.querySelector('[data-slot="hover-card-content"]');
    const bar = content?.querySelector('[data-slot="context-usage-bar"]');
    const fill = bar?.querySelector('[data-slot="context-usage-fill"]');
    if (!content || !bar || !fill) return null;
    const barRect = bar.getBoundingClientRect();
    const fillRect = fill.getBoundingClientRect();
    const rectOf = (el) => {
      const rect = el.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    };
    return {
      usage,
      ariaNow: bar.getAttribute("aria-valuenow"),
      ariaText: bar.getAttribute("aria-valuetext"),
      bar: {
        ...rectOf(bar),
        radius: getComputedStyle(bar).borderRadius,
        track: getComputedStyle(bar).backgroundColor,
      },
      fill: {
        ...rectOf(fill),
        widthPercent: barRect.width > 0 ? (fillRect.width / barRect.width) * 100 : 0,
      },
      segments: [...bar.querySelectorAll('[data-slot="context-usage-segment"]')].map((el) => ({
        key: el.getAttribute("data-key"),
        ...rectOf(el),
        color: getComputedStyle(el).backgroundColor,
      })),
      swatches: [...content.querySelectorAll('[data-slot="context-usage-swatch"]')].map((el) => ({
        key: el.getAttribute("data-key"),
        ...rectOf(el),
        color: getComputedStyle(el).backgroundColor,
        row: (el.parentElement?.parentElement?.innerText ?? "").replace(/\\s+/g, " ").trim(),
      })),
      text: (content.innerText ?? "").trim(),
      buttons: [...content.querySelectorAll("button")].map((el) => (el.innerText ?? "").trim()),
    };
  })()`;

  const state = await evaluate(OVERVIEW_EXPR);
  assert(state !== null, "上下文明细里有分段用量条");

  const { usage } = state;
  const rows = [
    {
      key: "instructions",
      label: "指令",
      value: usage.instructions,
      gradient: "grey",
    },
    { key: "input", label: "输入", value: usage.input, gradient: "purple" },
    { key: "output", label: "输出", value: usage.output, gradient: "blue" },
    { key: "reasoning", label: "思考", value: usage.reasoning, gradient: "amber" },
  ];
  const total = rows.reduce((sum, row) => sum + row.value, 0);
  assert(total > 0 && total === usage.used, "四项之和等于上下文已用量");
  assert(
    rows.every((row) => row.value > 0),
    `四个分项都有用量（${rows.map((row) => `${row.label}=${row.value}`).join(" / ")}）`,
  );

  assert(
    state.segments.map((segment) => segment.key).join(",") ===
      "instructions,input,output,reasoning",
    "进度条按指令 / 输入 / 输出 / 思考分成四段",
  );
  assert(
    new Set(state.segments.map((segment) => segment.color)).size === 4,
    `四段颜色互不相同（${state.segments.map((segment) => segment.color).join(" / ")}）`,
  );
  assert(
    state.segments.every((segment) => segment.color !== state.bar.track),
    "分项颜色与未用部分的轨道色不同",
  );

  assert(
    state.swatches.map((swatch) => swatch.key).join(",") ===
      "instructions,input,output,reasoning",
    "明细四行都有同序色块",
  );
  for (const row of rows) {
    const segment = state.segments.find((item) => item.key === row.key);
    const swatch = state.swatches.find((item) => item.key === row.key);
    assert(
      swatch?.color === segment?.color,
      `${row.label}行色块与进度条对应段同色（${segment?.color}）`,
    );
    assert(
      swatch !== undefined && swatch.width > 0 && swatch.height > 0,
      `${row.label}行色块可见（${swatch?.width}x${swatch?.height}）`,
    );
    assert(
      swatch?.row.includes(row.label) && swatch.row.includes(usageFormat(row.value)),
      `${row.label}行保留标签与用量（「${swatch?.row}」）`,
    );
  }
  assert(state.bar.height >= 7 && state.bar.height <= 10, `分段条高度为 ${state.bar.height}px`);
  assert(
    Number.parseFloat(state.bar.radius) >= state.bar.height / 2 - 0.5,
    `分段条保持全圆角（radius=${state.bar.radius}）`,
  );

  const expectedFillPercent = Math.min(100, (total / usage.limit) * 100);
  assert(
    approx(state.fill.widthPercent, expectedFillPercent, 0.2),
    `已用部分占窗口 ${state.fill.widthPercent.toFixed(2)}%（期望 ${expectedFillPercent.toFixed(2)}%）`,
  );
  assert(state.fill.widthPercent < 100, "未用部分保留轨道底色");

  for (const row of rows) {
    const segment = state.segments.find((item) => item.key === row.key);
    const expectedShare = (row.value / total) * 100;
    const actualShare =
      state.fill.width > 0 ? (segment.width / state.fill.width) * 100 : 0;
    assert(
      approx(actualShare, expectedShare, 0.15),
      `${row.label}段宽度占已用条 ${actualShare.toFixed(2)}%（期望 ${expectedShare.toFixed(2)}%）`,
    );
  }

  const expectedPercent = Math.min(100, Math.round((usage.used / usage.limit) * 100));
  assert(
    Number(state.ariaNow) === expectedPercent && trigger.text === `${expectedPercent}%`,
    `入口与进度条读数一致（${trigger.text}）`,
  );
  assert(
    state.ariaText.includes("指令") &&
      state.ariaText.includes("输入") &&
      state.ariaText.includes("输出") &&
      state.ariaText.includes("思考"),
    `进度条读屏文案包含四项用量（「${state.ariaText}」）`,
  );
  assert(state.text.includes("上下文") && state.text.includes("自动压缩"), "保留标题与自动压缩提示");
  assert(state.buttons.includes("压缩"), "保留手动压缩按钮");

  assert(errors.length === 0, `无 JS 异常（实际：${errors.join(" | ") || "无"}）`);

  // 截图：整窗（CDP clip 会漏掉合成层，明细图不在这里裁，保留完整窗口取证）。
  await sleep(250);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const shot = path.join(REPO, "logs", `p50-context-usage-${theme}.png`);
  fs.writeFileSync(shot, Buffer.from(data, "base64"));
  console.log(`  截图 logs/p50-context-usage-${theme}.png`);

  console.log(`\n全部通过（${theme}）`);
} finally {
  try {
    client?.ws.close();
  } catch {}
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {}
  await sleep(800);
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {}
  fs.closeSync(logStream);
  fs.rmSync(home, { recursive: true, force: true });
  setTimeout(() => process.exit(0), 100).unref();
}

function usageFormat(value) {
  if (value <= 0) return "0";
  if (value >= 1_000_000) return `${Number((value / 1_000_000).toFixed(1))}M`;
  return `${Math.round(value / 1000)}K`;
}
