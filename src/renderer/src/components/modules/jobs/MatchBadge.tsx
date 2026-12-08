import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

/** 匹配度徽标：分数分档着色（token 语义色，浅深两态都成立）。 */
export function MatchBadge({ score, belowMin }: { score: number; belowMin: boolean }) {
  const tone = belowMin ? "outline" : score >= 75 ? "default" : score >= 50 ? "secondary" : "outline";
  return (
    <Badge
      variant={tone}
      className={cn(
        "tabular-nums",
        // 低于求职偏好里的最低分：只加警示色，不改数据。
        belowMin && "border-amber-500/50 text-amber-700 dark:text-amber-400",
      )}
      title={belowMin ? "低于求职偏好里的最低匹配分" : undefined}
    >
      {score}
    </Badge>
  );
}
