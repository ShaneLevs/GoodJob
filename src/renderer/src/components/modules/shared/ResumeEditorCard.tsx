import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CircleAlert, FileDown, Save } from "lucide-react";

import type { ResumeDocTarget, ResumeFileEvent, ResumePdfSettings } from "@shared/types";
import { useMarkdownTheme } from "@/components/document/MarkdownTheme";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  extractPhotoDirective,
  extractUploadImagePaths,
} from "@/components/document/render";

import { DocumentPreview } from "@/components/document/DocumentPreview";
import { ResumePdfExportDialog } from "@/components/document/ResumePdfExportDialog";

import { ResumeMarkdownEditor } from "./ResumeMarkdownEditor";

type EditorMode = "edit" | "preview";

/** 正文引用的 upload/ 图片 → main 读出的 data URL；读不到的图片不放进映射。 */
async function resolveUploadImages(paths: readonly string[]): Promise<Record<string, string>> {
  const entries = await Promise.all(
    paths.map(async (path) => {
      try {
        return [path, await window.goodjob.resume.photo(path)] as const;
      } catch {
        return [path, null] as const;
      }
    }),
  );
  const urls: Record<string, string> = {};
  for (const [path, url] of entries) {
    if (url !== null) urls[path] = url;
  }
  return urls;
}

interface ResumeEditorCardProps {
  /** 打开的文件：主简历正文，或某份岗位定制稿（name = jobId）。 */
  target: ResumeDocTarget;
  /** 预览空状态的提示文案（主简历 / 定制稿各给各的）。 */
  emptyText: string;
  /** 导出 PDF 的预填文件名（不含扩展名）；缺省用简历名。 */
  exportFileName?: string;
  /** 卡片头的左侧插槽（主简历页放主简历选择器）。 */
  headerLeading?: React.ReactNode;
  /** 卡片头的右侧插槽（主简历页放写入在线简历 / 评测 / 报告）。 */
  headerActions?: React.ReactNode;
  /** 卡片头下方的提示条（例如后台任务的错误）。 */
  banner?: React.ReactNode;
  /** 外壳样式覆盖（主简历页直接铺满面板时去掉圆角与阴影）。 */
  className?: string;
}

/**
 * 简历文档的编辑器卡：编辑（Markdown 源码）/ 预览（模板排版）两个模式。
 * 主简历页与岗位二级工作台参数化复用同一份组件（target 决定读写哪个文件）。
 * 共编协议：磁盘是唯一事实——Agent 写入经 onFileChanged 广播，非脏时热更新；
 * 有未保存修改时弹冲突条让用户二选一。用户保存前 main 会自动快照旧版。
 * 工具条右侧的「PDF」把当前内容（含未保存修改）交给 main 的导出管线。
 * 主简历页通过插槽把选择器与它专属的动作并进同一行卡片头。
 */
