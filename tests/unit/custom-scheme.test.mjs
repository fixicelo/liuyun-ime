/**
 * 自訂方案安裝入口的單元測試（src/lib/custom-scheme.ts）。
 *
 * 現行政策（使用者要求：原本 zip 有什麼就收什麼）：
 * - 方案包裡的檔案原樣 persist：default.yaml、*.custom.yaml、內建／套件方案的
 *   <id>.schema.yaml、Lua、LICENSE 都收；不再有所謂的「保留檔名」整包拒絕。
 * - schema id 撞內建／套件／已安裝方案、同名重裝，都照樣 persist／install；
 *   同路徑覆蓋與否由 options 頁的覆蓋確認框（現有內容／新內容）決定。
 * - 只有 schema id 格式不合法（無法安全組出檔案路徑）的才略過；整包沒有可用 id 才拒絕。
 * - 多 schema 方案包以包內 default.yaml 的 schema_list 順序決定主方案。
 * - Lua：網路下載（未傳 keepLua）剔除；本機 zip（keepLua: true）保留。
 *
 * 執行：node --experimental-strip-types --test tests/unit/custom-scheme.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installCustomSchemeEntries } from '../../src/lib/custom-scheme.ts';

const encoder = new TextEncoder();
const entry = (file, content = 'x') => ({ file, content: encoder.encode(content) });

/** yaml 內容要能解析出方案名稱；失敗也無妨（name 會退回 id）。 */
const schemaYaml = (id, name = id) =>
  `# Rime schema\nschema:\n  schema_id: ${id}\n  name: ${name}\n`;

function makeHooks(extra = {}) {
  const calls = { persisted: [], installed: [], progress: [] };
  const hooks = {
    onProgress: (text) => calls.progress.push(text),
    persist: async (request) => {
      calls.persisted.push(request);
    },
    install: async (schemaId) => {
      calls.installed.push(schemaId);
    },
    ...extra,
  };
  return { hooks, calls };
}

test('本機 zip：default.yaml、補丁、內建 schema、Lua、LICENSE 全部原樣 persist', async () => {
  const { hooks, calls } = makeHooks();
  const entries = [
    entry('default.yaml', 'schema_list:\n  - schema: rime_ice\n'),
    entry('rime_ice.schema.yaml', schemaYaml('rime_ice', '霧凇拼音')),
    entry('rime_ice.dict.yaml', 'a\t1'),
    entry('double_pinyin.schema.yaml', schemaYaml('double_pinyin', '双拼')),
    entry('luna_pinyin.schema.yaml', schemaYaml('luna_pinyin')),
    entry('rime_ice.custom.yaml', 'patch:\n  schema_list: []\n'),
    entry('lua/prompt.lua', 'print(1)'),
    entry('LICENSE', 'MIT'),
  ];
  const result = await installCustomSchemeEntries(entries, hooks, { keepLua: true });
  assert.equal(result.schemaId, 'rime_ice');
  assert.equal(result.name, '霧凇拼音');
  assert.equal(result.fileCount, entries.length);
  assert.deepEqual(result.strippedLua, []);
  assert.equal(calls.persisted.length, 1);
  assert.equal(calls.installed.length, 1);
  assert.equal(calls.installed[0], 'rime_ice');
  const group = calls.persisted[0].groups[0];
  assert.deepEqual(
    group.files.map((file) => file.name),
    entries.map((item) => item.file),
  );
  assert.deepEqual(group.schemas.map((schema) => schema.id), ['rime_ice', 'double_pinyin', 'luna_pinyin']);
});

test('主方案：以 default.yaml 的 schema_list 第一項為先，否則照檔案順序', async () => {
  const { hooks, calls } = makeHooks();
  const declared = await installCustomSchemeEntries(
    [
      entry('aaa.schema.yaml', schemaYaml('aaa', 'A')),
      entry('zzz.schema.yaml', schemaYaml('zzz', 'Z')),
      entry('default.yaml', 'schema_list:\n  - schema: zzz\n  - schema: aaa\n'),
    ],
    hooks,
  );
  assert.equal(declared.schemaId, 'zzz');
  assert.equal(calls.installed[0], 'zzz');
  assert.deepEqual(calls.persisted[0].groups[0].schemas.map((schema) => schema.id), ['zzz', 'aaa']);

  const fallback = makeHooks();
  const ordered = await installCustomSchemeEntries(
    [entry('aaa.schema.yaml', schemaYaml('aaa')), entry('zzz.schema.yaml', schemaYaml('zzz'))],
    fallback.hooks,
  );
  assert.equal(ordered.schemaId, 'aaa');
});

