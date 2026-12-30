/**
 * P5 语音本地变速冒烟（jiti 直跑 src/main/services/voice/pcm-stretch.ts）：
 *
 * AssemblyAI Streaming TTS 没有服务端语速参数，语速由 main 里 WSOLA 流式变速实现。
 * 覆盖：
 * - 时长 ≈ 输入 / speed（0.5–2.0 多档 + 越界夹取）；
 * - 音高保持（220Hz 语音样谐波合成的基频不随倍率变化）；
 * - 任意分块喂入与整段喂入输出逐字节一致；
 * - speed = 1.0 波形几乎原样；静音不产生 NaN / 非零样本；不足一帧的输入原样吐出。
 *
 * 运行：node scripts/p5-voice-stretch-smoke.mjs
 */
import assert from "node:assert/strict";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here);
const { PcmTimeStretcher } = await jiti.import("../src/main/services/voice/pcm-stretch.ts");

const SAMPLE_RATE = 24000;
const F0 = 220;

let checks = 0;
async function check(name, fn) {
  await fn();
  checks += 1;
  console.log(`  ✓ ${name}`);
}

/** 语音样宽带信号：基频 + 6 次谐波 + 轻幅调制 + 少量噪声。 */
function voiced(seconds) {
  const count = Math.round(seconds * SAMPLE_RATE);
  const out = new Float32Array(count);
  let seed = 0x1a2b3c4d;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let i = 0; i < count; i += 1) {
    const t = i / SAMPLE_RATE;
    let value = 0;
    for (let harmonic = 1; harmonic <= 6; harmonic += 1) {
      value += Math.sin(2 * Math.PI * F0 * harmonic * t) / harmonic;
    }
    const envelope = 0.75 + 0.25 * Math.sin(2 * Math.PI * 1.5 * t);
    out[i] = (0.18 * value * envelope) / 2.45 + (rand() - 0.5) * 0.004;
  }
  return out;
}

function silence(seconds) {
  return new Float32Array(Math.round(seconds * SAMPLE_RATE));
}

function toPcm16(samples) {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(i * 2, Math.round(clamped * 32767), true);
  }
  return bytes;
}

function fromPcm16(bytes) {
  const count = bytes.byteLength >> 1;
  const samples = new Float32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, count * 2);
  for (let i = 0; i < count; i += 1) {
    samples[i] = view.getInt16(i * 2, true) / 32768;
  }
  return samples;
}

