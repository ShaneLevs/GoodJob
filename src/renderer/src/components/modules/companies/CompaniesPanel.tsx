import { useCallback, useEffect, useMemo, useState } from "react";

import { Building2, LoaderCircle, Plus } from "lucide-react";

import type { Company } from "@shared/types";

import { DocumentPreview } from "@/components/document/DocumentPreview";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import { useDomainChange } from "../shared/use-domain-change";
import { ResumeMarkdownEditor } from "../shared/ResumeMarkdownEditor";
import { DetailGrid, DetailItem, DetailSection, ExternalLink } from "../shared/detail-bits";

/** 公司数据的读取与订阅（列表面板与详情面板共用）。 */
function useCompanies(): {
  companies: Company[] | null;
  error: string | null;
  reload: () => void;
} {
  const [companies, setCompanies] = useState<Company[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback((): void => {
    setError(null);
    void window.goodjob.companies
      .list()
      .then(setCompanies)
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      });
  }, []);
  useEffect(() => reload(), [reload]);
  // Agent 建档岗位时可能顺手建了公司：这里跟着刷新，不用切面板。
  useDomainChange(["companies"], reload);
  return { companies, error, reload };
}

/**
 * 公司面板（右栏列表）：名称 / 行业 / 城市 / 更新时间，点行进 `company:<id>`。
 * 宽表在这里没有意义：侧栏只负责"有哪些公司"，档案与调研在详情面板里看。
 */
export function CompaniesPanel({ onOpenCompany }: { onOpenCompany: (companyId: string) => void }) {
  const { companies, error, reload } = useCompanies();
  const [creating, setCreating] = useState(false);

  const rows = useMemo(() => {
    if (companies === null) return null;
    return [...companies].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }, [companies]);

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2">
        {companies !== null && <span className="text-xs text-muted-foreground">{companies.length} 家</span>}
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

      <div className="min-h-0 flex-1 overflow-y-auto">
        {rows === null ? (
          <div className="grid h-full place-items-center text-sm text-muted-foreground">
            正在加载…
          </div>
        ) : rows.length === 0 ? (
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
        ) : (
          <ul className="divide-y divide-border/50">
            {rows.map((company) => (
              <li key={company.id}>
                <button
                  type="button"
                  className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left outline-none transition-colors hover:bg-foreground/[0.03] focus-visible:ring-[3px] focus-visible:ring-ring/30"
                  onClick={() => onOpenCompany(company.id)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{company.name}</span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
                      <span>{company.industry === "" ? "未填行业" : company.industry}</span>
                      {company.city !== "" && <span>{company.city}</span>}
                      {company.research.trim() !== "" && <span>有调研</span>}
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
    setDraft(
      isNew
        ? {}
        : {
            name: target.name,
            industry: target.industry,
            scale: target.scale,
            city: target.city,
            website: target.website,
            source: target.source,
          },
    );
  }, [target, isNew]);

  const submit = (): void => {
    if (draft.name?.trim() === "" || draft.name === undefined) {
      setError("名称是必填的。");
      return;
    }
    setSaving(true);
    setError(null);
    const patch = {
      name: draft.name?.trim() ?? "",
      industry: draft.industry?.trim() ?? "",
      scale: draft.scale?.trim() ?? "",
      city: draft.city?.trim() ?? "",
      website: draft.website?.trim() ?? "",
      source: draft.source?.trim() ?? "",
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
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{isNew ? "新建公司" : "编辑公司"}</DialogTitle>
          <DialogDescription>
            调研结论不在这里：进公司详情点「编辑调研」单独维护（Markdown）。
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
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
}: {
  companyId: string;
  onCloseSelf: () => void;
}) {
  const { companies, reload } = useCompanies();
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
        <DetailSection title="公司信息">
          <DetailGrid>
            <DetailItem label="行业">
              {company.industry === "" ? <span className="text-muted-foreground">—</span> : company.industry}
            </DetailItem>
            <DetailItem label="规模">
              {company.scale === "" ? <span className="text-muted-foreground">—</span> : company.scale}
            </DetailItem>
            <DetailItem label="城市">
              {company.city === "" ? <span className="text-muted-foreground">—</span> : company.city}
            </DetailItem>
            <DetailItem label="来源">
              {company.source === "" ? <span className="text-muted-foreground">—</span> : company.source}
            </DetailItem>
            <DetailItem label="官网" className="col-span-2">
              {company.website === "" ? (
                <span className="text-muted-foreground">—</span>
              ) : (
                <ExternalLink href={company.website} />
              )}
            </DetailItem>
          </DetailGrid>
        </DetailSection>
      </TabsContent>

      <TabsContent value="research" className="min-h-0 flex-1 px-3 py-3">
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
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
          {error !== null && <span className="text-xs text-destructive">{error}</span>}
          {researchMode === "edit" && (
            <Button size="sm" className="ml-auto" disabled={saving} onClick={saveResearch}>
              {saving ? <LoaderCircle className="animate-spin" /> : null}
              保存快照
            </Button>
          )}
        </div>
        <div className="h-[calc(100%-2.5rem)] overflow-hidden rounded-xl border border-border/60">
          {researchMode === "preview" ? (
            <DocumentPreview
              markdown={draft}
              emptyText="还没有调研快照。切到「编辑」写一份，或直接在左边对话里让 Agent 整理。"
            />
          ) : (
            <ResumeMarkdownEditor
              value={draft}
              onChange={setDraft}
              placeholder="用 Markdown 整理：业务、产品、规模、融资、面试评价…标注来源与时间"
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
