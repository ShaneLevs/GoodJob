import { useEffect, useRef, useState, type ClipboardEvent } from "react";

import { Check, Plus, X } from "lucide-react";

import {
  MAX_UPLOAD_FILES,
  UPLOAD_FILE_LIMIT_HINT,
  UPLOAD_FORMAT_HINT,
  type ConversationKey,
  type SelectedSkillMeta,
  type UploadedFileMeta,
} from "@shared/types";

import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/ai-elements/input-group";
import { Button } from "@/components/ui/button";

import { collectPastedFiles } from "./composer-files";
import { SkillChip } from "./SkillChip";
import { UploadAttachment } from "./UploadAttachment";

export interface QueuedMessageDraft {
  text: string;
  uploads: UploadedFileMeta[];
  skills: SelectedSkillMeta[];
}

interface QueuedMessageEditorProps {
  /** 附件所属对话 key：上传落点与缩略图按对话隔离。 */
  conversationKey: ConversationKey;
  initial: QueuedMessageDraft;
  onCancel: () => void;
  onSave: (draft: QueuedMessageDraft) => void;
}

/**
 * 排队消息的原地编辑器：输入框、附件预览、上传 / 粘贴与删除都复用主输入框同一套
 * InputGroup / UploadAttachment / SkillChip，行为跟主输入框保持一致。
 */
export function QueuedMessageEditor({
  conversationKey,
  initial,
  onCancel,
  onSave,
}: QueuedMessageEditorProps) {
  const [text, setText] = useState(initial.text);
  const [uploads, setUploads] = useState<UploadedFileMeta[]>(initial.uploads);
  const [skills, setSkills] = useState<SelectedSkillMeta[]>(initial.skills);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const input = inputRef.current;
    if (input === null) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, []);

  const remainingSlots = Math.max(0, MAX_UPLOAD_FILES - uploads.length);
  const canSave =
    !pasting && (text.trim() !== "" || uploads.length > 0 || skills.length > 0);

  const uploadFiles = (): void => {
    if (pasting) return;
    if (remainingSlots === 0) {
      setUploadError(`${UPLOAD_FILE_LIMIT_HINT}，先移除几个再选。`);
      return;
    }
    setUploadError(null);
    window.goodjob.chat
      .upload(conversationKey, remainingSlots)
      .then((result) => {
        if (result === null) return;
        if (result.uploaded.length > 0) {
          setUploads((prev) => [...prev, ...result.uploaded]);
        }
        if (result.skipped > 0) {
          setUploadError(`${UPLOAD_FILE_LIMIT_HINT}，已忽略所选中的 ${result.skipped} 个。`);
        }
      })
      .catch((cause: unknown) => {
        setUploadError(cause instanceof Error ? cause.message : String(cause));
      });
  };

  const pasteFiles = async (files: File[]): Promise<void> => {
    setUploadError(null);
    const { accepted, problems } = await collectPastedFiles(files, remainingSlots);
    setPasting(accepted.length > 0);
    try {
      if (accepted.length > 0) {
        const uploaded = await window.goodjob.chat.uploadPasted(conversationKey, accepted);
        if (uploaded.length > 0) setUploads((prev) => [...prev, ...uploaded]);
      }
    } catch (cause: unknown) {
      problems.push(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setPasting(false);
    }
    if (problems.length > 0) setUploadError(problems.join(" "));
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const data = event.clipboardData;
    if (data === null) return;
    const files = Array.from(data.items)
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (files.length === 0 && data.files.length > 0) files.push(...Array.from(data.files));
    if (files.length === 0) return;

    event.preventDefault();
    if (pasting) {
      setUploadError("正在上传文件，稍后再粘贴。");
      return;
    }
    void pasteFiles(files);
  };

  const save = (): void => {
    if (!canSave) return;
    onSave({ text, uploads, skills });
  };

  return (
    <form
      className="rounded-xl border border-border/70 bg-card p-2 shadow-sm"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <div className="px-1 pb-1 text-xs font-medium text-muted-foreground">编辑排队消息</div>
      {uploadError !== null && (
        <p className="px-1 pb-1.5 text-xs text-destructive">{uploadError}</p>
      )}
      <InputGroup>
        {(uploads.length > 0 || skills.length > 0) && (
          <InputGroupAddon align="block-start" className="flex-wrap">
            {skills.map((skill) => (
              <SkillChip
                key={skill.name}
                skill={skill}
                onRemove={() =>
                  setSkills((prev) => prev.filter((item) => item.name !== skill.name))
                }
              />
            ))}
            {uploads.map((file) => (
              <UploadAttachment
                key={file.fileName}
                file={file}
                conversationKey={conversationKey}
                onRemove={() =>
                  setUploads((prev) => prev.filter((item) => item.fileName !== file.fileName))
                }
              />
            ))}
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          ref={inputRef}
          value={text}
          placeholder="编辑这条排队消息"
          className="max-h-48 min-h-16 p-3 text-sm"
          onChange={(event) => setText(event.target.value)}
          onPaste={handlePaste}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              onCancel();
              return;
            }
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              save();
            }
          }}
        />
        <InputGroupAddon align="block-end" className="gap-1.5">
          <InputGroupButton
            type="button"
            size="icon-sm"
            variant="ghost"
            className="text-muted-foreground"
            aria-label={`上传参考文件（${UPLOAD_FORMAT_HINT}，${UPLOAD_FILE_LIMIT_HINT}），也可以直接在输入框里粘贴文件`}
            title={`上传或粘贴文件（${UPLOAD_FORMAT_HINT}，${UPLOAD_FILE_LIMIT_HINT}）`}
            disabled={pasting}
            onClick={uploadFiles}
          >
            <Plus />
          </InputGroupButton>
          <div className="ml-auto flex items-center gap-1">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="text-muted-foreground"
              onClick={onCancel}
            >
              <X />
              取消
            </Button>
            <Button type="submit" size="xs" variant="default" disabled={!canSave}>
              <Check />
              保存
            </Button>
          </div>
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}
