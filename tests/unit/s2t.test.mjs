/**
 * 查碼用的簡→繁單字映射（src/lib/s2t.ts）。
 * 執行：node --experimental-strip-types --test tests/unit/s2t.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasSimplified, toTraditional, traditionalVariants } from '../../src/lib/s2t.ts';

test('常用簡體字轉成繁體', () => {
  assert.equal(toTraditional('体'), '體');
  assert.equal(toTraditional('国'), '國');
  assert.equal(toTraditional('学'), '學');
  assert.equal(toTraditional('说'), '說');
});

test('繁體、英文、數字與空白原樣保留', () => {
  assert.equal(toTraditional('體國學說'), '體國學說');
  assert.equal(toTraditional('你 好 123 abc'), '你 好 123 abc');
});

test('hasSimplified 只回報真的有對照的字', () => {
  assert.equal(hasSimplified('体'), true);
  assert.equal(hasSimplified('體'), false);
  assert.equal(hasSimplified('你 好'), false);
});


test('一簡對多繁：云／后／台／体 都列出候選', () => {
  const text = (value) => traditionalVariants(value).map((item) => item.text);
  assert.deepEqual(text('云'), ['雲', '云']);
  assert.deepEqual(text('后'), ['後', '后']);
  assert.ok(text('台').includes('臺'));
  assert.ok(text('台').includes('台'));
  assert.ok(text('台').includes('檯'));
  assert.deepEqual(text('体'), ['體', '体']);
});

test('詞組逐字展開，但最多 12 組', () => {
  const variants = traditionalVariants('头发');
  assert.ok(variants.some((item) => item.text === '頭髮'));
  assert.ok(variants.some((item) => item.text === '頭發'));
  assert.ok(variants.length <= 12);
});
