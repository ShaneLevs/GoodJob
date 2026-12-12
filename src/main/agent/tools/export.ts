import fs from "node:fs";
import path from "node:path";

import { shell } from "electron";
import { tool, type ToolSet } from "ai";
import { z } from "zod";

import { EXPORT_FORMAT_EXTENSIONS, type ExportColumn, type ExportRequest } from "@shared/types";

import { log } from "../../logging/service";
import { EXPORT_FORMAT_HINTS, exportContent } from "../../services/export";
import { companyTableData, jobTableData } from "../../services/job-export";
import type { AgentDeps } from "../deps";

import { uploadImageUrls } from "./upload-images";

/**
 * Agent 的导出工具（主 Agent 独享，写动作挂审批）。
 *
 * 模型不能自己拼任意路径：只能给 `folderKey`（用户授权过的导出目录）+ `subdir`
 * + 文件名，落点由 `services/export/target.ts` 拼并校验（成品绝对路径只作为返回值
 * 回给模型）。没授权任何目录时直接报错并指引去设置，不偷偷写到工作空间里。
 */
export function exportTools(deps: AgentDeps): ToolSet {
  const { exportSettings } = deps;

  return {
    export_folders: tool({
      description:
        "列出用户授权的导出目录（folderKey）与支持的格式。导出前先看一眼有没有可用目录、默认是哪个。",
      inputSchema: z.object({}),
      execute: () => {
        const settings = exportSettings.public();
        return {
          folders: settings.folders.map((folder) => ({
            folderKey: folder.key,
            label: folder.label,
            path: folder.path,
          })),
          defaultKey: settings.folders.length > 0 ? (settings.defaultKey ?? settings.folders[0]?.key) : null,
          formats: Object.keys(EXPORT_FORMAT_EXTENSIONS),
          note:
            settings.folders.length === 0
              ? "还没有授权任何导出目录。请让用户到 设置 → Agent 设置 → 导出位置 里添加一个文件夹，再导出。"
              : "folderKey 不填就用默认目录；子路径用 subdir（最多 4 层），会自动创建。",
        };
      },
    }),

    export_write: tool({
      description:
        "把内容导出成文件，写进用户授权的目录。支持 pdf / docx / xlsx / csv / md / json。" +
        "内容可以自己给（content 是 Markdown / 文本 / JSON；rows + columns 是表格），" +
        "也可以用 source 直接导出现有数据（主简历 / 定制简历 / 岗位表 / 公司表）。" +
        "只能写进已授权目录（folderKey），文件名不带路径；同名文件不会覆盖，会自动加 (2)。" +
        "这是写动作，会弹审批。",
      inputSchema: z.object({
        format: z
          .enum(["pdf", "docx", "xlsx", "csv", "md", "json"])
          .describe("导出格式；成品后缀由格式决定"),
        fileName: z.string().min(1).describe("文件名（不含路径，后缀可省略）"),
        title: z.string().optional().describe("文档标题 / 表格名，可选"),
        content: z
          .string()
          .optional()
          .describe("正文（Markdown 或纯文本）；pdf / docx / md 必填，json 传 JSON 文本"),
        rows: z
          .array(z.record(z.string(), z.union([z.string(), z.number(), z.null()])))
          .optional()
          .describe("表格行（对象数组）；csv / xlsx 必填"),
        columns: z
          .array(
            z.object({
              key: z.string(),
              label: z.string(),
              width: z.number().optional(),
            }),
          )
          .optional()
          .describe("表格列；不传就从第一行的字段名推，表头会用字段名"),
        source: z
          .object({
            kind: z.enum(["resume", "tailored", "jobs", "companies"]),
            jobId: z.string().optional().describe("kind=tailored 时必填"),
          })
          .optional()
          .describe("从现有数据取内容，优先于 content / rows"),
        folderKey: z.string().optional().describe("导出目录 key；不填用默认目录"),
        subdir: z
          .string()
          .optional()
          .describe("相对子路径（最多 4 层，如「GoodJob/2026-12」），不存在会自动创建"),
      }),
      execute: async (input) => {
        const settings = exportSettings.public();
        if (settings.folders.length === 0) {
          throw new Error(
            "还没有授权导出目录。请让用户到「设置 → Agent 设置 → 导出位置」添加一个文件夹，再让我导出。",
          );
        }
        const folder = exportSettings.folder(input.folderKey ?? null);
        if (folder === null) {
          throw new Error(
            `没有这个导出目录：${input.folderKey}。可用目录：${settings.folders
              .map((item) => `${item.key}（${item.label}）`)
              .join("、")}`,
          );
        }

        const request = withSource(deps, input);
        const output = await exportContent(request, folder, input.subdir);
        log("agent", "export:write", {
          format: output.format,
          folderKey: folder.key,
          savedTo: output.savedTo,
          bytes: output.bytes,
          source: input.source?.kind ?? "content",
        });
        return {
          savedTo: output.savedTo,
          fileName: output.fileName,
          bytes: output.bytes,
          folderLabel: folder.label,
          hint: `已导出：${output.fileName}（${formatBytes(output.bytes)}）。需要给用户看位置时用 export_reveal。`,
        };
      },
    }),

    export_reveal: tool({
      description:
        "在访达 / 资源管理器里定位一个刚导出的文件。只接受授权导出目录里的文件路径。",
      inputSchema: z.object({
        savedTo: z.string().min(1).describe("export_write 返回的 savedTo（绝对路径）"),
      }),
      execute: ({ savedTo }) => {
        const resolved = assertAuthorizedFile(deps, savedTo);
        shell.showItemInFolder(resolved);
        return { revealed: true, path: resolved };
      },
    }),
  };
}

