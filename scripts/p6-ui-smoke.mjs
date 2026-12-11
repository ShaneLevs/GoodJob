/*
 * P6 护栏设置页走查（一次性脚本，不入构建）：
 * 通过 CDP 驱动隔离实例的 UI，验证「投递护栏」卡片的渲染与交互。
 * 用法：node scripts/p6-ui-smoke.mjs <mode light|dark>
 */
import { writeFileSync } from "node:fs";
import { dismissOnboarding } from "./lib/test-home.mjs";

const PORT = 9223;
const mode = process.argv[2] ?? "light";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findTarget() {
  for (let i = 0; i < 40; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === "page" && t.url.includes("index.html"));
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
  writeFileSync(`logs/p6-${name}.png`, Buffer.from(data, "base64"));
  console.log(`  截图 logs/p6-${name}.png`);
}

await send("Page.enable");
await send("Runtime.enable");
// 先关掉首次启动的新手引导弹窗，否则遮罩挡住设置按钮。
await dismissOnboarding(evaluate, sleep);

// 切主题（应用把 .dark 挂在 html 上）
await evaluate(`(() => {
  document.documentElement.classList.toggle("dark", ${mode === "dark"});
  return true;
})()`);
await sleep(400);

// 打开设置：顶栏的设置按钮（aria-label 或 lucide 图标）。用 React 内部的点击路径不稳，
// 直接找带「设置」的可点击元素。
const opened = await evaluate(`(() => {
  const buttons = [...document.querySelectorAll("button")];
  const target = buttons.find((b) => (b.getAttribute("aria-label") || "").includes("设置"))
    || buttons.find((b) => b.textContent.trim() === "设置");
  if (!target) return [...buttons].map((b) => b.getAttribute("aria-label") || b.textContent.trim()).slice(0, 40);
  target.click();
  return "clicked";
})()`);
console.log("打开设置：", JSON.stringify(opened));
await sleep(700);

// 点「浏览器」分组
const sectionClicked = await evaluate(`(() => {
  const items = [...document.querySelectorAll("[role=dialog] button, [role=dialog] [cmdk-item], [role=dialog] a")];
  const target = items.find((el) => el.textContent.trim() === "浏览器");
  if (!target) return [...document.querySelectorAll("[role=dialog] *")].map(e=>e.textContent.trim()).filter(Boolean).slice(0,40);
  target.click();
  return "clicked";
})()`);
console.log("切到浏览器节：", JSON.stringify(sectionClicked));
await sleep(700);

const text = await evaluate(`(() => {
  const dialog = document.querySelector("[role=dialog]");
  return dialog ? dialog.innerText : document.body.innerText;
})()`);
console.log("—— 设置页正文（前 1600 字）——");
console.log(String(text).slice(0, 1600));

await shot(`${mode}-browser`);

// 打开发送时段开关，检验时段输入框出现
const toggled = await evaluate(`(() => {
  const sw = document.querySelector('[aria-label="启用发送时段"]');
  if (!sw) return "no-switch";
  sw.click();
  return "clicked";
})()`);
console.log("打开发送时段：", toggled);
await sleep(1200);
await shot(`${mode}-window-on`);

// 填一个非法时刻，看 aria-invalid
const invalid = await evaluate(`(() => {
  const input = document.querySelector("#agent-window-start");
  if (!input) return "no-input";
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setter.call(input, "99:99");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return "typed";
})()`);
console.log("写非法时刻：", invalid);
await sleep(600);
const invalidState = await evaluate(
  `document.querySelector("#agent-window-start")?.getAttribute("aria-invalid")`,
);
console.log("aria-invalid =", invalidState);

// 读回磁盘上的设置与护栏状态（走 preload API，验证 IPC 全链路）
const state = await evaluate(`(async () => {
  const settings = await window.goodjob.agent.getSettings();
  const guard = await window.goodjob.agent.getGuardStatus();
  return { settings, guard };
})()`);
console.log("—— IPC 回读 ——");
console.log(JSON.stringify(state, null, 2).slice(0, 1400));

ws.close();
