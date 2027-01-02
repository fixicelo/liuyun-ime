/**
 * Rime 的 keymap 資料層。
 *
 * 這一層刻意不含 DOM／Rime 呼叫：sidebar 只負責把 `rows` 畫成按鈕，按下去
 * 合成 KeyboardEvent，交給 content script 的 IME。若未來要抽成 npm package，
 * 公開的應該是這一層，而不是整個 sidebar UI。
 */
import { BOPOMOFO_ROWS } from './bopomofo.ts';
import { CANGJIE_ROWS } from './cangjie.ts';
import { NUMBER_PAD_ROWS } from './numpad.ts';
import { QWERTY_ROWS } from './qwerty.ts';
import type { KeyboardLayout, KeyboardRow, KeyDef } from './types.ts';

export type { KeyboardLayout, KeyboardRow, KeyDef } from './types.ts';
export { keyEventInit } from './types.ts';
export { QWERTY_ROWS, BOPOMOFO_ROWS, CANGJIE_ROWS, NUMBER_PAD_ROWS };

const LAYOUTS: Record<KeyboardLayout, KeyboardRow[]> = {
  qwerty: QWERTY_ROWS,
  bopomofo: BOPOMOFO_ROWS,
  cangjie: CANGJIE_ROWS,
};

/** 依方案 id 決定要顯示哪一種鍵盤標籤。 */
export function keyboardLayoutForSchema(schema: string | undefined | null): KeyboardLayout {
  const id = (schema ?? '').split('/')[0]?.trim().toLowerCase() ?? '';
  if (/^bopomofo/.test(id)) return 'bopomofo';
  if (/^(cangjie|quick)/.test(id)) return 'cangjie';
  return 'qwerty';
}

/** 回傳深拷貝，呼叫端可以放心把 size／label 改掉或加上 DOM 狀態。 */
export function virtualKeyboardRows(layout: KeyboardLayout): KeyboardRow[] {
  return LAYOUTS[layout].map((row) => ({ keys: row.keys.map((item) => ({ ...item })) }));
}

/** 數字分頁的鍵盤定義；同樣回傳深拷貝，避免呼叫端污染共用資料。 */
export function numberPadRows(): KeyboardRow[] {
  return NUMBER_PAD_ROWS.map((row) => ({ keys: row.keys.map((item) => ({ ...item })) }));
}

/** 給未來 package 用的高階入口：schema＋模式 → rows。 */
export function layoutFor(
  schema: string | undefined | null,
  options: { mode?: 'letters' | 'numbers'; ascii?: boolean } = {},
): { id: KeyboardLayout | 'numpad'; rows: KeyboardRow[] } {
  if (options.mode === 'numbers') return { id: 'numpad', rows: numberPadRows() };
  const id: KeyboardLayout = options.ascii ? 'qwerty' : keyboardLayoutForSchema(schema);
  return { id, rows: virtualKeyboardRows(id) };
}
