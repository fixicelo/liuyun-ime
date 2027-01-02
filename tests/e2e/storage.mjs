/**
 * 進階頁「方案資料用量」：列出每個 pack 的大小、可個別移除，
 * 「清除未使用方案資料」只清掉沒有啟用任何方案的 pack。
 *
 * 執行：node tests/e2e/storage.mjs
 */
import {
  CDP,
  extensionIdFor,
  launchChrome,
  log,
  openExtensionPage,
  patchSettings,
  profileFor,
  withCleanup,
} from './lib/harness.mjs';

const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9380);
const cleanup = withCleanup();

const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('storage'), url: 'about:blank' });
cleanup(() => chrome.kill());

const SEED = `async (packs) => {
  await new Promise((resolve, reject) => {
    const request = indexedDB.open('rime-schema-store', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('schemas')) db.createObjectStore('schemas', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('schemaMeta')) db.createObjectStore('schemaMeta', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('customSources')) db.createObjectStore('customSources', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('hashes')) db.createObjectStore('hashes');
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(['schemas', 'schemaMeta'], 'readwrite');
      const now = Date.now();
      for (const pack of packs) {
        const files = pack.sizes.map((size, index) => ({ name: pack.id + '-' + index + '.bin', data: new Uint8Array(size).buffer }));
        const meta = { id: pack.id, name: pack.name, version: '9.9.9', schemaIds: pack.schemaIds, fileNames: files.map((file) => file.name), installedAt: now, bytes: files.reduce((sum, file) => sum + file.data.byteLength, 0) };
        tx.objectStore('schemas').put({ ...meta, files });
        tx.objectStore('schemaMeta').put(meta);
      }
      tx.oncomplete = () => { db.close(); resolve(true); };
      tx.onerror = () => reject(tx.error);
    };
  });
  return packs.length;
}`;

try {
  const options = await openExtensionPage(CDP_PORT, extensionIdFor(), 'options.html#general');
  const seeded = await options.eval(`(${SEED})([
    { id: 'pinyin-simp', name: '袖珍簡化字拼音', schemaIds: ['pinyin_simp'], sizes: [1048576, 524288] },
    { id: 'cangjie', name: '倉頡五代', schemaIds: ['cangjie5', 'cangjie5_express'], sizes: [2097152] }
  ])`);
  log('seeded packs', seeded);

  // pinyin_simp 啟用中 → 算「使用中」；cangjie 未啟用 → 算「未使用」
  await patchSettings(options, {
    enabled: true,
    schema: 'pinyin_simp',
    enabledSchemas: ['luna_pinyin', 'pinyin_simp'],
    onboarded: true,
    // 其他 e2e suite 一樣釘住介面語言：預設 'auto' 會跟隨瀏覽器的 en-US，
    // 方案名會被英譯，下面的中文名斷言就唔穩定。
    language: 'zh-Hant',
  });

  const advanced = await openExtensionPage(CDP_PORT, extensionIdFor(), 'options.html#general');
  // hash 導覽不會重新載入頁面，等卡片把非同步用量算完
  await advanced.send('Page.reload', { ignoreCache: true });
  await new Promise((resolve) => setTimeout(resolve, 2500));
  await advanced.eval(`location.hash = '#advanced'`);
  await new Promise((resolve) => setTimeout(resolve, 800));
  log('hash', await advanced.eval('location.hash'), 'has card', await advanced.eval(`!!document.querySelector('#storage-usage')`));

  let state;
  for (let i = 0; i < 40; i++) {
    state = await advanced.eval(`({
      usage: document.querySelector('#storage-usage')?.textContent?.trim(),
      rows: [...document.querySelectorAll('.storage-row')].map((row) => ({
        name: row.querySelector('strong')?.textContent,
        size: row.querySelector('.storage-size')?.textContent,
        detail: row.querySelector('.storage-detail')?.textContent,
      })),
      status: document.querySelector('#storage-status')?.textContent,
    })`);
    if (state.rows.length >= 2 && state.usage && !state.usage.includes('正在計算')) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  log('storage card', JSON.stringify(state));
  if (!state.rows.some((row) => row.name === '袖珍簡化字拼音')) throw new Error('用量卡沒有列出 pinyin-simp');
  if (!state.rows.some((row) => row.name === '倉頡五代')) throw new Error('用量卡沒有列出 cangjie');
  const pinyinRow = state.rows.find((row) => row.name === '袖珍簡化字拼音');
  if (!/1\.5 MB/.test(pinyinRow.size || '')) throw new Error('大小計算不對：' + pinyinRow.size);
  if (!/(Scheme data|方案資料)/.test(state.usage || '')) throw new Error('沒有顯示總用量：' + state.usage);

  // 清除未使用（cangjie），保留使用中的 pinyin-simp
  await advanced.eval(`window.confirm = () => true; 'ok'`);
  await advanced.eval(`document.querySelector('#storage-clear-unused').click(); 'clicked'`);
  let after;
  for (let i = 0; i < 40; i++) {
    after = await advanced.eval(`(async () => ({
      rows: [...document.querySelectorAll('.storage-row')].map((row) => row.querySelector('strong')?.textContent),
      remaining: await new Promise((resolve) => {
        const request = indexedDB.open('rime-schema-store', 1);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('schemaMeta', 'readonly');
          const read = tx.objectStore('schemaMeta').getAllKeys();
          read.onsuccess = () => { db.close(); resolve(read.result); };
          read.onerror = () => resolve([]);
        };
        request.onerror = () => resolve([]);
      }),
    }))()`);
    if (after && !after.rows.includes('倉頡五代')) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  log('after clear', JSON.stringify(after));
  if (after.rows.includes('倉頡五代')) throw new Error('未使用的 cangjie 沒有被清掉');
  if (!after.rows.includes('袖珍簡化字拼音')) throw new Error('使用中的 pinyin-simp 被誤刪');
  if (!after.remaining.includes('pinyin-simp')) throw new Error('IndexedDB 裡的 pinyin-simp 不見了');
  if (after.remaining.includes('cangjie')) throw new Error('IndexedDB 裡的 cangjie 沒有被刪');

  log('STORAGE CARD E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
