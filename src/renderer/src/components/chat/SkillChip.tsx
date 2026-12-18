import { Sparkles, X } from "lucide-react";

import type { SelectedSkillMeta } from "@shared/types";

import { cn } from "@/lib/utils";

/** 对话里选中的 Skill 小标签：输入框待发送区可移除，消息气泡里只读展示。 */
export function SkillChip({
  skill,
  onRemove,
  className,
}: {
  skill: SelectedSkillMeta;
  onRemove?: () => void;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full bg-foreground/[0.06] py-1 pl-2.5 text-xs",
        onRemove === undefined ? "pr-2.5" : "pr-1.5",
        className,
      )}
      title={`/${skill.name}：${skill.summary}`}
    >
      <Sparkles className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="shrink-0 font-mono text-[11px] text-muted-foreground">/{skill.name}</span>
      <span className="truncate">{skill.title}</span>
      {onRemove !== undefined && (
        <button
          type="button"
          aria-label={`移除 ${skill.name}`}
          className="shrink-0 rounded-full p-0.5 text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
          onClick={onRemove}
        >
          <X className="size-3" />
        </button>
      )}
    </span>
  );
}
