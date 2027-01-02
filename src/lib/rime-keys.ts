/**
 * Map a DOM KeyboardEvent to Rime's key-sequence syntax.
 * Mirrors the mapping used by my_rime's MyPanel.vue.
 */
const KEY_MAP: Record<string, string> = {
  ' ': 'space',
  Escape: 'Escape',
  Backspace: 'BackSpace',
  Delete: 'Delete',
  Tab: 'Tab',
  Enter: 'Return',
  Home: 'Home',
  End: 'End',
  PageUp: 'Page_Up',
  PageDown: 'Page_Down',
  ArrowUp: 'Up',
  ArrowRight: 'Right',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  Alt: 'Alt_L',
  AltGraph: 'Alt_R',
  Control: 'Control_L',
  Meta: 'Super_L',
  Shift: 'Shift_L',
  CapsLock: 'Caps_Lock',
  F1: 'F1',
  F2: 'F2',
  F3: 'F3',
  F4: 'F4',
  F5: 'F5',
  F6: 'F6',
  F7: 'F7',
  F8: 'F8',
  F9: 'F9',
  F10: 'F10',
  F11: 'F11',
  F12: 'F12',
  '!': 'exclam',
  '"': 'quotedbl',
  '#': 'numbersign',
  $: 'dollar',
  '%': 'percent',
  '&': 'ampersand',
  "'": 'apostrophe',
  '(': 'parenleft',
  ')': 'parenright',
  '*': 'asterisk',
  '+': 'plus',
  ',': 'comma',
  '-': 'minus',
  '.': 'period',
  '/': 'slash',
  ':': 'colon',
  ';': 'semicolon',
  '<': 'less',
  '=': 'equal',
  '>': 'greater',
  '?': 'question',
  '@': 'at',
  '[': 'bracketleft',
  '\\': 'backslash',
  ']': 'bracketright',
  '^': 'asciicircum',
  _: 'underscore',
  '`': 'grave',
  '{': 'braceleft',
  '|': 'bar',
  '}': 'braceright',
  '~': 'asciitilde',
};

export interface RimeKey {
  input: string;
  release: string;
  printable: boolean;
  keyName: string;
}

export function isPrintableKey(event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  return event.key.length === 1;
}

export function keyToRime(event: KeyboardEvent): RimeKey | null {
  const { key } = event;
  if (!key || key === 'Dead' || key === 'Process' || key === 'Unidentified') return null;
  if (['Control', 'Meta', 'Alt', 'Shift', 'AltGraph', 'CapsLock'].includes(key)) return null;

  const printable = isPrintableKey(event);

  // Numpad 鍵不設特例：NumLock on 時 event.key 就是字面字元（走 printable
  // 路徑），off 時則與主鍵盤的 Home／End／方向鍵同名（走泛用映射）。
  // shipped yaml 沒有任何 KP_* 綁定，把 Numpad 映成 {KP_*} 會令組字中的輸入
  // 直接上屏，閒置時則整鍵掉字。

  // Plain printable keys are sent literally. Rime's key parser treats a
  // multi-character name such as "space" or "Return" as text unless braced.
  if (printable && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    if (key === ' ') {
      return { input: ' ', release: '{Release+space}', printable: true, keyName: 'space' };
    }
    return {
      input: key,
      release: `{Release+${KEY_MAP[key] ?? key}}`,
      printable: true,
      keyName: key,
    };
  }

  const keyName = KEY_MAP[key] ?? key;
  const modifiers: string[] = [];
  if (event.ctrlKey) modifiers.push('Control');
  if (event.metaKey) modifiers.push('Meta');
  if (event.altKey) modifiers.push('Alt');
  if (event.shiftKey) modifiers.push('Shift');

  const combo = [...modifiers, keyName].join('+');
  return {
    input: `{${combo}}`,
    release: `{Release+${combo}}`,
    printable,
    keyName,
  };
}
