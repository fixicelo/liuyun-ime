/**
 * 表單管理的 custom YAML：
 * - default.custom.yaml 的數字後標點與 schema_list 合併語意
 * - schema 的 custom_phrase 擁有權、字形回填
 * 執行：node --experimental-strip-types --test tests/unit/rime-config.test.mjs
 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

// rime-config.ts 依需求 import schema-catalog 的 schemaMeta，而 schema-catalog.ts
// 內部用的是無副檔名的 './schema-packs'；Node 的 --experimental-strip-types 不會
// 自動補 .ts。這裡補一個（同步、主執行緒的）解析 hook，讓單元測試直接載入原始 TS，
// 不需要改動 schema-catalog.ts，也不用先 build。
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error?.code === 'ERR_MODULE_NOT_FOUND' && specifier.startsWith('.')) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw error;
    }
  },
});

const {
  applyHanziFormToDeployedSchema,
  insertUnderPatch,
  mergeManagedConfig,
  openccForDesktopDownload,
  readDefaultManaged,
  readSchemaManaged,
  stripManagedConfig,
} = await import('../../src/lib/rime-config.ts');

const { parseDocument: parseDeployed } = await import('yaml');

const base = {
  pageSize: 5,
  digitSeparatorAscii: false,
  showSpellingHints: true,
  hanziforms: 'trad',
  defaultAsciiMode: false,
  customPhraseText: '',
  customPhraseScope: 'current',
  customPhraseSchemas: [],
  schema: 'luna_pinyin',
};

/** 使用者照 Rime 官方文件自己寫的原生 custom_phrase 段落。 */
const NATIVE_CUSTOM_PHRASE = `patch:
  custom_phrase/dictionary: ""
  custom_phrase/user_dict: custom_phrase
  custom_phrase/db_class: stabledb
  custom_phrase/enable_completion: false
  custom_phrase/enable_sentence: false
  custom_phrase/initial_quality: 1
  engine/translators/+:
    - table_translator@custom_phrase
`;

function mergeSchema(content, settings, { phraseEnabled, simplificationIndex = null, asciiModeIndex, schemaId, customSchemeIds, yamlWins } = {}) {
  return mergeManagedConfig(
    content,
    'schema',
    settings,
    phraseEnabled,
    simplificationIndex,
    schemaId,
    customSchemeIds,
    asciiModeIndex,
    { yamlWins },
  );
}

function mergeDefault(content, settings, customSchemeIds, yamlWins) {
  return mergeManagedConfig(
    content,
    'default',
    settings,
    undefined,
    undefined,
    undefined,
    customSchemeIds,
    undefined,
    { yamlWins },
  );
}

function schemaListOf(yaml) {
  return readDefaultManaged(yaml).enabledSchemas ?? [];
}

test('關閉「數字後標點直出」：不寫 digit_separator_action（Rime 原生選字）', () => {
  const yaml = mergeManagedConfig('patch: {}\n', 'default', base);
  assert.doesNotMatch(yaml, /digit_separator_action/);
  assert.doesNotMatch(yaml, /digit_separators/);
  assert.equal(readDefaultManaged(yaml).digitSeparatorAscii, false);
});

test('開啟「數字後標點直出」：action=commit 才是直出', () => {
  const yaml = mergeManagedConfig('patch: {}\n', 'default', { ...base, digitSeparatorAscii: true });
  assert.match(yaml, /digit_separator_action: commit/);
  assert.match(yaml, /digit_separators: ",\.:"/);
  assert.equal(readDefaultManaged(yaml).digitSeparatorAscii, true);
});

test('只有 digit_separators 沒有 action：仍算選字，不誤判為直出', () => {
  const read = readDefaultManaged('patch:\n  punctuator/digit_separators: ",.:"\n');
  assert.equal(read.digitSeparatorAscii, false);
});

test('page_size 保留在 patch，範圍外的值不讀回', () => {
  const yaml = mergeManagedConfig('patch: {}\n', 'default', { ...base, pageSize: 7 });
  assert.match(yaml, /menu\/page_size: 7/);
  assert.equal(readDefaultManaged(yaml).pageSize, 7);
  assert.equal(readDefaultManaged('patch:\n  menu/page_size: 99\n').pageSize, undefined);
});

