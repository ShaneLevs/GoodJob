import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { SkillRunPreview, SkillRunRequest } from "@shared/types";

/**
 * 用户 Skill 脚本执行器（main 侧）。
 *
 * 边界：
 * - 不限制脚本后缀；按扩展名映射解释器 → 文件首行 `#!` shebang → 直接执行（要求可执行位）。
 * - 模型只给 `name` + Skill 内相对 `script` + `args[]`；路径必须在 Skill 目录 realpath 之内。
 * - 不经 shell（`shell: false`），参数逐项传递，不展开 `;` / `$(...)`。
 * - 环境变量最小化（不带主进程 API Key 等敏感变量），cwd 为脚本所在目录，方便相对路径引用。
 * - 超时 / abort 杀掉整个进程组（POSIX `detached` + `kill(-pid)`，Windows `taskkill /T`）。
 */

export const SKILL_RUN_DEFAULT_TIMEOUT_MS = 60_000;
export const SKILL_RUN_MAX_TIMEOUT_MS = 10 * 60_000;
const MAX_OUTPUT_CHARS = 32_000;
const MAX_ARGS = 64;
const MAX_ARG_CHARS = 8_192;
const PREVIEW_MAX_BYTES = 32 * 1024;
const PREVIEW_MAX_LINES = 160;

export interface SkillRunResult {
  ok: boolean;
  exitCode: number | null;
  signal: string | null;
  durationMs: number;
  timedOut: boolean;
  aborted: boolean;
  commandLine: string;
  cwd: string;
  stdout: string;
  stderr: string;
}

interface CommandPlan {
  scriptRel: string;
  scriptAbs: string;
  cwd: string;
  command: string;
  /** 传给 command 的前置参数（解释器参数 + 脚本绝对路径），不含模型给的 args。 */
  prefixArgs: string[];
  shell: boolean;
}

const EXT_INTERPRETERS: Record<string, { bin: string; args?: string[] }> = {
  ".py": { bin: "python3" },
  ".pyw": { bin: "python3" },
  ".js": { bin: "node" },
  ".mjs": { bin: "node" },
  ".cjs": { bin: "node" },
  ".jsx": { bin: "node" },
  ".ts": { bin: "node" },
  ".mts": { bin: "node" },
  ".cts": { bin: "node" },
  ".sh": { bin: "sh" },
  ".bash": { bin: "bash" },
  ".zsh": { bin: "zsh" },
  ".rb": { bin: "ruby" },
  ".pl": { bin: "perl" },
  ".php": { bin: "php" },
  ".lua": { bin: "lua" },
  ".r": { bin: "Rscript" },
  ".ps1": { bin: "powershell", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"] },
  ".cmd": { bin: "cmd", args: ["/d", "/s", "/c"] },
  ".bat": { bin: "cmd", args: ["/d", "/s", "/c"] },
};

function isInside(base: string, candidate: string): boolean {
  const rel = path.relative(base, candidate);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function expandHome(value: string): string {
  return value.startsWith("~/") ? path.join(os.homedir(), value.slice(2)) : value;
}

/** 解释器查找目录：覆盖 GUI 启动时 PATH 过窄（缺 /opt/homebrew/bin、~/.local/bin 等）的情况。 */
function interpreterSearchDirs(envPath?: string): string[] {
  const dirs = new Set<string>();
  for (const entry of (envPath ?? process.env.PATH ?? "").split(path.delimiter)) {
    if (entry.trim() !== "") dirs.add(entry);
  }
  const home = os.homedir();
  for (const dir of [
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    `${home}/.local/bin`,
    `${home}/.pyenv/shims`,
    `${home}/.nvm/versions/node/current/bin`,
    `${home}/Library/Python/3.9/bin`,
  ]) {
    dirs.add(dir);
  }
  return [...dirs];
}

function findExecutable(bin: string, extraDirs: readonly string[] = []): string | null {
  if (bin.includes("/") || bin.includes(path.sep)) {
    const candidate = expandHome(bin);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return fs.realpathSync(candidate);
    } catch {
      return null;
    }
  }
  for (const dir of [...extraDirs, ...interpreterSearchDirs()]) {
    const candidate = path.join(dir, bin);
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // 继续找下一个目录
    }
  }
  return null;
}

