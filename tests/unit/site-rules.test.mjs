/**
 * 網站規則的單元測試（純函式，不需要瀏覽器）。
 * 執行：node --test tests/unit/  或  node tests/unit/site-rules.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { coveringSite, pathMatches, splitSiteRule } from '../../src/lib/site-rules.ts';

test('splitSiteRule 去掉協定、port 與前後點', () => {
  assert.deepEqual(splitSiteRule('https://Example.com:8080/docs'), { host: 'example.com', path: '/docs' });
  assert.deepEqual(splitSiteRule('example.com'), { host: 'example.com', path: '' });
  assert.deepEqual(splitSiteRule('  *.example.com/wiki/*  '), { host: '*.example.com', path: '/wiki/*' });
  assert.deepEqual(splitSiteRule('/example.com'), { host: 'example.com', path: '' });
});

test('pathMatches：前綴與萬用字元', () => {
  assert.equal(pathMatches('/docs/a', '/docs'), true);
  assert.equal(pathMatches('/blog/docs', '/docs'), false);
  assert.equal(pathMatches('/wiki/任何/路徑', '/wiki/*'), true);
  assert.equal(pathMatches('/wiki/', '/wiki/*'), true);
  assert.equal(pathMatches('/other', '/wiki/*'), false);
  assert.equal(pathMatches('/anything', ''), true);
});

test('pathMatches：前綴必須貼齊段落邊界', () => {
  // `/docs` 不能涵蓋 `/docsfoo`：裸 startsWith 會誤命中。
  assert.equal(pathMatches('/docs', '/docs'), true);
  assert.equal(pathMatches('/docs/', '/docs'), true);
  assert.equal(pathMatches('/docs/x/y', '/docs'), true);
  assert.equal(pathMatches('/docsfoo', '/docs'), false);
  assert.equal(pathMatches('/docs-guide', '/docs'), false);
  // pattern 自帶尾斜線時，子路徑照樣涵蓋。
  assert.equal(pathMatches('/docs/x', '/docs/'), true);
  assert.equal(pathMatches('/docs/', '/docs/'), true);
  assert.equal(pathMatches('/docsfoo', '/docs/'), false);
});

test('coveringSite：網域與子網域', () => {
  const map = { 'example.com': 'luna_pinyin' };
  assert.equal(coveringSite('example.com', '/', map)?.value, 'luna_pinyin');
  assert.equal(coveringSite('www.example.com', '/', map)?.value, 'luna_pinyin');
  assert.equal(coveringSite('deep.a.example.com', '/', map)?.value, 'luna_pinyin');
  assert.equal(coveringSite('notexample.com', '/', map), null);
  assert.equal(coveringSite('example.com.evil.test', '/', map), null);
});

test('coveringSite：`*.` 只比子網域，不比 apex', () => {
  const map = { '*.example.com': 'cangjie5' };
  assert.equal(coveringSite('a.example.com', '/', map)?.value, 'cangjie5');
  assert.equal(coveringSite('a.b.example.com', '/', map)?.value, 'cangjie5');
  assert.equal(coveringSite('example.com', '/', map), null);
});

test('coveringSite：完全相符的網域贏過 `*.`，`*.` 贏過一般網域', () => {
  const map = { 'example.com': 'apex', '*.example.com': 'wild', 'a.example.com': 'exact' };
  assert.equal(coveringSite('a.example.com', '/', map)?.value, 'exact');
  assert.equal(coveringSite('b.example.com', '/', map)?.value, 'wild');
  assert.equal(coveringSite('example.com', '/', map)?.value, 'apex');
});

test('coveringSite：路徑比網域更特定', () => {
  const map = { '*.example.com': 'wild', 'example.com/docs': 'docs' };
  assert.equal(coveringSite('a.example.com', '/docs/x', map)?.value, 'docs');
  assert.equal(coveringSite('a.example.com', '/blog', map)?.value, 'wild');
});

test('coveringSite：同一網域下更長的路徑優先', () => {
  const map = { 'example.com': 'root', 'example.com/docs': 'docs', 'example.com/docs/api': 'api' };
  assert.equal(coveringSite('example.com', '/', map)?.value, 'root');
  assert.equal(coveringSite('example.com', '/docs/guide', map)?.value, 'docs');
  assert.equal(coveringSite('example.com', '/docs/api/v1', map)?.value, 'api');
});

test('coveringSite：port、大小寫與尾隨斜線', () => {
  const map = { 'Example.com:8080/docs': 'luna_pinyin' };
  // 呼叫端傳的是 location.pathname（不含 query），大小寫與 port 都要正規化。
  assert.equal(coveringSite('EXAMPLE.com', '/docs', map)?.value, 'luna_pinyin');
  assert.equal(coveringSite('EXAMPLE.com', '/docs/guide', map)?.value, 'luna_pinyin');
  assert.equal(coveringSite('EXAMPLE.com', '/other', map), null);
});
