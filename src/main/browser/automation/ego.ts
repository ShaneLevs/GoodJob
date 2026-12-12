import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn, type ChildProcess } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

import {
  IPC,
  type AgentStep,
  type BrowserBackendStatus,
} from "@shared/types";

import { log } from "../../logging/service";

import type {
  BrowserActAction,
  BrowserReadAction,
  BrowserSubmitAction,
  ExecuteInput,
  TabAction,
} from "./actions";
import type { BrowserAgentSettingsStore } from "./settings-store";

/**
 * EGO LITE 浏览器后端。
 *
 * EGO LITE 是本机独立安装的 Chromium 浏览器，通过 `ego-browser nodejs`
 * 提供 TaskSpace / Page API。它也是唯一的执行路径：旧的内嵌 WebContentsView +
 * agent-browser CDP 路径已下线（招聘站点会识别那条 CDP 会话并触发风控）。
 *
 * 这里不把脚本交给模型。模型仍然只能发 actions.ts 里的受控动作，main 生成
 * 固定脚本后再调用 CLI；脚本输入以 JSON 嵌入，模型无法拼 Node 代码。
 */

const RESULT_MARKER = "__GOODJOB_EGO_RESULT__";
const DETECT_TTL_MS = 30_000;
/**
 * 单条 `ego-browser` 命令的上限。动作里最长的合法等待是 wait 的 60 秒，
 * 再加上导航与脚本启动开销，留到 150 秒；真实卡死由用户停止兜底。
 */
const COMMAND_TIMEOUT_MS = 150_000;
const KILL_GRACE_MS = 3_000;
const OUTPUT_LIMIT = 2_000_000;
const SNAPSHOT_MODEL_LIMIT = 24_000;
const SUMMARY_LIMIT = 200;
/** 停放的任务空间保留多久：够用户看完回复再接着说下一句。 */
const PARKED_TTL_MS = 10 * 60_000;
/** 停放表上限：会话多起来时别无限攒任务空间（主会话 + 各子 agent 会话）。 */
const PARKED_LIMIT = 16;

export const EGO_LITE_INSTALL_URL = "https://lite.ego.app/";

export interface EgoLiteInfo {
  installed: boolean;
  version: string | null;
  command: string | null;
  error: string | null;
}

export interface EgoAgentDeps {
  settings: BrowserAgentSettingsStore;
  logsDir: (workspaceId: string) => string;
  cacheDir: (workspaceId: string) => string;
  /**
   * 把模型给的附件文件名解析成可上传的绝对路径（只认工作空间 uploads/ 与
   * cache/exports/，见 attachments.ts）。workspaceId 由任务带入，后台空间不会
   * 解析到当前活动空间的目录。
   */
  resolveAttachment: (workspaceId: string, fileName: string) => string;
  sendToUi: (channel: string, payload: unknown) => void;
}

interface CurrentEgoTask {
  key: string;
  workspaceId: string;
  spaceId: string;
  pageLabel: string;
  /** 模型看到的稳定 tab id ↔ EGO Page label。 */
  tabs: Map<string, string>;
  url: string;
  title: string;
}

/** 一轮 run 结束后停放的任务空间：下一个回合接着用同一个页面。 */
interface ParkedEgoTask extends CurrentEgoTask {
  parkedAt: number;
}

interface EgoScriptResult {
  ok: boolean;
  error: string | null;
  spaceId?: string;
  pageLabel?: string;
  url?: string;
  title?: string;
  tabs?: { label: string; url: string; title: string; active: boolean; openedBy: string }[];
  result?: Record<string, unknown>;
}

/**
 * 检测 EGO LITE。Finder 启动的 GUI 应用通常拿不到用户 shell 的完整 PATH，
 * 所以除了 PATH 还查常见安装位置；只认能实际执行 `--version` 的路径。
 */
export class EgoLiteDetector {
  private cached: EgoLiteInfo | null = null;
  private cachedAt = 0;

  async detect(force = false): Promise<EgoLiteInfo> {
    if (!force && this.cached !== null && Date.now() - this.cachedAt < DETECT_TTL_MS) {
      return this.cached;
    }

    const candidates = egoCandidates();
    let lastError: string | null = null;
    for (const command of candidates) {
      if (!fs.existsSync(command)) continue;
      const probe = await runBinary(command, ["--version"], 4_000);
      if (!probe.ok) {
        lastError = probe.error;
        continue;
      }
      const version = parseVersion(probe.stdout) ?? parseVersion(probe.stderr);
      this.cached = {
        installed: true,
        version,
        command,
        error: null,
      };
      this.cachedAt = Date.now();
      return this.cached;
    }

    this.cached = {
      installed: false,
      version: null,
      command: null,
      error: lastError,
    };
    this.cachedAt = Date.now();
    return this.cached;
  }

  async status(force = false): Promise<BrowserBackendStatus> {
    const info = await this.detect(force);
    return {
      ...info,
      installUrl: EGO_LITE_INSTALL_URL,
    };
  }
}

/**
 * EGO LITE 动作执行器。一个 GoodJob 浏览器任务对应一个 EGO TaskSpace；
 * 每次工具调用起一个短命 `ego-browser nodejs` 进程，TaskSpace 与 Page label
 * 跨进程保留。
 *
 * 一轮 run 结束**不关闭**任务空间，而是按会话 key 停放（park）：用户下一句
 * 「再点那个按钮」接着用同一个页面；「请你先去登录」也让页面留在他眼前。
 * 停放超过 PARKED_TTL_MS 没有动作才回收，退出 / 删除工作空间时立即回收。
 * 早期版本在 endTask 里直接 finish：第二个回合就从空白页重来，登录交接更是
 * 页面直接消失。
 */
