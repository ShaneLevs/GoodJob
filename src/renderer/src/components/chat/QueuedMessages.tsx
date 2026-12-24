import { useState } from "react";

import {
  ChevronDown,
  CirclePlay,
  FileText,
  Image as ImageIcon,
  ListPlus,
  Pencil,
  X,
} from "lucide-react";

import { isImageUploadName, type ConversationKey } from "@shared/types";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

import { QueuedMessageEditor, type QueuedMessageDraft } from "./QueuedMessageEditor";
import { SkillChip } from "./SkillChip";

export interface QueuedMessageItem extends QueuedMessageDraft {
  id: string;
}

interface QueuedMessagesProps {
  conversationKey: ConversationKey;
  items: QueuedMessageItem[];
  onRemove: (id: string) => void;
  onEdit: (id: string, draft: QueuedMessageDraft) => void;
  onSendNow: (id: string) => void;
}

/**
 * 主 Agent 忙碌时排队的待发送消息，钉在输入框上方：
 * 默认展开、可折叠；每条消息都能原地编辑、单独移除，或「中断并发送」立刻抢在
 * 当前回复前发出。带图片 / 文件 / Skill 的消息把附件标签一起展示在内容下方。
 */
export function QueuedMessages({
  conversationKey,
  items,
  onRemove,
  onEdit,
  onSendNow,
}: QueuedMessagesProps) {
  const [open, setOpen] = useState(true);
  const [editingId, setEditingId] = useState<string | null>(null);
  if (items.length === 0) return null;

  return (
    <Card
      size="sm"
      aria-label="已排队的消息"
      className="mb-2 gap-0 rounded-2xl py-0 shadow-sm ring-foreground/10"
    >
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-auto w-full justify-start gap-1.5 rounded-none px-4 pt-3 pb-2 font-normal text-muted-foreground hover:bg-transparent hover:text-foreground aria-expanded:bg-transparent"
          >
            <span>已排队</span>
            <ChevronDown className="size-3.5 shrink-0 opacity-70 transition-transform group-data-[state=open]/button:rotate-180" />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div
            className={cn(
              "overflow-y-auto px-2 pb-2",
              editingId === null ? "max-h-40" : "max-h-96",
            )}
          >
            {items.map((item) => {
              const text = item.text.trim();
              const label =
                text !== ""
                  ? item.text
                  : item.uploads.length > 0
                    ? `附件：${item.uploads.map((file) => file.fileName).join("、")}`
                    : item.skills.length > 0
                      ? `Skill：${item.skills.map((skill) => skill.title).join("、")}`
                      : "（空消息）";

              if (editingId === item.id) {
                return (
                  <div key={item.id} className="px-1 pb-1">
                    <QueuedMessageEditor
                      key={item.id}
                      conversationKey={conversationKey}
                      initial={item}
                      onCancel={() => setEditingId(null)}
                      onSave={(draft) => {
                        onEdit(item.id, draft);
                        setEditingId(null);
                      }}
                    />
                  </div>
                );
              }

              const hasAttachments = item.uploads.length > 0 || item.skills.length > 0;
              return (
                <div
                  key={item.id}
                  className="group flex items-start gap-2 rounded-xl px-2 py-1.5 text-sm transition-colors hover:bg-foreground/[0.04]"
                >
                  <ListPlus className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    {text !== "" ? (
                      <div className="truncate" title={item.text}>
                        {item.text}
                      </div>
                    ) : !hasAttachments ? (
                      <div className="truncate text-muted-foreground">（空消息）</div>
                    ) : null}
                    {hasAttachments && (
                      <div
                        className={cn(
                          "flex flex-wrap items-center gap-1.5",
                          text !== "" && "mt-1",
                        )}
                      >
                        {item.uploads.map((file) => {
                          const image = isImageUploadName(file.fileName);
                          return (
                            <Badge
                              key={file.fileName}
                              variant="secondary"
                              className="max-w-52 rounded-md px-1.5 font-normal text-muted-foreground"
                              title={`${file.fileName}（${Math.max(1, Math.round(file.size / 1024))} KB）`}
                            >
                              {image ? <ImageIcon /> : <FileText />}
                              <span className="truncate">{file.fileName}</span>
                            </Badge>
                          );
                        })}
                        {item.skills.map((skill) => (
                          <SkillChip key={skill.name} skill={skill} />
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`编辑排队消息：${label}`}
                      title="编辑"
                      className="rounded-md text-muted-foreground"
                      onClick={() => setEditingId(item.id)}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`移除排队消息：${label}`}
                      title="不再发送这条消息"
                      className="rounded-md text-muted-foreground opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                      onClick={() => onRemove(item.id)}
                    >
                      <X />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      className="shrink-0 text-muted-foreground"
                      onClick={() => onSendNow(item.id)}
                    >
                      <CirclePlay />
                      中断并发送
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}