test('臺灣字形：同時寫 switches reset 與 opencc_config（桌面才會轉換）', () => {
  const yaml = mergeSchema('patch: {}\n', { ...base, hanziforms: 'tw' }, { simplificationIndex: 2 });
  assert.match(yaml, /switches\/@2\/reset: 1/);
  assert.match(yaml, /simplifier\/opencc_config: t2tw\.json/);
});

test('傳統字形：simplification 重設為 0，且不留下我們的 t2tw/t2hk', () => {
  const yaml = mergeSchema(
    'patch:\n  simplifier/opencc_config: t2tw.json\n',
    { ...base, hanziforms: 'trad' },
    { simplificationIndex: 2 },
  );
  assert.match(yaml, /switches\/@2\/reset: 0/);
  assert.doesNotMatch(yaml, /t2tw\.json/);
});

test('簡體字形：只開 simplification，不寫 t2tw/t2hk', () => {
  const yaml = mergeSchema('patch: {}\n', { ...base, hanziforms: 'simp' }, { simplificationIndex: 2 });
  assert.match(yaml, /switches\/@2\/reset: 1/);
  assert.doesNotMatch(yaml, /t2tw\.json/);
  assert.doesNotMatch(yaml, /t2hk/);
});

test('香港字形：瀏覽器部署固定使用引擎內建的 t2hkf.json', () => {
  const yaml = mergeSchema('patch: {}\n', { ...base, hanziforms: 'hk' }, { simplificationIndex: 2 });
  assert.match(yaml, /t2hkf\.json/);
});

test('下載給桌面時可把 t2hkf 改成 t2hk；瀏覽器部署仍用 t2hkf', () => {
  const content = 'patch:\n  simplifier/opencc_config: t2hkf.json\n';
  assert.match(openccForDesktopDownload(content, 't2hk'), /t2hk\.json/);
  assert.match(openccForDesktopDownload(content, 't2hkf'), /t2hkf\.json/);
});

test('readSchemaManaged 會回報 t2hkf／t2hk', () => {
  assert.equal(readSchemaManaged('patch:\n  simplifier/opencc_config: t2hkf.json\n').hkOpencc, 't2hkf');
  assert.equal(readSchemaManaged('patch:\n  simplifier/opencc_config: t2hk.json\n').hkOpencc, 't2hk');
});

test('沒有 simplification 開關的方案（例如 wubi_trad）：不覆寫它的 s2t', () => {
  const yaml = mergeSchema(
    'patch:\n  simplifier/opencc_config: s2t.json\n',
    { ...base, hanziforms: 'tw' },
    { simplificationIndex: null },
  );
  assert.match(yaml, /s2t\.json/);
  assert.doesNotMatch(yaml, /t2tw\.json/);
});

test('schema custom 檔不存在（空字串）也能建立 patch，不會拋 YAML 錯誤', () => {
  const yaml = mergeSchema('', { ...base, hanziforms: 'tw' }, { simplificationIndex: 2 });
  assert.match(yaml, /^patch:/m);
  assert.match(yaml, /switches\/@2\/reset: 1/);
});

test('非 managed 的 patch 內容原樣保留（只補表單的 key）', () => {
  const yaml = mergeManagedConfig('patch:\n  emoji: true\n', 'default', {
    ...base,
    enabledSchemas: ['luna_pinyin'],
  });
  assert.match(yaml, /emoji: true/);
});

test('schema 檔中非 managed 的 patch 內容原樣保留', () => {
  const yaml = mergeSchema('patch:\n  translator/enable_user_dict: false\n', base, { simplificationIndex: 2 });
  assert.match(yaml, /translator\/enable_user_dict: false/);
});

test('schema_list：已啟用方案會寫進 default.custom.yaml，並可讀回', () => {
  const yaml = mergeManagedConfig('patch: {}\n', 'default', {
    ...base,
    enabledSchemas: ['luna_pinyin', 'quick5'],
  });
  assert.match(yaml, /schema_list:/);
  assert.deepEqual(schemaListOf(yaml), ['luna_pinyin', 'quick5']);
});

