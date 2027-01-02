/**
 * IME keymap 的純資料型別。
 *
 * 這一層只描述「畫什麼、送哪個實體鍵」，不碰 DOM、不碰 Rime：
 * - `key`／`code` 必須和真正的實體鍵盤一致；
 * - `label` 才是注音、倉頡字根或英文；
 * - 面板只負責把按鈕變成 KeyboardEvent，送給 content script 的 IME。
 */

export type KeyboardLayout = 'qwerty' | 'bopomofo' | 'cangjie';

/** 未來若把 keymap 抽成 npm package，這是穩定的公開型別。 */
export interface KeyDef {
  /** KeyboardEvent.key（空白是 ' '）。 */
  key: string;
  /** KeyboardEvent.code，也就是實體鍵位置。 */
  code: string;
  /** 按鍵上最大的字（注音、倉頡字根或英文）。 */
  label: string;
  /** 左上角的小字（實體鍵）。 */
  hint?: string;
  /** flex-grow；空白鍵等寬鍵用。 */
  size?: number;
  kind?: 'char' | 'action' | 'space';
}

export interface KeyboardRow {
  keys: KeyDef[];
}

export function key(keyValue: string, code: string, label = keyValue, hint?: string): KeyDef {
  return hint ? { key: keyValue, code, label, hint } : { key: keyValue, code, label };
}

export function action(keyValue: string, code: string, label: string, size: number): KeyDef {
  return { key: keyValue, code, label, size, kind: keyValue === ' ' ? 'space' : 'action' };
}

/** 合成 KeyboardEvent 的 init；按鍵只送 keydown，交給既有 IME 處理。 */
export function keyEventInit(item: KeyDef): KeyboardEventInit {
  return {
    key: item.key,
    code: item.code,
    bubbles: true,
    cancelable: true,
    composed: true,
  };
}
