/**
 * 主 Agent 空会话的问候语：按时段给一组暖心短句，同一时段内按对话 key 选一条，
 * 这样每次新建对话都不太一样，同一对话里又保持稳定（不随重渲染跳动）。
 */
const LINES: Record<"lateNight" | "morning" | "afternoon" | "evening", string[]> = {
  lateNight: ["还没睡吗？别太劳累", "夜深了，记得早点休息", "这个点还在忙呀，照顾好自己"],
  morning: ["早上好呀，今天想做些什么", "早安，新的一天从哪件事开始？", "早上好，今天想聊些什么"],
  afternoon: ["下午好，今天想聊些什么", "中午好，今天有什么想推进的？", "下午好呀，需要我帮你做点什么？"],
  evening: ["晚上好，今天过得怎么样？", "晚上好呀，今天想做些什么", "辛苦一天啦，晚上想聊点什么？"],
};

function periodOf(hour: number): keyof typeof LINES {
  if (hour >= 5 && hour < 11) return "morning";
  if (hour >= 11 && hour < 18) return "afternoon";
  if (hour >= 18 && hour < 23) return "evening";
  return "lateNight";
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  }
  return h >>> 0;
}

export function agentGreeting(seed: string, now: Date = new Date()): string {
  const lines = LINES[periodOf(now.getHours())];
  return lines[hash(seed) % lines.length]!;
}
