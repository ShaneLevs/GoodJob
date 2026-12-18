import { useCallback, useEffect, useState } from "react";

import {
  ChevronDown,
  CircleAlert,
  FolderPlus,
  Loader2,
  Pencil,
  Sparkles,
  Trash2,
} from "lucide-react";

import type { SkillInfo } from "@shared/types";

import { AssistantMarkdown } from "@/components/chat/AssistantMarkdown";
import { DeleteDialog } from "@/components/modules/shared/DeleteDialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * 设置 → Skill 管理：只展示当前工作空间 `skills/` 文件夹里的用户 Skill。
 *
 * 随应用发布的内置技能不再出现在这里（它们按场景自动生效）；主对话输入 `/`
 * 选择框里的 `skill-creator` 是预制的创建助手。用户上传、编辑、删除，以及主 Agent
 * 通过 skill_create / skill_update / skill_delete 写入的 Skill 都落在同一个目录。
 */
export function SkillSettings() {
  const [skills, setSkills] = useState<SkillInfo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"import" | "save" | string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [editing, setEditing] = useState<SkillInfo | null>(null);
  const [editContent, setEditContent] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<SkillInfo | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      const next = await window.goodjob.skills.list();
      setSkills(next);
      setLoadError(null);
    } catch (cause: unknown) {
      setLoadError(messageOf(cause));
    }
  }, []);

  useEffect(() => {
    void load();
    const off = window.goodjob.skills.onChanged(() => {
      void load();
    });
    return off;
  }, [load]);

  const importSkill = async (): Promise<void> => {
    if (busy !== null) return;
    setBusy("import");
    setActionError(null);
    try {
      const imported = await window.goodjob.skills.import();
      if (imported !== null) await load();
    } catch (cause: unknown) {
      setActionError(messageOf(cause));
    } finally {
      setBusy(null);
    }
  };

  const openEditor = (skill: SkillInfo): void => {
    setEditing(skill);
    setEditContent(skill.files.find((file) => file.path === "SKILL.md")?.content ?? "");
    setEditError(null);
  };

  const saveEditor = async (): Promise<void> => {
    if (editing === null || busy !== null) return;
    setBusy("save");
    setEditError(null);
    try {
      await window.goodjob.skills.save(editing.name, editContent);
      setEditing(null);
      await load();
    } catch (cause: unknown) {
      setEditError(messageOf(cause));
    } finally {
      setBusy(null);
    }
  };

  if (loadError !== null) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <h1 className="text-lg font-semibold tracking-tight">Skill 管理</h1>
        <div className="mt-6 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span>{loadError}</span>
        </div>
      </div>
    );
  }

  if (skills === null) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <h1 className="text-lg font-semibold tracking-tight">Skill 管理</h1>
        <p className="mt-1 text-sm text-muted-foreground">正在读取 Skill…</p>
      </div>
    );
  }

  const importing = busy === "import";

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold tracking-tight">Skill 管理</h1>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
            这里只显示工作空间 <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">skills/</code>{" "}
            文件夹里的用户 Skill。在 GoodJob 主对话输入 <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">/</code>{" "}
            可以选中它们；只有选中后 Agent 才会读取并照其中的指示去做（模拟面试不使用用户 Skill）。
          </p>
        </div>
        <Button
          variant="secondary"
          className="shrink-0"
          disabled={busy !== null}
          onClick={() => void importSkill()}
        >
          {importing ? <Loader2 className="animate-spin" /> : <FolderPlus />}
          上传 Skill
        </Button>
      </div>

      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
        上传时选择一个根部包含 SKILL.md 的文件夹（里面的其他文本文件会一起带进来）。也可以在主对话里输入{" "}
        <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">/skill-creator</code>{" "}
        让 Agent 根据上下文创建 Skill；主 Agent 也可以直接修改或删除这里的 Skill。
      </p>

      {actionError !== null && (
        <div className="mt-4 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span>{actionError}</span>
        </div>
      )}

      {skills.length === 0 ? (
        <div className="mt-6 flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed px-6 py-12 text-center">
          <Sparkles className="size-6 text-muted-foreground" />
          <p className="text-sm font-medium">还没有用户 Skill</p>
          <p className="max-w-md text-xs leading-relaxed text-muted-foreground">
            点右上角「上传 Skill」导入一个 Skill 文件夹；或者在主对话里输入{" "}
            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">/skill-creator</code>{" "}
            把一套重复操作整理成 Skill。
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={busy !== null}
            onClick={() => void importSkill()}
          >
            {importing ? <Loader2 className="animate-spin" /> : <FolderPlus />}
            上传第一个 Skill
          </Button>
        </div>
      ) : (
        <div className="mt-6 flex flex-col gap-3">
          {skills.map((skill) => (
            <SkillCard
              key={skill.name}
              skill={skill}
              onEdit={() => openEditor(skill)}
              onDelete={() => setDeleting(skill)}
            />
          ))}
        </div>
      )}

      <p className="mt-4 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Sparkles className="size-3.5" />
        Skill 只是方法论，不增加工具权限；内置 Skill 按场景自动生效，不在这里展示。
      </p>

      <Dialog
        open={editing !== null}
        onOpenChange={(next) => {
          if (!next && busy !== "save") {
            setEditing(null);
            setEditError(null);
          }
        }}
      >
        <DialogContent showCloseButton={false} className="gap-4 sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>编辑 /{editing?.name}</DialogTitle>
            <DialogDescription>
              直接编辑完整的 SKILL.md（Markdown，可带 frontmatter：name / title / description）。保存后下一轮对话立刻生效。
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={editContent}
            onChange={(event) => setEditContent(event.target.value)}
            className="min-h-[46vh] font-mono text-xs leading-relaxed"
            spellCheck={false}
            aria-label="SKILL.md 内容"
          />
          {editError !== null && <p className="text-xs text-destructive">{editError}</p>}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy === "save"}
              onClick={() => {
                setEditing(null);
                setEditError(null);
              }}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={busy === "save" || editContent.trim() === ""}
              onClick={() => void saveEditor()}
            >
              {busy === "save" && <Loader2 className="animate-spin" />}
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DeleteDialog
        open={deleting !== null}
        title={`删除 Skill「${deleting?.name ?? ""}」？`}
        description="会删除这个 Skill 的整个文件夹（含附加文件），主对话里的 /命令也会消失，且无法恢复。"
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (deleting === null) return;
          try {
            await window.goodjob.skills.remove(deleting.name);
            await load();
          } catch (cause: unknown) {
            setActionError(messageOf(cause));
            throw cause;
          }
        }}
      />
    </div>
  );
}

