/**
 * 用隔离实例 + 固定演示数据，截一组「真实界面」图，给产品站用。
 *
 *   node website/scripts/capture-shots.mjs
 *
 * 需要先 `pnpm build`（读 out/）。输出到 website/home/public/assets/captures/（2x，1440x900）。
 * 每次运行都会重建 .tmp/site-shots 下的数据目录，不碰 ~/.goodjob。
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const REPO = path.resolve(new URL("../..", import.meta.url).pathname);
const HOME = path.join(REPO, ".tmp", "site-shots");
const OUT = path.join(REPO, "website", "home", "public", "assets", "captures");
const THEMES = ["light", "dark"];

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
  for (let i = 0; i < 120; i++) {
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
      throw new Error(`eval failed: ${JSON.stringify(result.exceptionDetails).slice(0, 500)}`);
    }
    return result.result.value;
  }
  return { send, evaluate, errors, ws };
}

const TAP = `(() => {
  window.__tap = (el) => {
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, isPrimary: true }));
    el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    el.click();
  };
  return true;
})()`;

const clickRail = (label) => `(() => {
  const button = [...document.querySelectorAll("nav button")].find(
    (node) => (node.textContent ?? "").trim() === ${JSON.stringify(label)},
  );
  if (!button) return false;
  window.__tap(button);
  return true;
})()`;

const clickTab = (label) => `(() => {
  const dock = document.querySelector('section[aria-label="数据面板"]');
  if (!dock) return false;
  const tab = [...dock.querySelectorAll("button")].find((node) => {
    const text = (node.querySelector("span.truncate")?.textContent ?? node.textContent ?? "").trim();
    return text === ${JSON.stringify(label)};
  });
  if (!tab) return false;
  window.__tap(tab);
  return true;
})()`;

const SET_THEME = (dark) => `(() => {
  document.documentElement.classList.toggle("dark", ${dark});
  return true;
})()`;

const shoot = async (send, name) => {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`  · ${name}.png`);
};

const rectOf = (expr) => `(() => {
  const el = ${expr};
  if (!el) return null;
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
})()`;

const DOCK = `document.querySelector('section[aria-label="数据面板"]')`;
const CARD = `document.querySelector('[data-slot="message-scroller"]')`;

const shootClip = async (send, name, rect) => {
  const { data } = await send("Page.captureScreenshot", {
    format: "png",
    clip: { ...rect, scale: 2 },
    captureBeyondViewport: false,
  });
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`  · ${name}.png`);
};

const port = await freePort();
fs.rmSync(HOME, { recursive: true, force: true });
fs.mkdirSync(HOME, { recursive: true });
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });

const seed = spawn(process.execPath, [path.join(REPO, "website", "scripts", "seed-demo-workspace.mjs"), HOME], {
  stdio: "inherit",
});
await new Promise((resolve, reject) => {
  seed.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`seed exited ${code}`))));
});
// 种子没写 onboarding，新版本启动会弹新手引导：截图前标记为已完成。
const prefsPath = path.join(HOME, "data", "preferences.json");
const prefs = JSON.parse(fs.readFileSync(prefsPath, "utf8"));
prefs.onboarding = { version: 1, completed: true, completedAt: new Date().toISOString() };
fs.writeFileSync(prefsPath, JSON.stringify(prefs, null, 2));

const logFile = path.join(REPO, "logs", "site-shots.log");
const logStream = fs.openSync(logFile, "w");
const child = spawn(
  path.join(REPO, "node_modules", ".bin", "electron"),
  [".", `--remote-debugging-port=${port}`],
  {
    cwd: REPO,
    env: {
      ...process.env,
      GOODJOB_HOME: HOME,
      GOODJOB_DATA_DIR: path.join(HOME, "data"),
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
  const { send, evaluate, errors } = client;
  await send("Runtime.enable");
  await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1440,
    height: 900,
    deviceScaleFactor: 2,
    mobile: false,
  });

  for (let i = 0; i < 100; i++) {
    const ready = await evaluate(
      `document.querySelector("nav") !== null && document.querySelector("textarea") !== null`,
    );
    if (ready) break;
    await sleep(400);
  }
  await evaluate(TAP);
  await sleep(1200);

  for (const theme of THEMES) {
    const dark = theme === "dark";
    await evaluate(SET_THEME(dark));
    await sleep(500);

    // 主 Agent + 岗位详情（ui.json 里当前页签就是它）
    await evaluate(clickRail("GoodJob"));
    await sleep(900);
    await shoot(send, `agent-job-${theme}`);

    // 岗位表
    await evaluate(clickTab("岗位"));
    await sleep(700);
    await shoot(send, `jobs-list-${theme}`);

    // 简历面板（预览）
    await evaluate(clickTab("简历"));
    await sleep(900);
    await shoot(send, `resume-${theme}`);

    // 任务流页签
    await evaluate(clickTab("任务流"));
    await sleep(900);
    await shoot(send, `workflow-${theme}`);

    // 回到岗位详情，再切到岗位档案
    await evaluate(clickTab("高级后端工程师 · 数据平台"));
    await sleep(700);
    await evaluate(`(() => {
      const tab = [...document.querySelectorAll('section[aria-label="数据面板"] [role="tab"]')].find(
        (node) => (node.textContent ?? "").trim() === "岗位档案",
      );
      if (tab) window.__tap(tab);
      return true;
    })()`);
    await sleep(500);

    // 求职偏好页
    await evaluate(clickRail("求职偏好"));
    await sleep(900);
    await shoot(send, `preferences-${theme}`);

    // 模拟面试
    await evaluate(clickRail("模拟面试"));
    await sleep(1200);
    await shoot(send, `interview-${theme}`);

    await evaluate(clickRail("GoodJob"));
    await sleep(700);

    // 数据面板与对话卡的小块（浅色一套就够）
    if (theme === "light") {
      await evaluate(clickTab("岗位"));
      await sleep(700);
      const dock = await evaluate(rectOf(DOCK));
      if (dock) {
        await shootClip(send, "panel-jobs", dock);
        await shootClip(send, "card-jobs", {
          x: dock.x,
          y: dock.y,
          width: dock.width,
          height: Math.round(dock.width * 0.75),
        });
      }
      await evaluate(clickTab("简历"));
      await sleep(700);
      const resume = await evaluate(rectOf(DOCK));
      if (resume) {
        await shootClip(send, "panel-resume", resume);
        await shootClip(send, "card-resume", {
          x: resume.x,
          y: resume.y,
          width: resume.width,
          height: Math.round(resume.width * 0.75),
        });
      }
      await evaluate(clickTab("任务流"));
      await sleep(700);
      const workflow = await evaluate(rectOf(DOCK));
      if (workflow) {
        await shootClip(send, "panel-workflow", workflow);
        await shootClip(send, "card-workflow", {
          x: workflow.x,
          y: workflow.y,
          width: workflow.width,
          height: Math.round(workflow.width * 0.75),
        });
      }
      await evaluate(clickRail("模拟面试"));
      await sleep(1000);
      const review = await evaluate(`(() => {
        const cards = [...document.querySelectorAll('[role="separator"]')].map((node) => node.parentElement);
        const panels = [...document.querySelectorAll('div')].filter((node) => (node.className ?? "").includes("rounded-2xl"));
        return null;
      })()`);
      void review;
      const interview = await evaluate(`(() => {
        const all = [...document.querySelectorAll("div")].filter((node) => {
          const c = typeof node.className === "string" ? node.className : "";
          return c.includes("h-full") && c.includes("rounded-2xl");
        });
        const last = all[all.length - 1];
        if (!last) return null;
        const r = last.getBoundingClientRect();
        if (r.width < 200 || r.height < 200) return null;
        return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
      })()`);
      if (interview) await shootClip(send, "panel-review", interview);

      // 公司列表与公司详情（调研快照）
      await evaluate(clickRail("GoodJob"));
      await sleep(700);
      // 页签太多会把最后一条挤到 + 下面：先关掉简历与任务流
      await evaluate(`(() => {
        for (const label of ["关闭简历面板", "关闭任务流面板"]) {
          const button = document.querySelector('button[aria-label="' + label + '"]');
          if (button) window.__tap(button);
        }
        return true;
      })()`);
      await sleep(500);
      await evaluate(`(() => {
        const trigger = document.querySelector('button[aria-label="打开数据面板"]');
        if (trigger) window.__tap(trigger);
        return true;
      })()`);
      await sleep(600);
      await evaluate(`(() => {
        const item = [...document.querySelectorAll('[role="menuitem"]')].find(
          (node) => (node.textContent ?? "").trim() === "公司列表",
        );
        if (item) window.__tap(item);
        return true;
      })()`);
      await sleep(900);
      await shoot(send, "companies-light");
      const company = await evaluate(`(() => {
        const row = [...document.querySelectorAll('section[aria-label="数据面板"] button')].find(
          (node) => (node.textContent ?? "").includes("观澜数据"),
        );
        if (!row) return false;
        window.__tap(row);
        return true;
      })()`);
      await sleep(1000);
      if (company) {
        await evaluate(`(() => {
          const tab = [...document.querySelectorAll('section[aria-label="数据面板"] [role="tab"]')].find(
            (node) => (node.textContent ?? "").trim() === "调研快照",
          );
          if (tab) window.__tap(tab);
          return true;
        })()`);
        await sleep(800);
        await shoot(send, "company-light");
      }
      await evaluate(clickRail("GoodJob"));
      await sleep(800);
    }

    // 等你批准的投递（历史对话里第二条）
    await evaluate(`(() => {
      const trigger = document.querySelector('button[aria-label="历史对话"]');
      if (trigger) window.__tap(trigger);
      return true;
    })()`);
    await sleep(600);
    await evaluate(`(() => {
      const row = [...document.querySelectorAll('[data-radix-popper-content-wrapper] button, [role="dialog"] button')].find(
        (node) => (node.textContent ?? "").includes("把观澜数据这个岗位投出去"),
      );
      if (row) window.__tap(row);
      return true;
    })()`);
    await sleep(900);
    await shoot(send, `approval-${theme}`);

    // 输入框与审批卡：卡片用得到的小块
    if (theme === "light") {
      const approval = await evaluate(`(() => {
        const item = [...document.querySelectorAll('[data-slot="item"]')].find(
          (node) => (node.textContent ?? "").includes("要操作这个页面吗"),
        );
        if (!item) return null;
        const r = item.getBoundingClientRect();
        return { x: Math.max(0, r.x - 16), y: Math.max(0, r.y - 16), width: r.width + 80, height: r.height + 32 };
      })()`);
      if (approval) {
        await shootClip(send, "approval-card", approval);
        const chatCard = await evaluate(rectOf(CARD));
        if (chatCard) {
          await shootClip(send, "card-approval", {
            x: chatCard.x,
            y: chatCard.y,
            width: chatCard.width,
            height: Math.round(chatCard.width * 0.75),
          });
        }
      }
      const composer = await evaluate(`(() => {
        const box = document.querySelector('[data-slot="input-group"]');
        if (!box) return null;
        const r = box.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      })()`);
      if (composer) await shootClip(send, "composer", composer);
    }

    // 回到最近那条对话
    await evaluate(`(() => {
      const trigger = document.querySelector('button[aria-label="历史对话"]');
      if (trigger) window.__tap(trigger);
      return true;
    })()`);
    await sleep(500);
    await evaluate(`(() => {
      const row = [...document.querySelectorAll('[role="dialog"] button, [data-radix-popper-content-wrapper] button')].find(
        (node) => (node.textContent ?? "").includes("按观澜数据的 JD"),
      );
      if (row) window.__tap(row);
      return true;
    })()`);
    await sleep(700);
  }

  await evaluate(SET_THEME(false));
  await sleep(300);
  if (errors.length > 0) console.warn("页面异常：", errors.join(" | "));

  // 站点只用这几张（2x PNG → 1x JPEG）：删掉中间的 PNG，别把 2 倍图带进仓库。
  // 列表与 site/index.html 里的 <img> 一一对应，重跑不会留下没人引用的文件。
  const pageShots = new Map([
    ["agent-job-light", 1100],
    ["jobs-list-light", 1100],
    ["interview-light", 1100],
    ["preferences-light", 1100],
    ["approval-dark", 1100],
    ["company-light", 1100],
    ["card-resume", 840],
    ["card-jobs", 840],
    ["card-workflow", 840],
    ["card-approval", 840],
  ]);
  const { execFileSync } = await import("node:child_process");
  for (const [name, width] of pageShots) {
    const png = path.join(OUT, `${name}.png`);
    if (!fs.existsSync(png)) continue;
    execFileSync("sips", ["-Z", String(width), "-s", "format", "jpeg", "-s", "formatOptions", "74", png, "--out", path.join(OUT, `${name}.jpg`)]);
  }
  for (const entry of fs.readdirSync(OUT)) {
    if (entry.endsWith(".png")) fs.rmSync(path.join(OUT, entry));
  }
  console.log(`captures → ${path.relative(REPO, OUT)}`);
} finally {
  client?.ws?.close();
  child.kill?.();
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {}
}