export class EgoBrowserService {
  /**
   * 会话 key → 该会话正在用的任务空间。
   *
   * 以前这里是单值 `current`：任何第二个会话（包括后台子 agent）一调浏览器就撞
   * 「另一个会话正在操作」，整条子任务直接失败。EGO LITE 的 TaskSpace 本来就是
   * 隔离的，不同任务空间可以各开各的页面，所以这里按会话分开存放。
   */
  private readonly tasks = new Map<string, CurrentEgoTask>();
  /** 正在跑的 `ego-browser` 子进程 → 所属会话 key（null = 初始化探测）。 */
  private readonly children = new Map<ChildProcess, string | null>();
  /**
   * 同一会话的动作串行队列：不同会话各用各的任务空间可以并行，但同一个会话的
   * 两个动作如果并行跑，会在同一个 Page 上互相踩（AI SDK 默认并行执行同一
   * step 的工具调用）。这里按会话 key 串起来。
   */
  private readonly queues = new Map<string, Promise<unknown>>();
  /** 会话 key → 上一轮结束停放的任务空间（下次同一会话恢复它）。 */
  private readonly parked = new Map<string, ParkedEgoTask>();
  /** 最近一次动作的会话：状态胶囊与「当前页面」用它。 */
  private lastKey: string | null = null;

  constructor(
    private readonly info: EgoLiteInfo,
    private readonly deps: EgoAgentDeps,
  ) {}

  isEnabled(): boolean {
    return this.deps.settings.isEnabled();
  }

  currentHost(): string {
    const key = this.lastKey;
    return hostOf((key === null ? undefined : this.tasks.get(key)?.url) ?? "");
  }

  /** 指定会话当前所在站点：多会话并存时护栏按会话取 host，而不是「最近那个」。 */
  currentHostFor(key: string): string {
    return hostOf(this.tasks.get(key)?.url ?? "");
  }

  status(): { running: boolean; key: string | null } {
    return { running: this.tasks.size > 0, key: this.lastKey };
  }

  async execute(input: ExecuteInput): Promise<Record<string, unknown>> {
    // 同一会话的动作排队串行（不同会话仍可并行）。
    const previous = this.queues.get(input.key) ?? Promise.resolve();
    const current = previous
      .catch(() => {
        // 前一个动作失败不能拖垮后一个。
      })
      .then(() => this.run(input));
    this.queues.set(input.key, current);
    try {
      return await current;
    } finally {
      if (this.queues.get(input.key) === current) this.queues.delete(input.key);
    }
  }

  private async run(input: ExecuteInput): Promise<Record<string, unknown>> {
    const started = Date.now();
    const actionName = `${input.tool}.${input.action.kind}`;
    // EGO LITE 下做不了 / 没必要做的动作：进脚本前就拒掉，别白起一个进程。
    // 更要紧的是别让模型拿一条「成功」的 no-op 当进展反复调——scrollintoview
    // 在这个后端下原本只返回一句 hint，模型连着调了 4 次，白烧 4 步。
    const unsupported = unsupportedForEgo(input.action);
    if (unsupported !== null) {
      this.record({
        key: input.key,
        workspaceId: input.workspaceId,
        action: `ego.${actionName}`,
        command: ["ego-browser", "nodejs", actionName],
        ok: false,
        summary: truncateSummary(unsupported),
        error: unsupported,
        durationMs: Date.now() - started,
      });
      throw new Error(unsupported);
    }
    // 附件先在 main 侧解析成绝对路径：路径不合法就别开任务空间、别起进程。
    const attachmentPath =
      input.action.kind === "upload"
        ? this.deps.resolveAttachment(input.workspaceId, input.action.file)
        : undefined;
    const task = await this.prepare(input);
    this.lastKey = input.key;
    try {
      const result = await this.runScript({
        action: input.action,
        task,
        spaceId: task.spaceId,
        pageLabel: task.pageLabel,
        screenshotPath:
          input.action.kind === "screenshot"
            ? this.nextScreenshotPath(input.workspaceId)
            : undefined,
        attachmentPath,
        signal: input.signal,
      });
      this.applyState(task, result);
      const value = modelView(input.action, result);
      this.record({
        key: input.key,
        workspaceId: input.workspaceId,
        action: `ego.${actionName}`,
        command: ["ego-browser", "nodejs", actionName],
        ok: true,
        summary: summarize(input.action, result),
        error: null,
        durationMs: Date.now() - started,
      });
      return value;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // 任务空间被用户在 EGO LITE 里关掉 / 清理了：把它从表里摘掉，下一次动作
      // 会自动开一个新的，而不是让整个会话永久卡在「空间已不存在」。
      if (message.includes("任务空间已不存在")) {
        this.tasks.delete(input.key);
      }
      this.record({
        key: input.key,
        workspaceId: input.workspaceId,
        action: `ego.${actionName}`,
        command: ["ego-browser", "nodejs", actionName],
        ok: false,
        summary: truncateSummary(message),
        error: message,
        durationMs: Date.now() - started,
      });
      throw error;
    }
  }

  endTask(key: string): void {
    const task = this.tasks.get(key);
    if (task === undefined) return;
    this.tasks.delete(key);
    // 停放而不是关闭：下一段对话接着说「点那个第二个结果」时要还在原页面。
    this.park(task);
    this.pushStatus();
  }

