import { useEffect, useMemo, useRef, useState } from "react";

import { Check, ChevronsUpDown, Pencil, Plus, Trash2 } from "lucide-react";

import type { WorkspaceInfo } from "@shared/types";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ipcErrorMessage } from "@/lib/ipc-error";
import { cn } from "@/lib/utils";

const NAME_LIMIT = 24;

type WorkspaceDialog =
  | { kind: "create" }
  | { kind: "rename"; workspace: WorkspaceInfo }
  | { kind: "delete"; workspace: WorkspaceInfo };

interface WorkspaceMenuProps {
  workspaces: WorkspaceInfo[];
  busyIds: string[];
  currentId: string | null;
  onSwitch: (id: string) => Promise<void> | void;
  onCreate: (name: string) => Promise<void> | void;
  onRename: (id: string, name: string) => Promise<void> | void;
  onRemove: (id: string, confirmName: string) => Promise<void> | void;
}

/**
 * 左下角的工作空间菜单：切换 / 新建 / 改名 / 永久删除。
 *
 * 删除是最重的操作：必须手动输入完整空间名才解锁红色按钮，main 侧还会再校验
 * 一次名字；只剩一个空间时删除入口直接禁用。
 */
export function WorkspaceMenu({
  workspaces,
  busyIds,
  currentId,
  onSwitch,
  onCreate,
  onRename,
  onRemove,
}: WorkspaceMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [dialog, setDialog] = useState<WorkspaceDialog | null>(null);
  const [name, setName] = useState("");
  const [confirmName, setConfirmName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const current = workspaces.find((item) => item.id === currentId) ?? null;
  const canDelete = workspaces.length > 1;
  const busySet = useMemo(() => new Set(busyIds), [busyIds]);

  useEffect(() => {
    if (dialog === null) return;
    const timer = setTimeout(() => inputRef.current?.focus(), 30);
    return () => clearTimeout(timer);
  }, [dialog]);

  const openCreate = (): void => {
    setMenuOpen(false);
    setError(null);
    setPending(false);
    setName(nextWorkspaceName(workspaces));
    setConfirmName("");
    setDialog({ kind: "create" });
  };

  const openRename = (workspace: WorkspaceInfo): void => {
    setMenuOpen(false);
    setError(null);
    setPending(false);
    setName(workspace.name);
    setConfirmName("");
    setDialog({ kind: "rename", workspace });
  };

  const openDelete = (workspace: WorkspaceInfo): void => {
    if (!canDelete) return;
    setMenuOpen(false);
    setError(null);
    setPending(false);
    setName("");
    setConfirmName("");
    setDialog({ kind: "delete", workspace });
  };

  const closeDialog = (): void => {
    if (pending) return;
    setDialog(null);
    setError(null);
  };

  const validateName = (exceptId?: string): string | null => {
    const trimmed = name.replace(/\s+/g, " ").trim();
    if (trimmed === "") return "名称不能为空。";
    if (Array.from(trimmed).length > NAME_LIMIT) return `名称最多 ${NAME_LIMIT} 个字符。`;
    const duplicate = workspaces.some(
      (item) =>
        item.id !== exceptId &&
        item.name.replace(/\s+/g, " ").trim().toLocaleLowerCase() === trimmed.toLocaleLowerCase(),
    );
    return duplicate ? "已有同名工作空间，请换一个名字。" : null;
  };

  const submitName = async (): Promise<void> => {
    if (dialog === null || dialog.kind === "delete" || pending) return;
    const problem = validateName(dialog.kind === "rename" ? dialog.workspace.id : undefined);
    if (problem !== null) {
      setError(problem);
      return;
    }
    setPending(true);
    setError(null);
    try {
      const trimmed = name.replace(/\s+/g, " ").trim();
      if (dialog.kind === "create") await onCreate(trimmed);
      else await onRename(dialog.workspace.id, trimmed);
      setDialog(null);
    } catch (cause) {
      setError(ipcErrorMessage(cause));
    } finally {
      setPending(false);
    }
  };

  const submitDelete = async (): Promise<void> => {
    if (dialog === null || dialog.kind !== "delete" || pending) return;
    if (confirmName.trim() !== dialog.workspace.name) return;
    setPending(true);
    setError(null);
    try {
      await onRemove(dialog.workspace.id, confirmName.trim());
      setDialog(null);
    } catch (cause) {
      setError(ipcErrorMessage(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            className="h-8 min-w-0 flex-1 justify-between gap-2 rounded-xl px-2.5 font-normal text-muted-foreground"
            aria-label="切换工作空间"
          >
            <span className="truncate">{current?.name ?? "工作空间"}</span>
            <ChevronsUpDown className="size-3.5 shrink-0 opacity-60" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-72">
          <DropdownMenuLabel className="text-xs text-muted-foreground">
            工作空间 Workspace
          </DropdownMenuLabel>
          <div className="flex max-h-80 flex-col overflow-y-auto">
            {workspaces.map((workspace) => {
              const active = workspace.id === currentId;
              const busy = busySet.has(workspace.id);
              return (
                <div
                  key={workspace.id}
                  className={cn(
                    "group flex items-start gap-1 rounded-md px-1 py-1.5",
                    active ? "bg-accent/60" : "hover:bg-accent/40",
                  )}
                >
                  <button
                    type="button"
                    aria-current={active ? "true" : undefined}
                    className="flex min-w-0 flex-1 items-start gap-2 rounded-sm px-1.5 py-1 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
                    onClick={() => {
                      setMenuOpen(false);
                      if (!active) {
                        void Promise.resolve(onSwitch(workspace.id)).catch(() => undefined);
                      }
                    }}
                  >
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm">{workspace.name}</span>
                      {busy && (
                        <span className="mt-0.5 flex items-center gap-1 text-[11px] leading-none text-muted-foreground">
                          <span className="size-1.5 animate-pulse rounded-full bg-amber-500" />
                          工作中
                        </span>
                      )}
                    </span>
                    <Check
                      className={cn(
                        "mt-0.5 size-4 shrink-0",
                        active ? "opacity-100" : "opacity-0",
                      )}
                    />
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5 pt-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`重命名 ${workspace.name}`}
                      onClick={() => openRename(workspace)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="text-muted-foreground hover:text-destructive"
                      aria-label={`删除 ${workspace.name}`}
                      title={canDelete ? "永久删除工作空间" : "至少保留一个工作空间"}
                      disabled={!canDelete}
                      onClick={() => openDelete(workspace)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              );
            })}
            {workspaces.length === 0 && (
              <div className="px-2 py-1.5 text-xs text-muted-foreground">还没有工作空间</div>
            )}
          </div>
          <DropdownMenuSeparator />
          <button
            type="button"
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm outline-none hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/30"
            onClick={openCreate}
          >
            <Plus className="size-4" />
            新建工作空间
          </button>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog
        open={dialog?.kind === "create" || dialog?.kind === "rename"}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
      >
        <DialogContent className="sm:max-w-md">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submitName();
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {dialog?.kind === "rename" ? "重命名工作空间" : "新建工作空间"}
              </DialogTitle>
              <DialogDescription>
                {dialog?.kind === "rename"
                  ? "只改显示名，数据目录不变。"
                  : "新空间只有一份空白简历骨架，不会复制当前空间的数据。"}
              </DialogDescription>
            </DialogHeader>
            <div className="flex flex-col gap-1.5 py-4">
              <Label htmlFor="workspace-name" className="text-xs text-muted-foreground">
                名称
              </Label>
              <Input
                id="workspace-name"
                ref={inputRef}
                value={name}
                maxLength={NAME_LIMIT * 2}
                onChange={(event) => {
                  setName(event.target.value);
                  setError(null);
                }}
                aria-invalid={error !== null}
              />
              {error !== null ? (
                <p className="text-xs text-destructive">{error}</p>
              ) : (
                <p className="text-xs text-muted-foreground">
                  最多 {NAME_LIMIT} 个字符，不能与已有工作空间重名。
                </p>
              )}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={closeDialog} disabled={pending}>
                取消
              </Button>
              <Button type="submit" disabled={pending}>
                {dialog?.kind === "rename" ? "保存" : "创建并进入"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={dialog?.kind === "delete"}
        onOpenChange={(open) => {
          if (!open) closeDialog();
        }}
      >
        <AlertDialogContent className="sm:max-w-md">
          <AlertDialogHeader>
            <AlertDialogTitle>永久删除工作空间？</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="flex flex-col gap-2 text-sm text-muted-foreground">
                <p>
                  这会永久删除「
                  <span className="font-medium text-foreground">
                    {dialog?.kind === "delete" ? dialog.workspace.name : ""}
                  </span>
                  」里的简历、岗位、公司、面试、对话、上传文件与记忆，无法恢复。
                </p>
                {dialog?.kind === "delete" && busySet.has(dialog.workspace.id) && (
                  <p className="rounded-md bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
                    该工作空间有任务正在执行，删除会立即中止。
                  </p>
                )}
                <p>请输入完整名称确认：</p>
                <Input
                  ref={inputRef}
                  value={confirmName}
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="输入工作空间名称以确认删除"
                  onChange={(event) => {
                    setConfirmName(event.target.value);
                    setError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void submitDelete();
                    }
                  }}
                />
                {error !== null && <p className="text-xs text-destructive">{error}</p>}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>取消</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={
                pending ||
                dialog?.kind !== "delete" ||
                confirmName.trim() !== dialog.workspace.name
              }
              onClick={() => void submitDelete()}
            >
              {pending ? "正在删除…" : "永久删除"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** 预填「工作空间 N」：找最小的、没有被占用的编号。 */
function nextWorkspaceName(workspaces: WorkspaceInfo[]): string {
  const used = new Set(workspaces.map((item) => item.name.trim().toLocaleLowerCase()));
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `工作空间 ${n}`;
    if (!used.has(candidate.toLocaleLowerCase())) return candidate;
  }
  return "新的工作空间";
}