function concat(chunks) {
  let length = 0;
  for (const chunk of chunks) length += chunk.byteLength;
  const out = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** 整段或按固定字节块喂入，flush 后返回全部输出 PCM。 */
function stretch(samples, speed, chunkBytes = 0) {
  const pcm = toPcm16(samples);
  const stretcher = new PcmTimeStretcher({ speed, sampleRate: SAMPLE_RATE });
  const chunks = [];
  if (chunkBytes > 0) {
    for (let offset = 0; offset < pcm.byteLength; offset += chunkBytes) {
      const out = stretcher.push(pcm.subarray(offset, Math.min(pcm.byteLength, offset + chunkBytes)));
      if (out.byteLength > 0) chunks.push(out);
    }
  } else {
    const out = stretcher.push(pcm);
    if (out.byteLength > 0) chunks.push(out);
  }
  const tail = stretcher.flush();
  if (tail.byteLength > 0) chunks.push(tail);
  return concat(chunks);
}

/** 自相关基频估计（取中间一段，搜索 120–420Hz）。 */
function estimatePitch(samples) {
  const start = Math.floor(samples.length * 0.25);
  const window = Math.min(Math.floor(0.25 * SAMPLE_RATE), samples.length - start);
  const segment = samples.subarray(start, start + window);
  let mean = 0;
  for (let i = 0; i < segment.length; i += 1) mean += segment[i] ?? 0;
  mean /= segment.length;
  const centered = new Float32Array(segment.length);
  for (let i = 0; i < segment.length; i += 1) centered[i] = (segment[i] ?? 0) - mean;

  const minLag = Math.floor(SAMPLE_RATE / 420);
  const maxLag = Math.ceil(SAMPLE_RATE / 120);
  let bestLag = minLag;
  let bestScore = -Infinity;
  const scores = new Float32Array(maxLag + 2);
  for (let lag = minLag; lag <= maxLag; lag += 1) {
    let sum = 0;
    let energy = 0;
    for (let i = 0; i + lag < centered.length; i += 1) {
      const a = centered[i] ?? 0;
      const b = centered[i + lag] ?? 0;
      sum += a * b;
      energy += a * a;
    }
    const score = energy > 1e-9 ? sum / energy : 0;
    scores[lag] = score;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }
  // 抛物线插值细化峰位
  const prev = scores[bestLag - 1] ?? bestScore;
  const curr = bestScore;
  const next = scores[bestLag + 1] ?? bestScore;
  const denom = prev - 2 * curr + next;
  const shift = Math.abs(denom) > 1e-9 ? (0.5 * (prev - next)) / denom : 0;
  return SAMPLE_RATE / (bestLag + shift);
}

const speech = voiced(2);
const inputSeconds = speech.length / SAMPLE_RATE;

await check("语速倍率对应时长 ≈ 输入 / speed（0.5–2.0）", () => {
  for (const speed of [0.5, 0.75, 1.25, 1.5, 2]) {
    const out = fromPcm16(stretch(speech, speed));
    const seconds = out.length / SAMPLE_RATE;
    const expected = inputSeconds / speed;
    // 首尾 Hann 淡入 / 淡出各多出约 15ms（1/2 窗）。
    const slack = 0.06;
    assert.ok(
      Math.abs(seconds - expected) <= slack,
      `speed=${speed}: 时长 ${seconds.toFixed(3)}s，期望 ${expected.toFixed(3)}s（±${slack}s）`,
    );
  }
});

await check("越界倍率夹到 0.5–2.0（speed=9 按 2.0 处理）", () => {
  const out = fromPcm16(stretch(speech, 9));
  const seconds = out.length / SAMPLE_RATE;
  assert.ok(
    Math.abs(seconds - inputSeconds / 2) <= 0.06,
    `speed=9 夹到 2.0：时长 ${seconds.toFixed(3)}s`,
  );
});

await check("变速后音高保持（基频仍为 220Hz）", () => {
  for (const speed of [0.75, 1.5, 2]) {
    const out = fromPcm16(stretch(speech, speed));
    const pitch = estimatePitch(out);
    assert.ok(
      Math.abs(pitch - F0) <= 4,
      `speed=${speed}: 基频 ${pitch.toFixed(1)}Hz，期望 ${F0}Hz`,
    );
  }
});

await check("任意分块喂入与整段喂入输出逐字节一致", () => {
  for (const speed of [0.8, 1.35]) {
    const whole = stretch(speech, speed);
    const chunked = stretch(speech, speed, 334);
    assert.equal(chunked.byteLength, whole.byteLength, `speed=${speed} 分块结果长度不一致`);
    let firstDiff = -1;
    for (let i = 0; i < whole.byteLength; i += 1) {
      if (chunked[i] !== whole[i]) {
        firstDiff = i;
        break;
      }
    }
    assert.equal(firstDiff, -1, `speed=${speed} 分块结果在第 ${firstDiff} 字节起偏移`);
  }
});

await check("speed=1.0 中间段波形基本原样（相关系数 > 0.98）", () => {
  const out = fromPcm16(stretch(speech, 1));
  const start = 2400;
  const count = 24000;
  const source = speech.subarray(start, start + count);
  const target = out.subarray(start, start + count);
  assert.equal(target.length, count);
  let dot = 0;
  let aEnergy = 0;
  let bEnergy = 0;
  for (let i = 0; i < count; i += 1) {
    dot += (source[i] ?? 0) * (target[i] ?? 0);
    aEnergy += (source[i] ?? 0) ** 2;
    bEnergy += (target[i] ?? 0) ** 2;
  }
  const corr = dot / Math.sqrt(aEnergy * bEnergy + 1e-18);
  assert.ok(corr > 0.98, `相关系数 ${corr.toFixed(4)} 过低`);
});

await check("静音输入输出仍为静音且无异常", () => {
  const out = stretch(silence(0.5), 1.5);
  assert.ok(out.byteLength > 0, "应输出静音帧（用于按时长排空）");
  for (const byte of out) assert.equal(byte, 0, "静音输入不应产生非零样本");
});

await check("不足一帧的输入在 flush 时原样吐出", () => {
  const tiny = voiced(0.5).subarray(0, 400);
  const out = fromPcm16(stretch(tiny, 2));
  assert.equal(out.length, tiny.length, "极短输入不应被变速截断");
  for (let i = 0; i < tiny.length; i += 1) {
    assert.ok(Math.abs((out[i] ?? 0) - (tiny[i] ?? 0)) < 0.001, `第 ${i} 个样本被改写`);
  }
});

console.log(`p5-voice-stretch-smoke: ${checks} 项通过`);
