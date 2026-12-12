import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { BookOpen, History, LoaderCircle, Save, Sparkles, TriangleAlert } from "lucide-react";

import type { MemoryState } from "@shared/types";

import { DocumentPreview } from "@/components/document/DocumentPreview";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { useModuleActive } from "../shared/module-page";
import { ResumeMarkdownEditor } from "../shared/ResumeMarkdownEditor";

/** 这一页在看哪份文档：长期记忆，或某一天的工作日志。 */
type DocRef = { kind: "memory" } | { kind: "worklog"; date: string };

const MEMORY_DOC: DocRef = { kind: "memory" };

/**
 * 「记忆」页（工作空间级 Memory/）：长期记忆 + 每日工作日志。
 *
 * 和「求职偏好」同级——它跟着工作空间走，是产品的一部分，不是右栏的一个数据面板。
 * 和 Agent 读写的是同一批文件，所以这里改完，下一轮对话注入的就是新内容。
 *
 * 四条约束写在结构里：
 * 1. **记忆只由用户写**：Agent 不主动存记忆，界面上也一样，点「保存」才落盘；
 * 2. **日志是生成物**：它由后台任务读当天运行日志生成，「生成日志」是手动补跑
 *    （走同一个 WorklogService），编辑器只是让用户能修字；
 * 3. **未保存不放行**：切文档前先保存或放弃，避免静默丢掉用户刚写的内容；
 * 4. **日期就是文件名**：日志列表来自磁盘上的 Memory/worklog/，不另存索引。
 */
