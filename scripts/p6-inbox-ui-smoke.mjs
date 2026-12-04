/**
 * P6-G 子任务回执的界面走查（一次性脚本，不入构建）。
 *
 * 收件箱在 main 里按对话缓存，所以回执必须在应用启动**之前**写盘。分两段跑：
 *   node scripts/p6-inbox-ui-smoke.mjs prepare <autoContinue:on|off>
 *       （应用需已退出）写一条未投递回执，按参数设好偏好。
 *   node scripts/p6-inbox-ui-smoke.mjs verify light|dark
 *       （应用已带 CDP 启动）验证界面。
 *
 * verify 覆盖三条用户可见路径：
 * 1. 自动续跑开启时：打开会话就认领回执并开一轮，消息流出现「子任务回执」卡片；
 * 2. 卡片可展开看到逐任务结果与失败原因；
 * 3. 设置 → 子任务 的开关可读可写；关掉时回执只留在收件箱，不自动认领。
 *
 * 用法：
 *   node scripts/p6-inbox-ui-smoke.mjs prepare on
 *   GOODJOB_HOME="$PWD/.tmp/test-home" GOODJOB_DATA_DIR="$PWD/.tmp/test-home/data" \
 *     ./node_modules/.bin/electron . --remote-debugging-port=9223
 *   node scripts/p6-inbox-ui-smoke.mjs verify light
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const PORT = Number(process.env.CDP_PORT ?? 9223);
const DATA_DIR = process.env.GOODJOB_DATA_DIR ?? path.resolve(".tmp/test-home/data");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function conversationsDir() {
  const index = JSON.parse(readFileSync(path.join(DATA_DIR, "workspaces.json"), "utf8"));
  return path.join(DATA_DIR, "workspaces", index.currentId, "conversations");
}

/** 写一条未投递回执（应用必须已退出，否则 main 的缓存会把它盖掉）。 */
function seedReceipt(id) {
  const dir = conversationsDir();
  const item = {
    id,
    key: "orchestrator",
    workflowId: null,
    title: "整理岗位库",
    tasks: [
      {
        id: "t1",
        agent: "jobs",
        title: "抓取 JD",
        status: "done",
        summary: "已创建 3 个岗位：前端工程师 / 全栈工程师 / Web 开发。",
        error: null,
      },
      {
        id: "t2",
        agent: "resume",
        title: "定制简历",
        status: "failed",
        summary: null,
        error: "模型超时，未产出定制稿。",
      },
    ],
    createdAt: new Date().toISOString(),
    deliveredAt: null,
    delivery: null,
  };
  const file = path.join(dir, "orchestrator.inbox.json");
  writeFileSync(file, `${JSON.stringify([item], null, 2)}\n`);
  return file;
}

// ———————————————— prepare：写回执 + 设偏好 ————————————————

if (process.argv[2] === "prepare") {
  const autoContinue = process.argv[3] !== "off";
  const withSteering = process.argv.includes("--steering");
  const prefsFile = path.join(DATA_DIR, "preferences.json");
  let prefs = {};
  try {
    prefs = JSON.parse(readFileSync(prefsFile, "utf8"));
  } catch {
    // 还没有偏好文件：从空对象开始，下面补齐。
  }
  prefs.subtasks = { autoContinue };
  writeFileSync(prefsFile, `${JSON.stringify(prefs, null, 2)}\n`);

  // 可选：往会话里放一条「run 期间插进来的回执」——AI SDK 的 steering message。
  // 它出现在 assistant 消息的 parts 里，界面应当把它画进「工作过程」。
  if (withSteering) {
    const convFile = path.join(conversationsDir(), "orchestrator.json");
    const doc = JSON.parse(readFileSync(convFile, "utf8"));
    doc.messages = [
      { id: "u1", role: "user", parts: [{ type: "text", text: "帮我整理一下岗位库" }] },
      {
        id: "a1",
        role: "assistant",
        parts: [
          { type: "reasoning", text: "先看看工作区里有什么。" },
          {
            type: "steering-message",
            id: "steer-1",
            parts: [
              {
                type: "text",
                text: "[子任务回执] 整理岗位库（单任务派发）\n- 抓取 JD（jobs）：完成\n  已创建 3 个岗位。\n这是后台子任务的结果通知，不是用户的新提问。",
              },
            ],
          },
          { type: "text", text: "岗位库已经整理好了。" },
        ],
      },
    ];
    writeFileSync(convFile, `${JSON.stringify(doc, null, 2)}\n`);
    console.log(`已写入带 steering 回执的会话 ${convFile}`);
  }

  const file = seedReceipt(`smoke-${Date.now()}`);
  console.log(`已写入回执 ${file}`);
  console.log(`autoContinue = ${autoContinue}`);
  process.exit(0);
}

// ———————————————— verify：界面走查 ————————————————

const mode = process.argv[3] ?? "light";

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
  writeFileSync(`logs/p6g-${mode}-${name}.png`, Buffer.from(data, "base64"));
  console.log(`  截图 logs/p6g-${mode}-${name}.png`);
}
const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  console.log(`  ✓ ${message}`);
};

await send("Page.enable");
await send("Runtime.enable");

console.log(`子任务回执界面走查（${mode}）`);

await evaluate(`(() => {
  document.documentElement.classList.toggle("dark", ${mode === "dark"});
  return true;
})()`);
await sleep(400);

// ———————————————— ① 自动续跑 + 回执卡 ————————————————

