import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  ChevronDown,
  CircleAlert,
  LibraryBig,
  LoaderCircle,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Tag,
  Trash2,
  X,
} from "lucide-react";

import type {
  CorpusItem,
  CorpusSnapshot,
  CorpusSuggestionSource,
  Interview,
  Job,
} from "@shared/types";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

import { useDomainChange } from "../shared/use-domain-change";
import { LiveAssistControl } from "./LiveAssistControl";
import { latestTaskFor, useTaskFeed } from "./use-corpus-tasks";

const PAGE_SIZE = 20;
const LOAD_MORE_DELAY_MS = 280;
/** 与 main 侧 CORPUS_MAX_DIRECTION_CHARS 保持一致。 */
const OPTIMIZE_DIRECTION_MAX_LENGTH = 1000;

type EditorState = { mode: "create" } | { mode: "edit"; item: CorpusItem } | null;

interface OptimizingState {
  itemId: string;
  question: string;
}

interface ReviewingState {
  itemId: string;
  question: string;
  originalAnswer: string;
  suggestionId: string;
  suggestionText: string;
  source: CorpusSuggestionSource;
}

/** 标签归一化：去首尾与多余空白、忽略大小写去重（保留第一次出现的写法），与 main 侧一致。 */
function normalizeTags(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const tag = raw.replace(/\s+/g, " ").trim();
    if (tag === "") continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(tag);
  }
  return result;
}

/** IPC 拒绝信息去掉 Electron 的前缀，给用户看人话。 */
function humanError(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  const stripped = raw
    .replace(/^Error invoking remote method '[^']+':\s*/i, "")
    .replace(/^Error:\s*/i, "")
    .trim();
  return stripped === "" ? "操作失败，请重试。" : stripped;
}

function sourceLabelOf(item: CorpusItem, jobs: Job[], interviews: Interview[]): string {
  if (item.source !== "interview") return "手动添加";
  if (item.sourceInterviewId === null) return "来自模拟面试";
  const interviewExists = interviews.some((entry) => entry.id === item.sourceInterviewId);
  if (!interviewExists) return "来自模拟面试";
  const job = item.sourceJobId === null ? undefined : jobs.find((entry) => entry.id === item.sourceJobId);
  if (job === undefined) return "来自模拟面试";
  return `来自模拟面试 · ${job.title} / ${formatTime(item.createdAt)}`;
}

/**
 * 「面试语料库」模块页：占满主区，不占右栏页签。
 *
 * 瀑布流用 CSS 多列实现：卡片等宽、高度随内容自然变化、不按行对齐、不拆列；
 * 窄窗 1 列、中等 2–3 列、宽屏 3–4 列。页面纵向滚动，底部哨兵触发每批 20 张的分批加载。
 */
