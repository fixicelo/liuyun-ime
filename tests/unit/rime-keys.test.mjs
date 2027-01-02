/**
 * src/lib/rime-keys.ts 的單元測試。
 *
 * 覆蓋：Numpad 鍵在 NumLock on／off 兩種狀態下都走泛用路徑
 * （on＝主鍵盤同字面；off＝主鍵盤同名導航鍵），不再產生 {KP_*}。
 *
 * 執行：node --experimental-strip-types --test tests/unit/rime-keys.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { keyToRime } from '../../src/lib/rime-keys.ts';

/** 依 module keyboard event 最小需求造一個 keydown 物件。 */
function keydown(key, code, extra = {}) {
  return {
    type: 'keydown',
    key,
    code,
    ctrlKey: extra.ctrl ?? false,
    altKey: extra.alt ?? false,
    shiftKey: extra.shift ?? false,
    metaKey: extra.meta ?? false,
  };
}

test('NumLock on：數字／小數點／四則運算走泛用 printable 路徑', () => {
  // NumLock on 時 event.key 直接是字面字元，應與主鍵盤完全同路徑。
  assert.deepEqual(keyToRime(keydown('1', 'Numpad1')), {
    input: '1',
    release: '{Release+1}',
    printable: true,
    keyName: '1',
  });
  assert.deepEqual(keyToRime(keydown('0', 'Numpad0')), {
    input: '0',
    release: '{Release+0}',
    printable: true,
    keyName: '0',
  });
  assert.deepEqual(keyToRime(keydown('.', 'NumpadDecimal')), {
    input: '.',
    release: '{Release+period}',
    printable: true,
    keyName: '.',
  });
  assert.deepEqual(keyToRime(keydown('+', 'NumpadAdd')), {
    input: '+',
    release: '{Release+plus}',
    printable: true,
    keyName: '+',
  });
  assert.deepEqual(keyToRime(keydown('-', 'NumpadSubtract')), {
    input: '-',
    release: '{Release+minus}',
    printable: true,
    keyName: '-',
  });
  assert.deepEqual(keyToRime(keydown('*', 'NumpadMultiply')), {
    input: '*',
    release: '{Release+asterisk}',
    printable: true,
    keyName: '*',
  });
  assert.deepEqual(keyToRime(keydown('/', 'NumpadDivide')), {
    input: '/',
    release: '{Release+slash}',
    printable: true,
    keyName: '/',
  });
});

test('NumLock off：導航鍵與主鍵盤同名鍵同映射', () => {
  // NumLock off 時 event.key 與主鍵盤導航鍵同名，映射必須一致。
  assert.deepEqual(keyToRime(keydown('Home', 'NumpadHome')), keyToRime(keydown('Home', 'Home')));
  assert.deepEqual(keyToRime(keydown('End', 'NumpadEnd')), keyToRime(keydown('End', 'End')));
  assert.deepEqual(
    keyToRime(keydown('ArrowUp', 'NumpadArrowUp')),
    keyToRime(keydown('ArrowUp', 'ArrowUp')),
  );
  assert.deepEqual(
    keyToRime(keydown('PageDown', 'NumpadPageDown')),
    keyToRime(keydown('PageDown', 'PageDown')),
  );
  assert.deepEqual(keyToRime(keydown('Insert', 'NumpadInsert')), keyToRime(keydown('Insert', 'Insert')));
  assert.deepEqual(keyToRime(keydown('Delete', 'NumpadDelete')), keyToRime(keydown('Delete', 'Delete')));
  assert.deepEqual(keyToRime(keydown('Enter', 'NumpadEnter')), keyToRime(keydown('Enter', 'Enter')));
});

test('NumLock on：數字鍵與主鍵盤同字面完全同結果', () => {
  assert.deepEqual(keyToRime(keydown('7', 'Numpad7')), keyToRime(keydown('7', 'Digit7')));
  assert.deepEqual(keyToRime(keydown('9', 'Numpad9')), keyToRime(keydown('9', 'Digit9')));
});

test('numpad 不再產生 KP_ 鍵名', () => {
  // 舊實作把 Numpad 映成 {KP_*}；shipped yaml 無任何 KP_ 綁定，
  // 組字中會直接把前一次輸入上屏。修掉之後不得再出現。
  for (const [key, code] of [
    ['1', 'Numpad1'],
    ['Home', 'NumpadHome'],
    ['+', 'NumpadAdd'],
  ]) {
    const entry = keyToRime(keydown(key, code));
    assert.ok(entry, `${code} 應有映射`);
    assert.ok(!entry.input.includes('KP_'), `${code} 的 input 不得含 KP_：${entry.input}`);
    assert.ok(!entry.keyName.startsWith('KP_'), `${code} 的 keyName 不得是 KP_：${entry.keyName}`);
  }
});

test('release 欄位對 numpad 與主鍵盤一致組法', () => {
  // 送鍵完整性靠 release 欄位：組字中送 Release+ 讓引擎收尾。
  const numpadFive = keyToRime(keydown('5', 'Numpad5'));
  const mainFive = keyToRime(keydown('5', 'Digit5'));
  assert.equal(numpadFive.release, '{Release+5}');
  assert.equal(mainFive.release, numpadFive.release);
  // 非 printable 鍵也應有 release 欄位。
  const home = keyToRime(keydown('Home', 'NumpadHome'));
  assert.ok(typeof home.release === 'string' && home.release.length > 0, '導航鍵 release 不可為空');
  assert.equal(home.release, '{Release+Home}');
});

test('修飾鍵組合在 numpad 上同泛用路徑', () => {
  // Ctrl+Numpad1：走泛用組合鍵路徑，與 Ctrl+Digit1 完全一致。
  assert.deepEqual(keyToRime(keydown('1', 'Numpad1', { ctrl: true })), {
    input: '{Control+1}',
    release: '{Release+Control+1}',
    printable: false,
    keyName: '1',
  });
  assert.deepEqual(
    keyToRime(keydown('1', 'Numpad1', { ctrl: true })),
    keyToRime(keydown('1', 'Digit1', { ctrl: true })),
  );
});
