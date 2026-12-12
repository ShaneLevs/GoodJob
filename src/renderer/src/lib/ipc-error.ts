/**
 * 把 IPC 拒绝的原生 Error 整理成给人看的一句话。
 *
 * Electron 的 `invoke` 失败时会在 message 前面套一层
 * `Error invoking remote method 'xxx': Error: `；对话框里不该出现这串英文。
 * 没有前缀时原样返回。
 */
export function ipcErrorMessage(cause: unknown): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  return raw
    .replace(/^Error invoking remote method .[^.]*.:\s*/, "")
    .replace(/^Error:\s*/, "")
    .trim();
}
