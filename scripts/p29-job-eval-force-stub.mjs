/** p29/p30/p32 走查桩：tasks.ts 只需要 resume-review 的评分细则与维度声明；跳过 Vite `?raw` 导入以便 jiti 直跑。 */
import {
  RESUME_REVIEW_DIMENSIONS,
  RESUME_REVIEW_TOTAL_SCORE,
  resumeReviewDimensionPromptLine,
} from "../src/main/agent/skills/resume-review/rubric.ts";

export const RESUME_REVIEW_RUBRIC = "p29 smoke rubric";
export { RESUME_REVIEW_DIMENSIONS, RESUME_REVIEW_TOTAL_SCORE, resumeReviewDimensionPromptLine };
