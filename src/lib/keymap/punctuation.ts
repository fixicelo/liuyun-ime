import { key, type KeyboardRow } from './types.ts';

/**
 * 字母鍵盤下方補一排常用半形符號。
 *
 * 注音／倉頡／速成原本只有字母鍵，打 `:`、`\`、`?` 這些只能切到符號 tab；
 * 這裡直接給可點的鍵。送出的仍是 `KeyboardEvent.key` 的實際字元，Rime 與
 * 英文直輸都會拿到正確的 `:`、`\`。
 */
export const PUNCTUATION_ROWS: KeyboardRow[] = [
  {
    keys: [
      key(':', 'Semicolon'),
      key(';', 'Semicolon'),
      key('\\', 'Backslash'),
      key('|', 'Backslash'),
      key('/', 'Slash'),
      key('?', 'Slash'),
      key('"', 'Quote'),
      key("'", 'Quote'),
      key('~', 'Backquote'),
    ],
  },
  {
    keys: [
      key('!', 'Digit1'),
      key('@', 'Digit2'),
      key('#', 'Digit3'),
      key('$', 'Digit4'),
      key('%', 'Digit5'),
      key('^', 'Digit6'),
      key('&', 'Digit7'),
      key('*', 'Digit8'),
      key('_', 'Minus'),
      key('+', 'Equal'),
    ],
  },
  {
    keys: [
      key('(', 'Digit9'),
      key(')', 'Digit0'),
      key('[', 'BracketLeft'),
      key(']', 'BracketRight'),
      key('{', 'BracketLeft'),
      key('}', 'BracketRight'),
      key('<', 'Comma'),
      key('>', 'Period'),
    ],
  },
];
