import { useEffect, useState } from "react";

import type { ConversationKey, DispatchBoardState } from "@shared/types";

/**
 * 这条对话的后台派发活动（对话顶部活动条）。
 *
 * 挂载 / 切对话时从 main 拉一次快照，之后靠 dispatch:event 增量更新。活动只在
 * main 的内存里：应用重启后后台任务已经不可能继续，没有可回放的活动，所以拿到的
 * 永远是当前真实在跑的（以及刚跑完、回执还没带进对话的）。
 */
export function useDispatchBoard(key: ConversationKey | undefined): DispatchBoardState | null {
  const [state, setState] = useState<DispatchBoardState | null>(null);

  useEffect(() => {
    setState(null);
    if (key === undefined) return;
    let alive = true;

    void window.goodjob.dispatch
      .get(key)
      .then((snapshot) => {
        if (alive) setState(snapshot);
      })
      .catch(() => {
        // 拉不到就当作空：事件到达时会补上。
      });

    const off = window.goodjob.dispatch.onEvent((snapshot) => {
      if (snapshot.key !== key) return;
      if (alive) setState(snapshot);
    });

    return () => {
      alive = false;
      off();
    };
  }, [key]);

  return state;
}
