import { useEffect, useMemo, useState } from "react";

import { Check, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export interface PickerOption {
  id: string;
  label: string;
  /** 第二行说明（例如公司 / 薪资 / 地点）。 */
  description?: string;
  /** 额外参与搜索的文字；不传时默认搜索 label + description。 */
  searchText?: string;
  disabled?: boolean;
}

/**
 * 通用选择弹窗：用于长列表（岗位、公司等）的单选，
 * 支持关键字过滤、当前项高亮与滚动；列表项过多时不再用下拉菜单撑爆页面。
 */
export function PickerDialog({
  open,
  onOpenChange,
  title,
  description,
  searchPlaceholder = "输入关键字搜索…",
  emptyText = "没有匹配的项目",
  options,
  selectedId = null,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  options: readonly PickerOption[];
  selectedId?: string | null;
  onSelect: (id: string) => void;
}) {
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (open) setQuery("");
  }, [open]);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (keyword === "") return options;
    return options.filter((option) => {
      const haystack = `${option.label} ${option.description ?? ""} ${option.searchText ?? ""}`.toLowerCase();
      return haystack.includes(keyword);
    });
  }, [options, query]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="min-w-0 overflow-hidden sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description !== undefined && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>

        <div className="grid min-w-0 gap-2">
          <div className="relative min-w-0">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              autoFocus
              value={query}
              className="pl-8"
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>

          <div className="max-h-[50vh] min-h-0 overflow-y-auto rounded-xl border border-border/60 bg-muted/15 p-1">
            {filtered.length === 0 ? (
              <div className="grid place-items-center px-3 py-10 text-center text-xs text-muted-foreground">
                {emptyText}
              </div>
            ) : (
              <div className="grid gap-0.5">
                {filtered.map((option) => {
                  const selected = option.id === selectedId;
                  return (
                    <Button
                      key={option.id}
                      type="button"
                      variant="ghost"
                      disabled={option.disabled === true}
                      data-picker-option={option.id}
                      aria-current={selected ? "true" : undefined}
                      className={cn(
                        "h-auto min-w-0 justify-between gap-2 rounded-lg px-2.5 py-2 text-left font-normal whitespace-normal",
                        selected && "bg-foreground/[0.08] hover:bg-foreground/[0.1]",
                      )}
                      onClick={() => {
                        onSelect(option.id);
                        onOpenChange(false);
                      }}
                    >
                      <span className="grid min-w-0 flex-1 gap-0.5">
                        <span className="min-w-0 truncate text-sm font-medium">{option.label}</span>
                        {option.description !== undefined && option.description !== "" && (
                          <span className="min-w-0 truncate text-[11px] font-normal text-muted-foreground">
                            {option.description}
                          </span>
                        )}
                      </span>
                      {selected && <Check className="size-4 shrink-0 text-primary" />}
                    </Button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
