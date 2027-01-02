/**
 * 默認英文：頁面載入後 asciiMode 直接是英文，按鍵 pass-through，不進候選窗。
 *
 * 執行：node tests/e2e/default-ascii.mjs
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

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9390);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9391);
const cleanup = withCleanup();

const server = startStaticServer({
  port: PAGE_PORT,
  html: '<!doctype html><meta charset="utf-8"><input id=i style="width:400px;font-size:20px" autofocus>',
});
await server.ready;
const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('default-ascii'), url: server.url });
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
    defaultAsciiMode: true,
  });
  await cdp.send('Page.reload', { ignoreCache: true });
  await new Promise((resolve) => setTimeout(resolve, 3500));
  await cdp.send('Page.bringToFront');
  await cdp.eval(`document.getElementById('i').focus()`);

  const type = async (char) => {
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: char,
      code: `Key${char.toUpperCase()}`,
      text: char,
      unmodifiedText: char,
      windowsVirtualKeyCode: char.toUpperCase().charCodeAt(0),
      nativeVirtualKeyCode: char.toUpperCase().charCodeAt(0),
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: char,
      code: `Key${char.toUpperCase()}`,
      windowsVirtualKeyCode: char.toUpperCase().charCodeAt(0),
      nativeVirtualKeyCode: char.toUpperCase().charCodeAt(0),
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
  };

  await type('n');
  await type('i');
  await new Promise((resolve) => setTimeout(resolve, 500));

  const state = await cdp.eval(`(() => {
    const host = document.getElementById('rime-ime-overlay');
    return {
      value: document.getElementById('i').value,
      overlay: Boolean(host),
      open: host?.shadowRoot?.querySelector('.panel')?.dataset.open ?? '',
    };
  })()`);
  log('default ascii', JSON.stringify(state));
  if (state.value !== 'ni') throw new Error('默認英文沒有 pass-through：' + JSON.stringify(state));
  if (state.overlay && state.open === 'true') throw new Error('默認英文仍開啟候選窗：' + JSON.stringify(state));

  log('DEFAULT ASCII E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
