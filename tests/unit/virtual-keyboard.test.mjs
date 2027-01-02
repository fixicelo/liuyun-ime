/**
 * 虛擬鍵盤：標籤可以換（注音／倉頡），但送出的 key/code 必須是實體鍵。
 * 執行：node --experimental-strip-types --test tests/unit/virtual-keyboard.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  keyEventInit,
  keyboardLayoutForSchema,
  layoutFor,
  numberPadRows,
  virtualKeyboardRows,
} from '../../src/lib/keymap/index.ts';

function flatten(layout) {
  return virtualKeyboardRows(layout).flatMap((row) => row.keys);
}

function find(layout, keyValue) {
  return flatten(layout).find((item) => item.key === keyValue);
}

test('方案切換鍵盤：注音、倉頡／速成、其餘 QWERTY', () => {
  assert.equal(keyboardLayoutForSchema('bopomofo'), 'bopomofo');
  assert.equal(keyboardLayoutForSchema('bopomofo_tw'), 'bopomofo');
  assert.equal(keyboardLayoutForSchema('cangjie5'), 'cangjie');
  assert.equal(keyboardLayoutForSchema('quick5'), 'cangjie');
  assert.equal(keyboardLayoutForSchema('luna_pinyin'), 'qwerty');
  assert.equal(keyboardLayoutForSchema(undefined), 'qwerty');
});

test('注音鍵盤標籤符合標準 zhuyin 鍵位，但送出實體鍵', () => {
  const expected = {
    '1': 'ㄅ',
    q: 'ㄆ',
    a: 'ㄇ',
    z: 'ㄈ',
    '2': 'ㄉ',
    w: 'ㄊ',
    s: 'ㄋ',
    x: 'ㄌ',
    e: 'ㄍ',
    d: 'ㄎ',
    c: 'ㄏ',
    r: 'ㄐ',
    f: 'ㄑ',
    v: 'ㄒ',
    '5': 'ㄓ',
    t: 'ㄔ',
    g: 'ㄕ',
    b: 'ㄖ',
    y: 'ㄗ',
    h: 'ㄘ',
    n: 'ㄙ',
    u: 'ㄧ',
    j: 'ㄨ',
    m: 'ㄩ',
    '8': 'ㄚ',
    i: 'ㄛ',
    k: 'ㄜ',
    ',': 'ㄝ',
    '9': 'ㄞ',
    o: 'ㄟ',
    l: 'ㄠ',
    '.': 'ㄡ',
    '0': 'ㄢ',
    p: 'ㄣ',
    ';': 'ㄤ',
    '/': 'ㄥ',
    '-': 'ㄦ',
    '7': '˙',
    '3': 'ˇ',
    '4': 'ˋ',
    '6': 'ˊ',
  };
  for (const [keyValue, label] of Object.entries(expected)) {
    const item = find('bopomofo', keyValue);
    assert.ok(item, `注音鍵盤缺少實體鍵 ${keyValue}`);
    assert.equal(item.label, label, `${keyValue} 的注音標籤`);
    assert.equal(item.hint, keyValue);
  }
  assert.equal(find('bopomofo', 'q').code, 'KeyQ');
  assert.equal(find('bopomofo', '1').code, 'Digit1');
  assert.equal(find('bopomofo', '/').code, 'Slash');
});

test('倉頡／速成顯示 26 個字根，key 仍是 a-z', () => {
  const roots = {
    a: '日',
    b: '月',
    c: '金',
    d: '木',
    e: '水',
    f: '火',
    g: '土',
    h: '竹',
    i: '戈',
    j: '十',
    k: '大',
    l: '中',
    m: '一',
    n: '弓',
    o: '人',
    p: '心',
    q: '手',
    r: '口',
    s: '尸',
    t: '廿',
    u: '山',
    v: '女',
    w: '田',
    x: '難',
    y: '卜',
    z: '重',
  };
  const letters = flatten('cangjie').filter((item) => item.code.startsWith('Key'));
  assert.equal(letters.length, 26);
  for (const [letter, root] of Object.entries(roots)) {
    const item = find('cangjie', letter);
    assert.ok(item, `倉頡鍵盤缺少 ${letter}`);
    assert.equal(item.label, root);
    assert.equal(item.hint, letter);
    assert.equal(item.code, `Key${letter.toUpperCase()}`);
  }
});

test('每種鍵盤都有 Backspace、Enter、Space，且 Space 的 key 是空白', () => {
  for (const layout of ['qwerty', 'bopomofo', 'cangjie']) {
    const keys = flatten(layout);
    for (const name of ['Backspace', 'Enter', ' ']) {
      assert.ok(keys.some((item) => item.key === name), `${layout} 缺少 ${name}`);
    }
    const space = keys.find((item) => item.key === ' ');
    assert.equal(space.code, 'Space');
    assert.equal(space.label, 'Space');
    assert.equal(space.kind, 'space');
  }
});

test('合成的 KeyboardEvent init 帶實體 key/code，且可取消、會冒泡', () => {
  const item = find('bopomofo', 'q');
  const init = keyEventInit(item);
  assert.equal(init.key, 'q');
  assert.equal(init.code, 'KeyQ');
  assert.equal(init.bubbles, true);
  assert.equal(init.cancelable, true);
  assert.equal(init.composed, true);
});

test('virtualKeyboardRows 回傳拷貝，改壞不會污染下一次', () => {
  const first = virtualKeyboardRows('qwerty');
  first[0].keys[0].label = '壞掉';
  first[0].keys.pop();
  const second = virtualKeyboardRows('qwerty');
  assert.equal(second[0].keys[0].label, '1');
  assert.equal(second[0].keys.length, 12);
});

// ── 數字分頁 ──────────────────────────────────────────────────────────────

function flattenNumpad() {
  return numberPadRows().flatMap((row) => row.keys);
}

test('數字鍵盤有 1–9、0，且每個按鈕都送正確的實體鍵', () => {
  const keys = flattenNumpad();
  for (let digit = 0; digit <= 9; digit += 1) {
    const item = keys.find((entry) => entry.key === String(digit));
    assert.ok(item, `數字鍵盤缺少 ${digit}`);
    assert.equal(item.code, `Digit${digit}`, `${digit} 的實體鍵位置`);
    assert.equal(item.label, String(digit), `${digit} 的標籤`);
  }

  // 手機撥號盤的排列：第一列 1 2 3、第四列 , 0 .
  const rows = numberPadRows();
  assert.deepEqual(rows[0].keys.map((item) => item.key), ['1', '2', '3']);
  assert.deepEqual(rows[3].keys.map((item) => item.key), [',', '0', '.']);
});

test('數字鍵盤有 Backspace、Enter 與 , . - 常見符號', () => {
  const keys = flattenNumpad();
  for (const [keyValue, code] of [
    [',', 'Comma'],
    ['.', 'Period'],
    ['-', 'Minus'],
  ]) {
    const item = keys.find((entry) => entry.key === keyValue);
    assert.ok(item, `數字鍵盤缺少 ${keyValue}`);
    assert.equal(item.code, code);
  }

  const backspace = keys.find((item) => item.key === 'Backspace');
  assert.ok(backspace, '數字鍵盤缺少 Backspace');
  assert.equal(backspace.code, 'Backspace');
  assert.equal(backspace.kind, 'action');

  const enter = keys.find((item) => item.key === 'Enter');
  assert.ok(enter, '數字鍵盤缺少 Enter');
  assert.equal(enter.code, 'Enter');
  assert.equal(enter.kind, 'action');
});

test('numberPadRows 回傳拷貝，改壞不會污染下一次', () => {
  const first = numberPadRows();
  first[0].keys[0].label = '壞掉';
  first[0].keys.pop();
  const second = numberPadRows();
  assert.equal(second[0].keys[0].label, '1');
  assert.equal(second[0].keys.length, 3);
});


// ── layoutFor：schema＋模式的高階入口 ─────────────────────────────────────

test('layoutFor：一般、英文、數字模式', () => {
  assert.equal(layoutFor('bopomofo', { mode: 'letters' }).id, 'bopomofo');
  assert.equal(layoutFor('cangjie5', { mode: 'letters' }).id, 'cangjie');
  assert.equal(layoutFor('luna_pinyin', { mode: 'letters' }).id, 'qwerty');
  // 英文直輸一律 QWERTY，不顯示注音／倉頡字根
  assert.equal(layoutFor('bopomofo', { ascii: true }).id, 'qwerty');
  assert.equal(layoutFor('cangjie5', { ascii: true }).id, 'qwerty');

  const numbers = layoutFor('bopomofo', { mode: 'numbers' });
  assert.equal(numbers.id, 'numpad');
  assert.deepEqual(numbers.rows[0].keys.map((item) => item.key), ['1', '2', '3']);
});

test('layoutFor 回傳的是拷貝，不會污染共用資料', () => {
  const first = layoutFor('cangjie5');
  const q = first.rows.flatMap((row) => row.keys).find((item) => item.key === 'q');
  assert.ok(q);
  q.label = '壞掉';
  const second = layoutFor('cangjie5');
  const q2 = second.rows.flatMap((row) => row.keys).find((item) => item.key === 'q');
  assert.equal(q2?.label, '手');
});


test('倉頡／速成鍵盤有 1–0 數字列可選候選', () => {
  const keys = flatten('cangjie');
  for (let digit = 0; digit <= 9; digit += 1) {
    const item = keys.find((entry) => entry.key === String(digit));
    assert.ok(item, `倉頡鍵盤缺少 ${digit}`);
    assert.equal(item.code, `Digit${digit}`);
    assert.equal(item.label, String(digit));
  }
});

test('每個字母鍵盤都有 : \\ ? 等常用半形符號', () => {
  for (const layout of ['qwerty', 'bopomofo', 'cangjie']) {
    const keys = flatten(layout);
    for (const [keyValue, code] of [
      [':', 'Semicolon'],
      ['\\', 'Backslash'],
      ['|', 'Backslash'],
      ['?', 'Slash'],
      ['"', 'Quote'],
      ['{', 'BracketLeft'],
      ['}', 'BracketRight'],
      ['<', 'Comma'],
      ['>', 'Period'],
      ['!', 'Digit1'],
      ['@', 'Digit2'],
      ['+', 'Equal'],
      ['_', 'Minus'],
    ]) {
      const item = keys.find((entry) => entry.key === keyValue);
      assert.ok(item, `${layout} 缺少 ${keyValue}`);
      assert.equal(item.code, code, `${layout} 的 ${keyValue} code`);
    }
  }
});
