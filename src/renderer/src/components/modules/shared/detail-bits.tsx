import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

import { Favicon } from "@/components/shared/Favicon";

/**
 * 详情弹层的小件：分组标题 + 字段网格 + 外链。
 * 岗位 / 公司两张表的行都点开同一个样式的详情框，操作按钮统一放在框底。
 */

export function DetailSection({
  title,
  className,
  children,
}: {
  title: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn("grid gap-1.5", className)}>
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

export function DetailGrid({ className, children }: { className?: string; children: ReactNode }) {
  return <dl className={cn("grid grid-cols-2 gap-x-4 gap-y-3", className)}>{children}</dl>;
}

export function DetailItem({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("min-w-0", className)}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 min-w-0 text-base leading-relaxed">{children}</dd>
    </div>
  );
}

/** 官网 / JD 链接：交给系统浏览器（主进程只放行 https，其余按纯文本显示）。 */
export function ExternalLink({ href }: { href: string }) {
  if (!/^https:\/\//i.test(href)) {
    return <span className="block truncate text-muted-foreground">{href}</span>;
  }
  return (
    <button
      type="button"
      className="flex max-w-full items-center gap-1.5 rounded-md text-left underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/30"
      title={href}
      onClick={() => void window.goodjob.app.openExternal(href).catch(() => {})}
    >
      <Favicon href={href} />
      <span className="min-w-0 truncate">{href}</span>
    </button>
  );
}

/** 地图跳转：与 ExternalLink 同一道 https 校验，只用短标签，不把整条 URL 铺在详情里。
 * 传了 onClick 时改走应用内地图弹窗（不再只认 href）。 */
export function MapLink({
  href,
  onClick,
  label = "地图",
}: {
  href?: string | null;
  onClick?: () => void;
  label?: string;
}) {
  const external = href ?? null;
  if (onClick === undefined && (external === null || !/^https:\/\//i.test(external))) return null;
  return (
    <button
      type="button"
      className="inline-flex shrink-0 items-center gap-1 rounded-md text-xs whitespace-nowrap text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/30"
      title={onClick === undefined ? (external ?? undefined) : "在地图中查看位置与通勤路线"}
      onClick={() => {
        if (onClick !== undefined) onClick();
        else if (external !== null) void window.goodjob.app.openExternal(external).catch(() => {});
      }}
    >
      <Favicon href={external ?? "https://uri.amap.com/"} className="size-3" />
      {label}
    </button>
  );
}
