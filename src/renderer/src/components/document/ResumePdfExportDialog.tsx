import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Loader2, RotateCcw, Rows3 } from "lucide-react";

import {
  RESUME_PDF_PAPERS,
  RESUME_PDF_RANGES,
  defaultResumePdfSettings,
  type ResumePdfSettings,
} from "@shared/types";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { cn } from "@/lib/utils";

interface ResumePdfExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  markdown: string;
  templateId: string;
  imageUrls?: Record<string, string>;
  fileName?: string;
  /** 保存成功回执（弹层关闭由父级决定）。 */
  onExported: (savedTo: string) => void;
}

/** 默认值文案（字体 / 纸张与 0.3.9 对齐）。 */
const FONT_PLACEHOLDER = "系统默认（模板字体栈）";

/**
 * 简历 PDF 导出设置弹层：左边真实纸面分页预览（main 用同一条导出管线产出的 PDF），
 * 右边调字号 / 行高 / 段间距 / 字体 / 页边距 / 纸张，底部恢复默认 / 取消 / 导出。
 *
 * 设置是数据而不是弹层状态：每次改动 debounce 后写回当前工作空间的
 * `resume-pdf.json`，预览与真正导出都把同一份设置随 payload 交给 main。
 */
export function ResumePdfExportDialog({
  open,
  onOpenChange,
  markdown,
  templateId,
  imageUrls,
  fileName,
  onExported,
}: ResumePdfExportDialogProps) {
  const [settings, setSettings] = useState<ResumePdfSettings>(() =>
    defaultResumePdfSettings(templateId),
  );
  const [fonts, setFonts] = useState<string[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [preview, setPreview] = useState<{ pages: number; data: Uint8Array } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fontWarning, setFontWarning] = useState<string | null>(null);
  const [expandedMargins, setExpandedMargins] = useState(false);
  const [fitting, setFitting] = useState(false);
  const [exporting, setExporting] = useState(false);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const lastSavedRef = useRef<string | null>(null);
  const previewToken = useRef(0);

  const themeDefaults = useMemo(() => defaultResumePdfSettings(templateId), [templateId]);

  // 打开时读当前工作空间的设置与本机字体列表。
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoaded(false);
    setPreview(null);
    setPreviewError(null);
    setNotice(null);
    setError(null);
    setFontWarning(null);
    setExpandedMargins(false);
    void window.goodjob.pdf.getSettings(templateId).then((next) => {
      if (!alive) return;
      setSettings(next);
      lastSavedRef.current = JSON.stringify(next);
      setLoaded(true);
    });
    void window.goodjob.pdf.listFonts().then((list) => {
      if (alive) setFonts(list);
    });
    return () => {
      alive = false;
    };
  }, [open, templateId]);

  // 改动 debounce 300ms：写回工作空间 + 重排预览。
  useEffect(() => {
    if (!open || !loaded) return;
    const serialized = JSON.stringify(settings);
    const timeout = setTimeout(() => {
      if (lastSavedRef.current !== serialized) {
        lastSavedRef.current = serialized;
        void window.goodjob.pdf
          .saveSettings(settings, templateId)
          .catch((cause: unknown) => {
            setError(cause instanceof Error ? cause.message : String(cause));
          });
      }
    }, 300);
    return () => clearTimeout(timeout);
  }, [open, loaded, settings, templateId]);

  useEffect(() => {
    if (!open || !loaded) return;
    const token = ++previewToken.current;
    setPreviewing(true);
    const timeout = setTimeout(() => {
      void window.goodjob.pdf
        .preview({ markdown, templateId, imageUrls, layout: settings })
        .then((result) => {
          if (token !== previewToken.current) return;
          setPreview(result);
          setPreviewError(null);
        })
        .catch((cause: unknown) => {
          if (token !== previewToken.current) return;
          setPreview(null);
          setPreviewError(cause instanceof Error ? cause.message : String(cause));
        })
        .finally(() => {
          if (token === previewToken.current) setPreviewing(false);
        });
    }, 300);
    return () => clearTimeout(timeout);
  }, [open, loaded, markdown, templateId, imageUrls, settings]);

  const update = useCallback((patch: Partial<ResumePdfSettings>): void => {
    setNotice(null);
    setFontWarning(null);
    setSettings((current) => ({ ...current, ...patch, customized: true }));
  }, []);

  const reset = useCallback((): void => {
    setNotice("已恢复当前主题的默认排版");
    setFontWarning(null);
    setSettings(themeDefaults);
  }, [themeDefaults]);

  const applyFont = useCallback(
    (raw: string): void => {
      const family = raw.trim();
      if (family === "") {
        setFontWarning(null);
        update({ fontFamily: null });
        return;
      }
      const check = checkFontFamily(family);
      if (!check.available) {
        setFontWarning(`没有找到「${family}」，已回退到默认字体。`);
        update({ fontFamily: null });
        return;
      }
      setFontWarning(check.cjk ? null : `「${family}」不含中文字形，中文会用系统字体回退。`);
      update({ fontFamily: family });
    },
    [update],
  );

  // 关闭前把最后一次改动刷盘（debounce 还没到就点取消 / 导出的情况）。
  const flushSettings = useCallback((): void => {
    if (!loaded) return;
    const serialized = JSON.stringify(settingsRef.current);
    if (lastSavedRef.current === serialized) return;
    lastSavedRef.current = serialized;
    void window.goodjob.pdf.saveSettings(settingsRef.current, templateId);
  }, [loaded, templateId]);

  const closeDialog = useCallback(
    (next: boolean): void => {
      if (!next) flushSettings();
      onOpenChange(next);
    },
    [flushSettings, onOpenChange],
  );

  const fitToOnePage = useCallback((): void => {
    if (fitting || exporting) return;
    setFitting(true);
    setError(null);
    setNotice(null);
    void window.goodjob.pdf
      .fitToOnePage({ markdown, templateId, imageUrls, layout: settingsRef.current })
      .then((result) => {
        if (!result.fitted) {
          setNotice(`当前 ${result.pages} 页，压不到一页（已保留原设置）`);
          return;
        }
        setSettings(result.settings);
        const changed = describeChanges(settingsRef.current, result.settings);
        setNotice(
          changed === "" ? "当前已经是 1 页" : `已压到一页：${changed}`,
        );
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setFitting(false));
  }, [exporting, fitting, imageUrls, markdown, templateId]);

  const exportPdf = useCallback((): void => {
    if (exporting || fitting) return;
    setExporting(true);
    setError(null);
    void window.goodjob.pdf
      .export({ markdown, templateId, fileName, imageUrls, layout: settings })
      .then((result) => {
        if (result === null) return;
        onExported(result.savedTo);
        closeDialog(false);
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setExporting(false));
  }, [closeDialog, exporting, fitting, fileName, imageUrls, markdown, onExported, settings, templateId]);

  const pages = preview?.pages ?? 0;

  return (
    <Dialog open={open} onOpenChange={closeDialog}>
      <DialogContent
        className="flex h-[min(86vh,760px)] w-[min(94vw,1120px)] max-w-[1120px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[1120px]"
        showCloseButton
      >
        <DialogHeader className="shrink-0 border-b border-border/60 px-6 py-4 pr-14">
          <DialogTitle className="flex items-center gap-2">导出 PDF
            <span className="rounded-full bg-foreground/[0.06] px-2 py-0.5 text-xs font-normal text-muted-foreground">
              {previewing && preview === null ? "正在排版…" : `共 ${pages} 页`}
            </span>
          </DialogTitle>
          <DialogDescription>
            左侧就是最终纸面（与导出的 PDF 同一条排版管线）；右侧调整后自动重排。
            {pages > 1 && (
              <span className="ml-1 text-[var(--status-warn)]">
                内容溢出到第 2 页，共 {pages} 页。
              </span>
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_320px]">
          {/* 左：分页预览（真实 PDF 逐页画到画布） */}
          <div className="relative min-h-0 overflow-auto bg-muted/40 p-6">
            {previewError !== null ? (
              <div className="flex h-full items-center justify-center px-8 text-center text-sm text-destructive">
                {previewError}
              </div>
            ) : preview === null ? (
              <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
                正在排版预览…
              </div>
            ) : (
              <PdfPages data={preview.data} pages={preview.pages} />
            )}
            {previewing && preview !== null && (
              <div className="pointer-events-none absolute top-4 right-4 flex items-center gap-1.5 rounded-full bg-card/90 px-2.5 py-1 text-xs text-muted-foreground shadow-sm">
                <Loader2 className="size-3 animate-spin" />
                重排中
              </div>
            )}
          </div>

          {/* 右：参数 */}
          <div className="min-h-0 overflow-y-auto border-l border-border/60 p-4">
            <div className="space-y-4">
              <NumberField
                label="字号"
                unit="px"
                value={settings.fontSize}
                min={RESUME_PDF_RANGES.fontSize.min}
                max={RESUME_PDF_RANGES.fontSize.max}
                step={RESUME_PDF_RANGES.fontSize.step}
                onChange={(fontSize) => update({ fontSize })}
              />
              <NumberField
                label="行高"
                value={settings.lineHeight}
                min={RESUME_PDF_RANGES.lineHeight.min}
                max={RESUME_PDF_RANGES.lineHeight.max}
                step={RESUME_PDF_RANGES.lineHeight.step}
                onChange={(lineHeight) => update({ lineHeight })}
              />
              <NumberField
                label="段间距"
                unit="px"
                value={settings.blockGap}
                min={RESUME_PDF_RANGES.blockGap.min}
                max={RESUME_PDF_RANGES.blockGap.max}
                step={RESUME_PDF_RANGES.blockGap.step}
                onChange={(blockGap) => update({ blockGap })}
              />

              <div className="space-y-1.5">
                <Label htmlFor="resume-pdf-font" className="text-xs text-muted-foreground">
                  字体
                </Label>
                <Input
                  id="resume-pdf-font"
                  list="resume-pdf-font-options"
                  defaultValue={settings.fontFamily ?? ""}
                  key={settings.fontFamily ?? "default"}
                  placeholder={FONT_PLACEHOLDER}
                  onBlur={(event) => applyFont(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      applyFont(event.currentTarget.value);
                    }
                  }}
                />
                <datalist id="resume-pdf-font-options">
                  {fonts.map((font) => (
                    <option key={font} value={font} />
                  ))}
                </datalist>
                <p className={cn("text-[11px]", fontWarning === null ? "text-muted-foreground" : "text-[var(--status-warn)]")}>
                  {fontWarning ??
                    (fonts.length === 0
                      ? "正在读取本机字体…"
                      : `本机 ${fonts.length} 个字体，可输入搜索；默认用模板字体栈。`)}
                </p>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label className="text-xs text-muted-foreground">页边距</Label>
                  <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Checkbox
                      checked={expandedMargins}
                      onCheckedChange={(checked) => setExpandedMargins(checked === true)}
                    />
                    分别设置
                  </label>
                </div>
                {expandedMargins ? (
                  <div className="grid grid-cols-2 gap-2">
                    {(["top", "right", "bottom", "left"] as const).map((side) => (
                      <NumberField
                        key={side}
                        label={SIDE_LABELS[side]}
                        unit="mm"
                        value={settings.margins[side]}
                        min={RESUME_PDF_RANGES.marginMm.min}
                        max={RESUME_PDF_RANGES.marginMm.max}
                        step={RESUME_PDF_RANGES.marginMm.step}
                        onChange={(value) =>
                          update({ margins: { ...settings.margins, [side]: value } })
                        }
                      />
                    ))}
                  </div>
                ) : (
                  <NumberField
                    label="四边统一"
                    unit="mm"
                    value={settings.margins.top}
                    min={RESUME_PDF_RANGES.marginMm.min}
                    max={RESUME_PDF_RANGES.marginMm.max}
                    step={RESUME_PDF_RANGES.marginMm.step}
                    onChange={(value) =>
                      update({
                        margins: { top: value, right: value, bottom: value, left: value },
                      })
                    }
                  />
                )}
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">纸张</Label>
                <Select
                  value={settings.paper}
                  onValueChange={(value) =>
                    update({ paper: value as ResumePdfSettings["paper"] })
                  }
                >
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {RESUME_PDF_PAPERS.map((paper) => (
                      <SelectItem key={paper.id} value={paper.id}>
                        {paper.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Button
                variant="secondary"
                size="sm"
                className="w-full"
                disabled={fitting || exporting}
                onClick={fitToOnePage}
              >
                {fitting ? <Loader2 className="animate-spin" /> : <Rows3 />}
                {fitting ? "正在压到一页…" : "压到一页"}
              </Button>
            </div>
          </div>
        </div>

        <div className="shrink-0 border-t border-border/60 px-4 py-3">
          {(notice !== null || error !== null) && (
            <p
              className={cn(
                "mb-2 truncate text-xs",
                error !== null ? "text-destructive" : "text-muted-foreground",
              )}
              title={error ?? notice ?? undefined}
            >
              {error ?? notice}
            </p>
          )}
          <div className="flex items-center justify-between">
            <Button variant="ghost" size="sm" disabled={fitting || exporting} onClick={reset}>
              <RotateCcw />
              恢复默认
            </Button>
            <div className="flex items-center gap-2">
              <Button variant="ghost" size="sm" disabled={exporting} onClick={() => closeDialog(false)}>
                取消
              </Button>
              <Button size="sm" disabled={exporting || fitting || preview === null} onClick={exportPdf}>
                {exporting ? <Loader2 className="animate-spin" /> : null}
                {exporting ? "导出中…" : "导出"}
              </Button>
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

const SIDE_LABELS = { top: "上", right: "右", bottom: "下", left: "左" } as const;

/* —— 参数输入：本地文本状态 + 失焦钳制，允许中间态输入 —— */
function NumberField({
  label,
  unit,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  unit?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  const format = (next: number): string => String(Number(next.toFixed(4)));
  const [text, setText] = useState(format(value));
  useEffect(() => setText(format(value)), [value]);

  const commit = (raw: string): void => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      setText(format(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, parsed));
    setText(format(clamped));
    if (clamped !== value) onChange(clamped);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <Label className="text-xs text-muted-foreground">{label}</Label>
        <span className="text-[11px] text-muted-foreground">
          {format(min)}–{format(max)}
          {unit === undefined ? "" : unit}
        </span>
      </div>
      <div className="relative">
        <Input
          type="number"
          inputMode="decimal"
          min={min}
          max={max}
          step={step}
          value={text}
          onChange={(event) => {
            const raw = event.target.value;
            setText(raw);
            const parsed = Number(raw);
            if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
              onChange(parsed);
            }
          }}
          onBlur={(event) => commit(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              commit(event.currentTarget.value);
              event.currentTarget.blur();
            }
          }}
          className={unit === undefined ? undefined : "pr-8"}
        />
        {unit !== undefined && (
          <span className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-[11px] text-muted-foreground">
            {unit}
          </span>
        )}
      </div>
    </div>
  );
}

/* —— 真实 PDF 分页预览：pdfjs 逐页画到画布 —— */
let pdfjsPromise: Promise<typeof import("pdfjs-dist")> | null = null;
async function loadPdfjs(): Promise<typeof import("pdfjs-dist")> {
  if (pdfjsPromise === null) {
    pdfjsPromise = (async () => {
      const pdfjs = await import("pdfjs-dist");
      // 打包后的 file:// 页面里普通 worker 路径会被拦；用 Vite inline worker（blob）。
      const workerModule = await import("pdfjs-dist/build/pdf.worker.min.mjs?worker&inline");
      if (!pdfjs.GlobalWorkerOptions.workerPort) {
        pdfjs.GlobalWorkerOptions.workerPort = new workerModule.default();
      }
      return pdfjs;
    })();
  }
  return pdfjsPromise;
}

function PdfPages({ data, pages }: { data: Uint8Array; pages: number }) {
  const [pdf, setPdf] = useState<Awaited<ReturnType<typeof openPdf>> | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const canvases = useRef<(HTMLCanvasElement | null)[]>([]);

  useEffect(() => {
    let alive = true;
    setPdf(null);
    setRenderError(null);
    void openPdf(data)
      .then((doc) => {
        if (alive) setPdf(doc);
        else void doc.loadingTask.destroy();
      })
      .catch((cause: unknown) => {
        if (alive) setRenderError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      alive = false;
    };
  }, [data]);

  useEffect(() => {
    if (pdf === null) return;
    let cancelled = false;
    void (async () => {
      for (let index = 0; index < pdf.numPages; index += 1) {
        const canvas = canvases.current[index];
        if (cancelled || canvas === null || canvas === undefined) continue;
        const page = await pdf.getPage(index + 1);
        const base = page.getViewport({ scale: 1 });
        const cssWidth = canvas.parentElement?.clientWidth ?? 480;
        const scale = (cssWidth / base.width) * (window.devicePixelRatio || 1);
        const viewport = page.getViewport({ scale });
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        await page.render({ canvas, viewport }).promise;
      }
    })().catch((cause: unknown) => {
      if (!cancelled) setRenderError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => {
      cancelled = true;
      void pdf.loadingTask.destroy();
    };
  }, [pdf]);

  if (renderError !== null) {
    return (
      <p className="text-center text-sm text-destructive">
        预览渲染失败：{renderError}（页数仍以顶部「共 {pages} 页」为准）
      </p>
    );
  }
  return (
    <div className="mx-auto flex w-full max-w-[520px] flex-col items-center gap-4">
      {Array.from({ length: pages }, (_, index) => (
        <div
          key={index}
          className="w-full overflow-hidden rounded-sm bg-white shadow-md ring-1 ring-black/10"
        >
          <canvas
            ref={(node) => {
              canvases.current[index] = node;
            }}
            className="block h-auto w-full"
            aria-label={`第 ${index + 1} 页`}
          />
        </div>
      ))}
      {pdf === null && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Loader2 className="size-3 animate-spin" />
          正在画分页预览…
        </p>
      )}
    </div>
  );
}

async function openPdf(data: Uint8Array) {
  const pdfjs = await loadPdfjs();
  return pdfjs.getDocument({ data: data.slice() }).promise;
}

/** 字体是否可用 / 是否含中文字形（用画布宽度对比，缺字形时回落到 sentinel）。 */
function checkFontFamily(family: string): { available: boolean; cjk: boolean } {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  if (context === null) return { available: true, cjk: true };
  const sample = "简历中文测试AaBbGg123";
  const cjkSample = "简历中文测试";
  context.font = "20px monospace";
  const base = context.measureText(sample).width;
  const baseCjk = context.measureText(cjkSample).width;
  context.font = `20px "${family.replace(/["\\]/g, "")}", monospace`;
  const width = context.measureText(sample).width;
  const cjkWidth = context.measureText(cjkSample).width;
  return { available: width !== base, cjk: cjkWidth !== baseCjk };
}

function describeChanges(before: ResumePdfSettings, after: ResumePdfSettings): string {
  const parts: string[] = [];
  if (before.fontSize !== after.fontSize) parts.push(`字号 ${after.fontSize}px`);
  if (before.lineHeight !== after.lineHeight) parts.push(`行高 ${after.lineHeight}`);
  if (before.blockGap !== after.blockGap) parts.push(`段间距 ${after.blockGap}px`);
  const marginChanged = (["top", "right", "bottom", "left"] as const).some(
    (side) => before.margins[side] !== after.margins[side],
  );
  if (marginChanged) {
    parts.push(
      `页边距 ${after.margins.top}/${after.margins.right}/${after.margins.bottom}/${after.margins.left}mm`,
    );
  }
  return parts.join(" · ");
}
