#!/usr/bin/env node
//
// 打包前的 agent-browser 二进制 staging（docs/BROWSER-AGENT.md §4）：
// 把 node_modules 里**目标平台**的原生二进制拷到 resources/agent-browser/，
// 供 electron-builder 的 extraResources 带进安装包 —— 只带要发的架构（≈9–16MB/个），
// 不把整包 7 个平台（≈72MB）塞进 asar。
//
//   node scripts/stage-agent-browser.mjs                 # 只本机架构，拷贝 + 校验 --version
//   node scripts/stage-agent-browser.mjs --arch x64,arm64 # CI 在一台机器上打两个架构
//
// dist:mac / dist:dir 之前跑一次即可（electron-builder.yml 已配置 extraResources
// 指向 resources/agent-browser；运行时 main 进程从 process.resourcesPath 找它）。
//
// 两代 npm 包布局（agent-browser 0.39 → 0.45）：
//   0.39  原生二进制在 npm 包里：node_modules/agent-browser/bin/<name>（darwin 两个架构都在）
//   0.45  原生二进制拆到平台包：@agent-browser/cli-<os>-<arch>/bin/agent-browser，
//        npm 包的 bin/ 只留本机架构那一份（postinstall 硬链接）。
// 所以老路径找不到时按平台包（含 pnpm 的 .pnpm 目录）再找一次；两个架构都要打时，
// 另一架构的平台包由 pnpm-workspace.yaml 的 supportedArchitectures 装上。

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** 与 main/browser/automation/cli.ts 和 npm 包 postinstall 的 platformKey 规则一致。 */
export function binaryName(platform = process.platform, arch = process.arch, isMusl = false) {
  const ext = platform === "win32" ? ".exe" : "";
  const osKey = isMusl ? "linux-musl" : platform;
  // Windows 没有 arm64 原生构建，官方回退到 x64（系统自带模拟）。
  const effectiveArch = platform === "win32" && arch === "arm64" ? "x64" : arch;
  return `agent-browser-${osKey}-${effectiveArch}${ext}`;
}

/** 平台包的包名（0.45 布局）与包内可执行文件名。 */
export function platformPackage(platform = process.platform, arch = process.arch, isMusl = false) {
  if (platform === "win32") {
    return { name: "@agent-browser/cli-win32-x64-msvc", file: "agent-browser.exe" };
  }
  if (platform === "linux") {
    const libc = isMusl ? "musl" : "gnu";
    return { name: `@agent-browser/cli-linux-${arch}-${libc}`, file: "agent-browser" };
  }
  return { name: `@agent-browser/cli-${platform}-${arch}`, file: "agent-browser" };
}

export function hostLibc() {
  if (process.platform !== "linux") return false;
  try {
    return fs.readFileSync("/proc/self/maps", "utf8").includes("/ld-musl-");
  } catch {
    return fs.existsSync("/lib/ld-musl-x86_64.so.1") || fs.existsSync("/lib/ld-musl-aarch64.so.1");
  }
}

/** 读 agent-browser 自己声明的版本（用于优先挑同一个版本的平台包）。 */
function installedAgentBrowserVersion(projectRoot) {
  try {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(projectRoot, "node_modules", "agent-browser", "package.json"), "utf8"),
    );
    return typeof manifest.version === "string" ? manifest.version : null;
  } catch {
    return null;
  }
}

/**
 * 按优先级列出某个架构的原生二进制可能的落点（只算路径，不判断存在）。
 *
 * 顺序：
 *   1. npm 包 bin/ —— 0.39 布局；0.45 起本机架构由 postinstall 硬链接到这里；
 *   2. 直接依赖 / 提升安装的平台包；
 *   3. pnpm 的 .pnpm 虚拟目录（`@agent-browser+cli-darwin-x64@0.45.0`），
 *      与 agent-browser 同版本的排在前面（store 里可能留着旧版本）。
 */
