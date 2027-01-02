import { PUNCTUATION_ROWS } from './punctuation.ts';
import { action, key, type KeyboardRow } from './types.ts';

/**
 * 標準注音鍵盤（大千 / zhuyin）：
 *   1ㄅ qㄆ aㄇ zㄈ、2ㄉ wㄊ sㄋ xㄌ …
 * 標籤是注音，送出的 key 仍然是 q、1、, 這些實體鍵。
 */
const BOPOMOFO_LAYOUT: Array<[string, string, string]> = [
  ['1', 'Digit1', 'ㄅ'],
  ['2', 'Digit2', 'ㄉ'],
  ['3', 'Digit3', 'ˇ'],
  ['4', 'Digit4', 'ˋ'],
  ['5', 'Digit5', 'ㄓ'],
  ['6', 'Digit6', 'ˊ'],
  ['7', 'Digit7', '˙'],
  ['8', 'Digit8', 'ㄚ'],
  ['9', 'Digit9', 'ㄞ'],
  ['0', 'Digit0', 'ㄢ'],
  ['-', 'Minus', 'ㄦ'],
  ['q', 'KeyQ', 'ㄆ'],
  ['w', 'KeyW', 'ㄊ'],
  ['e', 'KeyE', 'ㄍ'],
  ['r', 'KeyR', 'ㄐ'],
  ['t', 'KeyT', 'ㄔ'],
  ['y', 'KeyY', 'ㄗ'],
  ['u', 'KeyU', 'ㄧ'],
  ['i', 'KeyI', 'ㄛ'],
  ['o', 'KeyO', 'ㄟ'],
  ['p', 'KeyP', 'ㄣ'],
  ['a', 'KeyA', 'ㄇ'],
  ['s', 'KeyS', 'ㄋ'],
  ['d', 'KeyD', 'ㄎ'],
  ['f', 'KeyF', 'ㄑ'],
  ['g', 'KeyG', 'ㄕ'],
  ['h', 'KeyH', 'ㄘ'],
  ['j', 'KeyJ', 'ㄨ'],
  ['k', 'KeyK', 'ㄜ'],
  ['l', 'KeyL', 'ㄠ'],
  [';', 'Semicolon', 'ㄤ'],
  ['z', 'KeyZ', 'ㄈ'],
  ['x', 'KeyX', 'ㄌ'],
  ['c', 'KeyC', 'ㄏ'],
  ['v', 'KeyV', 'ㄒ'],
  ['b', 'KeyB', 'ㄖ'],
  ['n', 'KeyN', 'ㄙ'],
  ['m', 'KeyM', 'ㄩ'],
  [',', 'Comma', 'ㄝ'],
  ['.', 'Period', 'ㄡ'],
  ['/', 'Slash', 'ㄥ'],
];

export const BOPOMOFO_ROWS: KeyboardRow[] = [
  { keys: BOPOMOFO_LAYOUT.slice(0, 11).map(([k, code, label]) => key(k, code, label, k)) },
  { keys: BOPOMOFO_LAYOUT.slice(11, 21).map(([k, code, label]) => key(k, code, label, k)) },
  { keys: BOPOMOFO_LAYOUT.slice(21, 31).map(([k, code, label]) => key(k, code, label, k)) },
  { keys: BOPOMOFO_LAYOUT.slice(31, 41).map(([k, code, label]) => key(k, code, label, k)) },
  ...PUNCTUATION_ROWS,
  {
    keys: [
      action('Backspace', 'Backspace', 'Backspace', 2),
      action('Enter', 'Enter', 'Enter', 2),
      action(' ', 'Space', 'Space', 6),
    ],
  },
];