  abort(key?: string): void {
    // 不给 key：把所有会话的任务都收掉（退出 / 删除工作空间时的兜底）。
    const keys = key === undefined ? [...this.tasks.keys()] : [key];
    for (const taskKey of keys) {
      const task = this.tasks.get(taskKey);
      if (task === undefined) continue;
      this.killChild(taskKey);
      this.tasks.delete(taskKey);
      this.record({
        key: task.key,
        workspaceId: task.workspaceId,
        action: "agent.abort",
        command: ["ego-browser", "nodejs", "finish"],
        ok: true,
        summary: "用户中止了 EGO LITE 浏览器任务。",
        error: null,
        durationMs: 0,
      });
      // 用户主动中止时保留当前页，方便他接管 / 检查；正常结束也不关。
      this.finishTask(task, [task.pageLabel]);
    }
    this.pushStatus();
  }

  cleanup(): void {
    for (const task of this.tasks.values()) {
      this.killChild(task.key);
      this.finishTask(task, [task.pageLabel]);
    }
    this.tasks.clear();
    // 退出 / 清理：停放的一并关掉，不给用户留下后台任务空间。
    for (const parked of this.parked.values()) this.finishTask(parked, []);
    this.parked.clear();
  }

  /** 删除某个工作空间：只收掉它名下的任务空间（其他空间的浏览器任务继续跑）。 */
  abortWorkspace(workspaceId: string): void {
    for (const task of [...this.tasks.values()]) {
      if (task.workspaceId !== workspaceId) continue;
      this.killChild(task.key);
      this.tasks.delete(task.key);
      this.finishTask(task, [task.pageLabel]);
    }
    for (const [key, parked] of [...this.parked]) {
      if (parked.workspaceId !== workspaceId) continue;
      this.parked.delete(key);
      this.finishTask(parked, []);
    }
  }

  /** 停放：按会话 key 记住任务空间，并顺带回收过期的。 */
  private park(task: CurrentEgoTask): void {
    this.parked.set(task.key, { ...task, parkedAt: Date.now() });
    const now = Date.now();
    // 先清过期，再按上限淘汰最旧的（Map 保序，第一个就是最早的）。
    for (const [key, item] of this.parked) {
      if (now - item.parkedAt > PARKED_TTL_MS) {
        this.parked.delete(key);
        this.finishTask(item, []);
      }
    }
    while (this.parked.size > PARKED_LIMIT) {
      const oldest = this.parked.keys().next().value;
      if (oldest === undefined) break;
      const item = this.parked.get(oldest)!;
      this.parked.delete(oldest);
      this.finishTask(item, []);
    }
  }

  /** 取回同一会话停放的任务空间（过期的不算）。 */
  private takeParked(key: string): CurrentEgoTask | null {
    const found = this.parked.get(key);
    if (found === undefined) return null;
    this.parked.delete(key);
    if (Date.now() - found.parkedAt > PARKED_TTL_MS) {
      this.finishTask(found, []);
      return null;
    }
    return found;
  }

  private async prepare(input: ExecuteInput): Promise<CurrentEgoTask> {
    if (!this.isEnabled()) {
      throw new Error("浏览器自动化已在设置里停用。请到设置 → 浏览器里开启后再试。");
    }
    // 同一会话已经有任务空间：直接复用。不同会话各用各的 TaskSpace，不再互斥——
    // 以前这里是「另一个会话正在操作」的报错点，后台子 agent 一调浏览器就整条失败。
    const existing = this.tasks.get(input.key);
    if (existing !== undefined) return existing;
    if (!this.info.installed || this.info.command === null) {
      throw new Error(
        `没有检测到 EGO LITE，浏览器任务无法执行。请安装 EGO LITE（${EGO_LITE_INSTALL_URL}）后在设置 → 浏览器里重新检测。`,
      );
    }

    // 同一会话上一轮停放的任务空间：先试着恢复它，页面与登录态都还在。
    const resumed = this.takeParked(input.key);
    if (resumed !== null) {
      const restored = await this.tryResume(resumed, input.signal);
      if (restored !== null) {
        this.tasks.set(input.key, restored);
        return restored;
      }
    }

    const started = Date.now();
    const result = await this.runScript({
      // 初始化只列一次标签，不执行模型请求的动作；否则首个动作会被执行两次。
      action: { kind: "tab", op: "list" },
      task: null,
      spaceId: null,
      pageLabel: null,
      spaceName: `GoodJob ${input.key} ${new Date().toISOString()}`,
      adoptActive: true,
      screenshotPath: null,
      signal: input.signal,
    });
    if (result.spaceId === undefined || result.pageLabel === undefined) {
      throw new Error("EGO LITE 已连接，但没有返回可操作的页面。");
    }
    const task: CurrentEgoTask = {
      key: input.key,
      workspaceId: input.workspaceId,
      spaceId: result.spaceId,
      pageLabel: result.pageLabel,
      tabs: new Map(),
      url: result.url ?? "",
      title: result.title ?? "",
    };
    this.tasks.set(input.key, task);
    this.syncTabs(task, result.tabs ?? []);
    this.record({
      key: input.key,
      workspaceId: input.workspaceId,
      action: "agent.lock-target",
      command: ["ego-browser", "nodejs", "taskSpace"],
      ok: true,
      summary: `已连接 EGO LITE（${this.info.version ?? "版本未知"}），任务空间 ${result.spaceId}`,
      error: null,
      durationMs: Date.now() - started,
    });
    this.pushStatus();
    return task;
  }