test('schema_list：只移除 catalog 已知但未啟用的方案', () => {
  const first = mergeManagedConfig('patch: {}\n', 'default', {
    ...base,
    enabledSchemas: ['luna_pinyin', 'quick5'],
  });
  const second = mergeManagedConfig(first, 'default', {
    ...base,
    enabledSchemas: ['luna_pinyin'],
  });
  assert.deepEqual(schemaListOf(second), ['luna_pinyin']);
});

test('schema_list：既有 [luna_pinyin, rime_ice] 只勾 luna 時，自訂方案 rime_ice 要保留', () => {
  const existing = 'patch:\n  schema_list:\n    - schema: luna_pinyin\n    - schema: rime_ice\n';
  const yaml = mergeManagedConfig(existing, 'default', { ...base, enabledSchemas: ['luna_pinyin'] });
  assert.deepEqual(schemaListOf(yaml), ['luna_pinyin', 'rime_ice']);
});

test('schema_list：app 安裝的自訂方案取消啟用後要移除', () => {
  const existing =
    'patch:\n  schema_list:\n    - schema: luna_pinyin\n    - schema: my_custom\n';
  const yaml = mergeDefault(existing, { ...base, enabledSchemas: ['luna_pinyin'] }, ['my_custom']);
  assert.deepEqual(schemaListOf(yaml), ['luna_pinyin']);
});

test('schema_list：不在 customSchemeIds 的未知手寫方案仍保留', () => {
  const existing =
    'patch:\n  schema_list:\n    - schema: luna_pinyin\n    - schema: my_custom\n';
  // 只傳 luna 的 custom 清單，my_custom 對表單來說是「看不懂的手寫條目」。
  const yaml = mergeDefault(existing, { ...base, enabledSchemas: ['luna_pinyin'] }, ['luna_pinyin']);
  assert.deepEqual(schemaListOf(yaml), ['luna_pinyin', 'my_custom']);
});

test('schema_list：已知但未啟用的 cangjie5 會移除，不重複加入', () => {
  const existing = `patch:
  schema_list:
    - schema: luna_pinyin
    - schema: cangjie5
    - schema: rime_ice
`;
  const yaml = mergeManagedConfig(existing, 'default', {
    ...base,
    enabledSchemas: ['luna_pinyin', 'rime_ice'],
  });
  const ids = schemaListOf(yaml);
  assert.deepEqual(ids, ['luna_pinyin', 'rime_ice']);
  assert.equal(ids.filter((id) => id === 'rime_ice').length, 1);
});

test('schema_list：未知 id 不重複，且重新部署後仍保留', () => {
  const existing = 'patch:\n  schema_list:\n    - schema: rime_ice\n    - schema: rime_ice\n';
  const first = mergeManagedConfig(existing, 'default', {
    ...base,
    enabledSchemas: ['luna_pinyin', 'rime_ice'],
  });
  const ids = schemaListOf(first);
  assert.equal(ids.filter((id) => id === 'rime_ice').length, 1);
  assert.equal(ids.length, 2);

  const second = mergeManagedConfig(first, 'default', { ...base, enabledSchemas: ['luna_pinyin'] });
  assert.deepEqual(schemaListOf(second), ['luna_pinyin', 'rime_ice']);
});

test('schema_list：enabledSchemas 為空時不寫 schema_list，保留原檔', () => {
  const existing = 'patch:\n  schema_list:\n    - schema: rime_ice\n';
  const yaml = mergeManagedConfig(existing, 'default', { ...base, enabledSchemas: [] });
  assert.match(yaml, /schema: rime_ice/);
});

test('custom_phrase：原生段落（非表單托管）在短語清空後原樣保留', () => {
  const yaml = mergeSchema(NATIVE_CUSTOM_PHRASE, { ...base, customPhraseText: '', customPhraseSchemas: [] }, { schemaId: 'luna_pinyin' });
  assert.match(yaml, /custom_phrase\/dictionary: ""/);
  assert.match(yaml, /custom_phrase\/user_dict: custom_phrase/);
  assert.match(yaml, /custom_phrase\/db_class: stabledb/);
  assert.match(yaml, /custom_phrase\/initial_quality: 1/);
  assert.match(yaml, /table_translator@custom_phrase/);
});

