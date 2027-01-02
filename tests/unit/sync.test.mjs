/**
 * 跨裝置同步的 payload 行為：短語不被清空、回聲防護、主題分塊與大小上限。
 * 執行：node --experimental-strip-types --test tests/unit/sync.test.mjs
 *
 * 這裡只測純函式（src/lib/sync-payload.ts 與 settings-normalize.ts），
 * 不碰 wxt/browser，所以不需要瀏覽器 API 的替身。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  MAX_SAVED_THEMES,
  MAX_THEME_CHUNKS,
  SYNC_ITEM_MAX_BYTES,
  SYNC_PAYLOAD_VERSION,
  SyncPayloadTooLargeError,
  applyRemoteSignature,
  assertSyncItemSize,
  byteLength,
  chunkThemes,
  checkSyncPayloadVersion,
  clampThemeChunkCount,
  mergeRemoteSettings,
  mergeThemeChunks,
  planRemoteThemes,
  planThemeChunks,
  shouldPushLocal,
  syncSignature,
  syncableSettings,
  themeChunkKey,
  themeSignature,
} from '../../src/lib/sync-payload.ts';
import { normalize } from '../../src/lib/settings-normalize.ts';

/** 夠像 RimeSettings 的固定資料；測試不 import settings.ts（它依賴 wxt/browser）。 */
function baseSettings(overrides = {}) {
  return {
    enabled: true,
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin'],
    pageSize: 5,
    theme: 'auto',
    fontSize: 14,
    showComments: true,
    inlinePreedit: false,
    candidateLayout: 'horizontal',
    blacklist: ['example.com'],
    options: { simplification: false },
    menuHotkey: 'both',
    pageKeys: 'pageupdown',
    hanziforms: 'trad',
    digitSeparatorAscii: false,
    showSpellingHints: true,
    candidateTheme: {
      preset: 'follow',
      overrides: {},
      fontFamily: '',
      radius: 8,
      spacing: 2,
      shadow: true,
    },
    savedThemes: [],
    siteSchemas: {},
    codeModeSites: [],
    customPhraseText: '',
    customPhraseScope: 'current',
    customPhraseSchemas: [],
    syncSettings: true,
    onboarded: true,
    language: 'auto',
    ...overrides,
  };
}

function theme(index) {
  return {
    id: `theme-${index}`,
    name: `主題 ${index}`,
    theme: {
      preset: 'luna',
      overrides: { back: '#fbf6ec', text: '#2b2620' },
      fontFamily: 'PingFang TC',
      radius: 8,
      spacing: 2,
      shadow: true,
    },
    updatedAt: 1_700_000_000_000 + index,
  };
}

test('payload 真正省略短語與 savedThemes（不是塞空字串或空陣列）', () => {
  const local = baseSettings({
    customPhraseText: '你\tni',
    customPhraseSchemas: ['luna_pinyin'],
    savedThemes: [theme(1), theme(2)],
  });
  const payload = syncableSettings(local);
  assert.equal('customPhraseText' in payload, false);
  assert.equal('customPhraseSchemas' in payload, false);
  assert.equal('savedThemes' in payload, false);
  assert.equal(payload.schema, 'luna_pinyin');
});

test('拉取遠端時：遠端短語是空字串，本機短語仍保留', () => {
  const local = baseSettings({
    customPhraseText: '你\tni',
    customPhraseSchemas: ['luna_pinyin'],
  });
  const remote = { ...baseSettings({ pageSize: 7 }), customPhraseText: '', customPhraseSchemas: [] };
  const merged = mergeRemoteSettings(local, remote);
  assert.equal(merged.customPhraseText, '你\tni');
  assert.deepEqual(merged.customPhraseSchemas, ['luna_pinyin']);
  // 其他欄位仍以遠端為準。
  assert.equal(merged.pageSize, 7);
});

