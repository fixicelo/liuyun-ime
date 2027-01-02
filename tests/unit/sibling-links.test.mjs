/**
 * src/lib/sibling-links.ts 的單元測試：cross-promo 要按瀏覽器跳對應的商店。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  SIBLING_STORES,
  siblingStoreUrl,
  storeForUserAgent,
} from '../../src/lib/sibling-links.ts';

const CHROME_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const EDGE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
const FIREFOX_UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';

test('Chrome UA 用 Chrome Web Store 的兩條連結', () => {
  assert.equal(storeForUserAgent(CHROME_UA), 'chrome');
  for (const id of ['chinese-find', 'pinyin-annotator']) {
    const url = new URL(siblingStoreUrl(id, CHROME_UA));
    assert.equal(url.hostname, 'chromewebstore.google.com');
    assert.ok(url.pathname.startsWith('/detail/'));
  }
});

test('Edge UA（也含 Chrome）揀 Edge 商店，不會誤判成 Chrome', () => {
  assert.equal(storeForUserAgent(EDGE_UA), 'edge');
  for (const id of ['chinese-find', 'pinyin-annotator']) {
    const url = new URL(siblingStoreUrl(id, EDGE_UA));
    assert.equal(url.hostname, 'microsoftedge.microsoft.com');
    assert.ok(url.pathname.startsWith('/addons/detail/'));
  }
});

test('Firefox UA 用 addons.mozilla.org', () => {
  assert.equal(storeForUserAgent(FIREFOX_UA), 'firefox');
  for (const id of ['chinese-find', 'pinyin-annotator']) {
    const url = new URL(siblingStoreUrl(id, FIREFOX_UA));
    assert.equal(url.hostname, 'addons.mozilla.org');
    assert.ok(url.pathname.includes('/addon/'));
  }
});

test('未知 UA 預設 Chrome，仍是有效的商店連結', () => {
  assert.equal(storeForUserAgent('Mozilla/5.0'), 'chrome');
  assert.ok(siblingStoreUrl('chinese-find', 'Mozilla/5.0').startsWith(SIBLING_STORES['chinese-find'].chrome));
});

test('每條連結都帶 utm_source=rime-browser 與 utm_medium=welcome', () => {
  for (const id of ['chinese-find', 'pinyin-annotator']) {
    for (const ua of [CHROME_UA, EDGE_UA, FIREFOX_UA]) {
      const url = new URL(siblingStoreUrl(id, ua));
      assert.equal(url.searchParams.get('utm_source'), 'rime-browser');
      assert.equal(url.searchParams.get('utm_medium'), 'welcome');
    }
  }
});

test('兩個擴充功能的商店 ID 不同、不會指向自己', () => {
  for (const store of ['chrome', 'edge', 'firefox']) {
    assert.notEqual(SIBLING_STORES['chinese-find'][store], SIBLING_STORES['pinyin-annotator'][store]);
  }
});
