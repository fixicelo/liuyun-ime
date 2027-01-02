/**
 * 引擎主線回歸：內建方案打字 → 部署 → 懶載入下載方案（pinyin-simp、cangjie5）
 * → 再部署 → 部署後打字仍正常。
 *
 * 這是最慢的一條（含真實部署），跑之前先 `pnpm build`。
 * 執行：node tests/e2e/engine.mjs
 */
import {
  CDP,
  cdpFetch,
  extensionIdFor,
  launchChrome,
  log,
  openExtensionPage,
  overlayText,
  patchSettings,
  pressEscape,
  profileFor,
  startStaticServer,
  typeText,
  waitForOverlay,
  waitForPageTarget,
  withCleanup,
} from './lib/harness.mjs';

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 8799);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9333);
const cleanup = withCleanup();

const site = `<!doctype html><meta charset="utf-8"><title>rime e2e</title>
<body style="font:16px system-ui;padding:20px">
<h3>rime e2e</h3>
<input id="i" style="width:400px;font-size:20px;padding:8px" autofocus>
<div id="out"></div>`;

const server = startStaticServer({ port: PAGE_PORT, html: site });
await server.ready;

const chrome = launchChrome({
  cdpPort: CDP_PORT,
  profile: profileFor('engine'),
  url: server.url,
});
cleanup(() => {
  chrome.kill();
  server.close();
});

const candidates = /你|尼|泥|擬|逆/;