test('拉取遠端時：遠端沒有短語欄位（新版 payload）也不覆蓋本機', () => {
  const local = baseSettings({ customPhraseText: '詞\tci', customPhraseSchemas: ['luna_pinyin'] });
  const remote = syncableSettings(baseSettings({ pageSize: 9 }));
  assert.equal('customPhraseText' in remote, false);
  const merged = mergeRemoteSettings(local, remote);
  assert.equal(merged.customPhraseText, '詞\tci');
  assert.deepEqual(merged.customPhraseSchemas, ['luna_pinyin']);
});

test('主題只留本機：遠端 payload 沒有 themes 或有空清單都不覆蓋', () => {
  const local = baseSettings({ savedThemes: [theme(1)] });
  const kept = mergeRemoteSettings(local, { schema: 'luna_pinyin' });
  assert.equal(kept.savedThemes.length, 1);
  const cleared = mergeRemoteSettings(local, { savedThemes: [] });
  assert.deepEqual(cleared.savedThemes.map((item) => item.id), ['theme-1']);
});

test('簽章與回聲防護：剛套用的遠端內容不再 push，改了才 push', () => {
  const pulled = baseSettings({ pageSize: 8 });
  const signature = syncSignature(pulled);
  assert.equal(shouldPushLocal(pulled, signature), false);
  // key 順序不同（merge 後再 normalize）也視為同一份內容。
  const reordered = Object.fromEntries(Object.entries(pulled).reverse());
  assert.equal(syncSignature(reordered), signature);
  assert.equal(shouldPushLocal({ ...pulled, pageSize: 9 }, signature), true);
  assert.equal(shouldPushLocal(pulled, null), true);
  assert.equal(shouldPushLocal({ ...pulled, syncSettings: false }, signature), false);
});

test('只改主題（設定簽章不變）仍要推送；剛拉下來的主題不推', () => {
  const pulled = baseSettings({ savedThemes: [theme(1)] });
  const settingsSig = syncSignature(pulled);
  const themesSig = themeSignature(pulled.savedThemes);
  // 剛拉下來：設定與主題都一樣，不推。
  assert.equal(shouldPushLocal(pulled, settingsSig, themesSig), false);
  // 只加一個主題：設定簽章不變，但主題簽章變了，要推。
  assert.equal(shouldPushLocal({ ...pulled, savedThemes: [theme(1), theme(2)] }, settingsSig, themesSig), true);
  // 只改本機短語（不同步）：不推。
  assert.equal(shouldPushLocal({ ...pulled, customPhraseText: '新\txin' }, settingsSig, themesSig), false);
});

test('主題分塊：每塊數量與 bytes 都不超限，合併回來的順序與內容不變', () => {
  const themes = Array.from({ length: MAX_SAVED_THEMES }, (_, index) => theme(index));
  const chunks = chunkThemes(themes, { perChunk: 6 });
  assert.ok(chunks.length >= Math.ceil(themes.length / 6));
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 6);
    assert.ok(byteLength(chunk) <= 6000);
  }

  const plan = planThemeChunks(themes, { perChunk: 6 });
  assert.equal(plan.count, chunks.length);
  assert.equal(Object.keys(plan.entries).length, chunks.length);
  assert.equal(plan.entries[themeChunkKey(0)].length, 6);

  const merged = mergeThemeChunks(plan.entries, plan.count);
  assert.equal(merged.length, themes.length);
  assert.deepEqual(merged.map((item) => item.id), themes.map((item) => item.id));
});

test('主題分塊：分塊目錄的數量讓「刪到剩 0 個」也能表達', () => {
  assert.deepEqual(planThemeChunks([]).entries, {});
  assert.deepEqual(mergeThemeChunks({}, 0), []);
  // 殘留的舊分塊不在目錄範圍內，不該被撿回來。
  const stale = { [themeChunkKey(0)]: [theme(1)], [themeChunkKey(1)]: [theme(2)] };
  assert.deepEqual(mergeThemeChunks(stale, 1).map((item) => item.id), ['theme-1']);
});

