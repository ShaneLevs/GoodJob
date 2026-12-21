/*
 * Signal Orb — adapted from React Bits
 * https://reactbits.dev/micro/signal-orb
 *
 * Copyright (c) 2026 David Haz — MIT + Commons Clause License Condition v1.0
 * https://github.com/DavidHDev/react-bits/blob/main/LICENSE.md
 *
 * 改动：去掉 listening 的额外光晕背景与画布径向渐变兜底（保持透明背景）；
 * color / highlight 支持传入 CSS 变量（如 `var(--primary)`），省略 highlight
 * 时由 color 向白色混合推导，主题色 / 深浅色切换时自动重新解析并同步到 shader。
 */
import { useEffect, useRef, type CSSProperties } from "react";

export type SignalOrbState = "idle" | "listening" | "thinking" | "speaking";

export interface SignalOrbProps {
  state?: SignalOrbState;
  /** 0–1 实时音量；也支持 getter 每帧读取（返回 null / undefined 时回退到内置节奏）。 */
  level?: number | (() => number | null | undefined);
  size?: number;
  /** 任意 CSS 颜色，或主题变量（如 `var(--primary)`）。 */
  color?: string;
  /** 高光颜色；省略时自动从 color 推导。 */
  highlight?: string;
  speed?: number;
  intensity?: number;
  sensitivity?: number;
  followPointer?: boolean;
  paused?: boolean;
  ariaLabel?: string;
  className?: string;
}

const rates: Record<SignalOrbState, number> = {
  idle: 0.065,
  listening: 0.44,
  thinking: 0.82,
  speaking: 0.94,
};

