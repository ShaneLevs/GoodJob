import { createContext, useContext, type ComponentProps, type ReactNode } from "react";

import { defaultComponents } from "streamdown";

import {
  parseRecordLinkHref,
  RECORD_KIND_LABELS,
  type RecordLinkTarget,
} from "@/lib/record-id";
import { openExternalLink } from "@/lib/open-external";
import { cn } from "@/lib/utils";

import { Favicon } from "@/components/shared/Favicon";

export type RecordNavigate = (target: RecordLinkTarget) => void;

/** App 在根节点提供跳转实现；没有提供时（例如独立渲染）记录链接退化为普通文本。 */
export const RecordNavigationContext = createContext<RecordNavigate | null>(null);

const MarkdownLink = defaultComponents.a;

function RecordLink({
  target,
  children,
}: {
  target: RecordLinkTarget;
  children: ReactNode;
}) {
  const navigate = useContext(RecordNavigationContext);
  if (navigate === null) return <span>{children}</span>;
  const label = RECORD_KIND_LABELS[target.kind];
  return (
    <button
      type="button"
      data-slot="record-link"
      data-record-kind={target.kind}
      data-record-id={target.id}
      title={`打开${label}：${target.id}`}
      className={cn(
        "inline cursor-pointer rounded-sm font-medium text-primary underline underline-offset-2",
        "outline-none transition-opacity hover:opacity-80",
        "focus-visible:ring-[3px] focus-visible:ring-ring/30",
      )}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        navigate(target);
      }}
    >
      {children}
    </button>
  );
}

type AnchorProps = ComponentProps<typeof MarkdownLink>;

/**
 * 对话 Markdown 的链接渲染：
 * - 内部记录链接（`#goodjob-record/<kind>/<id>`）渲染成可点击的记录跳转；
 * - 其余网页链接仍交给系统浏览器打开，并补站点图标。
 */
export function MarkdownAnchor({ href, children, ...rest }: AnchorProps) {
  const record = parseRecordLinkHref(href);
  if (record !== null) {
    return <RecordLink target={record}>{children}</RecordLink>;
  }
  return (
    <MarkdownLink
      {...rest}
      href={href}
      onClick={(event) => {
        event.preventDefault();
        openExternalLink(href);
      }}
    >
      <Favicon href={href} className="mr-1 inline-block size-3.5 align-[-2px]" />
      {children}
    </MarkdownLink>
  );
}
