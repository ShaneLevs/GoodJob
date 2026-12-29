import fs from "node:fs";
import path from "node:path";

import { tool, type ToolSet } from "ai";
import { z } from "zod";

import type { AgentDeps } from "../deps";
import { jobSummaries } from "../instructions";
import { resumePdfBaseName } from "@shared/resume-name";
import { uploadImageUrls } from "./upload-images";

const INTEGRITY_REPORT_TEXT_LIMIT = 24_000;

/**
 * 将完整性报告里的整页 HTML 转成 Agent 可读的纯文本。
 * 只保留可见文字，并在表格单元格、块级元素之间补换行；
 * 不依赖 DOM / 第三方解析器，main 与冒烟脚本都可直接运行。
 */
export function integrityHtmlToText(html: string): string {
  const stripped = html
    .replace(/<!doctype[^>]*>/gi, "")
    .replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(td|th)>/gi, " | ")
    .replace(
      /<\/(p|div|section|article|header|footer|h[1-6]|li|tr|table|ul|ol|blockquote|pre|dl|dt|dd)>/gi,
      "\n",
    )
    .replace(
      /<(p|div|section|article|header|footer|h[1-6]|li|tr|table|ul|ol|blockquote|pre|dl|dt|dd)\b[^>]*>/gi,
      "\n",
    )
    .replace(/<[^>]+>/g, "");

  const decoded = decodeHtmlEntities(stripped).replace(/\r\n?/g, "\n");
  const lines = decoded.split("\n").map((line) =>
    line
      .replace(/[ \t\f\v]+/g, " ")
      .replace(/\s*\|\s*$/g, "")
      .trim(),
  );
  const out: string[] = [];
  for (const line of lines) {
    if (line === "") {
      if (out.length > 0 && out[out.length - 1] !== "") out.push("");
    } else {
      out.push(line);
    }
  }
  return out.join("\n").trim();
}

function decodeHtmlEntities(text: string): string {
  const named: Record<string, string> = {
    nbsp: " ",
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    mdash: "—",
    ndash: "–",
    hellip: "…",
    middot: "·",
    ldquo: "“",
    rdquo: "”",
    lsquo: "‘",
    rsquo: "’",
    copy: "©",
    reg: "®",
    times: "×",
    divide: "÷",
    bull: "•",
  };
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]+);/gi, (match, code: string) => {
    if (code.startsWith("#")) {
      const numeric =
        code[1]?.toLowerCase() === "x"
          ? Number.parseInt(code.slice(2), 16)
          : Number.parseInt(code.slice(1), 10);
      if (!Number.isFinite(numeric) || numeric <= 0 || numeric > 0x10ffff) return match;
      try {
        return String.fromCodePoint(numeric);
      } catch {
        return match;
      }
    }
    return named[code.toLowerCase()] ?? match;
  });
}

/** 读取主简历最近一份完整性报告，统一返回给 report_read 与 check 两个工具。 */
function latestIntegrityReportPayload(resumes: AgentDeps["resumes"]) {
  const current = resumes.list().currentId;
  if (current === null) {
    return {
      available: false as const,
      message: "还没有主简历，无法读取完整性报告。",
    };
  }
  const reports =
    typeof resumes.listIntegrityReports === "function"
      ? resumes.listIntegrityReports(current).slice().sort((a, b) => {
          const byCreated = (b.createdAt ?? "").localeCompare(a.createdAt ?? "");
          return byCreated !== 0 ? byCreated : b.file.localeCompare(a.file);
        })
      : [];
  const latest = reports[0] ?? null;
  if (latest === null) {
    return {
      available: false as const,
      message:
        "主简历还没有完整性报告。请先调用 resume_integrity_check() 发起评测，完成后再次调用本工具读取。",
    };
  }
  const text = latest.html === undefined ? "" : integrityHtmlToText(latest.html);
  const clipped =
    text.length > INTEGRITY_REPORT_TEXT_LIMIT
      ? `${text.slice(0, INTEGRITY_REPORT_TEXT_LIMIT)}\n…（报告文本过长，已截断）`
      : text;
  return {
    available: true as const,
    file: latest.file,
    score: latest.score,
    createdAt: latest.createdAt,
    dimensions: latest.dimensions ?? [],
    conclusion: latest.conclusion ?? "",
    text: clipped,
    htmlAvailable: latest.html !== undefined,
    note:
      latest.html === undefined
        ? "这是旧版结构化报告，没有整页 HTML，只返回总分与七维分。"
        : "每维的原始满分与依据已在 dimensions 的 comment 中；text 是整页 HTML 报告的可读正文。",
  };
}