test('主題分塊：key 依數字排序（-2 在 -10 之前）且忽略重複 id', () => {
  const entries = {
    [themeChunkKey(10)]: [theme(10)],
    [themeChunkKey(2)]: [theme(2)],
    [themeChunkKey(0)]: [theme(0), theme(0)],
    'other-key': [theme(99)],
  };
  assert.deepEqual(
    mergeThemeChunks(entries).map((item) => item.id),
    ['theme-0', 'theme-2', 'theme-10'],
  );
});

test('超量時丟出可辨識錯誤，不是靜默失敗', () => {
  const huge = {
    ...theme(1),
    theme: { ...theme(1).theme, fontFamily: 'x'.repeat(SYNC_ITEM_MAX_BYTES + 100) },
  };
  assert.throws(
    () => chunkThemes([huge]),
    (error) => error instanceof SyncPayloadTooLargeError && error.name === 'SyncPayloadTooLargeError',
  );
  assert.throws(
    () => assertSyncItemSize({ settings: 'x'.repeat(SYNC_ITEM_MAX_BYTES + 1) }, 'rime-settings-sync'),
    (error) => error instanceof SyncPayloadTooLargeError && /超過上限/.test(error.message),
  );
  // 沒超過就回傳實際 bytes，方便 background 記錄。
  assert.equal(assertSyncItemSize({ ok: true }, 'tiny'), byteLength({ ok: true }));
});

test('完整 payload 不含短語與主題，40 個主題不會撐爆主項目', () => {
  const local = baseSettings({
    customPhraseText: '你\tni',
    customPhraseSchemas: ['luna_pinyin'],
    savedThemes: Array.from({ length: MAX_SAVED_THEMES }, (_, index) => theme(index)),
  });
  const payload = { settings: syncableSettings(local), updatedAt: Date.now() };
  const text = JSON.stringify(payload);
  assert.equal(text.includes('customPhraseText'), false);
  assert.equal(text.includes('customPhraseSchemas'), false);
  assert.equal(text.includes('savedThemes'), false);
  assert.ok(assertSyncItemSize(payload, 'rime-settings-sync') <= SYNC_ITEM_MAX_BYTES);
  // 40 個主題分塊後超過主項目的 8 KB 上限，所以主題要另外分塊傳。
  assert.ok(byteLength(planThemeChunks(local.savedThemes).entries) > 8000);
});

test('回聲簽章用 normalize 後的值：被修剪的遠端設定不會被推回', () => {
  // 模擬遠端帶了本機沒安裝的自訂方案與指向它的站點規則。
  const merged = baseSettings({
    schema: 'my_custom_scheme',
    enabledSchemas: ['my_custom_scheme'],
    siteSchemas: { 'example.org': 'my_custom_scheme' },
  });
  // 本機 normalize（沒有 customSchemas）會把這些值濾掉／重置成預設。
  const applied = normalize(merged);
  assert.notEqual(syncSignature(merged), syncSignature(applied));

  const signature = applyRemoteSignature(applied);
  // 用實際寫入值算簽章：onChanged 看到套用後的內容，不該再 push。
  assert.equal(shouldPushLocal(applied, signature.settings, signature.themes), false);
  // 若沿用 merged 的舊簽章，會被誤判成本機修改而把修剪版推回遠端。
  assert.equal(
    shouldPushLocal(applied, syncSignature(merged), themeSignature(merged.savedThemes)),
    true,
  );
});

test('回聲簽章包含套用後的主題：normalize 砍掉的主題不會被推回', () => {
  const merged = baseSettings({
    savedThemes: [theme(1), { id: 'bad id', name: '壞資料', theme: {}, updatedAt: 1 }],
  });
  const applied = normalize(merged);
  assert.equal(applied.savedThemes.length, 1);

  const signature = applyRemoteSignature(applied);
  assert.equal(shouldPushLocal(applied, signature.settings, signature.themes), false);
  // 主題簽章若用 merged 算（2 個），會把少一個主題的版本推回去。
  assert.equal(
    shouldPushLocal(applied, signature.settings, themeSignature(merged.savedThemes)),
    true,
  );
});

