/**
 * P43 配置分享冒烟（jiti 直跑 src/main TS 源码 + electron 桩，不启动窗口）：
 *
 * - 导出 = 模型（含 Key）+ 语音（含 Key）编成一段 `GJ1.` 字符串：足够短、不含明文 Key / 供应商名；
 * - 新环境导入后模型默认选择、模型 Key、语音 TTS / ASR 配置与 Key 都可用，落盘仍是密文；
 * - 导入不覆盖 / 复用本地已有供应商 id，恶意同 id 条目会拿到新 id（不把本机 Key 引到新端点）；
 * - 篡改字符串 / 错误前缀 / 非 https Base URL / 坏语音域名都被拒绝；
 * - 无配置导出为空（store 返回 null）。
 *
 * 运行：node scripts/p43-config-share-smoke.mjs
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

const { ModelsStore } = await jiti.import("../src/main/stores/models.ts");
const { VoiceSettingsStore } = await jiti.import("../src/main/stores/voice.ts");
const { rootPaths } = await jiti.import("../src/main/workspace/paths.ts");
const { encodeConfigBundle, decodeConfigBundle } = await jiti.import(
  "../src/main/services/config-bundle.ts",
);

function makeRoot(tag) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `goodjob-config-share-${tag}-`));
  const root = rootPaths(tmp);
  fs.mkdirSync(root.workspaces, { recursive: true });
  return root;
}

let checks = 0;
async function check(name, fn) {
  await fn();
  checks += 1;
  console.log(`  ✓ ${name}`);
}

console.log("配置分享冒烟");

const roster = [
  {
    id: "p-1",
    name: "开放中继",
    protocol: "openai-chat",
    baseURL: "https://relay.example.com/v1",
    enabled: true,
    apiKey: "sk-model-share-secret",
    models: [
      {
        id: "gpt-test",
        name: "GPT Test",
        enabled: true,
        contextWindow: 131072,
        maxOutputTokens: 32768,
        reasoning: true,
        toolCall: true,
        inputModalities: ["text", "image"],
        outputModalities: ["text"],
      },
    ],
  },
];

await check("空配置导出为 null（不产生空分享串）", async () => {
  const root = makeRoot("empty");
  const models = new ModelsStore(root);
  const voice = new VoiceSettingsStore(root);
  assert.equal(await models.exportConfig(), null);
  assert.equal(await voice.exportConfig(), null);
});

const sourceRoot = makeRoot("source");
const sourceModels = new ModelsStore(sourceRoot);
const sourceVoice = new VoiceSettingsStore(sourceRoot);
await sourceModels.save({
  providers: roster,
  defaultModel: { providerId: "p-1", modelId: "gpt-test" },
  subagentModel: null,
});
await sourceVoice.save({
  tts: {
    provider: "volcengine",
    model: "seed-tts-test",
    voice: "zh_female_test",
    apiKey: "sk-voice-tts-secret",
  },
  asr: {
    provider: "assemblyai",
    model: "u3-rt-test",
    apiKey: "sk-voice-asr-secret",
  },
});
// 切换供应商会重置语速；再存一次把语速调成 1.25，验证导出 / 导入保留该字段。
await sourceVoice.save({ tts: { voice: "zh_female_test", speed: 1.25 }, asr: { model: "u3-rt-test" } });

let token = "";
await check("导出字符串足够短且不含明文 Key / 供应商名", async () => {
  const bundle = {
    models: await sourceModels.exportConfig(),
    voice: await sourceVoice.exportConfig(),
  };
  token = encodeConfigBundle(bundle);
  assert.ok(token.startsWith("GJ1."));
  assert.ok(/^GJ1\.[A-Za-z0-9_-]+$/.test(token));
  assert.ok(token.length < 900, `字符串长度 ${token.length} 偏长`);
  assert.equal(token.includes("sk-model-share-secret"), false);
  assert.equal(token.includes("sk-voice-tts-secret"), false);
  assert.equal(token.includes("开放中继"), false);
});

await check("解码还原模型与语音结构", async () => {
  const bundle = decodeConfigBundle(token);
  assert.equal(bundle.models.providers.length, 1);
  assert.equal(bundle.models.providers[0].apiKey, "sk-model-share-secret");
  assert.equal(bundle.models.defaultModel.modelId, "gpt-test");
  assert.equal(bundle.voice.tts.provider, "volcengine");
  assert.equal(bundle.voice.tts.speed, 1.25);
  assert.equal(bundle.voice.asr.provider, "assemblyai");
  assert.equal(bundle.voice.asr.apiKey, "sk-voice-asr-secret");
});

await check("全新环境导入后模型 / 语音都能直接用（落盘仍是密文）", async () => {
  const targetRoot = makeRoot("fresh");
  const models = new ModelsStore(targetRoot);
  const voice = new VoiceSettingsStore(targetRoot);
  const bundle = decodeConfigBundle(token);
  const modelStats = await models.importConfig(bundle.models);
  const voiceStats = await voice.importConfig(bundle.voice);
  assert.equal(modelStats.providers, 1);
  assert.equal(modelStats.models, 1);
  assert.equal(modelStats.keys, 1);
  assert.equal(voiceStats.keys, 2);

  const publicModels = await models.toPublic();
  assert.equal(publicModels.providers.length, 1);
  assert.equal(publicModels.providers[0].hasApiKey, true);
  assert.equal("apiKey" in publicModels.providers[0], false, "公开结构不能带明文 Key");
  const active = await models.resolveActive();
  assert.equal(active.apiKey, "sk-model-share-secret");
  assert.equal(active.baseURL, "https://relay.example.com/v1");
  assert.equal(active.modelId, "gpt-test");

  const tts = await voice.resolveTts();
  const asr = await voice.resolveAsr();
  assert.equal(tts.apiKey, "sk-voice-tts-secret");
  assert.equal(tts.voice, "zh_female_test");
  assert.equal(tts.speed, 1.25);
  assert.equal(asr.apiKey, "sk-voice-asr-secret");
  assert.equal(asr.model, "u3-rt-test");

  const publicVoice = await voice.toPublic();
  assert.equal(publicVoice.ready.interview, true);
  assert.equal(JSON.stringify(publicVoice).includes("sk-voice"), false);
  assert.equal(fs.readFileSync(targetRoot.models, "utf8").includes("sk-model-share-secret"), false);
  assert.equal(fs.readFileSync(targetRoot.voice, "utf8").includes("sk-voice-tts-secret"), false);
});

await check("导入不改本地已有供应商 / Key，也不复用它的 id", async () => {
  const localRoot = makeRoot("local");
  const models = new ModelsStore(localRoot);
  await models.save({
    providers: [
      {
        id: "p-1",
        name: "本地自有",
        protocol: "openai-chat",
        baseURL: "https://local.example.com/v1",
        enabled: true,
        apiKey: "sk-local-secret",
        models: [
          {
            id: "gpt-test",
            name: "GPT Test",
            enabled: true,
            contextWindow: 131072,
            maxOutputTokens: 32768,
            inputModalities: ["text"],
            outputModalities: ["text"],
          },
        ],
      },
    ],
  });
  const bundle = decodeConfigBundle(token);
  await models.importConfig({ ...bundle.models, defaultModel: null, subagentModel: null });

  const publicModels = await models.toPublic();
  assert.equal(publicModels.providers.length, 2);
  const local = publicModels.providers.find((item) => item.id === "p-1");
  assert.equal(local.baseURL, "https://local.example.com/v1", "本地供应商端点不能被改写");
  assert.equal(local.name, "本地自有");
  const localResolved = await models.resolveModel("p-1", "gpt-test");
  assert.equal(localResolved.apiKey, "sk-local-secret");

  const imported = publicModels.providers.find((item) => item.id !== "p-1");
  assert.ok(imported !== undefined);
  assert.equal(imported.baseURL, "https://relay.example.com/v1");
  const importedResolved = await models.resolveModel(imported.id, "gpt-test");
  assert.equal(importedResolved.apiKey, "sk-model-share-secret");
});

await check("篡改 / 截断 / 错误前缀 / 非法内容被拒绝", async () => {
  const flipped = `${token.slice(0, -1)}${token.at(-1) === "A" ? "B" : "A"}`;
  assert.throws(() => decodeConfigBundle(flipped), /不完整或被修改/);
  assert.throws(() => decodeConfigBundle(token.slice(0, -10)), /不完整|被修改|格式/);
  assert.throws(() => decodeConfigBundle("sk-1234567890"), /不是 GoodJob 的配置分享字符串/);
  assert.throws(() => decodeConfigBundle("GJ1.@@@@"), /不完整|格式/);
  assert.throws(() => decodeConfigBundle(""), /先粘贴/);
});

await check("导入校验拒绝 http 远端 Base URL 与非法语音域名", async () => {
  const targetRoot = makeRoot("guard");
  const models = new ModelsStore(targetRoot);
  const voice = new VoiceSettingsStore(targetRoot);
  const bundle = decodeConfigBundle(token);

  const insecure = {
    ...bundle.models,
    providers: [{ ...bundle.models.providers[0], baseURL: "http://evil.example.com/v1" }],
  };
  await assert.rejects(() => models.importConfig(insecure), /必须使用 https/);

  const local = {
    ...bundle.models,
    providers: [{ ...bundle.models.providers[0], baseURL: "http://localhost:11434/v1" }],
  };
  const ok = await models.importConfig(local);
  assert.equal(ok.providers, 1);

  const badVoice = {
    ...bundle.voice,
    tts: { ...bundle.voice.tts, provider: "bailian", endpoint: "https://evil.example.com/path" },
  };
  await assert.rejects(() => voice.importConfig(badVoice), /语音接入域名不合法/);
});

console.log(`\n全部通过（${checks} 项）`);
