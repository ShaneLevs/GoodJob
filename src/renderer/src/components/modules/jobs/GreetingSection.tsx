import { useCallback, useEffect, useRef, useState } from "react";

import { Check, CircleAlert, Copy, LoaderCircle, Sparkles } from "lucide-react";

import type { Job } from "@shared/types";

import { useRunningTask, useTaskLaunch } from "@/components/shell/use-task-launch";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { formatTime } from "@/lib/format";

import { DetailSection } from "../shared/detail-bits";

/** 与 main 的 `GREETING_MAX_CHARS` 一致：超长只提示，不拦保存。 */
const GREETING_MAX_CHARS = 300;

/**
 * 岗位详情里的「招呼语」区块（P6-E）：生成 → 编辑 → 确认 → 复制。
 *
 * 状态规则（对齐 BossHunter `docs/greeting-review.md`）：
 * - 已确认的正文被锁定：AI 重生成会被任务拒绝，只能手动编辑；
 * - 超长 / 重复开头只显示提醒，不拦保存、不自动改写；
 * - 发送不在这里：确认后的文本由用户复制到平台，发送仍走 browser_submit 的门控。
 *
 * 保存走 CAS（`expectedText` + `expectedConfirmedAt`）：编辑期间 Agent 刚生成了一版，
 * 会提示刷新而不是静默覆盖。
 */
export function GreetingSection({
  job,
  onSaved,
}: {
  job: Job;
  /** 保存 / 生成后让详情重新拉一次数据。 */
  onSaved: () => void;
}) {
  const greeting = job.greeting;
  const [draft, setDraft] = useState(greeting?.text ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const generatingTask = useRunningTask("job-greeting", job.id);
  const generateTask = useTaskLaunch(generatingTask, "招呼语");

  // Agent 生成后岗位会被重新拉下来：正文变了就把编辑框同步过去（除非用户正在打字）。
  const baselineRef = useRef(greeting?.text ?? "");
  useEffect(() => {
    const next = greeting?.text ?? "";
    if (next === baselineRef.current) return;
    baselineRef.current = next;
    setDraft(next);
    setError(null);
  }, [greeting]);

  const locked = greeting !== null && greeting.confirmedAt !== null;
  const dirty = draft.trim() !== (greeting?.text ?? "").trim();

  const save = useCallback(
    async (confirm: boolean): Promise<void> => {
      if (draft.trim() === "") {
        setError("招呼语不能为空。");
        return;
      }
      setSaving(true);
      setError(null);
      try {
        await window.goodjob.jobGreeting.save(job.id, {
          text: draft,
          source: "manual",
          expectedText: greeting?.text ?? "",
          expectedConfirmedAt: greeting?.confirmedAt ?? null,
          confirm,
        });
        setCopied(false);
        onSaved();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setSaving(false);
      }
    },
    [draft, greeting, job.id, onSaved],
  );

  const generate = useCallback((): void => {
    setError(null);
    // 起飞放在启动成功之后：重复启动 / 已确认锁定这类失败不飞，红字回显。
    generateTask.launch(() => window.goodjob.tasks.run("job-greeting", job.id));
    // 后台跑：完成时 tasks 事件会让页面重拉岗位，草稿自动出现。
  }, [generateTask]);

  const copy = useCallback(async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(greeting?.text ?? draft);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("复制失败（系统剪贴板不可用），请手动选中复制。");
    }
  }, [draft, greeting]);

  const length = draft.trim().length;
  const tooLong = length > GREETING_MAX_CHARS;

  return (
    <DetailSection title="招呼语">
      <div className="grid gap-2 rounded-xl bg-muted/40 p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {greeting === null ? (
            <span className="text-xs text-muted-foreground">还没有生成</span>
          ) : locked ? (
            <Badge variant="secondary" className="gap-1 text-[11px]">
              <Check className="size-3" />
              已确认 · {formatTime(greeting.confirmedAt)}
            </Badge>
          ) : (
            <Badge variant="outline" className="text-[11px]">
              草稿（待确认）
            </Badge>
          )}
          {greeting?.source === "ai" && (
            <span className="text-[11px] text-muted-foreground">AI 生成</span>
          )}
          {draft.trim() !== "" && (
            <span
              className={
                tooLong
                  ? "ml-auto text-[11px] tabular-nums text-destructive"
                  : "ml-auto text-[11px] tabular-nums text-muted-foreground"
              }
            >
              {length} 字
            </span>
          )}
        </div>

        <Textarea
          value={draft}
          placeholder="点「生成草稿」让 Agent 按 JD + 简历写一版；也可以自己写。"
          className="min-h-24 resize-none text-sm leading-relaxed"
          aria-label="招呼语正文"
          onChange={(event) => setDraft(event.target.value)}
        />

        {greeting !== null && greeting.styleNotes.length > 0 && (
          <ul className="grid gap-0.5 text-[11px] leading-relaxed text-amber-700 dark:text-amber-400">
            {greeting.styleNotes.map((note) => (
              <li key={note} className="flex items-start gap-1">
                <CircleAlert className="mt-0.5 size-3 shrink-0" />
                <span>{note}</span>
              </li>
            ))}
          </ul>
        )}

        {error !== null && <p className="text-xs text-destructive">{error}</p>}
        {generateTask.error !== null && (
          <p className="text-xs text-destructive" role="alert">
            {generateTask.error}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            ref={generateTask.buttonRef}
            variant="outline"
            size="sm"
            disabled={generateTask.busy || locked}
            aria-busy={generateTask.busy}
            title={locked ? "已人工确认，AI 不会覆盖；要改请直接编辑" : undefined}
            onClick={generate}
          >
            {generateTask.busy ? <LoaderCircle className="animate-spin" /> : <Sparkles />}
            {generateTask.busy ? "生成中…" : greeting === null ? "生成草稿" : "重新生成"}
          </Button>
          {!locked && (
            <Button
              variant="outline"
              size="sm"
              disabled={saving || !dirty || draft.trim() === ""}
              onClick={() => void save(false)}
            >
              保存草稿
            </Button>
          )}
          <Button
            size="sm"
            disabled={saving || (!dirty && locked) || draft.trim() === ""}
            onClick={() => void save(true)}
          >
            {locked ? "保存修改" : "确认这版"}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            disabled={draft.trim() === ""}
            onClick={() => void copy()}
          >
            {copied ? <Check className="text-emerald-600 dark:text-emerald-400" /> : <Copy />}
            {copied ? "已复制" : "复制"}
          </Button>
        </div>

        <p className="text-[11px] leading-relaxed text-muted-foreground">
          确认后文本锁定，AI 重生成不会覆盖；发送不在这里——复制到平台后，提交走
          ego_run 的审批，提交前仍应把内容摘要给你确认。
        </p>
      </div>
    </DetailSection>
  );
}
