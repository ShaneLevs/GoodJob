import fs from "node:fs";
import path from "node:path";

import type { WorklogDay } from "@shared/types";

import type { WorkspacePaths } from "../workspace/paths";

/** 工作日志的文件名格式：日期就是唯一键，也是防目录穿越的唯一护栏。 */
const WORKLOG_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * 工作空间级记忆（`<workspace>/Memory/`）：主 Agent 与所有子 Agent 共用这一份。
 *
 * - `Memory.md`：长期记忆正文，每次会话自动注入 instructions。**只在用户明确要求
 *   记住什么时**才由 Agent 写入（不主动沉淀），见 instructions 里的硬规则。
 * - `worklog/<YYYY-MM-DD>.md`：每日工作日志，由后台定时任务派子 Agent 读当天
 *   运行日志生成；Agent 按需用 worklog_list / worklog_read 回查。
 *
 * 内容是自由 Markdown——约定、偏好、口径由用户与 Agent 共同维护。
 */
export class MemoryStore {
  private workspace: WorkspacePaths;

  constructor(workspace: WorkspacePaths) {
    this.workspace = workspace;
  }

  useWorkspace(workspace: WorkspacePaths): void {
    this.workspace = workspace;
  }

  /** 当前工作空间 id（工作日志按它过滤运行日志）。 */
  workspaceId(): string {
    return this.workspace.id;
  }

  /**
   * 路径快照：绑住"此刻这个工作空间"的存储实例。
   *
   * 后台生成日志要跑几十秒，中途用户切了工作空间，`this.workspace` 会被换掉——
   * 生成任务必须用开头捕获的这一份写，否则日记会落到新工作空间里。
   */
  capture(): MemoryStore {
    return new MemoryStore(this.workspace);
  }

  read(): string {
    try {
      return fs.readFileSync(this.workspace.memory, "utf8");
    } catch {
      return "";
    }
  }

  write(content: string): void {
    fs.mkdirSync(this.workspace.memoryDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.workspace.memory, content, { mode: 0o600 });
    fs.chmodSync(this.workspace.memory, 0o600);
  }

  /** 有日志的日期，最新在前。 */
  listWorklogs(): WorklogDay[] {
    const dir = this.workspace.worklog;
    let names: string[];
    try {
      names = fs.readdirSync(dir);
    } catch {
      return [];
    }
    const days: WorklogDay[] = [];
    for (const name of names) {
      const date = name.endsWith(".md") ? name.slice(0, -3) : "";
      if (!WORKLOG_DATE.test(date)) continue;
      let stat: fs.Stats;
      try {
        stat = fs.statSync(path.join(dir, name));
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;
      days.push({ date, bytes: stat.size, updatedAt: stat.mtime.toISOString() });
    }
    days.sort((a, b) => b.date.localeCompare(a.date));
    return days;
  }

  /** 某天的日志正文；没有这一天时返回空字符串（调用方据此判断「还没生成」）。 */
  readWorklog(date: string): string {
    const file = this.worklogFile(date);
    if (file === null) return "";
    try {
      return fs.readFileSync(file, "utf8");
    } catch {
      return "";
    }
  }

  hasWorklog(date: string): boolean {
    return this.readWorklog(date).trim() !== "";
  }

  writeWorklog(date: string, content: string): void {
    const file = this.worklogFile(date);
    if (file === null) throw new Error(`日志日期格式不对：${date}（要 YYYY-MM-DD）`);
    fs.mkdirSync(this.workspace.worklog, { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, content, { mode: 0o600 });
    fs.chmodSync(file, 0o600);
  }

  /** 日期必须先过格式校验：这是唯一能把模型输入变成文件名的入口。 */
  private worklogFile(date: string): string | null {
    if (!WORKLOG_DATE.test(date)) return null;
    return path.join(this.workspace.worklog, `${date}.md`);
  }
}
