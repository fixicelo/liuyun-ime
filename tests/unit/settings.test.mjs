/**
 * 設定的純正規化（`src/lib/settings-normalize.ts`）。
 *
 * 回歸測試：自訂方案（Plum／GitHub 安裝）不在靜態 schema catalog 裡，
 * normalize 不能因為 `schemaMeta()` 查不到就把它從 enabledSchemas 濾掉、
 * 或把 schema 重置回朙月拼音。這些測試不需要 wxt/browser。
 *
 * 執行：node --experimental-strip-types --test tests/unit/settings.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  customSchemeIdSet,
  normalize,
  normalizeSiteSchemas,
} from '../../src/lib/settings-normalize.ts';

const CUSTOM = 'my_custom_scheme';

test('自訂方案 id 在 schema 與 enabledSchemas 都保留', () => {
  const settings = normalize(
    { schema: CUSTOM, enabledSchemas: ['luna_pinyin', CUSTOM] },
    [CUSTOM],
  );
  assert.equal(settings.schema, CUSTOM);
  assert.deepEqual(settings.enabledSchemas, ['luna_pinyin', CUSTOM]);
});

test('自訂方案設為目前但不在 enabledSchemas：加進啟用清單，不重置成朙月拼音', () => {
  const settings = normalize({ schema: CUSTOM, enabledSchemas: ['luna_pinyin'] }, [CUSTOM]);
  assert.equal(settings.schema, CUSTOM);
  assert.equal(settings.enabledSchemas[0], CUSTOM);
  assert.ok(settings.enabledSchemas.includes('luna_pinyin'));
});

test('自訂方案在 siteSchemas 保留；未知 id 從 siteSchemas 移除', () => {
  const sites = normalizeSiteSchemas(
    {
      'example.com': CUSTOM,
      'docs.example.com': 'not_installed_scheme',
      'bad.example.com': 'luna_pinyin',
      '*.wild.example.com/wiki/*': CUSTOM,
    },
    [CUSTOM],
  );
  assert.deepEqual(sites, {
    'example.com': CUSTOM,
    'bad.example.com': 'luna_pinyin',
    '*.wild.example.com/wiki/*': CUSTOM,
  });

  // normalize 也要把 customIds 傳進 normalizeSiteSchemas。
  const settings = normalize(
    { schema: 'luna_pinyin', siteSchemas: { 'example.com': CUSTOM } },
    [CUSTOM],
  );
  assert.equal(settings.siteSchemas['example.com'], CUSTOM);
});

test('完全未知的 id 被丟棄，schema fallback 到 enabledSchemas[0]', () => {
  const settings = normalize(
    {
      schema: 'definitely_unknown_id',
      enabledSchemas: ['definitely_unknown_id', 'cangjie5'],
    },
    [CUSTOM],
  );
  assert.equal(settings.schema, 'cangjie5');
  assert.deepEqual(settings.enabledSchemas, ['cangjie5']);
});

test('完全未知的 id 且沒有其他有效方案：fallback 到預設朙月拼音', () => {
  const settings = normalize({ schema: 'definitely_unknown_id', enabledSchemas: ['definitely_unknown_id'] });
  assert.equal(settings.schema, 'luna_pinyin');
  assert.deepEqual(settings.enabledSchemas, ['luna_pinyin']);
});

test('內建方案不在 enabledSchemas 時切到第一個啟用項', () => {
  // options 停用目前方案時會先只送 enabledSchemas，靠這個 fallback 換方案；
  // 只對 catalog 查不到的自訂方案重置，不能連帶改掉內建方案。
  const settings = normalize({ schema: 'cangjie5', enabledSchemas: ['luna_pinyin'] });
  assert.equal(settings.schema, 'luna_pinyin');
  assert.deepEqual(settings.enabledSchemas, ['luna_pinyin']);
});

test('沒有 enabledSchemas 時：schema 是唯一啟用項', () => {
  const builtin = normalize({ schema: 'cangjie5' });
  assert.equal(builtin.schema, 'cangjie5');
  assert.deepEqual(builtin.enabledSchemas, ['cangjie5']);

  const custom = normalize({ schema: CUSTOM }, [CUSTOM]);
  assert.equal(custom.schema, CUSTOM);
  assert.deepEqual(custom.enabledSchemas, [CUSTOM]);
});

test('normalize 不因 customIds 缺失而爆炸；缺 customIds 時自訂 id 視為無效', () => {
  assert.doesNotThrow(() => normalize({ schema: CUSTOM, enabledSchemas: [CUSTOM] }));
  assert.doesNotThrow(() => normalize(undefined));

  const withoutIds = normalize({ schema: CUSTOM, enabledSchemas: [CUSTOM, 'luna_pinyin'] });
  assert.equal(withoutIds.schema, 'luna_pinyin');
  assert.deepEqual(withoutIds.enabledSchemas, ['luna_pinyin']);

  assert.deepEqual(normalize(undefined).enabledSchemas, ['luna_pinyin']);
});

test('重複 normalize（模擬 updateSettings 的 read-modify-write）不會洗掉自訂方案', () => {
  const ids = new Set([CUSTOM]);
  const stored = { schema: CUSTOM, enabledSchemas: ['luna_pinyin', CUSTOM] };
  const first = normalize(stored, ids);
  const second = normalize({ ...first, pageSize: 7 }, ids);
  assert.equal(second.schema, CUSTOM);
  assert.deepEqual(second.enabledSchemas, ['luna_pinyin', CUSTOM]);
  assert.equal(second.pageSize, 7);
});

test('customSchemeIdSet 只接受 { id: string, name: string }，壞資料不丟錯', () => {
  const ids = customSchemeIdSet([
    { id: CUSTOM, name: '我的方案' },
    { id: CUSTOM, name: '重複' },
    { id: 'missing_name' },
    { id: 'Bad-Id', name: 'x' },
    { id: 'name_not_string', name: 123 },
    null,
    'junk',
    42,
  ]);
  assert.deepEqual([...ids], [CUSTOM]);

  assert.equal(customSchemeIdSet(null).size, 0);
  assert.equal(customSchemeIdSet(undefined).size, 0);
  assert.equal(customSchemeIdSet('nope').size, 0);
  assert.equal(customSchemeIdSet([{ id: CUSTOM }]).size, 0);
});

test('showCodeHints 預設關閉、true 保留、非 boolean 丟棄', () => {
  assert.equal(normalize({}).showCodeHints, false);
  assert.equal(normalize({ showCodeHints: true }).showCodeHints, true);
  assert.equal(normalize({ showCodeHints: 'yes' }).showCodeHints, false);
});

test('defaultAsciiMode 預設 false、true 保留、非 boolean 丟棄', () => {
  assert.equal(normalize({}).defaultAsciiMode, false);
  assert.equal(normalize(undefined).defaultAsciiMode, false);
  assert.equal(normalize({ defaultAsciiMode: true }).defaultAsciiMode, true);
  assert.equal(normalize({ defaultAsciiMode: false }).defaultAsciiMode, false);
  assert.equal(normalize({ defaultAsciiMode: 'true' }).defaultAsciiMode, false);
  assert.equal(normalize({ defaultAsciiMode: 1 }).defaultAsciiMode, false);
  // 重新 normalize（storage read-modify-write）也要保留 true。
  assert.equal(normalize({ ...normalize({ defaultAsciiMode: true }) }).defaultAsciiMode, true);
});

test('hkOpencc 預設 t2hkf，只接受 t2hk／t2hkf', () => {
  assert.equal(normalize({}).hkOpencc, 't2hkf');
  assert.equal(normalize({ hkOpencc: 't2hk' }).hkOpencc, 't2hk');
  assert.equal(normalize({ hkOpencc: 'other' }).hkOpencc, 't2hkf');
});