  /**
   * 恢复停放的任务空间：列表里还在、归属还是 agent，就接着用同一个页面。
   * 失败（空间被用户关掉 / 清理了）返回 false，调用方开个新的。
   */
  private async tryResume(
    task: CurrentEgoTask,
    signal?: AbortSignal,
  ): Promise<CurrentEgoTask | null> {
    const started = Date.now();
    try {
      const result = await this.runScript({
        // 同初始化：只列标签，不执行模型请求的动作。
        action: { kind: "tab", op: "list" },
        task,
        spaceId: task.spaceId,
        pageLabel: task.pageLabel,
        screenshotPath: null,
        signal,
      });
      const restored: CurrentEgoTask = {
        ...task,
        pageLabel: result.pageLabel ?? task.pageLabel,
        url: result.url ?? task.url,
        title: result.title ?? task.title,
        tabs: new Map(),
      };
      this.syncTabs(restored, result.tabs ?? []);
      this.record({
        key: task.key,
        workspaceId: task.workspaceId,
        action: "agent.resume-target",
        command: ["ego-browser", "nodejs", "taskSpace"],
        ok: true,
        summary: `沿用上一轮的任务空间 ${task.spaceId}（${hostOf(restored.url) || "当前页面"}）`,
        error: null,
        durationMs: Date.now() - started,
      });
      this.pushStatus();
      return restored;
    } catch {
      // 空间没了：静默开新的，别让用户看到一条吓人的恢复失败。
      this.finishTask(task, []);
      return null;
    }
  }

  private applyState(task: CurrentEgoTask, result: EgoScriptResult): void {
    if (result.spaceId !== undefined) task.spaceId = result.spaceId;
    if (result.pageLabel !== undefined) task.pageLabel = result.pageLabel;
    if (result.url !== undefined) task.url = result.url;
    if (result.title !== undefined) task.title = result.title;
    this.syncTabs(task, result.tabs ?? []);
  }

  private syncTabs(task: CurrentEgoTask, tabs: EgoScriptResult["tabs"]): void {
    const existingByLabel = new Map([...task.tabs.entries()].map(([id, label]) => [label, id]));
    const next = new Map<string, string>();
    for (const tab of tabs ?? []) {
      if (tab.label === "") continue;
      const id =
        existingByLabel.get(tab.label) ??
        `tab_ego_${tab.label.replace(/[^A-Za-z0-9]/g, "").slice(0, 24)}`;
      next.set(id, tab.label);
      if (tab.label === task.pageLabel) task.url = tab.url;
    }
    task.tabs = next;
  }

  private async runScript(input: {
    action: BrowserReadAction | BrowserActAction | BrowserSubmitAction | TabAction;
    task: CurrentEgoTask | null;
    spaceId: string | null;
    pageLabel: string | null;
    spaceName?: string;
    adoptActive?: boolean;
    screenshotPath?: string | null;
    /** upload 动作要塞进文件选择器的绝对路径（已在 main 侧校验过）。 */
    attachmentPath?: string | null;
    signal?: AbortSignal;
  }): Promise<EgoScriptResult> {
    const command = this.info.command;
    if (command === null) throw new Error("EGO LITE 命令不可用。");
    const script = buildEgoScript(input, input.task);
    const output = await this.runNodeScript(command, script, input.task?.key ?? null, input.signal);
    const parsed = parseResult(output);
    if (!parsed.ok) throw new Error(parsed.error ?? "EGO LITE 执行失败。");
    return parsed;
  }

  private runNodeScript(
    command: string,
    script: string,
    taskKey: string | null,
    signal?: AbortSignal,
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      // 多字节字符可能被切在两个 chunk 之间：用 StringDecoder 把残缺字节留到下一片，
      // 否则中文 / emoji 会被 toString() 变成 U+FFFD 并写进简历等落盘文件。
      const stdoutDecoder = new StringDecoder("utf8");
      const stderrDecoder = new StringDecoder("utf8");
      let settled = false;
      let timer: NodeJS.Timeout;
      const child = spawn(command, ["nodejs"], { stdio: ["pipe", "pipe", "pipe"] });
      // 每个会话一个子进程：不同会话的动作可以并行，互不踩同一把锁。
      this.children.set(child, taskKey);

      const finish = (error: Error | null, value = ""): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        this.children.delete(child);
        if (error !== null) reject(error);
        else resolve(value);
      };
      const kill = (): void => {
        if (child.exitCode === null) child.kill("SIGTERM");
        setTimeout(() => {
          if (child.exitCode === null) child.kill("SIGKILL");
        }, KILL_GRACE_MS).unref();
      };
      const onAbort = (): void => {
        kill();
        // 区分「用户点了停止」与「任务被上层中止（超时 / 删除工作空间）」：后者要带上
        // 真实原因，别让子 agent 把超时误读成用户操作。
        const reason = signal?.reason;
        const text = reason instanceof Error && reason.message.trim() !== ""
          ? reason.message
          : "已取消（任务被中止），浏览器动作没有执行。";
        finish(new Error(text));
      };

      timer = setTimeout(() => {
        kill();
        finish(new Error(`EGO LITE 命令超时（${Math.round(COMMAND_TIMEOUT_MS / 1000)}s）。`));
      }, COMMAND_TIMEOUT_MS);

