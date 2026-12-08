import type { ReactNode } from "react";

import { SlidersHorizontal, Users } from "lucide-react";

import beeUrl from "@/assets/bee.svg";

/**
 * 左栏模块菜单的 key：`agent` 是唯一对话入口（简历 / 岗位 / 公司都在右栏面板里），
 * `jobSearch` 是工作区级求职偏好，`interview` 是模拟面试。
 */
export type ModuleKey = "agent" | "jobSearch" | "interview";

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
  { key: "jobSearch", label: "求职偏好", icon: <SlidersHorizontal /> },
  { key: "interview", label: "模拟面试", icon: <Users /> },
];

export const MODULE_BY_KEY: Record<ModuleKey, ModuleMeta> = Object.fromEntries(
  MODULES.map((module) => [module.key, module]),
) as Record<ModuleKey, ModuleMeta>;
