import { action, key, type KeyboardRow } from './types.ts';

/**
 * 數字分頁：像手機撥號盤的 3×4 大鍵盤，10 個數字加上常見的 `,` `.` `-`，
 * 最下面一列放 Backspace／Enter。和字母鍵盤一樣，按鈕只負責送實體鍵。
 */
export const NUMBER_PAD_ROWS: KeyboardRow[] = [
  { keys: [key('1', 'Digit1'), key('2', 'Digit2'), key('3', 'Digit3')] },
  { keys: [key('4', 'Digit4'), key('5', 'Digit5'), key('6', 'Digit6')] },
  { keys: [key('7', 'Digit7'), key('8', 'Digit8'), key('9', 'Digit9')] },
  { keys: [key(',', 'Comma'), key('0', 'Digit0'), key('.', 'Period')] },
  {
    keys: [
      key('-', 'Minus'),
      action('Backspace', 'Backspace', 'Backspace', 1),
      action('Enter', 'Enter', 'Enter', 1),
    ],
  },
];
