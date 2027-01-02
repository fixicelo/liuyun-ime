import { PUNCTUATION_ROWS } from './punctuation.ts';
import { action, key, type KeyDef, type KeyboardRow } from './types.ts';

/** 倉頡／速成共用同一組字根鍵位。 */
const CANGJIE_ROOTS: Record<string, string> = {
  a: '日', b: '月', c: '金', d: '木', e: '水', f: '火', g: '土',
  h: '竹', i: '戈', j: '十', k: '大', l: '中', m: '一', n: '弓',
  o: '人', p: '心', q: '手', r: '口', s: '尸', t: '廿', u: '山',
  v: '女', w: '田', x: '難', y: '卜', z: '重',
};

function cangjieKey(letter: string): KeyDef {
  return key(letter, `Key${letter.toUpperCase()}`, CANGJIE_ROOTS[letter] ?? letter, letter);
}

export const CANGJIE_ROWS: KeyboardRow[] = [
  // 倉頡／速成的字母鍵位沒有數字列；候選窗出現時仍要能點 1–0 選字。
  {
    keys: Array.from({ length: 10 }, (_, index) => {
      const digit = String((index + 1) % 10);
      return key(digit, `Digit${digit}`);
    }),
  },
  { keys: ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'].map(cangjieKey) },
  { keys: ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'].map(cangjieKey) },
  { keys: ['z', 'x', 'c', 'v', 'b', 'n', 'm'].map(cangjieKey) },
  ...PUNCTUATION_ROWS,
  {
    keys: [
      action('Backspace', 'Backspace', 'Backspace', 2),
      action('Enter', 'Enter', 'Enter', 2),
      action(' ', 'Space', 'Space', 6),
    ],
  },
];
