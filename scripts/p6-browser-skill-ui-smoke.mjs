/*
 * P6-F 浏览器可用性 & Skill 管理界面走查（一次性脚本，不入构建）。
 * 通过 CDP 驱动隔离实例，验证：
 * 1. 设置 → Skill 管理只显示工作空间 skills/ 里的用户 Skill（内置 ego-browser 不再出现），
 *    且能展开读到 SKILL.md 与附加文件；
 * 2. 主 Agent 输入框输入 `/` 出现选择框，列出预制 skill-creator 与用户 Skill，选中后挂成待发送 chip；
 * 3. 顶栏浏览器入口是 EGO LITE 状态胶囊（应用里没有内嵌浏览器，也没有地球按钮）；
 * 4. 浅色 + 深色两套 token 下技能卡片、选择框与胶囊都可读。
 *
 * 用法（先起隔离实例，带固定 CDP 端口）：
 *   GOODJOB_HOME="$PWD/.tmp/test-home" GOODJOB_DATA_DIR="$PWD/.tmp/test-home/data" \
 *     ./node_modules/.bin/electron . --remote-debugging-port=9223
 *   node scripts/p6-browser-skill-ui-smoke.mjs light|dark
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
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
  const nodes = [...document.querySelectorAll("button, a, [role=menuitem], [role=tab], [role=option]")];
  const hit = nodes.find((node) => (node.textContent ?? "").trim().includes(${JSON.stringify(text)}));
  if (!hit) return false;
  hit.click();
  return true;
})()`;

await send("Page.enable");
await send("Runtime.enable");

// 在隔离实例的工作空间 skills/ 里放一个用户 Skill（设置页只从磁盘读）。
// 必须在 reload 之前写：Composer 挂载时拉 `/` 选择框列表，reload 让它读到新文件。
const appInfo = await evaluate(`window.goodjob.app.info()`);
const demoDir = path.join(appInfo.workspaceDir, "skills", "p6-demo");
mkdirSync(path.join(demoDir, "references"), { recursive: true });
writeFileSync(
  path.join(demoDir, "SKILL.md"),
  "---\nname: p6-demo\ntitle: 周报整理\ndescription: 走查用的用户 Skill\n---\n\n# 周报整理\n\n走查步骤：先读岗位库，再输出周报。\n",
);
writeFileSync(path.join(demoDir, "references", "checklist.md"), "# 清单\n\n- 本周投递\n");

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
assert(skillNames.includes("/p6-demo"), `技能列表含用户 Skill /p6-demo（实际：${skillNames.join(", ")}）`);
assert(!skillNames.includes("/ego-browser") && !skillNames.includes("ego-browser"), "Skill 管理不显示内置 ego-browser");
const titles = await evaluate(`document.body.innerText`);
assert(titles.includes("周报整理"), "用户 Skill 标题渲染");
assert(titles.includes("走查用的用户 Skill"), "用户 Skill 摘要渲染");
await shot("skills");

// 展开卡片并读 SKILL.md + 附加文件
const expanded = await evaluate(`(() => {
  const button = [...document.querySelectorAll("button")].find((node) =>
    (node.textContent ?? "").includes("周报整理"),
  );
  if (!button) return false;
  button.click();
  return true;
})()`);
assert(expanded, "展开用户 Skill 卡片");
await sleep(600);

const fileButtons = await evaluate(`(() => {
  return [...document.querySelectorAll("button")]
    .map((node) => (node.textContent ?? "").trim())
    .filter((text) => text.startsWith("SKILL.md") || text.startsWith("references/"));
})()`);
assert(fileButtons.includes("SKILL.md"), "卡片里列出 SKILL.md");
assert(fileButtons.includes("references/checklist.md"), "卡片里列出 references/checklist.md");

const body = await evaluate(`(() => {
  const card = [...document.querySelectorAll("section")].find((node) =>
    (node.textContent ?? "").includes("p6-demo"),
  );
  return card === undefined ? "" : card.innerText;
})()`);
assert(body.includes("走查步骤"), "SKILL.md 正文渲染");
// 设置弹窗仍然开着：正文是在卡片里展开的，不是把弹窗关掉了。
assert(
  await evaluate(`Boolean(document.querySelector('[role="dialog"]'))`),
  "设置弹窗保持打开",
);
await shot("skill-body");

// 关掉设置：设置弹窗没有关闭叉，左上角「返回工作空间」就是关闭。
assert(await evaluate(clickByText("返回工作空间")), "点「返回工作空间」关闭设置");
await sleep(600);
assert(
  !(await evaluate(`Boolean(document.querySelector('[role="dialog"]'))`)),
  "设置弹窗已关闭",
);

// ———————————————— ①b 主对话 `/` 选择框 ————————————————

console.log("①b / 选择 Skill");
const typedSlash = await evaluate(`(() => {
  const textarea = document.querySelector("textarea");
  if (!textarea) return false;
  textarea.focus();
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
  setter.call(textarea, "/");
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`);
assert(typedSlash, "主对话输入框输入 /");
await sleep(400);
const picker = await evaluate(`(() => {
  const box = document.querySelector('[role="listbox"][aria-label="选择 Skill"]');
  return box === null ? "" : box.innerText;
})()`);
assert(picker.includes("/skill-creator"), `选择框含预制 /skill-creator（实际：${picker.replace(/\\s+/g, " ")}）`);
assert(picker.includes("/p6-demo"), "选择框含用户 /p6-demo");
await shot("slash-picker");

assert(await evaluate(clickByText("/p6-demo")), "点击选择 /p6-demo");
await sleep(400);
const chip = await evaluate(`(() => {
  const remove = document.querySelector('button[aria-label="移除 p6-demo"]');
  const textarea = document.querySelector("textarea");
  return { hasChip: remove !== null, value: textarea?.value ?? "?" };
})()`);
assert(chip.hasChip, "选中后挂成待发送 Skill chip");
assert(chip.value === "", "选中的 /p6-demo 文本从输入框移除");
await shot("slash-chip");

// ———————————————— ② 顶栏浏览器入口 ————————————————

console.log("② 浏览器入口");
// 浏览器任务只在 EGO LITE 里执行：顶栏是只读状态胶囊，没有「打开浏览器」按钮。
const topbarMode = await evaluate(`(() => {
  const bar = document.querySelector("div.drag");
  if (!bar) return "missing";
  const pill = [...bar.querySelectorAll('[role="status"]')].find((node) =>
    (node.textContent ?? "").toLowerCase().includes("ego lite"),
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
    (node.textContent ?? "").toLowerCase().includes("ego lite"),
  );
  return (pill?.innerText ?? "").replace(/\\s+/g, " ").trim();
})()`);
assert(pillText.toLowerCase().includes("ego lite"), `顶栏显示 EGO LITE 状态胶囊（${pillText}）`);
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
