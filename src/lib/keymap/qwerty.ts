import { PUNCTUATION_ROWS } from './punctuation.ts';
import { action, key, type KeyboardRow } from './types.ts';

/** 一般 US QWERTY；特殊鍵固定放在最後一列。 */
export const QWERTY_ROWS: KeyboardRow[] = [
  {
    keys: [
      key('1', 'Digit1'),
      key('2', 'Digit2'),
      key('3', 'Digit3'),
      key('4', 'Digit4'),
      key('5', 'Digit5'),
      key('6', 'Digit6'),
      key('7', 'Digit7'),
      key('8', 'Digit8'),
      key('9', 'Digit9'),
      key('0', 'Digit0'),
      key('-', 'Minus'),
      key('=', 'Equal'),
    ],
  },
  {
    keys: [
      key('q', 'KeyQ'),
      key('w', 'KeyW'),
      key('e', 'KeyE'),
      key('r', 'KeyR'),
      key('t', 'KeyT'),
      key('y', 'KeyY'),
      key('u', 'KeyU'),
      key('i', 'KeyI'),
      key('o', 'KeyO'),
      key('p', 'KeyP'),
      key('[', 'BracketLeft'),
      key(']', 'BracketRight'),
    ],
  },
  {
    keys: [
      key('a', 'KeyA'),
      key('s', 'KeyS'),
      key('d', 'KeyD'),
      key('f', 'KeyF'),
      key('g', 'KeyG'),
      key('h', 'KeyH'),
      key('j', 'KeyJ'),
      key('k', 'KeyK'),
      key('l', 'KeyL'),
      key(';', 'Semicolon'),
      key("'", 'Quote'),
    ],
  },
  {
    keys: [
      key('z', 'KeyZ'),
      key('x', 'KeyX'),
      key('c', 'KeyC'),
      key('v', 'KeyV'),
      key('b', 'KeyB'),
      key('n', 'KeyN'),
      key('m', 'KeyM'),
      key(',', 'Comma'),
      key('.', 'Period'),
      key('/', 'Slash'),
    ],
  },
  ...PUNCTUATION_ROWS,
  {
    keys: [
      action('Backspace', 'Backspace', 'Backspace', 2),
      action('Enter', 'Enter', 'Enter', 2),
      action(' ', 'Space', 'Space', 6),
    ],
  },
];
