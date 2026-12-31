/**
 * P5 百炼官方 WebSocket 编排冒烟（VoiceService + 假 socket，不联网不开麦）：
 *
 * 模型配置成 qwen-audio-4-tts / qwen-audio-4-asr-streaming 时，VoiceService 应走官方
 * WebSocket 会话而不是 AOQ 换凭证：
 * - TTS：不走 fetch 凭证、不进 AOQ connect；外部流播放器收到的音频来自 WS 二进制帧，
 *   continue-task 按句切、finish-task 发完等 task-finished 再排空播放；
 * - ASR：WS 上行 PCM 来自 AOQ 采集帧回调，result-generated 进状态，finish-task 后回定稿文本；
 * - 仍是 AOQ 的 3.x 模型继续走换凭证 + connect（不因改动回退）。
 *
 * 运行：node scripts/p5-bailian-ws-service-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    electron: path.join(here, "p3-smoke-electron-stub.mjs"),
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const { BailianWsTtsSession, BailianWsAsrSession } = await jiti.import(
  "../src/main/services/voice/bailian-ws.ts",
);
const { VoiceSettingsStore } = await jiti.import("../src/main/stores/voice.ts");
const { VoiceService } = await jiti.import("../src/main/services/voice/index.ts");
const { rootPaths } = await jiti.import("../src/main/workspace/paths.ts");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-bailian-ws-"));
const root = rootPaths(tmp);
fs.mkdirSync(root.workspaces, { recursive: true });

let checks = 0;
async function check(name, fn) {
  await fn();
  checks += 1;
  console.log(`  ✓ ${name}`);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// 假 AOQ 引擎（只当音频设备用）。
function createFakeEngine() {
  const handlers = new Map();
  const calls = [];
  const record = (name, payload) => calls.push({ name, payload });
  const engine = {
    createEngine: (config) => (record("createEngine", config), 0),
    destroy: () => (record("destroy"), 0),
    getVersion: () => "1.4.0-fake",
    connect: (config) => (record("connect", config), 0),
    disconnect: () => (record("disconnect"), 0),
    startAudioCapture: (config) => {
      record("startAudioCapture", config);
      queueMicrotask(() => emit("onAudioDeviceStateChanged", { state: 2 }));
      return 0;
    },
    stopAudioCapture: () => (record("stopAudioCapture"), 0),
    startAudioPlayer: (config) => (record("startAudioPlayer", config), 0),
    stopAudioPlayer: () => (record("stopAudioPlayer"), 0),
    interruptAudioPlayer: () => 0,
    setAudioEncoderConfig: (config) => (record("setAudioEncoderConfig", config), 0),
    setAudioDecoderConfig: (config) => (record("setAudioDecoderConfig", config), 0),
    sendDataMsg: () => 0,
    enableSendMediaStream: (trackType, enable) =>
      (record("enableSendMediaStream", { trackType, enable }), 0),
    setAudioFrameObserver: () => 0,
    enableAudioFrameObserver: () => 0,
    addAudioExternalStream: (config) => (record("addAudioExternalStream", config), 0),
    removeAudioExternalStream: (streamId) => (record("removeAudioExternalStream", streamId), 0),
    pushAudioExternalStreamData: (meta, buffer) => {
      record("pushAudioExternalStreamData", { meta, bytes: buffer.byteLength });
      return 0;
    },
    clearAudioExternalStreamBuffer: (streamId) => (record("clearAudioExternalStreamBuffer", streamId), 0),
    on: (event, handler) => handlers.set(event, handler),
    off: (event) => handlers.delete(event),
  };
  const emit = (event, ...args) => {
    const handler = handlers.get(event);
    if (handler) handler(...args);
  };
  return { engine, calls, emit };
}

function fakeSdk(fake) {
  return {
    createAoqClientEngine: () => fake.engine,
    AoqTrackType: { AoqTrackTypeAudio: 0, AoqTrackTypeVideo: 1, AoqTrackTypeData: 2 },
    AoqEncoderType: { AoqEncoderTypeAudioPCM: 1, AoqEncoderTypeAudioOpus: 2 },
    AoqConnectionStatus: {
      AoqConnectionStatusDisconnected: 0,
      AoqConnectionStatusConnecting: 1,
      AoqConnectionStatusConnected: 2,
      AoqConnectionStatusFailed: 3,
    },
    AoqAudioSource: { AoqAudioSourcePlayback: 3, AoqAudioSourceCaptured: 4 },
    AoqAudioDeviceStateCode: {
      AoqAudioDeviceRecordStarted: 2,
      AoqAudioDeviceRecordFail: 5,
      AoqAudioDevicePlayFail: 10,
    },
  };
}

/** 假 VoiceSocket：记录发送，测试里手动回事件。 */
function createFakeSocket() {
  const sent = [];
  const handlers = { message: [], close: [], error: [] };
  let opened = false;
  let closed = false;
  return {
    sent,
    open: async () => {
      opened = true;
    },
    sendJson: (event) => {
      if (!opened || closed) throw new Error("socket not ready");
      sent.push({ kind: "json", event });
    },
    sendBinary: (data) => {
      if (!opened || closed) throw new Error("socket not ready");
      sent.push({ kind: "binary", bytes: data.byteLength });
    },
    onMessage: (h) => handlers.message.push(h),
    onClose: (h) => handlers.close.push(h),
    onError: (h) => handlers.error.push(h),
    close: () => {
      closed = true;
    },
    emitText: (obj) => {
      for (const h of handlers.message) h({ kind: "text", text: JSON.stringify(obj) });
    },
    emitBinary: (bytes) => {
      for (const h of handlers.message) h({ kind: "binary", data: bytes });
    },
  };
}

