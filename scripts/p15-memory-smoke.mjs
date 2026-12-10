#!/usr/bin/env node
/**
 * P15 记忆系统走查（一次性脚本，不入构建）。
 *
 * 覆盖 Memory/ 这条链路里可以客观断言的部分：
 * 1. 启动时把旧版 <workspace>/memory.md 迁成 Memory/Memory.md（旧文件留档 .migrated）；
 * 2. 右栏「+」能开「记忆」页签，列出长期记忆与已有工作日志的日期；
 * 3. 点日志日期能读到那一天的文件内容；
 * 4. 改长期记忆 → 点「保存」→ 磁盘上的 Memory/Memory.md 同步变了；
 * 5. 没有可用模型时点「生成日志」如实报错，不伪造日志；
 * 6. 浅色 / 深色各截一张图（.tmp/p15-memory-light.png / -dark.png）。
 *
 * 用法：pnpm build && node scripts/p15-memory-smoke.mjs
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const REPO = path.resolve(new URL('..', import.meta.url).pathname);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let passed = 0;
const assert = (cond, message) => {
  if (!cond) throw new Error('断言失败：' + message);
  passed += 1;
  console.log('  ✓ ' + message);
};

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

async function findTarget(port) {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch('http://127.0.0.1:' + port + '/json/list');
      const targets = await res.json();
      const page = targets.find((item) => item.type === 'page' && item.url.includes('index.html'));
      if (page) return page;
    } catch {}
    await sleep(500);
  }
  throw new Error('没有找到应用页面 target（Electron 可能没起来）');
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
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails?.exception?.description ?? 'unknown exception');
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push(msg.params.args.map((arg) => arg.value ?? arg.description ?? '').join(' '));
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
        msg.error ? reject(new Error(method + ': ' + msg.error.message)) : resolve(msg.result),
      );
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails !== undefined) {
      throw new Error('eval failed: ' + JSON.stringify(result.exceptionDetails).slice(0, 300));
    }
    return result.result.value;
  }
  return { send, evaluate, errors, ws };
}

// ———————————————— 隔离数据目录 ————————————————

const home = path.join(REPO, '.tmp', 'p15-memory');
fs.rmSync(home, { recursive: true, force: true });
const dataDir = path.join(home, 'data');
const workspaceId = 'ws_0a1b2c3d4e5f';
const workspaceDir = path.join(dataDir, 'workspaces', workspaceId);
fs.mkdirSync(path.join(workspaceDir, 'conversations'), { recursive: true });
fs.mkdirSync(path.join(REPO, 'logs'), { recursive: true });

fs.writeFileSync(
  path.join(dataDir, 'workspaces.json'),
  JSON.stringify(
    {
      version: 1,
      currentId: workspaceId,
      items: [{ id: workspaceId, name: '记忆走查', createdAt: new Date().toISOString() }],
    },
    null,
    2,
  ) + '\n',
);

// 关掉新手引导弹窗 + 显式浅色主题：否则截图被引导遮罩挡住、主题也跟着系统走。
fs.writeFileSync(
  path.join(dataDir, 'preferences.json'),
  JSON.stringify(
    {
      version: 1,
      appearance: { themeMode: 'light' },
      onboarding: { version: 1, completed: true, completedAt: new Date().toISOString() },
    },
    null,
    2,
  ) + '\n',
);

// 旧版记忆：验证启动时迁移进 Memory/Memory.md。
const LEGACY_MEMORY = '# 旧记忆\n\n- 不喜欢外包岗\n- 称呼用「你」\n';
fs.writeFileSync(path.join(workspaceDir, 'memory.md'), LEGACY_MEMORY);

// 一天的工作日志（日期取本地今天，与界面上的 chip 对得上）。
const now = new Date();
const pad = (value) => String(value).padStart(2, '0');
const today = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
const worklogDir = path.join(workspaceDir, 'Memory', 'worklog');
fs.mkdirSync(worklogDir, { recursive: true });
const worklogFile = path.join(worklogDir, today + '.md');
fs.writeFileSync(worklogFile, '# 工作日志 ' + today + '\n\n## 今天做了什么\n\n- 建了 3 个岗位，投了 1 家。\n');

const port = await freePort();
const logStream = fs.openSync(path.join(REPO, 'logs', 'p15-memory.log'), 'w');
const child = spawn(
  path.join(REPO, 'node_modules', '.bin', 'electron'),
  ['.', '--remote-debugging-port=' + port],
  {
    cwd: REPO,
    env: {
      ...process.env,
      GOODJOB_HOME: home,
      GOODJOB_DATA_DIR: dataDir,
      GOODJOB_EGO_BROWSER: '/nonexistent',
    },
    detached: true,
    stdio: ['ignore', logStream, logStream],
  },
);
child.unref();

const TAP_SETUP = '(() => {' +
  'window.__tap = (el) => {' +
    'el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, isPrimary: true }));' +
    'el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));' +
    'el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, isPrimary: true }));' +
    'el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));' +
    'el.click();' +
  '};' +
  'return "tap ready";' +
'})()';

/** 「记忆」是左栏模块页：读整页文本（模块页占满内容区，没有右栏 section）。 */
const PAGE_TEXT = '(() => document.body.innerText)()';

