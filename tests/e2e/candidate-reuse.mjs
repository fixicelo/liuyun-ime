/**
 * 候選窗 DOM 重用：同一次組字中，候選節點不應該每次按鍵都重建。
 * 這條路徑每次按鍵省下幾十個 DOM 配置；用節點 identity 直接釘住行為。
 *
 * 執行：node tests/e2e/candidate-reuse.mjs（需先 pnpm build）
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
  waitForPageTarget,
  withCleanup,
  warmUpIme,
  sleep,
} from './lib/harness.mjs';

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9365);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9366);
const cleanup = withCleanup();

const server = startStaticServer({
  port: PAGE_PORT,
  html: '<!doctype html><meta charset="utf-8"><input id=i style="width:400px;font-size:20px" autofocus>',
});
await server.ready;

const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('candidate-reuse'), url: server.url });
cleanup(() => {
  chrome.kill();
  server.close();
});

try {
  const options = await openExtensionPage(CDP_PORT, extensionIdFor(), 'options.html');
  await patchSettings(options, {
    enabled: true,
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin'],
    onboarded: true,
  });

  const pageTarget = await waitForPageTarget(CDP_PORT, server.url);
  const page = new CDP(pageTarget.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Runtime.enable');
  await page.send('Page.reload', { ignoreCache: true });
  await sleep(3200);
  await page.eval(`document.getElementById('i').focus()`);
  await page.send('Page.bringToFront');
  await sleep(300);
  await warmUpIme(page);

  await pressKey(page, 'n', { text: 'n' });
  await sleep(350);
  const first = await page.eval(`(() => {
    const root = document.getElementById('rime-ime-overlay')?.shadowRoot;
    const node = root?.querySelector('.candidate');
    if (!node) return null;
    window.__candidateProbe = node;
    return { text: node.querySelector('.text')?.textContent || '', count: root.querySelectorAll('.candidate').length };
  })()`);
  if (!first || !first.text) throw new Error('第一下按鍵沒有候選可比較');
  log('after n:', JSON.stringify(first));

  await pressKey(page, 'i', { text: 'i' });
  await sleep(350);
  const second = await page.eval(`(() => {
    const root = document.getElementById('rime-ime-overlay')?.shadowRoot;
    const node = root?.querySelector('.candidate');
    return {
      same: node === window.__candidateProbe,
      reusedText: window.__candidateProbe?.querySelector('.text')?.textContent || '',
      text: node?.querySelector('.text')?.textContent || '',
      count: root?.querySelectorAll('.candidate').length || 0,
    };
  })()`);
  log('after i:', JSON.stringify(second));
  if (!second.same) throw new Error('候選節點被重建了，沒有重用');
  if (!second.reusedText || second.count === 0) throw new Error('重用節點沒有更新內容');

  log('CANDIDATE REUSE E2E PASSED');
  page.close();
  options.close();
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
