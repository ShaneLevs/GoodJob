/**
 * P5 火山引擎语音协议冒烟（jiti 直跑 `src/main/services/voice/protocol.ts`，不发网络）：
 *
 * - TTS / ASR 的 WebSocket 地址：固定域名、音色编码、路径正确；
 * - init / text / close / interrupt 与 session.create / append / close 的字段结构；
 * - ready / audio / final / error 与 partial / completed / session.closed 的解析；
 * - VolcAsrAccumulator 按 item_id 分句，partial 覆盖、completed 定稿、finalizeAll 兜底。
 *
 * 运行：node scripts/p5-volc-protocol-smoke.mjs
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

const protocol = await jiti.import("../src/main/services/voice/protocol.ts");

let checks = 0;
function check(name, fn) {
  fn();
  checks += 1;
  console.log(`  ✓ ${name}`);
}

console.log("火山引擎语音协议冒烟");

check("TTS / ASR 地址：固定域名、音色编码、路径正确", () => {
  const tts = new URL(
    protocol.buildVolcTtsUrl("", "multi_female_wenrouxiaoya_v3_uranus_bigtts"),
  );
  assert.equal(tts.protocol, "wss:");
  assert.equal(tts.hostname, "voice.cn-beijing.volces.com");
  assert.equal(
    tts.pathname,
    "/api/v3/text-to-speech/multi_female_wenrouxiaoya_v3_uranus_bigtts/streaming-input",
  );

  const custom = new URL(protocol.buildVolcTtsUrl("https://voice.example.com/", "a b"));
  assert.equal(custom.hostname, "voice.example.com");
  assert.equal(custom.pathname, "/api/v3/text-to-speech/a%20b/streaming-input");

  const asr = new URL(protocol.buildVolcAsrUrl(""));
  assert.equal(asr.hostname, "openspeech.bytedance.com");
  assert.equal(asr.pathname, "/api/v3/speech-to-text/realtime");
});

check("TTS 上行：init 输出 PCM 24k，文本 / close / interrupt 字段", () => {
  assert.deepEqual(protocol.buildVolcTtsInit("doubao-seed-tts-3.0"), {
    event: "init",
    model_id: "doubao-seed-tts-3.0",
    output_format: { format: "pcm", sample_rate: 24000 },
    voice_settings: { speed: 1 },
    enable_markdown_filter: false,
    enable_inline_tag: false,
  });
  assert.equal(protocol.buildVolcTtsInit("m", 1.35).voice_settings.speed, 1.35);
  assert.equal(protocol.buildVolcTtsInit("m", 9).voice_settings.speed, 2);
  assert.equal(protocol.buildVolcTtsInit("m", 0.1).voice_settings.speed, 0.5);
  assert.deepEqual(protocol.buildVolcTtsText("  你好  "), { event: "text", content: "你好" });
  assert.deepEqual(protocol.buildVolcTtsClose(), { event: "close" });
  assert.deepEqual(protocol.buildVolcTtsInterrupt(), { event: "interrupt" });
});

check("TTS 下行：ready / audio / final / error", () => {
  assert.deepEqual(protocol.parseVolcTtsEvent('{"event":"ready","session_id":"s1"}'), {
    type: "ready",
    sessionId: "s1",
  });
  assert.deepEqual(protocol.parseVolcTtsEvent('{"event":"audio","audio":"AAAA"}'), {
    type: "audio",
    audio: "AAAA",
  });
  assert.deepEqual(
    protocol.parseVolcTtsEvent(
      '{"event":"final","is_final":true,"reason":"TTS_STREAM_FINAL_REASON_CLOSED"}',
    ),
    { type: "final", isFinal: true, reason: "TTS_STREAM_FINAL_REASON_CLOSED" },
  );
  assert.deepEqual(
    protocol.parseVolcTtsEvent(
      '{"event":"error","error":{"code":"validation_error","message":"bad voice"}}',
    ),
    { type: "error", code: "validation_error", message: "bad voice" },
  );
  assert.equal(protocol.parseVolcTtsEvent("not json"), null);
});

check("ASR 上行：session.create 的音频格式 / VAD / 标点参数", () => {
  const event = protocol.buildVolcAsrCreate({
    model: "seed-asr-realtime-2.0",
    eventId: "e1",
    silenceMs: 1200,
  });
  assert.equal(event.type, "session.create");
  assert.equal(event.event_id, "e1");
  assert.equal(event.session.type, "transcription");
  assert.deepEqual(event.session.audio.input.format, { type: "pcm", rate: 16000 });
  assert.equal(event.session.audio.input.transcription.model, "seed-asr-realtime-2.0");
  assert.equal(event.session.audio.input.transcription.delay, "high");
  assert.deepEqual(event.session.audio.input.turn_detection, {
    type: "server_vad",
    silence_duration_ms: 1200,
  });
  assert.deepEqual(event.extension.request, {
    enable_itn: true,
    enable_punc: true,
    enable_ddc: false,
  });
  // 越界静音阈值夹到 100–5000。
  assert.equal(
    protocol.buildVolcAsrCreate({ model: "m", eventId: "e", silenceMs: 99999 }).session.audio
      .input.turn_detection.silence_duration_ms,
    5000,
  );
});

check("ASR 下行：partial / completed / session.closed / failed", () => {
  assert.deepEqual(
    protocol.parseVolcAsrEvent(
      '{"type":"conversation.item.input_audio_transcription.partial","item_id":"i1","partial_transcript":"你好"}',
    ),
    { type: "partial", itemId: "i1", text: "你好" },
  );
  assert.deepEqual(
    protocol.parseVolcAsrEvent(
      '{"type":"conversation.item.input_audio_transcription.completed","item_id":"i1","transcript":"你好呀"}',
    ),
    { type: "completed", itemId: "i1", text: "你好呀" },
  );
  assert.deepEqual(protocol.parseVolcAsrEvent('{"type":"session.closed"}'), {
    type: "session.closed",
  });
  assert.deepEqual(
    protocol.parseVolcAsrEvent(
      '{"type":"session.failed","error":{"code":"invalid_request_error","message":"key"}}',
    ),
    { type: "session.failed", code: "invalid_request_error", message: "key" },
  );
});

check("分句合并：partial 覆盖同一句，completed 定稿，finalizeAll 兜底半句", () => {
  const accumulator = new protocol.VolcAsrAccumulator();
  let update = accumulator.partial("i1", "我想");
  assert.equal(update.interim, "我想");
  assert.equal(update.transcript, "");
  update = accumulator.partial("i1", "我想做产品");
  assert.equal(update.interim, "我想做产品");
  update = accumulator.completed("i1", "我想做产品经理。");
  assert.equal(update.transcript, "我想做产品经理。");
  update = accumulator.partial("i2", "第二句");
  assert.equal(update.interim, "我想做产品经理。第二句");
  assert.equal(update.transcript, "我想做产品经理。");
  accumulator.finalizeAll();
  assert.equal(accumulator.transcript, "我想做产品经理。第二句");
  accumulator.reset();
  assert.equal(accumulator.transcript, "");
});

console.log(`\n通过：${checks} 项检查。`);