const EDITOR_TEXT = '(() => {' +
  'const editor = document.querySelector(".cm-content");' +
  'return editor === null ? "" : editor.innerText;' +
'})()';

const TAP_BY_TEXT = (text) => '(() => {' +
  'const node = [...document.querySelectorAll("button, [role=menuitem]")].find(' +
    '(item) => (item.textContent || "").trim().startsWith(' + JSON.stringify(text) + '));' +
  'if (!node) return "missing";' +
  'window.__tap(node);' +
  'return "ok";' +
'})()';

let client = null;
try {
  const target = await findTarget(port);
  client = await connect(target);
  const { evaluate, send, errors } = client;

  for (let i = 0; i < 40; i++) {
    if (await evaluate('document.querySelector(\'section[aria-label="数据面板"]\') !== null')) break;
    await sleep(500);
  }
  await evaluate(TAP_SETUP);

  console.log('P15 记忆系统走查');

  // ① 旧记忆迁移
  console.log('① 旧 memory.md 迁移');
  const memoryFile = path.join(workspaceDir, 'Memory', 'Memory.md');
  assert(fs.existsSync(memoryFile), 'Memory/Memory.md 已生成');
  assert(fs.readFileSync(memoryFile, 'utf8').includes('不喜欢外包岗'), '旧记忆内容搬进了 Memory/Memory.md');
  assert(fs.existsSync(path.join(workspaceDir, 'memory.md.migrated')), '旧 memory.md 留档为 memory.md.migrated');
  assert(!fs.existsSync(path.join(workspaceDir, 'memory.md')), '旧位置不再有 memory.md');

  // ② 从左栏进入「记忆」页（和求职偏好同级，不是右栏页签）
  console.log('② 左栏「记忆」模块');
  assert((await evaluate(TAP_BY_TEXT('记忆'))) === 'ok', '左栏有「记忆」入口');
  await sleep(1000);

  const rightDockGone = await evaluate(
    'document.querySelector(\'section[aria-label="数据面板"]\') === null',
  );
  assert(rightDockGone, '记忆是独立模块页，右栏不渲染');

  const panelText = await evaluate(PAGE_TEXT);
  assert(panelText.includes('长期记忆'), '左列列出「长期记忆」');
  assert(panelText.includes(today), '页签条列出今天的工作日志日期');
  assert(panelText.includes('只在你说「记住…」时写入'), '记忆页说明写入规则');
  assert((await evaluate(EDITOR_TEXT)).includes('不喜欢外包岗'), '编辑器里是迁移后的记忆正文');

  await evaluate('(() => { document.documentElement.classList.remove("dark"); return true; })()');
  await sleep(400);
  fs.writeFileSync(
    path.join(REPO, '.tmp', 'p15-memory-light.png'),
    Buffer.from((await send('Page.captureScreenshot', {})).data, 'base64'),
  );

  // ③ 按日期读工作日志
  console.log('③ 按日期读工作日志');
  assert((await evaluate(TAP_BY_TEXT(today))) === 'ok', '点击日志日期 chip');
  await sleep(1000);
  assert((await evaluate(EDITOR_TEXT)).includes('建了 3 个岗位'), '编辑器载入了这一天的工作日志');

  // 日志页的预览模式（Markdown 渲染成文档纸面）。
  assert((await evaluate(TAP_BY_TEXT('预览'))) === 'ok', '切到日志预览');
  await sleep(900);
  const previewText = await evaluate(PAGE_TEXT);
  assert(previewText.includes('建了 3 个岗位'), '预览渲染出日志正文');
  fs.writeFileSync(
    path.join(REPO, '.tmp', 'p15-worklog-preview.png'),
    Buffer.from((await send('Page.captureScreenshot', {})).data, 'base64'),
  );
  assert((await evaluate(TAP_BY_TEXT('编辑'))) === 'ok', '切回日志编辑');

  // ④ 改并保存长期记忆
  console.log('④ 编辑并保存长期记忆');
  assert((await evaluate(TAP_BY_TEXT('长期记忆'))) === 'ok', '切回长期记忆');
  await sleep(900);
  // 走真实的键盘输入：聚焦编辑器 → 全选 → 插入文本（不依赖 CodeMirror 的内部句柄）。
  const focused = await evaluate('(() => {' +
    'const content = document.querySelector(".cm-content");' +
    'if (!content) return "no editor";' +
    'content.focus();' +
    'return "ok";' +
  '})()');
  assert(focused === 'ok', '聚焦记忆编辑器');
  await sleep(300);
  // CodeMirror 6 监听 contenteditable 上的 paste：用带 clipboardData 的事件走真实输入路径。
  const pasted = await evaluate('(() => {' +
    'const content = document.querySelector(".cm-content");' +
    'if (!content) return "no editor";' +
    'const data = new DataTransfer();' +
    'data.setData("text/plain", "- 期望城市：上海\\n");' +
    'content.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));' +
    'return "ok";' +
  '})()');
  assert(pasted === 'ok', '向编辑器粘贴文本');
  await sleep(700);
  assert((await evaluate(EDITOR_TEXT)).includes('期望城市：上海'), '编辑器接受输入');
  assert((await evaluate(TAP_BY_TEXT('保存'))) === 'ok', '「保存」可点击');
  await sleep(1400);
  assert(fs.readFileSync(memoryFile, 'utf8').includes('期望城市：上海'), 'Memory/Memory.md 落盘了新内容');

  // ④-b 切回本页会重读（Agent 可能刚在对话里写了 Memory.md）
  console.log('④-b 切走再切回会重读');
  await evaluate('window.goodjob.memory.save("# 旧记忆\\n\\n- Agent 刚写的一条\\n")');
  await sleep(400);
  assert((await evaluate(TAP_BY_TEXT('GoodJob'))) === 'ok', '切到 GoodJob');
  await sleep(700);
  assert((await evaluate(TAP_BY_TEXT('记忆'))) === 'ok', '切回记忆页');
  await sleep(1200);
  assert((await evaluate(EDITOR_TEXT)).includes('Agent 刚写的一条'), '切回后读到了新写入的记忆');

  // ⑤ 没有模型时不伪造日志
  console.log('⑤ 无模型时生成日志如实报错');
  await evaluate(TAP_BY_TEXT('生成日志'));
  let notice = '';
  for (let i = 0; i < 40; i++) {
    notice = await evaluate(PAGE_TEXT);
    if (notice.includes('模型') || notice.includes('供应商')) break;
    await sleep(300);
  }
  assert(notice.includes('模型') || notice.includes('供应商'), '给出的错误提示指向模型配置');
  assert(fs.readFileSync(worklogFile, 'utf8').includes('建了 3 个岗位'), '没有覆盖/伪造已有日志');

  // ⑥ 深色截图
  console.log('⑥ 深色截图');
  await evaluate('(() => { document.documentElement.classList.add("dark"); return true; })()');
  await sleep(800);
  fs.writeFileSync(
    path.join(REPO, '.tmp', 'p15-memory-dark.png'),
    Buffer.from((await send('Page.captureScreenshot', {})).data, 'base64'),
  );

  const real = errors.filter((line) => !line.includes('ERR_FILE_NOT_FOUND'));
  assert(real.length === 0, '无 JS 异常（实际：' + (real.join(' | ') || '无') + '）');

  console.log('');
  console.log('p15-memory-smoke: 全部通过（' + passed + ' 项）');
} finally {
  try {
    client?.ws.close();
  } catch {}
  try {
    process.kill(-child.pid, 'SIGTERM');
  } catch {}
  await sleep(1200);
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {}
  fs.closeSync(logStream);
  fs.rmSync(home, { recursive: true, force: true });
}
