/**
 * P6 顶栏浏览器入口分态走查（一次性脚本，不入构建）。
 *
 * 通过 CDP 驱动隔离实例，验证顶栏右侧按后端分态：
 * - embedded（`GOODJOB_EGO_BROWSER=/nonexistent` 启动）：保留「打开浏览器」按钮，
 *   点击后出现地址栏；顶栏没有 EGO LITE 胶囊。
 * - ego（本机真实安装 EGO LITE）：顶栏没有「打开浏览器 / 收起浏览器」按钮，
 *   只有 `role="status"` 的不可点击胶囊（EGO LITE · 已就绪），点它不会打开面板，
 *   hover 的 tooltip 带版本或安装路径。
 * - 两种模式 × 浅 / 深色各截一张 `logs/p6-badge-<mode>-<theme>.png`，并断言文本
 *   颜色在两种主题下都不是透明的。
 * - 回归：切换模块（岗位 ↔ GoodJob）后胶囊仍在、无 JS 异常；无任务时页面里没有
 *   「agent 控制中」。
 *
 * 脚本自己按需构建产物、起隔离实例（`.tmp/badge-home`），跑完清理。先 `pnpm build`。
 *
 * 用法（`ego` / `embedded` 必填，主题省略时默认 light）：
 *   node scripts/p6-backend-badge-ui-smoke.mjs ego
 *   node scripts/p6-backend-badge-ui-smoke.mjs ego light
 *   node scripts/p6-backend-badge-ui-smoke.mjs embedded dark
 */
