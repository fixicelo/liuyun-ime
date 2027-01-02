/**
 * popup 的「目前分頁」判定：new tab 不能借用其他分頁的網址。
 * 執行：node --experimental-strip-types --test tests/unit/popup-context.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolvePopupContext } from '../../src/lib/popup-context.ts';

const SELF = 'chrome-extension://abcdefghijklmnop/popup.html';

test('http(s) 分頁：直接用自己，不借最近用過的分頁', () => {
  const context = resolvePopupContext(
    { id: 1, url: 'https://example.com/docs' },
    [
      { id: 2, url: 'https://recent.example/', lastAccessed: 99 },
      { id: 1, url: 'https://example.com/docs', lastAccessed: 1 },
    ],
    false,
  );
  assert.deepEqual(context, { tabId: 1, url: 'https://example.com/docs', kind: 'page' });
});

test('chrome://newtab（url 不可見）：判定 unknown，不拿別的 tab 來補', () => {
  const context = resolvePopupContext(
    { id: 7 },
    [
      { id: 8, url: 'https://eternity4719.github.io/', lastAccessed: 50 },
      { id: 7 },
    ],
    false,
  );
  assert.deepEqual(context, { tabId: 7, url: undefined, kind: 'unknown' });
});

test('chrome:// 有網址字串時同樣是 unknown', () => {
  const context = resolvePopupContext(
    { id: 7, url: 'chrome://newtab/' },
    [{ id: 8, url: 'https://example.com/', lastAccessed: 50 }],
    false,
  );
  assert.deepEqual(context, { tabId: 7, url: 'chrome://newtab/', kind: 'unknown' });
});

test('popup.html 被當一般分頁開：借最近用過的網頁分頁預覽', () => {
  const context = resolvePopupContext(
    { id: 9, url: SELF },
    [
      { id: 8, url: 'https://old.example/', lastAccessed: 10 },
      { id: 10, url: 'https://new.example/', lastAccessed: 40 },
      { id: 11, url: 'chrome://settings/' },
    ],
    true,
  );
  assert.deepEqual(context, { tabId: 10, url: 'https://new.example/', kind: 'page' });
});

test('popup.html 被當一般分頁開、但沒有網頁分頁：維持 extension', () => {
  const context = resolvePopupContext(
    { id: 9, url: SELF },
    [{ id: 9, url: SELF }],
    true,
  );
  assert.deepEqual(context, { tabId: 9, url: SELF, kind: 'extension' });
});

test('沒有 active 分頁時是 unknown', () => {
  assert.deepEqual(resolvePopupContext(null, [], false), {
    tabId: undefined,
    url: undefined,
    kind: 'unknown',
  });
});
