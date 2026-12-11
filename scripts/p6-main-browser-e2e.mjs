/*
 * P6-F 主对话浏览器端到端走查（一次性脚本，不入构建）。
 * 真的用当前配置的模型跑一轮：在 GoodJob 主会话里让 agent 打开一个页面，
 * 验证工具面确实进到了主会话、EGO LITE 后端被选中、页面真的打开了。
 *
 * 用法（先起隔离实例；模型配置要与真实配置一致才有真实模型可用）：
 *   GOODJOB_HOME=... GOODJOB_DATA_DIR=... electron . --remote-debugging-port=9223
 *   node scripts/p6-main-browser-e2e.mjs
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { dismissOnboarding } from "./lib/test-home.mjs";

/** 隔离实例的数据目录：走查脚本用 GOODJOB_DATA_DIR 指过来。 */
const workDir = process.env.GOODJOB_DATA_DIR ?? path.join(os.homedir(), ".goodjob");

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
  writeFileSync(`logs/p6f-e2e-${name}.png`, Buffer.from(data, "base64"));
  console.log(`  截图 logs/p6f-e2e-${name}.png`);
}
const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  console.log(`  ✓ ${message}`);
};

await send("Page.enable");
await send("Runtime.enable");
// 先关掉首次启动的新手引导弹窗，否则遮罩挡住输入框。
await dismissOnboarding(evaluate, sleep);
// 不重载：隔离实例本来就是全新的，而 `Page.reload` 会把 CDP 会话挂到已销毁的渲染帧上
// （重载后 Runtime.evaluate 永不返回，日志里刷 "Render frame was disposed"）。
// 改成等应用挂载出输入框再继续。
for (let i = 0; i < 40; i++) {
  const ready = await evaluate(`Boolean(document.querySelector("textarea"))`);
  if (ready) break;
  await sleep(500);
}

// 确保停在 GoodJob 主模块
await evaluate(`(() => {
  const brand = [...document.querySelectorAll("button")].find((b) =>
    (b.textContent ?? "").includes("GoodJob"),
  );
  if (brand) brand.click();
  return true;
})()`);
await sleep(800);

const prompt = "用浏览器打开 https://example.com ，告诉我页面标题。只用只读动作。";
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
assert(sent, "在 GoodJob 主会话发出「用浏览器打开 example.com」");
await sleep(2000);

/** 等这一轮跑完：输入框重新可用且不再出现「停止」按钮。 */
async function waitIdle(timeoutMs = 120_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const state = await evaluate(`(() => {
      const text = document.body.innerText;
      const stop = [...document.querySelectorAll("button")].some((b) =>
        (b.getAttribute("aria-label") ?? "").includes("停止"),
      );
      return { stop, tail: text };
    })()`);
    if (!state.stop) return state;
    await sleep(1500);
  }
  throw new Error("等待这一轮结束超时");
}

const done = await waitIdle();
await shot("after-run");

// 工具面确实可用：run 结束后工作过程块会折叠，界面正文里看不到工具标签，
// 所以查这一轮写进工作区的审计（logs/agent.log）——每步浏览器动作都在里面。
const audit = await evaluate(`(() => {
  const key = "agent";
  return key;
})()`).catch(() => null);
void audit;
const auditLog = readFileSync(
  path.join(workDir, "workspaces", readdirSync(path.join(workDir, "workspaces"))[0], "logs", "agent.log"),
  "utf8",
);
assert(
  /"action":"ego\.browser_read\.(open|get|snapshot)"/.test(auditLog),
  "审计里出现 EGO LITE 的 browser_read 动作",
);
assert(
  /"action":"agent\.lock-target"/.test(auditLog),
  "审计里出现任务开场（锁 EGO LITE 任务空间）",
);
assert(
  !/没有浏览器|没有这些工具|无法访问浏览器/.test(done.tail),
  "没有出现「没有浏览器工具」这类拒绝",
);
assert(/Example Domain|example\.com/i.test(done.tail), "回复里带回了页面标题 / 域名");
assert(
  await evaluate(`Boolean(window.__goodjobE2E) === false`),
  "界面里没有残留的调试标记",
);
// 主会话自己动手（不是派给子 agent）：工作流侧栏不该出现。
assert(
  !(await evaluate(`document.body.innerText.includes("工作流")`) ),
  "主会话直接执行，没有拆工作流",
);

// 顶栏地球图标在这轮结束后应该熄灭（run 结束会 endTask）
const running = await evaluate(`document.body.innerText.includes("执行中")`);
assert(!running, "本轮结束后「执行中」已熄灭（浏览器锁释放）");

console.log("\np6-main-browser-e2e: 全部通过");
ws.close();
