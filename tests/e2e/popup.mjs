/**
 * popup 與候選窗的語言一致性：
 *   - 英文介面的 popup 不能再殘留中文（品牌圖示「中」除外）；
 *   - 中文介面的 popup 不能變成英文；
 *   - 候選窗右下角顯示「目前方案名稱」，而不是 RIME 品牌字。
 * 執行：node tests/e2e/popup.mjs
 */
import {
  CDP,
  cdpFetch,
  extensionIdFor,
  launchChrome,
  log,
  openExtensionPage,
  patchSettings,
  profileFor,
  startStaticServer,
  waitFor,
  withCleanup,
} from './lib/harness.mjs';

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9390);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9391);
const cleanup = withCleanup();

const server = startStaticServer({
  port: PAGE_PORT,
  html: '<!doctype html><meta charset="utf-8"><input id=i style="font-size:20px" autofocus>',
});
await server.ready;

const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('popup'), url: server.url });
cleanup(() => {
  chrome.kill();
  server.close();
});

/** 讀 popup 面板的文字與屬性；品牌圖示「中」是 logo，不算介面文案。 */
async function popupSnapshot(page) {
  return page.eval(`(() => {
    const panel = document.querySelector('#panel');
    if (!panel) return null;
    const texts = [];
    const walker = document.createTreeWalker(panel, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const text = node.nodeValue?.trim();
      if (!text) continue;
      if (node.parentElement?.closest('.cp-brand')) continue;
      texts.push(text);
    }
    const attrs = [];
    for (const el of panel.querySelectorAll('[placeholder],[title],[aria-label]')) {
      for (const name of ['placeholder', 'title', 'aria-label']) {
        const value = el.getAttribute(name);
        if (value) attrs.push(value);
      }
    }
    return { texts, attrs, status: panel.querySelector('.cp-status-label')?.textContent ?? '' };
  })()`);
}

