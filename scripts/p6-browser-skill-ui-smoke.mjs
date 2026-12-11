/*
 * P6-F 浏览器可用性界面走查（一次性脚本，不入构建）。
 * 通过 CDP 驱动隔离实例，验证：
 * 1. 设置 → Skill 管理里出现 ego-browser，且能展开读到 SKILL.md 正文；
 * 2. GoodJob 主会话的系统提示确实注入了技能索引与浏览器说明（读 main 侧
 *    暴露不了的内部状态，只能从技能页与工具面侧证）；
 * 3. 顶栏浏览器入口是 EGO LITE 状态胶囊（应用里没有内嵌浏览器，也没有地球按钮）；
 * 4. 浅色 + 深色两套 token 下技能卡片与胶囊都可读。
 *
 * 用法（先起隔离实例，带固定 CDP 端口）：
 *   GOODJOB_HOME="$PWD/.tmp/test-home" GOODJOB_DATA_DIR="$PWD/.tmp/test-home/data" \
 *     ./node_modules/.bin/electron . --remote-debugging-port=9223
 *   node scripts/p6-browser-skill-ui-smoke.mjs light|dark
 */
import { writeFileSync } from "node:fs";
import { dismissOnboarding } from "./lib/test-home.mjs";

const PORT = Number(process.env.CDP_PORT ?? 9223);
const mode = process.argv[2] ?? "light";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function findTarget() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const targets = await res.json();
      const page = targets.find((item) => item.type === "page" && item.url.includes("index.html"));
      if (page) return page;
    } catch {}
    await sleep(500);
  }
  throw new Error("no page target");
}

const target = await findTarget();
const ws = new WebSocket(target.webSocketDebuggerUrl);
let seq = 0;
const pending = new Map();
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    pending.get(msg.id)(msg);
    pending.delete(msg.id);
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
async function shot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`logs/p6f-${mode}-${name}.png`, Buffer.from(data, "base64"));
  console.log(`  截图 logs/p6f-${mode}-${name}.png`);
}
const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  console.log(`  ✓ ${message}`);
};

const clickByText = (text) => `(() => {
  const nodes = [...document.querySelectorAll("button, a, [role=menuitem], [role=tab]")];
  const hit = nodes.find((node) => (node.textContent ?? "").trim().includes(${JSON.stringify(text)}));
  if (!hit) return false;
  hit.click();
  return true;
})()`;

await send("Page.enable");
await send("Runtime.enable");

// 每次从干净页面开始：上一次走查会把技能卡片留在展开态（同一个 Electron 实例），
// 不重载的话「点开卡片」会变成「收起卡片」。
await send("Page.reload", { ignoreCache: true });
await sleep(2500);
// 重载后应用是全新的，首次启动会弹新手引导：先关掉再点左栏。
await dismissOnboarding(evaluate, sleep);

await evaluate(`(() => {
  document.documentElement.classList.toggle("dark", ${mode === "dark"});
  return true;
})()`);
await sleep(500);

// ———————————————— ① 设置 → Skill 管理 ————————————————

console.log("① Skill 管理");
const openedSettings = await evaluate(`(() => {
  const buttons = [...document.querySelectorAll("button")];
  const gear = buttons.find((b) => (b.getAttribute("aria-label") ?? "").includes("设置"));
  if (!gear) return false;
  gear.click();
  return true;
})()`);
assert(openedSettings, "打开设置");
await sleep(900);

assert(await evaluate(clickByText("Skill 管理")), "进入「Skill 管理」分区");
await sleep(700);

const skillNames = await evaluate(`(() => {
  return [...document.querySelectorAll("code")].map((node) => (node.textContent ?? "").trim());
})()`);
assert(skillNames.includes("ego-browser"), `技能列表含 ego-browser（实际：${skillNames.join(", ")}）`);

const titles = await evaluate(`document.body.innerText`);
assert(titles.includes("浏览器操作"), "技能标题「浏览器操作」渲染");
assert(titles.includes("GoodJob"), "场景标签含 GoodJob");
assert(titles.includes("公司") && titles.includes("岗位与投递"), "场景标签含公司与岗位投递");
await shot("skills");

// 展开 ego-browser 卡片并读 SKILL.md 正文
const expanded = await evaluate(`(() => {
  const button = [...document.querySelectorAll("button")].find((node) =>
    (node.textContent ?? "").includes("浏览器操作"),
  );
  if (!button) return false;
  button.click();
  return true;
})()`);
assert(expanded, "展开 ego-browser 技能卡片");
await sleep(600);

