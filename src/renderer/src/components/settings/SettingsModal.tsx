import { useEffect, useState } from "react";

import {
  Archive,
  ArrowLeft,
  AudioLines,
  ChartBar,
  Ear,
  FileText,
  FolderOutput,
  Globe,
  Info,
  ListChecks,
  Mail,
  MapPin,
  Palette,
  Plug,
  ScrollText,
  Share2,
  Sparkles,
} from "lucide-react";

import type {
  AppearanceSettings,
  MarkdownSettings,
  ModelsConfig,
  UpdateState,
} from "@shared/types";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

import { AboutSettings } from "./AboutSettings";
import { AppearanceSettings as AppearanceSettingsPane } from "./AppearanceSettings";
import { BrowserAgentSettings } from "./BrowserAgentSettings";
import { ConfigShareSettings } from "./ConfigShareSettings";
import { ConversationArchiveSettings } from "./ConversationArchiveSettings";
import { ExportSettings } from "./ExportSettings";
import { LiveAssistSettings } from "./LiveAssistSettings";
import { LogSettings } from "./LogSettings";
import { MapSettings } from "./MapSettings";
import { MarkdownSettings as ResumeThemeSettingsPane } from "./MarkdownSettings";
import { ModelsSettings } from "./ModelsSettings";
import { NotifySettings } from "./NotifySettings";
import { SkillSettings } from "./SkillSettings";
import { UsageSettings } from "./UsageSettings";
import { VoiceSettings } from "./VoiceSettings";

export type SettingsSection =
  | "appearance"
  | "resumeTheme"
  | "map"
  | "archive"
  | "models"
  | "voice"
  | "configShare"
  | "liveAssist"
  | "skills"
  | "browser"
  | "exports"
  | "notify"
  | "usage"
  | "logs"
  | "about";

/**
 * 设置分两组，全局通用（所有工作空间共用一份配置）：
 * - 基础设置：只关乎这台机器上的界面本身。
 * - Agent 设置：决定 Agent 用什么模型、能做什么。
 */
const NAV_GROUPS: {
  label: string;
  items: { key: SettingsSection; label: string; icon: React.ReactNode }[];
}[] = [
  {
    label: "基础设置",
    items: [
      { key: "appearance", label: "外观", icon: <Palette /> },
      { key: "resumeTheme", label: "简历主题", icon: <FileText /> },
      { key: "map", label: "地图与通勤", icon: <MapPin /> },
      { key: "archive", label: "归档记录", icon: <Archive /> },
      { key: "about", label: "关于", icon: <Info /> },
    ],
  },
  {
    label: "Agent 设置",
    items: [
      { key: "models", label: "模型设置", icon: <Plug /> },
      { key: "usage", label: "用量统计", icon: <ChartBar /> },
      { key: "voice", label: "语音模型", icon: <AudioLines /> },
      { key: "configShare", label: "配置分享", icon: <Share2 /> },
      { key: "liveAssist", label: "提词器", icon: <Ear /> },
      { key: "skills", label: "Skill 管理", icon: <Sparkles /> },
      { key: "browser", label: "浏览器", icon: <Globe /> },
      { key: "exports", label: "导出位置", icon: <FolderOutput /> },
      { key: "notify", label: "邮箱配置", icon: <Mail /> },
      { key: "logs", label: "运行日志", icon: <ScrollText /> },
    ],
  },
];

interface SettingsModalProps {
  open: boolean;
  models: ModelsConfig | null;
  appearance: AppearanceSettings;
  markdown: MarkdownSettings;
  /** 打开时落在哪一页：从对话区的模型菜单跳进来时直接看模型。 */
  initialSection?: SettingsSection;
  /** 新手引导已完成的步数 / 总步数：未全部完成时在导航第一个位置显示入口。 */
  onboardingCount: number;
  onboardingTotal: number;
  /** 点「新手引导 n/总步数」：关闭设置并打开引导（从第一个未完成的步骤继续）。 */
  onStartOnboarding: () => void;
  onClose: () => void;
  onSaved: (models: ModelsConfig) => void;
  onAppearanceChange: (patch: Partial<AppearanceSettings>) => void;
  onMarkdownChange: (patch: Partial<MarkdownSettings>) => void;
}

