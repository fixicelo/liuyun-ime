/**
 * Options 頁「安裝 → 切換」的回歸（heavy）：
 * 安裝粵語拼音（連依賴倉頡五代）之後要真的可以打粵拼，包括 `r` 字頭的
 * 「粵語兩分」查字（rcouxsiqq → 蒜）。安裝完要自動 deploy，否則新字典
 * 未經 librime 編譯，切換之後不會有候選。
 *
 * 會從 CDN 下載約 42 MB 的 cantonese + cangjie 方案檔，所以是 heavy。
 * 執行：node tests/e2e/options-install.mjs
 */
import {
  CDP,
  extensionIdFor,
  launchChrome,
  log,
  openExtensionPage,
  pressEscape,
  profileFor,
  sleep,
  startStaticServer,
  typeText,
  waitForPageTarget,
  withCleanup,
} from './lib/harness.mjs';

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9394);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9393);
const cleanup = withCleanup();

const site = `<!doctype html><meta charset="utf-8"><title>rime e2e options-install</title>
<body style="font:16px system-ui;padding:20px">
<input id="i" style="width:400px;font-size:20px;padding:8px">
</body>`;

const server = startStaticServer({ port: PAGE_PORT, html: site });
await server.ready;
const chrome = launchChrome({
  cdpPort: CDP_PORT,
  profile: profileFor('options-install'),
  url: server.url,
});
cleanup(() => {
  chrome.kill();
  server.close();
});

const dumpOverlay = (cdp) =>
  cdp.eval(`(() => {
    const host = document.getElementById('rime-ime-overlay');
    if (!host || !host.shadowRoot) return JSON.stringify({ overlay: false });
    const sr = host.shadowRoot;
    return JSON.stringify({
      texts: [...sr.querySelectorAll('.candidate .text')].map((e) => e.textContent),
      preedit: sr.querySelector('.preedit')?.textContent ?? null,
    });
  })()`);

/** 等到 overlay 出現指定候選；失敗時回傳最後一次 dump。 */
async function waitForCandidate(cdp, text, seconds) {
  let last = null;
  for (let i = 0; i < seconds; i++) {
    await sleep(1000);
    last = JSON.parse(await dumpOverlay(cdp));
    if (last.texts && last.texts.includes(text)) return { ok: true, last };
  }
  return { ok: false, last };
}

try {
  const pageTarget = await waitForPageTarget(CDP_PORT, server.url);
  const cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  const options = await openExtensionPage(CDP_PORT, extensionIdFor(), 'options.html');
  const navOk = await options.eval(`new Promise((resolve) => {
    const go = () => {
      const b = document.querySelector('button[data-page="schemas"]');
      if (!b) return false;
      b.click();
      return true;
    };
    if (go()) return resolve(true);
    const mo = new MutationObserver(() => { if (go()) { mo.disconnect(); resolve(true); } });
    mo.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => resolve(false), 15000);
  })`);
  if (!navOk) throw new Error('找不到「輸入方案」分頁');
  // 等 options 的委派事件監聽器接好再按（頁面剛 load 完時按鍵可能未生效）。
  await sleep(1000);
  await options.eval(`document.querySelector('button[data-page="schemas"]')?.click()`);
  // 整套 heavy 連續跑時，最後幾條測試的頁面首次繪製可能比單獨跑慢很多；
  // 給方案庫 60 秒，逾時時把頁面狀態一起印出來方便判斷是逾時還是渲染錯誤。
  const ready = await options.eval(`new Promise((resolve) => {
    const find = () => document.querySelector('[data-install-pack="cantonese"]');
    if (find()) return resolve(true);
    const mo = new MutationObserver(() => { if (find()) { mo.disconnect(); resolve(true); } });
    mo.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => resolve(false), 60000);
  })`);
  if (!ready) {
    const state = await options.eval(`JSON.stringify({
      readyState: document.readyState,
      hash: location.hash,
      text: (document.body.innerText || '').slice(0, 800),
      installButtons: [...document.querySelectorAll('[data-install-pack]')].map((el) => el.dataset.installPack),
    })`);
    throw new Error('找不到粵語拼音的安裝按鈕：' + state);
  }

  await options.eval(`document.querySelector('[data-install-pack="cantonese"]').click()`);
  let installed = false;
  for (let i = 0; i < 300; i++) {
    await sleep(1000);
    const state = await options.eval(`(() => ({
      installing: !!document.querySelector('[data-install-pack="cantonese"]'),
      note: document.querySelector('[data-install-note]')?.textContent || '',
      toasts: [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' | '),
      use: !!document.querySelector('[data-action="use-schema"][data-schema-id="jyut6ping3"]'),
    }))()`);
    if (i % 5 === 0) log('installing', i, JSON.stringify(state));
    if (state.use) {
      installed = true;
      log('installed at', i + 1, 's');
      break;
    }
    if (/install failed|安裝失敗/i.test(state.toasts)) throw new Error('安裝失敗：' + state.toasts);
  }
  if (!installed) throw new Error('安裝沒有完成');

  const afterInstall = JSON.parse(
    await options.eval(`(async () => {
      const s = (await chrome.storage.local.get('settings')).settings;
      return JSON.stringify({ schema: s.schema, enabledSchemas: s.enabledSchemas });
    })()`),
  );
  log('settings after install:', JSON.stringify(afterInstall));
  if (afterInstall.schema === 'jyut6ping3') throw new Error('安裝不應自動切換目前方案');
  if (!afterInstall.enabledSchemas.includes('jyut6ping3')) throw new Error('安裝後 enabledSchemas 沒有 jyut6ping3');

  await options.eval(`document.querySelector('[data-action="use-schema"][data-schema-id="jyut6ping3"]')?.click()`);
  let switched = false;
  for (let i = 0; i < 20; i++) {
    await sleep(700);
    const st = JSON.parse(
      await options.eval(`(async () => {
        const s = (await chrome.storage.local.get('settings')).settings;
        return JSON.stringify({ schema: s.schema });
      })()`),
    );
    if (st.schema === 'jyut6ping3') {
      switched = true;
      break;
    }
  }
  if (!switched) throw new Error('按「切換」後 settings.schema 沒有變成 jyut6ping3');

  await cdp.send('Page.bringToFront');
  await cdp.eval(`document.getElementById('i').focus()`);
  await typeText(cdp, 'rcouxsiqq', { waitMs: 500 });
  const loengfan = await waitForCandidate(cdp, '蒜', 30);
  log('loengfan overlay:', JSON.stringify(loengfan.last));
  if (!loengfan.ok) throw new Error('打 rcou x si qq 沒有出現「蒜」（可能沒有 deploy 編譯 loengfan 詞典）');

  await pressEscape(cdp);
  await cdp.eval(`document.getElementById('i').value=''; document.getElementById('i').focus()`);
  await typeText(cdp, 'nei5', { waitMs: 500 });
  const plain = await waitForCandidate(cdp, '您', 15);
  log('plain overlay:', JSON.stringify(plain.last));
  if (!plain.ok) throw new Error('打 nei5 沒有出現「您」');

  log('OPTIONS INSTALL CHECKS PASSED');
  process.exit(0);
} catch (error) {
  log('OPTIONS INSTALL FAILED:', error.stack || String(error));
  process.exit(1);
}