type ExportWriteInput = {
  format: ExportRequest["format"];
  fileName: string;
  title?: string;
  content?: string;
  rows?: Record<string, string | number | null>[];
  columns?: ExportColumn[];
  source?: { kind: "resume" | "tailored" | "jobs" | "companies"; jobId?: string };
  folderKey?: string;
  subdir?: string;
};

/** source 优先：从现有数据组装 content / rows，再交给导出服务。 */
function withSource(deps: AgentDeps, input: ExportWriteInput): ExportRequest {
  const base: ExportRequest = {
    format: input.format,
    fileName: input.fileName,
    title: input.title,
    content: input.content,
    rows: input.rows,
    columns: input.columns,
  };
  const source = input.source;
  if (source === undefined) {
    if ((input.format === "pdf" || input.format === "docx" || input.format === "md") && input.content !== undefined) {
      base.imageUrls = uploadImageUrls(deps, input.content);
    }
    return base;
  }

  switch (source.kind) {
    case "resume": {
      requireDocumentFormat(input.format, "主简历");
      const markdown = deps.resumes.read({ kind: "main" })?.content ?? "";
      if (markdown.trim() === "") throw new Error("主简历还是空的，先写一份再导出。");
      return {
        ...base,
        content: markdown,
        rows: undefined,
        imageUrls: uploadImageUrls(deps, markdown),
      };
    }
    case "tailored": {
      requireDocumentFormat(input.format, "定制简历");
      if (source.jobId === undefined || source.jobId === "") {
        throw new Error("source.kind=tailored 时必须给 jobId。");
      }
      const markdown = deps.resumes.readTailored(source.jobId) ?? "";
      if (markdown.trim() === "") {
        throw new Error(`还没有「${source.jobId}」的定制简历。`);
      }
      return {
        ...base,
        content: markdown,
        rows: undefined,
        imageUrls: uploadImageUrls(deps, markdown),
      };
    }
    case "jobs": {
      requireTableFormat(input.format, "岗位表");
      const companies = new Map(deps.companies.list().map((company) => [company.id, company]));
      const table = jobTableData(deps.jobs.list(), companies);
      if (table.rows.length === 0) throw new Error("岗位表还是空的，没有可导出的内容。");
      return { ...base, content: undefined, rows: table.rows, columns: table.columns };
    }
    case "companies": {
      requireTableFormat(input.format, "公司表");
      const table = companyTableData(deps.companies.list());
      if (table.rows.length === 0) throw new Error("公司表还是空的，没有可导出的内容。");
      return { ...base, content: undefined, rows: table.rows, columns: table.columns };
    }
  }
}

function requireDocumentFormat(format: ExportRequest["format"], what: string): void {
  if (format !== "pdf" && format !== "docx" && format !== "md") {
    throw new Error(`${what}是文档，只能导出成 pdf / docx / md，不能导出成 ${format}。`);
  }
}

function requireTableFormat(format: ExportRequest["format"], what: string): void {
  if (!EXPORT_FORMAT_HINTS[format].needsRows && format !== "json") {
    throw new Error(`${what}是表格数据，只能导出成 xlsx / csv / json，不能导出成 ${format}。`);
  }
}

/** 文件必须在某个授权导出目录里（realpath 不越界）。 */
function assertAuthorizedFile(deps: AgentDeps, filePath: string): string {
  let real: string;
  try {
    real = fs.realpathSync(filePath);
  } catch {
    throw new Error(`文件不存在：${filePath}`);
  }
  for (const folder of deps.exportSettings.public().folders) {
    let root: string;
    try {
      root = fs.realpathSync(folder.path);
    } catch {
      continue;
    }
    const relative = path.relative(root, real);
    if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
      return real;
    }
  }
  throw new Error("这个文件不在授权导出目录里，不能定位。");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
