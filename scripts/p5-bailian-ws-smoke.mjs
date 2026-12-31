/**
 * P5 百炼官方 WebSocket 会话冒烟（jiti 直跑 src/main TS，假 socket，不发网络）：
 *
 * - TTS：run-task（SpeechSynthesizer + 音色 + 24k）→ task-started → continue-task 按句切 →
 *   finish-task → 二进制 PCM 帧交给 onAudio → task-finished 收尾；
 * - ASR：run-task（recognition + 16k）→ task-started → 二进制 PCM 按 20ms 切块上行 →
 *   result-generated 合并进 transcript → finish-task → task-finished；
 * - task-failed 转成可读错误并回调 onFailure；interrupt / abort 让在途 await 以取消收尾。
 *
 * 运行：node scripts/p5-bailian-ws-smoke.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here, {
  alias: {
    "@shared": path.join(here, "..", "src", "shared"),
  },
});

const { BailianWsTtsSession, BailianWsAsrSession } = await jiti.import(
  "../src/main/services/voice/bailian-ws.ts",
);
const { VoiceCancelled } = await jiti.import("../src/main/services/voice/protocol.ts");

let checks = 0;
async function check(name, fn) {
  await fn();
  checks += 1;
  console.log(`  ✓ ${name}`);
}

const target = {
  provider: "bailian",
  endpoint: "llm-x.cn-beijing.maas.aliyuncs.com",
  model: "qwen-audio-4-tts",
  voice: "longanhuan_v4",
  speed: 1,
  apiKey: "sk-test",
};

/** 假 WebSocket：记录发送、按需回事件 / 二进制帧。 */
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
      sent.push({ kind: "binary", data });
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
    emitError: (error) => {
      for (const h of handlers.error) h(error);
    },
    emitClose: (code, reason) => {
      for (const h of handlers.close) h(code, reason);
    },
    get closed() {
      return closed;
    },
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

console.log("百炼官方 WebSocket 冒烟");

await check("TTS：run-task → task-started → 文本 → 音频帧 → task-finished", async () => {
  const socket = createFakeSocket();
  const audio = [];
  let failed = null;
  const session = new BailianWsTtsSession(
    target,
    { onAudio: (pcm) => audio.push(pcm.byteLength), onFailure: (error) => (failed = error) },
    socket,
  );
  await session.connect(5000);
  const starting = session.start(5000, 1.25);
  await tick();
  const runTask = socket.sent[0].event;
  assert.equal(runTask.header.action, "run-task");
  assert.equal(runTask.header.streaming, "duplex");
  assert.equal(runTask.payload.task, "tts");
  assert.equal(runTask.payload.function, "SpeechSynthesizer");
  assert.equal(runTask.payload.model, "qwen-audio-4-tts");
  assert.equal(runTask.payload.parameters.voice, "longanhuan_v4");
  assert.equal(runTask.payload.parameters.format, "pcm");
  assert.equal(runTask.payload.parameters.sample_rate, 24000);
  assert.equal(runTask.payload.parameters.rate, 1.25);

  socket.emitText({
    header: { task_id: runTask.header.task_id, event: "task-started" },
    payload: {},
  });
  await starting;

  session.sendText("第一句。第二句。".repeat(400));
  const continues = socket.sent.filter(
    (item) => item.kind === "json" && item.event.header.action === "continue-task",
  );
  assert.ok(continues.length >= 2, "长文本应拆成多条 continue-task");
  for (const item of continues) {
    assert.ok(item.event.payload.input.text.length <= 1800);
    assert.equal(item.event.header.task_id, runTask.header.task_id);
  }

  const finishing = session.finish(5000);
  await tick();
  const finish = socket.sent.find(
    (item) => item.kind === "json" && item.event.header.action === "finish-task",
  );
  assert.ok(finish, "应发送 finish-task");
  assert.equal(finish.event.header.task_id, runTask.header.task_id);

  socket.emitBinary(new Uint8Array(9600));
  socket.emitBinary(new Uint8Array(4800));
  socket.emitText({
    header: { task_id: runTask.header.task_id, event: "task-finished" },
    payload: {},
  });
  await finishing;
  assert.deepEqual(audio, [9600, 4800]);
  assert.equal(failed, null);
  session.close();
  assert.equal(socket.closed, true);
});

await check("TTS：task-failed 转成可读错误并回调 onFailure", async () => {
  const socket = createFakeSocket();
  let failed = null;
  const session = new BailianWsTtsSession(
    target,
    { onAudio: () => {}, onFailure: (error) => (failed = error) },
    socket,
  );
  await session.connect(5000);
  const starting = session.start(5000);
  await tick();
  const taskId = socket.sent[0].event.header.task_id;
  socket.emitText({
    header: { task_id: taskId, event: "task-failed", error_code: "InvalidParameter", error_message: "voice mismatch" },
    payload: {},
  });
  await assert.rejects(
    () => starting,
    (error) => error.code === "voice_task_failed" && /InvalidParameter/.test(error.message),
  );
  assert.ok(failed !== null && /voice mismatch/.test(failed.message));
  session.close();
});

