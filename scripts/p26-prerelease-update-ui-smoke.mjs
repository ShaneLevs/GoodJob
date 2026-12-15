/**
 * P26 预览版更新开关界面走查（打包实例 + CDP，light / dark 各跑一遍）。
 *
 * 为什么要打包实例：更新卡片在未打包（app.isPackaged=false）时两个开关都禁用，
 * 只有打包产物的 supported=true 才能点开「接收预览版更新」。先构建一次打包目录：
 *   pnpm build && CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --mac --dir --arm64
 * 脚本会给该打包产物的 Resources 临时写一份指向本机假更新源的 app-update.yml（跑完恢复），
 * 不访问真实 GitHub，不会真的下载更新。
 *
 * 覆盖：
 * 1. 设置 → 关于里有「接收预览版更新」开关，默认关闭，两态文案写清 Beta / 正式版；
 * 2. 打包状态下开关可点（与 autoCheck 一样在未打包时禁用由单独的 dev 断言覆盖）；
 * 3. 预置 autoCheck=false：打开预览版开关仍立刻检查一次（假更新源收到请求，
 *    状态从 idle 走到已是最新），且 autoCheck 保持 false；
 * 4. 开关状态落盘 preferences.json（打开 true、关闭 false）；
 * 5. 浅色 / 深色截图落在 .tmp/p26-prerelease-update-shots/。
 *
 * 用法：node scripts/p26-prerelease-update-ui-smoke.mjs light|dark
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
  console.error("用法：node scripts/p26-prerelease-update-ui-smoke.mjs [light|dark]");
  process.exit(2);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let passed = 0;
const assert = (cond, message) => {
  if (!cond) throw new Error(`断言失败：${message}`);
  passed += 1;
  console.log(`  ✓ ${message}`);
};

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

function packagedApp() {
  const candidates = [
    path.join(REPO, "release", "mac-arm64", "GoodJob.app"),
    path.join(REPO, "release", "mac", "GoodJob.app"),
    path.join(REPO, "release", "mac-x64", "GoodJob.app"),
  ];
  return candidates.find((dir) => fs.existsSync(path.join(dir, "Contents", "Resources"))) ?? null;
}

async function findTarget(port) {
  for (let i = 0; i < 100; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      const targets = await res.json();
      const page = targets.find((item) => item.type === "page" && item.url.includes("index.html"));
      if (page) return page;
    } catch {}
    await sleep(500);
  }
  throw new Error("没有找到应用页面 target（打包实例可能没起来）");
}

async function connect(target) {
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
    if (result.exceptionDetails !== undefined) {
      throw new Error(
        `eval failed: ${JSON.stringify(result.exceptionDetails).slice(0, 400)}\n${expression.slice(0, 200)}`,
      );
    }
    return result.result.value;
  }
  return { send, evaluate, ws };
}

const app = packagedApp();
if (app === null) {
  console.error(
    "没有找到打包产物。先运行：\n" +
      "  pnpm build && CSC_IDENTITY_AUTO_DISCOVERY=false pnpm exec electron-builder --mac --dir --arm64",
  );
  process.exit(2);
}

// ———————————————— 本机假 GitHub Releases 源（真实 GitHubProvider） ————————————————
const appVersion = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8")).version;
const stableTag = `v${appVersion}`;
const betaTag = "v0.3.11-beta.1";
const updatePort = await freePort();
const requests = [];
const sha512 = Buffer.alloc(64, 7).toString("base64");

const yml = (version) =>
  [
    `version: ${version}`,
    "files:",
    `  - url: GoodJob-${version}-mac-arm64.zip`,
    `    sha512: ${sha512}`,
    "    size: 1",
    `path: GoodJob-${version}-mac-arm64.zip`,
    `sha512: ${sha512}`,
    "releaseDate: '2026-12-15T00:00:00.000Z'",
    "",
  ].join("\n");

const atomFeed = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Release notes from GoodJob</title>
  <entry>
    <title>${betaTag}</title>
    <link rel="alternate" type="text/html" href="https://github.com/ShaneLevs/GoodJob/releases/tag/${betaTag}"/>
    <content type="html">&lt;p&gt;Beta notes&lt;/p&gt;</content>
  </entry>
  <entry>
    <title>${stableTag}</title>
    <link rel="alternate" type="text/html" href="https://github.com/ShaneLevs/GoodJob/releases/tag/${stableTag}"/>
    <content type="html">&lt;p&gt;Stable notes&lt;/p&gt;</content>
  </entry>
</feed>`;

const server = http.createServer((req, res) => {
  const pathname = (req.url ?? "").split("?")[0];
  requests.push(pathname);
  if (pathname === "/ShaneLevs/GoodJob/releases.atom") {
    res.writeHead(200, { "content-type": "application/atom+xml; charset=utf-8" });
    res.end(atomFeed);
    return;
  }
  if (pathname === "/api/v3/repos/ShaneLevs/GoodJob/releases/latest") {
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ tag_name: stableTag }));
    return;
  }
  if (pathname === `/ShaneLevs/GoodJob/releases/download/${betaTag}/latest-mac.yml`) {
    res.writeHead(200, { "content-type": "text/yaml; charset=utf-8" });
    res.end(yml("0.3.11-beta.1"));
    return;
  }
  if (pathname === `/ShaneLevs/GoodJob/releases/download/${stableTag}/latest-mac.yml`) {
    res.writeHead(200, { "content-type": "text/yaml; charset=utf-8" });
    res.end(yml(appVersion));
    return;
  }
  if (pathname.includes("/releases/download/")) {
    // 预览版包：故意拖一会儿再失败，既能观察到「正在下载 Beta」，又能让状态走到
    // error 后再验证关闭开关会重查回正式版（不真的下载/安装）。
    const timer = setTimeout(() => {
      if (!res.writableEnded) res.writeHead(404).end();
    }, 3500);
    res.on("close", () => clearTimeout(timer));
    return;
  }
  res.writeHead(404).end();
});
await new Promise((resolve) => server.listen(updatePort, "127.0.0.1", resolve));

const resources = path.join(app, "Contents", "Resources");
const appUpdateFile = path.join(resources, "app-update.yml");
const previousAppUpdate = fs.existsSync(appUpdateFile)
  ? fs.readFileSync(appUpdateFile, "utf8")
  : null;
fs.writeFileSync(
  appUpdateFile,
  `provider: github\nowner: ShaneLevs\nrepo: GoodJob\nhost: 127.0.0.1:${updatePort}\nprotocol: http\nupdaterCacheDirName: goodjob-p26-updater\n`,
);

// ———————————————— 隔离数据：旧版 preferences.json 缺 prerelease 字段，autoCheck 关 ————————————————
const home = path.join(REPO, ".tmp", `p26-prerelease-${theme}`, "home");
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, "data");
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(path.join(REPO, "logs"), { recursive: true });
fs.writeFileSync(
  path.join(dataDir, "preferences.json"),
  `${JSON.stringify(
    {
      version: 1,
      appearance: {
        themeMode: theme,
        colorTheme: "neutral",
        fontSize: 13,
        markdownPreviewDark: false,
        closeToTray: false,
      },
      updates: { autoCheck: false },
    },
    null,
    2,
  )}\n`,
  { mode: 0o600 },
);
markOnboardingDone(dataDir);

const shotsDir = path.join(REPO, ".tmp", "p26-prerelease-update-shots");
fs.mkdirSync(shotsDir, { recursive: true });

const port = await freePort();
const logFile = path.join(REPO, "logs", `p26-prerelease-${theme}.log`);
const logStream = fs.openSync(logFile, "w");
const executable = path.join(app, "Contents", "MacOS", "GoodJob");
const child = spawn(executable, [`--remote-debugging-port=${port}`], {
  cwd: REPO,
  env: {
    ...process.env,
    GOODJOB_HOME: home,
    GOODJOB_DATA_DIR: dataDir,
    GOODJOB_EGO_BROWSER: "/nonexistent",
  },
  stdio: ["ignore", logStream, logStream],
});

let client = null;
let exitCode = 0;
try {
  const target = await findTarget(port);
  client = await connect(target);
  const { send, evaluate } = client;
  await send("Runtime.enable");
  await send("Page.enable");

  for (let i = 0; i < 100; i += 1) {
    const ready = await evaluate(`document.querySelector("nav") !== null`);
    if (ready) break;
    await sleep(300);
  }
  await sleep(600);
  await evaluate(`(() => {
    document.documentElement.classList.toggle("dark", ${theme === "dark"});
    return true;
  })()`);
  await sleep(400);

  const tapScript = `(() => {
    window.__tap = (el) => {
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true }));
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, isPrimary: true }));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      el.click();
    };
    return "tap ready";
  })()`;
  await evaluate(tapScript);

  const shot = async (name) => {
    const image = await send("Page.captureScreenshot", { format: "png" });
    const file = path.join(shotsDir, `${theme}-${name}.png`);
    fs.writeFileSync(file, Buffer.from(image.data, "base64"));
    console.log(`  截图 ${path.relative(REPO, file)}`);
  };

  // 打开设置弹窗 → 关于。
  assert(
    await evaluate(`(() => {
      const button = document.querySelector('button[aria-label="设置"]');
      if (!button) return false;
      window.__tap(button);
      return true;
    })()`),
    "顶栏打开设置",
  );
  await sleep(500);
  assert(
    await evaluate(`(() => {
      const item = [...document.querySelectorAll("nav button")].find(
        (node) => (node.textContent ?? "").trim() === "关于",
      );
      if (!item) return false;
      window.__tap(item);
      return true;
    })()`),
    "设置导航进入「关于」",
  );
  await sleep(700);
  // 等 update.getState 回来并渲染卡片（状态文案从「正在读取更新状态…」变掉）。
  for (let i = 0; i < 40; i += 1) {
    const ready = await evaluate(
      `!document.body.innerText.includes("正在读取更新状态") && document.querySelector('[aria-label="接收预览版更新"]') !== null`,
    );
    if (ready) break;
    await sleep(250);
  }

  const readUi = () =>
    evaluate(`(() => {
      const switches = [...document.querySelectorAll('[role="switch"]')];
      const auto = document.querySelector('[aria-label="启动时自动检查更新"]');
      const pre = document.querySelector('[aria-label="接收预览版更新"]');
      const text = document.body.innerText;
      return {
        count: switches.length,
        autoChecked: auto?.getAttribute("aria-checked") ?? null,
        autoDisabled: auto?.hasAttribute("disabled") ?? null,
        preChecked: pre?.getAttribute("aria-checked") ?? null,
        preDisabled: pre?.hasAttribute("disabled") ?? null,
        hasTitle: text.includes("接收预览版更新"),
        hasBetaCopy: text.includes("开启后可以升级到 Beta 预览版，预览版可能不稳定；关闭时只接收正式版。"),
        upToDate: text.includes("当前已是最新版本。"),
        hasBetaRow: text.includes("v0.3.11-beta.1"),
        hasNewVersionBadge: text.includes("发现新版本"),
        updatePhaseText: (text.match(/还没有检查过更新|正在检查 GitHub Releases|当前已是最新版本|检查更新失败|正在下载 v[^（]+/g) ?? []).join(","),
      };
    })()`);
  const readState = () => evaluate(`window.goodjob.update.getState()`);

  const initial = await readUi();
  assert(initial.count === 2, `更新卡片有两个开关（实际 ${initial.count}）`);
  assert(initial.autoChecked === "false", "预置 autoCheck=false 回显为关闭");
  assert(initial.autoDisabled === false, "打包状态下 autoCheck 开关可点");
  assert(initial.preChecked === "false", "预览版开关默认关闭");
  assert(initial.preDisabled === false, "打包状态下预览版开关可点");
  assert(initial.hasTitle, "有「接收预览版更新」标题");
  assert(initial.hasBetaCopy, "文案讲清开启可升级到 Beta、关闭只接收正式版");
  assert(initial.updatePhaseText === "还没有检查过更新", "初始更新状态是 idle");
  assert(requests.length === 0, "打开设置本身不触发更新请求");
  await shot("off");

  // 打开预览版更新：即使 autoCheck=false 也立刻检查一次，真实 GitHubProvider
  // 在 allowPrerelease=true 时从 atom 里选中第一条预览版（0.3.11-beta.1）。
  assert(
    await evaluate(`(() => {
      const el = document.querySelector('[aria-label="接收预览版更新"]');
      if (!el) return false;
      window.__tap(el);
      return true;
    })()`),
    "点击预览版开关",
  );
  let betaState = null;
  let afterOn = null;
  for (let i = 0; i < 80; i += 1) {
    betaState = await readState();
    afterOn = await readUi();
    if (betaState.phase === "downloading" && betaState.latestVersion === "0.3.11-beta.1") break;
    await sleep(150);
  }
  assert(afterOn.preChecked === "true", "开关切到开启");
  assert(betaState.latestVersion === "0.3.11-beta.1", `开启后看到预览版（${betaState.latestVersion}）`);
  assert(betaState.phase === "downloading", `发现预览版后进入下载态（${betaState.phase}）`);
  assert(afterOn.hasBetaRow && afterOn.hasNewVersionBadge, "界面展示发现新版 v0.3.11-beta.1");
  assert(
    requests.includes("/ShaneLevs/GoodJob/releases.atom") &&
      requests.includes(`/ShaneLevs/GoodJob/releases/download/${betaTag}/latest-mac.yml`),
    "沿 releases.atom → 预览版 latest-mac.yml 检查",
  );
  assert(!requests.includes("/api/v3/repos/ShaneLevs/GoodJob/releases/latest"), "允许预览版时不走正式版 latest 接口");
  assert(betaState.autoCheck === false, "检查一次不改变 autoCheck");
  assert(betaState.prerelease === true, "UpdateState 回显 prerelease=true");
  await shot("on");

  const prefsAfterOn = JSON.parse(fs.readFileSync(path.join(dataDir, "preferences.json"), "utf8"));
  assert(prefsAfterOn.updates.prerelease === true, "preferences.json 落盘 prerelease=true");
  assert(prefsAfterOn.updates.autoCheck === false, "preferences.json 里的 autoCheck 仍是 false");

  // 等假下载 404 失败，状态停在带预览版号的 error；此时关掉开关应立刻重查回正式版。
  let errorState = null;
  for (let i = 0; i < 80; i += 1) {
    errorState = await readState();
    if (errorState.phase === "error") break;
    await sleep(200);
  }
  assert(errorState.phase === "error", `假下载失败后进入 error（${errorState.phase}）`);
  assert(errorState.latestVersion === "0.3.11-beta.1", "error 状态仍记得刚才的预览版号");

  const requestsBeforeOff = requests.length;
  assert(
    await evaluate(`(() => {
      const el = document.querySelector('[aria-label="接收预览版更新"]');
      if (!el) return false;
      window.__tap(el);
      return true;
    })()`),
    "再次点击预览版开关关闭",
  );
  let stableState = null;
  let afterOff = null;
  for (let i = 0; i < 80; i += 1) {
    stableState = await readState();
    afterOff = await readUi();
    if (afterOff.preChecked === "false" && stableState.phase === "up-to-date") break;
    await sleep(200);
  }
  assert(afterOff.preChecked === "false", "开关切回关闭");
  assert(stableState.prerelease === false, "UpdateState 回显 prerelease=false");
  assert(stableState.latestVersion === appVersion, `关闭后重查回正式版（${stableState.latestVersion}）`);
  assert(stableState.phase === "up-to-date", "重查后状态是已是最新");
  assert(afterOff.upToDate && !afterOff.hasBetaRow, "界面不再停留在预览版上");
  assert(
    requests.slice(requestsBeforeOff).includes("/api/v3/repos/ShaneLevs/GoodJob/releases/latest") &&
      requests.slice(requestsBeforeOff).includes(
        `/ShaneLevs/GoodJob/releases/download/${stableTag}/latest-mac.yml`,
      ),
    "关闭后按正式版 latest 接口 + latest-mac.yml 重查",
  );
  const prefsAfterOff = JSON.parse(fs.readFileSync(path.join(dataDir, "preferences.json"), "utf8"));
  assert(prefsAfterOff.updates.prerelease === false, "关闭后落盘 prerelease=false");
  assert(prefsAfterOff.updates.autoCheck === false, "autoCheck 全程保持 false");
  await shot("off-rechecked");

  // 持久化：重载界面后仍是关闭态（从 preferences.json 读回）。
  await send("Page.reload");
  await sleep(1800);
  await evaluate(`(() => {
    document.documentElement.classList.toggle("dark", ${theme === "dark"});
    return true;
  })()`);
  await evaluate(tapScript);
  await evaluate(`(() => {
    document.querySelector('button[aria-label="设置"]')?.click();
    return true;
  })()`);
  await sleep(500);
  await evaluate(`(() => {
    const item = [...document.querySelectorAll("nav button")].find(
      (node) => (node.textContent ?? "").trim() === "关于",
    );
    item?.click();
    return true;
  })()`);
  await sleep(700);
  for (let i = 0; i < 40; i += 1) {
    if (await evaluate(`document.querySelector('[aria-label="接收预览版更新"]') !== null`)) break;
    await sleep(250);
  }
  const reloaded = await readUi();
  assert(reloaded.preChecked === "false", "重载后预览版开关保持关闭（来自落盘偏好）");

  console.log(`p26-prerelease-update-ui-smoke(${theme}): 全部 ${passed} 项断言通过`);
} catch (error) {
  exitCode = 1;
  console.error(error);
} finally {
  client?.ws.close();
  child.kill("SIGTERM");
  await sleep(400);
  try {
    child.kill("SIGKILL");
  } catch {}
  server.close();
  if (previousAppUpdate === null) {
    fs.rmSync(appUpdateFile, { force: true });
  } else {
    fs.writeFileSync(appUpdateFile, previousAppUpdate);
  }
  fs.closeSync(logStream);
  fs.rmSync(home, { recursive: true, force: true });
}
process.exit(exitCode);