export function resumeTools(deps: AgentDeps): ToolSet {
  const { resumes } = deps;

  return {
    resume_read: tool({
      description:
        "读取主简历正文：不传 version 读当前可编辑工作稿（修改前务必先读最新内容）；传 version 读对应定稿版本（先用 resume_versions_list 查版本号）。" +
        "对外使用 / 投递 / 定制 / 面试的基准是最新定稿，没有定稿时才回退当前工作稿。",
      inputSchema: z.object({
        version: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("定稿版本号；不传就读当前工作稿"),
      }),
      execute: ({ version }) => {
        if (version === undefined) return resumes.read({ kind: "main" })?.content ?? "";
        const content = resumes.readVersion(version);
        if (content === null) {
          throw new Error(`定稿 v${version} 不存在，先用 resume_versions_list 查看可用版本。`);
        }
        return content;
      },
    }),
    resume_versions_list: tool({
      description:
        "列出主简历的全部定稿版本（版本号 / 定稿时间 / 内容指纹）与当前工作稿状态（是否已填内容、是否在最新定稿后改过）。" +
        "改稿或引用简历前可先查：当前工作稿用 resume_read()，某个定稿版本用 resume_read({ version })。",
      inputSchema: z.object({}),
      execute: () => {
        const state = resumes.list();
        return {
          current: {
            name: state.items[0]?.name ?? null,
            started: state.started,
            modifiedSinceFinal: state.modifiedSinceFinal,
            latestVersion: state.versions.at(-1)?.version ?? null,
          },
          versions: state.versions.map(({ version, finalizedAt, sha256 }) => ({
            version,
            finalizedAt,
            sha256,
          })),
        };
      },
    }),
    resume_integrity_report_read: tool({
      description:
        "读取主简历最近一次「完整性评估」报告（后台任务 resume-integrity 写入）。" +
        "返回总分、七个维度得分与依据、评测时间，以及根据整页 HTML 报告提取的可读纯文本（包含结论、优先改进项、追问三层风险、改写示例与缺失信息）。" +
        "用户问简历完整性报告、想基于报告改简历或复盘短板时调用；它只读，不重新发起评测，也不修改报告。" +
        "还没有报告时返回 available=false，并提示先调用 resume_integrity_check 生成。",
      inputSchema: z.object({}),
      execute: () => latestIntegrityReportPayload(resumes),
    }),
    resume_write: tool({
      description:
        "整体覆写主简历当前工作稿 resume.md（写入前系统自动快照旧版）。只改当前稿，不会改变任何已定稿版本；要生成新的定稿版本请再调用 resume_finalize。请写入完整 Markdown，不要只写改动片段。",
      inputSchema: z.object({ content: z.string() }),
      execute: ({ content }) => {
        resumes.save({ kind: "main" }, content);
        return "已写入当前主简历工作稿（未定稿；要生成定稿版本请调用 resume_finalize）。";
      },
    }),
    resume_finalize: tool({
      description:
        "把主简历当前工作稿定稿：抽成一个不可变的定稿版本（v1 / v2…），后续修改只改当前稿、不影响已定稿版本。" +
        "内容与最新定稿完全相同时不重复生成。完成后告诉用户新版本号。",
      inputSchema: z.object({}),
      execute: () => {
        const result = resumes.finalizeMain();
        if (!result.created && result.version !== null) {
          return `当前主简历内容与最新定稿 v${result.version.version} 一致，没有生成新版本。`;
        }
        const version = result.version;
        return `已定稿主简历 v${version?.version ?? ""}（${version?.finalizedAt ?? ""}）。之后只改当前工作稿，不会改动这个定稿版本。`;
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
        "把主简历或某个岗位的定制简历渲染成 PDF，写进工作空间缓存并返回文件名与绝对路径。" +
        "在 ego_run 里上传附件简历时直接用返回的绝对路径（chooser.setFiles / setInputFiles）；" +
        "先 export 再上传，不要拿旧的导出文件猜名字。",
      inputSchema: z.object({
        jobId: z.string().optional().describe("岗位 jobId；不传就是主简历"),
      }),
      execute: async ({ jobId }) => {
        // 定制稿与主简历走同一套渲染管线：主简历取最新定稿基准（没有定稿时回退当前稿）。
        const baseline = jobId === undefined ? resumes.readBaseline() : null;
        const markdown =
          jobId === undefined
            ? baseline?.content ?? ""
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
        const base =
          jobId === undefined
            ? resumePdfBaseName(
                markdown,
                resumes.list().items[0]?.name ?? "我的简历",
                baseline?.version ?? null,
              )
            : `定制简历-${jobId}-${stamp}`;
        const fileName = `${base.replace(/[^\w\u4e00-\u9fa5-]/g, "_")}.pdf`;
        const target = path.join(dir, fileName);
        await deps.writeResumePdf(
          { markdown, fileName, imageUrls: uploadImageUrls(deps, markdown) },
          target,
        );
        return {
          file: fileName,
          path: target,
          hint: "在 ego_run 脚本里上传这个文件：chooser.setFiles(path)（或 setInputFiles(path)），path 用上面的绝对路径。",
        };
      },
    }),
  };
}

/**
 * 正文里 `upload/<文件名>` 的图片 → data URL，供导出路由排版用。
 * 读不到的图片直接跳过（导出照常，只是缺那张图），与界面导出的行为一致。
 */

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
 * 主 Agent 与简历子 agent 共用。主 Agent 拿到后，用户说「评估这个岗位」「查一下
 * 主简历完整性」可以一步发起后台任务，不必再派一圈；子 agent 仍在做定制稿 /
 * 评分时复用同一份。
 */
export function scoringTools(deps: AgentDeps): ToolSet {
  const { resumes, jobs, tasks } = deps;

  return {
    job_list: tool({
      description: "列出全部岗位（id / 标题 / 公司 / 薪资带 / Base地 / 详细工作地点 / 匹配度），用于把用户说的岗位对应到 jobId。",
      inputSchema: z.object({}),
      execute: () => jobSummaries(deps),
    }),
    resume_job_evaluate: tool({
      description:
        "发起简历评估后台任务（JD 匹配度评分）：结果写进该岗位的匹配度报告，完成后岗位表的分数会刷新（点分数看评分卡）。被求职偏好硬筛跳过时，用户要求强制评估则传 force=true。",
      inputSchema: z.object({
        jobId: z.string(),
        force: z
          .boolean()
          .optional()
          .describe("忽略求职偏好里的硬筛条件，强制调用模型评估（用于被预筛跳过的岗位）"),
      }),
      execute: async ({ jobId, force }) => {
        if (jobs.get(jobId) === null) throw new Error(`岗位不存在：${jobId}（可用 job_list 查 id）`);
        const previous = tasks.latest("job-match", jobId);
        const task = await tasks.run("job-match", jobId, { force: force === true });
        const lastLine =
          previous !== null && previous.status === "done" && previous.result !== null
            ? `上次结果：${previous.result}\n`
            : "";
        return `${lastLine}任务已发起（${task.id}），不用等它——继续当前对话即可。`;
      },
    }),
    resume_integrity_check: tool({
      description:
        "运行主简历完整性评分（Resume Review 统一七维细则）：发起后台 resume-integrity 任务并等待完成，结果写入简历页「评测」报告；" +
        "返回任务结果与最新报告（score / dimensions / text）。用户要判断主简历好不好、能打几分、做简历诊断时必须调用它——" +
        "对话诊断与后台评测同一口径，不要另算一套分；用户只要已有报告内容时用 resume_integrity_report_read。",
      inputSchema: z.object({}),
      execute: async (_input, { abortSignal }) => {
        const currentId = resumes.list().currentId;
        if (currentId === null) throw new Error("还没有简历。");
        const previous = tasks.latest("resume-integrity", currentId);
        const task =
          previous !== null && previous.status === "running"
            ? previous
            : await tasks.run("resume-integrity", currentId);
        const finished = await tasks.wait(task.id, { signal: abortSignal });
        if (finished.status !== "done") {
          throw new Error(finished.error ?? "主简历完整性评估失败。");
        }
        return {
          taskId: finished.id,
          result: finished.result,
          report: latestIntegrityReportPayload(resumes),
          hint: "报告已写入简历页「评测」。请基于 report 的总分、七维依据与正文做诊断；不要另算一套分或伪造报告。",
        };
      },
    }),
  };
}
