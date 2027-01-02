/**
 * src/lib/shortcut-display.ts 的單元測試。
 *
 * 歡迎頁的「按 … 開關流雲」直接顯示 commands.getAll() 回傳的字串：
 * macOS 是符號（⇧⌘Space）、Windows／Linux 是 Ctrl+Shift+Space。
 * 這裡把兩邊的寫法都釘住，不能把 macOS 的解析套到其他平台。
 *
 * 執行：node --experimental-strip-types --test tests/unit/shortcut-display.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { shortcutKeyLabels } from '../../src/lib/shortcut-display.ts';

test('macOS：Chrome 的 ⇧⌘Space 拆成一個個符號與主鍵', () => {
  assert.deepEqual(shortcutKeyLabels('⇧⌘Space', true), ['⇧', '⌘', 'Space']);
  assert.deepEqual(shortcutKeyLabels('⌥⇧A', true), ['⌥', '⇧', 'A']);
});

test('macOS：Command+Shift+Space 也換成符號', () => {
  assert.deepEqual(shortcutKeyLabels('Command+Shift+Space', true), ['⌘', '⇧', 'Space']);
  assert.deepEqual(shortcutKeyLabels('Option+Space', true), ['⌥', 'Space']);
});

test('Windows／Linux：Ctrl+Shift+Space 保留文字，不變成 macOS 符號', () => {
  assert.deepEqual(shortcutKeyLabels('Ctrl+Shift+Space', false), ['Ctrl', 'Shift', 'Space']);
  assert.deepEqual(shortcutKeyLabels('Alt+Shift+Space', false), ['Alt', 'Shift', 'Space']);
});

test('Windows：Ctrl+Alt+K 這種單一字元主鍵原樣保留', () => {
  assert.deepEqual(shortcutKeyLabels('Ctrl+Alt+K', false), ['Ctrl', 'Alt', 'K']);
});

test('macOS 的不帶 + 字串只有修飾鍵符號會拆開，主鍵保持完整', () => {
  assert.deepEqual(shortcutKeyLabels('⌃⇧Tab', true), ['⌃', '⇧', 'Tab']);
  assert.deepEqual(shortcutKeyLabels('⇧Space', true), ['⇧', 'Space']);
});

test('小寫的鍵名會首字大寫；空白字串沒有鍵', () => {
  assert.deepEqual(shortcutKeyLabels('ctrl+shift+space', false), ['Ctrl', 'Shift', 'Space']);
  assert.deepEqual(shortcutKeyLabels('', false), []);
  assert.deepEqual(shortcutKeyLabels('   ', true), []);
});
