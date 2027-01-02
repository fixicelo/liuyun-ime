/**
 * symbols.yaml parser：分類、中文標籤與搜尋都要對得上真正的 Rime prelude。
 * 執行：node --experimental-strip-types --test tests/unit/symbols.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  filterSymbolCategories,
  parseSymbolCategories,
  symbolCount,
} from '../../src/lib/symbols.ts';

const file = readFileSync(new URL('../../public/engine/prelude/symbols.yaml', import.meta.url), 'utf8');
const categories = parseSymbolCategories(file);

test('解析出 symbols: 下的全部分類，而不是 punctuator', () => {
  assert.ok(categories.length >= 190, `分類只有 ${categories.length} 個`);
  assert.equal(categories[0].key, '/fh');
  assert.equal(categories[0].label, '符號、電腦');
  assert.ok(categories.some((item) => item.key === '/dn'));
  assert.ok(categories.some((item) => item.key === '/xq'));
  assert.ok(categories.some((item) => item.key === '/jt'));
  assert.ok(categories.some((item) => item.key === '/sx'));
  // punctuator 的 '<' 之類不能混進來。
  assert.ok(!categories.some((item) => item.key === '<'));
});

test('至少驗收要求的五個分類：key、中文標籤、符號陣列', () => {
  const expected = {
    '/fh': { label: '符號、電腦', first: '©' },
    '/dn': { label: '符號、電腦', first: '❖' },
    '/xq': { label: '象棋、麻將、色子、撲克', first: '♔' },
    '/jt': { label: '箭頭', first: '↑' },
    '/sx': { label: '數學', first: '±' },
  };
  for (const [key, info] of Object.entries(expected)) {
    const category = categories.find((item) => item.key === key);
    assert.ok(category, `缺少分類 ${key}`);
    assert.equal(category.label, info.label);
    assert.equal(category.symbols[0], info.first);
    assert.ok(category.symbols.length > 5, `${key} 的符號太少`);
  }
});

test('引號與逗號不會讓符號被切壞', () => {
  const sd = categories.find((item) => item.key === '/sd');
  assert.ok(sd);
  for (const symbol of ['ˉ', 'ˊ', 'ˇ', 'ˋ', 'ˆ', '˙', '˜', '〪', '〫', '〬', '〭']) {
    assert.ok(sd.symbols.includes(symbol), `/sd 缺少 ${symbol}`);
  }
  const punctuation = categories.find((item) => item.key === '/bd');
  assert.ok(punctuation);
  assert.ok(punctuation.symbols.includes('、'));
  assert.ok(punctuation.symbols.includes('。'));
});

test('搜尋中文標籤「箭頭」會回傳整個箭頭分類', () => {
  const result = filterSymbolCategories(categories, '箭頭');
  assert.equal(result.length, 1);
  assert.equal(result[0].key, '/jt');
  assert.equal(result[0].label, '箭頭');
  assert.ok(result[0].symbols.includes('→'));
});

test('搜尋符號本身會過濾格子', () => {
  const result = filterSymbolCategories(categories, '→');
  assert.ok(result.length >= 1);
  const jt = result.find((item) => item.key === '/jt');
  assert.ok(jt);
  assert.ok(jt.symbols.includes('→'));
  assert.ok(jt.symbols.every((symbol) => symbol.includes('→')));
});

test('搜尋類別 key（含／不含斜線）都可以', () => {
  assert.equal(filterSymbolCategories(categories, '/sx')[0].key, '/sx');
  assert.equal(filterSymbolCategories(categories, 'sx')[0].key, '/sx');
  assert.equal(filterSymbolCategories(categories, 'jt')[0].key, '/jt');
});

test('空搜尋回傳全部，回傳值是拷貝', () => {
  const all = filterSymbolCategories(categories, '   ');
  assert.equal(all.length, categories.length);
  assert.equal(symbolCount(all), symbolCount(categories));
  all[0].symbols.pop();
  all[0].label = '壞掉';
  assert.notEqual(categories[0].label, '壞掉');
  assert.ok(categories[0].symbols.length > all[0].symbols.length);
});

test('沒有 symbols: 或格式壞掉時回傳空陣列，不丟錯', () => {
  assert.deepEqual(parseSymbolCategories('patch: {}\n'), []);
  assert.deepEqual(parseSymbolCategories('symbols:\n  bad line\n'), []);
});

test('行內註解與單雙引號脫逸', () => {
  const yaml = [
    'patch:',
    '  symbols:',
    '#標籤',
    "    '/a': [ 'x,y', 'it''s', \"q\\\"z\", plain ] # 註解",
    "    '/b': [ ←, → ]",
    '  other:',
    "    '/c': [ 不該出現 ]",
  ].join('\n');
  const parsed = parseSymbolCategories(yaml);
  assert.deepEqual(parsed, [
    { key: '/a', label: '標籤', symbols: ['x,y', "it's", 'q"z', 'plain'] },
    { key: '/b', label: '標籤', symbols: ['←', '→'] },
  ]);
});
