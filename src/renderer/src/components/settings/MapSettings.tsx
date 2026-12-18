import { useEffect, useState } from "react";

import { CircleAlert, CircleCheck, ExternalLink, KeyRound, LoaderCircle } from "lucide-react";

import type { MapSettings as MapSettingsState } from "@shared/types";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn, ipcErrorMessage } from "@/lib/utils";

const AMAP_CONSOLE = "https://console.amap.com/dev/key/app";

/**
 * 设置 → 基础设置 → 地图与通勤。
 *
 * 只维护机器级的高德 Web 服务 Key（`~/.goodjob/map.json`，safeStorage 密文）。
 * 居住地与常用交通方式在岗位地图弹窗里设置，跟着工作空间走。
 */
export function MapSettings() {
  const [settings, setSettings] = useState<MapSettingsState | null>(null);
  const [keyDraft, setKeyDraft] = useState("");
  const [busy, setBusy] = useState<"save" | "clear" | "test" | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; message: string } | null>(null);

  useEffect(() => {
    let alive = true;
    void window.goodjob.map
      .getSettings()
      .then((next) => {
        if (alive) setSettings(next);
      })
      .catch((cause: unknown) => {
        if (alive) setLoadError(ipcErrorMessage(cause));
      });
    return () => {
      alive = false;
    };
  }, []);

  const save = async (): Promise<void> => {
    const value = keyDraft.trim();
    if (value === "") {
      setNotice({ tone: "error", message: "请先粘贴高德 Web 服务 Key。" });
      return;
    }
    setBusy("save");
    setNotice(null);
    try {
      const next = await window.goodjob.map.saveSettings({ apiKey: value });
      setSettings(next);
      setKeyDraft("");
      setNotice({ tone: "ok", message: "Key 已保存并用系统钥匙串加密。" });
    } catch (cause) {
      setNotice({ tone: "error", message: ipcErrorMessage(cause) });
    } finally {
      setBusy(null);
    }
  };

  const clear = async (): Promise<void> => {
    setBusy("clear");
    setNotice(null);
    try {
      const next = await window.goodjob.map.saveSettings({ apiKey: null });
      setSettings(next);
      setKeyDraft("");
      setNotice({ tone: "ok", message: "已清除保存的 Key，地图弹窗会改为引导配置。" });
    } catch (cause) {
      setNotice({ tone: "error", message: ipcErrorMessage(cause) });
    } finally {
      setBusy(null);
    }
  };

  const test = async (): Promise<void> => {
    setBusy("test");
    setNotice(null);
    try {
      const result = await window.goodjob.map.test();
      setNotice({ tone: result.ok ? "ok" : "error", message: result.message });
    } catch (cause) {
      setNotice({ tone: "error", message: ipcErrorMessage(cause) });
    } finally {
      setBusy(null);
    }
  };

  if (loadError !== null) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <h1 className="text-lg font-semibold tracking-tight">地图与通勤</h1>
        <div className="mt-6 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
          <span>{loadError}</span>
        </div>
      </div>
    );
  }
  if (settings === null) {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto p-6">
        <h1 className="text-lg font-semibold tracking-tight">地图与通勤</h1>
        <p className="mt-1 text-sm text-muted-foreground">正在读取地图配置…</p>
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-lg font-semibold tracking-tight">地图与通勤</h1>
        <Badge variant={settings.hasApiKey ? "secondary" : "outline"} className="gap-1">
          {settings.hasApiKey ? (
            <>
              <CircleCheck className="size-3.5" />
              已配置 Key
            </>
          ) : (
            "未配置 Key"
          )}
        </Badge>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        岗位详情里的地图弹窗用它查看公司位置、保存居住地并计算通勤路线。地址转坐标和
        公交 / 骑行 / 驾车路线由高德 Web 服务提供；没有 Key 时仍可在浏览器里打开地图。
      </p>

      <div className="mt-6 grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-sm font-medium">
            <KeyRound className="size-4 text-muted-foreground" />
            高德 Web 服务 Key
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="gap-1 text-muted-foreground"
            onClick={() => void window.goodjob.app.openExternal(AMAP_CONSOLE).catch(() => {})}
          >
            打开高德控制台
            <ExternalLink className="size-3.5" />
          </Button>
        </div>

        <div className="rounded-xl border">
          <div className="grid gap-3 p-4">
            <div className="grid gap-1.5">
              <Label htmlFor="map-amap-key">API Key</Label>
              <div className="flex min-w-0 items-center gap-2">
                <Input
                  id="map-amap-key"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  className="min-w-0 flex-1"
                  value={keyDraft}
                  placeholder={settings.hasApiKey ? "已保存，留空保持不变" : "粘贴高德 Web服务 Key"}
                  onChange={(event) => setKeyDraft(event.target.value)}
                />
                <Button
                  type="button"
                  disabled={busy !== null || keyDraft.trim() === ""}
                  onClick={() => void save()}
                >
                  {busy === "save" && <LoaderCircle className="animate-spin" />}
                  保存
                </Button>
                {settings.hasApiKey && (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy !== null}
                    onClick={() => void clear()}
                  >
                    清除
                  </Button>
                )}
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground">
                Key 只保存在这台电脑上（系统钥匙串加密），只在主进程里调用地理编码与路径规划，
                不回渲染层、不进日志。留空表示保持已保存的 Key。
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy !== null || !settings.hasApiKey}
                onClick={() => void test()}
              >
                {busy === "test" && <LoaderCircle className="animate-spin" />}
                测试 Key
              </Button>
              <span className="text-[11px] text-muted-foreground">
                测试会用已保存的 Key 试一次地理编码。
              </span>
            </div>
            {notice !== null && (
              <p
                className={cn(
                  "break-words text-[11px] leading-relaxed",
                  notice.tone === "ok" ? "text-muted-foreground" : "text-destructive",
                )}
                role={notice.tone === "error" ? "alert" : undefined}
              >
                {notice.message}
              </p>
            )}
          </div>
        </div>

        <div className="rounded-xl bg-muted/40 px-3 py-2.5 text-[11px] leading-relaxed text-muted-foreground">
          <p className="font-medium text-foreground">怎么申请 Key</p>
          <ol className="mt-1 list-decimal space-y-0.5 pl-4">
            <li>打开高德开放平台控制台，注册 / 登录后进入「应用管理」。</li>
            <li>创建新应用 → 添加 Key → 服务平台选「Web服务」（不是 Web端 JS API）。</li>
            <li>把生成的 Key 粘贴到上面并保存，再点「测试 Key」。</li>
          </ol>
          <p className="mt-1.5">
            高德新用户有一定的免费额度，普通个人使用通常无需付费；额度用完后或商业用途时
            以高德控制台的规则为准。地图底图使用高德瓦片，需要联网。
          </p>
        </div>
      </div>
    </div>
  );
}
