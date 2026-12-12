import fs from "node:fs";
import path from "node:path";

import { tool, type ToolSet } from "ai";
import { z } from "zod";

import type { AgentDeps } from "../deps";
import { jobSummaries } from "../instructions";

export function resumeTools(deps: AgentDeps): ToolSet {
  const { resumes } = deps;

  return {
    resume_read: tool({
      description: "读取当前主简历 resume.md 的完整内容。修改前务必先读最新版。",
      inputSchema: z.object({}),
      execute: () => resumes.read({ kind: "main" })?.content ?? "",
    }),
    resume_write: tool({
      description:
        "整体覆写主简历 resume.md（写入前系统会自动快照旧版）。请写入完整 Markdown，不要只写改动片段。",
      inputSchema: z.object({ content: z.string() }),
      execute: ({ content }) => {
        resumes.save({ kind: "main" }, content);
        return "已写入主简历。";
      },
    }),
    resume_tailored_list: tool({
      description: "列出已有的岗位定制简历（key 列表；现在约定 key = 岗位 jobId）。",
      inputSchema: z.object({}),
      execute: () => resumes.listTailoredNames(),
    }),
    resume_tailored_read: tool({
      description: "读取一份岗位定制简历。key 用岗位 jobId；也兼容读 P1 旧版按岗位名存的文件。",
      inputSchema: z.object({ key: z.string() }),
      execute: ({ key }) => resumes.readTailored(key) ?? "",
    }),
    resume_tailored_write: tool({
      description:
        "按岗位 jobId 写入定制简历（与岗位 1:1，整体覆写，旧版自动快照）。写入前先读主简历；迁移 P1 旧文件时用 migrateFrom 传旧文件名，系统会把它清掉。",
      inputSchema: z.object({
        jobId: z.string(),
        content: z.string(),
        migrateFrom: z.string().optional(),
      }),
      execute: ({ jobId, content, migrateFrom }) => {
        const saved = resumes.writeTailored(jobId, content, migrateFrom);
        return `已写入定制简历「${saved.key}」。`;
      },
    }),
    resume_pdf_export: tool({
      description:
        "把主简历或某个岗位的定制简历渲染成 PDF，写进工作空间缓存并返回文件名。" +
        "这个文件名可以直接填进 browser_act 的 upload 动作（file / file 字段）去上传附件简历；" +
        "先 export 再 upload，不要拿旧的导出文件猜名字。",
      inputSchema: z.object({
        jobId: z.string().optional().describe("岗位 jobId；不传就是主简历"),
      }),
      execute: async ({ jobId }) => {
        // 定制稿与主简历走同一套渲染管线，区别只是读哪个文件。
        const markdown =
          jobId === undefined
            ? resumes.read({ kind: "main" })?.content ?? ""
            : resumes.readTailored(jobId) ?? "";
        if (markdown.trim() === "") {
          throw new Error(
            jobId === undefined
              ? "主简历还是空的，先用 resume_write 写一份再导出。"
              : `还没有「${jobId}」的定制简历，先用 resume_tailored_write 生成。`,
          );
        }
        const dir = deps.exportsDir();
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        const base = jobId === undefined ? "主简历" : `定制简历-${jobId}`;
        const fileName = `${base.replace(/[^\w\u4e00-\u9fa5-]/g, "_")}-${stamp}.pdf`;
        const target = path.join(dir, fileName);
        await deps.writeResumePdf(
          { markdown, fileName, imageUrls: uploadImageUrls(deps, markdown) },
          target,
        );
        return {
          file: fileName,
          path: target,
          hint: "用 browser_act 的 upload 动作上传这个文件：file 填上面这个文件名，ref 指向页面的上传按钮。",
        };
      },
    }),
  };
}

/**
 * 正文里 `upload/<文件名>` 的图片 → data URL，供导出路由排版用。
 * 读不到的图片直接跳过（导出照常，只是缺那张图），与界面导出的行为一致。
 */
