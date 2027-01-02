/**
 * 設定頁覆蓋守門：每一個使用者可改的設定，都要有對應的 UI 控制項。
 *
 * 做法：掃 `entrypoints/options/main.ts`／`index.html` 的 `data-setting` 標註，
 * 跟 `DEFAULT_SETTINGS` 的 key 對照。新增設定卻忘了給 UI（或忘了加
 * `data-setting`）時，這條測試會失敗，並列出缺少的 key。
 *
 * 少數設定沒有「單一控制項」（表單、對話框、衍生欄位），列在 ALLOWED 並註明
 * 原因；那份清單也必須是 DEFAULT_SETTINGS 的子集，避免留下過時的例外。
 *
 * 執行：node --test tests/unit/options-controls.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS } from '../../src/lib/settings-normalize.ts';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

/** 沒有單一 UI 控制項、由其他流程涵蓋的設定。 */
const ALLOWED = {
  schema: '方案卡片的「使用」按鈕；需要已安裝方案，由方案/fast 測試涵蓋',
  enabledSchemas: '方案勾選框；涉及「至少一個方案」與確認框',
  blacklist: '網站頁表單（新增／移除／改名）',
  siteSchemas: '網站頁表單（每站方案）',
  codeModeSites: '網站頁表單（程式碼模式）',
  customPhraseText: '短語 textarea；需要內容驗證與部署',
  customPhraseSchemas: '部署短語時寫入的衍生欄位',
  savedThemes: '「另存目前主題」對話框',
  onboarded: '引導卡按鈕（一次性）',
};

function readControlKeys() {
  const files = [
    path.join(repoRoot, 'entrypoints/options/main.ts'),
    path.join(repoRoot, 'entrypoints/options/index.html'),
  ];
  const keys = new Set();
  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    for (const match of source.matchAll(/data-setting="([^"]+)"/g)) {
      const value = match[1];
      // 巢狀路徑（例如 candidateTheme.radius）以最上層 key 代表。
      const top = value.split('.')[0];
      if (top && !top.includes('${')) keys.add(top);
    }
  }
  return keys;
}

test('每個 DEFAULT_SETTINGS key 都有 data-setting 或列在 ALLOWED', () => {
  const declared = readControlKeys();
  const settingsKeys = Object.keys(DEFAULT_SETTINGS);
  const missing = settingsKeys.filter((key) => !declared.has(key) && !(key in ALLOWED));
  assert.deepEqual(
    missing,
    [],
    `這些設定沒有任何 data-setting 控制項，也沒有列在 ALLOWED：${missing.join(', ')}`,
  );
});

test('data-setting 沒有拼錯的 key', () => {
  const declared = readControlKeys();
  const settingsKeys = new Set(Object.keys(DEFAULT_SETTINGS));
  const unknown = [...declared].filter((key) => !settingsKeys.has(key));
  assert.deepEqual(unknown, [], `data-setting 指到不存在的設定：${unknown.join(', ')}`);
});

test('ALLOWED 只列真的存在、且真的沒有控制項的 key', () => {
  const declared = readControlKeys();
  const settingsKeys = new Set(Object.keys(DEFAULT_SETTINGS));
  for (const key of Object.keys(ALLOWED)) {
    assert.ok(settingsKeys.has(key), `ALLOWED 留下了不存在的設定：${key}`);
    assert.ok(!declared.has(key), `${key} 已經有 data-setting 了，請從 ALLOWED 移除`);
  }
});

test('主要設定都有控制項（避免被誤放進 ALLOWED）', () => {
  const declared = readControlKeys();
  for (const key of [
    'enabled',
    'pageSize',
    'theme',
    'fontSize',
    'inlinePreedit',
    'showComments',
    'showCodeHints',
    'candidateLayout',
    'menuHotkey',
    'pageKeys',
    'hanziforms',
    'hkOpencc',
    'defaultAsciiMode',
    'digitSeparatorAscii',
    'showSpellingHints',
    'syncSettings',
    'customPhraseScope',
    'language',
    'candidateTheme',
    'options',
  ]) {
    assert.ok(declared.has(key), `主要設定 ${key} 缺少 data-setting 控制項`);
  }
});
