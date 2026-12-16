import { useEffect, useState } from "react";

import type { TaskState } from "@shared/types";

/**
 * 订阅后台任务注册表：初次读取 + task:event 实时更新 + 切工作空间重读。
 * 任务按 createdAt 倒序（最新的在前），方便各页面拿某个 (type,target) 的最近状态。
 */
export function useTaskFeed(): TaskState[] {
  const [tasks, setTasks] = useState<TaskState[]>([]);

  useEffect(() => {
    let alive = true;
    const load = (): void => {
      void window.goodjob.tasks
        .list()
        .then((list) => {
          if (alive) setTasks([...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
        })
        .catch(() => undefined);
    };
    load();
    const offEvent = window.goodjob.tasks.onEvent((event) => {
      setTasks((prev) =>
        [event.task, ...prev.filter((task) => task.id !== event.task.id)].sort((a, b) =>
          b.createdAt.localeCompare(a.createdAt),
        ),
      );
    });
    const offWorkspace = window.goodjob.workspace.onChanged(load);
    return () => {
      alive = false;
      offEvent();
      offWorkspace();
    };
  }, []);

  return tasks;
}

export function latestTaskFor(
  tasks: TaskState[],
  type: TaskState["type"],
  target: string,
): TaskState | null {
  return tasks.find((task) => task.type === type && task.target === target) ?? null;
}
