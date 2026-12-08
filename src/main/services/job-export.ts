import fs from "node:fs";

import { dialog, type BrowserWindow } from "electron";

import type { Company, Job, JobExportFormat, JobExportResult } from "@shared/types";

import type { CompaniesStore } from "../stores/domain/companies";
import type { JobsStore } from "../stores/domain/jobs";

/**
 * 岗位表导出（P6 §9）：JSON 完整快照 / CSV 表格列。
 *
 * 两个要点：
 * 1. **CSV 公式注入**：单元格以 `= + - @` 开头时 Excel 会当公式跑。所有单元格先过
 *    `csvSafe`（前缀单引号），岗位标题 / 公司名 / 备注都是用户与网页来的内容，必须走它。
 * 2. **JSON 不裁剪**：导出的用途是备份与外部分析，所以给完整实体（含匹配度 trace），
 *    不像 CSV 只给表格里那几列。
 */

export interface JobExportDeps {
  jobs: JobsStore;
  companies: CompaniesStore;
}

export async function exportJobs(
  parent: BrowserWindow | null,
  deps: JobExportDeps,
  format: JobExportFormat,
): Promise<JobExportResult | null> {
  const jobs = deps.jobs.list();
  if (jobs.length === 0) throw new Error("岗位表还是空的，没有可导出的内容。");

  const companies = new Map(deps.companies.list().map((company) => [company.id, company]));
  const stamp = new Date().toISOString().slice(0, 10);
  const payload =
    format === "json"
      ? `${JSON.stringify(buildSnapshot(jobs, companies), null, 2)}\n`
      : `\ufeff${buildCsv(jobs, companies)}`;

  const options: Electron.SaveDialogOptions = {
    title: format === "json" ? "导出岗位快照" : "导出岗位表",
    defaultPath: `goodjob-jobs-${stamp}.${format === "json" ? "json" : "csv"}`,
    filters:
      format === "json"
        ? [{ name: "JSON", extensions: ["json"] }]
        : [{ name: "CSV", extensions: ["csv"] }],
  };
  const choice =
    parent === null || parent.isDestroyed()
      ? await dialog.showSaveDialog(options)
      : await dialog.showSaveDialog(parent, options);
  if (choice.canceled || choice.filePath === undefined || choice.filePath === "") return null;

  fs.writeFileSync(choice.filePath, payload, { mode: 0o600 });
  return { savedTo: choice.filePath, format, count: jobs.length };
}

/** JSON 快照：岗位完整实体 + 公司名（公司本体单独一节，避免重复）。 */
function buildSnapshot(jobs: Job[], companies: Map<string, Company>): unknown {
  const referenced = new Set(jobs.map((job) => job.companyId).filter((id): id is string => id !== null));
  return {
    exportedAt: new Date().toISOString(),
    schema: 1,
    companyCount: referenced.size,
    jobCount: jobs.length,
    companies: [...referenced]
      .map((id) => companies.get(id))
      .filter((company): company is Company => company !== undefined),
    jobs,
  };
}

/** CSV 表头：与岗位表列一致 + 备注与链接（导出后能用 Excel 筛 / 排序）。 */
const CSV_HEADER = [
  "标题",
  "公司",
  "薪资带",
  "Base地",
  "匹配度",
  "当前阶段",
  "投递时间",
  "Offer 薪资",
  "链接",
  "备注",
  "来源平台",
  "更新时间",
];

function buildCsv(jobs: Job[], companies: Map<string, Company>): string {
  const lines = [CSV_HEADER.map(csvSafe).join(",")];
  for (const job of jobs) {
    const latest = job.timeline.at(-1) ?? null;
    const company = job.companyId === null ? null : companies.get(job.companyId) ?? null;
    lines.push(
      [
        job.title,
        company?.name ?? (job.companyId === null ? "" : "公司已删除"),
        job.salaryBand,
        job.baseLocation,
        job.matchReport === null ? "" : String(job.matchReport.score),
        latest?.stage ?? "未投递",
        latest?.at ?? "",
        job.offer?.salary ?? "",
        job.url,
        job.note,
        job.sourcePlatform,
        job.updatedAt,
      ]
        .map(csvSafe)
        .join(","),
    );
  }
  // 结尾补换行：Excel 与多数工具都接受，追加行时也不用改上一行。
  return `${lines.join("\r\n")}\r\n`;
}

/**
 * 单个 CSV 单元格的安全化：
 * - 以 `= + - @` 开头（Excel 公式触发符）→ 前缀单引号，强制当文本；
 * - 含逗号 / 双引号 / 换行 → 双引号包裹，内部双引号翻倍。
 */
export function csvSafe(value: string): string {
  const text = value.replace(/\r\n?/g, "\n");
  const guarded = /^[=+\-@\t]/.test(text) ? `'${text}` : text;
  if (/[",\n]/.test(guarded)) return `"${guarded.replace(/"/g, '""')}"`;
  return guarded;
}

