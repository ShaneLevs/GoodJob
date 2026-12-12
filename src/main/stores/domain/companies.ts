import type {
  Company,
  CompanyLegal,
  CompanyLinks,
  CompanyPatch,
  CompanyRegistration,
} from "@shared/types";

import type { WorkspacePaths } from "../../workspace/paths";
import {
  isRecord,
  JsonCollectionStore,
  newId,
  nullableStr,
  nowIso,
  str,
} from "../json-collection";

/* ————————————————————————— 公司 ————————————————————————— */

/** 工商信息的固定字段表：create / update / revive 三处共用，避免字段漏搬。 */
const REGISTRATION_FIELDS = [
  "legalName",
  "creditCode",
  "legalRepresentative",
  "registeredCapital",
  "establishedAt",
  "status",
  "registeredAddress",
  "businessScope",
] as const;

const LINK_FIELDS = ["boss", "wenshu"] as const;

function emptyRegistration(): CompanyRegistration {
  return {
    legalName: "",
    creditCode: "",
    legalRepresentative: "",
    registeredCapital: "",
    establishedAt: "",
    status: "",
    registeredAddress: "",
    businessScope: "",
  };
}

function emptyLinks(): CompanyLinks {
  return { boss: "", wenshu: "" };
}

function emptyLegal(): CompanyLegal {
  return { checkedAt: null, laborDisputeCount: null, summary: "" };
}

/**
 * 链接只收绝对 http(s) 地址（`//host/path` 补成 https）。
 * 相对路径、随手写的公司名一律丢弃——渲染层要拿它直接开系统浏览器。
 */
function normalizeLink(raw: string): string {
  const value = raw.trim();
  if (value === "") return "";
  if (value.startsWith("//")) return `https:${value}`;
  // BOSS 页面里的公司主页链接是相对路径（/gongsi/<id>.html）：补上站点域名，
  // 别让一条真实链接因为少了 host 被静默丢掉。
  if (value.startsWith("/gongsi/")) return `https://www.zhipin.com${value}`;
  return /^https?:\/\//i.test(value) ? value : "";
}

function mergeRegistration(
  current: CompanyRegistration,
  patch: Partial<CompanyRegistration> | undefined,
): CompanyRegistration {
  if (patch === undefined) return current;
  const next = { ...current };
  for (const key of REGISTRATION_FIELDS) {
    const value = patch[key];
    if (typeof value === "string") next[key] = value.trim();
  }
  return next;
}

function mergeLinks(current: CompanyLinks, patch: Partial<CompanyLinks> | undefined): CompanyLinks {
  if (patch === undefined) return current;
  const next = { ...current };
  for (const key of LINK_FIELDS) {
    const value = patch[key];
    if (typeof value === "string") next[key] = normalizeLink(value);
  }
  return next;
}

/**
 * 司法风险摘要：内容（案件数 / 摘要）变了才刷新检索时间，
 * 只补 checkedAt 或传同样的值时保持原时间。
 */
function mergeLegal(
  current: CompanyLegal,
  patch: Partial<CompanyLegal> | undefined,
  now: string,
): CompanyLegal {
  if (patch === undefined) return current;
  const next = { ...current };
  let contentChanged = false;
  if (typeof patch.summary === "string") {
    const summary = patch.summary.trim();
    if (summary !== current.summary) contentChanged = true;
    next.summary = summary;
  }
  if (patch.laborDisputeCount === null) {
    if (current.laborDisputeCount !== null) contentChanged = true;
    next.laborDisputeCount = null;
  } else if (typeof patch.laborDisputeCount === "number" && Number.isFinite(patch.laborDisputeCount)) {
    const count = Math.max(0, Math.trunc(patch.laborDisputeCount));
    if (count !== current.laborDisputeCount) contentChanged = true;
    next.laborDisputeCount = count;
  }
  if (typeof patch.checkedAt === "string") {
    next.checkedAt = patch.checkedAt.trim() || null;
  } else if (patch.checkedAt === null) {
    next.checkedAt = null;
  } else if (contentChanged) {
    next.checkedAt = now;
  }
  return next;
}

/**
 * 公司档案（`companies/<id>.json`）。字段校验 + 默认值在这里，
 * IPC CRUD 与 Agent 的 company_* 工具走同一套入口。
 */