function SkillCard({
  skill,
  onEdit,
  onDelete,
}: {
  skill: SkillInfo;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [activePath, setActivePath] = useState(skill.files[0]?.path ?? "");
  const activeFile =
    skill.files.find((file) => file.path === activePath) ?? skill.files[0] ?? null;

  return (
    <section className="rounded-xl border">
      <div className="flex items-start gap-2 p-4">
        <button
          type="button"
          className="flex min-w-0 flex-1 items-start gap-3 text-left"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
        >
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{skill.title}</span>
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                /{skill.name}
              </code>
              {skill.files.length > 1 && (
                <span className="text-[11px] text-muted-foreground">
                  {skill.files.length} 个文件
                </span>
              )}
            </div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{skill.summary}</p>
          </div>
          <ChevronDown
            className={cn(
              "mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform",
              open && "rotate-180",
            )}
          />
        </button>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="text-muted-foreground"
            aria-label={`编辑 ${skill.name}`}
            title="编辑 SKILL.md"
            onClick={onEdit}
          >
            <Pencil />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            className="text-muted-foreground hover:text-destructive"
            aria-label={`删除 ${skill.name}`}
            title="删除 Skill"
            onClick={onDelete}
          >
            <Trash2 />
          </Button>
        </div>
      </div>

      {open && activeFile !== null && (
        <div className="border-t p-4">
          <div className="flex flex-wrap gap-1.5">
            {skill.files.map((file) => (
              <Button
                key={file.path}
                type="button"
                size="sm"
                variant={file.path === activeFile.path ? "secondary" : "ghost"}
                className="h-7 max-w-full font-mono text-[11px]"
                title={file.path}
                onClick={() => setActivePath(file.path)}
              >
                <span className="truncate">{file.path}</span>
              </Button>
            ))}
          </div>
          <div className="mt-3 max-h-[420px] overflow-auto rounded-lg border bg-muted/30 p-4">
            <AssistantMarkdown>{activeFile.content}</AssistantMarkdown>
          </div>
        </div>
      )}
    </section>
  );
}