function uploadImageUrls(deps: AgentDeps, markdown: string): Record<string, string> | undefined {
  const names = new Set<string>();
  for (const match of markdown.matchAll(/upload\/([^\s)"'<>]+)/g)) {
    const name = match[1];
    if (name !== undefined && name !== "") names.add(name);
  }
  if (names.size === 0) return undefined;
  const urls: Record<string, string> = {};
  for (const name of names) {
    const url = deps.resumes.readPhotoDataUrl(`upload/${name}`);
    if (url !== null) urls[`upload/${name}`] = url;
  }
  return Object.keys(urls).length > 0 ? urls : undefined;
}

export function skillTools(deps: AgentDeps): ToolSet {
  const { resumes } = deps;

  return {
    script_list: tool({
      description:
        "列出当前简历的话术（含定稿状态；modifiedSinceFinal 表示定稿后改过、待重新定稿）。",
      inputSchema: z.object({}),
      execute: () => resumes.listScripts(),
    }),
    script_read: tool({
      description: "读取一个岗位的话术当前版（jobId 用 workspace_overview 或岗位面板查）。",
      inputSchema: z.object({ jobId: z.string() }),
      execute: async ({ jobId }) => {
        const script = resumes.readScript(jobId);
        if (script === null) throw new Error(`还没有「${jobId}」的话术，先用 script_write 生成一版。`);
        return script;
      },
    }),
    script_write: tool({
      description:
        "写入一个岗位的话术当前版（整体覆写，旧版自动快照进 scripts/history/）。结构约定：自我介绍 / 项目深挖 / 反问环节，按 JD 预判的问题给要点式回答。",
      inputSchema: z.object({ jobId: z.string(), content: z.string() }),
      execute: ({ jobId, content }) => {
        const doc = resumes.writeScript(jobId, content);
        return `已写入话术（定稿状态：${doc.final ? (doc.modifiedSinceFinal ? "已定稿但后有修改，待重新定稿" : "已定稿") : "未定稿"}）。`;
      },
    }),
    script_finalize: tool({
      description:
        "话术定稿：锁定供面试 / 投递引用的版本（当前内容进 scripts/history/）。定稿后仍可编辑，改过会提示重新定稿。",
      inputSchema: z.object({ jobId: z.string() }),
      execute: async ({ jobId }) => {
        const doc = resumes.finalizeScript(jobId);
        return `已定稿「${doc.jobId}」的话术（${doc.finalizedAt ?? ""}）。`;
      },
    }),
  };
}

/**
 * 评分与岗位清单（`job_list` / `resume_job_evaluate` / `resume_integrity_check`）：
 * 只给简历子 agent。主 Agent 能派发它们，但自己不拿——岗位清单由
 * `workspace_overview` 提供，评分是后台任务，派给子 agent 更省上下文。
 */
export function scoringTools(deps: AgentDeps): ToolSet {
  const { resumes, jobs, tasks } = deps;

  return {
    job_list: tool({
      description: "列出全部岗位（id / 标题 / 公司 / 薪资带 / Base地 / 匹配度），用于把用户说的岗位对应到 jobId。",
      inputSchema: z.object({}),
      execute: () => jobSummaries(deps),
    }),
    resume_job_evaluate: tool({
      description:
        "发起简历评估后台任务（JD 匹配度评分）：结果写进该岗位的匹配度报告，完成后岗位表的分数会刷新（点分数看评分卡）。",
      inputSchema: z.object({ jobId: z.string() }),
      execute: async ({ jobId }) => {
        if (jobs.get(jobId) === null) throw new Error(`岗位不存在：${jobId}（可用 job_list 查 id）`);
        const previous = tasks.latest("job-match", jobId);
        const task = await tasks.run("job-match", jobId);
        const lastLine =
          previous !== null && previous.status === "done" && previous.result !== null
            ? `上次结果：${previous.result}\n`
            : "";
        return `${lastLine}任务已发起（${task.id}），不用等它——继续当前对话即可。`;
      },
    }),
    resume_integrity_check: tool({
      description:
        "发起主简历完整性评分后台任务：按 Resume Review 的评分细则生成评分报告，完成后在简历页的「评测」里看得到。",
      inputSchema: z.object({}),
      execute: async () => {
        const currentId = resumes.list().currentId;
        if (currentId === null) throw new Error("还没有简历。");
        const task = await tasks.run("resume-integrity", currentId);
        return `任务已发起（${task.id}），完成后在简历页的「评测」里查看。`;
      },
    }),
  };
}
