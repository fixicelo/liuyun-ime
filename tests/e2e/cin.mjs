/**
 * .cin 匯入的瀏覽器路徑：選本機 qcode-sample.cin → 部署 → 登記方案 → 打 [n／Shift+2。
 * 執行：node tests/e2e/cin.mjs（需先 pnpm build）
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  extensionIdFor,
  launchChrome,
  log,
  openExtensionPage,
  profileFor,
  sleep,
  waitFor,
  withCleanup,
} from './lib/harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.resolve(here, '../fixtures/cin/qcode-sample.cin');
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9383);
const cleanup = withCleanup();
const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('cin'), url: 'about:blank' });
cleanup(() => chrome.kill());

try {
  const options = await openExtensionPage(CDP_PORT, extensionIdFor(), 'options.html#schemas');
  // 0.14 起「自訂／匯入 .cin」收在頂欄按鈕打开的 dialog 裡，不再是頁面上的常駐區塊。
  // 第一次開設定頁要等 offscreen 引擎建立，慢的 CI 可能要重試數次；
  // 不要在 init 綁好 nav listener 之前只 sleep 一次就 click。
  await waitFor(
    async () =>
      await options.eval(`(() => {
        if (document.querySelector('#open-custom-scheme')) return true;
        document.querySelector('[data-page=schemas]')?.click();
        return !!document.querySelector('#open-custom-scheme');
      })()`),
    {
      timeout: 90000,
      what: '自訂方案入口',
    },
  );
  await options.eval('document.querySelector("#open-custom-scheme")?.click(); "ok"');
  await waitFor(async () => options.eval('!!document.querySelector("#cin-file-input")'), {
    what: '自訂方案 dialog 的 .cin 匯入區',
  });
  const zipUi = await options.eval(`({
    input: !!document.querySelector('#zip-file-input'),
    accept: document.querySelector('#zip-file-input')?.getAttribute('accept'),
    pick: document.querySelector('#zip-pick')?.textContent.trim(),
  })`);
  log('zip UI', JSON.stringify(zipUi));
  assert.equal(zipUi.input, true, '自訂方案 dialog 應有方案包 .zip 匯入輸入');
  assert.match(String(zipUi.accept), /\.zip/, '方案包輸入應收 .zip');
  assert.match(String(zipUi.pick), /zip/i, '方案包按鈕應提到 zip');

  await options.send('DOM.enable');
  const documentNode = await options.send('DOM.getDocument', { depth: 1 });
  const fileInput = await options.send('DOM.querySelector', {
    nodeId: documentNode.root.nodeId,
    selector: '#cin-file-input',
  });
  if (!fileInput.nodeId) throw new Error('找不到 #cin-file-input');
  await options.send('DOM.setFileInputFiles', { nodeId: fileInput.nodeId, files: [fixture] });

  log('已選擇 .cin，等待部署…');
  await waitFor(
    async () => ((await options.eval('document.querySelector("#cin-status")?.textContent || ""'))).includes('已匯入'),
    { timeout: 120000, what: '.cin 匯入完成' },
  );
  log('狀態：', await options.eval('document.querySelector("#cin-status")?.textContent'));
  const bodyText = await options.eval('document.body.innerText');
  assert.match(bodyText, /快碼/, '已安裝卡片應顯示「快碼」');
  assert.match(bodyText, /CIN/, 'CIN 來源應標成 CIN');
  assert.equal(
    await options.eval('!!document.querySelector(\'[data-pack-id="cin_qcode"]\')'),
    true,
    'CIN 方案列應存在',
  );

  // 自訂 .cin 也要能查碼：sidebar 直接讀 /rime/<id>.dict.yaml。
  const side = await openExtensionPage(CDP_PORT, extensionIdFor(), 'sidepanel.html');
  await sleep(900);
  await side.eval(`document.querySelector('#tab-lookup')?.click(); "ok"`);
  await sleep(400);
  await side.eval(`(() => { const el = document.querySelector('#lookup-query'); el.value = '仍然'; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await waitFor(
    async () => (await side.eval(`[...document.querySelectorAll('.lookup-code')].map((n) => n.textContent.trim()).join('|')`)).includes('abc'),
    { timeout: 20000, what: '自訂 .cin 查碼' },
  );
  const cinLookup = await side.eval(`({
    schemas: [...document.querySelectorAll('.lookup-schema')].map((n) => n.textContent.trim()),
    codes: [...document.querySelectorAll('.lookup-code')].map((n) => n.textContent.trim()),
  })`);
  log('CIN lookup', JSON.stringify(cinLookup));
  if (!cinLookup.schemas.some((name) => /快碼/.test(name))) {
    throw new Error('自訂 .cin 查碼沒有顯示方案名稱：' + JSON.stringify(cinLookup));
  }

  // 碼表選項已從卡片內收進「⋯ → 碼表選項」dialog。
  await options.eval(
    'document.querySelector(\'[data-pack-id="cin_qcode"] [data-action="more"]\')?.click(); "ok"',
  );
  await waitFor(async () => options.eval('!!document.querySelector(\'[data-menu-action="cin"]\')'), {
    what: 'CIN 方案選單',
  });
  await options.eval('document.querySelector(\'[data-menu-action="cin"]\')?.click(); "ok"');
  await waitFor(async () => options.eval('!!document.querySelector("#cin-options-dialog")'), {
    what: 'CIN 碼表選項 dialog',
  });
  assert.equal(
    await options.eval('!!document.querySelector(\'[data-cin-sentence="cin_qcode"]\')'),
    true,
    '碼表選項 dialog 應有連打選項',
  );
  await options.eval('document.querySelector("#close-cin-options")?.click(); "ok"');

  // 重開設定頁後 kind 仍要在（loadCustomSchemes 不能把它濾掉）。
  options.events.length = 0;
  await options.send('Page.reload', { ignoreCache: true });
  await waitFor(() => options.events.some((event) => event.method === 'Page.loadEventFired'), {
    timeout: 20000,
    what: '設定頁重新載入',
  });
  await waitFor(
    async () =>
      await options.eval(`(() => {
        if (document.querySelector('#open-custom-scheme')) return true;
        document.querySelector('[data-page=schemas]')?.click();
        return !!document.querySelector('#open-custom-scheme');
      })()`),
    {
      timeout: 60000,
      what: '重載後的自訂方案入口',
    },
  );
  await options.eval('document.querySelector("#open-custom-scheme")?.click(); "ok"');
  await waitFor(async () => options.eval('!!document.querySelector(".cin-import")'), {
    what: '重載後的自訂方案 dialog',
  });
  assert.match(await options.eval('document.body.innerText'), /CIN/, '重載後 CIN 標記消失');

  const custom = await options.eval(
    '(async () => (await chrome.storage.local.get("customSchemas")).customSchemas)()',
  );
  assert.ok(
    Array.isArray(custom) && custom.some((entry) => entry?.id === 'cin_qcode'),
    `customSchemas 沒有 cin_qcode：${JSON.stringify(custom)}`,
  );

  const schemaList = await options.eval(`new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ target: 'offscreen', cmd: 'schemaList' }, (response) => {
      if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
      else if (!response || !response.ok) reject(new Error(JSON.stringify(response)));
      else resolve(response.result);
    });
  })`);
  assert.ok(
    Array.isArray(schemaList) && schemaList.some((entry) => entry.id === 'cin_qcode'),
    '引擎沒有登記 cin_qcode',
  );

  log('CIN E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