test('custom_phrase：schemaId 不在 customPhraseSchemas（或未傳 schemaId）時不碰', () => {
  const other = mergeSchema(
    NATIVE_CUSTOM_PHRASE,
    { ...base, customPhraseText: '', customPhraseSchemas: ['quick5'] },
    { schemaId: 'luna_pinyin' },
  );
  assert.match(other, /custom_phrase\/user_dict: custom_phrase/);

  const withoutId = mergeSchema(NATIVE_CUSTOM_PHRASE, { ...base, customPhraseSchemas: ['luna_pinyin'] }, {});
  assert.match(withoutId, /custom_phrase\/user_dict: custom_phrase/);
  assert.match(withoutId, /table_translator@custom_phrase/);
});

test('custom_phrase：表單托管且短語清空時，才移除我們的預設與 translator', () => {
  const yaml = mergeSchema(
    NATIVE_CUSTOM_PHRASE,
    { ...base, customPhraseText: '', customPhraseSchemas: ['luna_pinyin'] },
    { schemaId: 'luna_pinyin' },
  );
  assert.doesNotMatch(yaml, /custom_phrase/);
  assert.doesNotMatch(yaml, /table_translator@custom_phrase/);
});

test('custom_phrase：有短語時只補缺、尊重既有值', () => {
  const yaml = mergeSchema(
    'patch:\n  custom_phrase/initial_quality: 5\n',
    { ...base, customPhraseText: '你\tni\n', customPhraseSchemas: ['luna_pinyin'] },
    { schemaId: 'luna_pinyin' },
  );
  assert.match(yaml, /initial_quality: 5/);
  assert.match(yaml, /table_translator@custom_phrase/);
  assert.match(yaml, /custom_phrase\/user_dict: custom_phrase/);
});

test('stripManagedConfig：保留 custom_phrase 與 opencc_config，只剝掉表單擁有的 translator key', () => {
  const content = `patch:
  translator/spelling_hints: 8
  translator/always_show_comments: true
  simplifier/opencc_config: t2s.json
  custom_phrase/dictionary: ""
  custom_phrase/user_dict: custom_phrase
  engine/translators/+:
    - table_translator@custom_phrase
`;
  const stripped = stripManagedConfig(content, 'schema');
  assert.doesNotMatch(stripped, /spelling_hints|always_show_comments/);
  assert.match(stripped, /custom_phrase\/user_dict: custom_phrase/);
  assert.match(stripped, /table_translator@custom_phrase/);
  assert.match(stripped, /simplifier\/opencc_config: t2s\.json/);
});

test('stripManagedConfig：default 保留 schema_list（存檔 merge 才看得到自訂方案）', () => {
  const stripped = stripManagedConfig(
    'patch:\n  schema_list:\n    - schema: rime_ice\n  menu/page_size: 5\n',
    'default',
  );
  assert.match(stripped, /schema: rime_ice/);
  assert.doesNotMatch(stripped, /page_size/);
});

test('readSchemaManaged：有 index 時只讀該 simplification switch', () => {
  assert.equal(readSchemaManaged('patch:\n  switches/@2/reset: 1\n', 2).hanziforms, 'simp');
  assert.equal(readSchemaManaged('patch:\n  switches/@2/reset: 0\n', 2).hanziforms, 'trad');
});

test('readSchemaManaged：沒有 index（或 null）不掃 switches，避免 full_shape 誤判', () => {
  // 沒給 index 時只看 opencc_config；不能把任何 switches/@N/reset: 1 猜成簡體。
  assert.deepEqual(readSchemaManaged('patch:\n  switches/@2/reset: 1\n'), {});
  assert.deepEqual(readSchemaManaged('patch:\n  switches/@2/reset: 1\n', null), {});
  // luna 的 @1 是 full_shape：index=2 時 @1/reset: 1 不可誤判成簡化。
  assert.deepEqual(readSchemaManaged('patch:\n  switches/@1/reset: 1\n', 2), {});
  assert.deepEqual(
    readSchemaManaged('patch:\n  switches/@1/reset: 1\n  switches/@2/reset: 0\n', 2),
    { hanziforms: 'trad' },
  );
});

