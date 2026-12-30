/*
 * PCM16 单声道流式变速（WSOLA：波形相似重叠相加，保持音高）。
 *
 * AssemblyAI Streaming TTS 没有语速参数，但返回标准 24kHz / 单声道 / 16-bit PCM：
 * 在推给 AOQ 外部播放流前把语速倍率折进时长，音高不变。纯 TS 无依赖；
 * 倍率 1.0 时调用方直接直通，不必构造本类。
 *
 * 做法：输出端按固定合成 hop（分析窗的一半）重叠相加 Hann 窗；每一帧的输入起点
 * 在「理想时钟」附近（± 窄搜索半径）找与上一帧自然延续波形最相似的位置，既保证
 * 总时长 = 输入时长 / speed，又让重叠区相干叠加不产生咔哒声。
 */

/** 24kHz 下的默认分析窗长（30ms）。 */
const DEFAULT_FRAME_MS = 30;
/** 相似度搜索半径占窗长的比例（10ms / 30ms）。 */
const SEARCH_RATIO = 1 / 3;
/** 分阶段搜索的粗步长（先粗扫、再在最佳点附近逐样本细化）。 */
const COARSE = 4;
const SILENCE_ENERGY = 1e-9;

export interface PcmTimeStretcherOptions {
  /** 目标语速倍率（>1 变快）；超出 0.5–2.0 会被夹到范围内。 */
  speed: number;
  /** 输入采样率，只用于推导窗长与搜索半径；默认 24000。 */
  sampleRate?: number;
  /** 分析窗长（样本数，偶数）；默认按 30ms 推导。 */
  frameSize?: number;
}

export class PcmTimeStretcher {
  private readonly speed: number;
  private readonly frame: number;
  private readonly hop: number;
  private readonly search: number;
  private readonly window: Float32Array;

  /** 输入样本（Float32，-1..1），只追加。 */
  private samples = new Float32Array(0);
  private filled = 0;
  /** 上一帧的输入起点；-1 表示还没合成第一帧。 */
  private prev = -1;
  /** 理想输入时钟（样本）：每合成一帧前进 hop * speed，决定总时长。 */
  private clock = 0;
  /** 重叠相加缓冲（长度 = frame）；前 hop 是待输出部分，后 hop 是下一帧的叠加位。 */
  private readonly overlap: Float32Array;
  /** 已攒好的输出块（PCM16LE）。 */
  private chunks: Uint8Array[] = [];

  constructor(options: PcmTimeStretcherOptions) {
    const rawSpeed = Number.isFinite(options.speed) ? options.speed : 1;
    this.speed = Math.min(2, Math.max(0.5, rawSpeed));
    const sampleRate =
      options.sampleRate !== undefined && options.sampleRate > 0 ? options.sampleRate : 24000;
    let frame =
      options.frameSize !== undefined && options.frameSize > 0
        ? Math.round(options.frameSize)
        : Math.round((sampleRate * DEFAULT_FRAME_MS) / 1000);
    frame = Math.max(64, frame);
    if (frame % 2 !== 0) frame += 1;
    this.frame = frame;
    this.hop = frame / 2;
    this.search = Math.max(1, Math.round(frame * SEARCH_RATIO));
    this.window = hannWindow(frame);
    this.overlap = new Float32Array(frame);
  }

  /** 喂入一段 24kHz / 单声道 / 16-bit PCM；返回当前可播放的变速后 PCM（可能为空）。 */
  push(pcm: Uint8Array): Uint8Array {
    this.appendPcm(pcm);
    this.process(null);
    return this.take();
  }

  /** 输入结束：补零合完尾部并输出剩余淡出，返回最后的 PCM。 */
  flush(): Uint8Array {
    if (this.prev < 0) {
      // 连一帧都不够：原样吐出，别丢音。
      if (this.filled > 0) {
        this.writeOutput(this.samples, 0, this.filled);
        this.filled = 0;
      }
      return this.take();
    }
    const realFilled = this.filled;
    // 末尾时钟附近还要读 natural 延续帧与候选窗，末尾越界按静音算。
    const pad = this.frame * 4 + this.search * 2 + this.hop;
    this.ensure(realFilled + pad);
    this.samples.fill(0, realFilled, realFilled + pad);
    this.filled = realFilled + pad;
    this.process(realFilled);
    // 最后一帧的后 hop 是窗的淡出半段：单独输出，平滑收尾。
    this.writeOutput(this.overlap, 0, this.hop);
    this.overlap.fill(0);
    return this.take();
  }

  /**
   * 处理能合成的帧。`limit === null` 为流式模式（数据不够就停）；
   * `limit` 为真实输入长度时为收尾模式（补零已加，时钟走过真实末尾即停）。
   */
  private process(limit: number | null): void {
    const N = this.frame;
    const H = this.hop;
    while (true) {
      if (this.prev < 0) {
        if (this.filled < N) break;
        this.emitFrame(0);
        this.prev = 0;
        this.clock = 0;
        continue;
      }
      const nextClock = this.clock + H * this.speed;
      const target = Math.round(nextClock);
      if (limit !== null && target >= limit) break;
      const naturalStart = this.prev + H;
      const delta = this.searchDelta();
      const need = Math.max(naturalStart, target + delta) + N;
      if (this.filled < need) break;
      const chosen = this.chooseStart(target, delta, naturalStart);
      this.emitFrame(chosen);
      this.prev = chosen;
      this.clock = nextClock;
    }
  }

