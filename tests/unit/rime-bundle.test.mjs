/**
 * 「整份 /rime」檔案包的純格式／路徑安全測試（src/lib/rime-bundle.ts）。
 *
 * 這裡不碰 worker 或 DOM，只驗：
 * - path 不得是絕對路徑、不得含 `..`／`.` 段或空段；
 * - build/、sync/ 與下載方案二進位會被排除，*.userdb 仍可帶走；
 * - base64 長度估算與 JSON round-trip；
 * - 匯入前的版本、重複路徑、大小上限與錯誤碼；
 * - lua 政策：匯入預設剝除 `.lua` 並回報 strippedLua。
 *
 * 執行：node --experimental-strip-types --test tests/unit/rime-bundle.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RIME_BUNDLE_MAX_FILES,
  buildRimeBundle,
  estimateBase64Bytes,
  isRimeBundleExcludedPath,
  normalizeRimeBundlePath,
  serializeRimeBundle,
  validateRimeBundle,
  validateRimeBundlePath,
} from '../../src/lib/rime-bundle.ts';

const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');

test('路徑：合法的 /rime 相對路徑', () => {
  const paths = [
    'custom_phrase.txt',
    'default.custom.yaml',
    'luna_pinyin.custom.yaml',
    'cin_quick.schema.yaml',
    'opencc/t2hk.json',
    'dict/foo.dict.yaml',
    'foo..bar.txt',
    '.userdb/000003.log',
  ];
  for (const path of paths) {
    assert.deepEqual(validateRimeBundlePath(path), { ok: true, path }, path);
    assert.equal(normalizeRimeBundlePath(path), path, path);
  }
});

test('路徑：絕對路徑、`..`、`.`、空段與 Windows 分隔線都拒絕', () => {
  const bad = [
    '',
    '/',
    '/rime/custom_phrase.txt',
    '../custom_phrase.txt',
    'a/../b',
    'a/./b',
    'a//b',
    'foo/',
    'foo/..',
    'C:\\Rime\\custom_phrase.txt',
    'a\\b',
    'custom_phrase.txt ',
    ' custom_phrase.txt',
    'a?b',
    'a\u0000b',
  ];
  for (const path of bad) {
    const result = validateRimeBundlePath(path);
    assert.equal(result.ok, false, `${JSON.stringify(path)} 應被拒絕`);
    assert.equal(normalizeRimeBundlePath(path), null, `${JSON.stringify(path)} 應回 null`);
  }
  assert.equal(validateRimeBundlePath(123).ok, false);
  assert.equal(validateRimeBundlePath(null).ok, false);
  assert.equal(validateRimeBundlePath('a'.repeat(513)).ok, false);
});

test('排除：build/、sync/、二進位與 .DS_Store；*.userdb 保留', () => {
  for (const path of [
    'build/luna_pinyin.table.bin',
    'build/luna_pinyin.schema.yaml',
    'sync/uuid/installation.yaml',
    'foo.bin',
    'foo.table.bin',
    'foo.prism.bin',
    'foo.reverse.bin',
    'foo.gram',
    'foo.ocd2',
    '.DS_Store',
  ]) {
    assert.equal(isRimeBundleExcludedPath(path), true, path);
  }
  for (const path of [
    'custom_phrase.txt',
    'default.custom.yaml',
    'opencc/t2hk.json',
    'dict/foo.dict.yaml',
    'foo.userdb/000003.log',
  ]) {
    assert.equal(isRimeBundleExcludedPath(path), false, path);
  }
});

test('base64：估算解碼 bytes，拒絕長度或 padding 不合法', () => {
  assert.equal(estimateBase64Bytes(''), 0);
  assert.equal(estimateBase64Bytes('YQ=='), 1);
  assert.equal(estimateBase64Bytes('YWI='), 2);
  assert.equal(estimateBase64Bytes('YWJj'), 3);
  assert.equal(estimateBase64Bytes(b64('瀏覽器\tliulanqi\n')), Buffer.byteLength('瀏覽器\tliulanqi\n'));
  for (const bad of ['abc', 'aGVsbG8', 'aGVs bG8=', 'a===', '====', 'YQ===', null, undefined, 42]) {
    assert.equal(estimateBase64Bytes(bad), null, String(bad));
  }
});

test('序列化：build → JSON → validate 的 round-trip 保持順序與 bytes', () => {
  const files = [
    { path: 'custom_phrase.txt', data: b64('瀏覽器\tliulanqi\n') },
    { path: 'opencc/t2hk.json', data: '' },
  ];
  const bundle = buildRimeBundle(files, '2026-12-12T00:00:00.000Z');
  assert.equal(bundle.version, 1);
  assert.equal(bundle.exportedAt, '2026-12-12T00:00:00.000Z');
  assert.deepEqual(bundle.files, files);

  const text = serializeRimeBundle(bundle);
  assert.match(text, /"version": 1/);
  const result = validateRimeBundle(JSON.parse(text));
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.deepEqual(result.files.map((file) => file.path), files.map((file) => file.path));
  assert.deepEqual(result.files, files);
  assert.equal(result.totalBytes, Buffer.byteLength('瀏覽器\tliulanqi\n'));
  assert.equal(result.bundle.exportedAt, '2026-12-12T00:00:00.000Z');
  assert.notEqual(result.files, files, 'validate 應回傳新的陣列，不直接外洩輸入');
});

test('validate：版本、files 陣列、空包與非物件都給明確錯誤碼', () => {
  assert.equal(validateRimeBundle(null).ok, false);
  assert.equal(validateRimeBundle([]).ok, false);
  assert.equal(validateRimeBundle('bundle').ok, false);

  const version = validateRimeBundle({ version: 2, files: [{ path: 'a.txt', data: '' }] });
  assert.equal(version.ok, false);
  if (!version.ok) {
    assert.equal(version.error.code, 'unsupported-version');
    assert.equal(version.error.version, 2);
  }
  const files = validateRimeBundle({ version: 1, files: 'nope' });
  assert.equal(files.ok, false);
  if (!files.ok) assert.equal(files.error.code, 'invalid-files');
  const empty = validateRimeBundle({ version: 1, files: [] });
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.equal(empty.error.code, 'empty-bundle');
});

test('validate：壞路徑、排除路徑、重複路徑與壞 base64 都先擋下', () => {
  const path = validateRimeBundle({ version: 1, files: [{ path: '../x.txt', data: '' }] });
  assert.equal(path.ok, false);
  if (!path.ok) {
    assert.equal(path.error.code, 'invalid-path');
    assert.equal(path.error.path, '../x.txt');
    assert.match(path.error.reason ?? '', /"\.\." segment/);
  }

  const excluded = validateRimeBundle({
    version: 1,
    files: [{ path: 'build/luna_pinyin.table.bin', data: '' }],
  });
  assert.equal(excluded.ok, false);
  if (!excluded.ok) assert.equal(excluded.error.code, 'excluded-path');

  const duplicate = validateRimeBundle({
    version: 1,
    files: [
      { path: 'custom_phrase.txt', data: '' },
      { path: 'custom_phrase.txt', data: '' },
    ],
  });
  assert.equal(duplicate.ok, false);
  if (!duplicate.ok) assert.equal(duplicate.error.code, 'duplicate-path');

  const base64 = validateRimeBundle({
    version: 1,
    files: [{ path: 'custom_phrase.txt', data: 'not base64!' }],
  });
  assert.equal(base64.ok, false);
  if (!base64.ok) assert.equal(base64.error.code, 'invalid-base64');
});

test('validate：檔案數、單檔與總大小上限可以覆寫，且回報 limit', () => {
  const many = validateRimeBundle(
    {
      version: 1,
      files: [
        { path: 'a.txt', data: '' },
        { path: 'b.txt', data: '' },
      ],
    },
    { maxFiles: 1 },
  );
  assert.equal(many.ok, false);
  if (!many.ok) {
    assert.equal(many.error.code, 'too-many-files');
    assert.equal(many.error.limit, 1);
  }

  const bigFile = validateRimeBundle(
    { version: 1, files: [{ path: 'a.txt', data: 'YWJj' }] },
    { maxFileBytes: 2 },
  );
  assert.equal(bigFile.ok, false);
  if (!bigFile.ok) {
    assert.equal(bigFile.error.code, 'file-too-large');
    assert.equal(bigFile.error.path, 'a.txt');
    assert.equal(bigFile.error.limit, 2);
  }

  const bigTotal = validateRimeBundle(
    {
      version: 1,
      files: [
        { path: 'a.txt', data: 'YWJj' },
        { path: 'b.txt', data: 'YWJj' },
      ],
    },
    { maxTotalBytes: 5 },
  );
  assert.equal(bigTotal.ok, false);
  if (!bigTotal.ok) {
    assert.equal(bigTotal.error.code, 'bundle-too-large');
    assert.equal(bigTotal.error.limit, 5);
  }

  assert.ok(RIME_BUNDLE_MAX_FILES > 0);
});

test('lua 政策：匯入預設剝除 .lua 並回報 strippedLua；keepLua 可保留', () => {
  const input = {
    version: 1,
    files: [
      { path: 'custom_phrase.txt', data: b64('a') },
      { path: 'lua/foo.lua', data: b64('b') },
      { path: 'rime.lua', data: b64('c') },
      { path: 'FOO.LUA', data: b64('d') },
    ],
  };
  const stripped = validateRimeBundle(input);
  assert.equal(stripped.ok, true);
  if (!stripped.ok) return;
  assert.deepEqual(stripped.files.map((file) => file.path), ['custom_phrase.txt']);
  assert.deepEqual(stripped.strippedLua, ['lua/foo.lua', 'rime.lua', 'FOO.LUA']);
  assert.equal(stripped.bundle.files.length, 1);
  assert.equal(stripped.totalBytes, Buffer.byteLength('a'), 'totalBytes 只計保留檔案');

  const kept = validateRimeBundle(input, { keepLua: true });
  assert.equal(kept.ok, true);
  if (!kept.ok) return;
  assert.equal(kept.files.length, 4);
  assert.deepEqual(kept.strippedLua, []);
});

test('lua 政策：整包只有 .lua 時視為無可匯入', () => {
  const only = validateRimeBundle({ version: 1, files: [{ path: 'rime.lua', data: b64('x') }] });
  assert.equal(only.ok, false);
  if (!only.ok) assert.equal(only.error.code, 'empty-bundle');
});
