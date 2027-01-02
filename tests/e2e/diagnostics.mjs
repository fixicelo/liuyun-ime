/**
 * 診斷頁回歸測試：先確認「Rime 關閉」不是紅色失敗，再一鍵啟用並跑到全綠。
 *
 * 這條測試釘住兩個容易回頭的錯誤：
 *   - 把「Rime 關閉／網站排除」畫成 fail，讓一般設定狀態永遠看起來像壞掉；
 *   - 測到背景分頁的舊 content script 時，只丟一句無法連線，沒有可行動的修復。
 *
 * 執行：node tests/e2e/diagnostics.mjs（需先 pnpm build）
 */
import assert from 'node:assert/strict';
import {
  CDP,
  cdpFetch,
  extensionIdFor,
  launchChrome,
  log,
  openExtensionPage,
  patchSettings,
  profileFor,
  startStaticServer,
  waitFor,
  waitForCdp,
  waitForIme,
  withCleanup,
} from './lib/harness.mjs';

const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9486);
const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9487);
const cleanup = withCleanup();

const server = startStaticServer({
  port: PAGE_PORT,
  html: '<!doctype html><title>diagnostics probe</title><input id="i">',
});
await server.ready;
cleanup(() => server.close());

const chrome = launchChrome({
  cdpPort: CDP_PORT,
  profile: profileFor('diagnostics'),
  url: 'about:blank',
});
cleanup(() => chrome.kill());

const stepStates = (page) =>
  page.eval(`[...document.querySelectorAll('.diag-step')].map((row) => ({
    label: row.querySelector('.diag-step-name')?.textContent,
    state: row.querySelector('.diag-badge')?.dataset.state,
  }))`);

try {
  await waitForCdp(CDP_PORT);
  const targets = await cdpFetch(CDP_PORT, '/json/list');
  const pageTarget = targets.find((target) => target.type === 'page');
  assert.ok(pageTarget, '找不到可導覽的分頁');
  const web = new CDP(pageTarget.webSocketDebuggerUrl);
  await web.ready;
  await web.send('Runtime.enable');
  await web.send('Page.enable');
  await web.send('Page.navigate', { url: server.url });
  await waitForIme(web);

  const options = await openExtensionPage(CDP_PORT, extensionIdFor(), 'options.html');
  await patchSettings(options, { enabled: false, onboarded: true, language: 'zh-Hant' });
  await waitFor(
    async () => await options.eval(`document.querySelector('#language [data-setting-value="zh-Hant"]')?.getAttribute('aria-pressed') === 'true'
      && document.documentElement.lang === 'zh-Hant'`),
    { timeout: 8000, what: '介面語言套用 zh-Hant' },
  );
  await options.eval(`location.hash = '#diagnostics'`);

  await waitFor(
    async () => {
      const title = await options.eval(`document.querySelector('.diag-hero h2')?.textContent`);
      const steps = await options.eval(`document.querySelectorAll('.diag-step').length`);
      return Boolean(title) && title !== '檢查中…' && title !== '準備檢查' && steps >= 6;
    },
    { timeout: 25000, what: '診斷頁完成第一輪' },
  );

  const heroOff = await options.eval(`document.querySelector('.diag-hero h2')?.textContent`);
  assert.match(String(heroOff), /流雲目前關閉|Liuyun is off/, `流雲關閉時應顯示設定狀態，而不是失敗：${heroOff}`);
  const offStates = await stepStates(options);
  assert.deepEqual(
    offStates.filter((step) => step.state === 'fail'),
    [],
    `流雲關閉不應出現紅色失敗：${JSON.stringify(offStates)}`,
  );
  assert.ok(
    offStates.some((step) => /按鍵攔截|Key interception/.test(step.label) && step.state === 'warn'),
    '按鍵攔截應標成「注意」並提供啟用按鈕',
  );

  const clicked = await options.eval(`(() => {
    const button = document.querySelector('[data-diag-action="enable-rime"]');
    if (!button) return false;
    button.click();
    return true;
  })()`);
  assert.equal(clicked, true, '找不到「啟用流雲」修復按鈕');

  await waitFor(
    async () => (await options.eval(`document.querySelector('.diag-hero h2')?.textContent`)) === '可以正常輸入',
    { timeout: 30000, what: '啟用後診斷全綠' },
  );
  const onStates = await stepStates(options);
  assert.deepEqual(
    onStates.filter((step) => step.state === 'fail'),
    [],
    `啟用後仍有失敗：${JSON.stringify(onStates)}`,
  );
  assert.ok(
    onStates.some((step) => /實際組字|Live composition/.test(step.label) && step.state === 'pass'),
    '啟用後應測到實際組字',
  );

  // 系統輸入法攔截時，快速檢查要看得出來（keyCode 229／isComposing）。
  await options.eval(`(() => {
    const pad = document.querySelector('#diag-key-pad');
    pad?.focus();
    pad?.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Process', code: '', keyCode: 229, bubbles: true, cancelable: true,
    }));
  })()`);
  await waitFor(
    async () => (await options.eval(`document.querySelector('#diag-key-pad')?.dataset.state`)) === 'warn',
    { timeout: 3000, what: '按鍵檢查標出系統輸入法' },
  );

  const targetOptions = await options.eval(`document.querySelector('#diag-target')?.options.length ?? 0`);
  assert.ok(targetOptions > 0, '測試分頁選單應列出可測試的分頁');

  log('diagnostics states (off)', JSON.stringify(offStates));
  log('diagnostics states (on)', JSON.stringify(onStates));
  log('DIAGNOSTICS E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
