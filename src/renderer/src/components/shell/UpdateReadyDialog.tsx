import { useEffect, useRef, useState } from "react";

import { LoaderCircle, RotateCcw } from "lucide-react";

import type { UpdateState } from "@shared/types";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * 「更新已下载」提醒：自动下载完成后弹一次，让用户直接重启安装。
 *
 * 托盘模式下关窗只是隐藏，不会退出应用，因此不能只靠「关于」页的入口——
 * 下载完不提醒，用户会一直以为还在旧版本上。
 */
export function UpdateReadyDialog() {
  const [state, setState] = useState<UpdateState | null>(null);
  const [open, setOpen] = useState(false);
  const [installing, setInstalling] = useState(false);
  /** 同一个版本只提醒一次；中途点「稍后」关掉后不再反复弹。 */
  const prompted = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    void window.goodjob.update.getState().then((next) => {
      if (alive) setState(next);
    });
    const unsubscribe = window.goodjob.update.onState(setState);
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (state === null || state.phase !== "downloaded") {
      setInstalling(false);
      return;
    }
    const version = state.latestVersion ?? state.currentVersion;
    if (prompted.current === version) return;
    prompted.current = version;
    setInstalling(false);
    setOpen(true);
  }, [state]);

  const install = (): void => {
    setInstalling(true);
    window.goodjob.update.install();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setOpen(false);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>更新已下载</DialogTitle>
          <DialogDescription>
            {state?.latestVersion !== null && state?.latestVersion !== undefined
              ? `v${state.latestVersion} 已准备好，重启应用即可完成安装。`
              : "新版本已准备好，重启应用即可完成安装。"}
          </DialogDescription>
        </DialogHeader>
        <p className="text-xs leading-relaxed text-muted-foreground">
          重启前请保存正在进行的操作。应用会退出并自动重新打开。
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>
            稍后
          </Button>
          <Button disabled={installing} onClick={install}>
            {installing ? (
              <LoaderCircle className="animate-spin" data-icon="inline-start" />
            ) : (
              <RotateCcw data-icon="inline-start" />
            )}
            重启并安装
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
