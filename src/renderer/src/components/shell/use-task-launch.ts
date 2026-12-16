import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import type { TaskState, TaskType } from "@shared/types";

import { flyToTasks } from "./task-flight";

/**
 * 订阅后台任务注册表，判断某个 (type, target) 是否正在运行。
 *
 * 只给「发起任务」的按钮用：任务事件回来之前按钮靠 `useTaskLaunch` 里的本地
 * `starting` 顶住，事件到了之后再交还给注册表，两段状态不重叠也不留空窗。
 */
export function useRunningTask(type: TaskType, target: string | null): boolean {
  const [tasks, setTasks] = useState<TaskState[]>([]);

  useEffect(() => {
    let alive = true;
    const load = (): void => {
      void window.goodjob.tasks.list().then((list) => {
        if (alive) setTasks(list);
      });
    };
    load();
    const offEvent = window.goodjob.tasks.onEvent((event) => {
      setTasks((prev) => [event.task, ...prev.filter((task) => task.id !== event.task.id)]);
    });
    // 切工作空间后任务注册表清空重来：跟着重读，别把旧空间的「运行中」带过来。
    const offWorkspace = window.goodjob.workspace.onChanged(load);
    return () => {
      alive = false;
      offEvent();
      offWorkspace();
    };
  }, []);

  return (
    target !== null &&
    tasks.some((task) => task.type === type && task.target === target && task.status === "running")
  );
}

export interface TaskLaunch {
  /** 挂在发起按钮上：起飞幽灵从它出发。 */
  buttonRef: RefObject<HTMLButtonElement | null>;
  /** 进行中或刚点下去还没收到任务事件：按钮用它禁用并转圈。 */
  busy: boolean;
  /** 发起失败的原因（成功时清空）。 */
  error: string | null;
  clearError: () => void;
  /** 启动成功才让幽灵飞向顶栏「任务」角标；失败只回显错误，不飞。 */
  launch: (start: () => Promise<unknown>) => void;
}

/**
 * 发起后台任务按钮的统一反馈（对齐岗位详情的「简历评估」）：
 * 点下去立刻禁用防连点 → 启动成功后幽灵飞向顶栏「任务」角标 → 失败红字回显。
 *
 * `running` 来自任务注册表，`busy = running || starting` 覆盖「事件还没回来」的空白期；
 * 另有 3 秒兜底计时器，事件万一没回来也不会把按钮永久锁死。
 */
export function useTaskLaunch(running: boolean, label: string): TaskLaunch {
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fallbackRef = useRef<number | null>(null);
  const busyRef = useRef(false);
  busyRef.current = running || starting;

  useEffect(() => {
    if (running) setStarting(false);
  }, [running]);

  useEffect(
    () => () => {
      if (fallbackRef.current !== null) window.clearTimeout(fallbackRef.current);
    },
    [],
  );

  const clearError = useCallback((): void => setError(null), []);

  // 回调保持稳定：调用方往往把它写进 useCallback 的依赖，没必要每次 render 都换新函数。
  const launch = useCallback(
    (start: () => Promise<unknown>): void => {
      if (busyRef.current) return;
      setError(null);
      setStarting(true);
      void start()
        .then(() => {
          if (buttonRef.current !== null) flyToTasks(buttonRef.current, label);
        })
        .catch((cause: unknown) => {
          setStarting(false);
          setError(cause instanceof Error ? cause.message : String(cause));
        });
      if (fallbackRef.current !== null) window.clearTimeout(fallbackRef.current);
      fallbackRef.current = window.setTimeout(() => setStarting(false), 3000);
    },
    [label],
  );

  return { buttonRef, busy: running || starting, error, clearError, launch };
}