test('readSchemaManaged：t2s 回填簡體，但明確 reset 0 優先', () => {
  assert.equal(readSchemaManaged('patch:\n  simplifier/opencc_config: t2s.json\n').hanziforms, 'simp');
  assert.equal(readSchemaManaged('patch:\n  simplifier/opencc_config: t2s\n').hanziforms, 'simp');
  assert.equal(
    readSchemaManaged(
      'patch:\n  switches/@2/reset: 0\n  simplifier/opencc_config: t2s.json\n',
      2,
    ).hanziforms,
    'trad',
  );
  // 沒有給 index 時，reset 0 是「無關的 switch」，不能蓋掉明確的 t2s。
  assert.equal(
    readSchemaManaged('patch:\n  switches/@2/reset: 0\n  simplifier/opencc_config: t2s.json\n').hanziforms,
    'simp',
  );
});

test('readSchemaManaged：t2tw／t2hkf 優先蓋過 switches', () => {
  assert.equal(
    readSchemaManaged('patch:\n  switches/@2/reset: 1\n  simplifier/opencc_config: t2tw.json\n').hanziforms,
    'tw',
  );
  assert.equal(
    readSchemaManaged('patch:\n  switches/@2/reset: 0\n  simplifier/opencc_config: t2tw.json\n', 2).hanziforms,
    'tw',
  );
  assert.equal(readSchemaManaged('patch:\n  simplifier/opencc_config: t2hkf.json\n').hanziforms, 'hk');
});

test('簡體方案 merge 後可以讀回（表單開關與檔案一致）', () => {
  const yaml = mergeSchema('patch: {}\n', { ...base, hanziforms: 'simp' }, { simplificationIndex: 2 });
  assert.equal(readSchemaManaged(yaml, 2).hanziforms, 'simp');
  // 沒有 index 時不知道 @2 是什麼，只依 opencc_config 判斷（simp 不寫 opencc）。
  assert.equal(readSchemaManaged(yaml).hanziforms, undefined);
});

test('defaultAsciiMode：index 0 時 true 寫 reset 1、false 寫 reset 0，可讀回', () => {
  const on = mergeSchema('patch: {}\n', { ...base, defaultAsciiMode: true }, { asciiModeIndex: 0 });
  assert.match(on, /switches\/@0\/reset: 1/);
  assert.equal(readSchemaManaged(on, null, 0).defaultAsciiMode, true);

  const off = mergeSchema('patch: {}\n', { ...base, defaultAsciiMode: false }, { asciiModeIndex: 0 });
  assert.match(off, /switches\/@0\/reset: 0/);
  assert.equal(readSchemaManaged(off, null, 0).defaultAsciiMode, false);
});

test('defaultAsciiMode：index 2 也照傳入值寫，不 hardcode 0', () => {
  const yaml = mergeSchema('patch: {}\n', { ...base, defaultAsciiMode: true }, { asciiModeIndex: 2 });
  assert.match(yaml, /switches\/@2\/reset: 1/);
  assert.doesNotMatch(yaml, /switches\/@0\/reset/);
  assert.equal(readSchemaManaged(yaml, null, 2).defaultAsciiMode, true);
});

test('ascii_mode 與 simplification 索引不同時兩者都寫，不互相覆蓋', () => {
  const yaml = mergeSchema(
    'patch: {}\n',
    { ...base, hanziforms: 'tw', defaultAsciiMode: false },
    { simplificationIndex: 2, asciiModeIndex: 0 },
  );
  assert.match(yaml, /switches\/@0\/reset: 0/);
  assert.match(yaml, /switches\/@2\/reset: 1/);
  assert.match(yaml, /simplifier\/opencc_config: t2tw\.json/);
  const read = readSchemaManaged(yaml, 2, 0);
  assert.equal(read.hanziforms, 'tw');
  assert.equal(read.defaultAsciiMode, false);
});

test('defaultAsciiMode：沒有 ascii index 時不寫 reset（方案沒有 ascii_mode switch）', () => {
  const yaml = mergeSchema('patch: {}\n', { ...base, defaultAsciiMode: true }, { asciiModeIndex: null });
  assert.doesNotMatch(yaml, /switches/);
});