import { spawn } from "node:child_process";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const mode = process.argv[2];
const theme = process.argv[3] ?? "light";
if (mode !== "ego" && mode !== "embedded") {
  console.error("用法：node scripts/p6-backend-badge-ui-smoke.mjs <ego|embedded> [light|dark]");
  process.exit(2);
}
if (theme !== "light" && theme !== "dark") {
  console.error("主题只能是 light 或 dark");
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 收掉以 `detached: true` 起的 Electron 进程组：SIGTERM → 等 → SIGKILL。
 *
 * 进程组可能已经没了（profile 单实例锁失败时 Electron 早期退出），此时 `kill(负 pid)`
 * 抛 ESRCH——这不算失败。真正要防的是「以为杀掉了、其实还挂在后台占着 profile 目录」，
 * 所以 SIGTERM 之后如果进程还活着就再等一次并用 SIGKILL 重试。
 */
async function stopChild(child) {
  const groupAlive = () => {
    try {
      process.kill(-child.pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  if (!groupAlive()) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {}
  for (let i = 0; i < 12 && groupAlive(); i++) await sleep(200);
  if (groupAlive()) {
    // 第一次 SIGTERM 没送成或被忽略：留一点收尾时间，再强杀一次。
    await sleep(800);
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {}
    for (let i = 0; i < 12 && groupAlive(); i++) await sleep(200);
  }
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

async function findTarget(port, logFile) {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await res.json();
      const page = targets.find((item) => item.type === "page" && item.url.includes("index.html"));
      if (page) return page;
    } catch {}
    await sleep(500);
  }
  // 失败时把 Electron 自己的日志尾部带上：单实例锁冲突、崩溃、端口被占都写在那里，
  // 只报「可能没起来」的话还得手动去翻 logs/p6-badge-*.log。
  let tail = "（日志为空或读不到）";
  try {
    const lines = fs.readFileSync(logFile, "utf8").trimEnd().split("\n");
    tail = lines.slice(-20).join("\n");
  } catch (cause) {
    tail = `（读取日志失败：${cause instanceof Error ? cause.message : String(cause)}）`;
  }
  throw new Error(
    `没有找到应用页面 target（Electron 可能没起来，profile 单实例锁冲突时最常见）。\n` +
      `日志 ${path.relative(REPO, logFile)} 最后 20 行：\n${tail}`,
  );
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

const TOPBAR = `document.querySelector("div.drag")`;
const PILL_EXPR = `(() => {
  const bar = ${TOPBAR};
  if (!bar) return null;
  return [...bar.querySelectorAll('[role="status"]')].find((node) =>
    (node.textContent ?? "").includes("EGO LITE"),
  ) ?? null;
})()`;
// 只回 boolean：直接返回 DOM 节点会让 CDP 序列化整棵 React fiber 树。
const HAS_PILL = `Boolean(${PILL_EXPR})`;
const HAS_ADDRESS_BAR = `Boolean(document.querySelector('input[placeholder*="输入网址"]'))`;
const GLOBE_BUTTONS = `[...document.querySelectorAll("button")].filter((b) => {
  const label = b.getAttribute("aria-label") ?? "";
  return label === "打开浏览器" || label === "收起浏览器";
})`;

const port = await freePort();
// profile 按运行唯一化：四个组合并行跑时共用 `.tmp/badge-home` 会撞 Electron 的
// 单实例锁（SingletonLock），后启动的进程直接不创建窗口。带上 pid 与模式 / 主题，
// 并行互不干扰，也方便失败时认领残留目录。
const home = path.join(REPO, ".tmp", `badge-home-${mode}-${theme}-${process.pid}`);
fs.rmSync(home, { recursive: true, force: true });
fs.mkdirSync(path.join(home, "data"), { recursive: true });
const logFile = path.join(REPO, "logs", `p6-badge-${mode}-${theme}.log`);
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });
const logStream = fs.openSync(logFile, "w");

const env = {
  ...process.env,
  GOODJOB_HOME: home,
  GOODJOB_DATA_DIR: path.join(home, "data"),
};
if (mode === "embedded") env.GOODJOB_EGO_BROWSER = "/nonexistent";
else delete env.GOODJOB_EGO_BROWSER;

const child = spawn(
  path.join(REPO, "node_modules", ".bin", "electron"),
  [".", `--remote-debugging-port=${port}`],
  { cwd: REPO, env, detached: true, stdio: ["ignore", logStream, logStream] },
);
child.unref();

let client = null;
try {
  const target = await findTarget(port, logFile);
  client = await connect(target);
  const { send, evaluate, errors } = client;
  await send("Runtime.enable");
  await send("Page.enable");

  // 等应用挂载 + 后端检测回来（检测有 30s 缓存，但首次仍要跑一次 --version）。
  for (let i = 0; i < 40; i++) {
    const ready = await evaluate(`(() => {
      const bar = ${TOPBAR};
      if (!bar) return false;
      const hasButton = ${GLOBE_BUTTONS}.length > 0;
      const hasPill = ${HAS_PILL};
      return hasButton || hasPill;
    })()`);
    if (ready) break;
    await sleep(400);
  }

  // 切主题：应用把 .dark 挂在 html 上；ThemeApplier 只在设置变化时改写，不会抢回来。
  await evaluate(`(() => {
    document.documentElement.classList.toggle("dark", ${theme === "dark"});
    return true;
  })()`);
  await sleep(600);

  console.log(`\n顶栏分态走查（mode=${mode}, theme=${theme}）`);

  if (mode === "embedded") {
    console.log("① 内嵌后端：保留地球按钮");
    assert((await evaluate(`${GLOBE_BUTTONS}.length`)) === 1, "顶栏恰好一个「打开浏览器 / 收起浏览器」按钮");
    assert(
      await evaluate(`(() => {
        const button = ${GLOBE_BUTTONS}[0];
        return button?.getAttribute("aria-label") === "打开浏览器";
      })()`),
      "按钮初始文案是「打开浏览器」",
    );
    assert(await evaluate(`Boolean(${TOPBAR})`), "顶栏存在");
    assert(
      !(await evaluate(`(() => {
        const bar = ${TOPBAR};
        return (bar?.innerText ?? "").includes("EGO LITE");
      })()`)),
      "顶栏没有 EGO LITE 胶囊",
    );

    console.log("② 点击按钮 → 内嵌面板");
    const rect = await evaluate(`(() => {
      const button = ${GLOBE_BUTTONS}[0];
      const r = button.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rect.x, y: rect.y });
    await send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: rect.x,
      y: rect.y,
      button: "left",
      clickCount: 1,
    });
    await send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: rect.x,
      y: rect.y,
      button: "left",
      clickCount: 1,
    });
    await sleep(1200);
    assert(await evaluate(HAS_ADDRESS_BAR), "浏览器工具条的地址栏出现");

    const text = await evaluate(`document.body.innerText`);
    assert(!text.includes("EGO LITE"), "页面里没有 EGO LITE 胶囊");
    assert(!text.includes("agent 控制中"), "无任务时不显示「agent 控制中」");

    // 收起面板，别让原生视图盖住截图。
    const label = await evaluate(`${GLOBE_BUTTONS}[0]?.getAttribute("aria-label")`);
    if (label === "收起浏览器") {
      const closeRect = await evaluate(`(() => {
        const button = ${GLOBE_BUTTONS}[0];
        const r = button.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`);
      await send("Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: closeRect.x,
        y: closeRect.y,
        button: "left",
        clickCount: 1,
      });
      await send("Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: closeRect.x,
        y: closeRect.y,
        button: "left",
        clickCount: 1,
      });
      await sleep(700);
    }
    assert(!(await evaluate(HAS_ADDRESS_BAR)), "面板已收起（地址栏不在）");

    console.log("③ 截图");
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    const shotPath = path.join(REPO, "logs", `p6-badge-${mode}-${theme}.png`);
    fs.writeFileSync(shotPath, Buffer.from(data, "base64"));
    console.log(`  截图 logs/p6-badge-${mode}-${theme}.png`);

    assert(errors.length === 0, `无 JS 异常（实际：${errors.join(" | ") || "无"}）`);
  } else {
    console.log("① EGO LITE 后端：状态胶囊代替地球按钮");
    assert((await evaluate(`${GLOBE_BUTTONS}.length`)) === 0, "顶栏没有「打开浏览器 / 收起浏览器」按钮");
    assert(await evaluate(HAS_PILL), "顶栏有含 EGO LITE 的 role=status 胶囊");

    const pillInfo = await evaluate(`(() => {
      const pill = ${PILL_EXPR};
      if (!pill) return null;
      const style = getComputedStyle(pill);
      const textSpan = [...pill.querySelectorAll("span")].find(
        (node) => (node.textContent ?? "").trim() === "EGO LITE",
      ) ?? pill;
      const textStyle = getComputedStyle(textSpan);
      return {
        tag: pill.tagName,
        role: pill.getAttribute("role"),
        hasButtonDescendant: pill.querySelector("button, [role=button]") !== null,
        cursor: style.cursor,
        text: (pill.innerText ?? "").replace(/\\s+/g, " ").trim(),
        tabIndex: pill.getAttribute("tabindex"),
        background: style.backgroundColor,
        color: textStyle.color,
      };
    })()`);
    assert(pillInfo.tag !== "BUTTON", `胶囊不是 button（实际 ${pillInfo.tag}）`);
    assert(pillInfo.role === "status", `胶囊的 role 是 status（实际 ${pillInfo.role}）`);
    assert(!pillInfo.hasButtonDescendant, "胶囊里没有 button / role=button 子元素");
    assert(pillInfo.cursor === "default", `胶囊没有 pointer 手势（cursor=${pillInfo.cursor}）`);
    assert(pillInfo.text.includes("EGO LITE"), `胶囊文本含 EGO LITE（${pillInfo.text}）`);
    assert(pillInfo.text.includes("已就绪"), `胶囊文本含 已就绪（${pillInfo.text}）`);
    assert(pillInfo.tabIndex === "0", "胶囊可通过键盘 focus");

    // 颜色可能是 rgb() 也可能是 oklch()（Tailwind 4 的 token）：只取 alpha 分量，
    // 没有显式 alpha 就当作 1。
    const alphaOf = (color) => {
      if (color === "transparent") return 0;
      const slash = /\/(\s*[\d.]+%?\s*)\)$/.exec(color);
      if (slash) {
        const raw = parseFloat(slash[1]);
        return slash[1].includes("%") ? raw / 100 : raw;
      }
      const rgba = /rgba\(([^)]+)\)/.exec(color);
      if (rgba) {
        const parts = rgba[1].split(",").map((part) => parseFloat(part.trim()));
        return parts.length === 4 ? parts[3] : 1;
      }
      return 1;
    };
    assert(alphaOf(pillInfo.color) === 1, `胶囊文字颜色不透明（${pillInfo.color}）`);
    assert(
      pillInfo.color !== pillInfo.background,
      `胶囊文字颜色与背景不同（${pillInfo.color} / ${pillInfo.background}）`,
    );

    // 先验 hover，再验点击：Radix 在点击关闭 tooltip 后会抑制一段时间内的重新打开，
    // 反过来做会让 tooltip 断言偶发失败。
    //
    // 每次尝试都重新量一次胶囊位置：任务角标是异步加载的，加载完会把胶囊往左挤，
    // 拿启动时的旧坐标去 hover 会落在胶囊外面（表现为 hover=false、tooltip 不出现）。
    console.log("② hover tooltip");
    let rect = null;
    let tooltip = "";
    for (let attempt = 0; attempt < 5 && tooltip === ""; attempt++) {
      rect = await evaluate(`(() => {
        const r = ${PILL_EXPR}.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      })()`);
      await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 300, buttons: 0 });
      await sleep(300);
      await send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: rect.x,
        y: rect.y,
        buttons: 0,
      });
      for (let i = 0; i < 8; i++) {
        await sleep(300);
        tooltip = await evaluate(`(() => {
          const node = document.querySelector('[data-slot="tooltip-content"]');
          return node?.innerText ?? "";
        })()`);
        if (tooltip !== "") break;
      }
    }
    if (rect === null) {
      throw new Error("读不到胶囊位置");
    }
    if (tooltip === "") {
      console.log(
        "  · tooltip 未出现，诊断：",
        JSON.stringify(
          await evaluate(`(() => {
            const pill = ${PILL_EXPR};
            return {
              exists: Boolean(pill),
              state: pill?.getAttribute("data-state") ?? null,
              hover: pill?.matches(":hover") ?? null,
              focused: document.hasFocus(),
            };
          })()`),
        ),
      );
    }
    assert(tooltip !== "", "hover 后出现 tooltip");
    assert(tooltip.includes("EGO LITE"), `tooltip 含 EGO LITE（${tooltip.replace(/\n/g, " / ")}）`);
    assert(
      tooltip.includes("ego-browser") || /\d+\.\d+/.test(tooltip),
      `tooltip 含版本或安装路径（${tooltip.replace(/\n/g, " / ")}）`,
    );
    assert(tooltip.includes("独立窗口"), "tooltip 说明任务在 EGO LITE 独立窗口执行");
    // 移开鼠标并等 tooltip 消失，免得盖住后面的点击与截图。
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 300 });
    await sleep(700);

    console.log("③ 胶囊不可点击");
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: rect.x, y: rect.y });
    await send("Input.dispatchMouseEvent", {
      type: "mousePressed",
      x: rect.x,
      y: rect.y,
      button: "left",
      clickCount: 1,
    });
    await send("Input.dispatchMouseEvent", {
      type: "mouseReleased",
      x: rect.x,
      y: rect.y,
      button: "left",
      clickCount: 1,
    });
    await sleep(900);
    assert(!(await evaluate(HAS_ADDRESS_BAR)), "点击胶囊不会打开内嵌浏览器面板（地址栏不在）");
    await send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 10, y: 300 });
    await sleep(400);

    console.log("④ 切模块后胶囊仍在");
    const switchModule = async (labelText) => {
      const ok = await evaluate(`(() => {
        const button = [...document.querySelectorAll("nav button")].find((node) =>
          (node.textContent ?? "").trim() === ${JSON.stringify(labelText)},
        );
        if (!button) return false;
        button.click();
        return true;
      })()`);
      assert(ok, `切到「${labelText}」模块`);
      await sleep(900);
      assert(await evaluate(HAS_PILL), `「${labelText}」模块下胶囊仍在`);
    };
    await switchModule("岗位");
    await switchModule("GoodJob");

    const bodyText = await evaluate(`document.body.innerText`);
    assert(!bodyText.includes("agent 控制中"), "无任务时不显示「agent 控制中」");

    console.log("⑤ 截图");
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(
      path.join(REPO, "logs", `p6-badge-${mode}-${theme}.png`),
      Buffer.from(data, "base64"),
    );
    console.log(`  截图 logs/p6-badge-${mode}-${theme}.png`);

    assert(errors.length === 0, `无 JS 异常（实际：${errors.join(" | ") || "无"}）`);
  }

  console.log(`\np6-backend-badge-ui-smoke(${mode}/${theme}): 全部通过`);
} finally {
  try {
    client?.ws.close();
  } catch {}
  await stopChild(child);
  fs.closeSync(logStream);
  fs.rmSync(home, { recursive: true, force: true });
}