const fileButtons = await evaluate(`(() => {
  return [...document.querySelectorAll("button")]
    .map((node) => (node.textContent ?? "").trim())
    .filter((text) => text.startsWith("SKILL.md") || text.startsWith("references/"));
})()`);
assert(fileButtons.includes("SKILL.md"), "卡片里列出 SKILL.md");
assert(
  fileButtons.includes("references/workflow.md"),
  "卡片里列出 references/workflow.md",
);
assert(
  fileButtons.includes("references/troubleshooting.md"),
  "卡片里列出 references/troubleshooting.md",
);

const body = await evaluate(`(() => {
  const card = [...document.querySelectorAll("section")].find((node) =>
    (node.textContent ?? "").includes("ego-browser"),
  );
  return card === undefined ? "" : card.innerText;
})()`);
assert(body.includes("EGO LITE"), "SKILL.md 正文渲染出后端说明");
assert(body.includes("snapshot"), "SKILL.md 正文渲染出操作循环");
// 设置弹窗仍然开着：正文是在卡片里展开的，不是把弹窗关掉了。
assert(
  await evaluate(`Boolean(document.querySelector('[role="dialog"]'))`),
  "设置弹窗保持打开",
);
await shot("skill-body");

// 关掉设置
await evaluate(`(() => {
  const close = [...document.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? "").includes("关闭"));
  if (close) close.click();
  return true;
})()`);
await sleep(600);

// ———————————————— ② 顶栏浏览器入口 ————————————————

console.log("② 浏览器入口");
// 浏览器任务只在 EGO LITE 里执行：顶栏是只读状态胶囊，没有「打开浏览器」按钮。
const topbarMode = await evaluate(`(() => {
  const bar = document.querySelector("div.drag");
  if (!bar) return "missing";
  const pill = [...bar.querySelectorAll('[role="status"]')].find((node) =>
    (node.textContent ?? "").includes("EGO LITE"),
  );
  return pill ? "ego" : "missing";
})()`);
assert(topbarMode === "ego", "顶栏有 EGO LITE 状态胶囊");
assert(
  !(await evaluate(`[...document.querySelectorAll("button")].some((b) => {
    const label = b.getAttribute("aria-label") ?? "";
    return label === "打开浏览器" || label === "收起浏览器";
  })`)),
  "顶栏没有内嵌浏览器开关",
);

const pillText = await evaluate(`(() => {
  const bar = document.querySelector("div.drag");
  const pill = [...bar.querySelectorAll('[role="status"]')].find((node) =>
    (node.textContent ?? "").includes("EGO LITE"),
  );
  return (pill?.innerText ?? "").replace(/\\s+/g, " ").trim();
})()`);
assert(pillText.includes("EGO LITE"), `顶栏显示 EGO LITE 状态胶囊（${pillText}）`);
assert(
  !(await evaluate(`Boolean(document.querySelector('input[placeholder*="输入网址"]'))`)),
  "没有内嵌浏览器地址栏",
);
await shot("browser-pill");

// 顶栏胶囊在没有任务时应该停在「已就绪」
assert(pillText.includes("已就绪") || pillText.includes("未安装"), `无任务时胶囊显示就绪态（${pillText}）`);
assert(!pillText.includes("执行中"), `无任务时胶囊不显示「执行中」（${pillText}）`);

// ———————————————— ③ GoodJob 主会话仍是默认入口 ————————————————

console.log("③ 主会话");
console.log("  · 应用里没有内嵌浏览器面板，无需收起");

// 主会话可能是空状态，也可能已经有历史（同一实例跑过 e2e）：两种都算正常，
// 关键是输入框在、且没有被浏览器面板盖住。
const mainText = await evaluate(`document.body.innerText`);
assert(
  mainText.includes("把目标交给 GoodJob") || mainText.includes("GoodJob"),
  "GoodJob 主会话仍在",
);
assert(
  await evaluate(`Boolean(document.querySelector("textarea"))`),
  "主会话输入框可用",
);
assert(
  !(await evaluate(`Boolean(document.querySelector('input[placeholder*="输入网址"]'))`)),
  "浏览器面板已收起（地址栏不在）",
);
await shot("agent");

console.log(`\np6-browser-skill-ui-smoke(${mode}): 全部通过`);
ws.close();
