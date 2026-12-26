import { useEffect, useState } from "react";

import type { ConversationKey, TaskPlan } from "@shared/types";

/**
 * 当前对话的 To Do 清单（主 Agent 长任务的工作计划）。
 *
 * 挂载 / 切对话时从 main 拉一次，之后靠 chat:plan 事件增量更新。清单存在对话
 * 文件里（conversations/<key>.json 的 plan 字段），切换 / 重载后原样恢复；
 * 没有清单或已清空时为 null。
 */
export function useTaskPlan(key: ConversationKey | undefined): TaskPlan | null {
  const [plan, setPlan] = useState<TaskPlan | null>(null);

  useEffect(() => {
    setPlan(null);
    if (key === undefined) return;
    let alive = true;

    void window.goodjob.chat
      .plan(key)
      .then((state) => {
        if (alive) setPlan(state.plan);
      })
      .catch(() => {
        // 拉不到就当作没有：写入事件到达时会补上。
      });

    const off = window.goodjob.chat.onPlan((event) => {
      if (event.key !== key) return;
      if (alive) setPlan(event.plan);
    });

    return () => {
      alive = false;
      off();
    };
  }, [key]);

  return plan;
}
