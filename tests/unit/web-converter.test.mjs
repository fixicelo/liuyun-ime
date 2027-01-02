/**
 * web/converter-core.js 的單元測試。
 * 轉換器在瀏覽器裡用 classic script 載入，和在 Node 裡 import 一樣都掛在
 * globalThis.ConverterCore；這裡驗證它和真正的匯入器規則同步，而且不會
 * 被惡意 recipe 拖死。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readZip } from '../../src/lib/zip-read.ts';
import '../../web/converter-core.js';

const {
  LIMITS, parseRepoInput, parseRecipe, selectFiles,
  globMatches, compileGlob, importablePath, buildZip, isLicense,
} = globalThis.ConverterCore;

const file = (name, size = 10) => ({ name, size });

test('parseRepoInput 接受 owner/repo、@branch 與 GitHub 網址，拒絕亂七八糟的輸入', () => {
  assert.deepEqual(parseRepoInput('iDvel/rime-ice'), { owner: 'iDvel', repo: 'rime-ice', ref: '' });
  assert.deepEqual(parseRepoInput('iDvel/rime-ice@main'), { owner: 'iDvel', repo: 'rime-ice', ref: 'main' });
  assert.deepEqual(parseRepoInput('https://github.com/iDvel/rime-ice/tree/feature'), {
    owner: 'iDvel', repo: 'rime-ice', ref: 'feature',
  });
  assert.deepEqual(parseRepoInput('https://github.com/iDvel/rime-ice'), { owner: 'iDvel', repo: 'rime-ice', ref: '' });
  assert.deepEqual(parseRepoInput('https://github.com/iDvel/rime-ice.git'), { owner: 'iDvel', repo: 'rime-ice', ref: '' });
  for (const bad of ['', 'foo', 'a/b/c/d/e', 'https://gitlab.com/a/b', 'https://github.com/a/b/tree/x/y', 'a/b@']) {
    assert.throws(() => parseRepoInput(bad), `應該拒絕：${bad}`);
  }
});

test('glob 支援 **、*、?、[]，而且不會目錄名稱切一半', () => {
  assert.equal(globMatches('**/*.yaml', 'a.yaml'), true);
  assert.equal(globMatches('**/*.yaml', 'x/y/a.yaml'), true);
  assert.equal(globMatches('*.yaml', 'x/a.yaml'), false);
  assert.equal(globMatches('*.yaml', 'a.yaml'), true);
  assert.equal(globMatches('cn_dicts/*.dict.yaml', 'cn_dicts/base.dict.yaml'), true);
  assert.equal(globMatches('cn_dicts/*.dict.yaml', 'cn_dicts/sub/base.dict.yaml'), false);
  assert.equal(globMatches('cn_dicts/**.dict.yaml', 'cn_dicts/sub/base.dict.yaml'), true);
  assert.equal(globMatches('a?c.txt', 'abc.txt'), true);
  assert.equal(globMatches('a[bc]d.txt', 'abd.txt'), true);
  assert.equal(globMatches('a[!b]d.txt', 'abd.txt'), false);
  assert.equal(globMatches('**/ab/**/cd.yaml', 'x/ab/y/z/cd.yaml'), true);
});

test('glob 對病態 pattern 是線性的，不會卡住（原本的 RegExp 版會 backtrack）', () => {
  const started = Date.now();
  assert.equal(globMatches('**/'.repeat(18) + 'nope', 'a/'.repeat(200) + 'x'), false);
  assert.ok(Date.now() - started < 1000, '應該在 1 秒內完成');
  assert.throws(() => compileGlob('x'.repeat(LIMITS.maxPatternLength + 1)));
});

test('parseRecipe：block scalar、縮排清單、跨行 flow list 都能讀', () => {
  const block = parseRecipe([
    'schema: foo',
    'install_files:',
    '  - cn_dicts/*.dict.yaml',
    '  - "opencc/*.txt"   # 這行註解要拿掉',
    'provides:',
    '  - should-not-be-used',
  ].join('\n'));
  assert.deepEqual(block, ['cn_dicts/*.dict.yaml', 'opencc/*.txt']);

  const flow = parseRecipe('install_files: [a.yaml,\n  b.yaml,\n  "c,d.yaml"]\n');
  assert.deepEqual(flow, ['a.yaml', 'b.yaml', 'c,d.yaml']);

  const scalar = parseRecipe('install_files: |\n  x/*.yaml\n  y/*.txt\n');
  assert.deepEqual(scalar, ['x/*.yaml', 'y/*.txt']);
  assert.deepEqual(parseRecipe('schema: nothing_here\n'), []);
});