try {
  const pageTarget = await waitForPageTarget(CDP_PORT, server.url);
  log('page target found');
  const cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  const id = extensionIdFor();
  log('extension id', id);
  const opts = await openExtensionPage(CDP_PORT, id, 'options.html');
  log('options ready', await opts.eval('location.href'));
  await patchSettings(opts, { enabled: true });

  await cdp.send('Page.reload', { ignoreCache: true });
  await new Promise((resolve) => setTimeout(resolve, 3000));
  await cdp.eval(`document.getElementById('i').focus()`);

  // --- 1. 內建朙月拼音 -------------------------------------------------------
  await typeText(cdp, 'ni');
  const baseline = await waitForOverlay(cdp, candidates, { timeout: 20000 });
  log('baseline overlay:', JSON.stringify(baseline.slice(0, 120)));
  if (!candidates.test(baseline)) {
    const diagnostic = await cdp.eval(`JSON.stringify({
      overlay: !!document.getElementById('rime-ime-overlay'),
      active: document.activeElement && document.activeElement.id,
      value: document.getElementById('i').value,
    })`);
    throw new Error('內建 luna_pinyin 沒有候選；diag=' + diagnostic);
  }
  await cdp.eval(`document.getElementById('i').value=''; document.getElementById('i').focus()`);
  await pressEscape(cdp);

  // --- 2. 種一個「下載方案」進 IndexedDB，驗證懶載入 -------------------------
  const seedFunction = `async (pack) => {
    const files = [];
    for (const name of pack.files) {
      const url = 'https://cdn.jsdelivr.net/npm/@rime-contrib/' + pack.id + '@' + pack.version + '/' + name;
      const response = await fetch(url);
      if (!response.ok) throw new Error(name + ': HTTP ' + response.status);
      files.push({ name, data: await response.arrayBuffer() });
    }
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
        const meta = { id: pack.id, name: pack.name, version: pack.version, schemaIds: pack.schemaIds, fileNames: files.map((f) => f.name), installedAt: now };
        tx.objectStore('schemas').put({ ...meta, files });
        tx.objectStore('schemaMeta').put(meta);
        tx.oncomplete = () => { db.close(); resolve(files.map((f) => f.name)); };
        tx.onerror = () => reject(tx.error);
      };
    });
    return files.length;
  }`;

  const seed = (pack) => opts.eval(`(${seedFunction})(${JSON.stringify(pack)})`, 180000);
  const seededPinyin = await seed({
    id: 'pinyin-simp',
    name: '袖珍簡化字拼音',
    version: '0.1.1',
    schemaIds: ['pinyin_simp'],
    files: ['pinyin_simp.prism.bin', 'pinyin_simp.reverse.bin', 'pinyin_simp.schema.yaml', 'pinyin_simp.table.bin'],
  });
  log('seeded pinyin-simp files:', seededPinyin);

  await opts.eval(`(async () => {
    const current = (await chrome.storage.local.get('settings')).settings;
    const enabledSchemas = [...new Set([...(current.enabledSchemas || []), 'pinyin_simp'])];
    await chrome.storage.local.set({ settings: { ...current, schema: 'pinyin_simp', enabledSchemas } });
    return 'ok';
  })()`);
  await new Promise((resolve) => setTimeout(resolve, 600));
  await cdp.eval(`document.getElementById('i').focus()`);
  await typeText(cdp, 'ni', { waitMs: 500 });
  const lazyPinyin = await waitForOverlay(cdp, candidates, { timeout: 20000 });
  log('lazy pinyin_simp overlay:', JSON.stringify(lazyPinyin.slice(0, 120)));
  if (!candidates.test(lazyPinyin)) throw new Error('懶載入 pinyin_simp 沒有候選');

  // --- 3. 第二個較重的 pack（倉頡）------------------------------------------
  await cdp.eval(`document.getElementById('i').value=''`);
  await pressEscape(cdp);
  const seededCangjie = await seed({
    id: 'cangjie',
    name: '倉頡五代',
    version: '0.1.3',
    schemaIds: ['cangjie5', 'cangjie5_express'],
    files: [
      'cangjie5.prism.bin',
      'cangjie5.reverse.bin',
      'cangjie5.schema.yaml',
      'cangjie5.table.bin',
      'cangjie5_express.prism.bin',
      'cangjie5_express.schema.yaml',
    ],
  });
  log('seeded cangjie files:', seededCangjie);
  await opts.eval(`(async () => {
    const current = (await chrome.storage.local.get('settings')).settings;
    const enabledSchemas = [...new Set([...(current.enabledSchemas || []), 'cangjie5'])];
    await chrome.storage.local.set({ settings: { ...current, schema: 'cangjie5', enabledSchemas } });
    return 'ok';
  })()`);
  await new Promise((resolve) => setTimeout(resolve, 600));
  await cdp.eval(`document.getElementById('i').focus()`);
  await typeText(cdp, 'a', { waitMs: 500 });
  const lazyCangjie = await waitForOverlay(cdp, /日|曰|明|昌|旱/, { timeout: 30000 });
  log('lazy cangjie5 overlay:', JSON.stringify(lazyCangjie.slice(0, 160)));
  if (!/日|曰|明|昌|旱/.test(lazyCangjie)) throw new Error('懶載入 cangjie5 沒有候選');

  // --- 4. 有下載方案時的部署 ------------------------------------------------
  const deployStart = Date.now();
  await opts.eval(`(() => {
    window.__dep = { done: false };
    chrome.runtime.sendMessage({ target: 'background', type: 'rime', cmd: 'deploy', args: {} })
      .then((r) => { window.__dep = { done: true, r }; })
      .catch((e) => { window.__dep = { done: true, err: String(e) }; });
    return 'started';
  })()`);
  let deploy;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    deploy = await opts.eval('window.__dep');
    if (deploy.done) break;
    if (Date.now() - deployStart > 600000) throw new Error('部署逾時 600s');
  }
  log('deploy result:', JSON.stringify(deploy.r ?? deploy), 'in', Date.now() - deployStart, 'ms');
  if (!deploy.r || deploy.r.ok !== true) throw new Error('部署失敗：' + JSON.stringify(deploy));
  if (Date.now() - deployStart > 120000) {
    throw new Error('有下載方案的部署太慢：' + (Date.now() - deployStart) + 'ms');
  }

  // --- 5. 部署後打字仍要正常 ------------------------------------------------
  await opts.eval(`(async () => {
    const current = (await chrome.storage.local.get('settings')).settings;
    await chrome.storage.local.set({ settings: { ...current, schema: 'pinyin_simp' } });
    return 'ok';
  })()`);
  await new Promise((resolve) => setTimeout(resolve, 600));
  await cdp.eval(`document.getElementById('i').value=''; document.getElementById('i').focus()`);
  await pressEscape(cdp);
  await typeText(cdp, 'ni', { waitMs: 500 });
  const afterDeploy = await waitForOverlay(cdp, candidates, { timeout: 20000 });
  log('post-deploy overlay:', JSON.stringify(afterDeploy.slice(0, 100)));
  if (!candidates.test(afterDeploy)) throw new Error('部署後打字壞了');

  log('ALL CHECKS PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED:', error && error.stack ? error.stack : String(error));
  process.exit(1);
}
