/**
 * 多工作空间冒烟（隔离实例 + CDP，不连真实模型）。
 *
 * 覆盖：
 * 1. 左下角菜单：新建 → 立即切过去；改名；永久删除必须输入完整名字；
 * 2. 只剩一个工作空间时删除入口禁用，IPC 也拒绝；
 * 3. 切走不打断正在跑的 Agent：A 的 run 在 B 里继续，跑完结果落回 A；
 * 4. 列表里的「工作中」：A 跑的时候在菜单里能看到，结束后消失；
 * 5. 删除正在跑的工作空间会中止它的 run。
 *
 * 用法：pnpm build && node scripts/p16-workspaces-smoke.mjs [light|dark]
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { markOnboardingDone } from "./lib/test-home.mjs";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const theme = process.argv[2] ?? "light";
if (theme !== "light" && theme !== "dark") {
  console.error("用法：node scripts/p16-workspaces-smoke.mjs [light|dark]");
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let passed = 0;
const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  passed += 1;
  console.log(`  ✓ ${message}`);
};
const assertEqual = (actual, expected, message) =>
  assert(actual === expected, `${message}（实际 ${JSON.stringify(actual)}）`);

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
        `eval failed: ${JSON.stringify(result.exceptionDetails).slice(0, 500)}\n${expression.slice(0, 200)}`,
      );
    }
    return result.result.value;
  }
  return { send, evaluate, errors, ws };
}

/** 极简 OpenAI 兼容 SSE：慢慢吐字，方便在跑到一半时切空间。 */
function startModelServer() {
  const requests = [];
  const server = http.createServer((req, res) => {
    if (req.method !== "POST" || !req.url.includes("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", async () => {
      requests.push({ at: Date.now(), body });
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      const id = `chatcmpl-${requests.length}`;
      const send = (payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`);
      const base = {
        id,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "slow",
      };
      send({ ...base, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] });
      const text = "后台任务正在完成，这段文字会在切走空间后继续写入。";
      for (const char of [...text]) {
        await sleep(70);
        if (res.destroyed) return;
        send({ ...base, choices: [{ index: 0, delta: { content: char }, finish_reason: null }] });
      }
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
      send({
        ...base,
        choices: [],
        usage: { prompt_tokens: 20, completion_tokens: [...text].length, total_tokens: 20 + [...text].length },
      });
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      resolve({ port, requests, server });
    });
  });
}

const model = await startModelServer();
const home = path.join(REPO, ".tmp", `p16-workspaces-${theme}`);
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
const workspaceId = "ws_p16workspace";
const workspaceDir = path.join(dataDir, "workspaces", workspaceId);
fs.mkdirSync(path.join(workspaceDir, "conversations"), { recursive: true });
fs.writeFileSync(
  path.join(dataDir, "workspaces.json"),
  `${JSON.stringify(
    {
      version: 1,
      currentId: workspaceId,
      items: [{ id: workspaceId, name: "第一个空间", createdAt: new Date().toISOString() }],
    },
    null,
    2,
  )}\n`,
);
markOnboardingDone(dataDir);

const port = await freePort();
const logFile = path.join(REPO, "logs", `p16-workspaces-${theme}.log`);
const logStream = fs.openSync(logFile, "w");
const env = {
  ...process.env,
  GOODJOB_HOME: home,
  GOODJOB_DATA_DIR: dataDir,
  GOODJOB_EGO_BROWSER: "/nonexistent",
};
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(
  path.join(REPO, "node_modules", ".bin", "electron"),
  [".", `--remote-debugging-port=${port}`],
  {
    cwd: REPO,
    env,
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

  for (let i = 0; i < 100; i++) {
    const ready = await evaluate(
      `document.querySelector("nav") !== null && window.goodjob?.workspace !== undefined`,
    );
    if (ready) break;
    await sleep(400);
  }

  const tapNode = (node) => {
    if (!node) return false;
    node.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    node.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
    node.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0 }));
    node.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, button: 0 }));
    node.click();
    return true;
  };
  const clickText = async (text) =>
    evaluate(`(() => {
      const node = [...document.querySelectorAll("button")].find(
        (item) => (item.textContent ?? "").trim() === ${JSON.stringify(text)},
      );
      if (!node) return false;
      const tap = ${tapNode.toString()};
      return tap(node);
    })()`);
  const clickDialogText = async (text) =>
    evaluate(`(() => {
      const dialogs = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')];
      const node = dialogs
        .flatMap((dialog) => [...dialog.querySelectorAll("button")])
        .find((item) => (item.textContent ?? "").trim() === ${JSON.stringify(text)});
      if (!node) return false;
      const tap = ${tapNode.toString()};
      return tap(node);
    })()`);
  const clickAria = async (label) =>
    evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(`[aria-label="${label}"]`)});
      if (!node) return false;
      const tap = ${tapNode.toString()};
      return tap(node);
    })()`);

  const setInput = async (selector, value) =>
    evaluate(`(() => {
      const node = document.querySelector(${JSON.stringify(selector)});
      if (!node) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
      setter.call(node, ${JSON.stringify(value)});
      node.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`);

  const workspaceState = () => evaluate(`window.goodjob.workspace.get()`);

  console.log("① 初始工作空间");
  let state = await workspaceState();
  assertEqual(state.items.length, 1, "只有一个工作空间");
  assertEqual((state.busyIds ?? []).length, 0, "初始没有工作中");
  assert(
    !fs.existsSync(path.join(workspaceDir, "activity.json")),
    "只打开应用 / 挂载对话不算当天有改动",
  );
  assert(await clickAria("切换工作空间"), "打开工作空间菜单");
  assert(
    await evaluate(`document.body.innerText.includes("工作空间 Workspace")`),
    "菜单标题是「工作空间 Workspace」",
  );
  const trashDisabled = await evaluate(`(() => {
    const node = document.querySelector('button[aria-label^="删除 "]');
    return node !== null && node.disabled;
  })()`);
  assert(trashDisabled, "只剩一个时删除按钮禁用");
  await clickAria("切换工作空间");

  console.log("② 新建后立即切换");
  assert(await clickAria("切换工作空间"), "再次打开菜单");
  assert(await clickText("新建工作空间"), "点「新建工作空间」");
  assert(await setInput("#workspace-name", "第二个空间"), "填写名称");
  assert(await clickDialogText("创建并进入"), "提交创建");
  for (let i = 0; i < 40; i++) {
    state = await workspaceState();
    if (state.items.length === 2) break;
    await sleep(100);
  }
  assertEqual(state.items.length, 2, "索引里有两个工作空间");
  const second = state.items.find((item) => item.name === "第二个空间");
  assert(second !== undefined, "新空间出现在索引里");
  assertEqual(state.currentId, second.id, "创建后立即切到新空间");
  assert(fs.existsSync(path.join(dataDir, "workspaces", second.id, "resumes")), "新空间目录已建好");
  assert(
    !fs.existsSync(path.join(dataDir, "workspaces", second.id, "activity.json")),
    "新建的空空间不算当天有改动",
  );

  console.log("③ 重命名不改当前 id");
  assert(await clickAria("切换工作空间"), "打开菜单准备改名");
  assert(await clickAria(`重命名 第二个空间`), "点重命名");
  assert(await setInput("#workspace-name", "秋招 2026"), "填写新名字");
  assert(await clickDialogText("保存"), "保存改名");
  for (let i = 0; i < 40; i++) {
    state = await workspaceState();
    if (state.items.some((item) => item.name === "秋招 2026")) break;
    await sleep(100);
  }
  assert(state.items.some((item) => item.name === "秋招 2026"), "索引里名字已更新");
  assertEqual(state.currentId, second.id, "改名不影响当前工作空间");

  console.log("③-b 不允许重名");
  const duplicate = await evaluate(`window.goodjob.workspace.rename(${JSON.stringify(second.id)}, "第一个空间").then(() => "ok").catch((error) => error.message)`);
  assert(String(duplicate).includes("同名"), "重名被 main 拒绝");

  console.log("④ 改名不重挂页面 / 不重读当前对话");
  const before = await evaluate(`document.querySelector("textarea") !== null`);
  assert(before, "对话输入框还在");

  console.log("⑤ 后台工作空间的「工作中」");
  // 配一个假的 OpenAI 兼容供应商，让 A 的 run 慢慢跑。
  await evaluate(`window.goodjob.models.save({
    providers: [{
      id: "mock",
      name: "Mock",
      protocol: "openai-chat",
      baseURL: "http://127.0.0.1:${model.port}/v1",
      enabled: true,
      apiKey: "test-key",
      models: [{
        id: "slow", name: "Slow", enabled: true,
        contextWindow: 200000, maxOutputTokens: 64000,
        toolCall: true, structuredOutput: false
      }]
    }],
    defaultModel: { providerId: "mock", modelId: "slow" },
    autoFallback: false
  })`);
  await sleep(300);
  // 切回第一个空间发消息。
  const first = state.items.find((item) => item.name === "第一个空间");
  await evaluate(`window.goodjob.workspace.switchTo(${JSON.stringify(first.id)})`);
  await sleep(300);
  const runId = "run_p16_concurrency";
  await evaluate(`window.goodjob.chat.send({
    key: "agent",
    runId: ${JSON.stringify(runId)},
    messages: [{
      id: "u1", role: "user",
      parts: [{ type: "text", text: "慢慢回答，我马上切走" }],
      metadata: { sentAt: new Date().toISOString() }
    }]
  })`);
  // 等模型服务真的收到请求（run 已进入执行）。
  for (let i = 0; i < 60 && model.requests.length === 0; i++) await sleep(100);
  assert(model.requests.length > 0, "mock 模型收到请求");

  state = await workspaceState();
  assert((state.busyIds ?? []).includes(first.id), "第一个空间显示「工作中」");

  // 切到第二个空间：run 不能被打断。
  const beforeSwitchRequests = model.requests.length;
  await evaluate(`window.goodjob.workspace.switchTo(${JSON.stringify(second.id)})`);
  await sleep(300);
  state = await workspaceState();
  assert((state.busyIds ?? []).includes(first.id), "切走后第一个空间仍然「工作中」");
  assertEqual(state.currentId, second.id, "当前在第二个空间");

  assert(await clickAria("切换工作空间"), "打开菜单看状态");
  const busyText = await evaluate(`document.body.innerText.includes("工作中")`);
  assert(busyText, "菜单里能看到「工作中」");
  await clickAria("切换工作空间");

  // 等后台 run 跑完（mock 服务大约 2.6 秒吐完）。
  for (let i = 0; i < 120; i++) {
    state = await workspaceState();
    if (!(state.busyIds ?? []).includes(first.id)) break;
    await sleep(200);
  }
  assert(!(state.busyIds ?? []).includes(first.id), "跑完后「工作中」消失");

  console.log("⑥ 切回第一个空间，后台结果已经落盘");
  await evaluate(`window.goodjob.workspace.switchTo(${JSON.stringify(first.id)})`);
  for (let i = 0; i < 40; i++) {
    const doc = await evaluate(`window.goodjob.conversations.get("agent")`);
    const assistant = doc.messages.find(
      (message) =>
        message.role === "assistant" &&
        JSON.stringify(message.parts).includes("后台任务正在完成"),
    );
    if (assistant !== undefined) break;
    await sleep(200);
  }
  const docA = await evaluate(`window.goodjob.conversations.get("agent")`);
  assert(
    docA.messages.some(
      (message) =>
        message.role === "assistant" &&
        JSON.stringify(message.parts).includes("后台任务正在完成"),
    ),
    "后台 run 的助手消息已写进第一个空间",
  );
  assertEqual(model.requests.length, beforeSwitchRequests, "模型没有被重跑（切换不重发请求）");

  console.log("⑥-b 从真实输入框发送后切走：不能被页面卸载中止");
  const beforeUiRequests = model.requests.length;
  assert(
    await evaluate(`(() => {
      const node = document.querySelector("textarea");
      if (!node) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(node, "这一条从输入框发出，切走不能停");
      node.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`),
    "输入框里填入了第二条消息",
  );
  await sleep(150);
  assert(await clickAria("发送"), "点发送");
  for (let i = 0; i < 80 && model.requests.length <= beforeUiRequests; i++) await sleep(100);
  assert(model.requests.length > beforeUiRequests, "输入框这一轮确实打到了模型");
  await evaluate(`window.goodjob.workspace.switchTo(${JSON.stringify(second.id)})`);
  for (let i = 0; i < 160; i++) {
    state = await workspaceState();
    if (!(state.busyIds ?? []).includes(first.id)) break;
    await sleep(150);
  }
  assert(!(state.busyIds ?? []).includes(first.id), "输入框这一轮在后台跑完");
  await evaluate(`window.goodjob.workspace.switchTo(${JSON.stringify(first.id)})`);
  await sleep(500);
  const docUi = await evaluate(`window.goodjob.conversations.get("agent")`);
  const assistantCount = docUi.messages.filter(
    (message) =>
      message.role === "assistant" &&
      JSON.stringify(message.parts).includes("后台任务正在完成"),
  ).length;
  assert(assistantCount >= 2, "输入框发出的后台结果也落盘了（没有被卸载中止）");

  console.log("⑥-c 切回正在跑的空间：显示执行中，跑完自动解锁");
  const beforeLive = model.requests.length;
  assert(
    await evaluate(`(() => {
      const node = document.querySelector("textarea");
      if (!node) return false;
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
      setter.call(node, "这一条用来验证切回来时的执行中状态");
      node.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`),
    "再填一条消息",
  );
  await sleep(150);
  assert(await clickAria("发送"), "再次发送");
  for (let i = 0; i < 80 && model.requests.length <= beforeLive; i++) await sleep(100);
  assert(model.requests.length > beforeLive, "第三轮打到模型");
  await evaluate(`window.goodjob.workspace.switchTo(${JSON.stringify(second.id)})`);
  await sleep(450);
  await evaluate(`window.goodjob.workspace.switchTo(${JSON.stringify(first.id)})`);
  let sawRunning = false;
  for (let i = 0; i < 30; i++) {
    sawRunning = await evaluate(`document.querySelector('button[aria-label="停止生成"]') !== null`);
    if (sawRunning) break;
    await sleep(100);
  }
  assert(sawRunning, "切回后显示「执行中」（停止按钮）");
  for (let i = 0; i < 160; i++) {
    const unlocked = await evaluate(`document.querySelector('button[aria-label="发送"]') !== null`);
    if (unlocked) break;
    await sleep(150);
  }
  assert(
    await evaluate(`document.querySelector('button[aria-label="发送"]') !== null`),
    "跑完后自动恢复输入",
  );
  const docLive = await evaluate(`window.goodjob.conversations.get("agent")`);
  assert(
    docLive.messages.filter(
      (message) =>
        message.role === "assistant" &&
        JSON.stringify(message.parts).includes("后台任务正在完成"),
    ).length >= 3,
    "第三轮结果也落盘",
  );

  console.log("⑦ 删除必须输入完整名字");
  assert(await clickAria("切换工作空间"), "打开菜单准备删除");
  assert(await clickAria("删除 秋招 2026"), "点删除第二个空间");
  assert(await setInput("input[aria-label='输入工作空间名称以确认删除']", "秋招"), "输入错误的名字");
  const disabled = await evaluate(`(() => {
    const node = [...document.querySelectorAll("button")].find(
      (item) => (item.textContent ?? "").trim() === "永久删除",
    );
    return node !== null && node.disabled;
  })()`);
  assert(disabled, "名字不完全一致时删除按钮禁用");
  assert(
    await setInput("input[aria-label='输入工作空间名称以确认删除']", "秋招 2026"),
    "输入完整名字",
  );
  assert(await clickDialogText("永久删除"), "点永久删除");
  for (let i = 0; i < 60; i++) {
    state = await workspaceState();
    if (state.items.length === 1) break;
    await sleep(100);
  }
  assertEqual(state.items.length, 1, "删除后只剩一个工作空间");
  assert(!fs.existsSync(path.join(dataDir, "workspaces", second.id)), "目录被永久删除");

  console.log("⑧ 只剩一个时 IPC 也拒绝删除");
  const only = state.items[0];
  const rejected = await evaluate(`window.goodjob.workspace.remove(${JSON.stringify(only.id)}, ${JSON.stringify(only.name)}).then(() => "ok").catch((error) => error.message)`);
  assert(String(rejected).includes("至少保留一个工作空间"), "main 侧兜底拒绝删除最后一个");

  console.log("⑨ 删除正在跑的当前工作空间会中止它");
  // 先建第三个空间，切过去，起一个慢 run，再删它。
  state = await evaluate(`window.goodjob.workspace.create("临时空间")`);
  const temp = state.items.find((item) => item.name === "临时空间");
  await sleep(200);
  await evaluate(`window.goodjob.chat.send({
    key: "agent",
    runId: "run_p16_delete",
    messages: [{
      id: "u2", role: "user",
      parts: [{ type: "text", text: "这一轮会被删除空间中止" }],
      metadata: { sentAt: new Date().toISOString() }
    }]
  })`);
  for (let i = 0; i < 60 && model.requests.length < 2; i++) await sleep(100);
  assert((await workspaceState()).busyIds.includes(temp.id), "临时空间在跑");
  const removed = await evaluate(`window.goodjob.workspace.remove(${JSON.stringify(temp.id)}, ${JSON.stringify("临时空间")}).then(() => "ok").catch((error) => error.message)`);
  assertEqual(removed, "ok", "删除成功返回");
  state = await workspaceState();
  assert(!state.items.some((item) => item.id === temp.id), "临时空间已从索引移除");
  assert(!fs.existsSync(path.join(dataDir, "workspaces", temp.id)), "临时空间目录已删除");

  assertEqual(errors.length, 0, `无 JS 异常（实际：${errors.join(" | ") || "无"}）`);
  console.log(`\np16-workspaces-smoke(${theme}): 全部通过（${passed} 项）`);
} finally {
  try {
    client?.ws?.close();
  } catch {}
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {}
  }
  model.server.close();
  fs.closeSync(logStream);
}
process.exit(0);