/** 从 Skill 目录里的虚拟环境找 python（.venv/bin/python 或 .venv/Scripts/python.exe）。 */
function venvPython(skillDir: string): string | null {
  for (const rel of [".venv/bin/python3", ".venv/bin/python", ".venv/Scripts/python.exe"]) {
    const candidate = path.join(skillDir, rel);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // 继续
    }
  }
  return null;
}

function readShebang(scriptAbs: string): string[] | null {
  let fd: number;
  try {
    fd = fs.openSync(scriptAbs, "r");
  } catch {
    return null;
  }
  try {
    const buf = Buffer.alloc(512);
    const read = fs.readSync(fd, buf, 0, buf.length, 0);
    const firstLine = buf.subarray(0, read).toString("utf8").split(/\r?\n/, 1)[0] ?? "";
    if (!firstLine.startsWith("#!")) return null;
    const spec = firstLine.slice(2).trim();
    if (spec === "") return null;
    const tokens = spec.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((t) => t.replace(/^["']|["']$/g, "")) ?? [];
    return tokens.length > 0 ? tokens : null;
  } finally {
    fs.closeSync(fd);
  }
}

function shellQuote(value: string): string {
  if (value !== "" && /^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function formatCommandLine(command: string, args: readonly string[]): string {
  return [command, ...args].map(shellQuote).join(" ");
}

function assertArgs(args: readonly unknown[]): string[] {
  if (args.length > MAX_ARGS) throw new Error(`参数过多（最多 ${MAX_ARGS} 个，当前 ${args.length} 个）。`);
  return args.map((raw, index) => {
    if (typeof raw !== "string") throw new Error(`第 ${index + 1} 个参数必须是字符串。`);
    if (raw.includes("\0")) throw new Error(`第 ${index + 1} 个参数不能包含 NUL 字符。`);
    if (raw.length > MAX_ARG_CHARS) {
      throw new Error(`第 ${index + 1} 个参数超过 ${MAX_ARG_CHARS} 字符上限。`);
    }
    return raw;
  });
}

/** 解析 Skill 目录与脚本真实路径（拒绝软链接 / `..` 越界 / 目录 / SKILL.md 本身）。 */
export function resolveSkillScript(
  skillsRoot: string,
  rawName: string,
  rawScript: string,
): { skillDir: string; scriptAbs: string; scriptRel: string } {
  const name = rawName.trim();
  if (name === "" || name.includes("/") || name.includes("\\") || name.includes("..")) {
    throw new Error(`不合法的 Skill 名称：${rawName}`);
  }
  const skillPath = path.join(skillsRoot, name);
  let skillDir: string;
  try {
    skillDir = fs.realpathSync(skillPath);
  } catch {
    throw new Error(`用户 Skill「${name}」目录不存在。`);
  }
  const realSkillsRoot = fs.realpathSync(skillsRoot);
  if (!isInside(realSkillsRoot, skillDir)) throw new Error("Skill 目录不能通过软链接指向外部。");

  const relInput = rawScript.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (relInput === "" || path.isAbsolute(relInput) || relInput === "SKILL.md") {
    throw new Error(`不合法的脚本路径：${rawScript}（SKILL.md 不是脚本，请给出 Skill 内的脚本文件路径）`);
  }
  const candidate = path.resolve(skillDir, relInput);
  if (candidate === skillDir) throw new Error("脚本路径不能指向 Skill 目录本身。");
  let scriptAbs: string;
  try {
    scriptAbs = fs.realpathSync(candidate);
  } catch {
    throw new Error(`Skill「${name}」里找不到脚本「${relInput}」。`);
  }
  if (!isInside(skillDir, scriptAbs)) throw new Error(`脚本路径越出 Skill 目录，拒绝执行：${relInput}`);
  if (!fs.statSync(scriptAbs).isFile()) throw new Error(`目标不是文件：${relInput}`);
  return { skillDir, scriptAbs, scriptRel: path.relative(skillDir, scriptAbs).split(path.sep).join("/") };
}

/**
 * 计算启动命令（预览与真实执行共用同一份逻辑，保证审批卡片看到什么就跑什么）。
 */
export function planSkillRun(skillsRoot: string, request: SkillRunRequest): {
  plan: CommandPlan;
  preview: SkillRunPreview;
} {
  const { skillDir, scriptAbs, scriptRel } = resolveSkillScript(
    skillsRoot,
    request.name,
    request.script,
  );
  const args = assertArgs(request.args ?? []);
  const ext = path.extname(scriptAbs).toLowerCase();

  let command = "";
  let prefixArgs: string[] = [];

  const useInterpreter = (bin: string, leadArgs: readonly string[] = []): void => {
    // 优先找与脚本同目录下的虚拟环境 python；否则按系统常见位置找解释器。
    const resolved =
      bin === "python3" || bin === "python"
        ? (venvPython(skillDir) ?? findExecutable(bin))
        : findExecutable(bin);
    if (resolved === null) {
      throw new Error(
        `找不到解释器「${bin}」。请确认本机已安装该解释器（已在 PATH 与常见安装目录中查找），或换用其它脚本。`,
      );
    }
    command = resolved;
    prefixArgs = [...leadArgs, scriptAbs];
  };

  const extMapping = EXT_INTERPRETERS[ext];
  if (extMapping !== undefined) {
    useInterpreter(extMapping.bin, extMapping.args ?? []);
  } else {
    const shebang = readShebang(scriptAbs);
    if (shebang !== null && shebang.length > 0) {
      const tokens = shebang;
      const base = path.basename(tokens[0]!);
      if (base === "env" && tokens[1] !== undefined) {
        const rest = tokens.slice(1).filter((t) => t !== "-S");
        const binIndex = rest.findIndex((t) => !t.startsWith("-"));
        if (binIndex >= 0) useInterpreter(rest[binIndex]!, rest.slice(binIndex + 1));
      }
      if (command === "") {
        const resolvedBin = findExecutable(tokens[0]!);
        if (resolvedBin === null) {
          throw new Error(`脚本 shebang 指定的解释器「${tokens[0]}」不存在。`);
        }
        command = resolvedBin;
        prefixArgs = [...tokens.slice(1), scriptAbs];
      }
    } else {
      // 无扩展名 / 未知扩展名：可执行文件直接跑（要求 X_OK，不隐式交给 sh）
      try {
        fs.accessSync(scriptAbs, fs.constants.X_OK);
        command = scriptAbs;
        prefixArgs = [];
      } catch {
        throw new Error(
          `无法确定「${scriptRel}」的运行方式：没有可识别的扩展名或 #! shebang，且文件没有可执行权限。` +
            "请给脚本加上可识别的扩展名（如 .py / .sh / .js）或首行 #! shebang（并 chmod +x）。",
        );
      }
    }
  }

  // Windows 下 .cmd/.bat 不能 shell:false 直接 spawn，用 COMSPEC 拉起
  const needsCmdShell = process.platform === "win32" && (ext === ".cmd" || ext === ".bat");
  const spawnCommand = needsCmdShell ? (process.env.COMSPEC || "cmd.exe") : command;
  const spawnPrefixArgs = needsCmdShell
    ? ["/d", "/s", "/c", [command, ...prefixArgs, ...args].map((a) => `"${a}"`).join(" ")]
    : prefixArgs;
  const spawnArgs = [...spawnPrefixArgs, ...(needsCmdShell ? [] : args)];

  const scriptView = readScriptPreview(scriptAbs);
  const preview: SkillRunPreview = {
    skillName: request.name.trim(),
    script: scriptRel,
    scriptPath: scriptAbs,
    cwd: path.dirname(scriptAbs),
    command: spawnCommand,
    commandArgs: spawnArgs,
    args,
    commandLine: formatCommandLine(command, [...prefixArgs, ...args]),
    scriptPreview: scriptView.text,
    scriptTruncated: scriptView.truncated,
  };

  return {
    plan: {
      scriptRel,
      scriptAbs,
      cwd: path.dirname(scriptAbs),
      command: spawnCommand,
      prefixArgs: spawnPrefixArgs,
      shell: false,
    },
    preview,
  };
}

function readScriptPreview(file: string): { text: string; truncated: boolean } {
  let fd: number;
  try {
    fd = fs.openSync(file, "r");
  } catch {
    return { text: "（无法读取脚本源码）", truncated: false };
  }
  try {
    const buf = Buffer.alloc(PREVIEW_MAX_BYTES);
    const read = fs.readSync(fd, buf, 0, buf.length, 0);
    const slice = buf.subarray(0, read);
    if (slice.includes(0)) {
      return {
        text: "（二进制文件，不展示源码预览；上方列出的完整命令与参数仍会原样执行）",
        truncated: false,
      };
    }
    let truncated = isTruncatedSize(file);
    const allLines = slice.toString("utf8").split(/\r?\n/);
    if (allLines.length > PREVIEW_MAX_LINES) truncated = true;
    const shown = allLines.slice(0, PREVIEW_MAX_LINES).join("\n");
    return {
      text: truncated
        ? `${shown}\n…（源码较长，仅展示前 ${PREVIEW_MAX_LINES} 行；执行时运行完整脚本）`
        : shown,
      truncated,
    };
  } finally {
    fs.closeSync(fd);
  }
}

function isTruncatedSize(file: string): boolean {
  try {
    return fs.statSync(file).size > PREVIEW_MAX_BYTES;
  } catch {
    return false;
  }
}

function minimalEnv(cwd: string, extra: Record<string, string>): NodeJS.ProcessEnv {
  const dirs = interpreterSearchDirs().join(path.delimiter);
  const env: NodeJS.ProcessEnv = {
    PATH: dirs,
    HOME: os.homedir(),
    USERPROFILE: os.homedir(),
    LANG: "en_US.UTF-8",
    TMPDIR: os.tmpdir(),
    TEMP: os.tmpdir(),
    TMP: os.tmpdir(),
    SystemRoot: process.env.SystemRoot ?? "",
    COMSPEC: process.env.COMSPEC ?? "",
    PATHEXT: process.env.PATHEXT ?? "",
    GOODJOB_SCRIPT_CWD: cwd,
    ...extra,
  };
  return env;
}

function clipOutput(text: string): string {
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return `${text.slice(0, MAX_OUTPUT_CHARS)}\n…（输出过长，已截断，共 ${text.length} 字符）`;
}

function killTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) {
    try {
      child.kill("SIGKILL");
    } catch {
      // 已退出
    }
    return;
  }
  if (process.platform === "win32") {
    try {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", shell: false });
    } catch {
      // 忽略
    }
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // 已退出
    }
  }
}

/**
 * 执行一个 Skill 脚本。调用方必须先通过 `toolApproval` 拿到用户批准。
 * 返回结果字符串（给模型看）；审计由 `runSkillScript` 写运行日志。
 */
export async function executeSkillRun(
  skillsRoot: string,
  request: SkillRunRequest,
  options: {
    signal?: AbortSignal;
    timeoutMs?: number;
    workspaceId?: string;
    workspaceDir?: string;
    uploadsDir?: string;
    exportsDir?: string;
    extraEnv?: Record<string, string>;
  } = {},
): Promise<SkillRunResult> {
  const { plan } = planSkillRun(skillsRoot, request);
  const args = assertArgs(request.args ?? []);
  const fullArgs = [...plan.prefixArgs, ...(plan.shell ? [] : args)];
  const commandLine = formatCommandLine(plan.command, fullArgs);
  const timeoutMs = Math.min(
    Math.max(1_000, options.timeoutMs ?? SKILL_RUN_DEFAULT_TIMEOUT_MS),
    SKILL_RUN_MAX_TIMEOUT_MS,
  );

  const startedAt = Date.now();
  if (options.signal?.aborted) {
    return {
      ok: false,
      exitCode: null,
      signal: null,
      durationMs: 0,
      timedOut: false,
      aborted: true,
      commandLine,
      cwd: plan.cwd,
      stdout: "",
      stderr: "已中止（用户取消了本次对话）。",
    };
  }

  return new Promise<SkillRunResult>((resolve) => {
    const child = spawn(plan.command, fullArgs, {
      shell: plan.shell,
      cwd: plan.cwd,
      env: minimalEnv(plan.cwd, {
        ...(options.workspaceDir ? { GOODJOB_WORKSPACE_DIR: options.workspaceDir } : {}),
        ...(options.workspaceId ? { GOODJOB_WORKSPACE_ID: options.workspaceId } : {}),
        ...(options.uploadsDir ? { GOODJOB_UPLOADS_DIR: options.uploadsDir } : {}),
        ...(options.exportsDir ? { GOODJOB_EXPORTS_DIR: options.exportsDir } : {}),
        ...(options.extraEnv ?? {}),
      }),
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const finish = (result: Pick<SkillRunResult, "ok" | "exitCode" | "signal" | "timedOut" | "aborted"> & { stderr?: string }): void => {
      const stderrOut = result.stderr ?? stderr;
      const done = {
        ok: result.ok,
        exitCode: result.exitCode,
        signal: result.signal,
        timedOut: result.timedOut,
        aborted: result.aborted,
      };
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve({
        ...done,
        stdout: clipOutput(stdout),
        stderr: clipOutput(stderrOut),
        durationMs: Date.now() - startedAt,
        commandLine,
        cwd: plan.cwd,
      });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, timeoutMs);

    const onAbort = (): void => {
      aborted = true;
      killTree(child);
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout?.on("data", (chunk: Buffer) => {
      // 多留 1MB 内存缓冲上限，最终返回前再截断展示
      if (stdout.length < MAX_OUTPUT_CHARS * 8) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT_CHARS * 8) stderr += chunk.toString("utf8");
    });

    child.on("error", (error) => {
      finish({
        ok: false,
        exitCode: null,
        signal: null,
        timedOut,
        aborted,
        stderr: `${stderr}\n启动脚本失败：${error.message}`.trim(),
      });
    });

    child.on("close", (code, signal) => {
      const note = timedOut
        ? `（超过 ${Math.round(timeoutMs / 1000)} 秒超时上限，进程已被终止）`
        : aborted
          ? "（用户中止了本次运行，进程已被终止）"
          : "";
      const nextStderr = note === "" ? stderr : `${stderr}${stderr === "" || stderr.endsWith("\n") ? "" : "\n"}${note}`;
      finish({
        ok: code === 0 && !timedOut && !aborted,
        exitCode: code,
        signal,
        timedOut,
        aborted,
        stderr: nextStderr,
      });
    });
  });
}

/** 工具返回给模型的文本格式。 */
export function formatSkillRunResult(result: SkillRunResult): string {
  const status = result.aborted
    ? "已中止"
    : result.timedOut
      ? "超时终止"
      : result.ok
        ? "成功"
        : "失败";
  const parts = [
    `退出码：${String(result.exitCode ?? "—")}（${status}，${result.durationMs}ms）`,
    `执行命令（仅记录，不经 shell）：${result.commandLine}`,
    `工作目录：${result.cwd}`,
  ];
  if (result.stdout.trim() !== "") parts.push(`--- stdout ---\n${result.stdout.trimEnd()}`);
  if (result.stderr.trim() !== "") parts.push(`--- stderr ---\n${result.stderr.trimEnd()}`);
  if (result.stdout.trim() === "" && result.stderr.trim() === "") {
    parts.push("（脚本没有输出。若脚本需要输出结果，请让它 print 到标准输出。）");
  }
  return parts.join("\n\n");
}
