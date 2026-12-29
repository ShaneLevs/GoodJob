import { useCallback, useEffect, useMemo, useState } from "react";

import { Briefcase, Building2, LoaderCircle, Plus } from "lucide-react";

import {
  defaultCompaniesPanelFilter,
  type CompaniesPanelFilter,
  type Company,
  type Job,
} from "@shared/types";

import { DocumentPreview } from "@/components/document/DocumentPreview";
import { Favicon } from "@/components/shared/Favicon";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

import { DeleteDialog } from "../shared/DeleteDialog";
import { ClearFilters, FilterSearch, FilterSelect } from "../shared/filter-bits";
import { useRestoredListScroll } from "../shared/list-scroll";
import {
  buildCityOptions,
  buildFilterOptions,
  cityOf,
  FILTER_ALL,
  FILTER_EMPTY,
} from "../shared/list-filters";
import { useDomainChange } from "../shared/use-domain-change";
import { ResumeMarkdownEditor } from "../shared/ResumeMarkdownEditor";
import { DetailGrid, DetailItem, DetailSection, ExternalLink } from "../shared/detail-bits";

/** 公司数据的读取与订阅（列表面板与详情面板共用）；岗位只用来统计每家公司的岗位数。 */
function useCompanies(): {
  companies: Company[] | null;
  jobs: Job[] | null;
  error: string | null;
  reload: () => void;
} {
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback((): void => {
    setError(null);
    void window.goodjob.companies
      .list()
      .then(setCompanies)
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      });
    void window.goodjob.jobs
      .list()
      .then(setJobs)
      .catch(() => setJobs([]));
  }, []);
  useEffect(() => reload(), [reload]);
  // Agent 建档岗位时可能顺手建了公司，或新增了岗位：两类变化都刷新，岗位数跟着更新。
  useDomainChange(["companies", "jobs"], reload);
  return { companies, jobs, error, reload };
}

/** 每家公司的岗位数（job.companyId 指向公司；悬空引用不计入）。 */
function jobCountsOf(jobs: readonly Job[] | null): Map<string, number> {
  const counts = new Map<string, number>();
  for (const job of jobs ?? []) {
    if (job.companyId === null) continue;
    counts.set(job.companyId, (counts.get(job.companyId) ?? 0) + 1);
  }
  return counts;
}

/**
 * 公司面板（右栏列表）：名称 / 行业 / 城市 / 更新时间，点行进 `company:<id>`。
 * 宽表在这里没有意义：侧栏只负责"有哪些公司"，档案与调研在详情面板里看。
 */
