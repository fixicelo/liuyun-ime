/**
 * 網站頁的「網站輸入方案」：萬用字元規則、匯出／匯入。
 * 執行：node tests/e2e/sites.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9384);
const cleanup = withCleanup();

const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('sites'), url: 'about:blank' });
cleanup(() => chrome.kill());

const importFile = path.join(os.tmpdir(), `rime-site-schemes-${process.pid}.json`);
fs.writeFileSync(
  importFile,
  JSON.stringify({
    siteSchemas: {
      '*.example.org': 'luna_pinyin',
      'example.net/docs': 'luna_pinyin',
      'bad host/value': 'luna_pinyin',
      'example.edu': 'not_installed_schema',
    },
  }),
  'utf8',
);
cleanup(() => fs.rmSync(importFile, { force: true }));

try {
  const options = await openExtensionPage(CDP_PORT, extensionIdFor(), 'options.html#sites');
  await patchSettings(options, {
    enabled: true,
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin'],
    onboarded: true,
    siteSchemas: {},
  });
  await options.send('Page.reload', { ignoreCache: true });
  await new Promise((resolve) => setTimeout(resolve, 2000));
  await options.eval(`location.hash = '#sites'`);
  await new Promise((resolve) => setTimeout(resolve, 600));

  const readRules = async () =>
    options.eval(`(async () => (await chrome.storage.local.get('settings')).settings.siteSchemas)()`);

  // 1) 萬用字元規則可以加入
  await options.eval(`(() => {
    document.querySelector('#site-schema-domain').value = '*.example.com/docs/*';
    document.querySelector('#add-site-schema').requestSubmit();
  })()`);
  await new Promise((resolve) => setTimeout(resolve, 800));
  const afterAdd = await readRules();
  log('rules after add', JSON.stringify(afterAdd));
  if (afterAdd['*.example.com/docs/*'] !== 'luna_pinyin') {
    throw new Error('萬用字元規則沒有存進 settings：' + JSON.stringify(afterAdd));
  }
  const listed = await options.eval(`[...document.querySelectorAll('.site-rule')].map((row) => row.dataset.rule)`);
  if (!listed.includes('*.example.com/docs/*')) throw new Error('列表沒有顯示萬用字元規則：' + JSON.stringify(listed));

  // 2) 不合法規則要被拒絕
  await options.eval(`(() => {
    document.querySelector('#site-schema-domain').value = 'example.com/bad path';
    document.querySelector('#add-site-schema').requestSubmit();
  })()`);
  await new Promise((resolve) => setTimeout(resolve, 600));
  const afterBad = await readRules();
  const rejected = !Object.keys(afterBad).some((rule) => rule.includes('bad path'));
  log('rules after bad input', JSON.stringify(afterBad), 'rejected', rejected);
  if (!rejected) throw new Error('含空白的路徑規則沒有被拒絕');

  // 3) 匯出：攔截 createObjectURL 讀出 JSON（headless 不下載檔案）
  const exported = await options.eval(`(() => new Promise((resolve) => {
    const original = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      blob.text().then((text) => { URL.createObjectURL = original; resolve(text); });
      return 'blob:stub';
    };
    document.querySelector('#export-site-schemas').click();
  }))()`);
  log('exported', exported);
  const exportPayload = JSON.parse(exported);
  if (!exportPayload.siteSchemas || !exportPayload.siteSchemas['*.example.com/docs/*']) {
    throw new Error('匯出的 JSON 不含規則：' + exported);
  }

  // 4) 匯入：略過壞規則與未安裝方案，只加可用的
  await options.send('DOM.enable');
  const document_node = await options.send('DOM.getDocument', { depth: 1 });
  const fileInput = await options.send('DOM.querySelector', {
    nodeId: document_node.root.nodeId,
    selector: '#site-schemas-file',
  });
  if (!fileInput.nodeId) throw new Error('找不到 #site-schemas-file');
  await options.send('DOM.setFileInputFiles', { nodeId: fileInput.nodeId, files: [importFile] });
  await new Promise((resolve) => setTimeout(resolve, 1500));

  const afterImport = await readRules();
  log('rules after import', JSON.stringify(afterImport));
  if (afterImport['*.example.org'] !== 'luna_pinyin') throw new Error('匯入沒有加入 *.example.org');
  if (afterImport['example.net/docs'] !== 'luna_pinyin') throw new Error('匯入沒有加入 example.net/docs');
  if (afterImport['example.edu']) throw new Error('未安裝方案的規則不該被匯入');
  if (afterImport['bad host/value']) throw new Error('格式錯誤的規則不該被匯入');

  log('SITES E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
