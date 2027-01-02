/**
 * .cin 匯入的純函式測試：解析、編碼偵測、Rime schema／dict 產生。
 * 不需要瀏覽器或 WASM。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  buildCinRime,
  cinSchemaId,
  cinToRimeFiles,
  decodeCinFile,
  parseCin,
} from '../../src/lib/cin-import.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => fs.readFileSync(path.join(here, '../fixtures/cin', name));
const qcodeBytes = fixture('qcode-sample.cin');
const qcodeText = qcodeBytes.toString('utf8');

test('解析 QCode 範例：標頭、編碼、重複與順序', () => {
  const decoded = decodeCinFile(qcodeBytes);
  assert.equal(decoded.encoding, 'UTF-8');
  const table = parseCin(decoded.text, 'qcode-sample.cin');
  assert.equal(table.ename, 'Qcode');
  assert.equal(table.cname, '快碼');
  assert.equal(table.selkey, '!@#$%^&*()');
  assert.equal(table.alphabet.includes('['), true);
  assert.equal(table.alphabet.includes(';'), true);
  assert.equal(table.alphabet.includes('1'), true);
  assert.equal(table.alphabet.includes('\\'), true);
  assert.equal(table.maxCodeLength, 3);
  // 重複的「h7 巷」只留一次。
  assert.equal(table.entries.filter((entry) => entry.code === 'h7').length, 2);
  // `//` 是 `/` 鍵的兩碼編碼，不是註解。
  assert.deepEqual(
    table.entries.find((entry) => entry.text === '乒'),
    { code: '//', text: '乒' },
  );
  assert.deepEqual(table.entries.slice(0, 3), [
    { code: 'sss', text: '§' },
    { code: '=-', text: '±' },
    { code: '.1.', text: '÷' },
  ]);
  assert.ok(table.warnings.some((warning) => warning.includes('重複')));
});

test('Big5 碼表自動偵測並解碼', () => {
  const decoded = decodeCinFile(fixture('big5-sample.cin'));
  assert.equal(decoded.encoding, 'Big5');
  const table = parseCin(decoded.text, 'big5-sample.cin');
  assert.equal(table.cname, '快碼');
  assert.equal(table.entries.length, 2);
  assert.equal(table.entries[0]?.text, '人');
});

test('產生 schema/dict：id、字母、選字鍵與原表順序', () => {
  const built = cinToRimeFiles(qcodeBytes, 'qcode-sample.cin', 'test fixture');
  assert.equal(built.schemaId, 'cin_qcode');
  assert.equal(built.name, '快碼');
  assert.equal(built.encoding, 'UTF-8');
  assert.deepEqual(built.files.map((file) => file.name), ['cin_qcode.schema.yaml', 'cin_qcode.dict.yaml']);

  const schema = parse(built.schemaYaml);
  assert.equal(schema.schema.schema_id, 'cin_qcode');
  assert.equal(schema.schema.name, '快碼');
  assert.equal(schema.speller.alphabet, built.alphabet);
  assert.equal(schema.speller.alphabet.includes('\\'), true);
  assert.equal(schema.speller.max_code_length, 3);
  assert.equal(schema.translator.dictionary, 'cin_qcode');
  assert.equal(schema.menu.alternative_select_keys, '!@#$%^&*()');
  assert.equal(schema.key_binder?.bindings.length, 10);
  assert.deepEqual(schema.key_binder?.bindings[0], { when: 'has_menu', accept: 'Shift+1', send: '!' });
  assert.deepEqual(schema.key_binder?.bindings[9], { when: 'has_menu', accept: 'Shift+0', send: ')' });
  assert.deepEqual(schema.engine.filters, ['simplifier', 'uniquifier']);

  const dataLines = built.dictYaml.split('\n').filter((line) => line && !line.startsWith('#') && !line.startsWith('-') && !line.startsWith(' ') && !line.endsWith('---') && line !== '...');
  const h7 = dataLines.filter((line) => line.endsWith('\th7\t100000') || line.includes('\th7\t'));
  assert.deepEqual(h7.map((line) => line.split('\t')[0]), ['巷', '芑']);
  const h7Weights = dataLines.filter((line) => line.includes('\th7\t')).map((line) => Number(line.split('\t')[2]));
  assert.deepEqual(h7Weights, [100000, 99999]);
  assert.ok(dataLines.includes('仍然\tabc\t100000'));
});

test('常用字優先會重排同碼候選，連打開啟 enable_sentence', () => {
  const decoded = decodeCinFile(qcodeBytes);
  const table = parseCin(decoded.text, 'qcode-sample.cin');
  const plain = buildCinRime(table);
  const prioritized = buildCinRime(table, { frequency: true, sentence: true });
  assert.equal(plain.sentence, false);
  assert.equal(prioritized.sentence, true);
  assert.match(prioritized.schemaYaml, /enable_sentence: true/);
  const rowsFor = (result, code) => result.dictYaml
    .split('\n')
    .filter((line) => line.includes(`\t${code}\t`))
    .map((line) => line.split('\t')[0]);
  assert.deepEqual(rowsFor(plain, '['), ['寸', '的']);
  assert.deepEqual(rowsFor(prioritized, '['), ['的', '寸']);
  assert.deepEqual(rowsFor(plain, 'sss'), ['§', '彎']);
  assert.deepEqual(rowsFor(prioritized, 'sss'), ['彎', '§']);
});

test('沒有數字編碼時沿用預設 1–0 選字，不產生 key_binder', () => {
  const table = parseCin('%ename Letters\n%cname 字母\n%chardef begin\nab 人\ncd 丁\n%chardef end\n', 'letters.cin');
  assert.equal(table.encoding, 'UTF-8');
  const built = buildCinRime(table);
  const schema = parse(built.schemaYaml);
  assert.equal(schema.menu.alternative_select_keys, undefined);
  assert.equal(schema.key_binder, undefined);
});

test('大寫編碼轉小寫並提示', () => {
  const table = parseCin('%ename Upper\n%chardef begin\nAB 人\n%chardef end\n', 'upper.cin');
  assert.equal(table.entries[0]?.code, 'ab');
  assert.ok(table.warnings.some((warning) => warning.includes('小寫')));
  assert.equal(cinSchemaId(table), 'cin_upper');
});

test('第三欄註解會被忽略，片語會保留', () => {
  const table = parseCin(
    '%ename Notes\n%chardef begin\naai1 噯 # 300\nab 你 好\n%chardef end\n',
    'notes.cin',
  );
  assert.deepEqual(table.entries, [
    { code: 'aai1', text: '噯' },
    { code: 'ab', text: '你好' },
  ]);
});

test('不是 .cin 或沒有條目時給出可行動的錯誤', () => {
  assert.throws(() => parseCin('hello world', 'bad.cin'), /%chardef/);
  assert.throws(() => parseCin('%chardef begin\n%chardef end\n', 'empty.cin'), /沒有任何條目/);
});
