import { useEffect, useMemo, useState } from "react";

import { LoaderCircle } from "lucide-react";

import type { Interview, Job, ResumeDocTarget, ResumePdfSettings } from "@shared/types";

import { DocumentPreview } from "@/components/document/DocumentPreview";
import { useMarkdownTheme } from "@/components/document/MarkdownTheme";
import {
  extractPhotoDirective,
  extractUploadImagePaths,
} from "@/components/document/render";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

const PREVIEW_DIALOG_CLASS =
  "flex h-[80vh] max-h-[86vh] flex-col gap-4 overflow-hidden sm:max-w-4xl";

/** 面试基准简历的读取目标：发起时固化的 resumeRef 决定用主简历（最新定稿基准）还是定制稿。 */
function resumeTargetOf(interview: Interview): ResumeDocTarget {
  if (!interview.resumeRef.startsWith("tailored/")) return { kind: "baseline" };
  const name = interview.resumeRef.slice("tailored/".length).replace(/\.md$/, "");
  return { kind: "tailored", name: name === "" ? interview.jobId : name };
}

function isTailoredResume(interview: Interview): boolean {
  return interview.resumeRef.startsWith("tailored/");
}

/**
 * 岗位 JD 只读预览弹窗（面试页顶部「查看岗位JD」）。
 * 复用 DocumentPreview 的 md 排版；不提供编辑、保存或导出入口。
 */
export function JobPreviewDialog({
  job,
  onClose,
}: {
  job: Job | null;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={job !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className={PREVIEW_DIALOG_CLASS}>
        <div className="pr-8">
          <DialogHeader>
            <DialogTitle>
              岗位 JD{job !== null ? ` · ${job.title}` : ""}
            </DialogTitle>
            <DialogDescription>
              只读预览，面试期间随时查看；不会修改岗位内容。
            </DialogDescription>
          </DialogHeader>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-border/60">
          {job !== null && (
            <DocumentPreview markdown={job.jd} emptyText="这个岗位还没有填 JD。" />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

interface LoadedResume {
  key: string;
  content: string | null;
  name: string | null;
  error: string | null;
}

/**
 * 面试基准简历只读预览弹窗（面试页顶部「查看简历」）。
 * 读取 interview.resumeRef 指向的主简历或岗位定制稿，图片与 PDF 版式跟随当前设置；
 * 只有预览，没有编辑、保存、PDF 导出入口。
 */
export function ResumePreviewDialog({
  interview,
  onClose,
}: {
  interview: Interview | null;
  onClose: () => void;
}) {
  const themeId = useMarkdownTheme();
  const key =
    interview === null ? null : `${interview.id}::${interview.resumeRef}`;
  const [loaded, setLoaded] = useState<LoadedResume | null>(null);
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({});
  const [layout, setLayout] = useState<ResumePdfSettings | null>(null);

  useEffect(() => {
    if (interview === null || key === null) return;
    let alive = true;
    const target = resumeTargetOf(interview);
    void window.goodjob.resume
      .read(target)
      .then((doc) => {
        if (!alive) return;
        setLoaded({
          key,
          content: doc?.content ?? "",
          name: doc?.name ?? null,
          error: null,
        });
      })
      .catch((cause: unknown) => {
        if (!alive) return;
        setLoaded({
          key,
          content: null,
          name: null,
          error: cause instanceof Error ? cause.message : String(cause),
        });
      });
    return () => {
      alive = false;
    };
  }, [interview, key]);

  useEffect(() => {
    if (interview === null) return;
    let alive = true;
    setLayout(null);
    void window.goodjob.pdf
      .getSettings(themeId)
      .then((settings) => {
        if (alive) setLayout(settings);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [interview, themeId]);

  const loading = key !== null && (loaded === null || loaded.key !== key);
  const content = loading ? null : (loaded?.content ?? null);
  const error = loading ? null : loaded?.error ?? null;
  const documentBody = useMemo(
    () => (content === null ? "" : extractPhotoDirective(content).markdown),
    [content],
  );
  const imageSources = useMemo(() => extractUploadImagePaths(documentBody), [documentBody]);

  useEffect(() => {
    let alive = true;
    if (imageSources.length === 0) {
      setImageUrls({});
      return;
    }
    void Promise.all(
      imageSources.map(async (source) => {
        try {
          return [source, await window.goodjob.resume.photo(source)] as const;
        } catch {
          return [source, null] as const;
        }
      }),
    ).then((entries) => {
      if (!alive) return;
      const urls: Record<string, string> = {};
      for (const [source, url] of entries) {
        if (url !== null) urls[source] = url;
      }
      setImageUrls(urls);
    });
    return () => {
      alive = false;
    };
  }, [imageSources]);

  const tailored = interview !== null && isTailoredResume(interview);
  const sourceLabel = tailored ? "定制简历" : "主简历";
  const name = loading ? null : loaded?.name ?? null;

  return (
    <Dialog
      open={interview !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className={PREVIEW_DIALOG_CLASS}>
        <div className="pr-8">
          <DialogHeader>
            <DialogTitle>
              简历预览 · {name ?? (interview !== null ? sourceLabel : "简历")}
            </DialogTitle>
            <DialogDescription>
              {interview === null
                ? "只读预览"
                : `面试使用的${tailored ? "岗位定制简历" : "主简历"} · 只读预览，不会修改内容。`}
            </DialogDescription>
          </DialogHeader>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden rounded-xl border border-border/60">
          {loading ? (
            <div className="grid h-full place-items-center text-sm text-muted-foreground">
              <span className="flex items-center gap-2">
                <LoaderCircle className="size-4 animate-spin" />
                正在读取简历…
              </span>
            </div>
          ) : error !== null ? (
            <div className="grid h-full place-items-center px-6 text-center text-sm text-destructive">
              {error}
            </div>
          ) : (
            <DocumentPreview
              markdown={content ?? ""}
              imageUrls={imageUrls}
              layout={layout ?? undefined}
              emptyText={
                tailored
                  ? "这场面试绑定的定制简历不存在或已被删除。"
                  : "主简历还是空的。"
              }
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