export function CompaniesPanel({
  filter,
  onFilterChange,
  onOpenCompany,
}: {
  filter: CompaniesPanelFilter;
  onFilterChange: (next: CompaniesPanelFilter) => void;
  onOpenCompany: (companyId: string) => void;
}) {
  const { companies, jobs, error, reload } = useCompanies();
  const scroll = useRestoredListScroll("companies", companies !== null);
  const jobCounts = useMemo(() => jobCountsOf(jobs), [jobs]);
  const [creating, setCreating] = useState(false);
  // 筛选条件住在 App 里：切页签 / 收起右栏不丢，Agent 也能通过 panel_filter 改。
  const { query, city: cityFilter, industry: industryFilter } = filter;
  const { scale: scaleFilter, research: researchFilter } = filter;

  const patchFilter = (patch: Partial<CompaniesPanelFilter>): void => {
    onFilterChange({ ...filter, ...patch });
  };

  const cityOptions = useMemo(
    () => buildCityOptions((companies ?? []).map((company) => company.city)),
    [companies],
  );
  const industryOptions = useMemo(
    () => buildFilterOptions((companies ?? []).map((company) => company.industry), "行业：全部", "行业"),
    [companies],
  );
  const scaleOptions = useMemo(
    () => buildFilterOptions((companies ?? []).map((company) => company.scale), "规模：全部", "规模"),
    [companies],
  );

  const hasFilters =
    query.trim() !== "" ||
    cityFilter !== FILTER_ALL ||
    industryFilter !== FILTER_ALL ||
    scaleFilter !== FILTER_ALL ||
    researchFilter !== FILTER_ALL;

  const clearFilters = (): void => {
    onFilterChange(defaultCompaniesPanelFilter());
  };

  const rows = useMemo(() => {
    if (companies === null) return null;
    const needle = query.trim().toLowerCase();
    return companies
      .filter((company) => {
        if (cityFilter !== FILTER_ALL) {
          const city = company.city.trim();
          if (cityFilter === FILTER_EMPTY) {
            if (city !== "") return false;
          } else if (cityOf(company.city) !== cityFilter) {
            return false;
          }
        }
        if (industryFilter !== FILTER_ALL) {
          const industry = company.industry.trim();
          if (industryFilter === FILTER_EMPTY) {
            if (industry !== "") return false;
          } else if (industry !== industryFilter) {
            return false;
          }
        }
        if (scaleFilter !== FILTER_ALL) {
          const scale = company.scale.trim();
          if (scaleFilter === FILTER_EMPTY) {
            if (scale !== "") return false;
          } else if (scale !== scaleFilter) {
            return false;
          }
        }
        if (researchFilter !== FILTER_ALL) {
          const hasResearch = company.research.trim() !== "";
          if (researchFilter === "has" && !hasResearch) return false;
          if (researchFilter === "none" && hasResearch) return false;
        }
        if (needle === "") return true;
        return [company.name, company.industry, company.city, company.scale, company.source, company.research]
          .join("\n")
          .toLowerCase()
          .includes(needle);
      })
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [companies, query, cityFilter, industryFilter, scaleFilter, researchFilter]);

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2">
        {companies !== null && (
          <span className="text-xs text-muted-foreground">
            {hasFilters && rows !== null ? `${rows.length} / ${companies.length} 家` : `${companies.length} 家`}
          </span>
        )}
        {error !== null && (
          <span className="min-w-0 flex-1 truncate text-xs text-destructive" title={error}>
            {error}
          </span>
        )}
        <Button size="sm" className="ml-auto" onClick={() => setCreating(true)}>
          <Plus />
          新建公司
        </Button>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/40 px-2 py-1.5">
        <FilterSearch
          value={query}
          onChange={(next) => patchFilter({ query: next })}
          placeholder="搜公司 / 行业 / 调研"
        />
        <FilterSelect
          value={cityFilter}
          options={cityOptions}
          onChange={(next) => patchFilter({ city: next })}
          ariaLabel="按城市筛选"
        />
        <FilterSelect
          value={industryFilter}
          options={industryOptions}
          onChange={(next) => patchFilter({ industry: next })}
          ariaLabel="按行业筛选"
        />
        <FilterSelect
          value={scaleFilter}
          options={scaleOptions}
          onChange={(next) => patchFilter({ scale: next })}
          ariaLabel="按公司规模筛选"
        />
        <FilterSelect
          value={researchFilter}
          options={[
            { value: FILTER_ALL, label: "调研：全部" },
            { value: "has", label: "调研：有快照" },
            { value: "none", label: "调研：没有" },
          ]}
          onChange={(next) =>
            patchFilter({ research: next as CompaniesPanelFilter["research"] })
          }
          ariaLabel="按调研状态筛选"
        />
        {hasFilters && <ClearFilters onClear={clearFilters} />}
      </div>

      <div ref={scroll.ref} onScroll={scroll.onScroll} className="min-h-0 flex-1 overflow-y-auto">
        {rows === null ? (
          <div className="grid h-full place-items-center text-sm text-muted-foreground">
            正在加载…
          </div>
        ) : rows.length === 0 ? (
          companies !== null && companies.length > 0 && hasFilters ? (
            <div className="grid h-full place-items-center p-6 text-center">
              <div className="grid gap-2">
                <p className="text-sm text-muted-foreground">没有符合筛选条件的公司。</p>
                <Button variant="outline" size="sm" onClick={clearFilters}>
                  清除筛选
                </Button>
              </div>
            </div>
          ) : (
            <div className="grid h-full place-items-center p-6">
              <Empty className="max-w-xs">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Building2 />
                  </EmptyMedia>
                  <EmptyTitle>还没有公司</EmptyTitle>
                  <EmptyDescription>
                    在左边对话里让 Agent 记录公司资料，岗位建档时带公司名也会自动进这里。
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            </div>
          )
        ) : (
          <ul className="divide-y divide-border/50">
            {rows.map((company) => (
              <li key={company.id}>
                <button
                  type="button"
                  className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left outline-none transition-colors hover:bg-foreground/[0.05] focus-visible:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/30 focus-visible:ring-inset"
                  onClick={() => onOpenCompany(company.id)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{company.name}</span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
                      {company.industry === "" ? "未填行业" : company.industry}
                      {company.city !== "" && <span>{company.city}</span>}
                      {company.scale !== "" && <span>{company.scale}</span>}
                      {jobs !== null && (
                        <span>{jobCounts.get(company.id) ?? 0} 个岗位</span>
                      )}
                      {company.research.trim() !== "" && <span>有调研</span>}
                      {company.legal.laborDisputeCount !== null && company.legal.laborDisputeCount > 0 && (
                        <span className="text-warning">劳动争议 {company.legal.laborDisputeCount}</span>
                      )}
                    </span>
                  </span>
                  <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                    {formatTime(company.updatedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <CompanyEditDialog target={creating ? "new" : null} onClose={() => setCreating(false)} onSaved={reload} />
    </div>
  );
}

const EDIT_FIELDS = [
  { key: "name", label: "名称", required: true, placeholder: "如：字节跳动" },
  { key: "industry", label: "行业", required: false, placeholder: "如：互联网 / 教育" },
  { key: "scale", label: "规模", required: false, placeholder: "如：10000+ 人" },
  { key: "city", label: "城市", required: false, placeholder: "如：北京" },
  { key: "website", label: "官网", required: false, placeholder: "https://…" },
  { key: "source", label: "来源", required: false, placeholder: "内推 / 招聘平台 / 官网" },
] as const;

/** 工商信息（BOSS 公司主页 / 国家企业信用信息公示系统摘录）。 */
const REGISTRATION_FIELDS = [
  { key: "legalName", label: "工商全称", placeholder: "营业执照上的完整名称" },
  { key: "creditCode", label: "统一社会信用代码", placeholder: "18 位" },
  { key: "legalRepresentative", label: "法定代表人", placeholder: "如：张三" },
  { key: "registeredCapital", label: "注册资本", placeholder: "如：1000 万元人民币" },
  { key: "establishedAt", label: "成立日期", placeholder: "如：2012-03-15" },
  { key: "status", label: "经营状态", placeholder: "存续 / 在业 / 注销…" },
  { key: "registeredAddress", label: "注册地", placeholder: "如：北京市海淀区…" },
] as const;

const LINK_FIELDS = [
  {
    key: "boss",
    label: "BOSS 公司主页",
    placeholder: "https://www.zhipin.com/gongsi/…html",
  },
  { key: "wenshu", label: "裁判文书网检索页", placeholder: "https://wenshu.court.gov.cn/…" },
] as const;

const EMPTY_TEXT = <span className="text-muted-foreground">—</span>;

/** 新建 / 编辑公司资料（弹窗：表单不适合塞进窄侧栏）。 */
export function CompanyEditDialog({
  target,
  onClose,
  onSaved,
}: {
  target: Company | "new" | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const isNew = target === "new";
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (target === null) return;
    setError(null);
    if (target === "new") {
      setDraft({});
      return;
    }
    setDraft({
      name: target.name,
      industry: target.industry,
      scale: target.scale,
      city: target.city,
      website: target.website,
      source: target.source,
      ...Object.fromEntries(
        REGISTRATION_FIELDS.map((field) => [`reg.${field.key}`, target.registration[field.key]]),
      ),
      "reg.businessScope": target.registration.businessScope,
      ...Object.fromEntries(LINK_FIELDS.map((field) => [`link.${field.key}`, target.links[field.key]])),
      "legal.count":
        target.legal.laborDisputeCount === null ? "" : String(target.legal.laborDisputeCount),
      "legal.summary": target.legal.summary,
    });
  }, [target]);

  const submit = (): void => {
    const name = draft.name?.trim() ?? "";
    if (name === "") {
      setError("名称是必填的。");
      return;
    }
    const countText = draft["legal.count"]?.trim() ?? "";
    const laborDisputeCount = countText === "" ? null : Number(countText);
    if (laborDisputeCount !== null && (!Number.isFinite(laborDisputeCount) || laborDisputeCount < 0)) {
      setError("劳动争议案件数要填 0 或正整数。");
      return;
    }
    for (const key of ["boss", "wenshu"] as const) {
      const value = draft[`link.${key}`]?.trim() ?? "";
      if (value !== "" && !/^(https?:\/\/|\/\/|\/gongsi\/)/i.test(value)) {
        setError("链接要填完整地址（以 https:// 开头）。");
        return;
      }
    }
    setSaving(true);
    setError(null);
    const patch = {
      name,
      industry: draft.industry?.trim() ?? "",
      scale: draft.scale?.trim() ?? "",
      city: draft.city?.trim() ?? "",
      website: draft.website?.trim() ?? "",
      source: draft.source?.trim() ?? "",
      registration: {
        legalName: draft["reg.legalName"]?.trim() ?? "",
        creditCode: draft["reg.creditCode"]?.trim() ?? "",
        legalRepresentative: draft["reg.legalRepresentative"]?.trim() ?? "",
        registeredCapital: draft["reg.registeredCapital"]?.trim() ?? "",
        establishedAt: draft["reg.establishedAt"]?.trim() ?? "",
        status: draft["reg.status"]?.trim() ?? "",
        registeredAddress: draft["reg.registeredAddress"]?.trim() ?? "",
        businessScope: draft["reg.businessScope"]?.trim() ?? "",
      },
      links: {
        boss: draft["link.boss"]?.trim() ?? "",
        wenshu: draft["link.wenshu"]?.trim() ?? "",
      },
      legal: {
        laborDisputeCount,
        summary: draft["legal.summary"]?.trim() ?? "",
      },
    };
    const request = isNew
      ? window.goodjob.companies.create(patch)
      : window.goodjob.companies.update((target as Company).id, patch);
    void request
      .then(() => {
        onClose();
        onSaved();
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setSaving(false));
  };

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{isNew ? "新建公司" : "编辑公司"}</DialogTitle>
          <DialogDescription>
            调研结论不在这里：进公司详情点「编辑调研」单独维护（Markdown）。工商信息与链接可以在这里补。
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <div className="grid gap-3">
            <p className="text-xs font-medium text-muted-foreground">基本资料</p>
            {EDIT_FIELDS.map((field) => (
              <div key={field.key} className="grid gap-1.5">
                <Label htmlFor={`company-${field.key}`}>
                  {field.label}
                  {field.required && <span className="ml-0.5 text-destructive">*</span>}
                </Label>
                <Input
                  id={`company-${field.key}`}
                  value={draft[field.key] ?? ""}
                  placeholder={field.placeholder}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, [field.key]: event.target.value }))
                  }
                />
              </div>
            ))}
          </div>

          <div className="grid gap-3">
            <p className="text-xs font-medium text-muted-foreground">工商信息</p>
            {REGISTRATION_FIELDS.map((field) => (
              <div key={field.key} className="grid gap-1.5">
                <Label htmlFor={`company-reg-${field.key}`}>{field.label}</Label>
                <Input
                  id={`company-reg-${field.key}`}
                  value={draft[`reg.${field.key}`] ?? ""}
                  placeholder={field.placeholder}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, [`reg.${field.key}`]: event.target.value }))
                  }
                />
              </div>
            ))}
            <div className="grid gap-1.5">
              <Label htmlFor="company-reg-businessScope">经营范围</Label>
              <Textarea
                id="company-reg-businessScope"
                rows={3}
                value={draft["reg.businessScope"] ?? ""}
                placeholder="营业执照上的经营范围原文（可摘取要点）"
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, "reg.businessScope": event.target.value }))
                }
              />
            </div>
          </div>

          <div className="grid gap-3">
            <p className="text-xs font-medium text-muted-foreground">链接</p>
            {LINK_FIELDS.map((field) => (
              <div key={field.key} className="grid gap-1.5">
                <Label htmlFor={`company-link-${field.key}`}>{field.label}</Label>
                <Input
                  id={`company-link-${field.key}`}
                  value={draft[`link.${field.key}`] ?? ""}
                  placeholder={field.placeholder}
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, [`link.${field.key}`]: event.target.value }))
                  }
                />
              </div>
            ))}
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              BOSS 公司主页从岗位页的公司栏进入，形如 /gongsi/&lt;id&gt;.html；
              /gongsi/?query= 只是搜索结果页，不要填。
            </p>
          </div>

          <div className="grid gap-3">
            <p className="text-xs font-medium text-muted-foreground">劳动争议</p>
            <div className="grid gap-1.5">
              <Label htmlFor="company-labor-count">案件数</Label>
              <Input
                id="company-labor-count"
                inputMode="numeric"
                value={draft["legal.count"] ?? ""}
                placeholder="0"
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, "legal.count": event.target.value }))
                }
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="company-labor-summary">要点</Label>
              <Textarea
                id="company-labor-summary"
                rows={3}
                value={draft["legal.summary"] ?? ""}
                placeholder="案由、判决结果、是否集中出现；没查到就写「未检索到公开裁判文书」"
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, "legal.summary": event.target.value }))
                }
              />
            </div>
            {target !== null && target !== "new" && target.legal.checkedAt !== null && (
              <p className="text-[11px] text-muted-foreground">
                上次检索：{formatTime(target.legal.checkedAt)}
              </p>
            )}
          </div>
        </div>

        {error !== null && <p className="text-xs text-destructive">{error}</p>}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button disabled={saving} onClick={submit}>
            {isNew ? "创建" : "保存"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * 公司详情面板（`company:<id>`）：资料 + 调研快照。
 * 调研是 Markdown，预览/编辑两个模式；编辑在面板里直接做（不弹层），
 * 因为它是这一页的主体内容。
 */
export function CompanyPanel({
  companyId,
  onCloseSelf,
  onOpenJobs,
}: {
  companyId: string;
  onCloseSelf: () => void;
  /** 跳到岗位列表并把搜索框筛成这家公司的名字。 */
  onOpenJobs: (companyName: string) => void;
}) {
  const { companies, jobs, reload } = useCompanies();
  const jobCount = useMemo(() => {
    if (jobs === null) return null;
    return jobs.filter((job) => job.companyId === companyId).length;
  }, [jobs, companyId]);
  const company = useMemo(
    () => (companies === null ? null : (companies.find((item) => item.id === companyId) ?? null)),
    [companies, companyId],
  );
  const [editing, setEditing] = useState<Company | "new" | null>(null);
  const [deleting, setDeleting] = useState<Company | null>(null);
  const [tab, setTab] = useState<"profile" | "research">("profile");
  const [researchMode, setResearchMode] = useState<"preview" | "edit">("preview");
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setResearchMode("preview");
    setError(null);
    setDraft(company?.research ?? "");
  }, [company?.id, company?.research]);

  if (companies !== null && company === null) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <p className="text-sm text-warning">公司可能已被删除（悬空引用）。</p>
        <Button variant="outline" size="sm" onClick={onCloseSelf}>
          关闭这个面板
        </Button>
      </div>
    );
  }

  if (company === null) {
    return (
      <div className="grid h-full place-items-center text-sm text-muted-foreground">
        正在加载…
      </div>
    );
  }

  const saveResearch = (): void => {
    setSaving(true);
    setError(null);
    void window.goodjob.companies
      .update(company.id, { research: draft })
      .then(() => {
        setResearchMode("preview");
        reload();
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setSaving(false));
  };

  const openExternal = (url: string): void => {
    void window.goodjob.app.openExternal(url).catch(() => {});
  };
  // BOSS 公司主页是从岗位页取到的真实链接；没记录时只能退回搜索结果页，并在按钮上写明。
  const bossCompanyUrl = company.links.boss;
  const bossSearchUrl = `https://www.zhipin.com/gongsi/?query=${encodeURIComponent(company.name)}`;
  const bossHref = bossCompanyUrl === "" ? bossSearchUrl : bossCompanyUrl;
  const bossTitle =
    bossCompanyUrl === ""
      ? "还没记录 BOSS 公司主页：这是公司名搜索结果页，让 Agent 从岗位页进入公司主页补上链接"
      : bossCompanyUrl;
  const wenshuUrl =
    company.links.wenshu === "" ? "https://wenshu.court.gov.cn/" : company.links.wenshu;
  const bingSearchUrl = `https://www.bing.com/search?q=${encodeURIComponent(`${company.name} 公司 招聘`)}`;
  const text = (value: string) => (value === "" ? EMPTY_TEXT : value);

  return (
    <Tabs
      value={tab}
      onValueChange={(next) => setTab(next === "research" ? "research" : "profile")}
      className="flex h-full min-h-0 flex-col gap-0"
    >
      <div className="shrink-0 border-b border-border/60 px-3 py-2">
        <h2 className="truncate text-sm font-semibold">{company.name}</h2>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
          <span>{company.industry === "" ? "未填行业" : company.industry}</span>
          {company.city !== "" && <span>{company.city}</span>}
          {company.scale !== "" && <span>{company.scale}</span>}
          <span>更新于 {formatTime(company.updatedAt)}</span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Button variant="outline" size="sm" onClick={() => setEditing(company)}>
            编辑资料
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => onOpenJobs(company.name)}
            title="在岗位列表里筛选这家公司的岗位"
          >
            <Briefcase />
            {jobCount === null ? "查看岗位" : `查看岗位（${jobCount}）`}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto text-destructive hover:bg-destructive/10 hover:text-destructive"
            onClick={() => setDeleting(company)}
          >
            删除
          </Button>
        </div>
      </div>

      <TabsList className="mx-3 mt-2 shrink-0 self-start">
        <TabsTrigger value="profile">资料</TabsTrigger>
        <TabsTrigger value="research">调研快照</TabsTrigger>
      </TabsList>

      <TabsContent value="profile" className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
        <div className="grid gap-4">
          <DetailSection title="公司信息">
            <DetailGrid>
              <DetailItem label="行业">{text(company.industry)}</DetailItem>
              <DetailItem label="规模">{text(company.scale)}</DetailItem>
              <DetailItem label="城市">{text(company.city)}</DetailItem>
              <DetailItem label="来源">{text(company.source)}</DetailItem>
              <DetailItem label="官网" className="col-span-2">
                {company.website === "" ? EMPTY_TEXT : <ExternalLink href={company.website} />}
              </DetailItem>
              <DetailItem label="BOSS 公司主页" className="col-span-2">
                {company.links.boss === "" ? EMPTY_TEXT : <ExternalLink href={company.links.boss} />}
              </DetailItem>
            </DetailGrid>
          </DetailSection>

          <DetailSection title="工商信息">
            <DetailGrid>
              <DetailItem label="工商全称" className="col-span-2">
                {text(company.registration.legalName)}
              </DetailItem>
              <DetailItem label="统一社会信用代码">{text(company.registration.creditCode)}</DetailItem>
              <DetailItem label="法定代表人">{text(company.registration.legalRepresentative)}</DetailItem>
              <DetailItem label="注册资本">{text(company.registration.registeredCapital)}</DetailItem>
              <DetailItem label="成立日期">{text(company.registration.establishedAt)}</DetailItem>
              <DetailItem label="经营状态">{text(company.registration.status)}</DetailItem>
              <DetailItem label="注册地" className="col-span-2">
                {text(company.registration.registeredAddress)}
              </DetailItem>
              <DetailItem label="经营范围" className="col-span-2">
                <span className="whitespace-pre-wrap">{text(company.registration.businessScope)}</span>
              </DetailItem>
            </DetailGrid>
          </DetailSection>

          <DetailSection title="劳动争议">
            <DetailGrid>
              <DetailItem label="案件数">
                {company.legal.laborDisputeCount === null
                  ? EMPTY_TEXT
                  : `${company.legal.laborDisputeCount} 件`}
              </DetailItem>
              <DetailItem label="检索时间">
                {company.legal.checkedAt === null ? EMPTY_TEXT : formatTime(company.legal.checkedAt)}
              </DetailItem>
              <DetailItem label="要点" className="col-span-2">
                <span className="whitespace-pre-wrap">{text(company.legal.summary)}</span>
              </DetailItem>
              <DetailItem label="裁判文书网" className="col-span-2">
                <ExternalLink href={wenshuUrl} />
              </DetailItem>
            </DetailGrid>
          </DetailSection>
        </div>
      </TabsContent>

      <TabsContent value="research" className="flex min-h-0 flex-1 flex-col px-3 py-3">
        <div className="mb-2 flex shrink-0 flex-wrap items-center gap-1.5">
          <Button
            variant="ghost"
            size="xs"
            className={cn("rounded-lg px-2.5", researchMode === "preview" && "bg-muted text-foreground")}
            aria-pressed={researchMode === "preview"}
            onClick={() => setResearchMode("preview")}
          >
            预览
          </Button>
          <Button
            variant="ghost"
            size="xs"
            className={cn("rounded-lg px-2.5", researchMode === "edit" && "bg-muted text-foreground")}
            aria-pressed={researchMode === "edit"}
            onClick={() => setResearchMode("edit")}
          >
            编辑
          </Button>
          <div className="ml-auto flex items-center gap-1">
            <Button
              variant="ghost"
              size="xs"
              className="text-muted-foreground"
              title={bossTitle}
              onClick={() => openExternal(bossHref)}
            >
              <Favicon href={bossHref} />
              {bossCompanyUrl === "" ? "BOSS 搜索" : "BOSS 公司页"}
            </Button>
            <Button
              variant="ghost"
              size="xs"
              className="text-muted-foreground"
              title={wenshuUrl}
              onClick={() => openExternal(wenshuUrl)}
            >
              <Favicon href={wenshuUrl} />
              裁判文书网
            </Button>
            <Button
              variant="ghost"
              size="xs"
              className="text-muted-foreground"
              title={bingSearchUrl}
              onClick={() => openExternal(bingSearchUrl)}
            >
              <Favicon href={bingSearchUrl} />
              Bing 搜索
            </Button>
            {researchMode === "edit" && (
              <Button size="sm" disabled={saving} onClick={saveResearch}>
                {saving ? <LoaderCircle className="animate-spin" /> : null}
                保存快照
              </Button>
            )}
          </div>
          {error !== null && <span className="basis-full text-xs text-destructive">{error}</span>}
        </div>
        <div className="min-h-0 flex-1 overflow-hidden rounded-lg border border-border/60">
          {researchMode === "preview" ? (
            <DocumentPreview
              markdown={draft}
              emptyText="还没有调研快照。切到「编辑」写一份，或直接在左边对话里让 Agent 整理。"
            />
          ) : (
            <ResumeMarkdownEditor
              value={draft}
              onChange={setDraft}
              placeholder="用 Markdown 整理：基础信息（工商信息、注册资本、注册地）、业务与产品、规模与融资、劳动争议、面试评价…标注来源与时间"
            />
          )}
        </div>
      </TabsContent>

      <CompanyEditDialog target={editing} onClose={() => setEditing(null)} onSaved={reload} />
      <DeleteDialog
        open={deleting !== null}
        title={`删除「${deleting?.name ?? ""}」？`}
        description="删除不做级联：引用它的岗位会显示为「公司已删除」，但不会被删。"
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (deleting === null) return;
          await window.goodjob.companies.remove(deleting.id);
          setDeleting(null);
          onCloseSelf();
        }}
      />
    </Tabs>
  );
}
