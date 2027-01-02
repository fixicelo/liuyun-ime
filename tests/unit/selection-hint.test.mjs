/**
 * 注音候選標籤 A–E 的 Shift 選字提示。
 * 執行：node --experimental-strip-types --test tests/unit/selection-hint.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectionHint } from '../../src/lib/candidate-window.ts';

test('A–E 標籤：繁、簡、英三種介面都有 Shift 提示', () => {
  const labels = ['A', 'B', 'C', 'D', 'E'];
  assert.equal(selectionHint(labels, 5, 'zh-Hant'), 'Shift + A–E 選字');
  assert.equal(selectionHint(labels, 5, 'zh-Hans'), 'Shift + A–E 选字');
  assert.equal(selectionHint(labels, 5, 'en'), 'Shift + A–E to select');
});

test('只依目前頁面實際候選數取標籤，不把 A–J 全寫出來', () => {
  assert.equal(selectionHint(['A', 'B', 'C', 'D', 'E'], 3, 'zh-Hant'), 'Shift + A–C 選字');
  assert.equal(selectionHint(['A', 'B', 'C'], 1, 'en'), 'Shift + A to select');
});

test('數字、符號與空標籤不加提示（luna_pinyin 1–5、其他方案照舊）', () => {
  assert.equal(selectionHint(['1', '2', '3', '4', '5'], 5, 'zh-Hant'), '');
  assert.equal(selectionHint(['!', '@', '#'], 3, 'zh-Hant'), '');
  assert.equal(selectionHint(undefined, 5, 'zh-Hant'), '');
  assert.equal(selectionHint([], 0, 'zh-Hant'), '');
  assert.equal(selectionHint(['A', 'B'], 0, 'zh-Hant'), '');
  assert.equal(selectionHint(['A', '2'], 2, 'zh-Hant'), '');
});