test('selectFiles 原樣收下 recipe 的檔案（含全域設定、補丁、內建 schema、Lua），只擋不安全路徑', () => {
  const listing = [
    file('my.schema.yaml'), file('my.dict.yaml'),
    file('default.yaml'), file('user.custom.yaml'), file('luna_pinyin.schema.yaml'),
    file('opencc/emoji.json'), file('licenses/LICENSE'), file('plug.lua', 20),
    file('dicts/中文 詞.dict.yaml'), file('../evil.yaml'), file('/abs.yaml'),
  ];
  const picked = selectFiles(listing, ['**/*']);
  assert.deepEqual(picked.files.map((f) => f.name).sort(), [
    'default.yaml', 'dicts/中文 詞.dict.yaml', 'licenses/LICENSE', 'luna_pinyin.schema.yaml',
    'my.dict.yaml', 'my.schema.yaml', 'opencc/emoji.json', 'plug.lua', 'user.custom.yaml',
  ]);
  assert.deepEqual(picked.excluded, { unsafe: ['../evil.yaml', '/abs.yaml'] });
  assert.equal(picked.usedRecipe, true);

  // 沒被 pattern 對到的 LICENSE 也一律附上；其他未對到的檔案不硬塞。
  const partial = selectFiles(listing, ['my.*.yaml']);
  assert.deepEqual(partial.files.map((f) => f.name).sort(), [
    'licenses/LICENSE', 'my.dict.yaml', 'my.schema.yaml',
  ]);
  assert.equal(partial.usedRecipe, true);
});

test('selectFiles 沒有 recipe 時只收 Rime 資料檔（不硬塞 README、圖片等）', () => {
  const listing = [
    file('my.schema.yaml'), file('my.dict.yaml'), file('x.lua'), file('LICENSE'),
    file('README.md'), file('.github/workflows/ci.yml'), file('assets/shot.png'),
  ];
  const picked = selectFiles(listing, []);
  assert.deepEqual(picked.files.map((f) => f.name).sort(), [
    'LICENSE', 'my.dict.yaml', 'my.schema.yaml', 'x.lua',
  ]);
  assert.equal(picked.usedRecipe, false);
});

test('selectFiles 在挑選時就套用匯入器的檔案數與大小上限', () => {
  const many = Array.from({ length: LIMITS.maxFiles + 1 }, (_, i) => file(`d${i}.yaml`));
  assert.throws(() => selectFiles(many, []), /檔案太多/);
  assert.throws(() => selectFiles([file('big.dict.yaml', LIMITS.maxFileBytes + 1)], []), /檔案太大/);
  assert.throws(() => selectFiles([
    file('a.dict.yaml', LIMITS.maxFileBytes), file('b.dict.yaml', LIMITS.maxFileBytes),
    file('c.dict.yaml', LIMITS.maxFileBytes), file('d.dict.yaml', LIMITS.maxFileBytes),
    file('e.dict.yaml', 1),
  ], []), /總量太大/);
  assert.equal(selectFiles([file('version.yaml')], ['*.yaml']).files.length, 1);
});

test('importablePath 與 worker 的 safeRelativePath 規則一致', () => {
  assert.equal(importablePath('a/b.yaml'), 'a/b.yaml');
  assert.equal(importablePath('空 格.yaml'), '空 格.yaml');
  assert.equal(importablePath('dicts/中文 詞.dict.yaml'), 'dicts/中文 詞.dict.yaml');
  for (const bad of ['/abs.yaml', 'a\\b.yaml', '../x.yaml', 'a/../x.yaml', 'a//b.yaml', './x.yaml', 'C:/x.yaml', 'a\0b.yaml']) {
    assert.equal(importablePath(bad), null, `應該拒絕：${bad}`);
  }
  assert.equal(isLicense('LICENSE'), true);
  assert.equal(isLicense('docs/LICENSE-MIT'), true);
});

test('buildZip 產生的 zip 可以通過真正的 readZip 並保留內容', async () => {
  const enc = new TextEncoder();
  const entries = [
    { name: 'my.schema.yaml', data: enc.encode('schema: my\n') },
    { name: 'cn_dicts/words.dict.yaml', data: enc.encode('字\n'.repeat(50)) },
  ];
  const blob = await buildZip(entries);
  const parsed = await readZip(new Uint8Array(await blob.arrayBuffer()));
  assert.deepEqual(parsed.map((e) => e.name).sort(), entries.map((e) => e.name).sort());
  for (const entry of entries) {
    const got = parsed.find((e) => e.name === entry.name);
    const dec = new TextDecoder().decode(got.bytes);
    assert.equal(dec, new TextDecoder().decode(entry.data));
  }
});
