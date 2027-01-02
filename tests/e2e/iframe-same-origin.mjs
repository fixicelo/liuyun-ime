/**
 * 同源 iframe：候選窗要提升到 top frame、位置要落在 iframe 內，選字要插回 iframe 的輸入框。
 * 執行：node tests/e2e/iframe-same-origin.mjs
 */
import {
  CDP,
  extensionIdFor,
  launchChrome,
  log,
  openExtensionPage,
  patchSettings,
  profileFor,
  waitForPageTarget,
  withCleanup,
} from './lib/harness.mjs';
import http from 'node:http';

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9360);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9361);
const cleanup = withCleanup();

const server = http.createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  if (request.url === '/inner') {
    response.end('<!doctype html><meta charset="utf-8"><input id=i style="width:260px;font-size:20px">');
    return;
  }
  // iframe 刻意放得比子 frame 自己的高度還低（top:260px，子 frame 只有 120px 高）：
  // 舊的 visibleFrameRect() 拿「子 frame 的 innerHeight」判斷可見性，會誤判成不可見，
  // 座標換算失效。父頁 viewport 夠高（--window-size）才看得到，也才能順便驗捲動重定位。
  response.end(
    '<!doctype html><meta charset="utf-8"><body style="margin:0;min-height:1600px">' +
      '<iframe src="/inner" style="position:absolute;left:50px;top:260px;width:300px;height:120px;border:2px solid #333"></iframe>',
  );
});
await new Promise((resolve) => server.listen(PAGE_PORT, '127.0.0.1', resolve));
const pageUrl = `http://127.0.0.1:${PAGE_PORT}/`;
cleanup(() => server.close());

const chrome = launchChrome({
  cdpPort: CDP_PORT,
  profile: profileFor('iframe'),
  url: pageUrl,
  extraArgs: ['--window-size=900,1200'],
});
cleanup(() => chrome.kill());

try {
  const pageTarget = await waitForPageTarget(CDP_PORT, pageUrl);
  const cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');

  const options = await openExtensionPage(CDP_PORT, extensionIdFor(), 'options.html');
  await patchSettings(options, {
    enabled: true,
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin'],
    onboarded: true,
    inlinePreedit: false,
  });

  await cdp.send('Page.reload', { ignoreCache: true });
  await new Promise((resolve) => setTimeout(resolve, 4000));
  // 讓頁面真的在前景：背景分頁會把 setInterval／rAF 節流到幾乎不跑，
  // 捲動重定位的測試就會變成看運氣。
  await cdp.send('Page.bringToFront');
  await cdp.eval(`(() => {
    const frame = document.querySelector('iframe');
    const doc = frame.contentDocument;
    doc.getElementById('i').focus();
    return { ready: doc.readyState, focused: doc.activeElement?.id };
  })()`);

  const key = async (keyValue, code) => {
    const result = await cdp.eval(`(() => {
      const doc = document.querySelector('iframe').contentDocument;
      const input = doc.getElementById('i');
      if (!input) throw new Error('iframe 內沒有輸入框：' + doc.readyState);
      const event = new doc.defaultView.KeyboardEvent('keydown', { key: ${JSON.stringify(keyValue)}, code: ${JSON.stringify(code)}, bubbles: true, cancelable: true });
      input.dispatchEvent(event);
      return { prevented: event.defaultPrevented, value: input.value, focused: doc.activeElement?.id || doc.activeElement?.tagName };
    })()`);
    log('key', keyValue, JSON.stringify(result));
    await new Promise((resolve) => setTimeout(resolve, 250));
  };

  await key('n', 'KeyN');
  await key('i', 'KeyI');
  await new Promise((resolve) => setTimeout(resolve, 600));

  const info = await cdp.eval(`(() => {
    const topHost = document.getElementById('rime-ime-overlay');
    const frame = document.querySelector('iframe');
    const innerHost = frame.contentDocument.getElementById('rime-ime-overlay');
    const panel = topHost?.shadowRoot?.querySelector('.panel');
    const rect = panel?.getBoundingClientRect();
    const frameRect = frame.getBoundingClientRect();
    return {
      topHost: !!topHost,
      innerHost: !!innerHost,
      panel: rect ? { left: Math.round(rect.left), top: Math.round(rect.top) } : null,
      frame: { left: Math.round(frameRect.left), top: Math.round(frameRect.top) },
      viewport: { width: innerWidth, height: innerHeight },
      text: topHost?.shadowRoot?.textContent?.slice(0, 40) || '',
    };
  })()`);
  log('iframe hoist', JSON.stringify(info));
  if (!info.topHost) throw new Error('候選窗沒有提升到 top frame');
  if (info.innerHost) throw new Error('候選窗仍留在 iframe 內');
  if (!info.panel || info.panel.left < info.frame.left) {
    throw new Error('候選窗位置不在 iframe 內（frameOffset 沒套用）：' + JSON.stringify(info));
  }
  // 舊的 visibleFrameRect() 拿子 frame 的 innerHeight（120）比較 frame.top（260），
  // 會誤判不可見並退回 (120,120)。候選窗若跑到 iframe 上方很遠處就是 frameOffset 沒生效。
  if (info.panel.top <= info.frame.top - 120) {
    throw new Error('候選窗跑到父頁左上角：visibleFrameRect() 誤判 iframe 不可見？' + JSON.stringify(info));
  }

  // top frame 捲動時，子 frame 收不到 scroll；hoisted 候選窗必須自己監聽 top window
  // 並用 frameOffset 重算座標，否則會留在捲動前的位置。
  const beforeScroll = info.panel;
  await cdp.eval('window.scrollTo(0, 120)');
  await new Promise((resolve) => setTimeout(resolve, 500));
  const scrolled = await cdp.eval(`(() => {
    const host = document.getElementById('rime-ime-overlay');
    const panel = host?.shadowRoot?.querySelector('.panel');
    const rect = panel?.getBoundingClientRect();
    const frame = document.querySelector('iframe').getBoundingClientRect();
    return {
      panel: rect ? { left: Math.round(rect.left), top: Math.round(rect.top) } : null,
      frame: { left: Math.round(frame.left), top: Math.round(frame.top) },
      scrollY: Math.round(scrollY),
    };
  })()`);
  log('after scroll', JSON.stringify(scrolled));
  if (scrolled.scrollY < 100) throw new Error('測試頁不能捲動：' + JSON.stringify(scrolled));
  if (!scrolled.panel || Math.abs(scrolled.panel.top - (beforeScroll.top - 120)) > 6) {
    throw new Error('捲動後候選窗沒有跟著移動：' + JSON.stringify({ beforeScroll, scrolled }));
  }

  await key(' ', 'Space');
  await new Promise((resolve) => setTimeout(resolve, 800));
  const after = await cdp.eval(
    `(() => { const doc = document.querySelector('iframe').contentDocument; return { value: doc.getElementById('i').value }; })()`,
  );
  log('after', JSON.stringify(after));
  if (!after.value.includes('你')) throw new Error('iframe 內打字沒有上屏');

  log('IFRAME (same-origin) E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
