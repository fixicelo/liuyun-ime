/**
 * 歡迎頁顯示快捷鍵用：`browser.commands.getAll()` 回傳的 shortcut → 每一個鍵的標籤。
 *
 * 同一件事在不同平台寫法不同，不能拿 macOS 的格式去猜：
 * - macOS Chrome：「⇧⌘Space」（修飾鍵符號黏在一起、沒有 +）
 * - macOS 的其他寫法：「Command+Shift+Space」
 * - Windows／Linux Chrome、Edge、Firefox：「Ctrl+Shift+Space」
 */

const MAC_KEY_SYMBOL: Record<string, string> = {
  command: '⌘',
  cmd: '⌘',
  ctrl: '⌃',
  control: '⌃',
  macctrl: '⌃',
  alt: '⌥',
  option: '⌥',
  shift: '⇧',
};

/** macOS Chrome 的修飾鍵符號（⇧⌘Space 這種沒有 + 的字串用）。 */
const MAC_MODIFIER_SYMBOLS = '⌃⌥⇧⌘';

export function shortcutKeyLabels(shortcut: string, isMac: boolean): string[] {
  const trimmed = shortcut.trim();
  if (!trimmed) return [];

  let parts: string[];
  if (trimmed.includes('+')) {
    parts = trimmed.split('+').map((key) => key.trim()).filter(Boolean);
  } else {
    const chars = Array.from(trimmed);
    let index = 0;
    while (index < chars.length && MAC_MODIFIER_SYMBOLS.includes(chars[index] ?? '')) index += 1;
    parts = [...chars.slice(0, index), chars.slice(index).join('')].filter(Boolean);
  }

  return parts.map((part) => {
    if (part.length === 1) return part;
    const symbol = isMac ? MAC_KEY_SYMBOL[part.toLowerCase()] : undefined;
    return symbol ?? part.replace(/^[a-z]/, (char) => char.toUpperCase());
  });
}