export function MemoryPage() {
  const [state, setState] = useState<MemoryState | null>(null);
  const [doc, setDoc] = useState<DocRef>(MEMORY_DOC);
  const [draft, setDraft] = useState("");
  const [saved, setSaved] = useState("");
  const [mode, setMode] = useState<"edit" | "preview">("edit");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const applyDoc = useCallback(async (next: DocRef): Promise<void> => {
    setLoading(true);
    setError(null);
    try {
      const text =
        next.kind === "memory"
          ? ((await window.goodjob.memory.get()).memory ?? "")
          : await window.goodjob.memory.readWorklog(next.date);
      setDoc(next);
      setDraft(text);
      setSaved(text);
    } catch (cause: unknown) {
      setError(messageOf(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void window.goodjob.memory
      .get()
      .then((snapshot) => {
        if (!alive) return;
        setState(snapshot);
        setDraft(snapshot.memory);
        setSaved(snapshot.memory);
      })
      .catch((cause: unknown) => {
        if (alive) setError(messageOf(cause));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const dirty = draft !== saved;
  const today = localDate();

  /*
   * 切回本页时重读一次：Agent 可能刚在对话里写了 Memory.md，或者后台刚生成了日志。
   * 模块页常驻（切走只 invisible），不重读就会一直显示旧内容。编辑器里有未保存的
   * 改动时不覆盖——那会静默吞掉用户正在写的东西。
   */
  const moduleActive = useModuleActive();
  const latest = useRef({ doc, dirty });
  latest.current = { doc, dirty };
  useEffect(() => {
    if (!moduleActive || latest.current.dirty) return;
    let alive = true;
    const target = latest.current.doc;
    void window.goodjob.memory
      .get()
      .then(async (snapshot) => {
        if (!alive) return;
        setState(snapshot);
        const text =
          target.kind === "memory"
            ? snapshot.memory
            : await window.goodjob.memory.readWorklog(target.date);
        if (!alive) return;
        setDraft(text);
        setSaved(text);
      })
      .catch(() => {
        // 读失败就保留当前显示，不弹错误打断用户。
      });
    return () => {
      alive = false;
    };
  }, [moduleActive]);

  const save = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const next =
        doc.kind === "memory"
          ? await window.goodjob.memory.save(draft)
          : await window.goodjob.memory.saveWorklog(doc.date, draft);
      setState(next);
      setSaved(draft);
      setMode("preview");
    } catch (cause: unknown) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  /** 手动生成：正在看某天就补那一天，否则补今天。 */
  const generate = async (): Promise<void> => {
    const date = doc.kind === "worklog" ? doc.date : today;
    setBusy(true);
    setError(null);
    try {
      const next = await window.goodjob.memory.generateWorklog(date);
      setState(next);
      await applyDoc({ kind: "worklog", date });
    } catch (cause: unknown) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-2xl bg-card shadow-sm">
      <div className="flex shrink-0 flex-wrap items-start gap-3 border-b border-border/60 px-6 py-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-sm font-medium">记忆</h1>
          <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted-foreground">
            Memory.md 每次新会话自动加载，主 Agent 与所有子 Agent 共用这一份；Agent 只在你说「记住…」时写入。
            工作日志每天 23:30 由后台任务读当天的运行日志生成，在左边按日期翻阅。
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {doc.kind === "worklog" && (
            <Button
              variant={mode === "edit" ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setMode(mode === "edit" ? "preview" : "edit")}
            >
              {mode === "edit" ? "预览" : "编辑"}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            title={
              (doc.kind === "worklog" ? doc.date : today) +
              " 的工作日志（读当天的运行日志整理，已有的会被补写）"
            }
            onClick={() => void generate()}
          >
            {busy ? <LoaderCircle className="animate-spin" /> : <Sparkles />}
            生成日志
          </Button>
          <Button variant="ghost" size="sm" disabled={!dirty || busy} onClick={() => setDraft(saved)}>
            放弃
          </Button>
          <Button variant="ghost" size="sm" disabled={!dirty || busy} onClick={() => void save()}>
            <Save />
            保存
          </Button>
        </div>
      </div>

      {error !== null && (
        <div className="mx-6 mt-3 flex shrink-0 items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <nav className="flex w-52 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-border/60 p-2">
          <DocItem
            active={doc.kind === "memory"}
            disabled={dirty}
            onClick={() => void applyDoc(MEMORY_DOC)}
            icon={<BookOpen className="size-3.5" />}
            label="长期记忆"
            hint="Memory.md"
          />
          {(state?.worklogs ?? []).map((day) => (
            <DocItem
              key={day.date}
              active={doc.kind === "worklog" && doc.date === day.date}
              disabled={dirty}
              onClick={() => void applyDoc({ kind: "worklog", date: day.date })}
              icon={<History className="size-3.5" />}
              label={day.date}
              hint={day.date === today ? "今天" : undefined}
            />
          ))}
          {(state?.worklogs ?? []).length === 0 && (
            <p className="px-2 py-1 text-xs leading-relaxed text-muted-foreground">
              还没有工作日志。当天有改动时会在 23:30 自动生成，也可以点右上「生成日志」补一份。
            </p>
          )}
        </nav>

        <div className="min-h-0 min-w-0 flex-1 p-3">
          <div className="h-full min-h-0 overflow-hidden rounded-xl bg-muted/25">
            {loading ? (
              <div className="grid h-full place-items-center text-xs text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" />
              </div>
            ) : doc.kind === "memory" ? (
              <ResumeMarkdownEditor
                value={draft}
                onChange={setDraft}
                placeholder="用 Markdown 写下要长期记住的事：偏好、口径、称呼、禁止项。"
              />
            ) : draft.trim() === "" && mode === "edit" ? (
              <div className="grid h-full place-items-center p-6 text-center">
                <div className="max-w-sm text-xs leading-relaxed text-muted-foreground">
                  <p>{doc.date} 还没有工作日志。</p>
                  <p className="mt-1">点右上「生成日志」可以现在就补一份（读当天的运行日志整理）。</p>
                </div>
              </div>
            ) : mode === "edit" ? (
              <ResumeMarkdownEditor value={draft} onChange={setDraft} placeholder="这一天的日志。" />
            ) : (
              <DocumentPreview markdown={draft} emptyText="这一天还没有内容。" />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** 左列的文档项：记忆一行，日志一天一行。 */
function DocItem({
  active,
  disabled,
  onClick,
  icon,
  label,
  hint,
}: {
  active: boolean;
  disabled: boolean;
  onClick: () => void;
  icon: ReactNode;
  label: string;
  hint?: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled && !active}
      onClick={onClick}
      className={cn(
        "flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
        active
          ? "bg-foreground/[0.07] text-foreground"
          : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
        disabled && !active && "opacity-50",
      )}
      title={disabled && !active ? "先保存或放弃当前改动" : undefined}
    >
      <span className="shrink-0 opacity-70">{icon}</span>
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {hint !== undefined && <span className="shrink-0 text-[10px] opacity-60">{hint}</span>}
    </button>
  );
}

/** 本地日期 YYYY-MM-DD：与日志文件名同一口径。 */
function localDate(): string {
  const date = new Date();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return date.getFullYear() + "-" + month + "-" + day;
}

/**
 * IPC 抛回来的错误带一层通道前缀：
 * Error invoking remote method memory:worklog-generate: Error: 还没有可用的模型…
 * 页面只需要后半句人话，所以把前缀和嵌套的 Error: 剥掉。
 */
function messageOf(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  return raw
    .replace(/^Error invoking remote method .[^.]*.:\s*/, "")
    .replace(/^Error:\s*/, "")
    .trim();
}