test('主題分塊目錄數量夾到上限：壞資料不會讓 Array.from 爆掉', () => {
  assert.equal(MAX_THEME_CHUNKS, Math.ceil(MAX_SAVED_THEMES / 8));
  assert.equal(clampThemeChunkCount(0), 0);
  assert.equal(clampThemeChunkCount(1), 1);
  assert.equal(clampThemeChunkCount(41), MAX_THEME_CHUNKS);
  assert.equal(clampThemeChunkCount(1e9), MAX_THEME_CHUNKS);
  assert.equal(clampThemeChunkCount(-3), 0);
  assert.equal(clampThemeChunkCount(2.5), 0);
  assert.equal(clampThemeChunkCount('nope'), 0);
  // 模擬 readRemoteThemes：用夾住的值建 key 陣列，永遠不會超過 5 個。
  const keys = Array.from({ length: clampThemeChunkCount(1e9) }, (_, index) => themeChunkKey(index));
  assert.equal(keys.length, MAX_THEME_CHUNKS);
});

test('遠端主題目錄存在時以目錄數量為準', () => {
  const meta = { count: 2, updatedAt: 100 };
  assert.deepEqual(planRemoteThemes(meta), { kind: 'chunks', count: 2, clamped: false, rawCount: 2 });

  // 目錄明確 count=0 代表主題全部刪光。
  const deleted = planRemoteThemes({ count: 0, updatedAt: 200 });
  assert.equal(deleted.kind, 'chunks');
  assert.equal(deleted.count, 0);
});

test('遠端主題目錄：缺少或數量壞掉時保留本機，超過上限則夾住並標記', () => {
  const clamped = planRemoteThemes({ count: 1e9, updatedAt: 100 });
  assert.equal(clamped.kind, 'chunks');
  assert.equal(clamped.count, MAX_THEME_CHUNKS);
  assert.equal(clamped.clamped, true);
  assert.equal(clamped.rawCount, 1e9);

  // 沒有目錄，或負數／小數／非數字：不能當成 count=0（那會清空主題），保留本機。
  assert.deepEqual(planRemoteThemes(undefined), { kind: 'none' });
  assert.deepEqual(planRemoteThemes(null), { kind: 'none' });
  assert.deepEqual(planRemoteThemes({}), { kind: 'none' });
  assert.deepEqual(planRemoteThemes({ count: -1 }), { kind: 'none' });
  assert.deepEqual(planRemoteThemes({ count: 2.5 }), { kind: 'none' });
  assert.deepEqual(planRemoteThemes({ count: 'oops' }), { kind: 'none' });
});

test('同步 payload 版本閘門：只接受目前版本號，缺 v 或不認得都整包拒收', () => {
  assert.equal(
    checkSyncPayloadVersion({ v: SYNC_PAYLOAD_VERSION, settings: {}, updatedAt: 1 }).kind,
    'ok',
  );
  // 沒有 v：不知道格式，拒收。
  assert.deepEqual(checkSyncPayloadVersion({ settings: {}, updatedAt: 1 }), { kind: 'unsupported', v: undefined });
  assert.deepEqual(checkSyncPayloadVersion({}), { kind: 'unsupported', v: undefined });

  // 有 v 但不是目前版本 → 拒收整包。
  const future = checkSyncPayloadVersion({ v: SYNC_PAYLOAD_VERSION + 1, settings: {}, updatedAt: 1 });
  assert.deepEqual(future, { kind: 'unsupported', v: SYNC_PAYLOAD_VERSION + 1 });
  assert.deepEqual(checkSyncPayloadVersion({ v: 0 }), { kind: 'unsupported', v: 0 });
  // 型別嚴格：字串、null 都不算認得的版本。
  assert.deepEqual(checkSyncPayloadVersion({ v: '1' }), { kind: 'unsupported', v: '1' });
  assert.deepEqual(checkSyncPayloadVersion({ v: null }), { kind: 'unsupported', v: null });
  // raw 本身不是物件：沒有 v 可言，一律不支持。
  assert.deepEqual(checkSyncPayloadVersion(null), { kind: 'unsupported', v: undefined });
  assert.deepEqual(checkSyncPayloadVersion(undefined), { kind: 'unsupported', v: undefined });
});