test('defaultAsciiMode：沒有 index 或沒有 reset key 時不回填，也不誤讀別的 switch', () => {
  const content = 'patch:\n  switches/@0/reset: 1\n';
  assert.equal(readSchemaManaged(content).defaultAsciiMode, undefined);
  assert.equal(readSchemaManaged(content, null, null).defaultAsciiMode, undefined);
  assert.equal(readSchemaManaged('patch: {}\n', null, 0).defaultAsciiMode, undefined);
  // 傳錯 index 不能讀到 @0。
  assert.equal(readSchemaManaged(content, null, 1).defaultAsciiMode, undefined);
  // 0／1 以外的 reset 不猜。
  assert.equal(
    readSchemaManaged('patch:\n  switches/@0/reset: 2\n', null, 0).defaultAsciiMode,
    undefined,
  );
});

const DEPLOYED_BASE = `__build_info:
  rime_version: 1.8.5
switches:
  - name: ascii_mode
    reset: 0
  - name: simplification
  - name: ascii_punct
translator:
  dictionary: luna_pinyin
`;

function readDeployed(content) {
  const doc = parseDeployed(content);
  return {
    reset: doc.getIn(['switches', 1, 'reset']),
    opencc: doc.getIn(['simplifier', 'opencc_config']),
    hasSimplifier: doc.has('simplifier'),
    dictionary: doc.getIn(['translator', 'dictionary']),
  };
}

test('deployed schema：臺灣字形寫 reset 1 與 t2tw.json', () => {
  const out = applyHanziFormToDeployedSchema(DEPLOYED_BASE, 'tw', 1);
  const read = readDeployed(out);
  assert.equal(read.reset, 1);
  assert.equal(read.opencc, 't2tw.json');
  // 其他設定原樣保留。
  assert.equal(read.dictionary, 'luna_pinyin');
});

test('deployed schema：香港字形寫 t2hkf.json', () => {
  const out = applyHanziFormToDeployedSchema(DEPLOYED_BASE, 'hk', 1);
  assert.equal(readDeployed(out).opencc, 't2hkf.json');
  assert.equal(readDeployed(out).reset, 1);
});

test('deployed schema：切回繁體會清掉表單管理的 OpenCC，reset 歸零', () => {
  const tw = applyHanziFormToDeployedSchema(DEPLOYED_BASE, 'tw', 1);
  const out = applyHanziFormToDeployedSchema(tw, 'trad', 1);
  const read = readDeployed(out);
  assert.equal(read.reset, 0);
  assert.equal(read.opencc, undefined);
  // 空的 simplifier 節點不該留下。
  assert.equal(read.hasSimplifier, false);
});

test('deployed schema：切回繁體不動使用者手寫的 s2t.json', () => {
  const user = DEPLOYED_BASE.replace('translator:', 'simplifier:\n  opencc_config: s2t.json\ntranslator:');
  const out = applyHanziFormToDeployedSchema(user, 'trad', 1);
  assert.equal(readDeployed(out).opencc, 's2t.json');
  assert.equal(readDeployed(out).reset, 0);
});

test('deployed schema：沒有 simplification 開關時不碰 switches，但字形仍可寫', () => {
  const out = applyHanziFormToDeployedSchema(DEPLOYED_BASE, 'tw', null);
  const read = readDeployed(out);
  assert.equal(read.reset, undefined);
  assert.equal(read.opencc, 't2tw.json');
  // index 超出範圍時也不能硬塞 reset。
  const outOfRange = applyHanziFormToDeployedSchema(DEPLOYED_BASE, 'tw', 99);
  assert.equal(readDeployed(outOfRange).reset, undefined);
});

test('deployed schema：重複套用同一字形是穩定的', () => {
  const once = applyHanziFormToDeployedSchema(DEPLOYED_BASE, 'hk', 1);
  const twice = applyHanziFormToDeployedSchema(once, 'hk', 1);
  assert.equal(twice, once);
});

/* ------------------------------------------------------------------ *
 * yamlWins：進階頁直接改 YAML 後存檔，檔案是真相
 * ------------------------------------------------------------------ */

test('yamlWins：檔案寫的 page_size 與 digit action 不被表單覆蓋', () => {
  const content = 'patch:\n  menu/page_size: 8\n  punctuator/digit_separators: ",."\n  punctuator/digit_separator_action: commit\n';
  const yaml = mergeDefault(content, { ...base, pageSize: 5, digitSeparatorAscii: false }, undefined, true);
  const read = readDefaultManaged(yaml);
  assert.equal(read.pageSize, 8);
  assert.equal(read.digitSeparatorAscii, true);
});

