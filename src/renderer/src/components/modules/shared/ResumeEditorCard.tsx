import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { CheckCheck, CircleAlert, FileDown, LoaderCircle, Save } from "lucide-react";

import type {
  ResumeDocTarget,
  ResumeFileEvent,
  ResumeFinalizeResult,
  ResumePdfSettings,
} from "@shared/types";
import { resumePdfBaseName } from "@shared/resume-name";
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

/** 定稿入口：由主简历面板提供，卡片把当前编辑器里的 draft 交回去保存并定稿。 */
export interface ResumeFinalizeAction {
  /** 当前是否允许定稿（例如主简历还没填写内容时为 false）。 */
  available: boolean;
  /** 磁盘上的当前稿是否已与最新定稿一致（且已有定稿）；无改动时按钮禁用。 */
  upToDate: boolean;
  onFinalize: (draft: string) => Promise<ResumeFinalizeResult>;
}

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

function targetKeyOf(target: ResumeDocTarget): string {
  switch (target.kind) {
    case "main":
    case "baseline":
      return target.kind;
    case "finalized":
      return `finalized:${target.version}`;
    case "tailored":
      return `tailored:${target.name}`;
  }
}

interface ResumeEditorCardProps {
  /** 打开的文件：当前主简历、最新定稿基准、某个定稿版本，或某份岗位定制稿。 */
  target: ResumeDocTarget;
  /** 预览空状态的提示文案（主简历 / 定制稿各给各的）。 */
  emptyText: string;
  /** 导出 PDF 的预填文件名（不含扩展名）；缺省按「简历名-导出日期」生成。 */
  exportFileName?: string;
  /** 卡片头的左侧插槽（主简历页放版本选择器）。 */
  headerLeading?: React.ReactNode;
  /** 卡片头的右侧插槽（主简历页放写入在线简历 / 评测 / 报告）。 */
  headerActions?: React.ReactNode;
  /** 卡片头下方的提示条（例如后台任务的错误）。 */
  banner?: React.ReactNode;
  /** 外壳样式覆盖（主简历页直接铺满面板时去掉圆角与阴影）。 */
  className?: string;
  /** 只读模式（预览定稿版本）：只能看与导出 PDF，不能编辑 / 保存。 */
  readOnly?: boolean;
  /** 只读时在卡片头显示的说明，例如「定稿 v2 · 只读」。 */
  readOnlyLabel?: string;
  /** 主简历页的「定稿」按钮；传了才渲染。 */
  finalize?: ResumeFinalizeAction;
}

/**
 * 简历文档的编辑器卡：编辑（Markdown 源码）/ 预览（模板排版）两个模式。
 * 主简历页与岗位二级工作台参数化复用同一份组件（target 决定读写哪个文件）。
 * 共编协议：磁盘是唯一事实——Agent 写入经 onFileChanged 广播，非脏时热更新；
 * 有未保存修改时弹冲突条让用户二选一。用户保存前 main 会自动快照旧版。
 * 工具条右侧的「PDF」把当前内容（含未保存修改）交给 main 的导出管线。
 * 主简历页通过插槽把版本选择器与它专属的动作并进同一行卡片头。
 */
