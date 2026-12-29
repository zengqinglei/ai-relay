/** 快捷键提示：Apple 平台写「⌘K」，其余写「Ctrl K」。处理按键的一侧同时接受两种修饰键。 */
export function shortcutLabel(key: string): string {
  return /Mac|iPhone|iPad/.test(navigator.platform) ? `⌘${key}` : `Ctrl ${key}`;
}