const FRAGMENT = `#version 300 es
precision highp float;
uniform float time;
uniform vec2 resolution;
uniform vec3 tint;
uniform vec3 light;
uniform vec2 cursor;
uniform vec4 motion;
uniform float intensity;
out vec4 color;

float grain(vec2 p) {
  vec3 q = fract(p.xyx * vec3(0.1031, 0.103, 0.0973));
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}

float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(grain(i), grain(i + vec2(1, 0)), f.x),
             mix(grain(i + vec2(0, 1)), grain(i + 1.0), f.x), f.y) - 0.5;
}

float haze(vec2 p) {
  mat2 m = mat2(1.69, 1.27, -1.27, 1.69);
  return noise(p) + 0.48 * noise(m*p) + 0.24 * noise(m*m*p) + 0.12 * noise(m*m*m*p);
}

float speechRipple(float a, float t, float energy) {
  float roll = sin(2.0*a + t*3.1 + 0.6*sin(2.4*t));
  float swell = sin(3.0*a - t*3.9 + 1.2*sin(1.9*t));
  float ripple = sin(5.0*a + t*5.8 + roll) + 0.5*sin(7.0*a - t*4.4 + swell);
  return (0.51 + 0.49*energy) * (0.038*roll + 0.045*swell + 0.019*ripple);
}

void main() {
  vec2 uv = gl_FragCoord.xy / resolution.x * 2.0 - 1.0;
  float t = time;
  float energy = motion.x, listen = motion.y, wave = motion.z, speak = motion.w;
  float small = 1.0 - smoothstep(36.0, 124.0, resolution.y);
  float radius = 0.84 + 0.024*listen + 0.006*sin(t*2.0) + energy*0.076 - 0.018*speak;
  float ripple = speechRipple(atan(uv.y, uv.x + 0.00001), t, energy);
  // speaking 的语音波纹更明显；listening 也给一点波纹，用户说话时球体会跟着起伏。
  ripple *= (speak + listen * 0.55) * smoothstep(0.0, 0.68, length(uv));
  float peak = max(0.0, radius + ripple - 0.92);
  radius += ripple - peak * peak / (peak + 0.07);

  vec2 p = uv / radius;
  float phase = (5.1 - small*0.4)*p.x - 3.2*t + 0.34*sin(p.x*2.4 + t*1.6) - cursor.x*0.7;
  float crest = sin(phase);
  float swell = 0.5 + 0.5*sin(2.2*t);
  p /= vec2(1.0 + wave*0.032, 1.0 - wave*0.059);
  p.y -= wave * (0.03 + 0.019*swell) * crest;
  float d = length(p) - 1.0;
  float aa = max(1.0/resolution.x, 0.5*fwidth(d));
  float coverage = 1.0 - smoothstep(-aa, aa, d);
  if (coverage <= 0.0) { color = vec4(0.0); return; }

  vec3 mist = mix(light, vec3(1.0), 0.65);
  vec3 deep = tint * vec3(0.17, 0.14, 0.28);
  float z = sqrt(max(0.0, 1.0 - dot(p, p)));
  float arc = 1.0 - z;
  vec2 q = p - cursor * vec2(0.12, 0.16) * z;
  q *= 1.0 + 0.80*arc;
  float angle = (0.18 + 0.24*sin(0.82*t) + (0.56 + speak*0.32)*z) * (1.0 - 0.63*wave);
  q = mat2(cos(angle), sin(angle), -sin(angle), cos(angle)) * q;
  float band = (0.23 + 0.094*swell) * sin(phase + 2.1*arc);
  q.y -= 0.54*arc;
  q.y += mix(0.24*sin(q.x*3.6 - t*1.3), -0.46*band, wave) - energy*0.22 + ripple*0.85;

  vec2 drift = vec2(haze(q*1.45 - vec2(t*0.42, 0.7)), haze(q*1.15 + vec2(2.0, t*0.36)));
  vec2 flow = q + 0.62*drift;
  float vapor = haze(flow*1.7 - vec2(0.31*t, 0.0));
  float wisps = haze(flow*vec2(2.6, 6.4) + vapor*0.78 - t*0.16);
  float h = q.y - 0.54*wave*band + (0.44*drift.y + 0.36*vapor + (1.0-small)*0.092*wisps)*(1.0 - 0.30*wave);

  float shade = 0.26*vapor + 0.35*drift.x - 0.18*drift.y;
  float offset = p.x + 0.27 + shade;
  float beam = exp(-1.85*offset*offset);
  float cloud = h + 0.072*wisps*(1.0-small) + 0.10*drift.y;
  float height = p.y + 0.61*drift.y + 0.15*vapor;
  vec3 air = mix(tint, light, 0.49 + 0.41*beam);
  vec3 sky = mix(air, tint*0.54, smoothstep(0.06, 1.57, height)*(0.77 + 0.23*wave));
  float density = smoothstep(-0.15, 0.28 + 0.06*wave, cloud);
  float scatter = smoothstep(-0.41, 0.16, h)*(1.0 - smoothstep(0.12, 0.68, cloud));
  sky = mix(sky, mist, (0.22 + 0.69*beam - 0.08*wave + 0.09*small)*scatter);

  float wake = p.y + 0.25 - 0.23*sin(phase + 0.84 + 2.3*arc) + 0.26*vapor;
  float fold = mix(h + 0.34 + 0.37*drift.x - 0.14*flow.x, wake, 0.55*wave);
  float front = smoothstep(-0.32, 0.13, fold);
  vec3 base = mix(deep, tint*0.94, smoothstep(-0.95, 0.0, h - shade));
  base = mix(base, light, 0.52*front*smoothstep(-0.45, 0.21, h + shade + 0.16));
  vec3 col = mix(base, sky, density);
  col = mix(col, deep, 0.44*(1.0-front));
  float layer = 1.0 - smoothstep(0.0, 0.21, abs(fold + 0.07*vapor));
  col = mix(col, light, layer*(0.035 + 0.20*beam));

  vec3 keyDir = normalize(vec3(-0.50, 0.58, 0.64) + vec3(cursor*0.14, 0.0));
  float key = dot(vec3(p, z), keyDir);
  float fill = smoothstep(-0.12, 0.98, dot(p, vec2(0.76, -0.65)));
  float rim = arc*arc;
  float diffuse = smoothstep(-0.18, 0.88, key + 0.10*shade);
  col *= 0.23 + 0.85*diffuse;
  col = mix(col, mist, 0.18*smoothstep(0.62, 1.0, key + 0.11*shade));
  col += tint * fill * (0.17 + 0.65*arc);
  col = mix(col, light, rim*(0.2 + 0.46*fill + 0.52*smoothstep(-0.31, 0.65, key)));
  col = pow(max(col, vec3(0.001)), vec3(1.0 / max(0.01, intensity)));
  col += (grain(gl_FragCoord.xy) - 0.5) * 0.068 * (1.0-small);
  color = vec4(clamp(col, 0.0, 1.0) * coverage, coverage);
}`;

