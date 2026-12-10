import { RotateCcw } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/**
 * 重启安装前的确认框（提醒弹窗与「设置 → 关于」共用）。
 *
 * 安装更新必须让进程真正退出——ShipIt 一直在等旧进程消失。而退出会立刻打断正在跑的
 * 对话、子 Agent、浏览器任务和后台评分，不先讲清楚就退，用户只会以为程序崩了。
 */
export function InstallUpdateDialog({
  open,
  version,
  onClose,
}: {
  open: boolean;
  version: string | null;
  onClose: () => void;
}) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {version === null ? "重启并安装更新？" : `重启并安装 v${version}？`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            应用会立即退出并自动重新打开。正在进行的对话、子 Agent、浏览器任务和后台评分都会被中断，已经写入本地的数据不受影响。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => {
              // 应用马上就退出了：不关弹窗，免得退出前闪一下底下的界面。
              event.preventDefault();
              window.goodjob.update.install();
            }}
          >
            <RotateCcw data-icon="inline-start" />
            确定并重启
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
