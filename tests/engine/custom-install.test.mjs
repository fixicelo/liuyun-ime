/**
 * 引擎層測試：自訂方案安裝（原樣收檔、同名檔案覆蓋、內建 id 不可佔用）與
 * 部署後的 session 自動恢復、部署快取失效。
 *
 * 整個檔案共用一次 boot；全綠依賴 public/engine/worker.js 已同步
 * （node scripts/sync-worker.mjs）。引擎只寫 MEMFS，不產生暫存檔。
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createEngine } from './harness.mjs';

const SHARED = '/usr/share/rime-data';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 測試用最小方案：echo_translator 直接回聲輸入，不需要詞典檔。 */
const ALPHA_SCHEMA_YAML = `# alpha 測試方案（引擎測試專用）
schema:
  schema_id: alpha_scheme
  name: alpha測試方案
  version: "1"
engine:
  processors:
    - speller
    - punctuator
    - selector
    - express_editor
  segmentors:
    - fallback_segmentor
  translators:
    - echo_translator
speller:
  alphabet: zyxwvutsrqponmlkjihgfedcba
`;

function file(name, text) {
  return { name, data: new TextEncoder().encode(text).buffer };
}

let engine;

before(async () => {
  engine = await createEngine();
  // 暖一次部署快取；接著停在已選 luna_pinyin 的狀態（部署後自動恢復的目標）。
  const baseline = await engine.call('deploy');
  assert.equal(baseline.status, 'success');
  await engine.setSchema('luna_pinyin');
});

after(() => {
  engine?.dispose();
});

test('原樣收檔：default.yaml 等保留檔照收，schema_list 換成所有已裝方案', async () => {
  const result = await engine.call('installCustomSource', {
    groups: [{
      files: [
        file('my_scheme.schema.yaml', ALPHA_SCHEMA_YAML.replace(/alpha_scheme/g, 'my_scheme')),
        file('default.yaml', '# 自訂全域設定\nschema_list:\n  - schema: my_scheme\n\nmenu:\n  page_size: 7\n'),
      ],
      schemas: [{ id: 'my_scheme', name: 'my' }],
    }],
  });
  assert.equal(result.status, 'success');
  assert.equal(engine.exists('/rime/default.yaml'), true, 'default.yaml 應原樣寫入');
  assert.equal(engine.exists('/rime/my_scheme.schema.yaml'), true, '同組其他檔案也應寫入');
  assert.match(engine.readFile('/rime/default.yaml'), /page_size: 7/, '使用者自己的設定要留著');
  const sharedDefault = engine.readFile(`${SHARED}/default.yaml`);
  assert.match(sharedDefault, /page_size: 7/);
  assert.match(sharedDefault, /schema: my_scheme/, 'schema_list 應含新方案');
  await engine.call('uninstallSchema', { id: 'my_scheme' });
  assert.equal(engine.exists('/rime/my_scheme.schema.yaml'), false, '移除自訂方案要清掉自己的檔案');
  assert.equal(engine.exists(`${SHARED}/my_scheme.schema.yaml`), false, '共享目錄的鏡射也要清掉');
  assert.equal(engine.exists('/rime/default.yaml'), false, '自己的 default.yaml 也要清掉');
});

test('default.yaml 沒有 schema_list 時補上一段，部署不會失敗', async () => {
  const result = await engine.call('installCustomSource', {
    groups: [{
      files: [
        file('plain_scheme.schema.yaml', ALPHA_SCHEMA_YAML.replace(/alpha_scheme/g, 'plain_scheme')),
        file('default.yaml', '# 只有 menu 設定的 default.yaml\nmenu:\n  page_size: 9\n'),
      ],
      schemas: [{ id: 'plain_scheme', name: 'plain' }],
    }],
  });
  assert.equal(result.status, 'success');
  const sharedDefault = engine.readFile(`${SHARED}/default.yaml`);
  assert.match(sharedDefault, /page_size: 9/);
  assert.match(sharedDefault, /schema: plain_scheme/);
  await engine.call('uninstallSchema', { id: 'plain_scheme' });
});

