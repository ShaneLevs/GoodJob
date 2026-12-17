/**
 * 所有调用模型（AI SDK 推理、模型列表 / 连通性探测、语音模型接口、models.dev 模型库）
 * 统一携带的 UA 标识。供应商侧的调用统计里认得出是我们。
 *
 * AI SDK 请求还会在后面保留 `ai/<version>` 等 SDK 标记，方便排查升级问题；
 * 这里的标识始终排在最前面。
 */
export const GOODJOB_USER_AGENT = "ShaneLevs/GoodJob";
