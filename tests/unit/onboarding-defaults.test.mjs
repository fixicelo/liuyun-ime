/**
 * 0-step onboarding 的預設值與 normalize 行為。
 *
 * 目標：全新安裝不用任何必要設定就能打字（enabled:true + 內建 luna_pinyin），
 * 但已明確存下 enabled:false 的設定必須維持停用：normalize 只有在完全
 * 沒有存過 enabled 時才採用預設 true。
 *
 * 這些測試不需要 wxt/browser。
 * 執行：node --experimental-strip-types --test tests/unit/*.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_RIME_OPTIONS,
  DEFAULT_SETTINGS,
  localeHanziForms,
  normalize,
} from '../../src/lib/settings-normalize.ts';
import { defaultOptionsForSchema } from '../../src/lib/schema-catalog.ts';

test('全新安裝預設就能打字：enabled + 內建朙月拼音，onboarded 仍是 false', () => {
  assert.equal(DEFAULT_SETTINGS.enabled, true);
  assert.equal(DEFAULT_SETTINGS.schema, 'luna_pinyin');
  assert.deepEqual(DEFAULT_SETTINGS.enabledSchemas, ['luna_pinyin']);
  // 歡迎頁還是會開，只是可選導覽；不影響直接打字。
  assert.equal(DEFAULT_SETTINGS.onboarded, false);
});

test('全新安裝的介面語言預設 auto（跟隨瀏覽器）', () => {
  assert.equal(DEFAULT_SETTINGS.language, 'auto');
  // storage 完全沒有 settings 時，normalize 直接採用新預設。
  assert.equal(normalize(undefined).language, 'auto');
  // 只存了其他欄位（沒有 language）也一樣。
  assert.equal(normalize({ fontSize: 16 }).language, 'auto');
});

test('既有使用者已存的語言不會被新預設蓋掉', () => {
  // 已存的介面語言偏好（包括 auto）照樣保留。
  assert.equal(normalize({ language: 'auto' }).language, 'auto');
  assert.equal(normalize({ language: 'zh-Hans' }).language, 'zh-Hans');
  assert.equal(normalize({ language: 'en' }).language, 'en');
  assert.equal(normalize({ language: 'zh-Hant' }).language, 'zh-Hant');
});

test('無法辨識的 language 值退回 auto，跟隨瀏覽器', () => {
  assert.equal(normalize({ language: 'fr' }).language, 'auto');
  assert.equal(normalize({ language: null }).language, 'auto');
});

test('localeHanziForms：簡體 locale → simp、台灣 → tw、香港 → hk、英文／其他 → trad', () => {
  assert.equal(localeHanziForms('zh-CN'), 'simp');
  assert.equal(localeHanziForms('zh-Hans'), 'simp');
  assert.equal(localeHanziForms('zh-Hans-CN'), 'simp');
  assert.equal(localeHanziForms('zh-SG'), 'simp');
  assert.equal(localeHanziForms('zh-TW'), 'tw');
  assert.equal(localeHanziForms('zh-Hant-TW'), 'tw');
  assert.equal(localeHanziForms('zh-HK'), 'hk');
  assert.equal(localeHanziForms('zh-Hant-HK'), 'hk');
  assert.equal(localeHanziForms('zh-Hant'), 'trad');
  assert.equal(localeHanziForms('zh'), 'trad');
  assert.equal(localeHanziForms('ja-JP'), 'trad');
  assert.equal(localeHanziForms('en-US'), 'trad');
  assert.equal(localeHanziForms(undefined), 'trad');
});

test('新安裝跟隨 navigator.language：zh-CN → 簡體字、zh-TW → 台灣字、zh-HK → 香港字', () => {
  assert.equal(normalize(undefined, undefined, 'zh-CN').hanziforms, 'simp');
  assert.equal(normalize({}, undefined, 'zh-Hans-CN').hanziforms, 'simp');
  assert.equal(normalize(undefined, undefined, 'zh-TW').hanziforms, 'tw');
  assert.equal(normalize(undefined, undefined, 'zh-HK').hanziforms, 'hk');
  assert.equal(normalize(undefined, undefined, 'zh-Hant-TW').hanziforms, 'tw');
  assert.equal(normalize(undefined, undefined, 'ja-JP').hanziforms, 'trad');
  assert.equal(normalize(undefined).hanziforms, 'trad');
});

test('defaultAsciiMode 不跟 locale 強開；已存值保留（英文 locale 用家可自行開）', () => {
  assert.equal(normalize(undefined, undefined, 'en-US').defaultAsciiMode, false);
  assert.equal(normalize(undefined, undefined, 'zh-CN').defaultAsciiMode, false);
  assert.equal(normalize({ defaultAsciiMode: true }, undefined, 'en-US').defaultAsciiMode, true);
  assert.equal(normalize({ defaultAsciiMode: false }, undefined, 'en-US').defaultAsciiMode, false);
});

test('明確存下的 hanziforms 不會被 locale 蓋掉', () => {
  for (const hanziforms of ['trad', 'simp', 'tw', 'hk']) {
    assert.equal(
      normalize({ hanziforms, options: { simplification: hanziforms !== 'trad' } }, undefined, 'zh-CN')
        .hanziforms,
      hanziforms,
    );
  }
});

test('locale 未明但已明確選過中文介面：字形沿用語言直覺', () => {
  assert.equal(normalize({ language: 'zh-Hans' }, undefined, 'en-US').hanziforms, 'simp');
  assert.equal(normalize({ language: 'zh-Hant' }, undefined, 'zh-CN').hanziforms, 'trad');
});

test('emoji_suggestion 新安裝預設關；已存的 true 保留', () => {
  assert.equal(DEFAULT_RIME_OPTIONS.emoji_suggestion, false);
  assert.equal(normalize(undefined).options.emoji_suggestion, false);
  assert.equal(defaultOptionsForSchema('luna_pinyin').emoji_suggestion, false);
  // 舊使用者已存 true：不能因為新預設而被關掉。
  const kept = normalize({ options: { emoji_suggestion: true } });
  assert.equal(kept.options.emoji_suggestion, true);
  // 明確存 false 也保留。
  assert.equal(normalize({ options: { emoji_suggestion: false } }).options.emoji_suggestion, false);
});

test('storage 完全沒有 settings：normalize 給出可用的預設', () => {
  const settings = normalize(undefined);
  assert.equal(settings.enabled, true);
  assert.equal(settings.schema, 'luna_pinyin');
  assert.deepEqual(settings.enabledSchemas, ['luna_pinyin']);
  assert.equal(settings.onboarded, false);
});

test('只存了部分欄位（例如舊流程只寫 language）也採用預設 enabled:true', () => {
  const settings = normalize({ language: 'zh-Hant' });
  assert.equal(settings.enabled, true);
  assert.equal(settings.schema, 'luna_pinyin');
  assert.deepEqual(settings.enabledSchemas, ['luna_pinyin']);
});

test('既有使用者存了 enabled:false：normalize 必須保留 false', () => {
  const disabled = normalize({
    enabled: false,
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin'],
    onboarded: true,
  });
  assert.equal(disabled.enabled, false);
  // 其他欄位照常正規化，不能因為 enabled 是 false 就走別條路。
  assert.equal(disabled.schema, 'luna_pinyin');
});

test('既有使用者 enabled:false + 自訂方案：仍然停用且方案不被洗掉', () => {
  const custom = 'my_custom_scheme';
  const disabled = normalize(
    { enabled: false, schema: custom, enabledSchemas: ['luna_pinyin', custom], onboarded: true },
    [custom],
  );
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.schema, custom);
  assert.ok(disabled.enabledSchemas.includes(custom));
});

test('updateSettings 的 read-modify-write 不會把 stored false 洗成 true', () => {
  // 模擬使用者手動停用後，任何一次設定寫入（字級、主題、語言…）都走
  // normalize({ ...current, ...patch })。
  const stored = { ...normalize(undefined), enabled: false };
  assert.equal(stored.enabled, false);

  const afterPageSize = normalize({ ...stored, pageSize: 7 });
  assert.equal(afterPageSize.enabled, false);
  assert.equal(afterPageSize.pageSize, 7);

  const afterTheme = normalize({ ...afterPageSize, theme: 'dark', language: 'en' });
  assert.equal(afterTheme.enabled, false);
  assert.equal(afterTheme.theme, 'dark');
});

test('停用後重新讀取（背景／content script）仍是停用', () => {
  // 背景第一次寫入 → 使用者停用 → 重新 normalize 兩次，都必須是 false。
  const firstRun = normalize(undefined);
  assert.equal(firstRun.enabled, true);
  const disabled = normalize({ ...firstRun, enabled: false });
  assert.equal(disabled.enabled, false);
  assert.equal(normalize({ ...disabled }).enabled, false);
});