test('撞內建方案 id 的自訂方案被拒', async () => {
  await assert.rejects(
    engine.call('installCustomSource', {
      groups: [{
        files: [file('evil.schema.yaml', ALPHA_SCHEMA_YAML)],
        schemas: [{ id: 'luna_pinyin', name: '假拼音' }],
      }],
    }),
    /內建方案衝突：luna_pinyin/,
  );
  assert.equal(engine.exists('/rime/evil.schema.yaml'), false);
});

test('合法安裝只鏡射白名單，方案可用', async () => {
  const result = await engine.call('installCustomSource', {
    groups: [{
      files: [
        file('alpha_scheme.schema.yaml', ALPHA_SCHEMA_YAML),
        file('opencc/alpha.json', '{"name":"alpha"}'),
        file('alpha_notes.txt', '只是 /rime 裡的說明檔'),
      ],
      schemas: [{ id: 'alpha_scheme', name: 'alpha測試方案' }],
    }],
  });
  assert.equal(result.status, 'success');
  assert.equal(result.schemas[0].id, 'alpha_scheme');
  // 白名單：自己的 schema YAML 與 opencc/ 新檔有鏡射，其他檔案留在 /rime。
  assert.equal(engine.exists(`${SHARED}/alpha_scheme.schema.yaml`), true, 'own schema 應鏡射');
  assert.equal(engine.exists(`${SHARED}/opencc/alpha.json`), true, 'opencc 新檔應鏡射');
  assert.equal(engine.exists(`${SHARED}/alpha_notes.txt`), false, '非白名單檔不應鏡射');
  assert.equal(engine.exists('/rime/alpha_notes.txt'), true, '/rime 裡仍要有這份檔案');
  // 登記檔要記下這個方案，之後的 worker 重啟才有辦法還原。
  const registry = JSON.parse(engine.readFile('/rime/custom-scheme-registry.json'));
  assert.ok(registry.some((item) => item.id === 'alpha_scheme'), 'registry 缺 alpha_scheme');
  // 安裝完可以選用、真的能打字（echo 方案回聲輸入）。
  const schemaList = await engine.call('schemaList');
  assert.ok(schemaList.some((entry) => entry.id === 'alpha_scheme' && !entry.builtin));
  await engine.call('setIME', { schema: 'alpha_scheme' });
  assert.equal((await engine.call('status')).schema, 'alpha_scheme');
  const echo = await engine.call('process', { input: 'a' });
  assert.ok(echo && Array.isArray(echo.candidates), `echo 結果缺少 candidates：${JSON.stringify(echo)}`);
  assert.ok(echo.candidates.some((item) => (typeof item === 'string' ? item : item.text) === 'a'),
    `echo 候選沒有回聲：${JSON.stringify(echo.candidates)}`);
});

test('opencc 同路徑檔案：後裝的覆蓋先前的，/rime 與共享目錄都更新', async () => {
  const result = await engine.call('installCustomSource', {
    groups: [{
      files: [
        file('beta_scheme.schema.yaml', ALPHA_SCHEMA_YAML.replace(/alpha_scheme/g, 'beta_scheme')),
        file('opencc/alpha.json', '{"name":"beta 覆蓋 alpha 的檔"}'),
      ],
      schemas: [{ id: 'beta_scheme', name: 'beta測試方案' }],
    }],
  });
  assert.equal(result.status, 'success');
  assert.equal(engine.readFile('/rime/opencc/alpha.json'), '{"name":"beta 覆蓋 alpha 的檔"}');
  assert.equal(engine.readFile(`${SHARED}/opencc/alpha.json`), '{"name":"beta 覆蓋 alpha 的檔"}');
  const registry = JSON.parse(engine.readFile('/rime/custom-scheme-registry.json'));
  assert.ok(registry.some((item) => item.id === 'beta_scheme'), 'registry 應有 beta_scheme');
});