export class CompaniesStore {
  private readonly store: JsonCollectionStore<Company>;

  constructor(workspace: WorkspacePaths, onChange?: () => void) {
    this.store = new JsonCollectionStore(workspace, "companies", "co_", reviveCompany, onChange);
  }

  useWorkspace(workspace: WorkspacePaths): void {
    this.store.useWorkspace(workspace);
  }

  list(): Company[] {
    return this.store.list();
  }

  get(id: string): Company | null {
    return this.store.get(id);
  }

  /**
   * 按名称找公司：先比归一化后的全名，再退一步比去掉法人后缀的核心名，
   * 「字节跳动」「字节跳动有限公司」「ByteDance 」都能落到同一条档案上。
   * 只做确定性匹配，不做模糊打分——宁可新建，也不要把两家不相干的公司合并。
   */
  findByName(name: string): { company: Company; match: "exact" | "core" } | null {
    const target = normalizeCompanyName(name);
    if (target === "") return null;
    const all = this.store.list();
    const exact = all.find((company) => normalizeCompanyName(company.name) === target);
    if (exact !== undefined) return { company: exact, match: "exact" };

    const targetCore = coreCompanyName(target);
    if (targetCore.length < 2) return null;
    const core = all.find((company) => coreCompanyName(normalizeCompanyName(company.name)) === targetCore);
    return core === undefined ? null : { company: core, match: "core" };
  }

  /**
   * 有同名就返回已有的，没有才新建。Agent 建档（岗位带出公司名）走这里，
   * 免得同一个公司被反复建出「字节跳动」「字节跳动有限公司」两条。
   * 已有档案只补**空着的**字段（工商信息 / 链接 / 司法风险 / 快照），
   * 不拿自动识别出来的信息覆盖用户写过的内容。
   */
  ensure(patch: CompanyPatch): { company: Company; created: boolean } {
    const found = this.findByName(patch.name ?? "");
    if (found === null) return { company: this.create(patch), created: true };
    const fill = this.fillBlanks(found.company, patch);
    if (Object.keys(fill).length === 0) return { company: found.company, created: false };
    return { company: this.update(found.company.id, fill), created: false };
  }

  /** 同名档案的补空逻辑：只收集「当前为空且新值非空」的字段。 */
  private fillBlanks(current: Company, patch: CompanyPatch): CompanyPatch {
    const fill: CompanyPatch = {};
    for (const key of ["industry", "scale", "city", "website", "source"] as const) {
      const value = patch[key];
      if (current[key].trim() === "" && typeof value === "string" && value.trim() !== "") {
        fill[key] = value;
      }
    }
    if (patch.registration !== undefined) {
      const registration: Partial<CompanyRegistration> = {};
      for (const key of REGISTRATION_FIELDS) {
        const value = patch.registration[key];
        if (
          current.registration[key].trim() === "" &&
          typeof value === "string" &&
          value.trim() !== ""
        ) {
          registration[key] = value;
        }
      }
      if (Object.keys(registration).length > 0) fill.registration = registration;
    }
    if (patch.links !== undefined) {
      const links: Partial<CompanyLinks> = {};
      for (const key of LINK_FIELDS) {
        const value = patch.links[key];
        if (current.links[key] !== "" || typeof value !== "string") continue;
        const normalized = normalizeLink(value);
        if (normalized !== "") links[key] = normalized;
      }
      if (Object.keys(links).length > 0) fill.links = links;
    }
    // 查过（checkedAt 非空）就不再覆盖司法风险结论，哪怕新值不同。
    if (patch.legal !== undefined && current.legal.checkedAt === null) {
      const hasContent =
        (typeof patch.legal.summary === "string" && patch.legal.summary.trim() !== "") ||
        typeof patch.legal.laborDisputeCount === "number";
      if (hasContent) fill.legal = patch.legal;
    }
    if (
      current.research.trim() === "" &&
      typeof patch.research === "string" &&
      patch.research.trim() !== ""
    ) {
      fill.research = patch.research;
    }
    return fill;
  }

