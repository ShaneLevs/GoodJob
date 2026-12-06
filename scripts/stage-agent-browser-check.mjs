#!/usr/bin/env node
//
// scripts/stage-agent-browser.mjs 的纯函数断言：不起网络、不碰仓库 node_modules，
// 只在临时目录里搭出两代 npm 包布局，验证路径解析与诊断信息。
//
//   node scripts/stage-agent-browser-check.mjs
//
// 覆盖：
// 1. 0.39 布局（agent-browser/bin/ 里直接有原生二进制）优先命中；
// 2. 0.45 布局：bin/ 只有本机架构时，另一架构回落到 .pnpm 里的平台包；
// 3. Windows 用 agent-browser.exe，arm64 回退 x64 平台包；
// 4. linux musl 映射到 cli-linux-<arch>-musl 且文件名带 musl；
// 5. 两处都没有时，把两条候选路径和需要的平台包版本号都报出来。

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { binaryCandidates, platformPackage, resolveBinarySource } from "./stage-agent-browser.mjs";

const tmpRoots = [];
function fixture(build) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "stage-agent-browser-"));
  tmpRoots.push(root);
  build(root);
  return root;
}

function touch(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "#!/bin/sh\necho agent-browser 0.45.0\n");
}

function packageManifest(root, agentBrowserVersion = "0.45.0") {
  const dir = path.join(root, "node_modules", "agent-browser");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "agent-browser", version: agentBrowserVersion }),
  );
}

/** 0.39：原生二进制就在 agent-browser/bin/。 */
{
  const root = fixture((dir) => {
    packageManifest(dir, "0.39.2");
    touch(path.join(dir, "node_modules", "agent-browser", "bin", "agent-browser-darwin-x64"));
  });
  const resolved = resolveBinarySource({ projectRoot: root, platform: "darwin", arch: "x64", isMusl: false });
  assert.equal(
    resolved.path,
    path.join(root, "node_modules", "agent-browser", "bin", "agent-browser-darwin-x64"),
    "0.39 布局应直接命中 agent-browser/bin",
  );
  assert.equal(resolved.layout, "agent-browser/bin");
  console.log("ok  0.39 布局走 agent-browser/bin");
}

/** 0.45：bin/ 只有本机架构，x64 在 .pnpm 的平台包里。 */
{
  const root = fixture((dir) => {
    packageManifest(dir);
    touch(path.join(dir, "node_modules", "agent-browser", "bin", "agent-browser-darwin-arm64"));
    touch(
      path.join(
        dir,
        "node_modules/.pnpm/@agent-browser+cli-darwin-x64@0.45.0/node_modules/@agent-browser/cli-darwin-x64/bin",
        "agent-browser",
      ),
    );
  });
  const x64 = resolveBinarySource({ projectRoot: root, platform: "darwin", arch: "x64", isMusl: false });
  assert.equal(
    x64.path,
    path.join(
      root,
      "node_modules/.pnpm/@agent-browser+cli-darwin-x64@0.45.0/node_modules/@agent-browser/cli-darwin-x64/bin/agent-browser",
    ),
    "0.45 的 x64 二进制应回落到 .pnpm 平台包",
  );
  assert.match(x64.layout, /\.pnpm/);

  const arm64 = resolveBinarySource({ projectRoot: root, platform: "darwin", arch: "arm64", isMusl: false });
  assert.equal(
    arm64.path,
    path.join(root, "node_modules", "agent-browser", "bin", "agent-browser-darwin-arm64"),
    "0.45 的本机架构仍从 agent-browser/bin 取（postinstall 硬链接）",
  );
  console.log("ok  0.45 双架构分别落到 bin/ 与 .pnpm 平台包");
}

/** 平台包没有嵌到 .pnpm 而是被提升安装时也能找到。 */
{
  const root = fixture((dir) => {
    packageManifest(dir);
    touch(
      path.join(dir, "node_modules", "@agent-browser", "cli-darwin-x64", "bin", "agent-browser"),
    );
  });
  const resolved = resolveBinarySource({ projectRoot: root, platform: "darwin", arch: "x64", isMusl: false });
  assert.equal(
    resolved.path,
    path.join(root, "node_modules", "@agent-browser", "cli-darwin-x64", "bin", "agent-browser"),
  );
  console.log("ok  提升安装的平台包可命中");
}