  /**
   * 搜索半径：固定上限内，还要小于「目标位置与自然延续位置的间距」，否则 speed ≠ 1
   * 时搜到自然延续（自相关 = 1）会退化成原速；上限也约束每帧偏移不累计成时长漂移。
   */
  private searchDelta(): number {
    const distance = Math.abs(1 - this.speed) * this.hop;
    const step = this.hop * this.speed;
    return Math.max(
      0,
      Math.min(this.search, Math.floor(distance * 0.6), Math.floor(step * 0.35)),
    );
  }

  /** 在目标位置 ± delta 内选与自然延续帧（prev + hop 起 N 样本）最相似的帧起点。 */
  private chooseStart(target: number, delta: number, naturalStart: number): number {
    const N = this.frame;
    const from = Math.max(this.prev + 1, target - delta);
    const to = Math.min(target + delta, this.filled - N);
    if (from > to) return Math.max(0, Math.min(target, this.filled - N));
    let best = from;
    let bestScore = -Infinity;
    for (let pos = from; pos <= to; pos += COARSE) {
      const score = this.similarity(pos, naturalStart);
      if (score > bestScore) {
        bestScore = score;
        best = pos;
      }
    }
    const refineFrom = Math.max(from, best - COARSE + 1);
    const refineTo = Math.min(to, best + COARSE - 1);
    for (let pos = refineFrom; pos <= refineTo; pos += 1) {
      if (pos === best) continue;
      const score = this.similarity(pos, naturalStart);
      if (score > bestScore) {
        bestScore = score;
        best = pos;
      }
    }
    return best;
  }

  /** 候选帧与自然延续帧的归一化正相关（0..1 的余弦平方；反相 / 静音给 -1）。 */
  private similarity(pos: number, naturalStart: number): number {
    const src = this.samples;
    const end = pos + this.frame;
    let dot = 0;
    let energy = SILENCE_ENERGY;
    let j = naturalStart;
    for (let i = pos; i < end; i += 1, j += 1) {
      const x = src[i]!;
      const y = src[j]!;
      dot += x * y;
      energy += x * x;
    }
    if (dot <= 0) return -1;
    return (dot * dot) / energy;
  }

  /** 把输入 [start, start+frame) 加窗叠进 overlap，输出前 hop，后 hop 留给下一帧。 */
  private emitFrame(start: number): void {
    const N = this.frame;
    const H = this.hop;
    const src = this.samples;
    const win = this.window;
    const ol = this.overlap;
    for (let i = 0; i < N; i += 1) ol[i] = (ol[i] ?? 0) + src[start + i]! * win[i]!;
    this.writeOutput(ol, 0, H);
    for (let i = 0; i < H; i += 1) ol[i] = ol[i + H]!;
    ol.fill(0, H, N);
  }

  private appendPcm(pcm: Uint8Array): void {
    const count = pcm.byteLength >> 1;
    if (count <= 0) return;
    this.ensure(this.filled + count);
    const view = new DataView(pcm.buffer, pcm.byteOffset, count * 2);
    for (let i = 0; i < count; i += 1) {
      this.samples[this.filled + i] = view.getInt16(i * 2, true) / 32768;
    }
    this.filled += count;
  }

  /** Float32 [-1, 1] → PCM16LE，追加到输出块。 */
  private writeOutput(samples: Float32Array, start: number, count: number): void {
    if (count <= 0) return;
    const bytes = new Uint8Array(count * 2);
    const view = new DataView(bytes.buffer);
    for (let i = 0; i < count; i += 1) {
      const sample = samples[start + i] ?? 0;
      const clamped = Math.max(-1, Math.min(1, sample));
      view.setInt16(i * 2, Math.round(clamped * 32767), true);
    }
    this.chunks.push(bytes);
  }

  private take(): Uint8Array {
    if (this.chunks.length === 0) return new Uint8Array(0);
    if (this.chunks.length === 1) return this.chunks.pop()!;
    let length = 0;
    for (const chunk of this.chunks) length += chunk.byteLength;
    const out = new Uint8Array(length);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.byteLength;
    }
    this.chunks = [];
    return out;
  }

  private ensure(capacity: number): void {
    if (capacity <= this.samples.length) return;
    let next = this.samples.length === 0 ? 4096 : this.samples.length;
    while (next < capacity) next *= 2;
    const grown = new Float32Array(next);
    grown.set(this.samples.subarray(0, this.filled), 0);
    this.samples = grown;
  }
}

/** 周期 Hann 窗：w[n] + w[n + N/2] = 1，50% 重叠相加恒等。 */
function hannWindow(size: number): Float32Array {
  const out = new Float32Array(size);
  for (let n = 0; n < size; n += 1) {
    out[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / size);
  }
  return out;
}
