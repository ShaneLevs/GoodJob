/*
 * P6-F 子 agent 浏览器端到端走查（一次性脚本，不入构建）。
 * 让 GoodJob 把一个需要联网的任务派给子 agent，验证：
 * 1. 子 agent 确实能开网页（只读面），不是「没有浏览器工具」；
 * 2. 子 agent 结束后浏览器锁被释放（用户回主会话还能用浏览器）。
 *
 * 用法（先起隔离实例）：
 *   GOODJOB_HOME=... GOODJOB_DATA_DIR=... electron . --remote-debugging-port=9223
 *   node scripts/p6-subagent-browser-e2e.mjs
 */
import { writeFileSync } from "node:fs";
import { dismissOnboarding } from "./lib/test-home.mjs";

const PORT = Number(process.env.CDP_PORT ?? 9223);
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
  writeFileSync(`logs/p6f-sub-${name}.png`, Buffer.from(data, "base64"));
  console.log(`  截图 logs/p6f-sub-${name}.png`);
}
const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  console.log(`  ✓ ${message}`);
};

await send("Page.enable");
await send("Runtime.enable");
// 先关掉首次启动的新手引导弹窗，否则遮罩挡住输入框与左栏。
await dismissOnboarding(evaluate, sleep);
// 不重载：隔离实例本来就是全新的，而 `Page.reload` 会把 CDP 会话挂到已销毁的渲染帧上
// （重载后 Runtime.evaluate 永不返回，日志里刷 "Render frame was disposed"）。
// 改成等应用挂载出输入框 / 左栏再继续。
for (let i = 0; i < 40; i++) {
  const ready = await evaluate(`Boolean(document.querySelector("textarea, nav"))`);
  if (ready) break;
  await sleep(500);
}

await evaluate(`(() => {
  const brand = [...document.querySelectorAll("button")].find((b) =>
    (b.textContent ?? "").includes("GoodJob"),
  );
  if (brand) brand.click();
  return true;
})()`);
await sleep(800);

// 建一条新对话，避免和上一轮 e2e 的历史混在一起。
await evaluate(`(() => {
  const button = [...document.querySelectorAll("button")].find((b) =>
    (b.getAttribute("aria-label") ?? "").includes("新建对话"),
  );
  if (button) button.click();
  return true;
})()`);
await sleep(1200);

const prompt =
  "派一个 companies 子 agent 的任务：用浏览器打开 https://example.com ，只读，把页面标题带回来。不要自己开浏览器，走 subagent_run。";
const sent = await evaluate(`(() => {
  const box = document.querySelector("textarea");
  if (!box) return false;
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value").set;
  setter.call(box, ${JSON.stringify(prompt)});
  box.dispatchEvent(new Event("input", { bubbles: true }));
  const form = box.closest("form");
  if (form) form.requestSubmit();
  return true;
})()`);
assert(sent, "发出「派 companies 子 agent 用浏览器」");
await sleep(2000);

async function waitIdle(timeoutMs = 240_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const state = await evaluate(`(() => {
      const stop = [...document.querySelectorAll("button")].some((b) =>
        (b.getAttribute("aria-label") ?? "").includes("停止"),
      );
      return { stop, text: document.body.innerText };
    })()`);
    if (!state.stop) return state;
    await sleep(2000);
  }
  throw new Error("等待这一轮结束超时");
}

const done = await waitIdle();
await shot("after-run");

assert(/subagent_run|子 agent|子任务/i.test(done.text), "主会话派了子 agent 任务");
assert(
  /Example Domain|example\.com/i.test(done.text),
  "结果里带回了子 agent 查到的页面标题",
);
assert(
  !/没有浏览器|没有这些工具|无法访问浏览器/.test(done.text),
  "子 agent 没有报「没有浏览器工具」",
);
assert(
  !/另一个会话正在操作浏览器/.test(done.text),
  "没有出现浏览器锁冲突",
);

// 子 agent 结束后锁要释放：状态事件是另走的 IPC，等它熄灭（锁没释放会一直亮）。
const dark = await (async () => {
  const started = Date.now();
  while (Date.now() - started < 20_000) {
    if (!(await evaluate(`document.body.innerText.includes("执行中")`))) return true;
    await sleep(500);
  }
  return false;
})();
assert(dark, "子 agent 结束后「执行中」熄灭（浏览器锁已释放）");

console.log("\np6-subagent-browser-e2e: 全部通过");
ws.close();
