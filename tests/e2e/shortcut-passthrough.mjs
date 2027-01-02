/**
 * 焦點不在輸入框時，按鍵必須原樣留給網站（例如 bilibili、YouTube 的 `f`＝全螢幕）。
 *
 * 必守行為：`getEditableFromEvent()` 遇到「沒有 target／composedPath」的事件時，
 * 不能把 `document.activeElement` 往裡面掃第一個 input／textarea。焦點停在 `<body>`
 * 時若掃到整頁第一個文字欄位（搜尋框、彈幕輸入框…），每一次按鍵都會被當成打字，
 * 令網站快捷鍵失效、輸入法候選窗自己跳出來。
 *
 * 執行：node tests/e2e/shortcut-passthrough.mjs
 */
import {
  CDP,
  extensionIdFor,
  launchChrome,
  log,
  openExtensionPage,
  patchSettings,
  pressKey,
  profileFor,
  startStaticServer,
  sleep,
  waitForOverlay,
  waitForPageTarget,
  withCleanup,
} from './lib/harness.mjs';

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9388);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9389);
const cleanup = withCleanup();

// 第一個 input 一定要是文字欄位：錯誤的 activeElement 掃描會從這裡抓錯目標。
const server = startStaticServer({
  port: PAGE_PORT,
  html: `<!doctype html><meta charset="utf-8">
<input id="q" placeholder="search" style="width:240px">
<div id="v" tabindex="0" style="height:320px;background:#223;color:#fff">video area</div>
<script>
  window.__seen = [];
  window.__shortcut = false;
  document.addEventListener('keydown', (event) => {
    if (window.__seen.length < 20) window.__seen.push({ key: event.key, prevented: event.defaultPrevented });
    if (event.key === 'f' && !event.defaultPrevented) window.__shortcut = true;
  });
</script>`,
});
await server.ready;

const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('shortcut-passthrough'), url: server.url });
cleanup(() => {
  chrome.kill();
  server.close();
});

try {
  const pageTarget = await waitForPageTarget(CDP_PORT, server.url);
  const cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable').catch(() => undefined);

  const options = await openExtensionPage(CDP_PORT, extensionIdFor(), 'options.html#general');
  await patchSettings(options, {
    enabled: true,
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin'],
    onboarded: true,
  });

  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(3000);
  await cdp.send('Page.bringToFront');
  await sleep(300);

  const activeTag = await cdp.eval(`document.activeElement && document.activeElement.tagName`);
  log('active element', activeTag);
  if (activeTag !== 'BODY') throw new Error(`起點應該是 body 取得焦點，實際是 ${activeTag}`);

  // 1) 焦點不在輸入框：f 要完整送到頁面，不能被 Rime 吃掉
  await pressKey(cdp, 'f', { text: 'f' });
  await sleep(800);
  const afterF = await cdp.eval(`(() => ({
    shortcut: window.__shortcut,
    seen: window.__seen,
    query: document.getElementById('q').value,
    overlay: !!document.getElementById('rime-ime-overlay'),
    active: document.activeElement && document.activeElement.tagName,
  }))()`);
  log('after f', JSON.stringify({ ...afterF, seen: afterF.seen.length }));
  if (!afterF.seen.some((entry) => entry.key === 'f')) {
    throw new Error('f 沒有送到頁面（被輸入法攔掉了）：' + JSON.stringify(afterF));
  }
  if (!afterF.shortcut) throw new Error('f 被 preventDefault，網站快捷鍵不會觸發');
  if (afterF.query !== '') throw new Error('按鍵被寫進頁面第一個輸入框：' + JSON.stringify(afterF.query));
  if (afterF.overlay) throw new Error('焦點不在輸入框卻跳出候選窗');
  if (afterF.active !== 'BODY') throw new Error('按鍵把焦點搶到 ' + afterF.active);

  // 2) 焦點在輸入框：原本的打字流程要照常（候選窗出現）
  await cdp.eval(`document.getElementById('q').focus()`);
  await sleep(200);
  await pressKey(cdp, 'n', { text: 'n' });
  const overlay = await waitForOverlay(cdp, /n/);
  log('overlay in input', JSON.stringify(overlay.slice(0, 60)));
  if (!overlay.includes('n')) throw new Error('在輸入框裡打字時候選窗沒有出現：' + JSON.stringify(overlay));

  log('SHORTCUT-PASSTHROUGH E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
