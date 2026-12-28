import { useEffect, useState } from "react";

import { CircleAlert } from "lucide-react";

import { JOB_SOURCE_OPTIONS, jobSourceLabel } from "@shared/job-source";
import type { Company, Job } from "@shared/types";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

/** 下拉里的「自动识别」哨兵值：选中时按链接推导来源，不直接持久化。 */
const AUTO_SOURCE = "__auto__";

export function JobEditDialog({
  target,
  companies,
  onClose,
  onSaved,
}: {
  target: Job | "new" | null;
  companies: Company[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const isNew = target === "new";
  const [draft, setDraft] = useState({
    title: "",
    companyId: "none",
    url: "",
    sourcePlatform: "",
    salaryBand: "",
    baseLocation: "",
    locationDetail: "",
    mapUrl: "",
    hrActive: "",
    jd: "",
    note: "",
  });
  const [hasOffer, setHasOffer] = useState(false);
  const [offer, setOffer] = useState({ salary: "", equity: "", note: "" });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  /** 判重命中：同链接 / 同平台岗位已存在，改为引导用户看那一条。 */
  const [existing, setExisting] = useState<{ id: string; title: string; reason: string } | null>(null);

  useEffect(() => {
    if (target === null) return;
    setError(null);
    setExisting(null);
    if (isNew) {
      setDraft({
        title: "",
        companyId: "none",
        url: "",
        sourcePlatform: "",
        salaryBand: "",
        baseLocation: "",
        locationDetail: "",
        mapUrl: "",
        hrActive: "",
        jd: "",
        note: "",
      });
      setHasOffer(false);
      setOffer({ salary: "", equity: "", note: "" });
      return;
    }
    setDraft({
      title: target.title,
      companyId: target.companyId ?? "none",
      url: target.url,
      sourcePlatform: target.sourcePlatform,
      salaryBand: target.salaryBand,
      baseLocation: target.baseLocation,
      locationDetail: target.locationDetail,
      mapUrl: target.mapUrl,
      hrActive: target.hrActive,
      jd: target.jd,
      note: target.note,
    });
    setHasOffer(target.offer !== null);
    setOffer({
      salary: target.offer?.salary ?? "",
      equity: target.offer?.equity ?? "",
      note: target.offer?.note ?? "",
    });
  }, [target, isNew]);

  const submit = (): void => {
    if (draft.title.trim() === "") {
      setError("标题是必填的。");
      return;
    }
    setSaving(true);
    setError(null);
    const url = draft.url.trim();
    const selectedSource = draft.sourcePlatform === AUTO_SOURCE ? "" : draft.sourcePlatform;
    // 来源只在用户真的改过（或新建时选了具体来源）才显式提交；否则交给 main 按链接自动识别，
    // 避免只改链接却把旧来源（比如 BOSS 直聘）带过去覆盖新链接的推导结果。
    const sourcePatch =
      isNew
        ? selectedSource === ""
          ? {}
          : { sourcePlatform: selectedSource }
        : selectedSource !== (target as Job).sourcePlatform
          ? { sourcePlatform: selectedSource }
          : {};
    const patch = {
      title: draft.title.trim(),
      companyId: draft.companyId === "none" ? null : draft.companyId,
      url,
      ...sourcePatch,
      salaryBand: draft.salaryBand.trim(),
      baseLocation: draft.baseLocation.trim(),
      locationDetail: draft.locationDetail.trim(),
      mapUrl: draft.mapUrl.trim(),
      hrActive: draft.hrActive.trim(),
      jd: draft.jd,
      note: draft.note.trim(),
      offer: hasOffer
        ? { salary: offer.salary.trim(), equity: offer.equity.trim(), note: offer.note.trim() }
        : null,
    };
    const request = isNew
      ? window.goodjob.jobs.create(patch)
      : window.goodjob.jobs.update((target as Job).id, patch).then((job) => ({
          job,
          created: true as const,
          duplicateOf: null,
        }));
    void request
      .then((result) => {
        // 判重命中（P6-B）：不关弹层，把命中的那条告诉用户，避免以为「新建失败了」。
        if (!result.created && result.duplicateOf !== null) {
          setExisting({
            id: result.job.id,
            title: result.job.title,
            reason: result.duplicateOf,
          });
          return;
        }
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
      <DialogContent className="flex max-h-[90vh] flex-col gap-5 overflow-hidden sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{isNew ? "新建岗位" : "编辑岗位"}</DialogTitle>
          <DialogDescription>
            JD 建议粘贴原文（Markdown）；「简历评估」与定制简历都以它为准。投递备注与 Offer 也在这里维护。
          </DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto pr-1">
          <div className="grid gap-1.5">
            <Label htmlFor="job-title">
              标题<span className="ml-0.5 text-destructive">*</span>
            </Label>
            <Input
              id="job-title"
              value={draft.title}
              placeholder="如：资深前端工程师"
              onChange={(event) => setDraft((prev) => ({ ...prev, title: event.target.value }))}
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label>公司</Label>
              <Select
                value={draft.companyId}
                onValueChange={(value) => setDraft((prev) => ({ ...prev, companyId: value }))}
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="选择公司" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">（不关联）</SelectItem>
                  {companies.map((company) => (
                    <SelectItem key={company.id} value={company.id}>
                      {company.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="job-salary">薪资带</Label>
              <Input
                id="job-salary"
                value={draft.salaryBand}
                placeholder="如：25-40k·16 薪"
                onChange={(event) => setDraft((prev) => ({ ...prev, salaryBand: event.target.value }))}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="job-base-location">Base地</Label>
              <Input
                id="job-base-location"
                value={draft.baseLocation}
                placeholder="如：杭州·余杭"
                onChange={(event) => setDraft((prev) => ({ ...prev, baseLocation: event.target.value }))}
              />
              <p className="text-[11px] text-muted-foreground">
                城市口径：岗位列表筛选和求职偏好匹配城市都用它。
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="job-location-detail">详细工作地点</Label>
              <Input
                id="job-location-detail"
                value={draft.locationDetail}
                placeholder="如：杭州市余杭区文一西路 969 号"
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, locationDetail: event.target.value }))
                }
              />
              <p className="text-[11px] text-muted-foreground">
                写到区 / 街道 / 写字楼；岗位详情里会显示「地图」入口。
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="job-hr-active">招聘者活跃度</Label>
              <Input
                id="job-hr-active"
                value={draft.hrActive}
                placeholder="如：3 日内活跃"
                onChange={(event) => setDraft((prev) => ({ ...prev, hrActive: event.target.value }))}
              />
              <p className="text-[11px] text-muted-foreground">
                从招聘页复制原文，求职偏好的活跃度筛选与岗位列表筛选都用它。
              </p>
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="job-map-url">地图链接</Label>
              <Input
                id="job-map-url"
                value={draft.mapUrl}
                placeholder="招聘页地图链接或百度地图 POI 地址；留空按地点生成百度地图搜索"
                onChange={(event) => setDraft((prev) => ({ ...prev, mapUrl: event.target.value }))}
              />
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="job-url">链接</Label>
              <Input
                id="job-url"
                value={draft.url}
                placeholder="https://…"
                onChange={(event) => setDraft((prev) => ({ ...prev, url: event.target.value }))}
              />
            </div>
            <div className="grid gap-1.5 sm:col-span-2">
              <Label>岗位来源</Label>
              <Select
                value={draft.sourcePlatform === "" ? AUTO_SOURCE : draft.sourcePlatform}
                onValueChange={(value) =>
                  setDraft((prev) => ({ ...prev, sourcePlatform: value }))
                }
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="自动识别（按链接）" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={AUTO_SOURCE}>自动识别（按链接）</SelectItem>
                  {JOB_SOURCE_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                  {draft.sourcePlatform !== "" &&
                    draft.sourcePlatform !== AUTO_SOURCE &&
                    !JOB_SOURCE_OPTIONS.some((option) => option.value === draft.sourcePlatform) && (
                      <SelectItem value={draft.sourcePlatform}>
                        {jobSourceLabel(draft.sourcePlatform)}
                      </SelectItem>
                    )}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                默认按链接自动识别（BOSS 直聘 / 智联招聘 / 猎聘等）；其他网站归为「企业官网」，也可手动选择。
              </p>
            </div>
          </div>

          <div className="grid gap-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <Label htmlFor="job-jd">JD 原文</Label>
              <span className="text-[11px] text-muted-foreground">Markdown，保留原文</span>
            </div>
            <Textarea
              id="job-jd"
              value={draft.jd}
              placeholder="粘贴岗位描述原文（Markdown）"
              className="min-h-56 resize-y font-mono text-xs leading-relaxed"
              onChange={(event) => setDraft((prev) => ({ ...prev, jd: event.target.value }))}
            />
          </div>

          <div className="grid gap-3 rounded-lg border border-border/60 bg-muted/30 p-3">
            <div className="grid gap-1.5">
              <Label htmlFor="job-note">投递备注</Label>
              <Textarea
                id="job-note"
                value={draft.note}
                placeholder="如：官网投递 / 内推人 / 渠道备注 / 面试反馈"
                className="min-h-20 resize-y text-sm leading-relaxed"
                onChange={(event) => setDraft((prev) => ({ ...prev, note: event.target.value }))}
              />
            </div>
            <div className="border-t border-border/50 pt-3">
              <label className="flex items-center gap-2 text-sm font-medium">
                <Switch checked={hasOffer} onCheckedChange={setHasOffer} />
                已拿到 Offer
              </label>
              {hasOffer && (
                <div className="mt-3 grid gap-2 sm:grid-cols-3">
                  <Input
                    value={offer.salary}
                    placeholder="薪资，如：32k·16 薪"
                    aria-label="Offer 薪资"
                    onChange={(event) =>
                      setOffer((prev) => ({ ...prev, salary: event.target.value }))
                    }
                  />
                  <Input
                    value={offer.equity}
                    placeholder="期权 / 签字费等"
                    aria-label="Offer 期权或其他"
                    onChange={(event) =>
                      setOffer((prev) => ({ ...prev, equity: event.target.value }))
                    }
                  />
                  <Input
                    value={offer.note}
                    placeholder="其他条款备注"
                    aria-label="Offer 其他条款备注"
                    onChange={(event) =>
                      setOffer((prev) => ({ ...prev, note: event.target.value }))
                    }
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        {existing !== null && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2 text-xs leading-relaxed">
            <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <span className="min-w-0">
              {existing.reason}：岗位库里已有「{existing.title}」，没有重复建档。关掉这里去列表里找它就行。
            </span>
          </div>
        )}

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