/**
 * 设置：左侧分区导航 + 右侧内容，铺满整个弹窗（无标题栏、无页脚）。
 * 「返回工作空间」就是关闭，和以前的抽屉手感一致。
 */
export function SettingsModal({
  open,
  models,
  appearance,
  markdown,
  initialSection = "appearance",
  onboardingCount,
  onboardingTotal,
  onStartOnboarding,
  onClose,
  onSaved,
  onAppearanceChange,
  onMarkdownChange,
}: SettingsModalProps) {
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [update, setUpdate] = useState<UpdateState | null>(null);

  // 每次打开都回到调用方指定的分区：入口不同，落点也不同。
  useEffect(() => {
    if (open) setSection(initialSection);
  }, [open, initialSection]);

  // 导航上的小圆点：后台查到新版本时，即使没打开「关于」也能看见。
  useEffect(() => {
    void window.goodjob.update.getState().then(setUpdate);
    return window.goodjob.update.onState(setUpdate);
  }, []);

  const updateWaiting =
    update !== null &&
    (update.phase === "available" ||
      update.phase === "downloading" ||
      update.phase === "downloaded");

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent
        showCloseButton={false}
        className="gap-0 overflow-hidden p-0 sm:max-w-5xl"
        aria-describedby={undefined}
      >
        <DialogTitle className="sr-only">设置</DialogTitle>

        <div className="flex h-[min(86vh,720px)] min-h-[440px]">
          <nav className="flex w-52 shrink-0 flex-col gap-3 overflow-y-auto border-r bg-muted/40 p-2">
            <Button variant="ghost" className="justify-start gap-2" onClick={onClose}>
              <ArrowLeft />
              返回工作空间
            </Button>

            {/*
              导航第一个位置的快捷入口（不是设置分区）：点击会先关掉设置再打开引导。
              进度只看真实配置，全部完成后隐藏；默认选中的分区仍是「外观」。
            */}
            {onboardingCount < onboardingTotal && (
              <Button
                variant="ghost"
                className="justify-start gap-2 font-normal text-muted-foreground"
                onClick={onStartOnboarding}
              >
                <ListChecks />
                新手引导 {onboardingCount}/{onboardingTotal}
              </Button>
            )}

            {NAV_GROUPS.map((group) => (
              <div key={group.label} className="flex flex-col gap-0.5">
                <p className="px-2 pb-1 text-xs text-muted-foreground">{group.label}</p>
                {group.items.map((item) => (
                  <Button
                    key={item.key}
                    variant="ghost"
                    className={cn(
                      "justify-start gap-2 font-normal text-muted-foreground",
                      section === item.key && "bg-accent font-medium text-accent-foreground",
                    )}
                    onClick={() => setSection(item.key)}
                  >
                    {item.icon}
                    {item.label}
                    {item.key === "about" && updateWaiting && (
                      <span
                        className="ml-auto size-1.5 rounded-full bg-primary"
                        aria-label="有新版本"
                      />
                    )}
                  </Button>
                ))}
              </div>
            ))}
          </nav>

          <div className="flex min-w-0 flex-1 flex-col">
            {section === "appearance" ? (
              <AppearanceSettingsPane appearance={appearance} onChange={onAppearanceChange} />
            ) : section === "resumeTheme" ? (
              <ResumeThemeSettingsPane settings={markdown} onChange={onMarkdownChange} />
            ) : section === "map" ? (
              <MapSettings />
            ) : section === "archive" ? (
              <ConversationArchiveSettings />
            ) : section === "about" ? (
              <AboutSettings />
            ) : section === "notify" ? (
              <NotifySettings />
            ) : section === "usage" ? (
              <UsageSettings />
            ) : section === "logs" ? (
              <LogSettings />
            ) : section === "browser" ? (
              <BrowserAgentSettings />
            ) : section === "exports" ? (
              <ExportSettings />
            ) : section === "voice" ? (
              <VoiceSettings />
            ) : section === "configShare" ? (
              <ConfigShareSettings onSaved={onSaved} />
            ) : section === "liveAssist" ? (
              <LiveAssistSettings />
            ) : section === "skills" ? (
              <SkillSettings />
            ) : models === null ? (
              <div className="p-8 text-sm text-muted-foreground">正在读取模型…</div>
            ) : (
              <ModelsSettings models={models} onSaved={onSaved} />
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
