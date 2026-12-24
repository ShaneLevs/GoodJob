import type { ReactNode } from "react";

import { BookOpen, ChartBar, LibraryBig, ListTodo, SlidersHorizontal, Users } from "lucide-react";

import beeUrl from "@/assets/bee.svg";

/**
 * 左栏模块菜单的 key：`agent` 是唯一对话入口（简历 / 岗位 / 公司都在右栏面板里），
 * `jobSearch` 是工作空间级求职偏好，`interview` 是模拟面试，`corpus` 是工作空间级
 * 面试语料库，`memory` 是工作空间级记忆与每日工作日志，`stats` 是工作空间级
 * 求职面板（和求职偏好 / 记忆同级，不占右栏页签）。
 */
export type ModuleKey = "agent" | "todo" | "jobSearch" | "interview" | "corpus" | "memory" | "stats";

export interface ModuleMeta {
  key: ModuleKey;
  label: string;
  icon: ReactNode;
  /** 品牌位：左栏第一行，用 Logo + 字标渲染（点它回到 Agent 首页）。 */
  brand?: boolean;
  /** 以后才有的模块在占位页里说明。 */
  planned?: string;
}

export const MODULES: ModuleMeta[] = [
  {
    key: "agent",
    label: "GoodJob",
    icon: <img src={beeUrl} alt="" draggable={false} className="size-6 shrink-0" />,
    brand: true,
  },
  { key: "todo", label: "待办", icon: <ListTodo /> },
  { key: "jobSearch", label: "求职偏好", icon: <SlidersHorizontal /> },
  { key: "interview", label: "模拟面试", icon: <Users /> },
  { key: "corpus", label: "面试语料库", icon: <LibraryBig /> },
  { key: "memory", label: "记忆", icon: <BookOpen /> },
  { key: "stats", label: "求职面板", icon: <ChartBar /> },
];

export const MODULE_BY_KEY: Record<ModuleKey, ModuleMeta> = Object.fromEntries(
  MODULES.map((module) => [module.key, module]),
) as Record<ModuleKey, ModuleMeta>;
