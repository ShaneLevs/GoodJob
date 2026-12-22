/**
 * P5 火山引擎语音设置冒烟（jiti 直跑真实 VoiceSettingsStore + electron 桩）：
 *
 * - 默认仍是百炼；
 * - 切到火山引擎：接入域名置空、模型 / 音色预选最新 3.0、ASR 预选 2.0；
 * - 火山引擎只配 Key 就算 ready（不需要接入域名）；
 * - 两个供应商的 Key 分开保存：切回百炼仍能解出原来的 Key；
 * - providerFor 按 TTS / ASR 各自返回当前供应商。
 *
 * 运行：node scripts/p5-volc-settings-smoke.mjs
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

const { VoiceSettingsStore, VOICE_DEFAULTS } = await jiti.import("../src/main/stores/voice.ts");
const { rootPaths } = await jiti.import("../src/main/workspace/paths.ts");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-volc-voice-"));
const root = rootPaths(tmp);
fs.mkdirSync(root.workspaces, { recursive: true });

let checks = 0;
async function check(name, fn) {
  await fn();
  checks += 1;
  console.log(`  ✓ ${name}`);
}

console.log("火山引擎语音设置冒烟");

const store = new VoiceSettingsStore(root);

await check("默认仍是百炼", async () => {
  const settings = await store.toPublic();
  assert.equal(settings.tts.provider, "bailian");
  assert.equal(store.providerFor("tts"), "bailian");
});

await check("百炼 Key 落盘后切到火山引擎：默认模型 / 音色预选最新", async () => {
  await store.save({ tts: { apiKey: "sk-bailian-tts" }, asr: { apiKey: "sk-bailian-asr" } });
  const settings = await store.save({ tts: { provider: "volcengine" } });
  assert.equal(settings.tts.provider, "volcengine");
  assert.equal(settings.tts.endpoint, "");
  assert.equal(settings.tts.model, VOICE_DEFAULTS.volcengine.ttsModel);
  assert.equal(settings.tts.voice, VOICE_DEFAULTS.volcengine.ttsVoice);
  assert.equal(settings.tts.speed, VOICE_DEFAULTS.volcengine.ttsSpeed);
  // 切到火山引擎时没有 Key，不能直接用。
  assert.equal(settings.tts.hasApiKey, false);
  assert.equal(settings.ready.tts, false);
});

await check("火山引擎只配 Key 就 ready；ASR 预选固定模型", async () => {
  const settings = await store.save({
    tts: { apiKey: "volc-tts-key" },
    asr: { provider: "volcengine", apiKey: "volc-asr-key" },
  });
  assert.equal(settings.tts.hasApiKey, true);
  assert.equal(settings.tts.endpoint, "");
  assert.equal(settings.ready.tts, true);
  assert.equal(settings.asr.provider, "volcengine");
  assert.equal(settings.asr.model, VOICE_DEFAULTS.volcengine.asrModel);
  assert.equal(settings.asr.endpoint, "");
  assert.equal(settings.ready.asr, true);
  assert.equal(settings.ready.interview, true);
  assert.equal((await store.resolveTts()).apiKey, "volc-tts-key");
  assert.equal((await store.resolveAsr()).apiKey, "volc-asr-key");
});

await check("切回百炼：恢复原来的模型 / 音色与 Key", async () => {
  const settings = await store.save({ tts: { provider: "bailian" } });
  assert.equal(settings.tts.provider, "bailian");
  assert.equal(settings.tts.endpoint, VOICE_DEFAULTS.endpoint);
  assert.equal(settings.tts.model, VOICE_DEFAULTS.ttsModel);
  assert.equal(settings.tts.voice, VOICE_DEFAULTS.ttsVoice);
  assert.equal(settings.tts.speed, VOICE_DEFAULTS.ttsSpeed);
  assert.equal(settings.tts.hasApiKey, true);
  assert.equal((await store.resolveTts()).apiKey, "sk-bailian-tts");
});

await check("providerFor 按 TTS / ASR 各自返回，互不影响", async () => {
  assert.equal(store.providerFor("tts"), "bailian");
  assert.equal(store.providerFor("asr"), "volcengine");
});

await check("落盘文件不出现火山引擎明文 Key", () => {
  const raw = fs.readFileSync(root.voice, "utf8");
  assert.equal(raw.includes("volc-tts-key"), false);
  assert.equal(raw.includes("volc-asr-key"), false);
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n通过：${checks} 项检查。`);