export function ResumeEditorCard({
  target,
  emptyText,
  exportFileName,
  headerLeading,
  headerActions,
  banner,
  className,
  readOnly = false,
  readOnlyLabel,
  finalize,
}: ResumeEditorCardProps) {
  const [mode, setMode] = useState<EditorMode>("preview");
  /** 磁盘上的内容；null = 还没加载。 */
  const [content, setContent] = useState<string | null>(null);
  /** 当前内容（含未保存修改），编辑和预览共用同一份。 */
  const [draft, setDraft] = useState("");
  const [conflict, setConflict] = useState<ResumeFileEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 导出 / 定稿之类的瞬时回执（成功提示），几秒后自己消失。 */
  const [notice, setNotice] = useState<string | null>(null);
  /** 定稿请求进行中。 */
  const [finalizing, setFinalizing] = useState(false);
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
  const finalizingRef = useRef(false);
  const targetRef = useRef(target);
  targetRef.current = target;
  const dirty = !readOnly && content !== null && draft !== content;
  dirtyRef.current = dirty;

  const targetKey = targetKeyOf(target);
  const fileKind = target.kind === "main" ? "main" : target.kind === "tailored" ? "tailored" : null;
  const fileKey =
    target.kind === "main" ? "main" : target.kind === "tailored" ? target.name : "";
  const documentBody = useMemo(() => extractPhotoDirective(draft).markdown, [draft]);
  const imageSources = useMemo(() => extractUploadImagePaths(documentBody), [documentBody]);

  const applyContent = useCallback((text: string): void => {
    setContent(text);
    setDraft(text);
  }, []);

  // —— 挂载 / 切换文件时读一次（切工作空间 / 换岗位 / 换版本时由父级驱动）——
  useEffect(() => {
    let alive = true;
    setConflict(null);
    setError(null);
    setNotice(null);
    void window.goodjob.resume.read(targetRef.current).then((doc) => {
      if (!alive) return;
      applyContent(doc?.content ?? "");
      setDocName(doc?.name ?? null);
    });
    return () => {
      alive = false;
    };
  }, [applyContent, targetKey]);

  // —— Agent / 其他来源写入当前稿：非脏热更新，脏则冲突条 ——
  useEffect(() => {
    if (fileKind === null) return;
    return window.goodjob.resume.onFileChanged((event) => {
      if (event.kind !== fileKind || event.file !== fileKey) return;

      if (dirtyRef.current) {
        if (!finalizingRef.current) setConflict(event);
        return;
      }
      void window.goodjob.resume.read(targetRef.current).then((doc) => {
        if (doc === null) return;
        applyContent(doc.content);
        setDocName(doc.name);
      });
    });
  }, [applyContent, fileKey, fileKind]);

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
  }, [targetKey, imageSources]);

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
    if (readOnly || !dirty || content === null) return;
    setError(null);
    const currentTarget = targetRef.current;
    if (currentTarget.kind !== "main" && currentTarget.kind !== "tailored") return;
    void window.goodjob.resume
      .save(currentTarget, draft)
      .then((doc) => {
        if (doc === null) return;
        setContent(doc.content);
        setConflict(null);
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      });
  }, [dirty, content, draft, readOnly]);

  const runFinalize = useCallback((): void => {
    if (finalize === undefined || finalizing) return;
    finalizingRef.current = true;
    setFinalizing(true);
    setError(null);
    setNotice(null);
    void finalize
      .onFinalize(draft)
      .then((result) => {
        setContent(draft);
        setDraft(draft);
        setConflict(null);
        if (result.created && result.version !== null) {
          setNotice(`已定稿 v${result.version.version}`);
        } else if (result.version !== null) {
          setNotice(`当前内容与最新定稿 v${result.version.version} 一致，未生成新版本`);
        }
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        finalizingRef.current = false;
        setFinalizing(false);
      });
  }, [draft, finalize, finalizing]);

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

  // Cmd/Ctrl + S 保存（两个模式下都要能用；只读版本忽略）。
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

  const exportBaseName = useMemo((): string | undefined => {
    if (exportFileName !== undefined) return exportFileName;
    const fallback = docName ?? "我的简历";
    if (target.kind === "finalized") {
      return resumePdfBaseName(draft, fallback, target.version);
    }
    if (target.kind === "main" || target.kind === "baseline") {
      return resumePdfBaseName(draft, fallback);
    }
    return fallback;
  }, [draft, docName, exportFileName, target]);

  const finalizeDisabled =
    finalize === undefined ||
    !finalize.available ||
    finalizing ||
    draft.trim() === "" ||
    (!dirty && finalize.upToDate);

  return (
    <div
      className={cn(
        "flex h-full min-w-0 flex-col overflow-hidden rounded-2xl bg-card shadow-sm",
        className,
      )}
    >
      {/* 卡片头：左边版本选择器 / 编辑预览切换，右边状态 + 专属动作 + 定稿 / 保存 / 导出。 */}
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border/60 px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-1">
          {headerLeading}
          {readOnly ? (
            <span className="px-1 text-xs text-muted-foreground">
              {readOnlyLabel ?? "只读"}
            </span>
          ) : (
            <div className="flex items-center rounded-xl bg-foreground/[0.06] p-0.5" role="group" aria-label="简历视图">
              <ModeButton active={mode === "edit"} onClick={() => setMode("edit")}>
                编辑
              </ModeButton>
              <ModeButton active={mode === "preview"} onClick={() => setMode("preview")}>
                预览
              </ModeButton>
            </div>
          )}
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
          {!readOnly && (
            <span className="flex items-center gap-1 px-0.5 text-xs text-muted-foreground">
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  dirty ? "bg-[var(--status-warn)]" : "bg-[var(--status-on)]",
                )}
              />
              {dirty ? "未保存" : "已保存"}
            </span>
          )}
          {headerActions}
          {!readOnly && finalize !== undefined && (
            <Button
              variant="ghost"
              size="xs"
              className="gap-1 px-1 text-xs text-muted-foreground"
              disabled={finalizeDisabled}
              aria-busy={finalizing}
              title={!finalize.available ? "主简历还没有内容，填上之后再定稿" : undefined}
              onClick={runFinalize}
            >
              {finalizing ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <CheckCheck className="size-3.5" />
              )}
              {finalizing ? "定稿中…" : "定稿"}
            </Button>
          )}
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
          {!readOnly && (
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
          )}
        </div>
      </div>

      {banner}

      {/* 冲突条：Agent 改了文件而本地有未保存修改 */}
      {!readOnly && conflict !== null && (
        <div className="flex shrink-0 items-center gap-2 border-b border-border/60 bg-warning/10 px-3 py-2 text-xs">
          <CircleAlert className="size-3.5 shrink-0 text-warning" />
          <span className="flex-1">Agent 改过这份简历，和你未保存的编辑冲突。</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              void window.goodjob.resume.read(targetRef.current).then((doc) => {
                if (doc === null) return;
                applyContent(doc.content);
                setDocName(doc.name);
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
        {mode === "edit" && !readOnly ? (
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
        fileName={exportBaseName}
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
