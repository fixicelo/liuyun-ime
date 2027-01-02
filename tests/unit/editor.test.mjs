/** src/content/editor.ts 的純邏輯單元測試。
 *
 * DOM 相關路徑（insertText／getCaretRect 的 DOM 分支）需要真瀏覽器環境，
 * 這裡只測可脫離 DOM 的部分：EditContext 錨點的純函式 editContextCaretRect。
 *
 * 執行：node --experimental-strip-types --test tests/unit/editor.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { editContextCaretRect } from '../../src/content/editor.ts';

/** 造一個 EditContextLike：只有 editContextCaretRect 會讀的欄位。 */
function makeCtx(fields) {
  return {
    text: 'hello',
    selectionStart: 3,
    selectionEnd: 3,
    ...fields,
  };
}

/** DOMRectReadOnly 形狀的假 bounds。 */
function rect(left, top, width, height) {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

test('editContextCaretRect：selection 起點自己的 bounds 可用時直接採用', () => {
  const ctx = makeCtx({
    characterBounds: (start, end) => {
      assert.equal(start, 3);
      assert.equal(end, 4);
      return [rect(100, 200, 8, 16)];
    },
  });
  assert.deepEqual(editContextCaretRect(ctx), {
    left: 100,
    top: 200,
    bottom: 216,
    height: 16,
  });
});

test('editContextCaretRect：起點 bounds 不可用時退游標前一個字的右緣', () => {
  const ctx = makeCtx({
    characterBounds: (start, end) => {
      if (start === 3 && end === 4) return [rect(0, 0, 0, 0)];
      return [rect(80, 180, 12, 18)];
    },
  });
  assert.deepEqual(editContextCaretRect(ctx), {
    left: 92, // 前一個字的 right
    top: 180,
    bottom: 198,
    height: 18,
  });
});

test('editContextCaretRect：API 不存在（舊 Chromium）回 null', () => {
  assert.equal(editContextCaretRect(makeCtx({})), null);
  const throwing = makeCtx({
    characterBounds: () => {
      throw new Error('not implemented');
    },
  });
  assert.equal(editContextCaretRect(throwing), null);
});

test('editContextCaretRect：selection 起點貼到文字尾（clamp 後查鄰近字）', () => {
  const calls = [];
  const ctx = makeCtx({
    text: 'hello',
    selectionStart: 99, // 越界 → clamp 到 text.length=5
    characterBounds: (start) => {
      calls.push(start);
      if (start === 5) return []; // 尾後沒有字元 bounds
      if (start === 4) return [rect(60, 40, 10, 14)]; // 倒數第二個字
      return [];
    },
  });
  assert.deepEqual(editContextCaretRect(ctx), { left: 70, top: 40, bottom: 54, height: 14 });
  assert.deepEqual(calls, [5, 4]);
});

test('editContextCaretRect：兩個鄰近 bounds 都沒回報時回 null（呼叫端退整框）', () => {
  const ctx = makeCtx({
    characterBounds: () => [],
  });
  assert.equal(editContextCaretRect(ctx), null);
});