test('yamlWins：檔案沒寫的 managed key 才由表單補上', () => {
  const yaml = mergeDefault('patch: {}\n', { ...base, pageSize: 7, digitSeparatorAscii: true }, undefined, true);
  const read = readDefaultManaged(yaml);
  assert.equal(read.pageSize, 7);
  assert.equal(read.digitSeparatorAscii, true);
});

test('yamlWins：範圍外的 page_size 仍由表單值修正（Rime 不認得）', () => {
  const yaml = mergeDefault('patch:\n  menu/page_size: 99\n', { ...base, pageSize: 6 }, undefined, true);
  assert.equal(readDefaultManaged(yaml).pageSize, 6);
});

test('yamlWins：檔案寫的 schema_list 原樣保留，不照表單重排', () => {
  const existing = 'patch:\n  schema_list:\n    - schema: rime_ice\n';
  const yaml = mergeDefault(existing, { ...base, enabledSchemas: ['luna_pinyin'] }, undefined, true);
  assert.deepEqual(schemaListOf(yaml), ['rime_ice']);
});

test('yamlWins：spelling_hints 以檔案為準，也不補 always_show_comments', () => {
  const yaml = mergeSchema(
    'patch:\n  translator/spelling_hints: 0\n',
    { ...base, showSpellingHints: true },
    { simplificationIndex: 2, yamlWins: true },
  );
  assert.match(yaml, /spelling_hints: 0/);
  assert.doesNotMatch(yaml, /always_show_comments/);
});

test('yamlWins：使用者手寫的 s2t 不被表單字形覆蓋', () => {
  const yaml = mergeSchema(
    'patch:\n  simplifier/opencc_config: s2t.json\n',
    { ...base, hanziforms: 'tw' },
    { simplificationIndex: 2, yamlWins: true },
  );
  assert.match(yaml, /s2t\.json/);
  assert.doesNotMatch(yaml, /t2tw\.json/);
  assert.doesNotMatch(yaml, /switches\/@2\/reset/);
});

test('yamlWins：檔案沒寫字形時仍補表單值（建立新檔的情境）', () => {
  const yaml = mergeSchema('patch: {}\n', { ...base, hanziforms: 'tw' }, { simplificationIndex: 2, yamlWins: true });
  assert.match(yaml, /switches\/@2\/reset: 1/);
  assert.match(yaml, /t2tw\.json/);
});

test('yamlWins：短語清空不會收回表單托管過的 translator', () => {
  const yaml = mergeSchema(
    NATIVE_CUSTOM_PHRASE,
    { ...base, customPhraseText: '', customPhraseSchemas: ['luna_pinyin'] },
    { schemaId: 'luna_pinyin', yamlWins: true },
  );
  assert.match(yaml, /custom_phrase\/user_dict: custom_phrase/);
  assert.match(yaml, /table_translator@custom_phrase/);
});

test('yamlWins：有短語時只補缺，不覆寫使用者調過的 initial_quality', () => {
  const yaml = mergeSchema(
    'patch:\n  custom_phrase/initial_quality: 9\n',
    { ...base, customPhraseText: '你\tni\n', customPhraseSchemas: [] },
    { schemaId: 'luna_pinyin', phraseEnabled: true, yamlWins: true },
  );
  assert.match(yaml, /initial_quality: 9/);
  assert.match(yaml, /table_translator@custom_phrase/);
});

/* ── insertSnippet 不再靠 regex 找 patch 行 ──────────────── */

const SNIPPET = ['key_binder:', '  - {accept: "Control+p", send: Page_Up, when: paging}'].join('\n');
// insertUnderPatch 會把片段退到最小縮排再加回兩格：巢狀行保留相對深度。
const SNIPPET_BODY = ['  key_binder:', '    - {accept: "Control+p", send: Page_Up, when: paging}'].join('\n');