// 真实会话的构造函数在 index.ts 里 new，这里用真实类包一层假 socket。
function wrapSession(Real, socket) {
  return class extends Real {
    constructor(target, callbacks) {
      super(target, callbacks, socket);
    }
  };
}

// 网关 / 模型列表桩：AOQ 模型（3.x）会走到这里。
let credentialFetchCount = 0;
globalThis.fetch = async (url) => {
  credentialFetchCount += 1;
  const model = new URL(url).searchParams.get("model");
  return new Response(
    JSON.stringify({
      aoqTokenForClient: `token-${model}`,
      sid: "sid-smoke",
      clientRelayEndpoints: [{ endpoint: "relay.smoke", port: 443, route_index: 0 }],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
};

const settings = new VoiceSettingsStore(root);
await settings.save({
  tts: {
    apiKey: "sk-tts",
    endpoint: "llm-x.cn-beijing.maas.aliyuncs.com",
    model: "qwen-audio-4-tts",
    voice: "longanhuan_v4",
  },
  asr: {
    apiKey: "sk-asr",
    endpoint: "llm-x.cn-beijing.maas.aliyuncs.com",
    model: "qwen-audio-4-asr-streaming",
  },
});

console.log("百炼官方 WebSocket 编排冒烟");

// —— TTS ——

const ttsSocket = createFakeSocket();
const ttsFake = createFakeEngine();
const ttsService = new VoiceService({
  settings,
  workDir: () => path.join(tmp, "cache", "voice"),
  emit: () => {},
  sdk: () => fakeSdk(ttsFake),
  bailianWs: {
    tts: (target, callbacks) => new (wrapSession(BailianWsTtsSession, ttsSocket))(target, callbacks),
    asr: (target, callbacks) => new (wrapSession(BailianWsAsrSession, createFakeSocket()))(target, callbacks),
  },
});

const speakPromise = ttsService.speak("## 第 1 轮\n\n**请先做个自我介绍。**".repeat(200));
// 等 run-task 发出来再手动回 task-started。
for (let i = 0; i < 100 && !ttsSocket.sent.some((item) => item.kind === "json"); i += 1) await sleep(5);
const ttsRunTask = ttsSocket.sent.find((item) => item.kind === "json").event;
assert.equal(ttsRunTask.payload.model, "qwen-audio-4-tts");
assert.equal(ttsRunTask.payload.parameters.voice, "longanhuan_v4");
assert.equal(ttsRunTask.payload.parameters.format, "pcm");
assert.equal(ttsRunTask.payload.parameters.sample_rate, 24000);
ttsSocket.emitText({
  header: { task_id: ttsRunTask.header.task_id, event: "task-started" },
  payload: {},
});
for (let i = 0; i < 100; i += 1) {
  if (ttsSocket.sent.some((item) => item.kind === "json" && item.event.header.action === "finish-task")) break;
  await sleep(5);
}
const continues = ttsSocket.sent.filter(
  (item) => item.kind === "json" && item.event.header.action === "continue-task",
);
assert.ok(continues.length >= 2, "长文本应拆成多条 continue-task");
const spoken = continues.map((item) => item.event.payload.input.text).join("");
assert.equal(spoken.includes("**"), false, "Markdown 符号不进 TTS");
// 回音频帧与结束事件。
ttsSocket.emitBinary(new Uint8Array(4800));
ttsFake.emit("onPlaybackAudioFrame", { numOfSamples: 2400, samplesPerSec: 24000 });
await sleep(20);
ttsSocket.emitBinary(new Uint8Array(2400));
ttsFake.emit("onPlaybackAudioFrame", {
  numOfSamples: 1200,
  samplesPerSec: 24000,
  autoGenMute: true,
});
ttsSocket.emitText({
  header: { task_id: ttsRunTask.header.task_id, event: "task-finished" },
  payload: {},
});
await speakPromise;

await check("TTS：4-tts 走官方 WS，不换 AOQ 凭证、不进 AOQ connect，音频经外部流播放", () => {
  assert.equal(credentialFetchCount, 0, "不应调用 AOQ 凭证接口");
  assert.equal(
    ttsFake.calls.some((call) => call.name === "connect"),
    false,
    "不应调用 AOQ connect",
  );
  const added = ttsFake.calls.find((call) => call.name === "addAudioExternalStream");
  assert.ok(added, "应创建外部音频流");
  assert.equal(added.payload.sampleRate, 24000);
  const pushed = ttsFake.calls.filter((call) => call.name === "pushAudioExternalStreamData");
  assert.equal(pushed.reduce((sum, call) => sum + call.payload.bytes, 0), 7200);
  assert.equal(ttsService.getState().phase, "idle");
});

// —— ASR ——

const asrSocket = createFakeSocket();
const asrFake = createFakeEngine();
const asrService = new VoiceService({
  settings,
  workDir: () => path.join(tmp, "cache", "voice"),
  emit: () => {},
  sdk: () => fakeSdk(asrFake),
  bailianWs: {
    tts: (target, callbacks) => new (wrapSession(BailianWsTtsSession, createFakeSocket()))(target, callbacks),
    asr: (target, callbacks) => new (wrapSession(BailianWsAsrSession, asrSocket))(target, callbacks),
  },
});

const listenPromise = asrService.startListening();
for (let i = 0; i < 100 && !asrSocket.sent.some((item) => item.kind === "json"); i += 1) await sleep(5);
const asrRunTask = asrSocket.sent.find((item) => item.kind === "json").event;
assert.equal(asrRunTask.payload.model, "qwen-audio-4-asr-streaming");
asrSocket.emitText({
  header: { task_id: asrRunTask.header.task_id, event: "task-started" },
  payload: {},
});
await listenPromise;

// 采集帧：AOQ 回调给 16k PCM，WS 应按 20ms（640 字节）切块上行。
const pcm = new Uint8Array(1600);
for (let i = 0; i < pcm.length; i += 2) {
  pcm[i] = 0x10;
  pcm[i + 1] = 0x00;
}
const frame = {
  buffer: pcm,
  bytesPerSample: 2,
  numOfChannels: 1,
  samplesPerSec: 16000,
};
asrFake.emit("onCapturedAudioFrame", frame);
asrFake.emit("onCapturedAudioFrame", frame);
const binarySent = asrSocket.sent.filter((item) => item.kind === "binary").length;
await check("ASR：4-asr-streaming 走官方 WS，AOQ 采集帧按 20ms 切块上行", () => {
  assert.equal(asrService.getState().phase, "listening");
  assert.equal(binarySent, 5, "3200 字节 = 5 个 640 字节块");
  assert.equal(
    asrFake.calls.some((call) => call.name === "connect"),
    false,
  );
});

asrSocket.emitText({
  header: { task_id: asrRunTask.header.task_id, event: "result-generated" },
  payload: {
    output: {
      sentence: { sentence_id: 1, text: "下周上线玄枢系统。", sentence_begin: true, sentence_end: true },
    },
  },
});
await sleep(20);
await check("ASR：result-generated 进状态（interim / transcript）", () => {
  const state = asrService.getState();
  assert.equal(state.transcript, "下周上线玄枢系统。");
  assert.match(state.interim, /下周上线玄枢系统。/);
});

const stopPromise = asrService.stopListening();
for (let i = 0; i < 100 && !asrSocket.sent.some((item) => item.kind === "json" && item.event.header.action === "finish-task"); i += 1) await sleep(5);
asrSocket.emitText({
  header: { task_id: asrRunTask.header.task_id, event: "task-finished" },
  payload: {},
});
const listenResult = await stopPromise;
await check("ASR：finish-task 后返回定稿文本，状态回 idle", () => {
  assert.equal(listenResult.text, "下周上线玄枢系统。");
  assert.equal(asrService.getState().phase, "idle");
  assert.equal(asrService.getState().transcript, "");
});

// —— 3.x 仍走 AOQ ——

await settings.save({
  tts: { model: "qwen-audio-3.1-tts-flash", voice: "longanhuan_v3.1" },
  asr: { model: "qwen-audio-3.1-asr-flash-streaming" },
});
const aoqFake = createFakeEngine();
let aoqSocketUsed = 0;
const aoqService = new VoiceService({
  settings,
  workDir: () => path.join(tmp, "cache", "voice"),
  emit: () => {},
  sdk: () => fakeSdk(aoqFake),
  bailianWs: {
    tts: () => {
      aoqSocketUsed += 1;
      throw new Error("3.x 不应走官方 WS");
    },
    asr: () => {
      aoqSocketUsed += 1;
      throw new Error("3.x 不应走官方 WS");
    },
  },
});
await assert.rejects(
  () => aoqService.speak("你好。"),
  (error) => /task-started/.test(error.message) || /超时/.test(error.message),
);
await check("3.1 模型继续走 AOQ 换凭证 + connect（不走官方 WS）", () => {
  assert.equal(aoqSocketUsed, 0);
  assert.equal(credentialFetchCount, 1);
  assert.ok(aoqFake.calls.some((call) => call.name === "connect"));
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n通过：${checks} 项检查。`);
