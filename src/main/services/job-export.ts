import fs from "node:fs";

import { dialog, type BrowserWindow } from "electron";

import { jobSourceLabel } from "@shared/job-source";
import type {
  Company,
  Job,
  JobExportResult,
  ExportColumn,
} from "@shared/types";

import type { CompaniesStore } from "../stores/domain/companies";
import type { JobsStore } from "../stores/domain/jobs";

import { buildXlsx } from "./export/xlsx";

/**
 * 岗位表导出（P6 §9）：固定导出 Excel（`.xlsx`），不再让用户选格式。
 *
 * 三个要点：
 * 1. **只导出列表里看到的数据**：渲染层把当前列表（筛选后）的岗位 id 按显示顺序传进来；
 *    不传（Agent / 旧调用）才导出全部。列就是列表里能看到的那些字段。
 * 2. **公式注入**：xlsx 生成层会把以 `= + - @` 开头的字符串强制成文本，岗位标题 /
 *    公司名 / 备注都是用户与网页来的内容，必须走它。
 * 3. **表格数据只建一次**：`jobTableData` / `companyTableData` 同时给界面导出与
 *    Agent 的 `export_write` 用，保证列永远一致。
 */

export interface JobExportDeps {
  jobs: JobsStore;
  companies: CompaniesStore;
}

export async function exportJobs(
  parent: BrowserWindow | null,
  deps: JobExportDeps,
  jobIds?: string[],
): Promise<JobExportResult | null> {
  const all = deps.jobs.list();
  const jobs = jobIds === undefined ? all : selectJobs(all, jobIds);
  if (jobs.length === 0) throw new Error("岗位表还是空的，没有可导出的内容。");

  const companies = new Map(deps.companies.list().map((company) => [company.id, company]));
  const table = jobTableData(jobs, companies);
  const payload = await buildXlsx("岗位表", table.columns, table.rows);

  const stamp = new Date().toISOString().slice(0, 10);
  const options: Electron.SaveDialogOptions = {
    title: "导出岗位表",
    defaultPath: `goodjob-jobs-${stamp}.xlsx`,
    filters: [{ name: "Excel", extensions: ["xlsx"] }],
  };
  const choice =
    parent === null || parent.isDestroyed()
      ? await dialog.showSaveDialog(options)
      : await dialog.showSaveDialog(parent, options);
  if (choice.canceled || choice.filePath === undefined || choice.filePath === "") return null;

  fs.writeFileSync(choice.filePath, payload, { mode: 0o600 });
  return { savedTo: choice.filePath, count: jobs.length };
}

/** 按渲染层给的 id 顺序取岗位；已经不存在的 id 直接跳过，不打断整次导出。 */
function selectJobs(jobs: Job[], jobIds: string[]): Job[] {
  const byId = new Map(jobs.map((job) => [job.id, job]));
  return jobIds.flatMap((id) => {
    const job = byId.get(id);
    return job === undefined ? [] : [job];
  });
}

/** 岗位表的表格列（界面导出与 Agent 的 export_write 共用一份）。 */
export function jobTableData(
  jobs: Job[],
  companies: Map<string, Company>,
): { columns: ExportColumn[]; rows: Record<string, string | number | null>[] } {
  const columns: ExportColumn[] = [
    { key: "title", label: "标题" },
    { key: "company", label: "公司" },
    { key: "salaryBand", label: "薪资带" },
    { key: "baseLocation", label: "Base地" },
    { key: "locationDetail", label: "详细工作地点" },
    { key: "mapUrl", label: "地图链接" },
    { key: "hrActive", label: "招聘者活跃度" },
    { key: "matchScore", label: "匹配度" },
    { key: "stage", label: "当前阶段" },
    { key: "appliedAt", label: "投递时间" },
    { key: "offerSalary", label: "Offer 薪资" },
    { key: "url", label: "链接" },
    { key: "note", label: "备注" },
    { key: "sourcePlatform", label: "来源" },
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
      locationDetail: job.locationDetail,
      mapUrl: job.mapUrl,
      hrActive: job.hrActive,
      matchScore: job.matchReport === null ? null : job.matchReport.score,
      stage: latest?.stage ?? "未投递",
      appliedAt: latest?.at ?? "",
      offerSalary: job.offer?.salary ?? "",
      url: job.url,
      note: job.note,
      sourcePlatform:
        job.sourcePlatform === "" ? "" : jobSourceLabel(job.sourcePlatform),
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