test('insertUnderPatch：空檔案直接長出 patch 根節點', () => {
  const result = insertUnderPatch('', SNIPPET);
  assert.equal(result.ok, true);
  assert.equal(result.content, `patch:\n${SNIPPET_BODY}\n`);
  assert.equal(result.caret, result.content.length - 1);
});

test('insertUnderPatch：沒有 patch 節點時在檔尾補一個', () => {
  const result = insertUnderPatch('schema_list:\n  - luna_pinyin\n', SNIPPET);
  assert.equal(result.ok, true);
  assert.equal(result.content, `schema_list:\n  - luna_pinyin\n\npatch:\n${SNIPPET_BODY}\n`);
  assert.equal(result.caret, result.content.length - 1);
});

test('insertUnderPatch：block-style patch 片段插成第一個子節點', () => {
  const source = 'patch:\n  menu/page_size: 7\n';
  const result = insertUnderPatch(source, SNIPPET);
  assert.equal(result.ok, true);
  assert.equal(result.content, `patch:\n${SNIPPET_BODY}\n  menu/page_size: 7\n`);
  // 既有子節點都還在，且 patch 仍只有一個 key。
  const doc = parseDeployed(result.content);
  assert.equal(doc.errors.length, 0);
  assert.equal(doc.toJS().patch['menu/page_size'], 7);
  assert.ok(doc.toJS().patch.key_binder);
});

test('insertUnderPatch：flow-style patch 不再於檔尾插出第二個 patch', () => {
  // 舊的 `^patch:\s*$` regex 不匹配 flow 寫法，會在檔尾再插一個 patch:
  // 造成重複 key（librome 直接拒載）。
  const result = insertUnderPatch('patch: {}\n', SNIPPET);
  assert.equal(result.ok, true);
  assert.equal(result.content, `patch: \n${SNIPPET_BODY}\n`);
  const doc = parseDeployed(result.content);
  assert.equal(doc.errors.length, 0);
  const patch = doc.toJS().patch;
  assert.ok(patch.key_binder);
});

test('insertUnderPatch：flow-style 有子節點時轉 block 並保留子節點', () => {
  const result = insertUnderPatch('patch: { "menu/page_size": 7 }\n', SNIPPET);
  assert.equal(result.ok, true);
  assert.match(result.content, /^patch: \n/);
  // 片段排在最前，既有子節點接在後面（同一層兩格縮排）。
  assert.match(result.content, /\n  key_binder:/);
  const doc = parseDeployed(result.content);
  assert.equal(doc.errors.length, 0);
  const patch = doc.toJS().patch;
  assert.equal(patch['menu/page_size'], 7);
  assert.ok(patch.key_binder);
});

test('insertUnderPatch：bare `patch:` 行也能接片段', () => {
  const result = insertUnderPatch('# 註解\npatch:\n', SNIPPET);
  assert.equal(result.ok, true);
  assert.equal(result.content, `# 註解\npatch:\n${SNIPPET_BODY}\n`);
});

test('insertUnderPatch：語法錯誤的文件拒絕插入、原稿不動', () => {
  const source = 'patch:\n  [broken\n';
  const result = insertUnderPatch(source, SNIPPET);
  assert.equal(result.ok, false);
  assert.equal(result.content, source);
  assert.equal(result.caret, 0);
  assert.match(result.reason ?? '', /語法錯誤/);
});

test('insertUnderPatch：既有重複 patch key 的檔案拒絕加工', () => {
  const source = 'patch: {}\npatch: {}\n';
  const result = insertUnderPatch(source, SNIPPET);
  assert.equal(result.ok, false);
  assert.equal(result.content, source);
  assert.match(result.reason ?? '', /語法錯誤/);
});

test('insertUnderPatch：patch 是清單或純量時明確拒絕', () => {
  const seq = insertUnderPatch('patch:\n  - a\n', SNIPPET);
  assert.equal(seq.ok, false);
  assert.match(seq.reason ?? '', /清單/);

  const scalar = insertUnderPatch('patch: 42\n', SNIPPET);
  assert.equal(scalar.ok, false);
  assert.match(scalar.reason ?? '', /不是 mapping/);

  const root = insertUnderPatch('- a\n- b\n', SNIPPET);
  assert.equal(root.ok, false);
  assert.match(root.reason ?? '', /根節點不是 mapping/);
});
