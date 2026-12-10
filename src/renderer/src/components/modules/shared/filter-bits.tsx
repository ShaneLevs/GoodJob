import { Search, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

import { FILTER_ALL, type FilterOption } from "./list-filters";

/**
 * 窄列表的筛选条：一个搜索框 + 若干紧凑下拉。
 * 选中非「全部」时把触发器描边加深，一眼看出当前筛了什么。
 */
export function FilterSelect({
  value,
  options,
  onChange,
  ariaLabel,
  className,
}: {
  value: string;
  options: FilterOption[];
  onChange: (next: string) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        size="sm"
        aria-label={ariaLabel}
        className={cn(
          "h-7 w-auto min-w-0 max-w-44 gap-1 rounded-xl border-border/50 bg-card px-2 text-xs text-muted-foreground data-[size=sm]:h-7 [&_svg]:size-3",
          value !== FILTER_ALL && "border-border text-foreground",
          className,
        )}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-h-72" position="popper" align="start">
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value} className="text-xs">
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function FilterSearch({
  value,
  onChange,
  placeholder,
  className,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  className?: string;
}) {
  return (
    <div className={cn("relative min-w-32 flex-1", className)}>
      <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-7 rounded-xl border-border/50 bg-card pr-7 pl-7 text-xs"
        onChange={(event) => onChange(event.target.value)}
      />
      {value !== "" && (
        <button
          type="button"
          className="absolute top-1/2 right-1 grid size-5 -translate-y-1/2 place-items-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/30"
          aria-label="清空搜索"
          onClick={() => onChange("")}
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  );
}

export function ClearFilters({ onClear }: { onClear: () => void }) {
  return (
    <Button variant="ghost" size="xs" className="shrink-0" onClick={onClear}>
      <X />
      清除筛选
    </Button>
  );
}
