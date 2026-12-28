import { useEffect, useRef, useState } from "react";

import {
  Check,
  ClipboardPaste,
  Copy,
  LoaderCircle,
  Share2,
  TriangleAlert,
} from "lucide-react";

import type { ConfigShareSummary, ModelsConfig } from "@shared/types";

import { Button } from "@/components/ui/button";
import { ipcErrorMessage } from "@/lib/utils";

interface ConfigShareSettingsProps {
  onSaved: (models: ModelsConfig) => void;
}

/**
 * 设置 → Agent 设置 → 配置分享。
 *
 * 导出 = 把模型供应商（含 Key）和语音 TTS / ASR（含 Key）压成一串 `GJ1.xxx`；
 * 导入 = 粘贴这串直接落盘，省得别人一项项填。字符串只是简单编码 + 完整性校验，
 * 拿到的人就能直接用里面的 Key，所以这里必须把风险写在最显眼的位置。
 */
export function ConfigShareSettings({ onSaved }: ConfigShareSettingsProps) {
  const [busy, setBusy] = useState<"export" | "import" | null>(null);
  const [exported, setExported] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [importText, setImportText] = useState("");
  const [importError, setImportError] = useState<string | null>(null);
  const [imported, setImported] = useState<ConfigShareSummary | null>(null);
  const copyTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
    };
  }, []);

  const handleExport = async (): Promise<void> => {
    setBusy("export");
    setExportError(null);
    setCopied(false);
    try {
      const next = await window.goodjob.configShare.export();
      setExported(next);
    } catch (cause) {
      setExported(null);
      setExportError(ipcErrorMessage(cause));
    } finally {
      setBusy(null);
    }
  };

  const handleCopy = (): void => {
    if (exported === null) return;
    void navigator.clipboard
      .writeText(exported)
      .then(() => {
        setCopied(true);
        if (copyTimer.current !== null) window.clearTimeout(copyTimer.current);
        copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => undefined);
  };

  const handleImport = async (): Promise<void> => {
    if (importText.trim() === "") {
      setImportError("先把别人给你的配置分享字符串粘贴进来。");
      return;
    }
    setBusy("import");
    setImportError(null);
    setImported(null);
    try {
      const result = await window.goodjob.configShare.import(importText);
      onSaved(result.models);
      setImported(result.summary);
      setImportText("");
    } catch (cause) {
      setImportError(ipcErrorMessage(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6">
      <h1 className="text-lg font-semibold tracking-tight">配置分享</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        把模型供应商和语音模型的配置导出成一串文本发给别人；对方在下面粘贴导入，
        不用再一项项填就能直接对话和语音面试。
      </p>

      <div className="mt-4 flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed">
        <TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
        <span>
          <strong>分享字符串里含明文 API Key</strong>
          （只做简单编码，不是安全保护）。任何拿到这串的人都能直接使用你的模型 /
          语音额度，请只发给信任的人，别贴到公开群、截图或代码仓库。
          怀疑泄露时去对应供应商后台吊销或更换 Key。导入不会覆盖你本地的供应商，
          语音配置则会被替换。
        </span>
      </div>

      <section className="mt-6 flex flex-col gap-3 rounded-lg border p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-medium">导出当前配置</p>
            <p className="mt-1 text-xs text-muted-foreground">
              包含全部模型供应商 / 模型、语音识别与语音合成配置（含 API Key）。
            </p>
          </div>
          <Button
            variant="secondary"
            disabled={busy !== null}
            onClick={() => void handleExport()}
          >
            {busy === "export" ? <LoaderCircle className="animate-spin" /> : <Share2 />}
            生成分享字符串
          </Button>
        </div>

        {exportError !== null && (
          <p className="text-xs text-destructive">{exportError}</p>
        )}

        {exported !== null && (
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                共 {exported.length} 个字符，整串复制给对方即可
              </span>
              <Button variant="outline" size="sm" onClick={handleCopy}>
                {copied ? <Check /> : <Copy />}
                {copied ? "已复制" : "复制"}
              </Button>
            </div>
            <textarea
              readOnly
              value={exported}
              onFocus={(event) => event.currentTarget.select()}
              className="h-24 w-full resize-none break-all rounded-lg border bg-muted/30 p-2 font-mono text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label="配置分享字符串"
            />
          </div>
        )}
      </section>

      <section className="mt-4 flex flex-col gap-3 rounded-lg border p-4">
        <div>
          <p className="text-sm font-medium">导入别人的配置</p>
          <p className="mt-1 text-xs text-muted-foreground">
            把收到的整串粘贴到下面（可以带换行），点导入立即生效。
          </p>
        </div>

        <textarea
          value={importText}
          onChange={(event) => {
            setImportText(event.target.value);
            if (importError !== null) setImportError(null);
          }}
          placeholder="粘贴 GJ1. 开头的配置分享字符串…"
          spellCheck={false}
          className="h-24 w-full resize-none break-all rounded-lg border bg-background p-2 font-mono text-xs leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="粘贴配置分享字符串"
        />

        {importError !== null && (
          <p className="text-xs text-destructive">{importError}</p>
        )}

        {imported !== null && (
          <p className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-400">
            <Check className="mt-0.5 size-3.5 shrink-0" />
            <span>
              已导入：{imported.providers} 个供应商、{imported.models} 个模型
              {imported.voice ? "，并替换了语音配置" : ""}
              {imported.keys > 0 ? `，含 ${imported.keys} 个 API Key` : ""}。
              在本页切到「模型设置 / 语音模型」即可查看。
            </span>
          </p>
        )}

        <div className="flex justify-end">
          <Button
            variant="secondary"
            disabled={busy !== null || importText.trim() === ""}
            onClick={() => void handleImport()}
          >
            {busy === "import" ? <LoaderCircle className="animate-spin" /> : <ClipboardPaste />}
            导入配置
          </Button>
        </div>
      </section>
    </div>
  );
}