test('deploy 後自動選回原本方案，第一個按鍵仍正常', async () => {
  await engine.call('setIME', { schema: 'luna_pinyin' });
  // 改一個輸入檔強制真的重新部署（不是 skipped），才會走到「部署清 session」的路徑。
  await engine.writeConfig('luna_pinyin.custom.yaml', '# 只為了改變部署指紋\npatch:\n  speller/auto_select: false\n');
  const deployed = await engine.call('deploy');
  assert.equal(deployed.status, 'success');
  assert.notEqual(deployed.skipped, true, '指紋已變，不應跳過部署');
  const status = await engine.call('status');
  assert.equal(status.schema, 'luna_pinyin', '部署後應自動選回 luna_pinyin');
  const composing = await engine.call('process', { input: 'n' });
  assert.ok(composing && composing.state === 1, `部署後第一鍵應正常組字：${JSON.stringify(composing)}`);
});

test('部署失敗會作廢快取，重試不會回假成功', async () => {
  // 再改一次輸入檔：部署指紋變了，下一次 deploy 才會真的進到（被我們
  // patch 掉的）部署本體，而不是在指紋比對就回 skipped。
  await engine.writeConfig('luna_pinyin.custom.yaml', '# 再改一次指紋\npatch:\n  speller/auto_select: false\n');
  const Module = globalThis.Module;
  const originalCcall = Module.ccall;
  try {
    Module.ccall = function patchedCcall(name, ...rest) {
      if (name === 'deploy') throw new Error('fake deploy failure（測試）');
      return originalCcall.call(this, name, ...rest);
    };
    await assert.rejects(engine.call('deploy'), /fake deploy failure/);
  } finally {
    Module.ccall = originalCcall;
  }
  // 若失敗沒有作廢快取，這次會比對到舊指紋直接回 skipped:true 的假成功。
  const retried = await engine.call('deploy');
  assert.equal(retried.status, 'success');
  assert.notEqual(retried.skipped, true, '部署失敗後重試必須真的重新部署');
});

test('process／selectCandidate 回覆不是 JSON 時回 null 而不是錯誤', async () => {
  const Module = globalThis.Module;
  const originalCcall = Module.ccall;
  try {
    Module.ccall = function patchedCcall(name, ...rest) {
      if (name === 'process') return 'not-json{{{';
      if (name === 'select_candidate_on_current_page') return 'oops';
      return originalCcall.call(this, name, ...rest);
    };
    assert.equal(await engine.call('process', { input: 'n' }), null);
    assert.equal(await engine.call('selectCandidate', { index: 0 }), null);
  } finally {
    Module.ccall = originalCcall;
  }
  // 還原後引擎照常回 JSON。
  const recovered = await engine.call('process', { input: '{Escape}' });
  assert.ok(recovered === null || typeof recovered.state === 'number');
});

test('使用者詞典落盤改為尾沿 debounce，不再每鍵一次', async () => {
  await engine.call('setIME', { schema: 'luna_pinyin' });
  const FS = globalThis.Module.FS;
  const originalSyncfs = FS.syncfs;
  let syncCalls = 0;
  FS.syncfs = function countingSyncfs(populate, callback) {
    syncCalls += 1;
    return originalSyncfs.call(this, populate, callback);
  };
  try {
    await engine.call('process', { input: '{Escape}' });
    await engine.call('process', { input: 'n' });
    await engine.call('process', { input: 'i' });
    const committed = await engine.call('selectCandidate', { index: 0 });
    assert.ok(committed && committed.state === 0, `選字應提交：${JSON.stringify(committed)}`);
    await sleep(100);
    assert.equal(syncCalls, 0, '提交後 100ms 內不應該已經 syncfs（要 debounce）');
    await sleep(450);
    assert.ok(syncCalls >= 1, `尾沿 300ms 過後應該落盤一次，實際 ${syncCalls} 次`);
  } finally {
    FS.syncfs = originalSyncfs;
  }
});
