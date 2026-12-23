import { useEffect, useState } from "react";

import { Pencil, Trash2 } from "lucide-react";

import type { Job, JobTimelineEntry, PipelineConfig } from "@shared/types";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatTime } from "@/lib/format";
import { cn } from "@/lib/utils";

import { DeleteDialog } from "../shared/DeleteDialog";
import { stageDotClass } from "../shared/table-bits";

/**
 * 岗位状态弹窗：展示完整历史流转（阶段、时间、备注），支持推进新状态，
 * 每条历史记录也都可以修改或删除。当前状态取时间线最后一条，删除 / 修改后
 * 列表与详情按最新时间线重新展示。
 */
export function StatusHistoryDialog({
  job,
  pipeline,
  onClose,
  onSaved,
}: {
  job: Job | null;
  pipeline: PipelineConfig | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const stages = pipeline?.stages ?? [];
  const timeline = job?.timeline ?? [];
  const lastIndex = timeline.length - 1;
  const currentEntry = timeline.at(-1) ?? null;
  const currentStageIndex =
    currentEntry === null ? -1 : stages.findIndex((stage) => stage.name === currentEntry.stage);
  const currentFinal = currentStageIndex >= 0 && stages[currentStageIndex]?.final === true;
  const nextStages =
    currentEntry === null
      ? stages
      : currentStageIndex >= 0
        ? stages.slice(currentStageIndex + 1)
        : [];

  const [stage, setStage] = useState("");
  const [note, setNote] = useState("");
  const [occurredAt, setOccurredAt] = useState(toDateTimeLocal(new Date()));
  const [advanceError, setAdvanceError] = useState<string | null>(null);
  const [advancing, setAdvancing] = useState(false);

  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editStage, setEditStage] = useState("");
  const [editAt, setEditAt] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingIndex, setDeletingIndex] = useState<number | null>(null);

  /** 换岗位（或重新打开弹窗）时重置推进表单、退出编辑 / 删除确认。 */
  useEffect(() => {
    if (job === null) return;
    setAdvanceError(null);
    setAdvancing(false);
    setNote("");
    setOccurredAt(toDateTimeLocal(new Date()));
    setEditingIndex(null);
    setEditError(null);
    setSavingEdit(false);
    setDeletingIndex(null);
    const last = job.timeline.at(-1);
    if (last === undefined) {
      setStage(stages[0]?.name ?? "");
      return;
    }
    const index = stages.findIndex((item) => item.name === last.stage);
    setStage(index >= 0 ? (stages.slice(index + 1)[0]?.name ?? "") : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在打开 / 换岗位时重置，不覆盖进行中的输入。
  }, [job?.id]);

  const submitAdvance = (): void => {
    const at = fromDateTimeLocal(occurredAt);
    if (job === null || stage === "" || at === null) return;
    setAdvancing(true);
    setAdvanceError(null);
    void window.goodjob.jobs
      .advance(job.id, stage, note.trim(), at)
      .then(() => {
        onSaved();
        const index = stages.findIndex((item) => item.name === stage);
        setStage(index >= 0 ? (stages.slice(index + 1)[0]?.name ?? "") : "");
        setNote("");
        setOccurredAt(toDateTimeLocal(new Date()));
      })
      .catch((cause: unknown) => {
        setAdvanceError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setAdvancing(false));
  };

  const startEdit = (index: number, entry: JobTimelineEntry): void => {
    setDeletingIndex(null);
    setEditingIndex(index);
    setEditStage(entry.stage);
    setEditAt(toDateTimeLocal(new Date(entry.at)));
    setEditNote(entry.note);
    setEditError(null);
  };

  const cancelEdit = (): void => {
    setEditingIndex(null);
    setEditError(null);
  };

  const saveEdit = (): void => {
    const at = fromDateTimeLocal(editAt);
    if (job === null || editingIndex === null || editStage === "" || at === null) return;
    if (editStage.trim() === "") return;
    setSavingEdit(true);
    setEditError(null);
    const nextTimeline = job.timeline.map((entry, index) =>
      index === editingIndex
        ? { stage: editStage.trim(), at, note: editNote.trim() }
        : entry,
    );
    void window.goodjob.jobs
      .update(job.id, { timeline: nextTimeline })
      .then(() => {
        setEditingIndex(null);
        onSaved();
      })
      .catch((cause: unknown) => {
        setEditError(cause instanceof Error ? cause.message : String(cause));
      })
      .finally(() => setSavingEdit(false));
  };

  const deleteEntry = (): Promise<void> => {
    if (job === null || deletingIndex === null) {
      return Promise.resolve();
    }
    const nextTimeline = job.timeline.filter((_, index) => index !== deletingIndex);
    return window.goodjob.jobs.update(job.id, { timeline: nextTimeline }).then(() => {
      if (editingIndex !== null) setEditingIndex(null);
      onSaved();
    });
  };

  const deletingEntry = deletingIndex === null ? null : (timeline[deletingIndex] ?? null);
  const editOptions =
    editStage !== "" && !stages.some((item) => item.name === editStage)
      ? [{ name: editStage, final: false }, ...stages]
      : stages;

  return (
    <>
      <Dialog
        open={job !== null}
        onOpenChange={(next) => {
          if (!next) onClose();
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>状态变更记录</DialogTitle>
            <DialogDescription>
              {job === null ? (
                ""
              ) : (
                <>
                  「{job.title}」当前状态：
                  {currentEntry === null ? (
                    "未投递"
                  ) : (
                    <span className="font-medium text-foreground">
                      {currentEntry.stage}
                      {currentFinal ? "（终态）" : ""}
                    </span>
                  )}
                  。可推进新状态，也可修改或删除每条历史记录。
                </>
              )}
            </DialogDescription>
          </DialogHeader>

          {job !== null && (
            <div className="grid max-h-[65vh] gap-4 overflow-y-auto pr-1">
              <section className="grid gap-2 rounded-xl border border-border/60 bg-muted/20 p-3">
                <h3 className="text-xs font-medium text-muted-foreground">推进状态</h3>
                {currentEntry !== null && currentFinal ? (
                  <p className="text-xs text-muted-foreground">
                    已在终态，不再顺流推进；可以修改或删除下面的历史记录。
                  </p>
                ) : currentEntry !== null && currentStageIndex < 0 ? (
                  <p className="text-xs text-muted-foreground">
                    当前阶段不在流水线里；去「流水线」设置里补上后才能继续顺流推进。
                  </p>
                ) : nextStages.length === 0 && stages.length > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    流水线里没有更后面的阶段了；要加阶段去「流水线」设置里维护。
                  </p>
                ) : stages.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    还没有配置流水线阶段，先到列表工具条的「流水线」里添加阶段。
                  </p>
                ) : (
                  <>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="grid gap-1">
                        <Label className="text-xs">推进到</Label>
                        <Select value={stage} onValueChange={setStage}>
                          <SelectTrigger className="w-full">
                            <SelectValue placeholder="选择阶段" />
                          </SelectTrigger>
                          <SelectContent>
                            {nextStages.map((item) => (
                              <SelectItem key={item.name} value={item.name}>
                                {item.name}
                                {item.final ? "（终态）" : ""}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                      <div className="grid gap-1">
                        <Label htmlFor="status-occurred-at" className="text-xs">
                          发生时间
                        </Label>
                        <Input
                          id="status-occurred-at"
                          type="datetime-local"
                          step={60}
                          value={occurredAt}
                          aria-invalid={fromDateTimeLocal(occurredAt) === null}
                          onChange={(event) => setOccurredAt(event.target.value)}
                        />
                      </div>
                    </div>
                    <div className="grid gap-1">
                      <Label htmlFor="status-note" className="text-xs">
                        备注
                      </Label>
                      <Input
                        id="status-note"
                        value={note}
                        placeholder="如：HR 面 / 约了下周三 / 官网投的"
                        onChange={(event) => setNote(event.target.value)}
                      />
                    </div>
                    {advanceError !== null && (
                      <p className="text-xs text-destructive">{advanceError}</p>
                    )}
                    <div className="flex justify-end">
                      <Button
                        size="sm"
                        disabled={advancing || stage === "" || fromDateTimeLocal(occurredAt) === null}
                        onClick={submitAdvance}
                      >
                        {advancing ? "推进中…" : "推进"}
                      </Button>
                    </div>
                  </>
                )}
              </section>

              <section className="grid gap-2">
                <h3 className="text-xs font-medium text-muted-foreground">
                  历史状态（共 {timeline.length} 条）
                </h3>
                {timeline.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    还没有投递记录；在上面的「推进状态」里记录第一次状态。
                  </p>
                ) : (
                  <ol>
                    {timeline.map((entry, index) => {
                      const stageIndex = stages.findIndex((item) => item.name === entry.stage);
                      const final = stages[stageIndex]?.final ?? false;
                      const isCurrent = index === lastIndex;
                      const editing = editingIndex === index;
                      return (
                        <li
                          key={`${entry.at}-${entry.stage}-${index}`}
                          className="relative flex gap-3 pb-4 last:pb-0"
                        >
                          {index < lastIndex && (
                            <span
                              aria-hidden
                              className="absolute top-3 left-[5px] h-[calc(100%-0.5rem)] w-px bg-border"
                            />
                          )}
                          <span
                            className={cn(
                              "relative mt-1.5 size-3 shrink-0 rounded-full ring-4 ring-popover",
                              stageDotClass(stageIndex),
                            )}
                          />
                          {editing ? (
                            <div className="grid min-w-0 flex-1 gap-2 rounded-lg bg-muted/30 p-2.5">
                              <div className="grid grid-cols-2 gap-2">
                                <div className="grid gap-1">
                                  <Label className="text-xs">阶段</Label>
                                  <Select value={editStage} onValueChange={setEditStage}>
                                    <SelectTrigger className="w-full">
                                      <SelectValue placeholder="选择阶段" />
                                    </SelectTrigger>
                                    <SelectContent>
                                      {editOptions.map((item) => (
                                        <SelectItem key={item.name} value={item.name}>
                                          {item.name}
                                          {item.final ? "（终态）" : ""}
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                </div>
                                <div className="grid gap-1">
                                  <Label className="text-xs">发生时间</Label>
                                  <Input
                                    type="datetime-local"
                                    step={60}
                                    value={editAt}
                                    aria-label={`编辑「${entry.stage}」的发生时间`}
                                    aria-invalid={fromDateTimeLocal(editAt) === null}
                                    onChange={(event) => setEditAt(event.target.value)}
                                  />
                                </div>
                              </div>
                              <div className="grid gap-1">
                                <Label className="text-xs">备注</Label>
                                <Input
                                  value={editNote}
                                  aria-label={`编辑「${entry.stage}」的备注`}
                                  placeholder="备注"
                                  onChange={(event) => setEditNote(event.target.value)}
                                />
                              </div>
                              {editError !== null && (
                                <p className="text-xs text-destructive">{editError}</p>
                              )}
                              <div className="flex justify-end gap-1.5">
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  disabled={savingEdit}
                                  onClick={cancelEdit}
                                >
                                  取消
                                </Button>
                                <Button
                                  size="sm"
                                  disabled={
                                    savingEdit ||
                                    editStage === "" ||
                                    fromDateTimeLocal(editAt) === null
                                  }
                                  onClick={saveEdit}
                                >
                                  {savingEdit ? "保存中…" : "保存"}
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <span className="text-sm font-medium">{entry.stage}</span>
                                {final && (
                                  <Badge variant="outline" className="text-[10px] font-normal">
                                    终态
                                  </Badge>
                                )}
                                {isCurrent && (
                                  <Badge variant="secondary" className="text-[10px] font-normal">
                                    当前
                                  </Badge>
                                )}
                                <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                                  {formatTime(entry.at)}
                                </span>
                                <span className="flex shrink-0 items-center">
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    className="text-muted-foreground"
                                    aria-label={`编辑「${entry.stage}」状态`}
                                    title="修改这条状态"
                                    onClick={() => startEdit(index, entry)}
                                  >
                                    <Pencil />
                                  </Button>
                                  <Button
                                    variant="ghost"
                                    size="icon-xs"
                                    className="text-muted-foreground hover:text-destructive"
                                    aria-label={`删除「${entry.stage}」状态`}
                                    title="删除这条状态"
                                    onClick={() => {
                                      setEditingIndex(null);
                                      setDeletingIndex(index);
                                    }}
                                  >
                                    <Trash2 />
                                  </Button>
                                </span>
                              </div>
                              {entry.note !== "" && (
                                <p className="mt-1.5 rounded-lg bg-muted/50 px-2.5 py-1.5 text-xs leading-relaxed break-words whitespace-pre-wrap text-foreground/85">
                                  {entry.note}
                                </p>
                              )}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                )}
              </section>
            </div>
          )}

          <DialogFooter>
            <Button variant="ghost" onClick={onClose}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <DeleteDialog
        open={deletingEntry !== null}
        title={`删除「${deletingEntry?.stage ?? ""}」这条状态记录？`}
        description={
          (deletingEntry?.note ?? "") === ""
            ? `${formatTime(deletingEntry?.at ?? null)} 发生的这条状态将移除。删除后列表展示剩下的最新状态，操作不可撤销。`
            : `备注：「${deletingEntry?.note ?? ""}」。删除后列表展示剩下的最新状态，操作不可撤销。`
        }
        confirmLabel="删除"
        onClose={() => setDeletingIndex(null)}
        onConfirm={deleteEntry}
      />
    </>
  );
}

/** `<input type="datetime-local">` 使用本地时间字符串，不能直接放 ISO。 */
function toDateTimeLocal(date: Date): string {
  const value = Number.isNaN(date.getTime()) ? new Date() : date;
  const pad = (input: number): string => String(input).padStart(2, "0");
  return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}T${pad(value.getHours())}:${pad(value.getMinutes())}`;
}

/** 浏览器按本地时区解释输入值；存库时统一转成 ISO。 */
function fromDateTimeLocal(value: string): string | null {
  if (value === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
