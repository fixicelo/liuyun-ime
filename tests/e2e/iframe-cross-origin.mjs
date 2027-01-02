/**
 * 跨來源 iframe：內層（localhost）與外層（127.0.0.1）不同 origin，
 * 候選窗要由 top frame 的 relay overlay 畫出來，滑鼠選字要插回 iframe 的輸入框。
 * 執行：node tests/e2e/iframe-cross-origin.mjs
 */
import {
  CDP,
  extensionIdFor,
  launchChrome,
  log,
  openExtensionPage,
  patchSettings,
  profileFor,
  waitFor,
  waitForPageTarget,
  withCleanup,
} from './lib/harness.mjs';
import http from 'node:http';

const OUTER_PORT = Number(process.env.RIME_E2E_OUTER_PORT ?? 9370);
const INNER_PORT = Number(process.env.RIME_E2E_INNER_PORT ?? 9371);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9372);
const cleanup = withCleanup();

const innerHtml = `<!doctype html><meta charset=utf-8><input id=i style="width:260px;font-size:20px">
<script>
const input = document.getElementById('i');
addEventListener('message', (event) => {
  if (!event.data || event.data.source !== 'cross-test-start') return;
  // 等子 frame 的 content script 真正掛好 listener 才 focus；固定 sleep 在慢的 CI
  // 有時會早過 getSettings()，按鍵就落在還沒有 IME 的頁面上。
  const start = () => {
    if (document.documentElement.dataset.rimeIme !== 'ready') {
      setTimeout(start, 50);
      return;
    }
    input.focus();
    setTimeout(() => {
      for (const key of ['n', 'i']) {
        const event = new KeyboardEvent('keydown', { key, code: 'Key' + key.toUpperCase(), bubbles: true, cancelable: true });
        input.dispatchEvent(event);
      }
      setTimeout(() => parent.postMessage({ source: 'cross-test', value: input.value }, '*'), 6500);
    }, 300);
  };
  start();
});
parent.postMessage({ source: 'cross-test-loaded' }, '*');
</script>`;

const outerHtml = `<!doctype html><meta charset=utf-8><body style="margin:0">
<dialog id="hostDialog" open style="position:absolute;left:20px;top:40px;width:420px;height:260px;margin:0;padding:0;border:2px solid #333;overflow:visible">
<iframe src="http://localhost:${INNER_PORT}/inner" style="position:absolute;left:40px;top:50px;width:320px;height:140px;border:2px solid #333"></iframe>
</dialog>
<div id=out style="position:absolute;top:340px;left:10px"></div>
<script>
window.__innerLoaded = false;
addEventListener('message', (event) => {
  if (!event.data) return;
  if (event.data.source === 'cross-test-loaded') window.__innerLoaded = true;
  if (event.data.source === 'cross-test') document.getElementById('out').textContent = event.data.value;
});
</script>`;

const outer = http.createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(outerHtml);
});
const inner = http.createServer((_request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(innerHtml);
});
await new Promise((resolve) => outer.listen(OUTER_PORT, '127.0.0.1', resolve));
await new Promise((resolve) => inner.listen(INNER_PORT, '127.0.0.1', resolve));
cleanup(() => {
  outer.close();
  inner.close();
});

const pageUrl = `http://127.0.0.1:${OUTER_PORT}/`;
const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('cross-origin'), url: pageUrl });
cleanup(() => chrome.kill());

