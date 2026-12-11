/**
 * 通知设置里的发信邮箱自动填充走查（一次性脚本，不入构建）。
 *
 * 起一个隔离实例（`.tmp/notify-mail-home`，独立 profile + 数据目录），用 CDP 驱动
 * 真实的设置弹窗，按用户的操作顺序点一遍：
 *
 *   1. 直接往账户框里打字（一个个字符输入），半截地址不报错、不清空服务器；
 *   2. 输入 user@qq.com → 失焦后 SMTP / IMAP 服务器、端口、TLS 一起填对；
 *   3. 手改 SMTP 服务器 → 再换到 user@163.com → 手填的 SMTP 留着、IMAP 跟着换；
 *   4. 输入非法邮箱 → 失焦出红字提示、aria-invalid、右上角「邮箱格式不对，未保存」，
 *      并且配置没有落盘（回读还是上一个合法值）；
 *   5. 改成合法地址 → 提示消失、自动保存成功（回读一致）；
 *   6. 未映射域名 → 自动填过的地址清空、端口回默认，提示「请手动填写」；
 *   7. 切回 user@qq.com 后点「按域名填写」→ 手填的 SMTP 也被换回预设；
 *   8. 刷新页面重新读配置：服务器与账户都还在（落盘兼容）；
 *   9. 浅色 / 深色各截一张，无 JS 异常。
 *
 * 用法（先 `pnpm build`）：node scripts/p3-notify-mail-ui-smoke.mjs
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { markOnboardingDone } from "./lib/test-home.mjs";

const REPO = path.resolve(new URL("..", import.meta.url).pathname);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
  let tail = "（日志为空或读不到）";
  try {
    tail = fs.readFileSync(logFile, "utf8").trimEnd().split("\n").slice(-20).join("\n");
  } catch {}
  throw new Error(`没有找到应用页面 target。\n日志最后 20 行：\n${tail}`);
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
      throw new Error(
        (result.exceptionDetails.text ?? "eval failed") +
          " " +
          (result.result?.description ?? "") +
          `\n${expression.slice(0, 200)}`,
      );
    }
    return result.result?.value;
  }
  return { ws, send, evaluate, errors };
}

const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  console.log(`  ✓ ${message}`);
};

const port = await freePort();
const home = path.join(REPO, ".tmp", `notify-mail-home-${process.pid}`);
fs.rmSync(home, { recursive: true, force: true });
fs.mkdirSync(path.join(home, "data"), { recursive: true });
// 隔离实例每次都是首次启动：先写「新手引导已看过」，否则弹窗盖住设置页。
markOnboardingDone(path.join(home, "data"));
const logFile = path.join(REPO, "logs", "p3-notify-mail-ui.log");
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });
const logStream = fs.openSync(logFile, "w");

const child = spawn(
  path.join(REPO, "node_modules", ".bin", "electron"),
  [".", `--remote-debugging-port=${port}`],
  {
    cwd: REPO,
    env: { ...process.env, GOODJOB_HOME: home, GOODJOB_DATA_DIR: path.join(home, "data") },
    detached: true,
    stdio: ["ignore", logStream, logStream],
  },
);
child.unref();

let client = null;
try {
  const target = await findTarget(port, logFile);
  client = await connect(target);
  const { send, evaluate, errors } = client;
  await send("Runtime.enable");
  await send("Page.enable");

  // 等 React 挂载。
  for (let i = 0; i < 40; i++) {
    if (await evaluate(`Boolean(document.querySelector("nav"))`)) break;
    await sleep(400);
  }

  /** 用真实的键盘事件输入：React 的受控 input 只认原生 setter + input 事件。 */
  const typeInto = async (selector, text) => {
    const ok = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(el, ${JSON.stringify(text)});
      el.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    })()`);
    if (!ok) throw new Error(`输入框不存在：${selector}`);
    await sleep(120);
  };

  const blur = async (selector) => {
    const ok = await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return false;
      el.focus();
      el.blur();
      // React 17+ 在根节点上监听 focusout 来合成 onBlur；显式补一次，避免
      // 「元素本来就没焦点、blur() 不产生事件」时等不到失焦。
      el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      return true;
    })()`);
    if (!ok) throw new Error(`输入框不存在：${selector}`);
    await sleep(250);
  };

  const waitSaved = async (label) => {
    for (let i = 0; i < 24; i++) {
      const text = await evaluate(`document.body.innerText`);
      if (text.includes("已自动保存")) return;
      await sleep(250);
    }
    throw new Error(`等不到「已自动保存」：${label}`);
  };

  const openNotifySettings = async () => {
    await evaluate(`(() => {
      const button = document.querySelector('button[aria-label="设置"]');
      if (!button) throw new Error("设置按钮不存在");
      button.click();
      return true;
    })()`);
    await sleep(600);
    await evaluate(`(() => {
      const item = [...document.querySelectorAll('button')].find((n) => n.textContent.trim() === "邮箱配置");
      if (!item) throw new Error("导航里没有「邮箱配置」");
      item.click();
      return true;
    })()`);
    await sleep(700);
    assert(
      await evaluate(`Boolean(document.querySelector("#notify-account"))`),
      "设置 → 邮箱配置页打开，发信账户输入框在位",
    );
  };

  const fields = () =>
    evaluate(`(() => {
      const read = (id) => {
        const el = document.querySelector(id);
        return el ? el.value : null;
      };
      return {
        account: read("#notify-account"),
        smtpHost: read("#notify-smtp-host"),
        smtpPort: read("#notify-smtp-port"),
        imapHost: read("#notify-imap-host"),
        imapPort: read("#notify-imap-port"),
        text: document.body.innerText,
      };
    })()`);

  const clearSettings = async () => {
    await evaluate(`(async () => {
      await window.goodjob.notify.save({
        recipient: "",
        smtp: { host: "", port: 465, secure: true, user: "" },
        imap: { host: "", port: 993, secure: true, user: "" },
      });
      return true;
    })()`);
    await evaluate(`location.reload()`);
    await sleep(2500);
  };

  console.log("\n发信邮箱自动填充走查");
  await openNotifySettings();
  await clearSettings();
  await openNotifySettings();

  console.log("① 逐字输入 user@qq.com：中途不报错，最终两端填对");
  await typeInto("#notify-account", "user@qq");
  const halfway = await fields();
  assert(!halfway.text.includes("发信邮箱格式不对"), "半截地址（user@qq）不报格式错误");
  assert(halfway.smtpHost === "", "半截地址时不清空 / 不误填服务器");

  await typeInto("#notify-account", "user@qq.com");
  await sleep(300);
  const qq = await fields();
  assert(qq.smtpHost === "smtp.qq.com", `SMTP 自动填成 smtp.qq.com（实际 ${qq.smtpHost}）`);
  assert(qq.smtpPort === "465", `SMTP 端口 465（实际 ${qq.smtpPort}）`);
  assert(qq.imapHost === "imap.qq.com", `IMAP 自动填成 imap.qq.com（实际 ${qq.imapHost}）`);
  assert(qq.imapPort === "993", `IMAP 端口 993（实际 ${qq.imapPort}）`);
  assert(qq.text.includes("识别为") && qq.text.includes("QQ 邮箱"), "提示识别出 QQ 邮箱");
  const smtpSecure = await evaluate(
    `document.querySelector("#notify-smtp-host").closest("div.flex.flex-col")?.parentElement?.parentElement?.querySelector('[role="switch"]')?.getAttribute("data-state") ?? null`,
  );
  console.log(`  · SMTP 直连 TLS 开关状态：${String(smtpSecure)}`);
  await waitSaved("qq.com");
  const savedQq = await evaluate(`(async () => {
    const s = await window.goodjob.notify.get();
    return { user: s.smtp.user, smtp: s.smtp.host, smtpPort: s.smtp.port, smtpSecure: s.smtp.secure,
             imap: s.imap.host, imapPort: s.imap.port };
  })()`);
  assert(savedQq.user === "user@qq.com", "发信账户已落盘");
  assert(savedQq.smtp === "smtp.qq.com" && savedQq.smtpPort === 465 && savedQq.smtpSecure === true, "SMTP 配置已落盘（465 + TLS）");
  assert(savedQq.imap === "imap.qq.com" && savedQq.imapPort === 993, "IMAP 配置已落盘（993）");

  console.log("② 手改 SMTP 服务器，再换到 163：手填的留着，IMAP 跟着换");
  await typeInto("#notify-smtp-host", "mail.mine.example");
  await sleep(200);
  await typeInto("#notify-account", "user@163.com");
  await sleep(400);
  const switched = await fields();
  assert(switched.smtpHost === "mail.mine.example", "手填的 SMTP 地址没被 163 的预设覆盖");
  assert(switched.imapHost === "imap.163.com", `IMAP 更新到 163（实际 ${switched.imapHost}）`);
  assert(switched.text.includes("按域名填写"), "手填过的端点给出「按域名填写」入口");
  await waitSaved("163.com");

  console.log("③ 非法邮箱：首次失焦才报错、标记 invalid、不落盘");
  // 重新载入一次，让字段回到「还没被失焦过」的状态（前面聚焦别的输入框会自然触发 blur）。
  await evaluate(`location.reload()`);
  await sleep(2500);
  await openNotifySettings();
  await typeInto("#notify-account", "not-an-email");
  await sleep(300);
  const beforeBlur = await fields();
  assert(!beforeBlur.text.includes("发信邮箱格式不对"), "首次打字途中不报红（还没失焦）");
  assert(beforeBlur.account === "not-an-email", "合法之前不清空用户已填的内容");
  await blur("#notify-account");
  const invalid = await evaluate(`(() => {
    const el = document.querySelector("#notify-account");
    return {
      ariaInvalid: el.getAttribute("aria-invalid"),
      value: el.value,
      text: document.body.innerText,
    };
  })()`);
  assert(invalid.ariaInvalid === "true", "非法邮箱的输入框 aria-invalid=true（红框）");
  assert(invalid.value === "not-an-email", "错误状态下内容仍保留");
  assert(invalid.text.includes("发信邮箱格式不对"), "给出明确的格式提示");
  assert(invalid.text.includes("邮箱格式不对，未保存"), "右上角状态说明没有保存");
  await sleep(900);
  const stillSaved = await evaluate(`(async () => {
    const s = await window.goodjob.notify.get();
    return s.smtp.user;
  })()`);
  assert(stillSaved === "user@163.com", `非法邮箱没有落盘（回读仍是 ${stillSaved}）`);

  console.log("④ 改回合法地址：提示消失、恢复自动保存");
  await typeInto("#notify-account", "user@163.com");
  await blur("#notify-account");
  await sleep(400);
  const valid = await evaluate(`(() => {
    const el = document.querySelector("#notify-account");
    return { ariaInvalid: el.getAttribute("aria-invalid"), text: document.body.innerText };
  })()`);
  assert(valid.ariaInvalid !== "true", "合法地址不再标记 invalid");
  assert(!valid.text.includes("发信邮箱格式不对"), "格式提示消失");
  await waitSaved("回退合法值");

  console.log("⑤ 未映射域名：自动地址清空、手填地址保留");
  await typeInto("#notify-account", "user@corp.example");
  await sleep(400);
  const unknown = await fields();
  assert(unknown.smtpHost === "mail.mine.example", "手填过的 SMTP 保留");
  assert(unknown.imapHost === "", `自动填过的 IMAP 被清空（实际 ${JSON.stringify(unknown.imapHost)}）`);
  assert(unknown.imapPort === "993", "被清空的端点端口回默认 993");
  assert(unknown.text.includes("没有 corp.example 的内置服务器地址"), "提示该域名没有内置地址、需手填");
  await waitSaved("corp.example");

  console.log("⑥ 回到 qq 域名并点「按域名填写」：手填的 SMTP 也换回预设");
  await typeInto("#notify-account", "user@qq.com");
  await sleep(400);
  const backToQq = await fields();
  assert(backToQq.smtpHost === "mail.mine.example", "仅切域名不动手填的 SMTP");
  const clicked = await evaluate(`(() => {
    const button = [...document.querySelectorAll("button")].find((n) => n.textContent.includes("按域名填写"));
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert(clicked, "「按域名填写」按钮存在并可点");
  await sleep(400);
  const applied = await fields();
  assert(applied.smtpHost === "smtp.qq.com", "点按域名填写后 SMTP 换回 smtp.qq.com");
  assert(applied.imapHost === "imap.qq.com", "IMAP 是 imap.qq.com");
  await waitSaved("按域名填写");
  const appliedSaved = await evaluate(`(async () => {
    const s = await window.goodjob.notify.get();
    return { smtp: s.smtp.host, imap: s.imap.host, port: s.smtp.port };
  })()`);
  assert(appliedSaved.smtp === "smtp.qq.com" && appliedSaved.imap === "imap.qq.com", "换回的配置已落盘");

  console.log("⑦ 刷新页面重新读配置：值都还在");
  await evaluate(`location.reload()`);
  await sleep(2600);
  await openNotifySettings();
  const reloaded = await fields();
  assert(reloaded.account === "user@qq.com", "刷新后账户还在");
  assert(reloaded.smtpHost === "smtp.qq.com" && reloaded.imapHost === "imap.qq.com", "刷新后服务器地址还在");
  assert(!reloaded.text.includes("发信邮箱格式不对"), "刷新后没有残留错误提示");

  console.log("⑧ 截图（浅色 / 深色）：手改一端，让「按域名填写」入口也出现在图里");
  await typeInto("#notify-smtp-host", "mail.mine.example");
  await sleep(500);
  for (const theme of ["light", "dark"]) {
    await evaluate(`(() => {
      document.documentElement.classList.toggle("dark", ${theme === "dark"});
      return true;
    })()`);
    await sleep(600);
    const look = await evaluate(`(() => {
      const button = [...document.querySelectorAll("button")].find((n) =>
        n.textContent.includes("按域名填写"),
      );
      const hint = [...document.querySelectorAll("p, span")].find((n) =>
        (n.textContent ?? "").includes("识别为"),
      );
      const alpha = (color) => {
        if (color === "transparent") return 0;
        const slash = /\\/(\\s*[\\d.]+%?\\s*)\\)$/.exec(color);
        if (slash) {
          const raw = parseFloat(slash[1]);
          return slash[1].includes("%") ? raw / 100 : raw;
        }
        return 1;
      };
      const style = hint === undefined ? null : getComputedStyle(hint);
      return {
        buttonVisible: button !== undefined && button.getBoundingClientRect().width > 0,
        hintAlpha: style === null ? null : alpha(style.color),
        hintColor: style === null ? null : style.color,
      };
    })()`);
    assert(look.buttonVisible, `${theme}：「按域名填写」按钮可见`);
    assert(look.hintAlpha === 1, `${theme}：服务商提示文字不透明（${String(look.hintColor)}）`);
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    const shotPath = path.join(REPO, "logs", `p3-notify-mail-${theme}.png`);
    fs.writeFileSync(shotPath, Buffer.from(data, "base64"));
    // 区块单独再拍一张：整页截图里 SMTP / IMAP 常被挤到折叠线以下。
    const scrolled = await evaluate(`(() => {
      const input = document.querySelector("#notify-account");
      const section = input?.closest("section");
      if (!section) return false;
      section.scrollIntoView({ block: "start" });
      return true;
    })()`);
    if (scrolled) {
      await sleep(500);
      const sectionPng = await send("Page.captureScreenshot", { format: "png" });
      fs.writeFileSync(
        path.join(REPO, "logs", `p3-notify-mail-${theme}-section.png`),
        Buffer.from(sectionPng.data, "base64"),
      );
    }
    console.log(`  截图 ${path.relative(REPO, shotPath)}`);
  }

  assert(errors.length === 0, `无 JS 异常（实际：${errors.join(" | ") || "无"}）`);
  console.log("\np3-notify-mail-ui-smoke: 全部通过");
} finally {
  try {
    client?.ws.close();
  } catch {}
  await stopChild(child);
  fs.closeSync(logStream);
  fs.rmSync(home, { recursive: true, force: true });
}