// 自动续跑路径的断言（AUTOCONTINUE_CASE=1 时跑；steering 用例不需要）。
if (process.env.AUTOCONTINUE_CASE !== "0") {
  console.log("① 回执到达后自动续跑");
  const inboxFile = path.join(conversationsDir(), "orchestrator.inbox.json");
  const deadline = Date.now() + 25_000;
  let body = "";
  while (Date.now() < deadline) {
    body = await evaluate("document.body.innerText");
    if (body.includes("整理岗位库 · 2 个子任务，1 个未完成")) break;
    await sleep(500);
  }
  assert(body.includes("整理岗位库 · 2 个子任务，1 个未完成"), "消息流里出现回执卡标题与未完成数");

  // 续跑确实发生：这一轮由回执触发，没有配置模型时以 llm_not_configured 收尾。
  const continued =
    body.includes("还没有可用的模型") ||
    body.includes("llm_not_configured") ||
    body.includes("API Key");
  assert(continued, "续跑触发了一轮（未配置模型时以错误收尾）");

  await sleep(500);
  const stored = JSON.parse(readFileSync(inboxFile, "utf8"));
  assert(stored[0].deliveredAt !== null, "回执被认领（deliveredAt 已写）");
  assert(stored[0].delivery === "continue", "投递方式记为 continue");
  await shot("receipt");

  // ———————————————— ② 展开回执 ————————————————

  console.log("② 展开回执");
  const expanded = await evaluate(`(() => {
    const button = [...document.querySelectorAll("button")].find((node) =>
      (node.textContent ?? "").includes("整理岗位库 · 2 个子任务"),
    );
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert(expanded, "点开回执卡片");
  await sleep(600);
  const expandedBody = await evaluate("document.body.innerText");
  assert(expandedBody.includes("抓取 JD"), "展开后看到成功任务");
  assert(expandedBody.includes("已创建 3 个岗位"), "展开后看到交付摘要");
  assert(expandedBody.includes("模型超时"), "展开后看到失败原因");
  await shot("receipt-open");

  // ———————————————— ③ 设置 → 子任务 ————————————————

  console.log("③ 设置 → 子任务");
  const openedSettings = await evaluate(`(() => {
    const buttons = [...document.querySelectorAll("button")];
    const gear = buttons.find((b) => (b.getAttribute("aria-label") ?? "").includes("设置"));
    if (!gear) return false;
    gear.click();
    return true;
  })()`);
  assert(openedSettings, "打开设置");
  await sleep(900);

  const clicked = await evaluate(`(() => {
    const nodes = [...document.querySelectorAll("button, a, [role=menuitem], [role=tab]")];
    const hit = nodes.find((node) => (node.textContent ?? "").trim() === "子任务");
    if (!hit) return false;
    hit.click();
    return true;
  })()`);
  assert(clicked, "进入「子任务」分区");
  await sleep(700);

  const settingsBody = await evaluate("document.body.innerText");
  assert(settingsBody.includes("子任务回执到达后自动续跑"), "开关标题渲染");
  assert(settingsBody.includes("收件箱"), "说明文字渲染");
  await shot("settings");

  const toggle = await evaluate(`(() => {
    const node = document.querySelector('[aria-label="子任务回执到达后自动续跑"]');
    if (!node) return null;
    return node.getAttribute("data-state") ?? "missing";
  })()`);
  assert(toggle === "checked", `默认开启（实得 ${toggle}）`);

  const toggled = await evaluate(`(() => {
    const node = document.querySelector('[aria-label="子任务回执到达后自动续跑"]');
    if (!node) return false;
    node.click();
    return true;
  })()`);
  assert(toggled, "点一下开关");
  await sleep(1200);

  const prefs = JSON.parse(readFileSync(path.join(DATA_DIR, "preferences.json"), "utf8"));
  assert(prefs.subtasks?.autoContinue === false, "关掉后落盘为 false");

  // 还原：下一次走查从「开启」开始，避免状态互相影响。
  await evaluate(`(() => {
    const node = document.querySelector('[aria-label="子任务回执到达后自动续跑"]');
    if (node) node.click();
    return true;
  })()`);
  await sleep(1200);
  const restored = JSON.parse(readFileSync(path.join(DATA_DIR, "preferences.json"), "utf8"));
  assert(restored.subtasks?.autoContinue === true, "再点一次恢复为 true");
}

// ———————————————— ④ run 期间插入的回执（steering） ————————————————

// prepare 用 `--steering` 跑过时，会话里会有一条带 steering-message 的历史消息。
// 它不属于「这一轮」，所以即使自动续跑开着也不会触发新的一轮；只验证它被画出来。
if (process.env.STEERING_CASE === "1") {
  console.log("④ run 期间插入的回执");
  const bodyNow = await evaluate("document.body.innerText");
  assert(bodyNow.includes("帮我整理一下岗位库"), "历史用户消息仍在");
  assert(bodyNow.includes("岗位库已经整理好了"), "助手答复仍在");
  // 同一实例上连跑 light / dark 时，「工作过程」可能已经是展开态：点一下会收起。
  // 所以先看内容在不在，不在才点。
  const ensureOpen = async () => {
    const visible = await evaluate(
      `document.body.innerText.includes("整理岗位库（单任务派发）")`,
    );
    if (visible) return true;
    return evaluate(`(() => {
      const buttons = [...document.querySelectorAll("button")];
      const hit = buttons.find((node) => (node.textContent ?? "").includes("工作过程") || (node.textContent ?? "").includes("已工作"));
      if (!hit) return false;
      hit.click();
      return true;
    })()`);
  };
  assert(await ensureOpen(), "展开「工作过程」");
  await sleep(500);
  const workBody = await evaluate("document.body.innerText");
  assert(workBody.includes("整理岗位库（单任务派发）"), "工作过程里出现 steering 回执行");
  await shot("steering");
}

console.log(`\n全部通过（${mode}）`);
ws.close();