export function ResumeEditorCard({
  target,
  emptyText,
  exportFileName,
  headerLeading,
  headerActions,
  banner,
  className,
}: ResumeEditorCardProps) {
  const [mode, setMode] = useState<EditorMode>("preview");
  /** 磁盘上的内容；null = 还没加载。 */
  const [content, setContent] = useState<string | null>(null);
  /** 当前内容（含未保存修改），编辑和预览共用同一份。 */
  const [draft, setDraft] = useState("");
  const [conflict, setConflict] = useState<ResumeFileEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 导出之类的瞬时回执（成功提示），几秒后自己消失。 */
  const [notice, setNotice] = useState<string | null>(null);
  /** 导出设置弹层开合（点「PDF」先开弹层，弹层里再走保存对话框）。 */
  const [exportOpen, setExportOpen] = useState(false);
  /** 当前工作空间的 PDF 排版；编辑器预览与导出弹层共用。 */
  const [pdfSettings, setPdfSettings] = useState<ResumePdfSettings | null>(null);
  const markdownTheme = useMarkdownTheme();
  /** read 回执里的简历名，导出文件名的缺省值。 */
  const [docName, setDocName] = useState<string | null>(null);
  /** 正文引用的 upload/ 图片 → data URL；预览与导出共用。 */
  const [imageUrls, setImageUrls] = useState<Record<string, string>>({});

  const dirtyRef = useRef(false);
  const dirty = content !== null && draft !== content;
  dirtyRef.current = dirty;

  const fileKey = target.kind === "main" ? "main" : target.name;
  const fileKind = target.kind === "main" ? "main" : "tailored";
  const documentBody = useMemo(() => extractPhotoDirective(draft).markdown, [draft]);
  const imageSources = useMemo(() => extractUploadImagePaths(documentBody), [documentBody]);

  const applyContent = useCallback((text: string): void => {
    setContent(text);
    setDraft(text);
  }, []);

  // —— 挂载时读一次当前文件（切工作空间 / 换岗位时由父级 remount）——
  useEffect(() => {
    let alive = true;
    void window.goodjob.resume.read(target).then((doc) => {
      if (!alive) return;
      applyContent(doc?.content ?? "");
      setDocName(doc?.name ?? null);
    });
    return () => {
      alive = false;
    };
  }, [applyContent, target]);

  // —— Agent / 其他来源写入文件：非脏热更新，脏则冲突条 ——
  useEffect(() => {
    return window.goodjob.resume.onFileChanged((event) => {
      if (event.kind !== fileKind || event.file !== fileKey) return;

      if (dirtyRef.current) {
        setConflict(event);
        return;
      }
      void window.goodjob.resume.read(target).then((doc) => {
        if (doc !== null) applyContent(doc.content);
      });
    });
  }, [applyContent, fileKey, fileKind, target]);

  // —— 正文引用的 upload/ 图片 → 让 main 读成小图 data URL（预览与导出共用）——
  useEffect(() => {
    let alive = true;
    if (imageSources.length === 0) {
      setImageUrls({});
      return;
    }
    void resolveUploadImages(imageSources).then((urls) => {
      if (alive) setImageUrls(urls);
    });
    return () => {
      alive = false;
    };
  }, [fileKey, imageSources]);

  useEffect(() => {
    if (notice === null) return;
    const timeout = setTimeout(() => setNotice(null), 6000);
    return () => clearTimeout(timeout);
  }, [notice]);

  // 导出排版是工作空间级设置：编辑器预览也跟随，打开导出弹层前先读一次。
  const loadPdfSettings = useCallback((): void => {
    void window.goodjob.pdf.getSettings(markdownTheme).then(setPdfSettings);
  }, [markdownTheme]);

  useEffect(() => {
    loadPdfSettings();
  }, [loadPdfSettings]);

  const save = useCallback((): void => {
    if (!dirty || content === null) return;
    setError(null);
    void window.goodjob.resume
      .save(target, draft)
      .then((doc) => {
        if (doc === null) return;
        setContent(doc.content);
        setConflict(null);
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      });
  }, [dirty, content, draft, target]);

  // 导出不走模型：打开设置弹层，图片按当前 draft 重新取一次再交给预览 / 导出。
  const openExportDialog = useCallback((): void => {
    if (draft.trim() === "") return;
    setError(null);
    setNotice(null);
    loadPdfSettings();
    void resolveUploadImages(imageSources)
      .then(setImageUrls)
      .finally(() => setExportOpen(true));
  }, [draft, imageSources, loadPdfSettings]);

  // Cmd/Ctrl + S 保存（两个模式下都要能用）。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        save();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [save]);

  return (
    <div
      className={cn(
        "flex h-full min-w-0 flex-col overflow-hidden rounded-2xl bg-card shadow-sm",
        className,
      )}
    >
      {/* 卡片头：左边选择器 / 编辑预览切换，右边状态 + 专属动作 + 保存 / 导出。 */}
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border/60 px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-1">
          {headerLeading}
          <div className="flex items-center rounded-xl bg-foreground/[0.06] p-0.5" role="group" aria-label="简历视图">
            <ModeButton active={mode === "edit"} onClick={() => setMode("edit")}>
              编辑
            </ModeButton>
            <ModeButton active={mode === "preview"} onClick={() => setMode("preview")}>
              预览
            </ModeButton>
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
          {(error !== null || notice !== null) && (
            <span
              className={cn(
                "max-w-64 truncate text-xs",
                error !== null ? "text-destructive" : "text-muted-foreground",
              )}
              title={error ?? notice ?? undefined}
            >
              {error ?? notice}
            </span>
          )}
          <span className="flex items-center gap-1 px-0.5 text-xs text-muted-foreground">
            <span
              className={cn(
                "size-1.5 rounded-full",
                dirty ? "bg-[var(--status-warn)]" : "bg-[var(--status-on)]",
              )}
            />
            {dirty ? "未保存" : "已保存"}
          </span>
          {headerActions}
          <Button
            variant="ghost"
            size="xs"
            className="gap-1 px-1 text-xs text-muted-foreground"
            disabled={draft.trim() === ""}
            onClick={openExportDialog}
          >
            <FileDown className="size-3.5" />
            PDF
          </Button>
          <Button
            variant="secondary"
            size="xs"
            className="gap-1 px-1 text-xs"
            disabled={!dirty}
            onClick={save}
          >
            <Save className="size-3.5" />
            保存
          </Button>
        </div>
      </div>

      {banner}

      {/* 冲突条：Agent 改了文件而本地有未保存修改 */}
      {conflict !== null && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border/60 bg-warning/10 px-3 py-2 text-xs">
          <CircleAlert className="size-3.5 shrink-0 text-warning" />
          <span className="flex-1">Agent 改过这份简历，和你未保存的编辑冲突。</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              void window.goodjob.resume.read(target).then((doc) => {
                if (doc === null) return;
                applyContent(doc.content);
                setConflict(null);
              });
            }}
          >
            载入新版
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setConflict(null)}>
            保留我的
          </Button>
        </div>
      )}

      {/* 编辑区 / 预览区共用 draft：预览看到的也是未保存的最新内容 */}
      <div className="min-h-0 flex-1">
        {mode === "edit" ? (
          <ResumeMarkdownEditor value={draft} onChange={setDraft} />
        ) : (
          <DocumentPreview
            markdown={draft}
            imageUrls={imageUrls}
            emptyText={emptyText}
            layout={pdfSettings ?? undefined}
          />
        )}
      </div>

      <ResumePdfExportDialog
        open={exportOpen}
        onOpenChange={(next) => {
          setExportOpen(next);
          if (!next) loadPdfSettings();
        }}
        markdown={draft}
        templateId={markdownTheme}
        imageUrls={imageUrls}
        fileName={exportFileName ?? docName ?? undefined}
        onExported={(savedTo) => setNotice(`已导出：${savedTo}`)}
      />
    </div>
  );
}

function ModeButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="xs"
      className={cn("rounded-lg px-1.5", active ? "bg-card text-foreground shadow-sm" : "text-muted-foreground")}
      aria-pressed={active}
      onClick={onClick}
    >
      {children}
    </Button>
  );
}