test('主方案：沒有 default.yaml 時，以 default.custom.yaml 的 patch.schema_list 為先', async () => {
  const { hooks, calls } = makeHooks();
  const declared = await installCustomSchemeEntries(
    [
      entry('teochew_dp.schema.yaml', schemaYaml('teochew_dp', '潮州話·潮拼')),
      entry('teochew_puj.schema.yaml', schemaYaml('teochew_puj', '潮州話·白話字')),
      entry('default.custom.yaml', 'patch:\n  schema_list:\n    - schema: teochew_puj\n    - schema: teochew_dp\n'),
    ],
    hooks,
  );
  assert.equal(declared.schemaId, 'teochew_puj');
  assert.equal(calls.installed[0], 'teochew_puj');
  assert.deepEqual(calls.persisted[0].groups[0].schemas.map((schema) => schema.id), ['teochew_puj', 'teochew_dp']);
});

test('不再拒絕撞名：內建方案 id、已安裝 id 都照樣 persist／install', async () => {
  const { hooks, calls } = makeHooks();
  const result = await installCustomSchemeEntries(
    [
      entry('luna_pinyin.schema.yaml', schemaYaml('luna_pinyin')),
      entry('taken_id.schema.yaml', schemaYaml('taken_id')),
    ],
    hooks,
  );
  assert.equal(result.schemaId, 'luna_pinyin');
  assert.deepEqual(calls.persisted[0].groups[0].schemas.map((schema) => schema.id).sort(), ['luna_pinyin', 'taken_id']);
  assert.deepEqual(calls.installed, ['luna_pinyin']);
});

test('非法 schema id 略過；整包沒有可用 id 才拒絕', async () => {
  const rejected = makeHooks();
  await assert.rejects(
    () =>
      installCustomSchemeEntries([entry('my_scheme.schema.yaml', schemaYaml('my_scheme'))], rejected.hooks, {
        schemaIds: ['../evil'],
      }),
    /找不到可用的/,
  );
  assert.equal(rejected.calls.persisted.length, 0);
  assert.equal(rejected.calls.installed.length, 0);

  const { hooks, calls } = makeHooks();
  const result = await installCustomSchemeEntries(
    [
      entry('Bad-Id.schema.yaml', schemaYaml('Bad-Id')),
      entry('my_scheme.schema.yaml', schemaYaml('my_scheme')),
    ],
    hooks,
  );
  assert.equal(result.schemaId, 'my_scheme');
  assert.deepEqual(calls.persisted[0].groups[0].schemas.map((schema) => schema.id), ['my_scheme']);
});

test('Lua 政策：網路下載（未傳 keepLua）剔除；本機 zip（keepLua: true）保留', async () => {
  const entries = [
    entry('my_scheme.schema.yaml', schemaYaml('my_scheme', '我的方案')),
    entry('my_scheme.dict.yaml', 'a\t1'),
    entry('lua/prompt.lua', 'print(1)'),
  ];
  const network = makeHooks();
  const networkResult = await installCustomSchemeEntries(entries, network.hooks);
  assert.deepEqual(networkResult, {
    schemaId: 'my_scheme',
    name: '我的方案',
    fileCount: 2,
    strippedLua: ['lua/prompt.lua'],
  });
  assert.deepEqual(
    network.calls.persisted[0].groups[0].files.map((file) => file.name),
    ['my_scheme.schema.yaml', 'my_scheme.dict.yaml'],
  );

  const local = makeHooks();
  const localResult = await installCustomSchemeEntries(entries, local.hooks, { keepLua: true });
  assert.equal(localResult.fileCount, 3);
  assert.deepEqual(localResult.strippedLua, []);
  assert.ok(local.calls.persisted[0].groups[0].files.some((file) => file.name === 'lua/prompt.lua'));
});

test('同名 id 重裝仍可進行', async () => {
  const { hooks, calls } = makeHooks();
  const result = await installCustomSchemeEntries(
    [entry('my_scheme.schema.yaml', schemaYaml('my_scheme'))],
    hooks,
  );
  assert.equal(result.schemaId, 'my_scheme');
  assert.equal(calls.persisted.length, 1);
});
