/**
 * P27 在线更新缓存清理冒烟（纯函数级，jiti 直跑 main 侧 TS，不启动 Electron）。
 *
 * 覆盖：
 * 1. app-update.yml 解析 updaterCacheDirName，拒绝路径穿越类目录名；
 * 2. 下载完成写入版本标记；
 * 3. 当前版本与标记一致（更新已安装）时清空整个更新缓存目录；
 * 4. 版本不一致 / 无标记 / 标记损坏时保留缓存，不误删待安装的安装包。
 *
 * 运行：node scripts/p27-updater-cache-smoke.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createJiti } from "../node_modules/.pnpm/jiti@2.7.0/node_modules/jiti/lib/jiti.mjs";

const here = new URL(".", import.meta.url).pathname;
const jiti = createJiti(here);
const {
  UPDATE_MARKER_FILE,
  cleanupInstalledUpdaterCache,
  parseUpdaterCacheDirName,
  recordDownloadedUpdate,
  sanitizeUpdaterCacheDirName,
} = await jiti.import("../src/main/services/updater-cache.ts");

let passed = 0;
const check = async (label, fn) => {
  await fn();
  passed += 1;
  console.log(`  ✓ ${label}`);
};

const tempCache = () => fs.mkdtempSync(path.join(os.tmpdir(), "goodjob-update-cache-"));
const seedCache = (dir, { markerVersion } = {}) => {
  fs.mkdirSync(path.join(dir, "pending"), { recursive: true });
  fs.writeFileSync(path.join(dir, "pending", "GoodJob-0.3.11-arm64-mac.zip"), "zip");
  fs.writeFileSync(path.join(dir, "update.zip"), "old zip");
  if (markerVersion !== undefined) {
    fs.writeFileSync(path.join(dir, UPDATE_MARKER_FILE), JSON.stringify({ version: markerVersion }));
  }
};

console.log("P27 在线更新缓存清理（纯函数级）");

await check("app-update.yml 解析 updaterCacheDirName 并拒绝越界目录名", () => {
  const yml = "owner: ShaneLevs\nrepo: GoodJob\nupdaterCacheDirName: goodjob-updater\n";
  assert.equal(parseUpdaterCacheDirName(yml), "goodjob-updater");
  assert.equal(parseUpdaterCacheDirName('updaterCacheDirName: "goodjob-updater"\r\n'), "goodjob-updater");
  assert.equal(parseUpdaterCacheDirName("owner: x\n"), null);
  assert.equal(parseUpdaterCacheDirName("updaterCacheDirName: ../evil\n"), null);
  assert.equal(sanitizeUpdaterCacheDirName("goodjob-updater"), "goodjob-updater");
  for (const bad of ["", ".", "..", "a/b", "a\\b", "../x"]) {
    assert.equal(sanitizeUpdaterCacheDirName(bad), null, `${JSON.stringify(bad)} 必须被拒绝`);
  }
});

await check("下载完成写入标记；版本不一致（尚未安装）时保留缓存", async () => {
  const dir = tempCache();
  seedCache(dir);
  await recordDownloadedUpdate(dir, "0.3.11");
  const marker = JSON.parse(fs.readFileSync(path.join(dir, UPDATE_MARKER_FILE), "utf8"));
  assert.equal(marker.version, "0.3.11");
  assert.equal(
    await cleanupInstalledUpdaterCache({ cacheDir: dir, appVersion: "0.3.10" }),
    false,
  );
  assert.equal(fs.existsSync(path.join(dir, "pending", "GoodJob-0.3.11-arm64-mac.zip")), true);
  assert.equal(fs.existsSync(path.join(dir, "update.zip")), true);
  fs.rmSync(dir, { recursive: true, force: true });
});

await check("版本一致（更新已安装）时清空整个缓存目录", async () => {
  const dir = tempCache();
  seedCache(dir, { markerVersion: "0.3.11" });
  assert.equal(
    await cleanupInstalledUpdaterCache({ cacheDir: dir, appVersion: "0.3.11" }),
    true,
  );
  assert.equal(fs.existsSync(dir), false, "整个 updater 缓存目录被删除");
});

await check("无标记 / 标记损坏 / 版本为空时不删任何东西", async () => {
  const noMarker = tempCache();
  seedCache(noMarker);
  assert.equal(
    await cleanupInstalledUpdaterCache({ cacheDir: noMarker, appVersion: "0.3.11" }),
    false,
  );
  assert.equal(fs.existsSync(path.join(noMarker, "pending", "GoodJob-0.3.11-arm64-mac.zip")), true);

  const corrupt = tempCache();
  seedCache(corrupt);
  fs.writeFileSync(path.join(corrupt, UPDATE_MARKER_FILE), "{not-json");
  assert.equal(
    await cleanupInstalledUpdaterCache({ cacheDir: corrupt, appVersion: "0.3.11" }),
    false,
  );
  assert.equal(fs.existsSync(corrupt), true);

  const missing = tempCache();
  assert.equal(
    await cleanupInstalledUpdaterCache({ cacheDir: missing, appVersion: "0.3.11" }),
    false,
  );
  assert.equal(
    await cleanupInstalledUpdaterCache({
      cacheDir: path.join(missing, "sub"),
      appVersion: "",
    }),
    false,
  );

  fs.rmSync(noMarker, { recursive: true, force: true });
  fs.rmSync(corrupt, { recursive: true, force: true });
  fs.rmSync(missing, { recursive: true, force: true });
});

console.log(`\n全部 ${passed} 项断言通过`);
