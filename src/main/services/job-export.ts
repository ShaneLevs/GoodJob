import fs from "node:fs";

import { dialog, type BrowserWindow } from "electron";

import type {
  Company,
  Job,
  JobExportFormat,
  JobExportResult,
  ExportColumn,
} from "@shared/types";

import type { CompaniesStore } from "../stores/domain/companies";
import type { JobsStore } from "../stores/domain/jobs";

import { buildCsv } from "./export/csv";
import { buildXlsx } from "./export/xlsx";

/**
 * 岗位表导出（P6 §9）：JSON 完整快照 / CSV 表格列 / Excel 表格。
 *
 * 三个要点：
 * 1. **CSV 公式注入**：单元格以 `= + - @` 开头时 Excel 会当公式跑。所有单元格先过
 *    `csvSafe`（前缀单引号），岗位标题 / 公司名 / 备注都是用户与网页来的内容，必须走它。
 * 2. **JSON 不裁剪**：导出的用途是备份与外部分析，所以给完整实体（含匹配度 trace），
 *    不像 CSV 只给表格里那几列。
 * 3. **表格数据只建一次**：CSV 与 XLSX 共用 `jobTableData` / `companyTableData`，
 *    保证两个格式的列永远一致；Agent 的 `export_write` 也从这里取行。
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
  const table = format === "json" ? null : jobTableData(jobs, companies);
  const payload =
    format === "json"
      ? `${JSON.stringify(buildSnapshot(jobs, companies), null, 2)}\n`
      : format === "csv"
        ? buildCsv(table!.columns, table!.rows)
        : await buildXlsx("岗位表", table!.columns, table!.rows);

  const extensions = format === "json" ? ["json"] : format === "csv" ? ["csv"] : ["xlsx"];
  const options: Electron.SaveDialogOptions = {
    title: format === "json" ? "导出岗位快照" : "导出岗位表",
    defaultPath: `goodjob-jobs-${stamp}.${format}`,
    filters: [{ name: format === "json" ? "JSON" : format === "csv" ? "CSV" : "Excel", extensions }],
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

/** 岗位表的表格列：CSV / XLSX 共用一份，导出后能用 Excel 筛 / 排序。 */
export function jobTableData(
  jobs: Job[],
  companies: Map<string, Company>,
): { columns: ExportColumn[]; rows: Record<string, string | number | null>[] } {
  const columns: ExportColumn[] = [
    { key: "title", label: "标题" },
    { key: "company", label: "公司" },
    { key: "salaryBand", label: "薪资带" },
    { key: "baseLocation", label: "Base地" },
    { key: "matchScore", label: "匹配度" },
    { key: "stage", label: "当前阶段" },
    { key: "appliedAt", label: "投递时间" },
    { key: "offerSalary", label: "Offer 薪资" },
    { key: "url", label: "链接" },
    { key: "note", label: "备注" },
    { key: "sourcePlatform", label: "来源平台" },
    { key: "updatedAt", label: "更新时间" },
  ];
  const rows = jobs.map((job) => {
    const latest = job.timeline.at(-1) ?? null;
    const company = job.companyId === null ? null : companies.get(job.companyId) ?? null;
    return {
      title: job.title,
      company: company?.name ?? (job.companyId === null ? "" : "公司已删除"),
      salaryBand: job.salaryBand,
      baseLocation: job.baseLocation,
      matchScore: job.matchReport === null ? null : job.matchReport.score,
      stage: latest?.stage ?? "未投递",
      appliedAt: latest?.at ?? "",
      offerSalary: job.offer?.salary ?? "",
      url: job.url,
      note: job.note,
      sourcePlatform: job.sourcePlatform,
      updatedAt: job.updatedAt,
    } satisfies Record<string, string | number | null>;
  });
  return { columns, rows };
}

/** 公司档案的表格列（Agent 导出与后续界面导出共用）。 */
export function companyTableData(companies: Company[]): {
  columns: ExportColumn[];
  rows: Record<string, string | number | null>[];
} {
  const columns: ExportColumn[] = [
    { key: "name", label: "名称" },
    { key: "industry", label: "行业" },
    { key: "scale", label: "规模" },
    { key: "city", label: "城市" },
    { key: "website", label: "官网" },
    { key: "source", label: "了解渠道" },
    { key: "legalName", label: "工商全称" },
    { key: "registeredCapital", label: "注册资本" },
    { key: "legalStatus", label: "经营状态" },
    { key: "laborDisputeCount", label: "劳动争议数" },
    { key: "researchedAt", label: "调研时间" },
    { key: "updatedAt", label: "更新时间" },
  ];
  const rows = companies.map((company) => ({
    name: company.name,
    industry: company.industry,
    scale: company.scale,
    city: company.city,
    website: company.website,
    source: company.source,
    legalName: company.registration.legalName,
    registeredCapital: company.registration.registeredCapital,
    legalStatus: company.registration.status,
    laborDisputeCount: company.legal.laborDisputeCount,
    researchedAt: company.researchedAt ?? "",
    updatedAt: company.updatedAt,
  }));
  return { columns, rows };
}

/**
 * CSV 单元格安全化（公式注入防护）。
 * 从旧位置保留导出，现有冒烟脚本仍从这里 import。
 */
export { csvSafe } from "./export/csv";