await check("TTS：interrupt 让在途 await 以取消收尾", async () => {
  const socket = createFakeSocket();
  const session = new BailianWsTtsSession(target, { onAudio: () => {}, onFailure: () => {} }, socket);
  await session.connect(5000);
  const starting = session.start(5000);
  await tick();
  session.interrupt();
  await assert.rejects(
    () => starting,
    (error) => error instanceof VoiceCancelled,
  );
  assert.equal(socket.closed, true);
});

await check("ASR：run-task → task-started → PCM 按 20ms 切块上行 → 结果合并 → finish-task", async () => {
  const socket = createFakeSocket();
  const updates = [];
  let failed = null;
  const session = new BailianWsAsrSession(
    {
      ...target,
      model: "qwen-audio-4-asr-streaming",
      voice: "",
    },
    { onUpdate: (update) => updates.push(update), onFailure: (error) => (failed = error) },
    socket,
  );
  await session.connect(5000);
  const starting = session.start(5000);
  await tick();
  const runTask = socket.sent[0].event;
  assert.equal(runTask.payload.task, "asr");
  assert.equal(runTask.payload.function, "recognition");
  assert.equal(runTask.payload.model, "qwen-audio-4-asr-streaming");
  assert.deepEqual(runTask.payload.parameters, { format: "pcm", sample_rate: 16000 });

  // task-started 之前不上行音频。
  session.append(new Uint8Array(1280));
  assert.equal(socket.sent.filter((item) => item.kind === "binary").length, 0);

  socket.emitText({
    header: { task_id: runTask.header.task_id, event: "task-started" },
    payload: {},
  });
  await starting;

  // 1280 字节 = 两个 640 字节（20ms）块；余数留在 pending 里等凑满。
  session.append(new Uint8Array(1280));
  assert.equal(socket.sent.filter((item) => item.kind === "binary").length, 2);
  session.append(new Uint8Array(300));
  assert.equal(socket.sent.filter((item) => item.kind === "binary").length, 2);

  socket.emitText({
    header: { task_id: runTask.header.task_id, event: "result-generated" },
    payload: {
      output: {
        sentence: { sentence_id: 1, text: "请把报告", sentence_begin: true, sentence_end: false },
      },
    },
  });
  socket.emitText({
    header: { task_id: runTask.header.task_id, event: "result-generated" },
    payload: {
      output: {
        sentence: { sentence_id: 1, text: "请把报告发给罗柯。", sentence_begin: true, sentence_end: true },
      },
    },
  });
  socket.emitText({
    header: { task_id: runTask.header.task_id, event: "result-generated" },
    payload: { output: { sentence: { sentence_id: 0, text: "", heartbeat: true } } },
  });
  const last = updates.at(-1);
  assert.equal(last.interim, "请把报告发给罗柯。");
  assert.equal(last.transcript, "请把报告发给罗柯。");
  assert.equal(last.final, true);

  const finishing = session.finish(5000);
  await tick();
  // 最后不足 20ms 的尾巴也要发出去。
  assert.equal(socket.sent.filter((item) => item.kind === "binary").length, 3);
  const finish = socket.sent.find(
    (item) => item.kind === "json" && item.event.header.action === "finish-task",
  );
  assert.ok(finish);
  socket.emitText({
    header: { task_id: runTask.header.task_id, event: "task-finished" },
    payload: {},
  });
  await finishing;
  assert.equal(session.transcript, "请把报告发给罗柯。");
  assert.equal(failed, null);
  session.close();
});

await check("ASR：abort 让在途 await 以取消收尾，task-failed 报可读错误", async () => {
  const socket = createFakeSocket();
  let failed = null;
  const session = new BailianWsAsrSession(
    { ...target, model: "qwen-audio-4-asr-streaming", voice: "" },
    { onUpdate: () => {}, onFailure: (error) => (failed = error) },
    socket,
  );
  await session.connect(5000);
  const starting = session.start(5000);
  await tick();
  session.abort();
  await assert.rejects(
    () => starting,
    (error) => error instanceof VoiceCancelled,
  );
  assert.equal(socket.closed, true);

  const socket2 = createFakeSocket();
  let failed2 = null;
  const session2 = new BailianWsAsrSession(
    { ...target, model: "qwen-audio-4-asr-streaming", voice: "" },
    { onUpdate: () => {}, onFailure: (error) => (failed2 = error) },
    socket2,
  );
  await session2.connect(5000);
  const starting2 = session2.start(5000);
  await tick();
  socket2.emitText({
    header: {
      task_id: socket2.sent[0].event.header.task_id,
      event: "task-failed",
      error_code: "AllocationQuota.FreeTierOnly",
      error_message: "The free quota has been exhausted.",
    },
    payload: {},
  });
  await assert.rejects(
    () => starting2,
    (error) =>
      error.code === "voice_task_failed" &&
      /AllocationQuota\.FreeTierOnly/.test(error.message),
  );
  assert.ok(failed2 !== null && /free quota/.test(failed2.message));
  session2.close();
});

console.log(`\n通过：${checks} 项检查。`);
