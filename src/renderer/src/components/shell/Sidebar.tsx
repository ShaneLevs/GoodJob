import { Settings } from "lucide-react";

import type { WorkspaceInfo } from "@shared/types";

import { MODULES, type ModuleKey } from "@/config/modules";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { WorkspaceMenu } from "./WorkspaceMenu";

interface SidebarProps {
  activeModule: ModuleKey;
  onSelectModule: (key: ModuleKey) => void;
  workspaces: WorkspaceInfo[];
  busyIds: string[];
  currentWorkspace: WorkspaceInfo | null;
  onOpenSettings: () => void;
  onSwitchWorkspace: (id: string) => Promise<void> | void;
  onCreateWorkspace: (name: string) => Promise<void> | void;
  onRenameWorkspace: (id: string, name: string) => Promise<void> | void;
  onRemoveWorkspace: (id: string, confirmName: string) => Promise<void> | void;
}

export function Sidebar({
  activeModule,
  onSelectModule,
  workspaces,
  busyIds,
  currentWorkspace,
  onOpenSettings,
  onSwitchWorkspace,
  onCreateWorkspace,
  onRenameWorkspace,
  onRemoveWorkspace,
}: SidebarProps) {
  return (
    <aside className="flex h-full w-full select-none flex-col px-3 pb-2 pt-1">
      {/* 模块菜单：品牌位（GoodJob）就是第一项，用 Logo + 字标呈现，
      	点它回到 Agent 首页——一列只出现一次 GoodJob。结构与 shadcn sidebar
      	的 menu-button 一致（rounded-xl / data-active 加底色和 medium），底色按
      	项目约定用 foreground 透明度——--sidebar-accent 在 shell 底色上不可见。 */}
      <nav className="flex flex-col gap-0.5">
        {MODULES.map((item) => {
          const active = item.key === activeModule;
          return (
            <button
              key={item.key}
              type="button"
              aria-current={active ? "page" : undefined}
              data-active={active || undefined}
              className={cn(
                "flex w-full items-center gap-2 rounded-xl text-left whitespace-nowrap transition-colors outline-none",
                "[&_svg]:size-4 [&_svg]:shrink-0 [&>span]:truncate",
                item.brand
                  ? "h-10 px-2 text-[17px] leading-none font-semibold tracking-tight text-foreground"
                  : "h-8 px-2.5 text-sm",
                "focus-visible:ring-[3px] focus-visible:ring-ring/30",
                active
                  ? cn("bg-foreground/[0.07] text-foreground", item.brand ? "font-semibold" : "font-medium")
                  : item.brand
                    ? "hover:bg-foreground/[0.045] active:bg-foreground/[0.045]"
                    : "text-muted-foreground hover:bg-foreground/[0.045] hover:text-foreground active:bg-foreground/[0.045]",
              )}
              onClick={() => onSelectModule(item.key)}
            >
              {item.icon}
              <span>{item.label}</span>
              {item.planned && (
                <span className="ml-auto rounded-md bg-foreground/[0.06] px-1.5 py-0.5 text-[10px] leading-none font-medium tracking-wide text-muted-foreground">
                  {item.planned}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div className="flex-1" />

      {/* 左下角：工作空间菜单占满整行，设置贴在最右。 */}
      <div className="flex items-center gap-1">
        <WorkspaceMenu
          workspaces={workspaces}
          busyIds={busyIds}
          currentId={currentWorkspace?.id ?? null}
          onSwitch={onSwitchWorkspace}
          onCreate={onCreateWorkspace}
          onRename={onRenameWorkspace}
          onRemove={onRemoveWorkspace}
        />

        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0 text-muted-foreground"
          aria-label="设置"
          onClick={onOpenSettings}
        >
          <Settings />
        </Button>
      </div>
    </aside>
  );
}