/** Windows：.exe 后缀，arm64 走官方的 x64 包。 */
{
  assert.deepEqual(platformPackage("win32", "x64", false), {
    name: "@agent-browser/cli-win32-x64-msvc",
    file: "agent-browser.exe",
  });
  assert.deepEqual(platformPackage("win32", "arm64", false), {
    name: "@agent-browser/cli-win32-x64-msvc",
    file: "agent-browser.exe",
  });
  const root = fixture((dir) => {
    packageManifest(dir);
    touch(
      path.join(
        dir,
        "node_modules/.pnpm/@agent-browser+cli-win32-x64-msvc@0.45.0/node_modules/@agent-browser/cli-win32-x64-msvc/bin",
        "agent-browser.exe",
      ),
    );
  });
  const resolved = resolveBinarySource({ projectRoot: root, platform: "win32", arch: "x64", isMusl: false });
  assert.equal(resolved.name, "agent-browser-win32-x64.exe");
  assert.match(resolved.path, /cli-win32-x64-msvc[/\\]bin[/\\]agent-browser\.exe$/);
  console.log("ok  Windows 用 .exe 与 win32-x64-msvc 平台包");
}

/** linux musl：包名与落盘文件名都带 musl。 */
{
  assert.deepEqual(platformPackage("linux", "x64", true), {
    name: "@agent-browser/cli-linux-x64-musl",
    file: "agent-browser",
  });
  const root = fixture((dir) => {
    packageManifest(dir);
    touch(
      path.join(
        dir,
        "node_modules/.pnpm/@agent-browser+cli-linux-x64-musl@0.45.0/node_modules/@agent-browser/cli-linux-x64-musl/bin",
        "agent-browser",
      ),
    );
  });
  const resolved = resolveBinarySource({ projectRoot: root, platform: "linux", arch: "x64", isMusl: true });
  assert.equal(resolved.name, "agent-browser-linux-musl-x64");
  assert.match(resolved.path, /cli-linux-x64-musl/);
  console.log("ok  linux musl 映射到 cli-linux-<arch>-musl");
}

/** store 里同时留着旧版本平台包时，优先取 agent-browser 自己钉的那个版本。 */
{
  const root = fixture((dir) => {
    packageManifest(dir);
    for (const version of ["0.39.2", "0.45.0"]) {
      touch(
        path.join(
          dir,
          `node_modules/.pnpm/@agent-browser+cli-darwin-x64@${version}/node_modules/@agent-browser/cli-darwin-x64/bin`,
          "agent-browser",
        ),
      );
    }
  });
  const { candidates } = binaryCandidates({ projectRoot: root, platform: "darwin", arch: "x64", isMusl: false });
  const pnpmPaths = candidates.filter((candidate) => candidate.layout.includes(".pnpm"));
  assert.equal(pnpmPaths.length, 2);
  assert.match(pnpmPaths[0].path, /cli-darwin-x64@0\.45\.0/, "同版本平台包要排在前面");
  console.log("ok  .pnpm 里多版本时优先 agent-browser 钉住的版本");
}

/** 两处都没有：诊断信息要同时给出两条候选路径与需要的平台包版本。 */
{
  const root = fixture((dir) => packageManifest(dir));
  const resolved = resolveBinarySource({ projectRoot: root, platform: "darwin", arch: "x64", isMusl: false });
  assert.equal(resolved.path, undefined);
  assert.equal(resolved.pkg.name, "@agent-browser/cli-darwin-x64");
  assert.equal(resolved.spec, "@agent-browser/cli-darwin-x64@0.45.0");
  const { candidates } = binaryCandidates({ projectRoot: root, platform: "darwin", arch: "x64", isMusl: false });
  assert.equal(
    candidates[0].path,
    path.join(root, "node_modules", "agent-browser", "bin", "agent-browser-darwin-x64"),
  );
  assert.ok(
    candidates.some((candidate) => candidate.path.includes("cli-darwin-x64" + path.sep + "bin")),
    "候选里要有平台包路径",
  );
  console.log("ok  找不到时给出两条候选路径与所需平台包");
}

for (const root of tmpRoots) fs.rmSync(root, { recursive: true, force: true });
console.log("\nstage-agent-browser 断言全部通过");