      child.stdout?.on("data", (chunk: Buffer) => {
        stdout += stdoutDecoder.write(chunk);
        if (stdout.length > OUTPUT_LIMIT) stdout = stdout.slice(-OUTPUT_LIMIT);
      });
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += stderrDecoder.write(chunk);
        if (stderr.length > OUTPUT_LIMIT) stderr = stderr.slice(-OUTPUT_LIMIT);
      });
      child.on("error", (cause) => finish(new Error(`无法启动 EGO LITE：${describe(cause)}`)));
      child.on("close", (code) => {
        // 冲掉解码器里最后一段残字节，再取带标记的结果行。
        stdout += stdoutDecoder.end();
        stderr += stderrDecoder.end();
        const marked = extractMarkedOutput(stdout) ?? extractMarkedOutput(stderr);
        if (marked !== null) {
          finish(null, marked);
          return;
        }
        finish(
          new Error(
            `EGO LITE 脚本退出（code ${code}）：${truncateSummary(stderr.trim() || stdout.trim() || "无输出")}`,
          ),
        );
      });
      child.stdin?.end(script);

      if (signal !== undefined) {
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  /** 杀掉某个会话正在跑的子进程（中止该会话的任务）；key 为空时全杀。 */
  private killChild(key: string): void {
    for (const [child, owner] of this.children) {
      if (child.exitCode !== null) {
        this.children.delete(child);
        continue;
      }
      if (key !== "" && owner !== key) continue;
      child.kill("SIGTERM");
      setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }, KILL_GRACE_MS).unref();
    }
  }

  private finishTask(task: CurrentEgoTask, keep: string[]): void {
    const command = this.info.command;
    if (command === null) return;
    const script = buildFinishScript(task.spaceId, keep);
    try {
      const child = spawn(command, ["nodejs"], { stdio: ["pipe", "ignore", "ignore"] });
      child.on("error", () => {});
      child.stdin?.end(script);
      child.unref();
    } catch {
      // 清理失败不影响任务结果；下次任务会新建 TaskSpace。
    }
  }

  private nextScreenshotPath(workspaceId: string): string {
    const dir = path.join(this.deps.cacheDir(workspaceId), "agent-screenshots");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return path.join(dir, `${new Date().toISOString().replace(/[:.]/g, "-")}.png`);
  }

  private record(input: Omit<AgentStep, "id" | "at"> & { workspaceId: string }): AgentStep {
    const step: AgentStep = {
      ...input,
      id: `step_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
      at: new Date().toISOString(),
    };
    this.deps.sendToUi(IPC.agentStepEvent, {
      type: "step",
      step,
      workspaceId: input.workspaceId,
    });
    log("browser", "browser:step", {
      trace: step.key ?? undefined,
      action: step.action,
      command: step.command,
      ok: step.ok,
      level: step.ok ? undefined : "warn",
      summary: step.summary,
      error: step.error,
      durationMs: step.durationMs,
    });
    try {
      fs.mkdirSync(this.deps.logsDir(input.workspaceId), { recursive: true, mode: 0o700 });
      fs.appendFileSync(path.join(this.deps.logsDir(input.workspaceId), "agent.log"), `${JSON.stringify(step)}\n`, {
        mode: 0o600,
      });
    } catch {
      // 审计流已推给 UI；文件写入失败不拖垮任务。
    }
    return step;
  }

  private pushStatus(): void {
    // 只有一个后端：这个 service 是浏览器任务的唯一执行方。
    this.deps.sendToUi(IPC.agentStepEvent, {
      type: "status",
      ...this.status(),
    });
  }
}

/**
 * EGO LITE 后端不支持的动作：返回给模型的原因，不支持则 null。
 *
 * 在起进程之前拦掉，省掉一次 `ego-browser nodejs` 往返，也让模型立刻知道该换
 * 什么动作（原来这些是在脚本里抛错或返回一句 hint，模型容易原样重试）。
 */
function unsupportedForEgo(
  action: BrowserReadAction | BrowserActAction | BrowserSubmitAction | TabAction,
): string | null {
  if (action.kind === "scrollintoview") {
    return "EGO LITE 的 click / fill / hover 会自动把目标滚入视口，scrollintoview 在这个后端下什么都不做。别再调它，直接对 @ref 执行 click / fill / hover。";
  }
  if (action.kind === "is") {
    return "EGO LITE 不支持 is 动作。请重新 snapshot，从快照里判断元素状态。";
  }
  if (action.kind === "get") {
    if (action.ref !== undefined) {
      return "EGO LITE 的 get 不支持 ref，只支持 selector（或 what=url / title）。要读 @ref 对应内容请重新 snapshot。";
    }
    if (action.selector === undefined && action.what !== "url" && action.what !== "title") {
      return `EGO LITE 的 get（what=${action.what}）必须带 selector；只有 what=url / title 可以不带。`;
    }
  }
  return null;
}

/** 生成固定的 EGO LITE Node 脚本；只接收受控动作与 JSON 数据。 */
export function buildEgoScript(
  input: {
    action: BrowserReadAction | BrowserActAction | BrowserSubmitAction | TabAction;
    spaceId: string | null;
    pageLabel: string | null;
    spaceName?: string;
    adoptActive?: boolean;
    screenshotPath?: string | null;
    attachmentPath?: string | null;
  },
  current: CurrentEgoTask | null,
): string {
  const payload = {
    ...input,
    tabs: current === null ? [] : [...current.tabs.entries()].map(([id, label]) => ({ id, label })),
  };
  return `
const input = JSON.parse(${JSON.stringify(JSON.stringify(payload))});
const emit = (value) => console.log(${JSON.stringify(RESULT_MARKER)} + JSON.stringify(value));

const infoOf = async (page) => {
  const info = await page.info().catch(() => ({}));
  return {
    url: typeof info.url === "string" ? info.url : await page.url().catch(() => ""),
    title: typeof info.title === "string" ? info.title : await page.title().catch(() => ""),
  };
};

const pageAction = async (task, page, input, tabIds) => {
  const action = input.action;
  let selected = page;
  let result = {};

  const tabIdFor = (label) => {
    const known = input.tabs.find((tab) => tab.label === label);
    return known?.id ?? ("tab_ego_" + label.replace(/[^A-Za-z0-9]/g, "").slice(0, 24));
  };

  if (action.kind === "tab") {
    if (action.op === "list") {
      const tabs = await task.tabs();
      return {
        page,
        result: {
          tabs: tabs.map((tab) => ({
            id: tab.label ? tabIdFor(tab.label) : null,
            label: tab.label ?? null,
            url: tab.url,
            title: tab.title,
            active: tab.active,
            openedBy: tab.openedBy,
          })),
        },
      };
    }
    if (action.op === "new") {
      selected = await task.newPage();
      if (action.url) await selected.goto(action.url, { waitUntil: "load", timeout: 60000 });
      return { page: selected, result: { newTabId: tabIdFor(selected.label), url: await selected.url().catch(() => ""), hint: "新标签已就绪，先 snapshot 再操作。" } };
    }
    if (action.op === "switch") {
      const mapped = input.tabs.find((tab) => tab.id === action.target);
      if (!mapped) throw new Error("标签不存在或不属于当前 EGO LITE 任务空间：" + action.target);
      selected = task.page(mapped.label);
      await selected.cdp("Page.bringToFront");
      return { page: selected, result: { switchedTo: action.target, url: await selected.url().catch(() => ""), hint: "切换标签后旧的 @ref 全部失效，重新 snapshot 再操作。" } };
    }
    const mapped = input.tabs.find((tab) => tab.id === action.target);
    if (!mapped) throw new Error("标签不存在或不属于当前 EGO LITE 任务空间：" + action.target);
    if (mapped.label === input.pageLabel) throw new Error("不能关掉当前正在操作的标签；先切到别的标签再关。");
    const closing = task.page(mapped.label);
    await closing.close();
    return { page, result: { closed: action.target } };
  }

  const selectorFor = (target) => {
    if (target.strategy === "text") return "text=" + target.value;
    if (target.strategy === "label") return "[aria-label=" + JSON.stringify(target.value) + "]";
    if (target.strategy === "placeholder") return "[placeholder=" + JSON.stringify(target.value) + "]";
    if (target.strategy === "testid") return "[data-testid=" + JSON.stringify(target.value) + "]";
    return "loc=role:" + target.value;
  };

  const historyStep = async (delta) => {
    const history = await page.cdp("Page.getNavigationHistory");
    const item = history.entries[history.currentIndex + delta];
    if (!item) throw new Error("没有可用的前进 / 后退历史。");
    await page.cdp("Page.navigateToHistoryEntry", { entryId: item.id });
    await page.waitForLoadState({ timeout: 15000 }).catch(() => {});
  };

  switch (action.kind) {
    case "open":
      await page.goto(action.url, { waitUntil: "load", timeout: 60000 });
      result = { opened: action.url };
      break;
    case "back":
      await historyStep(-1);
      result = {};
      break;
    case "forward":
      await historyStep(1);
      result = {};
      break;
    case "reload":
      await page.reload();
      result = {};
      break;
    case "snapshot": {
      const snapshot = await page.snapshot({ scope: "full_page" });
      const text = String(snapshot);
      result = {
        snapshot: text,
        refCount: text.split("[ref=").length - 1,
      };
      break;
    }
    case "get": {
      if (action.what === "url") {
        result = { url: await page.url() };
      } else if (action.what === "title") {
        result = { title: await page.title() };
      } else if (action.ref) {
        throw new Error("EGO LITE 的 get 不支持 ref，只支持 selector（或 what=url / title）。要读 @ref 对应内容请重新 snapshot。");
      } else if (!action.selector) {
        throw new Error("EGO LITE 的 get（what=" + action.what + "）必须带 selector；只有 what=url / title 可以不带。");
      } else {
        const value = await page.evaluate(({ selector, what, attr }) => {
          const nodes = [...document.querySelectorAll(selector)];
          const node = nodes[0] ?? null;
          if (what === "count") return nodes.length;
          if (node === null) return null;
          if (what === "text") return node.textContent;
          if (what === "value") return "value" in node ? String(node.value ?? "") : null;
          if (what === "attr") return attr ? node.getAttribute(attr) : null;
          if (what === "box") {
            const box = node.getBoundingClientRect();
            return { x: box.x, y: box.y, width: box.width, height: box.height };
          }
          return null;
        }, { selector: action.selector, what: action.what, attr: action.attr ?? null });
        result = { [action.what]: value };
      }
      break;
    }
    case "is":
      throw new Error("EGO LITE 的 is 暂时只支持通过 snapshot 判断元素状态；请重新 snapshot。");
    case "wait":
      if (action.ref) await page.waitForSelector(action.ref, { state: "visible", timeout: 30000 });
      else if (action.ms) await page.waitForTimeout(action.ms);
      else if (action.text) await page.waitForFunction((text) => document.body?.innerText.includes(text), action.text, { timeout: 30000 });
      else if (action.load) await page.waitForLoadState(action.load);
      result = { waited: true };
      break;
    case "scroll": {
      const amount = action.px ?? 600;
      const [dx, dy] = action.direction === "up" ? [0, -amount]
        : action.direction === "down" ? [0, amount]
        : action.direction === "left" ? [-amount, 0] : [amount, 0];
      await page.evaluate(({ dx, dy }) => window.scrollBy(dx, dy), { dx, dy });
      result = { scrolled: action.direction };
      break;
    }
    case "scrollintoview":
      // 正常走不到这里：unsupportedForEgo 已在起进程前拒掉。留着兜底，别让这个
      // 动作在 EGO 下变成一条「成功」的 no-op 骗模型继续调。
      throw new Error("EGO LITE 的 click / fill / hover 会自动把目标滚入视口，scrollintoview 在这个后端下什么都不做。别再调它，直接对 @ref 执行 click / fill / hover。");
    case "screenshot":
      if (!input.screenshotPath) throw new Error("截图缺少落盘路径。");
      result = { path: await page.screenshot({ path: input.screenshotPath }), savedTo: input.screenshotPath };
      break;
    case "click": {
      if (action.newTab) {
        const popupPromise = page.waitForEvent("popup", { timeout: 8000 }).catch(() => null);
        await page.click(action.ref, { label: "打开链接" });
        const popup = await popupPromise;
        if (popup) {
          selected = popup;
          result = { newTabId: tabIdFor(popup.label), url: await popup.url().catch(() => "") };
        } else {
          result = { clicked: action.ref };
        }
      } else {
        await page.click(action.ref, { label: "点击元素" });
        result = { clicked: action.ref };
      }
      break;
    }
    case "dblclick":
      await page.dblclick(action.ref, { label: "双击元素" });
      result = { doubleClicked: action.ref };
      break;
    case "fill":
      await page.fill(action.ref, action.text);
      result = { filled: action.ref };
      break;
    case "type":
      await page.focus(action.ref);
      await page.keyboard.type(action.text);
      result = { typed: action.ref };
      break;
    case "press":
      await page.keyboard.press(action.key);
      result = { pressed: action.key };
      break;
    case "hover":
      await page.hover(action.ref, { label: "悬停元素" });
      result = { hovered: action.ref };
      break;
    case "focus":
      await page.focus(action.ref);
      result = { focused: action.ref };
      break;
    case "check":
    case "uncheck":
      await page.click(action.ref, { label: action.kind === "check" ? "勾选元素" : "取消勾选" });
      result = { [action.kind]: action.ref };
      break;
    case "select":
      await page.selectOption(action.ref, action.values);
      result = { selected: action.values };
      break;
    case "keyboard":
      if (!action.text) throw new Error("keyboard 需要 text。");
      if (action.op === "type") await page.keyboard.type(action.text);
      else if (action.op === "inserttext") await page.keyboard.insertText(action.text);
      else if (action.op === "press") await page.keyboard.press(action.text);
      else if (action.op === "keydown") await page.keyboard.down(action.text);
      else await page.keyboard.up(action.text);
      result = { keyboard: action.op };
      break;
    case "mouse":
      if (action.op === "move") await page.mouse.move(action.x ?? 0, action.y ?? 0, { label: "移动鼠标" });
      else if (action.op === "down") await page.mouse.down();
      else if (action.op === "up") await page.mouse.up();
      else await page.mouse.wheel(action.dx ?? 0, action.dy ?? 0, { label: "滚动页面" });
      result = { mouse: action.op };
      break;
    case "upload": {
      if (!input.attachmentPath) throw new Error("上传动作缺少文件路径。");
      if (action.mode === "input") {
        await page.setInputFiles(action.ref, [input.attachmentPath]);
        result = { uploaded: input.attachmentPath, via: "input" };
        break;
      }
      // 招聘站点的上传按钮自己挂 chooser：先点，再等系统选择器，最后塞文件。
      // chooserPromise 先挂 .catch，避免 click 抛错后留下一个没人 await 的拒绝。
      const chooserPromise = page.waitForFileChooser({ timeout: 15000 }).catch(() => null);
      await page.click(action.ref, { label: "选择要上传的文件" });
      const chooser = await chooserPromise;
      if (!chooser) {
        throw new Error(
          '点了这个元素，但没等到文件选择器。确认 @ref 是「上传 / 选择文件」按钮；如果它其实是 input[type=file]，改用 mode="input"。',
        );
      }
      await chooser.setFiles(input.attachmentPath);
      result = { uploaded: input.attachmentPath, via: "chooser" };
      break;
    }
    case "find": {
      const selector = selectorFor(action);
      if (action.action === "click") await page.click(selector, { label: "定位并点击" });
      else if (action.action === "fill") await page.fill(selector, action.text ?? "");
      else if (action.action === "type") {
        await page.focus(selector);
        await page.keyboard.type(action.text ?? "");
      } else if (action.action === "hover") await page.hover(selector, { label: "定位并悬停" });
      else if (action.action === "focus") await page.focus(selector);
      else await page.click(selector, { label: action.action === "check" ? "定位并勾选" : "定位并取消勾选" });
      result = { found: action.value, performed: action.action };
      break;
    }
    default:
      throw new Error("不支持的 EGO LITE 动作。");
  }

  return { page: selected, result };
};

try {
  let task;
  if (input.spaceId) {
    const entry = (await listTaskSpaces()).find((space) => space.id === input.spaceId);
    if (!entry) throw new Error("EGO LITE 任务空间已不存在，请重新开始浏览器任务。");
    if (entry.ownership === "user") task = await claimTaskSpace(input.spaceId);
    else if (entry.ownership === "agentDelegatedToUser") task = await takeOverTaskSpace(input.spaceId);
    else task = await taskSpace(input.spaceId);
  } else {
    task = await taskSpace(input.spaceName);
  }

  let page = input.pageLabel ? task.page(input.pageLabel) : (await task.pages())[0];
  if (!page) page = await task.newPage();
  if (input.adoptActive && !input.pageLabel) {
    const active = (await task.tabs()).find((tab) => tab.active && !tab.label);
    if (active) page = await task.adopt(active.page);
  }

  const done = await pageAction(task, page, input, input.tabs);
  page = done.page;
  const info = await infoOf(page);
  const tabs = (await task.tabs()).map((tab) => ({
    label: tab.label ?? "",
    url: tab.url,
    title: tab.title,
    active: tab.active,
    openedBy: tab.openedBy,
  }));
  emit({
    ok: true,
    error: null,
    spaceId: task.spaceId,
    pageLabel: page.label,
    url: info.url,
    title: info.title,
    tabs,
    result: done.result,
  });
} catch (error) {
  emit({
    ok: false,
    error: error instanceof Error ? error.message : String(error),
  });
}
`;
}

function buildFinishScript(spaceId: string, keep: string[]): string {
  return `
const spaceId = ${JSON.stringify(spaceId)};
const keep = ${JSON.stringify(keep)};
try {
  const entry = (await listTaskSpaces()).find((space) => space.id === spaceId);
  if (!entry) process.exit(0);
  const task = entry.ownership === "user"
    ? await claimTaskSpace(spaceId)
    : entry.ownership === "agentDelegatedToUser"
      ? await takeOverTaskSpace(spaceId)
      : await taskSpace(spaceId);
  await task.finish({ keep });
} catch {
  // 任务空间可能已被用户关闭，清理失败不影响主流程。
}
`;
}

function parseResult(output: string): EgoScriptResult {
  try {
    const parsed: unknown = JSON.parse(output);
    if (typeof parsed !== "object" || parsed === null) {
      return { ok: false, error: "EGO LITE 返回了无效结果。" };
    }
    return parsed as EgoScriptResult;
  } catch {
    return {
      ok: false,
      error: `无法解析 EGO LITE 输出：${truncateSummary(output)}`,
    };
  }
}

function modelView(
  action: BrowserReadAction | BrowserActAction | BrowserSubmitAction | TabAction,
  response: EgoScriptResult,
): Record<string, unknown> {
  const result = response.result ?? {};
  if (action.kind === "snapshot") {
    const snapshot = typeof result.snapshot === "string" ? result.snapshot : "";
    return {
      refCount: typeof result.refCount === "number" ? result.refCount : 0,
      snapshot:
        snapshot.length > SNAPSHOT_MODEL_LIMIT
          ? `${snapshot.slice(0, SNAPSHOT_MODEL_LIMIT)}\n…（快照过长已截断，可用 selector 缩小范围再 snapshot）`
          : snapshot,
    };
  }
  if (action.kind === "tab" && action.op === "list") {
    const tabs = Array.isArray(result.tabs) ? result.tabs : [];
    return {
      tabs: tabs.map((tab) => {
        const item = tab as Record<string, unknown>;
        return {
          id: item.id,
          url: item.url,
          title: item.title,
          active: item.active,
          openedBy: item.openedBy,
        };
      }),
    };
  }
  return {
    ...result,
    url: response.url ?? "",
    title: response.title ?? "",
  };
}

function summarize(
  action: BrowserReadAction | BrowserActAction | BrowserSubmitAction | TabAction,
  response: EgoScriptResult,
): string {
  const result = response.result ?? {};
  if (action.kind === "snapshot") {
    const snapshot = typeof result.snapshot === "string" ? result.snapshot : "";
    return `EGO LITE 快照 ${snapshot.length} 字符（正文不入日志）`;
  }
  if (action.kind === "screenshot") {
    return `已保存 EGO LITE 截图 ${String(result.savedTo ?? result.path ?? "")}`;
  }
  if (action.kind === "get" && (action.what === "text" || action.what === "value")) {
    const value = result[action.what];
    return typeof value === "string"
      ? `${action.what}=${value.length} 字符（值不入日志）`
      : `${action.what}=${String(value)}`;
  }
  const url = hostOf(response.url ?? "");
  return truncateSummary(`${action.kind}${url === "" ? "" : ` @ ${url}`}`);
}

function egoCandidates(): string[] {
  const override = process.env.GOODJOB_EGO_BROWSER;
  if (override !== undefined && override.trim() !== "") return [override.trim()];

  const executable = process.platform === "win32" ? "ego-browser.exe" : "ego-browser";
  const candidates: string[] = [];
  const pathEntries = (process.env.PATH ?? "").split(path.delimiter);
  for (const dir of pathEntries) {
    if (dir.trim() !== "") candidates.push(path.join(dir, executable));
  }
  candidates.push(path.join(os.homedir(), ".local", "bin", executable));
  if (process.platform === "darwin") {
    candidates.push(path.join("/opt/homebrew/bin", executable));
    candidates.push(path.join("/usr/local/bin", executable));
  }
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) {
      candidates.push(path.join(localAppData, "Programs", "ego lite", executable));
    }
  }
  return [...new Set(candidates)];
}

function runBinary(
  command: string,
  args: string[],
  timeoutMs: number,
): Promise<{ ok: boolean; stdout: string; stderr: string; error: string | null }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    let settled = false;
    let child: ChildProcess;
    let timer: NodeJS.Timeout;
    const finish = (result: { ok: boolean; stdout: string; stderr: string; error: string | null }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    try {
      child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      resolve({ ok: false, stdout: "", stderr: "", error: describe(error) });
      return;
    }
    timer = setTimeout(() => {
      if (child.exitCode === null) child.kill("SIGTERM");
      finish({ ok: false, stdout, stderr, error: "检测 EGO LITE 超时。" });
    }, timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += stdoutDecoder.write(chunk);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += stderrDecoder.write(chunk);
    });
    child.on("error", (error) => {
      finish({ ok: false, stdout, stderr, error: describe(error) });
    });
    child.on("close", (code) => {
      stdout += stdoutDecoder.end();
      stderr += stderrDecoder.end();
      finish({
        ok: code === 0,
        stdout,
        stderr,
        error: code === 0 ? null : truncateSummary(stderr || stdout || `退出码 ${code}`),
      });
    });
  });
}

function parseVersion(text: string): string | null {
  const match = text.match(/ego-browser\s+([0-9][^\s]*)/i);
  return match?.[1] ?? null;
}

/** ego-browser 的 Node 运行时把 console 输出写到 stderr；两种流都取带标记的那一行。 */
function extractMarkedOutput(text: string): string | null {
  const marker = text.lastIndexOf(RESULT_MARKER);
  if (marker < 0) return null;
  return text
    .slice(marker + RESULT_MARKER.length)
    .split(/\r?\n/, 1)[0]
    ?.trim() ?? null;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

function truncateSummary(text: string): string {
  return text.length > SUMMARY_LIMIT ? `${text.slice(0, SUMMARY_LIMIT)}…` : text;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
