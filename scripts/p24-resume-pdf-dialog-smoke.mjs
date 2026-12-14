/**
 * 简历 PDF 导出弹层走查（隔离实例 + CDP，不调真模型）。
 *
 * 覆盖：
 * 1. 点简历卡的「PDF」先开设置弹层，不再直接弹保存框；
 * 2. 预览顶部「共 N 页」与真实 PDF 页数一致，画布页数与 N 一致；
 * 3. 纸张（A4 / Letter）真的改变 PDF MediaBox，默认 A4 与 0.3.9 一致；
 * 4. 字体设置进入 PDF（嵌入字体名可检索），不是只改弹层状态；
 * 5. 「压到一页」收敛到 1 页、提示用了哪档，设置写进工作空间 `resume-pdf.json`；
 * 6. 取消关闭弹层、不报错；浅色 / 深色各留一张截图。
 *
 * 用法：
 *   pnpm build
 *   node scripts/p24-resume-pdf-dialog-smoke.mjs
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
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
  for (let i = 0; i < 100; i++) {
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
        `eval failed: ${JSON.stringify(result.exceptionDetails).slice(0, 400)}\n${expression.slice(0, 200)}`,
      );
    }
    return result.result.value;
  }
  return { send, evaluate, errors, ws };
}

// ———————————————— 隔离数据：工作空间 + 一份约两页的简历 ————————————————

const home = path.join(REPO, ".tmp", "p24-resume-pdf");
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p24resumepdf";
const workspaceDir = path.join(dataDir, "workspaces", workspaceId);
const resumeId = "rs_0a1b2c3d4e5f";
fs.mkdirSync(path.join(workspaceDir, "resumes", resumeId), { recursive: true });
fs.mkdirSync(path.join(dataDir, "cache"), { recursive: true });
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });
fs.writeFileSync(
  path.join(dataDir, "workspaces.json"),
  `${JSON.stringify(
    {
      version: 1,
      currentId: workspaceId,
      items: [{ id: workspaceId, name: "导出排版走查", createdAt: new Date().toISOString() }],
    },
    null,
    2,
  )}\n`,
);
fs.writeFileSync(
  path.join(workspaceDir, "resumes", "index.json"),
  `${JSON.stringify(
    {
      items: [{ id: resumeId, name: "导出排版走查简历", createdAt: new Date().toISOString() }],
      currentId: resumeId,
    },
    null,
    2,
  )}\n`,
);

const bullets = [];
for (let i = 1; i <= 58; i += 1) {
  bullets.push(
    `- 项目经历 ${String(i).padStart(2, "0")}：负责招聘流程中的简历解析与岗位匹配能力，` +
      `把人工筛选时间从 30 分钟压到 3 分钟，覆盖 ${i} 个业务场景。`,
  );
}
const markdown = [
  "# 张三",
  "",
  "后端工程师 · 上海 · zhangsan@example.com · 138-0000-0000",
  "",
  "## 工作经历",
  "",
  "### 某科技 · 高级后端工程师 · 2021 - 至今",
  "",
  ...bullets,
  "",
  "## 教育经历",
  "",
  "- 某大学 · 计算机科学与技术 · 本科 · 2017 - 2021",
  "",
].join("\n");
fs.writeFileSync(path.join(workspaceDir, "resumes", resumeId, "resume.md"), markdown);
markOnboardingDone(dataDir);

const defaultLayout = {
  customized: false,
  fontSize: 14,
  lineHeight: 1.6,
  blockGap: 4,
  fontFamily: null,
  margins: { top: 10, right: 10, bottom: 10, left: 10 },
  paper: "A4",
};

const port = await freePort();
const logFile = path.join(REPO, "logs", "p24-resume-pdf.log");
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

const TAP_SETUP = `(() => {
  window.__tap = (el) => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    el.click();
  };
  return "tap ready";
})()`;

const payload = (layout) => ({ markdown, templateId: "mint", layout });
const pdfProbe = (layout) => `window.goodjob.pdf.preview(${JSON.stringify(payload(layout))}).then((r) => {
  const bytes = r.data;
  let text = "";
  for (let i = 0; i < bytes.length; i += 1) text += String.fromCharCode(bytes[i]);
  const media = text.match(/\\/MediaBox\\s*\\[([^\\]]+)\\]/);
  const fonts = [...text.matchAll(/\\/BaseFont\\s*\\/([^\\s/]+)/g)].map((m) => m[1]);
  return {
    pages: r.pages,
    media: media === null ? null : media[1].trim(),
    hasArial: text.includes("Arial"),
    hasLexend: text.includes("Lexend"),
    fonts,
  };
})`;

// 截图留在 .tmp 外层（home 跑完会清理），便于人工复核浅色 / 深色。
const shotsDir = path.join(REPO, ".tmp", "p24-resume-pdf-shots");
fs.rmSync(shotsDir, { recursive: true, force: true });
fs.mkdirSync(shotsDir, { recursive: true });
const shot = async (send, name) => {
  const image = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(shotsDir, name), Buffer.from(image.data, "base64"));
};

let client = null;
try {
  const target = await findTarget(port);
  client = await connect(target);
  const { send, evaluate, errors } = client;
  await send("Runtime.enable");
  await send("Page.enable");

  for (let i = 0; i < 100; i += 1) {
    const ready = await evaluate(`document.querySelector("nav") !== null && document.querySelector("textarea") !== null`);
    if (ready) break;
    await sleep(400);
  }
  await evaluate(TAP_SETUP);
  await sleep(1000);

  console.log("p24 简历 PDF 导出弹层走查");

  const fontProbe = await evaluate(
    `window.goodjob.pdf.listFonts().then((x) => ({ len: x.length, first: x[0] ?? null })).catch((e) => ({ err: String(e) }))`,
  );
  console.log("  · 本机字体", fontProbe);
  assert(fontProbe.len > 0, "字体列表来自本机且非空");

  // ① 主题默认值：切到 navy 后，没带 templateId 的导出设置读 navy 默认（Agent 走同一解析）
  const themeProbe = await evaluate(`(async () => {
    await window.goodjob.markdown.save({ themeId: "navy" });
    const navy = await window.goodjob.pdf.getSettings();
    await window.goodjob.markdown.save({ themeId: "mint" });
    return { lineHeight: navy.lineHeight, blockGap: navy.blockGap };
  })()`);
  console.log("  · navy 默认", themeProbe);
  assert(themeProbe.lineHeight === 1.64 && themeProbe.blockGap === 5, "当前主题为 navy 时导出默认值跟随 navy");

  // ② 同一份 Markdown 的直接预览：A4 默认、Letter、最小字号、Arial 字体
  const a4 = await evaluate(pdfProbe(defaultLayout));
  console.log("  · A4 默认页数", a4.pages, "MediaBox", a4.media);
  assert(a4.pages >= 2, "种子简历在 A4 默认排版下溢出到 2 页以上");
  assert(a4.media !== null && a4.media.startsWith("0 0 595"), "默认 A4 MediaBox 与 0.3.9 一致");
  assert(a4.hasArial === false, "默认字体栈不会出现 Arial");

  const letter = await evaluate(pdfProbe({ ...defaultLayout, paper: "Letter" }));
  assert(letter.media !== null && letter.media.startsWith("0 0 612"), "切 Letter 后 MediaBox 变 612×792");

  const arial = await evaluate(pdfProbe({ ...defaultLayout, fontFamily: "Arial" }));
  assert(arial.hasArial, "选择 Arial 后 PDF 里能查到 Arial 字体名（字体真的生效）");

  const compressed = await evaluate(
    pdfProbe({
      ...defaultLayout,
      customized: true,
      fontSize: 12,
      lineHeight: 1.2,
      blockGap: 0,
      margins: { top: 10, right: 10, bottom: 10, left: 10 },
    }),
  );
  console.log("  · 最小档页数", compressed.pages);
  assert(compressed.pages === 1, "最小档能压进 1 页（种子留了可收敛空间）");

  // ② 点「PDF」打开设置弹层
  const opened = await evaluate(`(() => {
    const button = [...document.querySelectorAll('section[aria-label="数据面板"] button')].find(
      (node) => (node.textContent ?? "").trim() === "PDF",
    );
    if (!button) return "no button";
    window.__tap(button);
    return "ok";
  })()`);
  assert(opened === "ok", "简历卡有「PDF」按钮");
  for (let i = 0; i < 60; i += 1) {
    const dialog = await evaluate(`document.querySelector('[role="dialog"]') !== null`);
    if (dialog) break;
    await sleep(250);
  }
  const dialogText = await evaluate(`document.querySelector('[role="dialog"]')?.textContent ?? ""`);
  assert(dialogText.includes("导出 PDF"), "点 PDF 打开的是导出设置弹层");

  // ③ 顶部页数与画布页数一致
  let headerPages = 0;
  for (let i = 0; i < 100; i += 1) {
    const state = await evaluate(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      if (!dialog) return null;
      const text = dialog.textContent ?? "";
      const match = text.match(/共 (\\d+) 页/);
      const canvases = [...dialog.querySelectorAll("canvas")];
      const painted = canvases.filter((canvas) => canvas.width > 0).length;
      return { pages: match === null ? 0 : Number(match[1]), canvases: canvases.length, painted };
    })()`);
    if (state !== null && state.pages > 0 && state.canvases === state.pages && state.painted === state.pages) {
      headerPages = state.pages;
      break;
    }
    await sleep(400);
  }
  assert(headerPages === a4.pages, `弹层「共 ${headerPages} 页」与真实 PDF 页数一致`);
  const canvasCount = await evaluate(
    `document.querySelectorAll('[role="dialog"] canvas').length`,
  );
  assert(canvasCount === headerPages, "分页预览画布数量 = 页数");

  // ④ 压到一页
  const fitClick = await evaluate(`(() => {
    const button = [...document.querySelectorAll('[role="dialog"] button')].find(
      (node) => (node.textContent ?? "").trim() === "压到一页",
    );
    if (!button) return "no button";
    window.__tap(button);
    return "ok";
  })()`);
  assert(fitClick === "ok", "弹层有「压到一页」");
  let fitText = "";
  for (let i = 0; i < 200; i += 1) {
    fitText = await evaluate(`document.querySelector('[role="dialog"]')?.textContent ?? ""`);
    if (fitText.includes("已压到一页") || fitText.includes("压不到一页")) break;
    await sleep(500);
  }
  assert(fitText.includes("已压到一页"), "压到一页成功并给出说明");
  let afterFit = 0;
  for (let i = 0; i < 120; i += 1) {
    afterFit = await evaluate(`(() => {
      const dialog = document.querySelector('[role="dialog"]');
      const match = (dialog?.textContent ?? "").match(/共 (\\d+) 页/);
      return match === null ? 0 : Number(match[1]);
    })()`);
    if (afterFit === 1) break;
    await sleep(500);
  }
  assert(afterFit === 1, "压到一页后顶部显示 1 页");

  // ⑤ 设置落盘
  await sleep(800);
  const saved = JSON.parse(fs.readFileSync(path.join(workspaceDir, "resume-pdf.json"), "utf8"));
  assert(saved.customized === true, "压页后设置标记为已自定义");
  assert(saved.fontSize <= 14 && saved.lineHeight <= 1.6, "落盘的参数确实被压过");

  // ⑥ 浅色 / 深色截图
  await evaluate(`(() => { document.documentElement.classList.remove("dark"); return true; })()`);
  await sleep(400);
  await shot(send, "resume-pdf-dialog-light.png");
  await evaluate(`(() => { document.documentElement.classList.add("dark"); return true; })()`);
  await sleep(600);
  await shot(send, "resume-pdf-dialog-dark.png");

  // ⑦ 取消关闭弹层，不报错
  const cancelled = await evaluate(`(() => {
    const button = [...document.querySelectorAll('[role="dialog"] button')].find(
      (node) => (node.textContent ?? "").trim() === "取消",
    );
    if (!button) return "no button";
    window.__tap(button);
    return "ok";
  })()`);
  assert(cancelled === "ok", "弹层有「取消」");
  await sleep(500);
  const closed = await evaluate(`document.querySelector('[role="dialog"]') === null`);
  assert(closed, "取消后弹层关闭");
  assert(!errors.some((line) => line.includes("Uncaught")), "走查过程没有未捕获异常");

  console.log(`\n${passed} checks passed`);
  console.log(`截图：${shotsDir}`);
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
  await sleep(500);
  fs.rmSync(home, { recursive: true, force: true });
}