export function binaryCandidates({
  projectRoot = root,
  platform = process.platform,
  arch = process.arch,
  isMusl = hostLibc(),
} = {}) {
  const name = binaryName(platform, arch, isMusl);
  const pkg = platformPackage(platform, arch, isMusl);
  const pnpmName = pkg.name.replace("/", "+");
  const pnpmDir = path.join(projectRoot, "node_modules", ".pnpm");

  const candidates = [
    { layout: "agent-browser/bin", path: path.join(projectRoot, "node_modules", "agent-browser", "bin", name) },
  ];

  const nested = path.join(projectRoot, "node_modules", ...pkg.name.split("/"), "bin", pkg.file);
  candidates.push({ layout: "平台包（直接安装）", path: nested });

  // pnpm 的目录名带版本号：@agent-browser+cli-darwin-x64@0.45.0
  if (fs.existsSync(pnpmDir)) {
    const pinned = installedAgentBrowserVersion(projectRoot);
    const entries = fs
      .readdirSync(pnpmDir)
      .filter((entry) => entry.startsWith(`${pnpmName}@`))
      .sort((a, b) => {
        const aPinned = pinned !== null && a === `${pnpmName}@${pinned}` ? 0 : 1;
        const bPinned = pinned !== null && b === `${pnpmName}@${pinned}` ? 0 : 1;
        return aPinned - bPinned || a.localeCompare(b);
      });
    for (const entry of entries) {
      const base = path.join(pnpmDir, entry, "node_modules", ...pkg.name.split("/"), "bin", pkg.file);
      candidates.push({ layout: `平台包（.pnpm ${entry}）`, path: base });
    }
  }

  return { name, pkg, candidates };
}

/** 返回第一个存在的源码路径；全都不存在时返回带诊断信息的失败结果。 */
export function resolveBinarySource(options = {}) {
  const { projectRoot = root } = options;
  const { name, pkg, candidates } = binaryCandidates(options);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate.path)) return { name, pkg, path: candidate.path, layout: candidate.layout };
  }
  const version =
    installedAgentBrowserVersion(projectRoot) ??
    (() => {
      try {
        const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, "package.json"), "utf8"));
        return (
          [manifest.devDependencies?.["agent-browser"], manifest.dependencies?.["agent-browser"]].find(
            (value) => typeof value === "string" && /^\d+\.\d+\.\d+/.test(value),
          ) ?? null
        );
      } catch {
        return null;
      }
    })();
  const spec = version ? `${pkg.name}@${version}` : pkg.name;
  return { name, pkg, spec, candidates };
}

function failureMessage({ name, pkg, spec, candidates }) {
  const lines = [`[stage-agent-browser] 找不到 ${name} 的原生二进制，试过：`];
  for (const candidate of candidates) lines.push(`  - ${candidate.path}`);
  lines.push("");
  lines.push(`需要平台包 ${spec}（其 bin/ 下是 ${pkg.file}）。`);
  lines.push("老版本（0.39）把它放在 agent-browser/bin/；0.45 起拆成平台包，");
  lines.push("npm 包的 bin/ 只留本机架构那一份。");
  lines.push("macOS 上为 x64 + arm64 打包时，pnpm-workspace.yaml 的 supportedArchitectures");
  lines.push("要同时装上 darwin-arm64 与 darwin-x64，然后重跑 pnpm install。");
  return lines.join("\n");
}

/** `--arch arm64` / `--arch x64,arm64`：CI 在一台机器上为两个架构打包时用。 */
export function requestedArches(argv = process.argv) {
  const index = argv.indexOf("--arch");
  if (index < 0) return [process.arch];
  const value = argv[index + 1] ?? "";
  return value
    .split(",")
    .map((arch) => arch.trim())
    .filter((arch) => arch !== "");
}

function stage({ projectRoot = root, platform = process.platform, arch, isMusl = hostLibc() }) {
  const resolved = resolveBinarySource({ projectRoot, platform, arch, isMusl });
  if (!resolved.path) {
    console.error(failureMessage(resolved));
    process.exit(1);
  }

  const stagedDir = path.join(projectRoot, "resources", "agent-browser");
  fs.mkdirSync(stagedDir, { recursive: true });
  const staged = path.join(stagedDir, resolved.name);

  fs.copyFileSync(resolved.path, staged);
  if (platform !== "win32") fs.chmodSync(staged, 0o755);

  // 只有本机架构能直接执行；跨架构打包时只拷贝，安装后冒烟以目标机为准。
  const version =
    arch === process.arch && platform === process.platform
      ? execFileSync(staged, ["--version"], { encoding: "utf8" }).trim()
      : "（跨架构，跳过运行校验）";

  console.log(`[stage-agent-browser] ${resolved.name}`);
  console.log(`  ${resolved.path}（${resolved.layout}）`);
  console.log(`  → ${staged}`);
  console.log(`  ${version}`);
}

// 被其它脚本 import 做断言时不执行 staging。
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const arch of requestedArches()) stage({ arch });
}
