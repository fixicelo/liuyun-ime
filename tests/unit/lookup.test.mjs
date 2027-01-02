/**
 * 查碼資料層（src/lib/lookup.ts）：
 * - 跳過 YAML header、解析 TAB 欄位、註解／空行／無碼行；
 * - 同詞多碼去重且保留順序；
 * - 方案 → 原始字典檔的映射（未知方案回空）；
 * - 查詢 trim、精確比對、空查詢回空。
 *
 * 執行：node --experimental-strip-types --test tests/unit/lookup.test.mjs
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  dictFilesForSchema,
  lookupCodes,
  lookupSchemaIds,
  parseRimeDict,
} from '../../src/lib/lookup.ts';

const SAMPLE = [
  '# Rime dictionary',
  '# encoding: utf-8',
  '---',
  'name: demo',
  'sort: by_weight',
  'columns:',
  '  - text',
  '  - code',
  '...',
  '你\tni',
  '你\tnei\t50%',
  '好\thao\t100%\tstem',
  '丁\tding\t99.93%',
  '丁\tzheng\t0.07%',
  '# 這是註解\t不該被當成詞',
  '   ',
  '---',
  '沒有 TAB 的 YAML 行',
  '詞\t',
  '\t空白詞',
  '詞\tci',
  '重複\tni',
  '重複\tni',
  '重複\tni2',
].join('\n');

test('跳過 `...` 之前的 YAML header，只解析後面的字典條目', () => {
  const text = ['你\theader', '---', 'name: demo', '...', '你\tni', '好\thao'].join('\n');
  const map = parseRimeDict(text);
  assert.deepEqual([...map.keys()], ['你', '好']);
  assert.deepEqual(map.get('你'), ['ni']);
});

test('沒有 `...` 時仍解析整份內容，但只收有 TAB 的條目', () => {
  const map = parseRimeDict(['name: demo', '你\tni', '沒有 TAB', '好\thao'].join('\n'));
  assert.deepEqual(map.get('你'), ['ni']);
  assert.deepEqual(map.get('好'), ['hao']);
  assert.equal(map.has('沒有 TAB'), false);
});

test('解析詞／碼與多個 TAB 欄位，忽略第三欄的 weight／stem', () => {
  const map = parseRimeDict(SAMPLE);
  assert.deepEqual(map.get('好'), ['hao']);
  assert.deepEqual(map.get('丁'), ['ding', 'zheng']);
});

test('同詞多碼去重、保留原始順序', () => {
  const map = parseRimeDict(SAMPLE);
  assert.deepEqual(map.get('你'), ['ni', 'nei']);
  assert.deepEqual(map.get('重複'), ['ni', 'ni2']);
});

test('註解、空白行、`---` 與無碼行都不會變成詞條', () => {
  const map = parseRimeDict(SAMPLE);
  assert.equal(map.has('# 這是註解'), false);
  assert.equal(map.has('---'), false);
  assert.equal(map.has('沒有 TAB 的 YAML 行'), false);
  assert.equal(map.has(''), false);
  assert.deepEqual(map.get('詞'), ['ci']);
});

test('CRLF 與頭尾空白正規化；詞或碼是空字串則跳過', () => {
  const map = parseRimeDict(['...', '  你\t ni  ', '詞\t', '\t碼', ''].join('\r\n'));
  assert.deepEqual(map.get('你'), ['ni']);
  assert.deepEqual([...map.keys()], ['你']);
});

test('空字串與只有 header 的內容回空 Map', () => {
  assert.equal(parseRimeDict('').size, 0);
  assert.equal(parseRimeDict('---\nname: demo\n...\n').size, 0);
});

test('查詢會 trim、精確比對，空查詢回空陣列', () => {
  const luna = parseRimeDict(SAMPLE);
  const dicts = [{ schema: 'luna_pinyin', entries: [luna] }];
  assert.deepEqual(lookupCodes('  你  ', dicts), [{ schema: 'luna_pinyin', codes: ['ni', 'nei'] }]);
  assert.deepEqual(lookupCodes('', dicts), []);
  assert.deepEqual(lookupCodes('   ', dicts), []);
  // 精確比對：不能用「你」查到「你好」。
  assert.deepEqual(lookupCodes('你', [{ schema: 'x', entries: [new Map([['你好', ['niha']]])] }]), []);
});

test('多方案分組：只有查到碼的方案出現，且同方案跨字典去重', () => {
  const dicts = [
    { schema: 'luna_pinyin', entries: [parseRimeDict(SAMPLE)] },
    { schema: 'terra_pinyin', entries: [new Map([['你', ['ni3']]])] },
    {
      schema: 'cangjie5',
      entries: [
        parseRimeDict('...\n你\tonf\n'),
        new Map([['你', ['onf', 'onf2']]]),
      ],
    },
    { schema: '沒查到', entries: [new Map([['好', ['hao']]])] },
  ];
  assert.deepEqual(lookupCodes('你', dicts), [
    { schema: 'luna_pinyin', codes: ['ni', 'nei'] },
    { schema: 'terra_pinyin', codes: ['ni3'] },
    { schema: 'cangjie5', codes: ['onf', 'onf2'] },
  ]);
});

test('方案 → 原始字典映射：朙月三方案共用、速成含 base、未知回空', () => {
  assert.deepEqual(dictFilesForSchema('luna_pinyin'), ['luna_pinyin.dict.yaml']);
  assert.deepEqual(dictFilesForSchema('luna_pinyin_fluency'), ['luna_pinyin.dict.yaml']);
  assert.deepEqual(dictFilesForSchema('luna_quanpin'), ['luna_pinyin.dict.yaml']);
  assert.deepEqual(dictFilesForSchema('terra_pinyin'), ['terra_pinyin.dict.yaml']);
  assert.deepEqual(dictFilesForSchema('stroke'), ['stroke.dict.yaml']);
  assert.deepEqual(dictFilesForSchema('cangjie5'), [
    'cangjie5.dict.yaml',
    'cangjie5.base.dict.yaml',
  ]);
  assert.deepEqual(dictFilesForSchema('cangjie5_express'), [
    'cangjie5.dict.yaml',
    'cangjie5.base.dict.yaml',
  ]);
  assert.deepEqual(dictFilesForSchema('quick5'), [
    'quick5.dict.yaml',
    'quick5.supplement.dict.yaml',
    'cangjie5.base.dict.yaml',
  ]);
  assert.deepEqual(dictFilesForSchema('double_pinyin'), []);
  assert.deepEqual(dictFilesForSchema('bopomofo'), []);
  assert.deepEqual(dictFilesForSchema(''), []);
});

test('映射回傳的是拷貝，呼叫端改動不會污染常數', () => {
  const files = dictFilesForSchema('luna_pinyin');
  files.push('壞掉的檔案');
  assert.deepEqual(dictFilesForSchema('luna_pinyin'), ['luna_pinyin.dict.yaml']);
});

test('每個映射到的字典檔都真的 bundled 在 public/engine/source', () => {
  for (const id of lookupSchemaIds()) {
    const files = dictFilesForSchema(id);
    assert.ok(files.length > 0, `${id} 沒有字典檔`);
    for (const file of files) {
      const url = new URL(`../../public/engine/source/${file}`, import.meta.url);
      assert.ok(existsSync(url), `${id} 的 ${file} 不存在`);
    }
  }
});

test('實際字典：朙月拼音的「你」是 ni、倉頡五代是 onf', () => {
  const source = (file) =>
    parseRimeDict(
      readFileSync(new URL(`../../public/engine/source/${file}`, import.meta.url), 'utf8'),
    );

  const luna = source('luna_pinyin.dict.yaml');
  assert.deepEqual(luna.get('你'), ['ni']);
  // 多音字保留多個碼（例：丁 ding／zheng）。
  assert.ok((luna.get('丁') ?? []).length >= 2);

  const cangjie = source('cangjie5.base.dict.yaml');
  assert.deepEqual(cangjie.get('你'), ['onf']);

  const stroke = source('stroke.dict.yaml');
  assert.ok((stroke.get('你') ?? []).length >= 2, '五筆畫的「你」應該有多個碼');
});


test('quick5 顯示速成首尾碼，不是完整倉頡碼', () => {
  const cangjie = new Map([['你', ['onf']]]);
  const quick = lookupCodes('你', [{ schema: 'quick5', entries: [cangjie] }]);
  assert.deepEqual(quick, [{ schema: 'quick5', codes: ['of'] }]);
  const full = lookupCodes('你', [{ schema: 'cangjie5', entries: [cangjie] }]);
  assert.deepEqual(full, [{ schema: 'cangjie5', codes: ['onf'] }]);
  const express = lookupCodes('你', [{ schema: 'cangjie5_express', entries: [cangjie] }]);
  assert.deepEqual(express, [{ schema: 'cangjie5_express', codes: ['of'] }]);
});

test('詞典只有單字時，詞會逐字組碼', () => {
  const entries = new Map([
    ['你', ['ni']],
    ['好', ['hao']],
  ]);
  const groups = lookupCodes('你好', [{ schema: 'luna_pinyin', entries: [entries] }]);
  assert.deepEqual(groups, [
    { schema: 'luna_pinyin', codes: ['ni hao'], composed: true },
  ]);
});

test('詞典真的收錄詞時優先使用詞碼，不標逐字組合', () => {
  const entries = new Map([
    ['你好', ['ni hao']],
    ['你', ['ni']],
    ['好', ['hao']],
  ]);
  const groups = lookupCodes('你好', [{ schema: 'luna_pinyin', entries: [entries] }]);
  assert.deepEqual(groups, [{ schema: 'luna_pinyin', codes: ['ni hao'] }]);
});

test('逐字組合遇到缺字就不硬湊', () => {
  const entries = new Map([['你', ['ni']]]);
  const groups = lookupCodes('你好', [{ schema: 'luna_pinyin', entries: [entries] }]);
  assert.deepEqual(groups, []);
});