export function CorpusPage() {
  const [snapshot, setSnapshot] = useState<CorpusSnapshot | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [interviews, setInterviews] = useState<Interview[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [loadingMore, setLoadingMore] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const loadTimerRef = useRef<number | null>(null);
  const totalRef = useRef(0);

  // 顶部筛选：关键词（匹配问题 / 回答 / 标签）与多选标签下拉（匹配任一选中标签）。
  const [query, setQuery] = useState("");
  const [selectedTagKeys, setSelectedTagKeys] = useState<string[]>([]);
  const [tagPickerOpen, setTagPickerOpen] = useState(false);

  const [editor, setEditor] = useState<EditorState>(null);
  const [optimizing, setOptimizing] = useState<OptimizingState | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<CorpusItem | null>(null);
  const [reviewing, setReviewing] = useState<ReviewingState | null>(null);
  const [reviewDraft, setReviewDraft] = useState("");
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewBusy, setReviewBusy] = useState<"discard" | "overwrite" | null>(null);

  const tasks = useTaskFeed();

  const reload = useCallback((): void => {
    setLoadError(null);
    void window.goodjob.corpus
      .list()
      .then((next) => {
        setSnapshot(next);
      })
      .catch((cause: unknown) => {
        setLoadError(humanError(cause));
      });
  }, []);

  const reloadMeta = useCallback((): void => {
    void window.goodjob.jobs
      .list()
      .then(setJobs)
      .catch(() => undefined);
    void window.goodjob.interviews
      .list()
      .then(setInterviews)
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    reload();
    reloadMeta();
  }, [reload, reloadMeta]);

  // 手动改动、后台优化成功 / 导入面试都经 corpus 广播刷新；岗位 / 面试删除后来源徽标退化。
  useDomainChange(["corpus"], reload);
  useDomainChange(["jobs", "interviews"], reloadMeta);

  const items = useMemo(() => {
    if (snapshot === null) return [];
    return [...snapshot.items].sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id),
    );
  }, [snapshot]);

  const total = items.length;
  const tagOptions = useMemo(() => {
    const map = new Map<string, { key: string; name: string; count: number }>();
    for (const item of items) {
      for (const tag of item.tags) {
        const key = tag.toLowerCase();
        const entry = map.get(key);
        if (entry !== undefined) {
          entry.count += 1;
        } else {
          map.set(key, { key, name: tag, count: 1 });
        }
      }
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  }, [items]);

  // 卡片被删或标签改名后，清掉已经不存在于任何卡片上的筛选条件。
  const tagOptionsKey = useMemo(() => tagOptions.map((entry) => entry.key).join("\u0001"), [tagOptions]);
  useEffect(() => {
    const available = new Set(tagOptionsKey === "" ? [] : tagOptionsKey.split("\u0001"));
    setSelectedTagKeys((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.filter((key) => available.has(key));
      return next.length === prev.length ? prev : next;
    });
  }, [tagOptionsKey]);

  const normalizedQuery = query.trim().toLowerCase();
  const queryTokens = useMemo(
    () => (normalizedQuery === "" ? [] : normalizedQuery.split(/\s+/).filter((token) => token !== "")),
    [normalizedQuery],
  );
  const selectedTagSet = useMemo(() => new Set(selectedTagKeys), [selectedTagKeys]);
  const filtering = normalizedQuery !== "" || selectedTagKeys.length > 0;
  const filteredItems = useMemo(() => {
    if (!filtering) return items;
    return items.filter((item) => {
      if (selectedTagSet.size > 0 && !item.tags.some((tag) => selectedTagSet.has(tag.toLowerCase()))) {
        return false;
      }
      if (queryTokens.length === 0) return true;
      const haystack = [item.question, item.answer, ...item.tags].join("\n").toLowerCase();
      return queryTokens.every((token) => haystack.includes(token));
    });
  }, [items, filtering, selectedTagSet, queryTokens]);

  const filteredTotal = filteredItems.length;
  totalRef.current = filteredTotal;

  const setTagKey = (key: string, checked: boolean): void => {
    setSelectedTagKeys((prev) => {
      if (checked) return prev.includes(key) ? prev : [...prev, key];
      return prev.includes(key) ? prev.filter((entry) => entry !== key) : prev;
    });
  };

  const clearFilters = (): void => {
    setQuery("");
    setSelectedTagKeys([]);
  };

  const filterKey = `${normalizedQuery}\u0000${selectedTagKeys.join("\u0001")}`;
  // 搜索词或标签筛选变化后重置分页与滚动位置，避免停在旧批次底部导致结果看起来被截断。
  useEffect(() => {
    if (loadTimerRef.current !== null) {
      window.clearTimeout(loadTimerRef.current);
      loadTimerRef.current = null;
    }
    setLoadingMore(false);
    setVisibleCount(PAGE_SIZE);
    scrollRef.current?.scrollTo({ top: 0 });
  }, [filterKey]);

  // 详情弹窗按 id 取最新卡片：后台刷新（建议到达 / 覆盖回答）后弹窗内容跟着更新。
  const viewing = useMemo(
    () => (viewingId === null ? null : (items.find((item) => item.id === viewingId) ?? null)),
    [items, viewingId],
  );

  // 新增 / 导入 / 删除后总数会变：可见窗口至少覆盖前 PAGE_SIZE 张；清单变短时自然截断。
  const hasMore = visibleCount < filteredTotal;
  const visibleItems = useMemo(() => filteredItems.slice(0, visibleCount), [filteredItems, visibleCount]);

  useEffect(
    () => () => {
      if (loadTimerRef.current !== null) window.clearTimeout(loadTimerRef.current);
    },
    [],
  );

  const triggerLoadMore = useCallback((): void => {
    if (loadTimerRef.current !== null) return;
    setLoadingMore(true);
    loadTimerRef.current = window.setTimeout(() => {
      loadTimerRef.current = null;
      setVisibleCount((prev) => Math.min(prev + PAGE_SIZE, totalRef.current));
      setLoadingMore(false);
    }, LOAD_MORE_DELAY_MS);
  }, []);

  // 底部哨兵：进入滚动视口（含提前 200px）就加载下一批 20 张。
  useEffect(() => {
    if (!hasMore || loadingMore) return;
    const node = sentinelRef.current;
    const root = scrollRef.current;
    if (node === null || root === null) return;
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) triggerLoadMore();
      },
      { root, rootMargin: "200px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, loadingMore, visibleCount, total, triggerLoadMore]);

  const optimizeTasksFor = useCallback(
    (itemId: string): { running: boolean; error: string | null } => {
      const latest = latestTaskFor(tasks, "corpus-optimize-answer", itemId);
      return {
        running: latest?.status === "running",
        error: latest?.status === "failed" ? (latest.error ?? "优化回答失败，请重试。") : null,
      };
    },
    [tasks],
  );

  const openOptimize = (item: CorpusItem): void => {
    setNotice(null);
    setOptimizing({ itemId: item.id, question: item.question });
  };

  const openReview = (item: CorpusItem): void => {
    if (item.suggestion === null) return;
    setReviewError(null);
    setReviewBusy(null);
    setReviewDraft(item.suggestion.text);
    setReviewing({
      itemId: item.id,
      question: item.question,
      originalAnswer: item.answer,
      suggestionId: item.suggestion.id,
      suggestionText: item.suggestion.text,
      source: item.suggestion.source,
    });
  };

  const closeReview = (): void => {
    if (reviewBusy !== null) return;
    setReviewing(null);
    setReviewDraft("");
    setReviewError(null);
  };

  const discardSuggestion = (): void => {
    if (reviewing === null || reviewBusy !== null) return;
    setReviewBusy("discard");
    setReviewError(null);
    void window.goodjob.corpus
      .discardSuggestion(reviewing.itemId)
      .then(() => {
        setReviewBusy(null);
        setReviewing(null);
        setReviewDraft("");
        reload();
      })
      .catch((cause: unknown) => {
        setReviewBusy(null);
        setReviewError(humanError(cause));
        reload();
      });
  };

  const overwriteAnswer = (): void => {
    if (reviewing === null || reviewBusy !== null) return;
    if (reviewDraft.trim() === "") {
      setReviewError("优化后的回答不能为空。");
      return;
    }
    setReviewBusy("overwrite");
    setReviewError(null);
    void window.goodjob.corpus
      .overwriteAnswer(reviewing.itemId, {
        suggestionId: reviewing.suggestionId,
        text: reviewDraft,
      })
      .then(() => {
        setReviewBusy(null);
        setReviewing(null);
        setReviewDraft("");
        reload();
      })
      .catch((cause: unknown) => {
        setReviewBusy(null);
        setReviewError(humanError(cause));
        reload();
      });
  };

  const ignoreSuggestion = (item: CorpusItem): void => {
    setNotice(null);
    void window.goodjob.corpus
      .discardSuggestion(item.id)
      .then(() => reload())
      .catch((cause: unknown) => setNotice(humanError(cause)));
  };

  const removeCard = (): void => {
    if (deleting === null) return;
    const id = deleting.id;
    setNotice(null);
    void window.goodjob.corpus
      .remove(id)
      .then(() => {
        setDeleting(null);
        reload();
      })
      .catch((cause: unknown) => {
        setDeleting(null);
        setNotice(humanError(cause));
      });
  };

  const header = (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border/60 px-4">
      <h1 className="text-sm font-medium">面试语料库</h1>
      {snapshot !== null && (
        <span
          className="text-xs text-muted-foreground tabular-nums"
          data-testid="corpus-count"
          aria-label={`共 ${total} 题`}
        >
          {total}
        </span>
      )}
      <div className="ml-auto flex min-w-0 items-center gap-2">
        <LiveAssistControl />
        <Button size="sm" onClick={() => setEditor({ mode: "create" })}>
          <Plus />
          新增问题
        </Button>
      </div>
    </div>
  );

  const toolbar =
    snapshot !== null && total > 0 ? (
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/60 px-4 py-2.5">
        <div className="relative min-w-0 flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            data-testid="corpus-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索问题、回答或标签…"
            aria-label="搜索面试语料"
            className="h-8 pr-8 pl-8 [&::-webkit-search-cancel-button]:hidden"
          />
          {query !== "" && (
            <button
              type="button"
              aria-label="清空搜索"
              data-testid="corpus-search-clear"
              onClick={() => setQuery("")}
              className="absolute top-1/2 right-2 grid size-5 -translate-y-1/2 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}
        </div>

        <Popover open={tagPickerOpen} onOpenChange={setTagPickerOpen}>
          <PopoverTrigger asChild>
            <Button
              size="sm"
              variant="outline"
              data-testid="corpus-tag-filter"
              className="gap-1.5"
              aria-label={selectedTagKeys.length > 0 ? `标签筛选（已选 ${selectedTagKeys.length} 个）` : "标签筛选"}
            >
              <Tag />
              标签
              {selectedTagKeys.length > 0 && (
                <Badge variant="secondary" className="h-4 px-1.5 text-[10px] tabular-nums">
                  {selectedTagKeys.length}
                </Badge>
              )}
              <ChevronDown className="opacity-60" />
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-64 gap-2 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium">按标签筛选</span>
              {selectedTagKeys.length > 0 && (
                <button
                  type="button"
                  className="text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => setSelectedTagKeys([])}
                >
                  清除已选
                </button>
              )}
            </div>
            {tagOptions.length === 0 ? (
              <p className="py-2 text-xs leading-relaxed text-muted-foreground">
                还没有标签。编辑任意卡片即可添加，添加后会出现在这里。
              </p>
            ) : (
              <div className="grid max-h-64 gap-0.5 overflow-y-auto" data-testid="corpus-tag-options">
                {tagOptions.map((option, index) => {
                  const inputId = `corpus-tag-option-${index}`;
                  return (
                    <label
                      key={option.key}
                      htmlFor={inputId}
                      data-testid={`corpus-tag-option-${option.name}`}
                      className="flex cursor-pointer items-center gap-2 rounded-xl px-2 py-1.5 text-sm hover:bg-muted/60"
                    >
                      <Checkbox
                        id={inputId}
                        checked={selectedTagKeys.includes(option.key)}
                        onCheckedChange={(checked) => setTagKey(option.key, checked === true)}
                      />
                      <span className="min-w-0 flex-1 truncate">{option.name}</span>
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {option.count}
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              可多选；选中多个标签时显示含任一标签的卡片。
            </p>
          </PopoverContent>
        </Popover>

        {filtering && (
          <>
            <span
              data-testid="corpus-filtered-count"
              className="text-xs text-muted-foreground tabular-nums"
            >
              筛选出 {filteredTotal} / {total}
            </span>
            <Button size="sm" variant="ghost" className="px-2" onClick={clearFilters}>
              清除筛选
            </Button>
          </>
        )}
      </div>
    ) : null;

  const body = (() => {
    if (snapshot === null) {
      if (loadError !== null) {
        return (
          <div className="grid min-h-0 flex-1 place-items-center p-6">
            <Empty className="max-w-md">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <CircleAlert className="text-destructive" />
                </EmptyMedia>
                <EmptyTitle>面试语料库加载失败</EmptyTitle>
                <EmptyDescription>{loadError}</EmptyDescription>
              </EmptyHeader>
              <Button size="sm" variant="outline" onClick={reload}>
                重试
              </Button>
            </Empty>
          </div>
        );
      }
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
          <LoaderCircle className="size-4 animate-spin" />
          正在加载面试语料库…
        </div>
      );
    }

    if (total === 0) {
      return (
        <div className="grid min-h-0 flex-1 place-items-center overflow-y-auto p-6">
          <Empty className="max-w-md">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <LibraryBig />
              </EmptyMedia>
              <EmptyTitle>还没有面试问答</EmptyTitle>
              <EmptyDescription>
                把面试里被问到的问题和回答收集在这里，下一次面试前可以反复优化、查漏补缺。也可以从已结束的模拟面试一键整理进来。
              </EmptyDescription>
            </EmptyHeader>
            <Button size="sm" onClick={() => setEditor({ mode: "create" })}>
              <Plus />
              新增问题
            </Button>
          </Empty>
        </div>
      );
    }

    if (filteredTotal === 0) {
      return (
        <div
          className="grid min-h-0 flex-1 place-items-center overflow-y-auto p-6"
          data-testid="corpus-filter-empty"
        >
          <Empty className="max-w-md">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Search />
              </EmptyMedia>
              <EmptyTitle>没有符合条件的卡片</EmptyTitle>
              <EmptyDescription>
                换个关键词试试，或者清除当前搜索和标签筛选查看全部问答。
              </EmptyDescription>
            </EmptyHeader>
            <Button size="sm" variant="outline" onClick={clearFilters}>
              清除筛选
            </Button>
          </Empty>
        </div>
      );
    }

    return (
      <div
        ref={scrollRef}
        className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-4"
        data-testid="corpus-scroll"
      >
        {loadError !== null && (
          <div
            role="alert"
            className="mb-3 flex items-center gap-2 rounded-2xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          >
            <CircleAlert className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{loadError}</span>
            <Button size="xs" variant="ghost" onClick={reload}>
              重试
            </Button>
          </div>
        )}
        {notice !== null && (
          <div
            role="alert"
            className="mb-3 flex items-center gap-2 rounded-2xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
          >
            <CircleAlert className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{notice}</span>
            <Button size="xs" variant="ghost" onClick={() => setNotice(null)}>
              知道了
            </Button>
          </div>
        )}

        {/* CSS 多列瀑布流：等宽列、卡片高度自适应、不拆列、不按行对齐。 */}
        <div
          className="columns-1 gap-4 md:columns-2 xl:columns-3 2xl:columns-4"
          data-testid="corpus-masonry"
        >
          {visibleItems.map((item) => (
            <div key={item.id} className="mb-4 break-inside-avoid">
              <CorpusCard
                item={item}
                sourceLabel={sourceLabelOf(item, jobs, interviews)}
                running={optimizeTasksFor(item.id).running}
                taskError={optimizeTasksFor(item.id).error}
                onEdit={() => setEditor({ mode: "edit", item })}
                onDelete={() => setDeleting(item)}
                onOptimize={() => openOptimize(item)}
                onReview={() => openReview(item)}
                onIgnore={() => ignoreSuggestion(item)}
                onOpen={() => setViewingId(item.id)}
              />
            </div>
          ))}
        </div>

        {loadingMore && (
          <div className="flex flex-col items-center gap-2 py-3" data-testid="corpus-loading-more">
            <div className="flex w-full max-w-md items-center gap-2" aria-hidden>
              <div className="h-2 flex-1 animate-pulse rounded-full bg-muted" />
              <div className="h-2 w-12 animate-pulse rounded-full bg-muted" />
            </div>
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <LoaderCircle className="size-3 animate-spin" />
              正在加载更多…
            </span>
          </div>
        )}
        {hasMore && !loadingMore && (
          <div ref={sentinelRef} data-testid="corpus-sentinel" className="h-1" aria-hidden />
        )}
        {!hasMore && !loadingMore && (
          <p
            className="py-4 text-center text-xs text-muted-foreground"
            data-testid="corpus-end"
          >
            没有更多了
          </p>
        )}
      </div>
    );
  })();

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl bg-card shadow-sm">
      {header}
      {toolbar}
      {body}

      <CardEditorDialog
        key={editor === null ? "closed" : editor.mode === "edit" ? `edit-${editor.item.id}` : "create"}
        editor={editor}
        onClose={() => setEditor(null)}
        onSaved={() => {
          setEditor(null);
          reload();
        }}
      />

      <OptimizeDialog
        key={optimizing === null ? "closed" : optimizing.itemId}
        target={optimizing}
        onClose={() => setOptimizing(null)}
        onStarted={() => setOptimizing(null)}
      />

      <AlertDialog
        open={deleting !== null}
        onOpenChange={(next) => {
          if (!next) setDeleting(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除这张语料卡片？</AlertDialogTitle>
            <AlertDialogDescription>
              问题和回答会一并删除，不可恢复；正在进行的回答优化也会取消。其它语料卡片和原模拟面试不受影响。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive/10 text-destructive hover:bg-destructive/20"
              onClick={(event) => {
                event.preventDefault();
                removeCard();
              }}
            >
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ReviewSuggestionDialog
        reviewing={reviewing}
        draft={reviewDraft}
        error={reviewError}
        busy={reviewBusy}
        onDraftChange={setReviewDraft}
        onCancel={closeReview}
        onDiscard={discardSuggestion}
        onOverwrite={overwriteAnswer}
      />

      <CorpusDetailDialog
        item={viewing}
        sourceLabel={viewing === null ? "" : sourceLabelOf(viewing, jobs, interviews)}
        running={viewing !== null && optimizeTasksFor(viewing.id).running}
        taskError={viewing === null ? null : optimizeTasksFor(viewing.id).error}
        onEdit={() => {
          if (viewing === null) return;
          const item = viewing;
          setViewingId(null);
          setEditor({ mode: "edit", item });
        }}
        onOptimize={() => {
          if (viewing === null) return;
          const item = viewing;
          setViewingId(null);
          openOptimize(item);
        }}
        onDelete={() => {
          if (viewing === null) return;
          const item = viewing;
          setViewingId(null);
          setDeleting(item);
        }}
        onReview={() => {
          if (viewing === null) return;
          const item = viewing;
          setViewingId(null);
          openReview(item);
        }}
        onIgnore={() => {
          if (viewing === null) return;
          ignoreSuggestion(viewing);
        }}
        onClose={() => setViewingId(null)}
      />
    </div>
  );
}

/** 放大详情弹窗里的待确认建议条：与卡片底部建议操作保持一致。 */
function CorpusSuggestionBanner({
  item,
  onReview,
  onIgnore,
}: {
  item: CorpusItem;
  onReview: () => void;
  onIgnore: () => void;
}) {
  if (item.suggestion === null) return null;
  return (
    <div
      className="rounded-xl border border-primary/20 bg-primary/5 p-2.5"
      data-testid="corpus-suggestion-banner"
    >
      <p className="flex items-center gap-1.5 text-xs font-medium">
        <Sparkles className="size-3.5 shrink-0" />
        优化建议已生成
      </p>
      <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
        原回答还没有改动，查看并确认后才会覆盖。
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <Button size="xs" variant="outline" onClick={onReview}>
          查看并编辑
        </Button>
        <Button size="xs" variant="ghost" onClick={onIgnore}>
          忽略
        </Button>
      </div>
    </div>
  );
}

/** 卡片底部操作：优化回答 / 编辑 / 删除；卡片与放大详情弹窗共用。 */
function CorpusActionBar({
  hasSuggestion,
  running,
  taskError,
  onOptimize,
  onEdit,
  onDelete,
  className,
}: {
  hasSuggestion: boolean;
  running: boolean;
  taskError: string | null;
  onOptimize: () => void;
  onEdit: () => void;
  onDelete: () => void;
  className?: string;
}) {
  const error = taskError;

  return (
    <div className={cn("flex min-w-0 flex-col gap-2", className)}>
      {error !== null && (
        <p className="text-xs leading-relaxed break-words text-destructive" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1">
        <Button
          size="xs"
          variant="ghost"
          className="px-1.5"
          disabled={running || hasSuggestion}
          title={hasSuggestion ? "先处理待确认的优化建议，再重新发起优化" : undefined}
          onClick={onOptimize}
        >
          {running ? (
            <>
              <LoaderCircle className="animate-spin" />
              优化中…
            </>
          ) : (
            <>
              <Sparkles />
              优化回答
            </>
          )}
        </Button>
        <Button size="xs" variant="ghost" className="px-1.5" onClick={onEdit}>
          <Pencil />
          编辑
        </Button>
        <Button
          size="xs"
          variant="ghost"
          className="ml-auto px-1.5 text-muted-foreground hover:text-destructive"
          onClick={onDelete}
        >
          <Trash2 />
          删除
        </Button>
      </div>
    </div>
  );
}

/** 单张语料卡片：问题 / 回答摘要 / 来源徽标 / 更新时间 / 待确认建议 / 底部操作；点击卡片打开全文弹窗。 */
function CorpusCard({
  item,
  sourceLabel,
  running,
  taskError,
  onEdit,
  onDelete,
  onOptimize,
  onReview,
  onIgnore,
  onOpen,
}: {
  item: CorpusItem;
  sourceLabel: string;
  running: boolean;
  taskError: string | null;
  onEdit: () => void;
  onDelete: () => void;
  onOptimize: () => void;
  onReview: () => void;
  onIgnore: () => void;
  onOpen: () => void;
}) {
  const hasSuggestion = item.suggestion !== null;
  const emptyAnswer = item.answer.trim() === "";
  const answerPreviewRef = useRef<HTMLParagraphElement | null>(null);
  const [answerClamped, setAnswerClamped] = useState(false);

  // 回答预览固定最大高度；超出时加淡出和「点击查看全文」提示（测量实际溢出）。
  useLayoutEffect(() => {
    const node = answerPreviewRef.current;
    if (node === null || emptyAnswer) {
      setAnswerClamped(false);
      return;
    }
    const measure = (): void => {
      setAnswerClamped(node.scrollHeight > node.clientHeight + 1);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [item.answer, emptyAnswer]);

  return (
    <article
      data-testid={`corpus-card-${item.id}`}
      role="button"
      tabIndex={0}
      aria-label={`查看问答详情：${item.question}`}
      onClick={(event) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest("button, a, input, textarea, select") != null) return;
        onOpen();
      }}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen();
        }
      }}
      className="min-w-0 cursor-pointer rounded-2xl border border-border/60 bg-background p-3.5 shadow-xs transition-colors hover:border-border hover:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <Badge
        variant="outline"
        className="max-w-full font-normal text-muted-foreground"
        title={sourceLabel}
      >
        <span className="truncate">{sourceLabel}</span>
      </Badge>

      {item.tags.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1" data-testid="corpus-card-tags">
          {item.tags.map((tag) => (
            <Badge key={tag} variant="secondary" className="max-w-full font-normal">
              <span className="truncate">{tag}</span>
            </Badge>
          ))}
        </div>
      )}

      <h2 className="mt-2.5 text-sm font-semibold leading-relaxed break-words whitespace-pre-wrap">
        {item.question}
      </h2>

      <div className="mt-2">
        {emptyAnswer ? (
          <p className="text-sm text-muted-foreground">还没有回答</p>
        ) : (
          <>
            <div className="relative">
              <p
                ref={answerPreviewRef}
                data-testid="corpus-card-answer"
                className="max-h-40 overflow-hidden text-sm leading-relaxed break-words whitespace-pre-wrap text-foreground/90"
              >
                {item.answer}
              </p>
              {answerClamped && (
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-background to-transparent"
                />
              )}
            </div>
            {answerClamped && (
              <p className="mt-1 text-[11px] text-muted-foreground">
                回答较长，点击卡片查看全文
              </p>
            )}
          </>
        )}
      </div>

      {hasSuggestion && (
        <div
          className="mt-3 rounded-xl border border-primary/20 bg-primary/5 p-2.5"
          data-testid="corpus-suggestion-banner"
        >
          <p className="flex items-center gap-1.5 text-xs font-medium">
            <Sparkles className="size-3.5 shrink-0" />
            优化建议已生成
          </p>
          <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
            原回答还没有改动，查看并确认后才会覆盖。
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Button size="xs" variant="outline" onClick={onReview}>
              查看并编辑
            </Button>
            <Button size="xs" variant="ghost" onClick={onIgnore}>
              忽略
            </Button>
          </div>
        </div>
      )}

      <p className="mt-3 text-[11px] text-muted-foreground tabular-nums">
        更新于 {formatTime(item.updatedAt)}
      </p>

      <div className="mt-2 border-t border-border/40 pt-2">
        <CorpusActionBar
          hasSuggestion={hasSuggestion}
          running={running}
          taskError={taskError}
          onOptimize={onOptimize}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      </div>
    </article>
  );
}

/** 问答详情大弹窗：点击卡片打开，完整滚动查看问题与回答（卡片里回答预览限高）。 */
function CorpusDetailDialog({
  item,
  sourceLabel,
  running,
  taskError,
  onEdit,
  onDelete,
  onOptimize,
  onReview,
  onIgnore,
  onClose,
}: {
  item: CorpusItem | null;
  sourceLabel: string;
  running: boolean;
  taskError: string | null;
  onEdit: () => void;
  onDelete: () => void;
  onOptimize: () => void;
  onReview: () => void;
  onIgnore: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={item !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl">
        {item !== null && (
          <div data-testid="corpus-detail-dialog" className="flex min-h-0 flex-1 flex-col">
            <div className="shrink-0 border-b border-border/60 p-6 pr-14">
              <DialogHeader>
                <DialogTitle>问答详情</DialogTitle>
                <DialogDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Badge variant="outline" className="max-w-full font-normal text-muted-foreground">
                    <span className="truncate">{sourceLabel}</span>
                  </Badge>
                  <span className="tabular-nums">更新于 {formatTime(item.updatedAt)}</span>
                </DialogDescription>
              </DialogHeader>
              {item.tags.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1" data-testid="corpus-detail-tags">
                  {item.tags.map((tag) => (
                    <Badge key={tag} variant="secondary" className="max-w-full font-normal">
                      <span className="truncate">{tag}</span>
                    </Badge>
                  ))}
                </div>
              )}
            </div>

            <div
              className="min-h-0 flex-1 overflow-y-auto p-6"
              data-testid="corpus-detail-body"
            >
              <div className="grid gap-5">
                <section className="grid gap-1.5">
                  <p className="text-xs font-medium text-muted-foreground">问题</p>
                  <h2 className="text-base font-semibold leading-relaxed break-words whitespace-pre-wrap">
                    {item.question}
                  </h2>
                </section>

                <section className="grid gap-1.5">
                  <p className="text-xs font-medium text-muted-foreground">回答</p>
                  {item.answer.trim() === "" ? (
                    <p className="text-sm text-muted-foreground">还没有回答</p>
                  ) : (
                    <div
                      data-testid="corpus-detail-answer"
                      className="rounded-2xl bg-muted/40 p-4 text-sm leading-relaxed break-words whitespace-pre-wrap text-foreground/90"
                    >
                      {item.answer}
                    </div>
                  )}
                </section>

                {item.suggestion !== null && (
                  <CorpusSuggestionBanner item={item} onReview={onReview} onIgnore={onIgnore} />
                )}
              </div>
            </div>

            <DialogFooter className="shrink-0 border-t border-border/60 p-4 sm:px-6">
              <div className="flex w-full flex-wrap items-center gap-2 sm:justify-between">
                <CorpusActionBar
                  hasSuggestion={item.suggestion !== null}
                  running={running}
                  taskError={taskError}
                  onOptimize={onOptimize}
                  onEdit={onEdit}
                  onDelete={onDelete}
                  className="min-w-0 flex-1"
                />
                <Button type="button" variant="outline" onClick={onClose}>
                  关闭
                </Button>
              </div>
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 新增 / 编辑问答的 Radix Dialog：问题 trim 必填、回答可为空；取消 / Esc / 关闭都不保存。 */
function CardEditorDialog({
  editor,
  onClose,
  onSaved,
}: {
  editor: EditorState;
  onClose: () => void;
  onSaved: () => void;
}) {
  const editing = editor?.mode === "edit" ? editor.item : null;
  const [question, setQuestion] = useState(editing?.question ?? "");
  const [answer, setAnswer] = useState(editing?.answer ?? "");
  const [tags, setTags] = useState<string[]>(editing?.tags ?? []);
  const [tagInput, setTagInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const addTagsFromInput = (raw: string): void => {
    const pieces = raw
      .split(/[,，]/)
      .map((piece) => piece.trim())
      .filter((piece) => piece !== "");
    if (pieces.length === 0) {
      setTagInput("");
      return;
    }
    setTags((prev) => normalizeTags([...prev, ...pieces]));
    setTagInput("");
  };

  const removeTag = (tag: string): void => {
    setTags((prev) => prev.filter((entry) => entry.toLowerCase() !== tag.toLowerCase()));
  };

  const submit = (): void => {
    if (saving) return;
    const trimmedQuestion = question.trim();
    if (trimmedQuestion === "") {
      setError("问题不能为空。");
      return;
    }
    // 输入框里还没回车确认的标签也一起保存，避免用户输入后直接点保存丢失。
    const finalTags = normalizeTags([...tags, ...tagInput.split(/[,，]/)]);
    setSaving(true);
    setError(null);
    const request =
      editing === null
        ? window.goodjob.corpus.create({ question: trimmedQuestion, answer, tags: finalTags })
        : window.goodjob.corpus.update(editing.id, {
            question: trimmedQuestion,
            answer,
            tags: finalTags,
          });
    void request
      .then(() => {
        onSaved();
      })
      .catch((cause: unknown) => {
        setSaving(false);
        setError(humanError(cause));
      });
  };

  return (
    <Dialog
      open={editor !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl" showCloseButton={true}>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <DialogHeader className="shrink-0 border-b border-border/60 p-6 pr-14">
            <DialogTitle>{editing === null ? "新增问题" : "编辑问答"}</DialogTitle>
            <DialogDescription>
              问题必填；回答可以留空，之后再补充。标签可用于顶部筛选和搜索。保存后会把更新时间记为现在。
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto p-6" data-testid="corpus-editor-body">
          <div className="grid gap-1.5">
            <label htmlFor="corpus-editor-question" className="text-xs font-medium">
              问题
            </label>
            <Textarea
              id="corpus-editor-question"
              data-testid="corpus-editor-question"
              value={question}
              onChange={(event) => setQuestion(event.target.value)}
              placeholder="例如：请介绍一个你主导的性能优化项目"
              className="h-24 resize-none overflow-y-auto field-sizing-fixed"
              aria-invalid={error === "问题不能为空。"}
              autoFocus
            />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="corpus-editor-answer" className="text-xs font-medium">
              回答
            </label>
            <Textarea
              id="corpus-editor-answer"
              data-testid="corpus-editor-answer"
              value={answer}
              onChange={(event) => setAnswer(event.target.value)}
              placeholder="可以留空；也可以按真实经历分点写。"
              className="h-64 resize-none overflow-y-auto field-sizing-fixed"
            />
          </div>
          <div className="grid gap-1.5">
            <label htmlFor="corpus-editor-tags" className="text-xs font-medium">
              标签（可选）
            </label>
            <div className="flex min-h-8 flex-wrap items-center gap-1.5 rounded-2xl border border-transparent bg-input/50 px-2 py-1.5 transition-[color,box-shadow] duration-200 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/30">
              {tags.map((tag) => (
                <Badge key={tag} variant="secondary" className="gap-1 pr-1 font-normal">
                  <span className="max-w-40 truncate">{tag}</span>
                  <button
                    type="button"
                    aria-label={`移除标签 ${tag}`}
                    data-testid={`corpus-editor-tag-remove-${tag}`}
                    onClick={() => removeTag(tag)}
                    className="grid size-4 place-items-center rounded-full text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                  >
                    <X className="size-3" />
                  </button>
                </Badge>
              ))}
              <input
                id="corpus-editor-tags"
                data-testid="corpus-editor-tags"
                value={tagInput}
                onChange={(event) => {
                  const value = event.target.value;
                  if (/[,，]/.test(value)) {
                    addTagsFromInput(value);
                  } else {
                    setTagInput(value);
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    addTagsFromInput(tagInput);
                  } else if (event.key === "," || event.key === "，") {
                    event.preventDefault();
                    addTagsFromInput(tagInput);
                  } else if (event.key === "Backspace" && tagInput === "" && tags.length > 0) {
                    event.preventDefault();
                    setTags((prev) => prev.slice(0, -1));
                  }
                }}
                onBlur={() => {
                  if (tagInput.trim() !== "") addTagsFromInput(tagInput);
                }}
                placeholder={
                  tags.length === 0
                    ? "输入标签后按回车或逗号添加，例如：项目经历"
                    : "继续添加标签…"
                }
                className="h-5 min-w-32 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              按回车、逗号或离开输入框确认添加，点标签上的 × 可删除。
            </p>
          </div>
          {error !== null && (
            <p className="text-xs text-destructive" role="alert">
              {error}
            </p>
          )}
          </div>
          <DialogFooter className="shrink-0 border-t border-border/60 p-4 sm:px-6">
            <Button type="button" variant="outline" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? <LoaderCircle className="animate-spin" /> : null}
              {saving ? "保存中…" : "保存"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 「优化回答」弹窗：可选填写自己的优化方向 / 要求，确认后才发起后台任务。 */
function OptimizeDialog({
  target,
  onClose,
  onStarted,
}: {
  target: OptimizingState | null;
  onClose: () => void;
  onStarted: () => void;
}) {
  const [direction, setDirection] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const submit = (): void => {
    if (target === null || starting) return;
    setStarting(true);
    setError(null);
    const trimmed = direction.trim();
    const request = window.goodjob.tasks.run(
      "corpus-optimize-answer",
      target.itemId,
      trimmed === "" ? undefined : { direction: trimmed },
    );
    void request
      .then(() => {
        onStarted();
      })
      .catch((cause: unknown) => {
        setStarting(false);
        setError(humanError(cause));
      });
  };

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(next) => {
        if (!next && !starting) onClose();
      }}
    >
      <DialogContent className="flex max-h-[88vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl">
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <DialogHeader className="shrink-0 border-b border-border/60 p-6 pr-14">
            <DialogTitle>优化回答</DialogTitle>
            <DialogDescription>
              AI 会参考主简历、岗位 JD 和其它语料优化这题。可以填写你的优化方向和要求；不填则按默认方式优化。
            </DialogDescription>
          </DialogHeader>
          <div className="grid min-h-0 flex-1 gap-4 overflow-y-auto p-6" data-testid="corpus-optimize-body">
            {target !== null && (
              <>
                <div className="grid gap-1">
                  <p className="text-xs font-medium text-muted-foreground">当前问题</p>
                  <p className="text-sm font-medium leading-relaxed break-words whitespace-pre-wrap">
                    {target.question}
                  </p>
                </div>
                <div className="grid gap-1.5">
                  <label htmlFor="corpus-optimize-direction" className="text-xs font-medium">
                    优化方向和要求（可选）
                  </label>
                  <Textarea
                    id="corpus-optimize-direction"
                    data-testid="corpus-optimize-direction"
                    value={direction}
                    onChange={(event) => setDirection(event.target.value)}
                    maxLength={OPTIMIZE_DIRECTION_MAX_LENGTH}
                    placeholder="例如：控制在 1 分钟内说完，突出性能优化成果；语气平实，少用术语。"
                    className="min-h-28 resize-none"
                    autoFocus
                  />
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    只用来调整表达重点、结构、语气和详略，不会编造简历里没有的经历。最多 {OPTIMIZE_DIRECTION_MAX_LENGTH} 字。
                  </p>
                </div>
              </>
            )}
            {error !== null && (
              <p className="text-xs leading-relaxed break-words text-destructive" role="alert">
                {error}
              </p>
            )}
          </div>
          <DialogFooter className="shrink-0 border-t border-border/60 p-4 sm:px-6">
            <Button type="button" variant="outline" disabled={starting} onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={starting}>
              {starting ? <LoaderCircle className="animate-spin" /> : <Sparkles />}
              {starting ? "正在发起…" : "开始优化"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** 「优化后的回答」弹窗：原回答只读、建议正文可编辑、展示参考来源并确认覆盖。 */
function ReviewSuggestionDialog({
  reviewing,
  draft,
  error,
  busy,
  onDraftChange,
  onCancel,
  onDiscard,
  onOverwrite,
}: {
  reviewing: ReviewingState | null;
  draft: string;
  error: string | null;
  busy: "discard" | "overwrite" | null;
  onDraftChange: (value: string) => void;
  onCancel: () => void;
  onDiscard: () => void;
  onOverwrite: () => void;
}) {
  const source = reviewing?.source ?? null;
  const jobCount = source?.jobIds.length ?? 0;

  return (
    <Dialog
      open={reviewing !== null}
      onOpenChange={(next) => {
        if (!next) onCancel();
      }}
    >
      <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>优化后的回答</DialogTitle>
          <DialogDescription>
            确认前不会改动原回答；可以在这里直接再改一版，再决定是否覆盖。
          </DialogDescription>
        </DialogHeader>

        {reviewing !== null && (
          <div className="grid gap-4">
            <div className="grid gap-1">
              <p className="text-xs font-medium text-muted-foreground">当前问题</p>
              <p className="text-sm font-medium leading-relaxed break-words whitespace-pre-wrap">
                {reviewing.question}
              </p>
            </div>

            <div className="grid gap-1">
              <p className="text-xs font-medium text-muted-foreground">原回答（只读）</p>
              <div
                data-testid="corpus-original-answer"
                className="max-h-36 overflow-y-auto rounded-2xl bg-muted/50 p-3 text-sm leading-relaxed break-words whitespace-pre-wrap"
              >
                {reviewing.originalAnswer.trim() === "" ? (
                  <span className="text-muted-foreground">还没有回答</span>
                ) : (
                  reviewing.originalAnswer
                )}
              </div>
            </div>

            <div className="grid gap-1.5">
              <label htmlFor="corpus-review-answer" className="text-xs font-medium text-muted-foreground">
                优化后的回答（可编辑）
              </label>
              <Textarea
                id="corpus-review-answer"
                data-testid="corpus-review-answer"
                value={draft}
                onChange={(event) => onDraftChange(event.target.value)}
                className="min-h-48 resize-y"
                aria-invalid={error === "优化后的回答不能为空。"}
              />
            </div>

            <div className="rounded-2xl border border-border/60 bg-muted/30 p-3 text-xs leading-relaxed">
              <p className="font-medium text-foreground">参考来源</p>
              {source !== null && (
                <ul className="mt-1.5 grid list-disc gap-1 pl-4 text-muted-foreground">
                  <li>
                    主简历：{source.resumeUsed ? "已参考主简历全文" : "未参考主简历"}
                  </li>
                  <li>
                    岗位 JD（{jobCount} 个）：
                    {jobCount === 0
                      ? "当前没有带 JD 的岗位，未参考岗位 JD"
                      : source.jobTitles.join("、")}
                  </li>
                  <li>其它语料问答：参考了 {source.otherCount} 条</li>
                  {source.direction !== undefined && source.direction !== "" && (
                    <li>你的优化要求：{source.direction}</li>
                  )}
                </ul>
              )}
            </div>

            {error !== null && (
              <p className="text-xs leading-relaxed break-words text-destructive" role="alert">
                {error}
              </p>
            )}
          </div>
        )}

        <DialogFooter className={cn("flex-wrap gap-2 sm:justify-end")}>
          <Button
            type="button"
            variant="ghost"
            className="mr-auto text-destructive hover:text-destructive"
            disabled={busy !== null}
            onClick={onDiscard}
          >
            {busy === "discard" ? <LoaderCircle className="animate-spin" /> : null}
            丢弃这条建议
          </Button>
          <Button type="button" variant="outline" disabled={busy !== null} onClick={onCancel}>
            取消
          </Button>
          <Button type="button" disabled={busy !== null} onClick={onOverwrite}>
            {busy === "overwrite" ? <LoaderCircle className="animate-spin" /> : null}
            {busy === "overwrite" ? "正在覆盖…" : "覆盖当前回答"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
