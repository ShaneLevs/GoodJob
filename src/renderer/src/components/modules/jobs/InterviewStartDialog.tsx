import { useEffect, useState } from "react";

import { MessageSquareText, Mic, Users } from "lucide-react";

import type { InterviewFormat, InterviewMode, Job } from "@shared/types";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

/**
 * 发起模拟面试：选形式（追问式 / 自由提问）、轮次（仅追问式）、模式（文本 / 语音）
 * 与本次面试侧重点（选填）。
 * 语音模式要先把「设置 → Agent 设置 → 语音模型」的 TTS 与 ASR 都配好；
 * 没配好时给出直达设置的入口，不把按钮置灰（用户得先知道差什么）。
 * 前置校验在弹窗里给引导：无 JD → 去编辑补上（开始按钮禁用）；无定制稿 → 中性提示
 * 以主简历为基准，保留「去生成」但不阻断发起。
 * 真正的发起过模型门（建记录本身不调模型，但进场第一步就是面试官开始提问）。
 */
export function InterviewStartDialog({
  job,
  hasTailored,
  onClose,
  requireModel,
  onOpenJobWorkbench,
  onEditJob,
  onOpenVoiceSettings,
  onStarted,
}: {
  job: Job | null;
  hasTailored: boolean;
  onClose: () => void;
  requireModel: (action: () => void) => void;
  onOpenJobWorkbench: (jobId: string) => void;
  onEditJob: (jobId: string) => void;
  onOpenVoiceSettings: () => void;
  onStarted: (interviewId: string) => void;
}) {
  const [format, setFormat] = useState<InterviewFormat>("followup");
  const [rounds, setRounds] = useState("5");
  const [mode, setMode] = useState<InterviewMode>("text");
  const [focus, setFocus] = useState("");
  const [voiceReady, setVoiceReady] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (job === null) return;
    setFormat("followup");
    setRounds("5");
    setMode("text");
    setFocus("");
    setError(null);
    setBusy(false);
  }, [job]);

  // 语音可用性是全局设置：每次打开都重新读，用户刚去设置里填完 Key 回来就能选。
  useEffect(() => {
    if (job === null) return;
    let alive = true;
    setVoiceReady(null);
    void window.goodjob.voice
      .getSettings()
      .then((settings) => {
        if (alive) setVoiceReady(settings.ready.interview);
      })
      .catch(() => {
        if (alive) setVoiceReady(false);
      });
    return () => {
      alive = false;
    };
  }, [job]);

  const jdMissing = job !== null && job.jd.trim() === "";
  const ready = !jdMissing;

  const start = (): void => {
    if (job === null) return;
    if (mode === "voice" && voiceReady !== true) {
      setError("语音模型还没配置完：在 设置 → Agent 设置 → 语音模型 里填好 TTS 与 ASR 的 API Key。");
      return;
    }
    requireModel(() => {
      setBusy(true);
      setError(null);
      void window.goodjob.interviews
        .create({
          jobId: job.id,
          format,
          mode,
          focus,
          ...(format === "followup" ? { rounds: Number(rounds) } : {}),
        })
        .then((interview) => {
          onClose();
          onStarted(interview.id);
        })
        .catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : String(cause));
          setBusy(false);
        });
    });
  };

  return (
    <Dialog
      open={job !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="flex max-h-[86vh] flex-col gap-4 overflow-hidden sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>模拟面试{job !== null ? ` · ${job.title}` : ""}</DialogTitle>
          <DialogDescription>
            面试官围绕这个岗位的 JD、简历基准与公司资料提问；结束后出总评与改进建议。
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-3 overflow-y-auto pr-1">
          {job !== null && !hasTailored && (
            <div className="flex items-start justify-between gap-3 rounded-lg border border-border/60 bg-muted/40 px-3 py-2.5">
              <p className="text-xs leading-relaxed text-muted-foreground">
                这个岗位还没有定制简历，本次会以主简历为基准。
              </p>
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={() => {
                  onClose();
                  onOpenJobWorkbench(job.id);
                }}
              >
                去生成
              </Button>
            </div>
          )}
          {job !== null && jdMissing && (
            <div className="flex items-start justify-between gap-3 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2.5">
              <p className="text-xs leading-relaxed text-warning">
                这个岗位还没有 JD，面试官提问会没有依据。
              </p>
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={() => onEditJob(job.id)}
              >
                去补 JD
              </Button>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <ModeButton
              selected={mode === "text"}
              icon={<MessageSquareText className="size-4" />}
              title="文本面试"
              hint="打字问答"
              onClick={() => setMode("text")}
            />
            <ModeButton
              selected={mode === "voice"}
              icon={<Mic className="size-4" />}
              title="语音面试"
              hint={
                voiceReady === null
                  ? "检查语音配置…"
                  : voiceReady
                    ? "面试官朗读 · 你说回答"
                    : "语音模型未配置"
              }
              onClick={() => setMode("voice")}
            />
          </div>

          {mode === "voice" && voiceReady === false && (
            <div className="flex items-start justify-between gap-3 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2.5">
              <p className="text-xs leading-relaxed text-warning">
                语音面试需要 TTS（朗读提问）与 ASR（识别回答）两份配置。配好后回来重新发起即可。
              </p>
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={() => {
                  onClose();
                  onOpenVoiceSettings();
                }}
              >
                去设置
              </Button>
            </div>
          )}

          <div className="grid gap-1.5">
            <Label>面试形式</Label>
            <div className="grid grid-cols-2 gap-3">
              <ModeButton
                selected={format === "followup"}
                icon={<Users className="size-4" />}
                title="追问式"
                hint="按设定轮次，每轮主问题 + 追问"
                onClick={() => setFormat("followup")}
              />
              <ModeButton
                selected={format === "free"}
                icon={<MessageSquareText className="size-4" />}
                title="自由提问"
                hint="不设轮次，自主选题、可自然追问"
                onClick={() => setFormat("free")}
              />
            </div>
          </div>

          {format === "followup" ? (
            <div className="grid gap-1.5">
              <Label>轮次</Label>
              <Select value={rounds} onValueChange={setRounds}>
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {["3", "5", "8", "10"].map((value) => (
                    <SelectItem key={value} value={value}>
                      {value} 轮
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                每轮 = 1 个主问题 + 0~2 个追问（追问不计入轮次）；轮次走完自动出总评，也可随时提前结束。
              </p>
            </div>
          ) : (
            <p className="text-xs leading-relaxed text-muted-foreground">
              自由提问不设固定题数与轮次：面试官根据岗位 JD、简历基准与公司信息自主选题，覆盖常见面试问题后收束并出总评；也可随时提前结束。
            </p>
          )}

          <div className="grid gap-1.5">
            <Label htmlFor="interview-focus">本次面试侧重点（选填）</Label>
            <Textarea
              id="interview-focus"
              value={focus}
              onChange={(event) => setFocus(event.target.value)}
              rows={3}
              placeholder="例如：重点考察我在大模型应用项目上的深度，行为面少问一些；也可以写这次想重点练的方向或薄弱项。"
              className="max-h-48 min-h-24 overflow-y-auto"
            />
            <p className="text-xs text-muted-foreground">
              侧重点会随面试记录保存，并在开场与每一轮持续注入；留空则按岗位与简历常规重点出题。
            </p>
          </div>
        </div>

        {error !== null && <p className="text-xs text-destructive">{error}</p>}

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button disabled={!ready || busy} onClick={start}>
            <Users />
            开始面试
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ModeButton({
  selected,
  icon,
  title,
  hint,
  onClick,
}: {
  selected: boolean;
  icon: React.ReactNode;
  title: string;
  hint: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={
        selected
          ? "flex flex-col items-start gap-1 rounded-xl border border-ring bg-muted/60 p-3 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/30"
          : "flex flex-col items-start gap-1 rounded-xl border border-dashed border-border/60 p-3 text-left text-muted-foreground outline-none hover:bg-muted/30 focus-visible:ring-[3px] focus-visible:ring-ring/30"
      }
    >
      {icon}
      <span className={selected ? "text-sm font-medium text-foreground" : "text-sm font-medium"}>
        {title}
      </span>
      <span className="text-xs text-muted-foreground">{hint}</span>
    </button>
  );
}
