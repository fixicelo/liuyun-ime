/**
 * 全域開關快捷鍵：Ctrl+Shift+Space 在頁面內要把擴充功能關掉／打開，
 * 而且 Chrome 的 commands API 與頁面攔截同時觸發時只能切一次（400ms 去重）。
 *
 * 執行：node tests/e2e/hotkey.mjs
 */
import {
  CDP,
  extensionIdFor,
  launchChrome,
  log,
  openExtensionPage,
  patchSettings,
  profileFor,
  startStaticServer,
  waitForPageTarget,
  withCleanup,
} from './lib/harness.mjs';

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9382);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9383);
const cleanup = withCleanup();

const server = startStaticServer({
  port: PAGE_PORT,
  html: '<!doctype html><meta charset="utf-8"><input id=i style="width:400px;font-size:20px" autofocus>',
});
await server.ready;

const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('hotkey'), url: server.url });
cleanup(() => {
  chrome.kill();
  server.close();
});

try {
  const pageTarget = await waitForPageTarget(CDP_PORT, server.url);
  const cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');

  const options = await openExtensionPage(CDP_PORT, extensionIdFor(), 'options.html#general');
  await patchSettings(options, {
    enabled: true,
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin'],
    onboarded: true,
  });

  await cdp.send('Page.reload', { ignoreCache: true });
  await new Promise((resolve) => setTimeout(resolve, 3000));
  await cdp.eval(`document.getElementById('i').focus()`);
  await cdp.send('Page.bringToFront');
  await new Promise((resolve) => setTimeout(resolve, 300));

  const readEnabled = async () => {
    const state = await options.eval(`(async () => (await chrome.storage.local.get('settings')).settings.enabled)()`);
    return state;
  };

  const pressToggle = async () => {
    const modifiers = 2 | 8; // Ctrl(2) + Shift(8)
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key: ' ',
      code: 'Space',
      windowsVirtualKeyCode: 32,
      nativeVirtualKeyCode: 32,
      modifiers,
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: ' ',
      code: 'Space',
      windowsVirtualKeyCode: 32,
      nativeVirtualKeyCode: 32,
      modifiers,
    });
  };

  if ((await readEnabled()) !== true) throw new Error('測試起點應該是啟用中');
  await pressToggle();
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const afterFirst = await readEnabled();
  log('enabled after first press', afterFirst);
  if (afterFirst !== false) throw new Error('按一次沒有關閉（可能切了兩次）：' + afterFirst);

  await pressToggle();
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const afterSecond = await readEnabled();
  log('enabled after second press', afterSecond);
  if (afterSecond !== true) throw new Error('再按一次沒有打開：' + afterSecond);

  // 開啟狀態下打字仍要正常（確認攔截沒有把 Space 吃掉）
  await cdp.eval(`document.getElementById('i').focus()`);
  for (const key of ['n', 'i', ' ']) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key });
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  const value = await cdp.eval(`document.getElementById('i').value`);
  log('typed value', JSON.stringify(value));
  if (!value.includes('你')) throw new Error('快捷鍵之後打字壞了：' + JSON.stringify(value));

  log('HOTKEY E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
