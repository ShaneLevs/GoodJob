/**
 * P40 提词器冒烟（纯 Node + jiti，不启动 Electron、不联网、不录真实音频）：
 * 快捷键归一化 / 展示 / 按键录制、问题切分（停顿、多句、增量）、语料库本地检索、
 * LiveAssistService 状态机（热键开关 / helper PCM → ASR / 检索 / 备选 / 停止 / 释放），
 * 以及真实 helper 二进制的启停契约（存在且可执行时）。
 *
 * 运行：node scripts/p40-live-assist-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const {
  normalizeLiveAssistShortcut,
  formatLiveAssistShortcut,
  sameLiveAssistShortcut,
  shortcutFromKeyEvent,
} = await jiti.import("../src/shared/live-assist.ts");
const { QuestionTracker, looksLikeQuestion } = await jiti.import(
  "../src/main/services/live-assist/question.ts",
);
const { searchCorpus, tokenize } = await jiti.import("../src/main/services/live-assist/matcher.ts");
const { LiveAssistService } = await jiti.import("../src/main/services/live-assist/index.ts");
const { spawnAudioHelper } = await jiti.import("../src/main/services/live-assist/helper.ts");

// 悬浮窗类要单独一套 electron 桩（BrowserWindow / screen / security 用的 session / shell）。
const overlayJiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p40-overlay-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
  },
});
const { LiveAssistOverlay } = await overlayJiti.import("../src/main/app/overlay.ts");
const overlayStub = await overlayJiti.import(path.join(here, "p40-overlay-stub.mjs"));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let checks = 0;
async function check(name, fn) {
  await fn();
  checks += 1;
  console.log(`  ✓ ${name}`);
}

console.log("提词器冒烟");

await check("快捷键归一化 / 展示 / 按键录制", () => {
  assert.equal(normalizeLiveAssistShortcut("Option+Space"), "Alt+Space");
  assert.equal(normalizeLiveAssistShortcut("option + space"), "Alt+Space");
  assert.equal(normalizeLiveAssistShortcut("Meta+Shift+k"), "Command+Shift+K");
  assert.equal(normalizeLiveAssistShortcut("CmdOrCtrl+Option+2"), "CommandOrControl+Alt+2");
  assert.equal(normalizeLiveAssistShortcut("F13"), "F13");
  assert.equal(normalizeLiveAssistShortcut("Space"), null, "裸空格不允许");
  assert.equal(normalizeLiveAssistShortcut("K"), null, "裸字母不允许");
  assert.equal(normalizeLiveAssistShortcut(""), null);
  assert.equal(formatLiveAssistShortcut("Alt+Space", "darwin"), "⌥Space");
  assert.equal(
    sameLiveAssistShortcut("CommandOrControl+K", "Command+K", "darwin"),
    true,
    "macOS 上 CommandOrControl 就是 Command",
  );
  assert.equal(
    sameLiveAssistShortcut("CommandOrControl+K", "Command+K", "win32"),
    false,
    "Windows 上 CommandOrControl 是 Ctrl",
  );
  assert.equal(sameLiveAssistShortcut("CommandOrControl+K", "Control+K", "win32"), true);
  assert.equal(sameLiveAssistShortcut("Alt+Space", "Alt+Shift+Space", "darwin"), false);
  assert.equal(formatLiveAssistShortcut("CommandOrControl+Shift+K", "darwin"), "⌘⇧K");
  assert.equal(formatLiveAssistShortcut("CommandOrControl+Shift+K", "win32"), "Ctrl+Shift+K");
  assert.equal(
    shortcutFromKeyEvent(
      { key: " ", code: "Space", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false },
      "darwin",
    ),
    "CommandOrControl+Space",
  );
  assert.equal(
    shortcutFromKeyEvent(
      { key: " ", code: "Space", metaKey: false, ctrlKey: false, altKey: false, shiftKey: false },
      "darwin",
    ),
    null,
  );
  assert.equal(
    shortcutFromKeyEvent(
      { key: "k", code: "KeyK", metaKey: true, ctrlKey: false, altKey: true, shiftKey: false },
      "darwin",
    ),
    "CommandOrControl+Alt+K",
  );
});

await check("问题切分：停顿后吐问句、增量拼接、闲聊丢弃", () => {
  assert.equal(looksLikeQuestion("请先做一个自我介绍。"), true);
  assert.equal(looksLikeQuestion("你在项目里负责哪部分？"), true);
  assert.equal(looksLikeQuestion("好的，那我们开始吧。"), false);
  assert.equal(looksLikeQuestion("嗯。"), false);

  const tracker = new QuestionTracker();
  tracker.observe("请先", "", 0);
  tracker.observe("请先做一个自我介绍。", "", 100);
  assert.equal(tracker.poll(500), null, "还没静默够 700ms");
  assert.equal(tracker.poll(900), "请先做一个自我介绍。");

  // 闲聊攒着，长时间静默后丢弃；随后的问题照常弹出。
  tracker.observe("我们公司主要是做电商的。", "", 1000);
  assert.equal(tracker.poll(1800), null);
  assert.equal(tracker.poll(3400), null);
  tracker.observe("我们公司主要是做电商的。你了解我们公司吗？", "", 3500);
  assert.equal(tracker.poll(4300), "你了解我们公司吗？");

  // 累计文本中途被重置也按新文本重新攒。
  tracker.observe("请说说你的职业规划。", "", 5000);
  assert.equal(tracker.poll(5800), "请说说你的职业规划。");
});

await check("语料库检索：中文 bigram BM25 + 整题加权 + 标签", () => {
  const now = new Date().toISOString();
  const item = (id, question, answer, tags = []) => ({
    id,
    question,
    answer,
    tags,
    source: "manual",
    sourceInterviewId: null,
    sourceJobId: null,
    suggestion: null,
    createdAt: now,
    updatedAt: now,
  });
  const items = [
    item("ci_project", "介绍一个你最有成就感的项目", "我做过一个推荐系统重构项目，提升了点击率 12%。", ["项目"]),
    item("ci_plan", "你的职业规划是什么？", "未来三年深耕后端工程化与稳定性建设。", ["职业规划"]),
    item("ci_weakness", "你最大的缺点是什么？", "有时过于关注细节，现在用优先级清单来平衡。", ["性格"]),
    item("ci_company", "为什么想加入我们公司？", "我关注贵公司的产品与技术方向。", ["动机"]),
  ];
  assert.ok(tokenize("介绍项目 k8s 优化").includes("项目"));
  const project = searchCorpus(items, "请介绍一下你最有成就感的项目", 3);
  assert.equal(project[0].itemId, "ci_project");
  const plan = searchCorpus(items, "未来几年的职业规划", 3);
  assert.equal(plan[0].itemId, "ci_plan");
  const company = searchCorpus(items, "为什么选择我们公司", 3);
  assert.equal(company[0].itemId, "ci_company");
  assert.equal(company[0].answer, "我关注贵公司的产品与技术方向。");
  const none = searchCorpus(items, "今天午餐吃什么", 3);
  assert.equal(none.length, 0);
  const limited = searchCorpus(items, "项目 职业规划 缺点", 2);
  assert.equal(limited.length, 2);
});

await check("提词器总开关：默认关闭 → 不注册 / 不启动 / 不开悬浮窗，手动打开后才生效", async () => {
  const preferences = {
    liveAssist: { enabled: false, shortcut: "Alt+Space", overlayShortcut: "Alt+Shift+Space" },
    saveLiveAssist(patch) {
      this.liveAssist = { ...this.liveAssist, ...patch };
      return this.liveAssist;
    },
  };
  const registered = new Map();
  const calls = { show: 0, hide: 0 };
  const service = new LiveAssistService({
    preferences,
    voiceSettings: { resolveAsr: async () => null },
    voice: { getState: () => ({ phase: "idle" }), dispose: () => undefined },
    corpus: () => ({ list: () => [] }),
    workDir: () => "/tmp",
    helperPath: "/nonexistent/system-audio-tap",
    emit: () => undefined,
    showOverlay: () => (calls.show += 1),
    hideOverlay: () => (calls.hide += 1),
    registerShortcut: (accelerator) => {
      registered.set(accelerator, true);
      return true;
    },
    unregisterShortcut: (accelerator) => {
      registered.delete(accelerator);
    },
  });
  const init = service.init();
  assert.equal(init.enabled, false, "默认关闭");
  assert.equal(init.shortcutActive, false);
  assert.equal(init.overlayShortcutActive, false);
  assert.equal(init.running, false);
  assert.equal(registered.size, 0, "关闭时不注册全局快捷键");
  service.showOverlay();
  assert.equal(calls.show, 0, "关闭时不打开悬浮窗");
  const blocked = await service.start();
  assert.equal(blocked.phase, "idle");
  assert.match(blocked.error ?? "", /还没开启/);

  const enabled = service.setEnabled(true);
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.shortcutActive, true);
  assert.equal(enabled.overlayShortcutActive, true);
  assert.ok(registered.has("Alt+Space"), "录音快捷键");
  assert.ok(registered.has("Alt+Shift+Space"), "窗口显隐快捷键");
  assert.equal(preferences.liveAssist.enabled, true);
  service.showOverlay();
  assert.equal(calls.show, 1);
  assert.equal(service.getState().overlayVisible, true);
  assert.equal(service.getState().running, true, "悬浮窗可见即运行态");

  // 显隐快捷键：隐藏窗口不结束运行
  service.toggleOverlay();
  assert.equal(calls.hide, 1, "隐藏窗口");
  assert.equal(service.getState().overlayVisible, false);
  assert.equal(service.getState().running, false, "没有录音且窗口隐藏 → 非运行态");
  service.toggleOverlay();
  assert.equal(calls.show, 2, "再次显示");
  assert.equal(service.getState().overlayVisible, true);

  // 手动停止运行态：隐藏窗口
  const stopped = service.stopRunning();
  assert.equal(stopped.running, false);
  assert.equal(stopped.overlayVisible, false);
  assert.equal(calls.hide, 2);

  const disabled = service.setEnabled(false);
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.shortcutActive, false);
  assert.equal(disabled.overlayShortcutActive, false);
  assert.equal(registered.size, 0, "关闭后注销两个快捷键");
  assert.equal(calls.hide, 3, "关闭后隐藏悬浮窗");
  assert.equal(preferences.liveAssist.enabled, false);
  service.dispose();
});

await check("LiveAssistService：热键开关 → 采集 → 识别 → 匹配 → 备选 → 停止", async () => {
  const saved = [];
  const preferences = {
    liveAssist: { enabled: true, shortcut: "Alt+Space", overlayShortcut: "Alt+Shift+Space" },
    saveLiveAssist(patch) {
      this.liveAssist = { ...this.liveAssist, ...patch };
      saved.push(patch);
      return this.liveAssist;
    },
  };
  const registered = new Map();
  const calls = { asrStart: 0, asrStop: 0, asrAbort: 0, helperStart: 0, helperStop: 0, helperKill: 0, overlayShow: 0, overlayHide: 0, resize: null };
  const appended = [];
  let asrCallbacks = null;
  let helperHandlers = null;
  const emitted = [];
  const now = new Date().toISOString();
  const corpus = {
    list: () => [
      {
        id: "ci_project",
        question: "介绍一个你最有成就感的项目",
        answer: "我做过一个推荐系统重构项目。",
        tags: ["项目"],
        source: "manual",
        sourceInterviewId: null,
        sourceJobId: null,
        suggestion: null,
        createdAt: now,
        updatedAt: now,
      },
    ],
  };
  const service = new LiveAssistService({
    preferences,
    voiceSettings: {
      resolveAsr: async () => ({
        provider: "volcengine",
        endpoint: "",
        model: "asr-test",
        voice: "",
        speed: 1,
        apiKey: "k",
      }),
    },
    voice: { getState: () => ({ phase: "idle" }), dispose: () => undefined },
    corpus: () => corpus,
    workDir: () => "/tmp",
    helperPath: "/nonexistent/system-audio-tap",
    emit: (state) => emitted.push(state),
    showOverlay: () => (calls.overlayShow += 1),
    hideOverlay: () => (calls.overlayHide += 1),
    resizeOverlay: (width, height) => (calls.resize = { width, height }),
    registerShortcut: (accelerator) => {
      if (registered.has(accelerator)) return false;
      registered.set(accelerator, true);
      return true;
    },
    unregisterShortcut: (accelerator) => {
      registered.delete(accelerator);
    },
    createAsr: (_target, callbacks) => {
      asrCallbacks = callbacks;
      return {
        start: async () => {
          calls.asrStart += 1;
        },
        append: (pcm) => appended.push(pcm.byteLength),
        stop: async () => {
          calls.asrStop += 1;
        },
        abort: () => {
          calls.asrAbort += 1;
        },
      };
    },
    createHelper: (handlers) => {
      helperHandlers = handlers;
      return {
        start: async () => {
          calls.helperStart += 1;
        },
        stop: async () => {
          calls.helperStop += 1;
        },
        kill: () => {
          calls.helperKill += 1;
        },
      };
    },
  });

  const init = service.init();
  assert.equal(init.shortcut, "Alt+Space");
  assert.equal(init.shortcutActive, true);
  assert.equal(init.overlayShortcut, "Alt+Shift+Space");
  assert.equal(init.overlayShortcutActive, true);
  assert.ok(registered.has("Alt+Space"));
  assert.ok(registered.has("Alt+Shift+Space"));

  const renamed = service.saveShortcut("Meta+Shift+K");
  assert.equal(renamed.shortcut, "Command+Shift+K");
  assert.ok(registered.has("Command+Shift+K"));
  assert.ok(!registered.has("Alt+Space"));
  assert.ok(registered.has("Alt+Shift+Space"), "改录音快捷键不影响窗口显隐快捷键");
  assert.deepEqual(saved, [{ shortcut: "Command+Shift+K" }]);
  assert.throws(() => service.saveShortcut("Space"), /快捷键无效/);
  assert.throws(() => service.saveShortcut("Alt+Shift+Space"), /不能相同/);

  // 保存窗口显隐快捷键：不改动录音快捷键
  const renamedOverlay = service.saveOverlayShortcut("Meta+Alt+H");
  assert.equal(renamedOverlay.overlayShortcut, "Command+Alt+H");
  assert.ok(registered.has("Command+Alt+H"));
  assert.ok(!registered.has("Alt+Shift+Space"));
  assert.ok(registered.has("Command+Shift+K"), "录音快捷键保持注册");
  assert.deepEqual(saved, [
    { shortcut: "Command+Shift+K" },
    { overlayShortcut: "Command+Alt+H" },
  ]);

  const started = await service.start();
  assert.equal(started.phase, "listening");
  assert.equal(calls.overlayShow, 0, "快捷键开关不控制悬浮窗显隐");
  assert.equal(started.running, true, "录音中即运行态");
  assert.equal(started.overlayVisible, false);
  service.showOverlay();
  assert.equal(calls.overlayShow, 1);
  assert.equal(service.getState().overlayVisible, true);
  service.toggleOverlay();
  assert.equal(calls.overlayHide, 1, "显隐快捷键只隐藏窗口");
  assert.equal(service.getState().phase, "listening", "隐藏窗口不停止录音");
  assert.equal(service.getState().running, true, "录音继续 → 仍是运行态");
  service.showOverlay();
  service.resizeOverlay(520, 640);
  assert.deepEqual(calls.resize, { width: 520, height: 640 });
  assert.equal(calls.asrStart, 1);
  assert.equal(calls.helperStart, 1);
  // 采集 PCM 喂给 ASR
  helperHandlers.onPcm(new Uint8Array(640));
  assert.deepEqual(appended, [640]);
  // ASR 吐出识别文本，等 poll 把问题切出来并检索匹配
  asrCallbacks.onUpdate({ interim: "", transcript: "请介绍一下你最有成就感的项目。", final: true });
  await sleep(950);
  assert.equal(service.getState().question, "请介绍一下你最有成就感的项目。");
  assert.equal(service.getState().matches.length, 1);
  assert.equal(service.getState().matches[0].itemId, "ci_project");
  assert.equal(service.getState().selectedIndex, 0);

  const stopped = await service.stop();
  assert.equal(stopped.phase, "idle");
  assert.equal(calls.helperStop, 1);
  assert.equal(calls.asrStop, 1);
  assert.equal(calls.overlayHide, 1, "暂停不应收起悬浮窗（只有显隐快捷键那次隐藏）");
  assert.equal(service.getState().question, "请介绍一下你最有成就感的项目。", "暂停后保留已匹配的问题与答案");

  // 暂停即搜题：还没到 700ms 静默就按暂停，也立即检索当前缓冲
  const resumed = await service.start();
  assert.equal(resumed.phase, "listening");
  assert.equal(resumed.question, null, "重新开始会清空上一轮");
  asrCallbacks.onUpdate({ interim: "", transcript: "再说说你的职业规划吧", final: true });
  const paused = await service.stop();
  assert.equal(paused.phase, "idle");
  assert.equal(paused.question, "再说说你的职业规划吧");
  assert.equal(paused.interim, "");

  // 手动停止运行：停录音 + 隐藏悬浮窗
  await service.start();
  assert.equal(service.getState().running, true);
  const stoppedRunning = service.stopRunning();
  assert.equal(stoppedRunning.phase, "idle");
  assert.equal(stoppedRunning.running, false);
  assert.equal(stoppedRunning.overlayVisible, false);
  assert.equal(calls.overlayHide, 2, "停止运行会隐藏悬浮窗");
  assert.ok(calls.asrAbort >= 1);
  assert.ok(registered.has("Command+Shift+K"), "停止运行不注销录音快捷键");
  assert.ok(registered.has("Command+Alt+H"), "停止运行不注销显隐快捷键");

  // 再启一次后 dispose 强杀并收回悬浮窗
  await service.start();
  const killsBefore = calls.helperKill;
  const hidesBefore = calls.overlayHide;
  service.dispose();
  assert.equal(calls.helperKill, killsBefore + 1);
  assert.ok(calls.asrAbort >= 1);
  assert.equal(calls.overlayHide, hidesBefore + 1);
  assert.ok(!registered.has("Command+Shift+K"));
  assert.ok(!registered.has("Command+Alt+H"));
});

await check("LiveAssistService：stopRunning 之后旧 stop 的收尾不踩新会话", async () => {
  const preferences = {
    liveAssist: { enabled: true, shortcut: "Alt+Space", overlayShortcut: "Alt+Shift+Space" },
    saveLiveAssist(patch) {
      this.liveAssist = { ...this.liveAssist, ...patch };
      return this.liveAssist;
    },
  };
  let asrCallbacks = null;
  let stopGate = null;
  const service = new LiveAssistService({
    preferences,
    voiceSettings: {
      resolveAsr: async () => ({
        provider: "volcengine",
        endpoint: "",
        model: "asr-test",
        voice: "",
        speed: 1,
        apiKey: "k",
      }),
    },
    voice: { getState: () => ({ phase: "idle" }), dispose: () => undefined },
    corpus: () => ({ list: () => [] }),
    workDir: () => "/tmp",
    helperPath: "/nonexistent/system-audio-tap",
    emit: () => undefined,
    showOverlay: () => undefined,
    hideOverlay: () => undefined,
    registerShortcut: () => true,
    unregisterShortcut: () => undefined,
    createAsr: (_target, callbacks) => {
      asrCallbacks = callbacks;
      return {
        start: async () => undefined,
        append: () => undefined,
        stop: async () => {
          if (stopGate !== null) await stopGate.promise;
        },
        abort: () => undefined,
      };
    },
    createHelper: () => ({
      start: async () => undefined,
      stop: async () => undefined,
      kill: () => undefined,
    }),
  });

  service.init();
  await service.start();
  asrCallbacks.onUpdate({ interim: "", transcript: "请介绍一下你最有成就感的项目。", final: true });

  let resolveStop = null;
  stopGate = { promise: new Promise((resolve) => (resolveStop = resolve)) };
  const staleStop = service.stop();
  await sleep(10);
  service.stopRunning();
  const restarted = await service.start();
  assert.equal(restarted.phase, "listening", "停止运行后立即重新开始");
  assert.equal(restarted.question, null);

  resolveStop();
  await staleStop;
  assert.equal(service.getState().phase, "listening", "旧 stop 收尾不改新会话 phase");
  assert.equal(service.getState().question, null, "旧 stop 收尾不回填旧问题");
  service.dispose();
});

await check("悬浮窗：macOS 非激活 panel + 跳过进程类型转换，显示 / 隐藏都不碰主窗口", () => {
  overlayStub.instances.length = 0;
  const overlay = new LiveAssistOverlay({
    rendererDevUrl: undefined,
    preloadPath: "/tmp/preload.cjs",
    rendererFile: "/tmp/index.html",
  });
  overlay.show();
  const win = overlayStub.instances.at(-1);
  assert.ok(win, "首次 show 创建悬浮窗");
  if (process.platform === "darwin") {
    assert.equal(win.options.type, "panel", "macOS 必须是 NSPanel 非激活面板");
  }
  const workspaces = win.callOf("setVisibleOnAllWorkspaces");
  assert.equal(workspaces.length, 1);
  assert.deepEqual(
    workspaces[0],
    [
      "setVisibleOnAllWorkspaces",
      true,
      { visibleOnFullScreen: true, skipTransformProcessType: true },
    ],
    "不能触发 DockHide / TransformProcessType（会藏起主窗口）",
  );
  assert.equal(win.callOf("setAlwaysOnTop")[0][2], "screen-saver");
  assert.equal(win.callOf("loadFile")[0][2]?.hash, "live-assist");

  // 不抢焦点：加载完成后用 showInactive，不能调用 show()。
  win.webContents.__emit("did-finish-load");
  assert.equal(win.callOf("showInactive").length, 1);
  assert.equal(win.callOf("show").length, 0);

  // 隐藏只 hide 悬浮窗自己。
  overlay.hide();
  assert.equal(win.callOf("hide").length, 1);
  assert.equal(win.callOf("showInactive").length, 1, "隐藏后不再触发其它显示 / 激活调用");
});

await check("真实 helper 二进制启停契约（存在时）", async () => {
  const binary = path.join(here, "..", "resources", "bin", "system-audio-tap");
  if (process.platform !== "darwin" || !fs.existsSync(binary)) {
    console.log("    （跳过：非 macOS 或未编译 helper）");
    return;
  }
  let exited = false;
  const helper = spawnAudioHelper(binary, {
    onPcm: () => undefined,
    onExit: () => {
      exited = true;
    },
  });
  await helper.start();
  await helper.stop();
  assert.equal(exited, false, "正常 stop 不应触发意外退出回调");
});

console.log(`\n通过 ${checks} 项检查。`);