const VERTEX = `#version 300 es
void main(){
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

function createProgram(gl: WebGL2RenderingContext) {
  const program = gl.createProgram();
  if (!program) return null;
  const attach = (type: number, source: string) => {
    const shader = gl.createShader(type);
    if (!shader) return;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  };
  attach(gl.VERTEX_SHADER, VERTEX);
  attach(gl.FRAGMENT_SHADER, FRAGMENT);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  gl.useProgram(program);
  return program;
}

type Rgb = [number, number, number];

const FALLBACK_TINT: Rgb = [40 / 255, 82 / 255, 245 / 255];

let probeContext: CanvasRenderingContext2D | null | undefined;

/** 把任意 CSS 颜色（含 `var(--primary)` / oklch）解析成 0–1 的 sRGB 分量。 */
function parseColor(rawValue: string, fallback: Rgb): Rgb {
  let raw = rawValue.trim();
  if (raw === "") return fallback;
  const varMatch = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.+))?\)$/i.exec(raw);
  if (varMatch !== null) {
    const value = getComputedStyle(document.documentElement)
      .getPropertyValue(varMatch[1] ?? "")
      .trim();
    raw = value !== "" ? value : (varMatch[2]?.trim() ?? "");
    if (raw.startsWith("var(")) return fallback;
  }
  if (probeContext === undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    probeContext = canvas.getContext("2d", { willReadFrequently: true });
  }
  const ctx = probeContext;
  if (!ctx) return fallback;
  const sentinel = "#010203";
  ctx.fillStyle = sentinel;
  ctx.fillStyle = raw;
  if (ctx.fillStyle === sentinel && raw.toLowerCase() !== sentinel) return fallback;
  ctx.clearRect(0, 0, 1, 1);
  ctx.fillStyle = raw;
  ctx.fillRect(0, 0, 1, 1);
  const data = ctx.getImageData(0, 0, 1, 1).data;
  return [(data[0] ?? 0) / 255, (data[1] ?? 0) / 255, (data[2] ?? 0) / 255];
}

function emptyUniforms(): Record<
  "time" | "intensity" | "resolution" | "tint" | "light" | "cursor" | "motion",
  WebGLUniformLocation | null
> {
  return {
    time: null,
    intensity: null,
    resolution: null,
    tint: null,
    light: null,
    cursor: null,
    motion: null,
  };
}

function mixToWhite([r, g, b]: Rgb, amount: number): Rgb {
  return [r + (1 - r) * amount, g + (1 - g) * amount, b + (1 - b) * amount];
}

export function SignalOrb({
  state = "thinking",
  level,
  size = 204,
  color = "var(--primary)",
  highlight,
  speed = 1,
  intensity = 1,
  sensitivity = 1,
  followPointer = true,
  paused = false,
  ariaLabel,
  className = "",
}: SignalOrbProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const settings = useRef({
    state,
    level,
    color,
    highlight,
    speed,
    intensity,
    sensitivity,
    followPointer,
    paused,
  });
  const update = useRef(() => {});
  useEffect(() => {
    settings.current = {
      state,
      level,
      color,
      highlight,
      speed,
      intensity,
      sensitivity,
      followPointer,
      paused,
    };
    update.current();
  }, [state, level, color, highlight, speed, intensity, sensitivity, followPointer, paused]);

  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const gl = el.getContext("webgl2", { antialias: false, depth: false });
    if (!gl) return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    let visible = true;
    let frame = 0;
    let previous = 0;
    let time = 0;
    let x = 0,
      y = 0,
      px = 0,
      py = 0;
    let program: WebGLProgram | null = null;
    let uniforms = emptyUniforms();
    let velocity = rates[settings.current.state] ?? rates.thinking;
    let listening = Number(settings.current.state === "listening");
    let thinking = Number(settings.current.state === "thinking");
    let speaking = Number(settings.current.state === "speaking");
    let energy = 0;
    let last = settings.current;
    const stop = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      previous = 0;
    };
    const paint = (now: number) => {
      frame = 0;
      if (!visible || !program) return;
      const opts = settings.current;
      const still = media.matches || opts.paused;
      const dt = previous ? Math.min(0.05, (now - previous) / 1000) : 0.016;
      const freeze = opts.paused && previous !== 0 && last.state === opts.state && last.level === opts.level;
      const k = still ? Number(!freeze) : 1 - Math.exp(-dt * 7.5);
      previous = now;
      last = opts;
      velocity += ((rates[opts.state] ?? rates.thinking) - velocity) * k;
      listening += (Number(opts.state === "listening") - listening) * k;
      thinking += (Number(opts.state === "thinking") - thinking) * k;
      speaking += (Number(opts.state === "speaking") - speaking) * k;
      const speech = 0.16 + 0.68 * Math.abs(Math.sin(8 * time) * Math.sin(5.4 * time + 0.72));
      const rawLevel = typeof opts.level === "function" ? opts.level() : opts.level;
      const signal =
        typeof rawLevel === "number" && Number.isFinite(rawLevel)
          ? rawLevel
          : speaking * speech + listening * (0.24 + 0.15 * Math.sin(time * 5));
      const amplitude = Math.max(0, Math.min(1, signal * opts.sensitivity));
      if (!freeze) energy += (amplitude - energy) * (still ? 1 : 1 - Math.exp(-dt * 16));
      if (!still) time += dt * velocity * opts.speed;
      px += ((opts.followPointer && !still ? x : 0) - px) * k;
      py += ((opts.followPointer && !still ? y : 0) - py) * k;
      gl.uniform1f(uniforms.time, time);
      gl.uniform2f(uniforms.cursor, px, py);
      gl.uniform4f(uniforms.motion, energy, listening, thinking, speaking);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (!still) frame = requestAnimationFrame(paint);
    };
    const sync = () => {
      if (!program) return;
      const opts = settings.current;
      gl.uniform1f(uniforms.intensity, opts.intensity);
      const tint = parseColor(opts.color, FALLBACK_TINT);
      const light =
        opts.highlight !== undefined && opts.highlight.trim() !== ""
          ? parseColor(opts.highlight, mixToWhite(tint, 0.58))
          : mixToWhite(tint, 0.58);
      gl.uniform3f(uniforms.tint, tint[0], tint[1], tint[2]);
      gl.uniform3f(uniforms.light, light[0], light[1], light[2]);
      if (visible && !frame) frame = requestAnimationFrame(paint);
    };
    const resize = () => {
      if (!program) return;
      const next = el.clientWidth;
      const density = next < 100 ? 3 : Math.min(devicePixelRatio, 2);
      const width = Math.max(1, Math.min(900, Math.round(next * density)));
      el.width = el.height = width;
      gl.viewport(0, 0, width, width);
      gl.uniform2f(uniforms.resolution, width, next);
      sync();
    };
    const init = () => {
      const linked = createProgram(gl);
      if (!linked) return;
      program = linked;
      uniforms = {
        time: gl.getUniformLocation(linked, "time"),
        intensity: gl.getUniformLocation(linked, "intensity"),
        resolution: gl.getUniformLocation(linked, "resolution"),
        tint: gl.getUniformLocation(linked, "tint"),
        light: gl.getUniformLocation(linked, "light"),
        cursor: gl.getUniformLocation(linked, "cursor"),
        motion: gl.getUniformLocation(linked, "motion"),
      };
      resize();
      el.dataset.ready = "";
    };
    const lost = (e: Event) => {
      e.preventDefault();
      stop();
      program = null;
      delete el.dataset.ready;
    };
    const move = (e: PointerEvent) => {
      if (!settings.current.followPointer || media.matches) return;
      const rect = el.getBoundingClientRect();
      x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      y = 1 - ((e.clientY - rect.top) / rect.height) * 2;
    };
    const leave = () => {
      x = y = 0;
    };
    const resizeObserver = new ResizeObserver(resize);
    const visibility = new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1]?.isIntersecting ?? false;
      if (visible) sync();
      else stop();
    });
    const themeObserver = new MutationObserver(sync);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-color", "style"],
    });
    init();
    update.current = sync;
    resizeObserver.observe(el);
    visibility.observe(el);
    media.addEventListener("change", sync);
    el.addEventListener("webglcontextlost", lost);
    el.addEventListener("webglcontextrestored", init);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    return () => {
      update.current = () => {};
      stop();
      themeObserver.disconnect();
      resizeObserver.disconnect();
      visibility.disconnect();
      media.removeEventListener("change", sync);
      el.removeEventListener("webglcontextlost", lost);
      el.removeEventListener("webglcontextrestored", init);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
      if (program) {
        gl.useProgram(null);
        gl.deleteProgram(program);
      }
    };
  }, []);

  return (
    <div
      role="img"
      aria-label={ariaLabel ?? `Assistant ${state}`}
      className={`group relative block aspect-square max-w-full rounded-full border-0 bg-transparent p-0 ${className}`}
      style={{ width: size, "--so-low": color, "--so-high": highlight ?? color } as CSSProperties}
    >
      <canvas ref={canvas} aria-hidden="true" className="relative block size-full" />
    </div>
  );
}
