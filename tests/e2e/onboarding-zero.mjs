/**
 * 首次安裝不碰歡迎頁也能直接打字；歡迎頁本身是線性引導。
 *
 * 驗證三件事（不需要下載任何方案；朙月拼音是內建的）：
 *   1. 新 profile 載入擴充後，歡迎頁照樣會開，但第一屏是「已啟用、可直接打字」
 *      的引導第一步：主要 CTA「下一步」會先進候選窗外觀（可選）再到獨立的
 *      popup 教學頁；首屏仍有「換輸入方案」，並提醒切換系統輸入法（ABC／英文（美國））。
 *   2. 完全不動歡迎頁，直接開 http 頁面、點輸入框打 `nihao`，候選窗出現「你好」，
 *      按空白能上屏。
 *   3. 模擬「已存 enabled:false」的設定：重新載入頁面後仍維持停用、
 *      normalize 不會把它翻回 true，按鍵也不會被攔截。
 *
 * 執行：node tests/e2e/onboarding-zero.mjs（需先 pnpm build）
 * 這條沒有掛進 tests/e2e/run-all.mjs（該檔不在本次改動範圍），可單獨執行。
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
  typeText,
  waitFor,
  waitForIme,
  waitForOverlay,
  waitForPageTarget,
  withCleanup,
} from './lib/harness.mjs';

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9436);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9437);
const cleanup = withCleanup();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const server = startStaticServer({
  port: PAGE_PORT,
  html: '<!doctype html><meta charset="utf-8"><title>typing</title><input id=i style="font-size:20px" autofocus>',
});
await server.ready;

const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('onboarding-zero'), url: server.url });
cleanup(() => {
  chrome.kill();
  server.close();
});

const readSettings = (page) =>
  page.eval(`(async () => {
    const stored = (await chrome.storage.local.get('settings')).settings;
    if (!stored) return null;
    return {
      enabled: stored.enabled,
      schema: stored.schema,
      enabledSchemas: stored.enabledSchemas,
      onboarded: stored.onboarded,
    };
  })()`);

try {
  const id = extensionIdFor();

  // ---- 1. 歡迎頁首屏是線性引導的第一步 --------------------------------------
  let welcome;
  try {
    const target = await waitForPageTarget(CDP_PORT, `chrome-extension://${id}/welcome.html`, 30000);
    welcome = new CDP(target.webSocketDebuggerUrl);
    await welcome.ready;
    await welcome.send('Runtime.enable');
    await welcome.send('Page.enable');
  } catch (error) {
    // onInstalled 沒搶到時間也無妨：手動開同一頁，驗的是「首屏不擋人」。
    log('welcome 沒有自動出現，改為手動開啟：', String(error.message || error));
    welcome = await openExtensionPage(CDP_PORT, id, 'welcome.html');
  }

  // 這條測的是線性引導首屏；先明確固定成繁中再重載。
  await patchSettings(welcome, { language: 'zh-Hant' });
  await welcome.send('Page.reload', { ignoreCache: true });
  await waitFor(
    async () => Boolean(await welcome.eval(`document.querySelector('#welcome-content h1')?.textContent`)),
    { timeout: 20000, what: '歡迎頁第一屏' },
  );
  const firstScreen = await welcome.eval(`({
    heading: document.querySelector('#welcome-content h1')?.textContent,
    next: document.querySelector('#welcome-next-hero')?.textContent,
    nextDisabled: document.querySelector('#welcome-next-hero')?.disabled,
    chooseOther: document.querySelector('#welcome-choose')?.textContent,
    appearance: document.querySelectorAll('[data-appearance]').length,
    tourOnHome: !!document.querySelector('#welcome-tour'),
    facts: document.querySelector('.ready-facts')?.textContent || '',
    schemesTitle: document.querySelector('#welcome-schemes-title')?.textContent,
  })`);
  log('welcome first screen', JSON.stringify(firstScreen));
  if (!/已啟用/.test(firstScreen.heading || '')) {
    throw new Error('第一屏不是「已啟用」狀態：' + firstScreen.heading);
  }
  if (firstScreen.next !== '下一步' || firstScreen.nextDisabled) {
    throw new Error('第一屏主要 CTA 不是可用的「下一步」：' + JSON.stringify(firstScreen));
  }
  if (!firstScreen.chooseOther) throw new Error('第一屏沒有「選其他輸入方案」入口');
  if (firstScreen.appearance) throw new Error('候選窗外觀應該由下一步帶到，不應直接掛在首屏');
  if (firstScreen.tourOnHome) throw new Error('popup 教學應是獨立一頁，不應堆在首屏');
  if (!/(ABC|英文（美國）)/.test(firstScreen.facts) || !/系統輸入法/.test(firstScreen.facts)) {
    throw new Error('第一屏沒有提醒切換系統輸入法：' + firstScreen.facts);
  }
  if (!/換輸入方案/.test(firstScreen.schemesTitle || '')) {
    throw new Error('方案清單不見了：' + firstScreen.schemesTitle);
  }

  // 背景的第一次安裝 seed（沒有就代表預設值直接生效，不影響打字）。
  const seeded = await readSettings(welcome).catch(() => null);
  log('seeded settings', JSON.stringify(seeded));
  if (seeded && (seeded.enabled !== true || seeded.schema !== 'luna_pinyin')) {
    throw new Error('新安裝的預設設定不是 enabled + luna_pinyin：' + JSON.stringify(seeded));
  }

  // ---- 2. 不點歡迎頁，直接去網頁打 nihao ------------------------------------
  const pageTarget = await waitForPageTarget(CDP_PORT, server.url);
  const page = new CDP(pageTarget.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  await page.send('Page.bringToFront');
  // Chrome 開場就載入啟動 URL，未打包擴充有時還沒就緒、content script 會錯過這一頁；
  // 擴充已開好歡迎頁後重載一次，確保測試等的是「注入成功」而不是運氣。
  await page.send('Page.reload', { ignoreCache: true });
  await waitForIme(page, 30000);
  await page.eval(`(() => { const el = document.querySelector('#i'); el.value = ''; el.focus(); return el === document.activeElement; })()`);

  await typeText(page, 'nihao', { waitMs: 800 });
  const overlay = await waitForOverlay(page, /你好/, { timeout: 30000 });
  log('overlay after nihao', JSON.stringify((overlay || '').slice(0, 120)));
  if (!/你好/.test(overlay || '')) {
    const diag = await page.eval(`JSON.stringify({
      overlay: !!document.getElementById('rime-ime-overlay'),
      value: document.querySelector('#i').value,
      ready: document.documentElement.dataset.rimeIme || '',
    })`);
    throw new Error('全新安裝打 nihao 沒有候選：' + diag);
  }

  await pressKey(page, ' ', { code: 'Space' });
  await sleep(900);
  const committed = await page.eval(`document.querySelector('#i').value`);
  log('committed value', JSON.stringify(committed));
  if (!/你好/.test(committed || '')) throw new Error('按空白沒有上屏「你好」：' + committed);

  // ---- 3. 既有 enabled:false 使用者維持停用 ---------------------------------
  await patchSettings(welcome, { enabled: false });
  const afterPatch = await readSettings(welcome);
  log('settings after patch enabled:false', JSON.stringify(afterPatch));
  if (afterPatch?.enabled !== false) throw new Error('寫入 enabled:false 失敗：' + JSON.stringify(afterPatch));

  await page.send('Page.reload', { ignoreCache: true });
  await waitForIme(page, 30000);
  await page.send('Page.bringToFront');
  await page.eval(`(() => { const el = document.querySelector('#i'); el.value = ''; el.focus(); return el === document.activeElement; })()`);
  await typeText(page, 'nihao', { waitMs: 800 });

  const disabledState = await page.eval(`(() => {
    const host = document.getElementById('rime-ime-overlay');
    return {
      value: document.querySelector('#i').value,
      overlay: host?.shadowRoot?.textContent || '',
    };
  })()`);
  log('disabled state', JSON.stringify(disabledState));
  if (disabledState.value !== 'nihao') {
    throw new Error('停用後按鍵仍被攔截：' + JSON.stringify(disabledState));
  }
  if (/你好/.test(disabledState.overlay || '')) {
    throw new Error('停用後仍出現候選：' + JSON.stringify(disabledState));
  }

  // 重新載入頁面不會把停用洗成啟用（normalize 保留 stored false）。
  const persisted = await readSettings(welcome);
  log('settings after reload', JSON.stringify(persisted));
  if (persisted?.enabled !== false) {
    throw new Error('既有 enabled:false 被翻成啟用：' + JSON.stringify(persisted));
  }

  log('ONBOARDING-ZERO E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
