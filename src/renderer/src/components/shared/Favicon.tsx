import { useState } from "react";

import { Globe } from "lucide-react";

import { faviconUrl } from "@/lib/favicon";
import { cn } from "@/lib/utils";

interface FaviconProps {
  /** 链接地址（http(s)）；其他形式不渲染图标。 */
  href: string | null | undefined;
  className?: string;
}

/**
 * 链接前的站点图标，等价于浏览器标签页上的 favicon。
 *
 * 图片由 main 的 `goodjob-favicon://` 伪协议提供：抓不到时那边已经返回默认地球，
 * 这里再留一层 onError 兜底（协议未注册 / 图片损坏时退回 lucide 的 Globe）。
 */
export function Favicon({ href, className }: FaviconProps) {
  const src = faviconUrl(href);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  if (src === null) return null;
  if (failedSrc === src) {
    return (
      <Globe aria-hidden="true" className={cn("size-3.5 shrink-0 text-muted-foreground", className)} />
    );
  }

  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      draggable={false}
      className={cn(
        // 浅底小方块：深色界面下深色图标（如 GitHub）才不会糊进背景，和浏览器标签页一致。
        "size-3.5 shrink-0 rounded-[3px] bg-white object-contain ring-1 ring-black/10",
        className,
      )}
      onError={() => setFailedSrc(src)}
    />
  );
}
