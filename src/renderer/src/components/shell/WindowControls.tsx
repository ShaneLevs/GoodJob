import { useEffect, useState } from "react";

import { Copy, Minus, Square, X } from "lucide-react";

import { cn } from "@/lib/utils";

/**
 * Windows 无边框窗口（`frame: false`）的自绘窗控：最小化 / 最大化·还原 / 关闭。
 *
 * 只在 Windows 挂载：macOS 是原生交通灯（`titleBarStyle: hiddenInset`），
 * Linux 仍是系统边框。三颗按钮都落在顶栏这条 `drag` 区里，所以外层必须 `no-drag`，
 * 否则点上去是拖窗口而不是点按钮。
 *
 * 状态不自己推：双击顶栏拖动区、Win+↑、贴边分屏都会改最大化状态，由 main 推过来。
 */
export function WindowControls() {
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    let alive = true;
    void window.goodjob.windowControls.getState().then((state) => {
      if (alive) setMaximized(state.maximized);
    });
    const unsubscribe = window.goodjob.windowControls.onState((state) => {
      setMaximized(state.maximized);
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  return (
    <div className="no-drag ml-1 flex h-full shrink-0 items-stretch">
      <CaptionButton label="最小化" onClick={() => window.goodjob.windowControls.minimize()}>
        <Minus />
      </CaptionButton>
      <CaptionButton
        label={maximized ? "向下还原" : "最大化"}
        onClick={() => window.goodjob.windowControls.toggleMaximize()}
      >
        {maximized ? <Copy className="-scale-x-100" /> : <Square />}
      </CaptionButton>
      <CaptionButton label="关闭" danger onClick={() => window.goodjob.windowControls.close()}>
        <X />
      </CaptionButton>
    </div>
  );
}

/** 系统标题栏那三个按钮的尺寸与反馈：46px 宽、铺满 48px 顶栏、无圆角。 */
function CaptionButton({
  label,
  danger = false,
  className,
  ...props
}: React.ComponentProps<"button"> & { label: string; danger?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn(
        "flex w-[46px] cursor-default items-center justify-center text-muted-foreground transition-colors outline-none focus-visible:bg-foreground/[0.08] [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
        danger
          ? "hover:bg-[#c42b1c] hover:text-white active:bg-[#b12a1e]"
          : "hover:bg-foreground/[0.07] hover:text-foreground active:bg-foreground/[0.12]",
        className,
      )}
      {...props}
    />
  );
}
