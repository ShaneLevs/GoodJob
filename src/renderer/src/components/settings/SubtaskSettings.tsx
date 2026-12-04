import { useCallback, useEffect, useState } from "react";

import type { SubtaskSettings } from "@shared/types";

import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

import { useAutoSave } from "./use-autosave";

/**
 * 子任务行为（Agent 设置）。
 *
 * 后台派发的子 agent 跑完后会写一条回执：主对话那一轮还在跑时，main 经 steering
 * 把回执插进它的下一步，这不消耗额外一轮；那一轮已经结束时，要不要自动开一轮
 * 由这里的开关决定。关掉之后回执留在收件箱里，用户下次发消息时一并带上，
 * 优点是不打断正在读的回复，缺点是结果要等他回来才被处理。
 */
export function SubtaskSettingsPane() {
  const [settings, setSettings] = useState<SubtaskSettings | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    void window.goodjob.subtasks
      .get()
      .then((next) => {
        if (alive) setSettings(next);
      })
      .catch((cause: unknown) => {
        if (alive) setLoadError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => {
      alive = false;
    };
  }, []);

  const save = useCallback(async (snapshot: SubtaskSettings): Promise<void> => {
    const next = await window.goodjob.subtasks.save(snapshot);
    setSettings(next);
  }, []);
  const { schedule, state, error } = useAutoSave(save);
  if (loadError !== null) {
    return (
      <div className="text-sm text-destructive">读取子任务设置失败：{loadError}</div>
    );
  }
  if (settings === null) {
    return <div className="text-sm text-muted-foreground">正在读取…</div>;
  }

  return (
    <div className="flex flex-col gap-4">
      <section className="flex items-start justify-between gap-4 rounded-xl border p-4">
        <div className="min-w-0">
          <Label className="text-sm font-medium">子任务回执到达后自动续跑</Label>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            GoodJob 可以把活派给子 agent 后继续和你对话。子任务跑完会生成一条回执：
            如果你还在等它回复，回执会插进当前这一轮的下一步，不会额外开一轮；
            如果这一轮已经结束，开启这里就会自动开一轮把结果处理掉。
            关掉后回执留在收件箱里，等你下次发消息时一并带上。
          </p>
        </div>
        <Switch
          checked={settings.autoContinue}
          aria-label="子任务回执到达后自动续跑"
          onCheckedChange={(checked) => {
            const next = { ...settings, autoContinue: checked };
            setSettings(next);
            schedule(next);
          }}
        />
      </section>

      <p className="text-xs text-muted-foreground">
        {state === "saving"
          ? "正在保存…"
          : state === "saved"
            ? "已保存"
            : error !== null
              ? `保存失败：${error}`
              : "改动会自动保存。"}
      </p>
    </div>
  );
}
