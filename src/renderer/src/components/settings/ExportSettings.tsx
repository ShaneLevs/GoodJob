import { useCallback, useEffect, useState } from "react";

import { FolderPlus, FolderX, Loader2, Star, Trash2 } from "lucide-react";

import type { ExportSettings as ExportSettingsValue } from "@shared/types";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * 设置 → Agent 设置 → 导出位置。
 *
 * Agent 导出的写权限模型：**先授权目录，再允许写入**。这里只管理授权索引
 * （`~/.goodjob/exports.json`）；删除不会动磁盘上的文件，Agent 也无法自己
 * 添加目录——只能由用户点「添加文件夹」走系统对话框。
 */
export function ExportSettings() {
  const [settings, setSettings] = useState<ExportSettingsValue | null>(null);
  const [busy, setBusy] = useState<"add" | string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    void window.goodjob.exports
      .folders()
      .then((next) => {
        setSettings(next);
        setError(null);
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : String(cause));
      });
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const run = useCallback(
    async (key: string, action: () => Promise<ExportSettingsValue | null>) => {
      setBusy(key);
      setError(null);
      try {
        const next = await action();
        if (next !== null) setSettings(next);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  const folders = settings?.folders ?? [];
  const defaultKey = settings?.defaultKey ?? folders[0]?.key ?? null;

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6">
      <h1 className="text-lg font-semibold tracking-tight">导出位置</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Agent 只能把文件写进下面这些文件夹。目录由你用系统对话框授权；它无法自己挑选路径，
        也不能写到授权范围之外。删除授权不会删掉已经导出的文件。
      </p>

      <div className="mt-6 flex items-center justify-between">
        <div>
          <p className="text-sm font-medium">已授权的文件夹</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {folders.length === 0
              ? "还没有授权任何目录，Agent 现在无法导出文件。"
              : `共 ${folders.length} 个；导出时默认用标着「默认」的那个。`}
          </p>
        </div>
        <Button
          variant="secondary"
          disabled={busy !== null}
          onClick={() => void run("add", () => window.goodjob.exports.addFolder())}
        >
          {busy === "add" ? <Loader2 className="animate-spin" /> : <FolderPlus />}
          添加文件夹
        </Button>
      </div>

      {folders.length === 0 ? (
        <div className="mt-4 flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed px-6 py-10 text-center">
          <FolderX className="size-6 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">
            添加一个文件夹后，就可以在对话里让 Agent 导出 PDF / Word / Excel / CSV 了。
          </p>
        </div>
      ) : (
        <ul className="mt-4 divide-y rounded-xl border">
          {folders.map((folder) => {
            const isDefault = folder.key === defaultKey;
            return (
              <li key={folder.key} className="flex items-center gap-3 p-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <p className="truncate text-sm font-medium">{folder.label}</p>
                    {isDefault && <Badge variant="secondary">默认</Badge>}
                  </div>
                  <p className="mt-1 truncate text-xs text-muted-foreground" title={folder.path}>
                    {folder.path}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className={cn("shrink-0", isDefault && "text-muted-foreground")}
                  disabled={isDefault || busy !== null}
                  onClick={() =>
                    void run(folder.key, () =>
                      window.goodjob.exports.setDefaultFolder(folder.key),
                    )
                  }
                >
                  <Star className={cn(!isDefault && "text-muted-foreground")} />
                  设为默认
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`移除 ${folder.label}`}
                  disabled={busy !== null}
                  onClick={() =>
                    void run(folder.key, () => window.goodjob.exports.removeFolder(folder.key))
                  }
                >
                  {busy === folder.key ? <Loader2 className="animate-spin" /> : <Trash2 />}
                </Button>
              </li>
            );
          })}
        </ul>
      )}

      {error !== null && <p className="mt-3 text-xs text-destructive">操作失败：{error}</p>}

      <div className="mt-8 rounded-xl border bg-muted/30 p-4 text-xs text-muted-foreground">
        <p className="font-medium text-foreground">支持的格式</p>
        <p className="mt-1">
          PDF（Markdown 排版）、Word（.docx）、Excel（.xlsx）、CSV、Markdown、JSON。
          Agent 可以用现有数据导出（主简历 / 定制简历 / 岗位表 / 公司表），也可以按你给的内容导出。
        </p>
        <p className="mt-2">
          每次导出都会弹一次审批；同名文件不会覆盖，会自动加「(2)」。
        </p>
      </div>
    </div>
  );
}