  create(patch: CompanyPatch): Company {
    const name = (patch.name ?? "").trim();
    if (name === "") throw new Error("公司名称不能为空。");
    const now = nowIso();
    const company: Company = {
      id: newId("co_"),
      name,
      industry: (patch.industry ?? "").trim(),
      scale: (patch.scale ?? "").trim(),
      city: (patch.city ?? "").trim(),
      website: (patch.website ?? "").trim(),
      source: (patch.source ?? "").trim(),
      registration: mergeRegistration(emptyRegistration(), patch.registration),
      links: mergeLinks(emptyLinks(), patch.links),
      legal: mergeLegal(emptyLegal(), patch.legal, now),
      research: patch.research ?? "",
      researchedAt: patch.research !== undefined && patch.research !== "" ? now : null,
      createdAt: now,
      updatedAt: now,
    };
    this.store.put(company);
    return company;
  }

  update(id: string, patch: CompanyPatch): Company {
    const current = this.mustGet(id);
    const now = nowIso();
    const next: Company = { ...current, updatedAt: now };
    if (patch.name !== undefined) {
      const name = patch.name.trim();
      if (name === "") throw new Error("公司名称不能为空。");
      next.name = name;
    }
    if (patch.industry !== undefined) next.industry = patch.industry.trim();
    if (patch.scale !== undefined) next.scale = patch.scale.trim();
    if (patch.city !== undefined) next.city = patch.city.trim();
    if (patch.website !== undefined) next.website = patch.website.trim();
    if (patch.source !== undefined) next.source = patch.source.trim();
    if (patch.registration !== undefined) {
      next.registration = mergeRegistration(current.registration, patch.registration);
    }
    if (patch.links !== undefined) next.links = mergeLinks(current.links, patch.links);
    if (patch.legal !== undefined) next.legal = mergeLegal(current.legal, patch.legal, now);
    if (patch.research !== undefined && patch.research !== current.research) {
      // 调研快照动了才刷新时间，改别的字段不算「重新调研」。
      next.research = patch.research;
      next.researchedAt = now;
    }
    this.store.put(next);
    return next;
  }

  remove(id: string): void {
    if (!this.store.remove(id)) throw new Error(`公司不存在：${id}`);
    // 不级联：引用它的岗位保留，渲染层按悬空引用提示。
  }

  private mustGet(id: string): Company {
    const current = this.store.get(id);
    if (current === null) throw new Error(`公司不存在：${id}（可用 company_list 查 id）`);
    return current;
  }
}

/** 公司名比较用的归一化：忽略大小写、空白与常见标点。 */
function normalizeCompanyName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s\u3000]+/g, "")
    .replace(/[·・,，.。、/\\（）()【】\[\]「」《》"']/g, "");
}

/** 去掉法人后缀的核心名：「字节跳动有限公司」与「字节跳动」视为同一家。 */
function coreCompanyName(normalized: string): string {
  return normalized.replace(/(股份有限公司|有限责任公司|有限公司|集团|公司)$/u, "");
}

function reviveRegistration(raw: unknown): CompanyRegistration {
  const registration = emptyRegistration();
  if (!isRecord(raw)) return registration;
  for (const key of REGISTRATION_FIELDS) registration[key] = str(raw[key]).trim();
  return registration;
}

function reviveLinks(raw: unknown): CompanyLinks {
  const links = emptyLinks();
  if (!isRecord(raw)) return links;
  for (const key of LINK_FIELDS) links[key] = normalizeLink(str(raw[key]));
  return links;
}

function reviveLegal(raw: unknown): CompanyLegal {
  if (!isRecord(raw)) return emptyLegal();
  const count = raw.laborDisputeCount;
  return {
    checkedAt: nullableStr(raw.checkedAt),
    laborDisputeCount:
      typeof count === "number" && Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : null,
    summary: str(raw.summary),
  };
}

function reviveCompany(raw: unknown, file: string): Company | null {
  if (!isRecord(raw)) return null;
  const id = file.slice(0, -".json".length);
  const now = nowIso();
  return {
    id,
    name: str(raw.name).trim() || "未命名公司",
    industry: str(raw.industry),
    scale: str(raw.scale),
    city: str(raw.city),
    website: str(raw.website),
    source: str(raw.source),
    registration: reviveRegistration(raw.registration),
    links: reviveLinks(raw.links),
    legal: reviveLegal(raw.legal),
    research: str(raw.research),
    researchedAt: nullableStr(raw.researchedAt),
    createdAt: str(raw.createdAt) || now,
    updatedAt: str(raw.updatedAt) || now,
  };
}
