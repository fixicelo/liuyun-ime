/**
 * 行內預編輯：開啟 inlinePreedit 後，打字時游標旁出現浮層、候選窗不再顯示 preedit，
 * 上屏後浮層消失且輸入框內容正確。
 * 執行：node tests/e2e/inline-preedit.mjs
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

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9355);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9356);
const cleanup = withCleanup();

const server = startStaticServer({
  port: PAGE_PORT,
  html: '<!doctype html><meta charset="utf-8"><input id=i style="width:400px;font-size:20px" autofocus>',
});
await server.ready;

const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('inline'), url: server.url });
cleanup(() => {
  chrome.kill();
  server.close();
});

try {
  const pageTarget = await waitForPageTarget(CDP_PORT, server.url);
  const cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');

  const options = await openExtensionPage(CDP_PORT, extensionIdFor(), 'options.html');
  await patchSettings(options, {
    enabled: true,
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin'],
    onboarded: true,
    inlinePreedit: true,
  });

  await cdp.send('Page.reload', { ignoreCache: true });
  await new Promise((resolve) => setTimeout(resolve, 3500));
  await cdp.eval(`document.getElementById('i').focus()`);
  await cdp.send('Page.bringToFront');
  await new Promise((resolve) => setTimeout(resolve, 300));

  const key = async (keyValue, code) => {
    await cdp.eval(`(() => {
      const event = new KeyboardEvent('keydown', { key: ${JSON.stringify(keyValue)}, code: ${JSON.stringify(code)}, bubbles: true, cancelable: true });
      document.getElementById('i').dispatchEvent(event);
      return event.defaultPrevented;
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  };

  await key('n', 'KeyN');
  await key('i', 'KeyI');
  await new Promise((resolve) => setTimeout(resolve, 600));

  const inline = await cdp.eval(`(() => {
    const el = document.getElementById('rime-inline-preedit');
    const panel = document.getElementById('rime-ime-overlay')?.shadowRoot;
    const preedit = panel?.querySelector('.preedit');
    return {
      inline: el?.textContent || '',
      visible: el?.dataset.visible || '',
      preeditHidden: preedit?.hidden,
      // .preedit { display:flex } 會蓋掉 UA 的 [hidden]{display:none}；只驗 hidden 屬性
      // 抓不到「預編輯重複顯示」，一定要看 computed display。
      preeditDisplay: preedit ? getComputedStyle(preedit).display : '',
      value: document.getElementById('i').value,
    };
  })()`);
  log('inline', JSON.stringify(inline));
  if (inline.inline !== 'ni' || inline.visible !== 'true' || inline.preeditHidden !== true) {
    throw new Error('行內預編輯沒有正確顯示：' + JSON.stringify(inline));
  }
  if (inline.preeditDisplay !== 'none') {
    throw new Error('行內預編輯開啟時候選窗的 .preedit 仍然顯示（hidden 被 display:flex 蓋掉）：' + JSON.stringify(inline));
  }

  await key(' ', 'Space');
  await new Promise((resolve) => setTimeout(resolve, 800));
  const after = await cdp.eval(
    `(() => {
      const el = document.getElementById('rime-inline-preedit');
      const preedit = document.getElementById('rime-ime-overlay')?.shadowRoot?.querySelector('.preedit');
      return {
        value: document.getElementById('i').value,
        visible: el?.dataset.visible || '',
        preeditDisplay: preedit ? getComputedStyle(preedit).display : '',
      };
    })()`,
  );
  log('after', JSON.stringify(after));
  if (!after.value.includes('你') || after.visible !== 'false') {
    throw new Error('行內預編輯沒有在選字後收起：' + JSON.stringify(after));
  }

  log('INLINE PREEDIT E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