try {
  const pageTarget = await waitForPageTarget(CDP_PORT, pageUrl);
  const cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  const options = await openExtensionPage(CDP_PORT, extensionIdFor(), 'options.html#general');
  await patchSettings(options, {
    enabled: true,
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin'],
    onboarded: true,
  });

  // 先等頁面重新載入、再切到前景，不能靠固定 sleep：Linux CI 較慢時
  // content script 未掛好就要等它。
  cdp.events.length = 0;
  await cdp.send('Page.reload', { ignoreCache: true });
  await waitFor(() => cdp.events.some((event) => event.method === 'Page.loadEventFired'), {
    timeout: 20000,
    what: '跨來源 iframe 頁重新載入',
  });
  // focusin（交握觸發器）只有在頁面真的在前景時才會從 iframe 送出；
  // 少了 bringToFront，下面的執行就等於在沒聚焦的背景分頁上打字。
  await cdp.send('Page.bringToFront');
  await waitFor(
    async () =>
      await cdp.eval(
        `document.documentElement.dataset.rimeIme === 'ready' && window.__innerLoaded === true`,
      ),
    { timeout: 20000, what: '跨來源頁的 content script 就緒' },
  );
  const started = await cdp.eval(`(() => {
    const frame = document.querySelector('iframe');
    if (!frame) return false;
    frame.contentWindow.postMessage({ source: 'cross-test-start' }, '*');
    return true;
  })()`);
  if (!started) throw new Error('找不到跨來源 iframe，無法開始輸入');

  let text = '';
  for (let i = 0; i < 30; i++) {
    text = await cdp.eval(
      `(() => { const host = document.getElementById('rime-iframe-overlay'); return host?.shadowRoot?.textContent || ''; })()`,
    );
    if (/你|尼|泥|擬|逆/.test(text)) break;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  log('top overlay', JSON.stringify(text.slice(0, 120)));
  if (!/你|尼|泥|擬|逆/.test(text)) throw new Error('跨來源 iframe 沒有 relay 候選窗');

  const clicked = await cdp.eval(`(() => {
    const host = document.getElementById('rime-iframe-overlay');
    const button = host?.shadowRoot?.querySelector('.candidate');
    button?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    return !!button;
  })()`);
  log('clicked candidate', clicked);

  await new Promise((resolve) => setTimeout(resolve, 7500));
  const committed = await cdp.eval(`document.getElementById('out').textContent`);
  log('inner value via postMessage', JSON.stringify(committed));
  if (!committed.includes('你')) throw new Error('跨來源 iframe 選字沒有插回輸入框');

  // 子 frame 上屏後應該送 hide 上來，把 top frame 的 relay 候選窗收掉。
  const afterCommit = await cdp.eval(`(() => {
    const host = document.getElementById('rime-iframe-overlay');
    return {
      open: host?.shadowRoot?.querySelector('.panel')?.dataset.open ?? '',
      popover: Boolean(host?.matches(':popover-open')),
    };
  })()`);
  log('relay after commit', JSON.stringify(afterCommit));
  if (afterCommit.open !== 'false') throw new Error('relay 候選窗在上屏後沒有收起：' + JSON.stringify(afterCommit));

  // relay 的 anchor：候選窗要搬進 iframe 所在的 top layer 祖先（這裡是 <dialog> 子樹）；
  // relay 的 hide 不能依賴 frameContaining，因為 iframe 被移除後就對不回元素了。
  // 這裡用真正的 MessageEvent（source = 子 frame 的 window）重現「iframe 先被移除、
  // hide 才送到」的順序：舊實作會把這個 hide 丟掉，候選窗永遠留在畫面上。
  const relayProbe = await cdp.eval(`(() => {
    const frame = document.querySelector('iframe');
    const dialog = document.getElementById('hostDialog');
    const childWindow = frame.contentWindow;
    const host = document.getElementById('rime-iframe-overlay');
    const panel = host?.shadowRoot?.querySelector('.panel');
    const send = (data, source) => window.dispatchEvent(new MessageEvent('message', { data, source }));
    const state = { head: 'ni', body: '', tail: '', page: 0, isLastPage: true, highlighted: 0, candidates: [{ text: '你' }] };
    send({ src: 'rime-iframe-relay', kind: 'show', state, rect: { left: 12, top: 12, bottom: 32, height: 20 } }, childWindow);
    const opened = panel?.dataset.open ?? '';
    const insideDialog = Boolean(host && dialog.contains(host));
    frame.remove();
    send({ src: 'rime-iframe-relay', kind: 'hide' }, childWindow);
    return {
      opened,
      insideDialog,
      afterHide: panel?.dataset.open ?? '',
      hostConnected: Boolean(host?.isConnected),
      frameGone: !document.querySelector('iframe'),
    };
  })()`);
  log('relay probe', JSON.stringify(relayProbe));
  if (relayProbe.opened !== 'true') throw new Error('relay 收到 show 沒有打開候選窗：' + JSON.stringify(relayProbe));
  if (!relayProbe.insideDialog) {
    throw new Error('relay 候選窗沒有搬進 iframe 所在的 dialog 子樹（沒有傳 anchor）：' + JSON.stringify(relayProbe));
  }
  if (!relayProbe.frameGone) throw new Error('測試沒有成功移除 iframe：' + JSON.stringify(relayProbe));
  if (relayProbe.afterHide !== 'false') {
    throw new Error('iframe 被移除後送出的 hide 被丟掉了，relay 候選窗留在畫面上：' + JSON.stringify(relayProbe));
  }

  log('IFRAME (cross-origin) E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
