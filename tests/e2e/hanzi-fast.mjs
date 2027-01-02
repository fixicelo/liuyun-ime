/**
 * 字形 config-only 套用：臺灣字形不應該觸發 13 秒的 deploy，而是直接改
 * deployed schema 再 reload。驗證：
 *   1. 按「套用」後狀態列顯示「不需要重新部署」，且 5 秒內完成；
 *   2. build/luna_pinyin.schema.yaml 真的寫入 t2tw.json；
 *   3. 打字輸出臺灣字形（爲了 → 為了）。
 *
 * 執行：node tests/e2e/hanzi-fast.mjs（需先 pnpm build）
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
  waitFor,
  waitForPageTarget,
  withCleanup,
  pressKey,
  sleep,
} from './lib/harness.mjs';

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9361);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9362);
const cleanup = withCleanup();

const server = startStaticServer({
  port: PAGE_PORT,
  html: '<!doctype html><meta charset="utf-8"><input id=i style="width:400px;font-size:20px" autofocus>',
});
await server.ready;

const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('hanzi-fast'), url: server.url });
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
    hanziforms: 'tw',
    options: { simplification: true },
  });
  await options.send('Page.reload', { ignoreCache: true });
  await sleep(1200);
  // reload 會還原原生 confirm；一定要在點套用前覆寫，否則對話框會卡住 renderer。
  await options.eval('window.confirm = () => true; "ok"');
  await waitFor(
    async () => await options.eval(`(() => { const b = document.querySelector('#apply-native'); return !!b && !b.disabled; })()`),
    { timeout: 15000, what: '套用按鈕就緒' },
  );

  const pageTarget = await waitForPageTarget(CDP_PORT, server.url);
  const page = new CDP(pageTarget.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Runtime.enable');
  await page.send('Page.reload', { ignoreCache: true });
  await sleep(3200);
  await page.eval(`document.getElementById('i').focus()`);
  await page.send('Page.bringToFront');
  await sleep(300);

  const started = Date.now();
  await options.eval(`document.querySelector('#apply-native').click(); 'clicked'`);
  const status = await waitFor(
    async () => {
      const text = await options.eval(`document.querySelector('#deploy-status')?.textContent || ''`);
      return /不需要重新部署|已套用設定|no redeploy|Settings applied/i.test(text) ? text : '';
    },
    { timeout: 20000, what: 'config-only 套用完成' },
  );
  const elapsed = Date.now() - started;
  log('apply status:', status, `(${elapsed}ms)`);
  if (!/不需要重新部署|no redeploy/i.test(status)) throw new Error(`沒有走 config-only 路徑：${status}`);
  if (elapsed > 5000) throw new Error(`套用花了 ${elapsed}ms，太慢（deploy 才會這麼久）`);

  const deployed = await options.eval(`(async () => {
    const r = await new Promise((resolve) => chrome.runtime.sendMessage({
      target: 'background', type: 'rime', cmd: 'schemaYaml', args: { schemaId: 'luna_pinyin' },
    }, resolve));
    return r && r.ok ? r.result.content : String(r && r.error);
  })()`);
  if (!deployed.includes('t2tw.json')) throw new Error('deployed schema 沒有寫入 t2tw.json');

  // 暖機後打「為了」：臺灣字形是「為了」，方案預設是「爲了」。
  await pressKey(page, 'x', { text: 'x' });
  await sleep(400);
  await pressKey(page, 'Escape');
  await sleep(150);
  await page.eval(`document.getElementById('i').value = ''`);
  await page.eval(`document.getElementById('i').focus()`);
  for (const char of 'weile') {
    await pressKey(page, char, { text: char });
    await sleep(60);
  }
  await pressKey(page, ' ', { text: ' ' });
  await sleep(500);
  const value = await page.eval(`document.getElementById('i').value`);
  log('typed:', value);
  if (value !== '為了') throw new Error(`臺灣字形沒有生效：${value}`);

  // 關掉 offscreen（worker 連同 MEMFS 一起消失），重新開頁再打一次：
  // 字形必須從 IDBFS 的 /rime/build 恢復，不能只活在這次 worker 的記憶體裡。
  log('closing offscreen…');
  if (!(await options.eval('chrome.offscreen.hasDocument()'))) throw new Error('offscreen 本來就不存在，無法驗證重啟');
  await options.eval(`chrome.offscreen.closeDocument().then(() => 'closed')`);
  await sleep(600);
  if (await options.eval('chrome.offscreen.hasDocument()')) throw new Error('offscreen 沒有關掉');
  log('offscreen closed');
  await page.send('Page.reload', { ignoreCache: true });
  log('page reloaded, waiting for boot');
  await sleep(4000);
  await page.eval(`document.getElementById('i').focus()`);
  await page.send('Page.bringToFront');
  await sleep(300);
  await pressKey(page, 'x', { text: 'x' });
  await sleep(800);
  await pressKey(page, 'Escape');
  await sleep(150);
  await page.eval(`document.getElementById('i').value = ''`);
  await page.eval(`document.getElementById('i').focus()`);
  for (const char of 'weile') {
    await pressKey(page, char, { text: char });
    await sleep(60);
  }
  await pressKey(page, ' ', { text: ' ' });
  await sleep(600);
  const restored = await page.eval(`document.getElementById('i').value`);
  log('typed after worker restart:', restored);
  if (restored !== '為了') throw new Error(`worker 重啟後字形沒有保留：${restored}`);

  log('PASS');
  page.close();
  options.close();
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
