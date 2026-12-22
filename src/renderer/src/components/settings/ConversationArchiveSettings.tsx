import { useCallback, useEffect, useMemo, useState } from "react";

import { ArchiveRestore, LoaderCircle, Trash2 } from "lucide-react";

import type {
  ArchivedConversationSummary,
  WorkspacesState,
} from "@shared/types";

import { DeleteDialog } from "@/components/modules/shared/DeleteDialog";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

/** 归档对话的 scope → 人类可读的分类名。 */
function scopeLabel(scope: string): string {
  if (scope === "agent") return "GoodJob 对话";
  if (scope.startsWith("interview:")) return "模拟面试";
  return scope;
}

/**
 * 设置 → 归档记录。
 *
 * 普通列表里的「删除」只做归档（软删除）；永久删除只能在这里做。
 * 归档仍留在原工作空间，所以这里用下拉切换工作空间分别查看 / 恢复 / 删除。
 */
export function ConversationArchiveSettings() {
  const [workspaces, setWorkspaces] = useState<WorkspacesState | null>(null);
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const [entries, setEntries] = useState<ArchivedConversationSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ArchivedConversationSummary | null>(null);
  const [pendingDeleteAll, setPendingDeleteAll] = useState(false);
  const [restoringKey, setRestoringKey] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void window.goodjob.workspace
      .get()
      .then((state) => {
        if (!alive) return;
        setWorkspaces(state);
        setWorkspaceId((prev) => prev ?? state.currentId);
      })
      .catch((cause: unknown) => {
        if (alive) setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      alive = false;
    };
  }, []);

  const load = useCallback((id: string) => {
    let alive = true;
    setLoading(true);
    setError(null);
    void window.goodjob.conversations
      .archived(id)
      .then((next) => {
        if (alive) setEntries(next);
      })
      .catch((cause: unknown) => {
        if (alive) setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (workspaceId === null) return;
    return load(workspaceId);
  }, [load, workspaceId]);

  const currentName = useMemo(() => {
    if (workspaces === null || workspaceId === null) return "";
    return workspaces.items.find((item) => item.id === workspaceId)?.name ?? "";
  }, [workspaceId, workspaces]);

  const restore = (entry: ArchivedConversationSummary): void => {
    if (restoringKey !== null) return;
    setRestoringKey(entry.key);
    void window.goodjob.conversations
      .restore(entry.key, entry.workspaceId)
      .then(() => {
        setEntries((prev) => (prev ?? []).filter((item) => item.key !== entry.key));
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setRestoringKey(null));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">归档记录</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            对话列表里的删除只是归档。归档仍留在原工作空间，可以恢复；永久删除只能在这里做，也可以一次清空所有工作空间的归档。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={workspaceId ?? undefined}
            onValueChange={(value) => setWorkspaceId(value)}
            disabled={workspaces === null || workspaces.items.length === 0}
          >
            <SelectTrigger className="w-52" aria-label="切换归档所属工作空间">
              <SelectValue placeholder="选择工作空间" />
            </SelectTrigger>
            <SelectContent>
              {(workspaces?.items ?? []).map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="sm"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
            disabled={workspaces === null || loading}
            onClick={() => setPendingDeleteAll(true)}
          >
            <Trash2 />
            全部删除
          </Button>
        </div>
      </div>

      {error !== null && (
        <p className="mt-4 rounded-xl bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </p>
      )}

      <div className="mt-4 flex items-center justify-between">
        <p className="text-sm text-muted-foreground">
          {loading
            ? "正在读取归档…"
            : `${currentName === "" ? "当前工作空间" : currentName} · ${entries?.length ?? 0} 条归档`}
        </p>
        {loading && <LoaderCircle className="size-4 animate-spin text-muted-foreground" />}
      </div>

      <div className="mt-2 flex flex-col gap-2">
        {entries === null && loading ? null : entries !== null && entries.length === 0 ? (
          <div className="rounded-2xl bg-muted/40 px-4 py-10 text-center text-sm text-muted-foreground">
            这个工作空间还没有归档对话。
          </div>
        ) : (
          (entries ?? []).map((entry) => (
            <div
              key={`${entry.workspaceId}:${entry.key}`}
              className="flex items-start gap-3 rounded-2xl bg-muted/40 px-4 py-3"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="truncate text-sm font-medium">
                    {entry.title ?? "新对话"}
                  </span>
                  <span className="shrink-0 rounded-full bg-background px-2 py-0.5 text-[11px] text-muted-foreground">
                    {scopeLabel(entry.scope)}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {entry.messageCount} 条消息 · 最后更新 {formatTime(entry.updatedAt)} ·
                  归档于 {formatTime(entry.archivedAt)}
                </p>
              </div>
              <div className={cn("flex shrink-0 items-center gap-1")}>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={restoringKey !== null}
                  onClick={() => restore(entry)}
                >
                  {restoringKey === entry.key ? (
                    <LoaderCircle className="animate-spin" />
                  ) : (
                    <ArchiveRestore />
                  )}
                  恢复
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => setPendingDelete(entry)}
                >
                  <Trash2 />
                  永久删除
                </Button>
              </div>
            </div>
          ))
        )}
      </div>

      <DeleteDialog
        open={pendingDelete !== null}
        title={`永久删除「${pendingDelete?.title ?? "新对话"}」？`}
        description="这条对话和它的全部消息会被永久删除，无法恢复。归档不会自动清理，只有这里能彻底删掉。"
        onClose={() => setPendingDelete(null)}
        onConfirm={async () => {
          if (pendingDelete === null) return;
          const target = pendingDelete;
          await window.goodjob.conversations.removeArchived(target.key, target.workspaceId);
          if (workspaceId !== null) load(workspaceId);
        }}
      />
      <DeleteDialog
        open={pendingDeleteAll}
        title="永久删除全部归档对话？"
        description="所有工作空间里的归档对话和它们的全部消息会被永久删除，无法恢复。未归档的对话不受影响。"
        confirmLabel="全部删除"
        onClose={() => setPendingDeleteAll(false)}
        onConfirm={async () => {
          try {
            await window.goodjob.conversations.removeAllArchived();
            setEntries([]);
            setError(null);
          } catch (cause: unknown) {
            setError(cause instanceof Error ? cause.message : String(cause));
            throw cause;
          }
        }}
      />
    </div>
  );
}