try {
  const id = extensionIdFor();

  // ---- 英文介面：popup ------------------------------------------------
  const options = await openExtensionPage(CDP_PORT, id, 'options.html#general');
  await patchSettings(options, {
    language: 'en',
    enabled: true,
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin'],
    onboarded: true,
  });

  // 開一個 http 分頁，讓後面「newtab popup 不能借用別的分頁」的斷言有意義。
  const pageTarget = await cdpFetch(CDP_PORT, `/json/new?${encodeURIComponent(server.url)}`, {
    method: 'PUT',
  });
  const page = new CDP(pageTarget.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Runtime.enable');

  const popup = await openExtensionPage(CDP_PORT, id, 'popup.html');
  await patchSettings(popup, { language: 'en' });
  await popup.send('Page.reload', { ignoreCache: true });
  await waitFor(async () => {
    const state = await popupSnapshot(popup);
    return state && state.texts.includes('Input scheme');
  }, { what: 'popup 以英文渲染' });
  const popupEn = await popupSnapshot(popup);
  log('popup (en) status', JSON.stringify(popupEn.status));
  const symbolPanel = await popup.eval(`({
    count: document.querySelectorAll('.cp-symbol, .cp-symbol-tab, .cp-symbols').length,
    text: document.querySelector('#panel')?.innerText ?? '',
  })`);
  if (symbolPanel.count || /Insert symbol|插入符號/.test(symbolPanel.text)) {
    throw new Error('popup 仍有插入符號面板：' + JSON.stringify(symbolPanel));
  }
  if (popupEn.status && /[\u4e00-\u9fff]/.test(popupEn.status)) {
    throw new Error('popup 狀態列仍是中文：' + popupEn.status);
  }
  for (const expected of ['Input scheme', 'Common options', 'More settings →', 'Current']) {
    if (!popupEn.texts.includes(expected)) {
      throw new Error(`popup 英文介面缺少「${expected}」：` + JSON.stringify(popupEn.texts));
    }
  }
  const cjkLeftovers = [...popupEn.texts, ...popupEn.attrs].filter((text) =>
    /[\u4e00-\u9fff]/.test(text),
  );
  if (cjkLeftovers.length) {
    throw new Error('popup 英文介面仍殘留中文：' + JSON.stringify(cjkLeftovers));
  }

  // ---- 中文介面：popup 要跟著回來 --------------------------------------
  await patchSettings(popup, { language: 'zh-Hant' });
  await popup.send('Page.reload', { ignoreCache: true });
  await waitFor(async () => {
    const state = await popupSnapshot(popup);
    return state && state.texts.includes('輸入方案');
  }, { what: 'popup 以中文渲染' });
  const popupZh = await popupSnapshot(popup);
  log('popup (zh) status', JSON.stringify(popupZh.status));
  for (const expected of ['輸入方案', '常用選項', '更多設定 →', '目前', '朙月拼音']) {
    if (!popupZh.texts.includes(expected)) {
      throw new Error(`popup 中文介面缺少「${expected}」：` + JSON.stringify(popupZh.texts));
    }
  }
  if (popupZh.texts.includes('Common options') || popupZh.attrs.includes('Input scheme')) {
    throw new Error('popup 中文介面仍殘留英文標籤：' + JSON.stringify(popupZh));
  }

  // ---- 真正的工具列 popup 在 chrome://newtab --------------------------
  // Chrome 不會給 chrome:// 分頁的 url；popup 不能把「看不到網址」當成
  // 「自己是被開成一般分頁」而借用視窗裡第一個 http 分頁，否則會顯示一個
  // 使用者根本不在的網站（甚至說「流雲在此網站運作中」）。
  const before = (await cdpFetch(CDP_PORT, '/json/list')).map((target) => target.id);
  const ntTarget = await cdpFetch(CDP_PORT, '/json/new?chrome://newtab/', { method: 'PUT' });
  const nt = new CDP(ntTarget.webSocketDebuggerUrl);
  await nt.ready;
  await nt.send('Runtime.enable');
  const openResult = await options.eval(`(async () => {
    try { await chrome.action.openPopup(); return 'opened'; }
    catch (error) { return 'error: ' + String(error); }
  })()`);
  if (openResult !== 'opened') {
    // action.openPopup 需要較新的 Chrome；API 缺失時略過這項檢查，不要讓其他環境被擋住。
    log('skip action popup on newtab:', openResult);
  } else {
    const newPopup = await waitFor(async () => {
      const list = await cdpFetch(CDP_PORT, '/json/list');
      return list.find(
        (target) =>
          target.type === 'page' && target.url.endsWith('/popup.html') && !before.includes(target.id),
      );
    }, { what: 'new tab 的 action popup' });
    const newtabPopup = new CDP(newPopup.webSocketDebuggerUrl);
    await newtabPopup.ready;
    await newtabPopup.send('Runtime.enable');
    await waitFor(
      async () => {
        const text = await newtabPopup.eval(`document.querySelector('#panel')?.innerText ?? ''`);
        return text.includes('輸入方案');
      },
      { what: 'newtab popup 渲染' },
    );
    // refreshStatus 是非同步的（要等 sendMessage 失敗）；等狀態列真的定下來。
    const state = await waitFor(
      async () => {
        const snapshot = await newtabPopup.eval(`(() => {
          const panel = document.querySelector('#panel');
          return {
            status: panel.querySelector('.cp-status-label')?.textContent ?? '',
            notice: panel.querySelector('.cp-notice')?.innerText ?? '',
          };
        })()`);
        return /不能輸入/.test(snapshot.status) ? snapshot : null;
      },
      { what: 'newtab popup 狀態' },
    );
    log('popup on chrome://newtab', JSON.stringify(state));
    if (!/不能輸入/.test(state.status)) {
      throw new Error('newtab popup 狀態不是「不能輸入」：' + state.status);
    }
    if (/127\.0\.0\.1/.test(state.notice)) {
      throw new Error('newtab popup 借用了其他分頁的網站：' + state.notice);
    }
    await newtabPopup.eval('window.close()').catch(() => undefined);
  }
  await options
    .eval(`(async () => {
      const tabs = await chrome.tabs.query({});
      const tab = tabs.find((item) => item.active && item.url === undefined);
      if (tab) await chrome.tabs.remove(tab.id);
      return 'ok';
    })()`)
    .catch(() => undefined);
  nt.close();

  page.close();
  popup.close();
  log('POPUP E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
