/**
 * 方案目錄（label／hint／tag／description／warnings）的英文覆蓋。
 *
 * 使用者切換 English 後，welcome 的 plan list 同 options 的輸入方案頁都要
 * 見到英文方案名／說明；呢度直接驗 SCHEMA_CATALOG 的每一條字串都查得到
 * 英譯，唔會再跌返中文原文（亦唔會漏咗新加入的方案）。
 *
 * 執行：node --experimental-strip-types --test tests/unit/schema-i18n.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SCHEMA_CATALOG } from '../../src/lib/schema-packs.ts';
import { translateText } from '../../src/lib/i18n.ts';

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/;

function stringsOf(schema) {
  return [
    ['label', schema.label],
    ['hint', schema.hint],
    ...(schema.tags ?? []).map((value) => ['tag', value]),
    ['description', schema.description],
    ...(schema.warnings ?? []).map((value) => ['warning', value]),
  ].filter(([, value]) => typeof value === 'string' && value.length > 0);
}

test('SCHEMA_CATALOG 的每個字典字串都有英文翻譯，英文介面不會殘留中文', () => {
  const missing = [];
  for (const schema of SCHEMA_CATALOG) {
    for (const [kind, value] of stringsOf(schema)) {
      if (!CJK.test(value)) continue; // 例如 X-SAMPA 本身唔需要翻譯
      const translated = translateText(value, 'en');
      if (translated === value) missing.push(`${schema.id} ${kind}: ${value}`);
      if (CJK.test(translated)) missing.push(`${schema.id} ${kind}: 英譯仍含中文 ${translated}`);
    }
  }
  assert.deepEqual(missing, []);
});

test('方案目錄常用字串的英文樣本', () => {
  assert.equal(translateText('注音', 'en'), 'Bopomofo');
  assert.equal(translateText('速成', 'en'), 'Quick');
  assert.equal(translateText('注音（ㄅㄆㄇ）', 'en'), 'Bopomofo (Zhuyin)');
  assert.equal(translateText('漢語拼音', 'en'), 'Hanyu Pinyin');
  assert.equal(translateText('注音符號輸入，採用「大千式」鍵盤排列。', 'en'), 'Bopomofo (Zhuyin) input with the Da-qian keyboard layout.');
  assert.equal(translateText('繁體・並擊', 'en'), 'Traditional · Chorded');
});

test('方案目錄字串的簡體介面保持可讀（toSimplified 轉字，不當成英文查）', () => {
  assert.equal(translateText('注音符號輸入，採用「大千式」鍵盤排列。', 'zh-Hans'), '注音符号输入，采用「大千式」键盘排列。');
});
