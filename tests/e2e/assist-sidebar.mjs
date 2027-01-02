/**
 * 輸入輔助 side panel（固定側邊欄版）：
 *   - 直接開 sidepanel.html（不必真的開 Chrome 的 side panel UI），頁面用
 *     tabs.query 找到測試分頁並連上 content script；
 *   - 頁面 focus 輸入框後，側邊欄的虛擬鍵 q 會讓頁面出現候選、Space 上屏；
 *   - 符號 tab 可搜尋「箭頭」並插入 caret；
 *   - 查碼 tab 輸入「你」會列出朙月拼音的 ni 與複製按鈕；
 *   - 方案下拉切到「朙月拼音·語句流」後，content script 的 get-state schema
 *     與側邊欄 select 都跟著變。
 *
 * 這支測試直接驗 sidepanel.html 的訊息協定（assist-state／assist-key／
 * assist-insert／assist-schema），不依賴 Chrome 的 sidePanel API 是否可用。
 *
 * 執行（先 pnpm exec wxt build）：node tests/e2e/assist-sidebar.mjs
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
  waitForIme,
  waitForOverlay,
  waitForPageTarget,
  warmUpIme,
  withCleanup,
} from './lib/harness.mjs';

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9388);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9389);
const cleanup = withCleanup();

const server = startStaticServer({
  port: PAGE_PORT,
  html:
    '<!doctype html><meta charset="utf-8"><body style="padding:30px">' +
    '<input id=i style="width:420px;font-size:20px"></body>',
});
await server.ready;

const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('assist-sidebar'), url: server.url });
cleanup(() => {
  chrome.kill();
  server.close();
});

/** 從側邊欄頁面發訊息給目前 active 的一般網頁分頁。 */
const SEND_TO_PAGE = (message) => `(async () => {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs.find((item) => typeof item.url === 'string' && item.url.startsWith('http'));
  if (!tab) return { ok: false, error: 'no-active-page' };
  return chrome.tabs.sendMessage(tab.id, ${JSON.stringify(message)});
})()`;

try {
  const pageTarget = await waitForPageTarget(CDP_PORT, server.url);
  const page = new CDP(pageTarget.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Runtime.enable');
  await page.send('Page.enable');

  const id = extensionIdFor();
  const options = await openExtensionPage(CDP_PORT, id, 'options.html#general');
  await patchSettings(options, {
    enabled: true,
    schema: 'luna_pinyin',
    // 兩個都是內建方案：拿來驗 select 真的能切，不需要安裝方案包。
    enabledSchemas: ['luna_pinyin', 'luna_pinyin_fluency'],
    onboarded: true,
    language: 'zh-Hant',
    blacklist: [],
  });

  await page.send('Page.reload', { ignoreCache: true });
  await waitForIme(page, 30000);
  await warmUpIme(page);
  await page.send('Page.bringToFront').catch(() => undefined);
  await page.eval(
    `(() => { const input = document.getElementById('i'); input.value = ''; input.focus(); return true; })()`,
  );

  // 側邊欄的虛擬鍵最後會以合成的 KeyboardEvent 送到 editable；在頁面攔一層，
  // 就能確認「按了哪個鍵」而不必依賴 Rime 當下有沒有組字。
  await page.eval(`(() => {
    window.__assistKeys = [];
    if (!window.__assistKeyProbe) {
      window.__assistKeyProbe = true;
      window.addEventListener('keydown', (event) => {
        window.__assistKeys.push({ key: event.key, code: event.code });
      }, true);
    }
    return true;
  })()`);

  // 優先開「真的」Chrome side panel：headless Chrome 也支援 sidePanel.open()，
  // 這樣才能驗到「側邊欄拿到焦點、頁面 focusout 之後 lastEditable 仍可用」。
  // 沒有 sidePanel API（例如 Firefox）就退回直接開 sidepanel.html 分頁。
  const panelOpened = await options.eval(`(async () => {
    const api = chrome.sidePanel;
    if (!api || typeof api.open !== 'function') return 'unavailable';
    try {
      const win = await chrome.windows.getCurrent();
      await api.open({ windowId: win.id });
      return 'ok';
    } catch (error) {
      return 'error: ' + String(error);
    }
  })()`);
  log('sidePanel.open', panelOpened);

  let sidebar;
  let realPanel = false;
  if (panelOpened === 'ok') {
    const panelTarget = await waitFor(
      async () => {
        const targets = await cdpFetch(CDP_PORT, '/json/list');
        return targets.find((item) => (item.url ?? '').includes('/sidepanel.html')) ?? null;
      },
      { timeout: 20000, what: 'side panel 頁面' },
    );
    sidebar = new CDP(panelTarget.webSocketDebuggerUrl);
    await sidebar.ready;
    await sidebar.send('Runtime.enable');
    await sidebar.send('Page.enable');
    realPanel = true;
  } else {
    sidebar = await openExtensionPage(CDP_PORT, id, 'sidepanel.html');
    // 背景分頁版：/json/new 會把側邊欄切成前景，把測試頁切回來，側邊欄的
    // tabs.query 才找得到要操作的分頁（等同真實 side panel 的情境）。
    await fetch(`http://127.0.0.1:${CDP_PORT}/json/activate/${pageTarget.id}`);
    await page.send('Page.bringToFront').catch(() => undefined);
    await page.eval(`document.getElementById('i').focus()`);
  }

  await waitFor(
    async () =>
      sidebar.eval(`typeof chrome !== 'undefined' && !!chrome.storage && Boolean(document.querySelector('#conn'))`),
    { timeout: 20000, what: '側邊欄頁面就緒' },
  );

  if (realPanel) {
    // 真實 side panel 開啟時頁面會失焦——這正是「按鍵送不進去」的情境起點。
    const pageFocus = await page.eval(
      `({ hasFocus: document.hasFocus(), active: document.activeElement?.id })`,
    );
    log('page focus after panel', JSON.stringify(pageFocus));
    if (pageFocus.hasFocus) throw new Error('side panel 開啟後頁面仍有焦點，測不到 focusout 情境');
    if (pageFocus.active !== 'i') throw new Error(`頁面焦點跑到 ${pageFocus.active}，不是在輸入框`);
  }

  await waitFor(
    async () => sidebar.eval(`document.querySelector('#conn')?.textContent?.includes('已連線')`),
    { timeout: 20000, what: '側邊欄連上測試頁' },
  );

  const opened = await sidebar.eval(`(() => {
    const select = document.querySelector('#schema');
    return {
      title: document.querySelector('#title')?.textContent,
      schema: select?.value,
      options: [...(select?.options ?? [])].map((option) => option.value),
      tabs: [...document.querySelectorAll('.tab')].map((tab) => tab.textContent?.trim()),
      keys: [...document.querySelectorAll('.kkey')].map((key) => key.dataset.key),
      note: document.querySelector('#note')?.textContent ?? '',
    };
  })()`);
  log('opened', JSON.stringify(opened));
  if (opened.title !== '輸入輔助') throw new Error(`側邊欄標題不對：${opened.title}`);
  for (const label of ['鍵盤', '數字', '符號', '表情', '查碼']) {
    if (!opened.tabs.includes(label)) throw new Error(`側邊欄缺少「${label}」tab：${opened.tabs.join('／')}`);
  }
  if (opened.tabs.length !== 5) throw new Error(`側邊欄 tab 數量不是 5：${opened.tabs.join('／')}`);
  for (const key of ['q', 'w', 'e', 'Backspace', 'Enter', ' ']) {
    if (!opened.keys.includes(key)) throw new Error(`側邊欄虛擬鍵盤缺少 ${key}`);
  }
  if (opened.schema !== 'luna_pinyin') throw new Error(`側邊欄方案不對：${opened.schema}`);
  for (const schema of ['luna_pinyin', 'luna_pinyin_fluency']) {
    if (!opened.options.includes(schema)) throw new Error(`方案下拉選單缺少 ${schema}`);
  }
  if (!/輸入框/.test(opened.note)) throw new Error('側邊欄沒有提示目標輸入框：' + opened.note);

  // 查碼 tab：切過去才 lazy load 已啟用方案的原始字典；輸入「你」要出現
  // 朙月拼音的 ni，且每個碼都有複製按鈕。cangjie5 只有在測試設定啟用時才會有 onf。
  const lookupTab = await sidebar.eval(`(() => {
    const tab = [...document.querySelectorAll('.tab')].find((item) => item.textContent?.trim() === '查碼');
    if (!tab) return null;
    tab.click();
    return {
      selected: tab.getAttribute('aria-selected'),
      hidden: document.querySelector('#panel-lookup')?.hidden,
      status: document.querySelector('#lookup-status')?.textContent ?? '',
    };
  })()`);
  log('lookup tab', JSON.stringify(lookupTab));
  if (!lookupTab) throw new Error('側邊欄找不到查碼 tab');
  if (lookupTab.selected !== 'true' || lookupTab.hidden) throw new Error('查碼 tab 沒有切到查碼面板');

  const typedLookup = await sidebar.eval(`(() => {
    const input = document.querySelector('#lookup-query');
    if (!input) return false;
    input.value = '你';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  if (!typedLookup) throw new Error('查碼輸入框不存在');
  await waitFor(
    async () =>
      sidebar.eval(
        `[...document.querySelectorAll('.lookup-code')].some((node) => node.textContent?.trim() === 'ni')`,
      ),
    { timeout: 30000, what: '查碼「你」的拼音 ni' },
  );
  const lookupInfo = await sidebar.eval(`(() => ({
    codes: [...document.querySelectorAll('.lookup-code')].map((node) => node.textContent?.trim()),
    schemas: [...document.querySelectorAll('.lookup-schema')].map((node) => node.textContent?.trim()),
    copies: document.querySelectorAll('.lookup-copy').length,
    status: document.querySelector('#lookup-status')?.textContent ?? '',
  }))()`);
  log('lookup result', JSON.stringify(lookupInfo));
  if (!lookupInfo.codes.includes('ni')) {
    throw new Error('查碼沒有列出拼音 ni：' + JSON.stringify(lookupInfo));
  }
  if (lookupInfo.copies === 0) throw new Error('查碼結果沒有複製按鈕');
  if (!lookupInfo.schemas.some((name) => /朙月拼音|luna/.test(name ?? ''))) {
    throw new Error('查碼結果沒有按方案分組：' + JSON.stringify(lookupInfo.schemas));
  }
  // 詞：朙月拼音字典只有單字，查「你好」要逐字組成 ni hao。
  await sidebar.eval(`(() => { const el = document.querySelector('#lookup-query'); el.value = '你好'; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await waitFor(
    async () => (await sidebar.eval(`[...document.querySelectorAll('.lookup-code')].map((n) => n.textContent.trim()).join('|')`)).includes('ni hao'),
    { timeout: 10000, what: '查詞逐字組合' },
  );
  const wordLookup = await sidebar.eval(`({
    codes: [...document.querySelectorAll('.lookup-code')].map((n) => n.textContent.trim()),
    composed: [...document.querySelectorAll('.lookup-composed')].map((n) => n.textContent.trim()),
  })`);
  log('word lookup', JSON.stringify(wordLookup));
  if (!wordLookup.composed.length) throw new Error('查詞沒有標示逐字組合：' + JSON.stringify(wordLookup));

  // 簡體查詢要走繁體字：体 → 體，拼音碼仍是 ti，並顯示轉換說明。
  await sidebar.eval(`(() => { const el = document.querySelector('#lookup-query'); el.value = '体'; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await waitFor(
    async () => (await sidebar.eval(`[...document.querySelectorAll('.lookup-code')].map((n) => n.textContent.trim()).join('|')`)).includes('ti'),
    { timeout: 10000, what: '簡體查碼轉繁體' },
  );
  const simplifiedLookup = await sidebar.eval(`({
    codes: [...document.querySelectorAll('.lookup-code')].map((n) => n.textContent.trim()),
    variants: [...document.querySelectorAll('.lookup-variant-chip-name')].map((n) => n.textContent.trim()),
  })`);
  log('simplified lookup', JSON.stringify(simplifiedLookup));
  if (!simplifiedLookup.variants.includes('體') || !simplifiedLookup.variants.includes('体')) {
    throw new Error('簡體查碼沒有同時列出體／体：' + JSON.stringify(simplifiedLookup));
  }

  // 點「体」chip 後，結果要換成原字的碼（朙月拼音有 ben 讀音）。
  await sidebar.eval(`[...document.querySelectorAll('.lookup-variant-chip')].find((b) => b.textContent.includes('体'))?.click()`);
  await waitFor(
    async () => (await sidebar.eval(`[...document.querySelectorAll('.lookup-code')].map((n) => n.textContent.trim()).join('|')`)).includes('ben'),
    { timeout: 5000, what: '切換字形候選' },
  );

  // 一簡對多繁：后 應同時列出「後」與「后」，不能只猜一個。
  await sidebar.eval(`(() => { const el = document.querySelector('#lookup-query'); el.value = '后'; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await waitFor(
    async () => /後.*后|后.*後/.test(await sidebar.eval(`document.querySelector('.lookup-combined-name')?.textContent ?? ''`)),
    { timeout: 10000, what: '后 的繁體候選' },
  );
  const combinedNames = await sidebar.eval(`document.querySelector('.lookup-combined-name')?.textContent ?? ''`);
  log('variants', JSON.stringify(combinedNames));
  if (!combinedNames.includes('後') || !combinedNames.includes('后')) {
    throw new Error('后 沒有同時列出後／后：' + JSON.stringify(combinedNames));
  }

  // 清掉查詢並切回鍵盤，後面的既有測試照舊。
  await sidebar.eval(`(() => {
    const input = document.querySelector('#lookup-query');
    const clear = document.querySelector('#lookup-clear');
    if (input) input.value = '';
    if (clear) clear.click();
    const tab = [...document.querySelectorAll('.tab')].find((item) => item.textContent?.trim() === '鍵盤');
    tab?.click();
    return true;
  })()`);

  // 直接驗訊息協定：assist-state 回傳 sidebar 需要的欄位。
  const state = await sidebar.eval(SEND_TO_PAGE({ target: 'rime-content', type: 'assist-state' }));
  log('assist-state', JSON.stringify(state));
  if (!state || state.schema !== 'luna_pinyin') throw new Error('assist-state 沒有回傳目前方案');
  if (!state.enabled || !state.canInsert) {
    throw new Error(`assist-state 認為不能輸入：${JSON.stringify(state)}`);
  }
  if (!Array.isArray(state.schemas) || !state.schemas.includes('luna_pinyin_fluency')) {
    throw new Error('assist-state 的方案清單不完整');
  }

  // 虛擬鍵 q → 候選；Space → 上屏。按鈕按下時側邊欄會走 assist-key。
  const clickedQ = await sidebar.eval(`(() => {
    const button = document.querySelector('#keyboard [data-key="q"]');
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
  if (!clickedQ) throw new Error('側邊欄的虛擬鍵 q 不能按');
  const overlay = await waitForOverlay(page, /./, { timeout: 20000 });
  log('overlay after q', JSON.stringify((overlay || '').slice(0, 100)));

  const clickedSpace = await sidebar.eval(`(() => {
    const button = document.querySelector('#keyboard [data-key=" "]');
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
  if (!clickedSpace) throw new Error('側邊欄的空白鍵不能按');
  await waitFor(async () => page.eval(`document.getElementById('i').value.length > 0`), {
    timeout: 10000,
    what: '側邊欄 Space 上屏',
  });
  const committed = await page.eval(`document.getElementById('i').value`);
  log('committed', JSON.stringify(committed));

  // 半形／全形：預設中文標點（全形），點一下切 ASCII 標點（半形），再切回全形。
  const width0 = await sidebar.eval(`document.querySelector('#width-toggle')?.textContent?.trim()`);
  if (width0 !== '全') throw new Error('sidebar 字寬預設不是全形：' + width0);
  await sidebar.eval(`document.querySelector('#width-toggle').click()`);
  await waitFor(
    async () => (await sidebar.eval(`document.querySelector('#width-toggle')?.textContent?.trim()`)) === '半',
    { timeout: 5000, what: '切到半形' },
  );
  const widthState = await sidebar.eval(SEND_TO_PAGE({ target: 'rime-content', type: 'assist-state' }));
  if (!widthState?.asciiPunct || widthState.fullShape) {
    throw new Error('半形狀態沒有同步：' + JSON.stringify(widthState));
  }
  // 半形模式下點 : 應該真的送出半形冒號，不是全形。
  await page.eval(`document.getElementById('i').value = ''`);
  await sidebar.eval(`document.querySelector('#keyboard [data-key=":"]').click()`);
  await waitFor(
    async () => (await page.eval(`document.getElementById('i').value`)) === ':',
    { timeout: 5000, what: '半形冒號輸出' },
  );
  await page.eval(`document.getElementById('i').value = ''`);
  await sidebar.eval(`document.querySelector('#width-toggle').click()`);
  await waitFor(
    async () => (await sidebar.eval(`document.querySelector('#width-toggle')?.textContent?.trim()`)) === '全',
    { timeout: 5000, what: '切回全形' },
  );

  // 中／英模式：英文直輸時 q 應直接插入 q，不再走中文候選。
  const modeUi = await sidebar.eval(`(() => ({
    zh: document.querySelector('#mode-zh')?.textContent?.trim(),
    en: document.querySelector('#mode-en')?.textContent?.trim(),
    pressed: document.querySelector('#mode-en')?.getAttribute('aria-pressed'),
  }))()`);
  log('mode ui', JSON.stringify(modeUi));
  if (!modeUi.zh || !modeUi.en) throw new Error('sidebar 沒有中／英模式切換');
  const modeKeyText = await sidebar.eval(`document.querySelector('#keyboard [data-action="mode"]')?.textContent?.trim()`);
  if (modeKeyText !== 'ABC') throw new Error('鍵盤沒有 ABC 模式鍵：' + modeKeyText);
  await sidebar.eval(`document.querySelector('#keyboard [data-action="mode"]').click()`);
  await waitFor(
    async () => (await sidebar.eval(`document.querySelector('#mode-en')?.getAttribute('aria-pressed')`)) === 'true',
    { timeout: 5000, what: 'sidebar 切到英文' },
  );
  const englishCaption = await sidebar.eval(`document.querySelector('#caption')?.textContent ?? ''`);
  if (!/英文直輸/.test(englishCaption)) throw new Error('英文模式沒有切到英文鍵盤說明：' + englishCaption);
  const englishModeKey = await sidebar.eval(`document.querySelector('#keyboard [data-action="mode"]')?.textContent?.trim()`);
  if (englishModeKey !== '中') throw new Error('英文模式鍵沒有變成中：' + englishModeKey);
  const beforeEnglish = await page.eval(`document.getElementById('i').value.length`);
  await sidebar.eval(`document.querySelector('#keyboard [data-key="q"]').click()`);
  await waitFor(
    async () => (await page.eval(`document.getElementById('i').value.length`)) > beforeEnglish,
    { timeout: 5000, what: '英文直輸 q' },
  );
  const englishValue = await page.eval(`document.getElementById('i').value`);
  log('english value', JSON.stringify(englishValue));
  if (!englishValue.endsWith('q')) throw new Error('英文模式沒有直接把 q 插入：' + englishValue);
  // 半形符號也要能直接點，不必切符號 tab。
  await sidebar.eval(`document.querySelector('#keyboard [data-key=":"]').click()`);
  await waitFor(
    async () => (await page.eval(`document.getElementById('i').value`)).endsWith('q:'),
    { timeout: 5000, what: '半形冒號' },
  );
  await sidebar.eval(`[...document.querySelectorAll('#keyboard .kkey')].find((b) => b.dataset.key === String.fromCharCode(92))?.click()`);
  await waitFor(
    async () => (await page.eval(`document.getElementById('i').value`)).endsWith('q:' + String.fromCharCode(92)),
    { timeout: 5000, what: '半形反斜線' },
  );
  await sidebar.eval(`document.querySelector('#keyboard [data-action="mode"]').click()`);
  await waitFor(
    async () => (await sidebar.eval(`document.querySelector('#mode-zh')?.getAttribute('aria-pressed')`)) === 'true',
    { timeout: 5000, what: 'sidebar 切回中文' },
  );

  // 符號 tab：搜尋「箭頭」再插入。
  const symbolsTab = await sidebar.eval(`(() => {
    const tab = [...document.querySelectorAll('.tab')].find((item) => item.textContent?.trim() === '符號');
    if (!tab) return false;
    tab.click();
    return true;
  })()`);
  if (!symbolsTab) throw new Error('側邊欄找不到符號 tab');
  await waitFor(async () => sidebar.eval(`Boolean(document.querySelector('.symbol'))`), {
    timeout: 20000,
    what: '側邊欄符號載入',
  });
  const beforeSymbol = committed.length;
  const filtered = await sidebar.eval(`(() => {
    const input = document.querySelector('#search');
    input.value = '箭頭';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return document.querySelectorAll('.symbol').length;
  })()`);
  log('symbols after search', filtered);
  if (filtered === 0) throw new Error('側邊欄搜尋「箭頭」沒有符號');
  await sidebar.eval(`document.querySelector('.symbol').click()`);
  await waitFor(async () => page.eval(`document.getElementById('i').value.length > ${beforeSymbol}`), {
    timeout: 10000,
    what: '側邊欄符號插入',
  });
  log('after symbol', JSON.stringify(await page.eval(`document.getElementById('i').value`)));

  // 數字 tab：1–9、0、Backspace、Enter 都在，按 7 會把實體鍵 Digit7 送到頁面。
  const numberTab = await sidebar.eval(`(() => {
    const tab = [...document.querySelectorAll('.tab')].find((item) => item.textContent?.trim() === '數字');
    if (!tab) return null;
    tab.click();
    return {
      selected: tab.getAttribute('aria-selected'),
      hidden: document.querySelector('#panel-numbers')?.hidden,
      keys: [...document.querySelectorAll('#numpad .kkey')].map((key) => key.dataset.key),
      codes: [...document.querySelectorAll('#numpad .kkey')].map((key) => key.dataset.code),
      disabled: [...document.querySelectorAll('#numpad .kkey')].some((key) => key.disabled),
      caption: document.querySelector('#numpad-caption')?.textContent ?? '',
    };
  })()`);
  log('number tab', JSON.stringify(numberTab));
  if (!numberTab) throw new Error('側邊欄找不到數字 tab');
  if (numberTab.selected !== 'true' || numberTab.hidden) throw new Error('數字 tab 沒有切換到數字面板');
  for (const key of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', 'Backspace', 'Enter']) {
    if (!numberTab.keys.includes(key)) throw new Error(`數字鍵盤缺少 ${key}`);
  }
  if (numberTab.disabled) throw new Error('已連線時數字鍵盤不該是 disabled');

  await page.eval(`window.__assistKeys = []`);
  const clickedSeven = await sidebar.eval(`(() => {
    const button = document.querySelector('#numpad [data-key="7"]');
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`);
  if (!clickedSeven) throw new Error('數字鍵 7 不能按');
  await waitFor(
    async () => page.eval(`window.__assistKeys.some((item) => item.key === '7' && item.code === 'Digit7')`),
    { timeout: 10000, what: '數字鍵 7 送到頁面' },
  );
  log('digit key delivered', JSON.stringify(await page.eval(`window.__assistKeys`)));

  // 表情 tab：<emoji-picker> 的 dataSource 必須是擴充功能本機檔案，且真的能載入。
  const emojiTab = await sidebar.eval(`(() => {
    const tab = [...document.querySelectorAll('.tab')].find((item) => item.textContent?.trim() === '表情');
    if (!tab) return null;
    tab.click();
    return {
      selected: tab.getAttribute('aria-selected'),
      hidden: document.querySelector('#panel-emoji')?.hidden,
    };
  })()`);
  log('emoji tab', JSON.stringify(emojiTab));
  if (!emojiTab) throw new Error('側邊欄找不到表情 tab');
  if (emojiTab.selected !== 'true' || emojiTab.hidden) throw new Error('表情 tab 沒有切換到表情面板');

  await waitFor(
    async () => sidebar.eval(`Boolean(document.querySelector('#panel-emoji emoji-picker'))`),
    { timeout: 20000, what: '表情選擇器建立' },
  );
  const emojiInfo = await sidebar.eval(`(() => {
    const picker = document.querySelector('#panel-emoji emoji-picker');
    const host = document.querySelector('#emoji-host');
    return {
      dataSource: picker?.dataSource ?? '',
      locale: picker?.locale ?? '',
      height: Math.round(picker?.getBoundingClientRect().height ?? 0),
      hostHeight: Math.round(host?.getBoundingClientRect().height ?? 0),
      status: document.querySelector('#emoji-status')?.textContent ?? '',
    };
  })()`);
  log('emoji picker', JSON.stringify(emojiInfo));
  if (!emojiInfo.dataSource.startsWith('chrome-extension://')) {
    throw new Error(`表情 dataSource 不是本機擴充功能 URL：${emojiInfo.dataSource}`);
  }
  if (!emojiInfo.dataSource.endsWith('/emoji-data.json')) {
    throw new Error(`表情 dataSource 沒有指向 emoji-data.json：${emojiInfo.dataSource}`);
  }
  if (emojiInfo.height < 100) throw new Error(`表情選擇器沒有填滿 sidebar：${emojiInfo.height}px`);

  // 等 IndexedDB／dataSource 真的解析完，確認 431 KB 的本機 JSON 可用。
  const skinUi = await sidebar.eval(`(() => ({
    count: document.querySelectorAll('.emoji-skin').length,
    labels: [...document.querySelectorAll('.emoji-skin')].map((b) => b.getAttribute('aria-label')),
    status: document.querySelector('#emoji-status')?.textContent ?? '',
    total: document.querySelector('#emoji-count')?.textContent ?? '',
  }))()`);
  log('emoji skins', JSON.stringify(skinUi));
  if (skinUi.count !== 6) throw new Error('膚色列不是 6 個：' + skinUi.count);
  if (!/分類/.test(skinUi.status)) throw new Error('表情狀態沒有說明分類列：' + skinUi.status);
  const navLabel = await sidebar.eval(`document.querySelector('emoji-picker')?.shadowRoot?.querySelector('.rime-emoji-nav-label')?.textContent ?? ''`);
  if (navLabel !== '分類') throw new Error('分類列沒有可見標籤：' + navLabel);
  const builtInFavoritesHidden = await sidebar.eval(`document.querySelector('emoji-picker')?.shadowRoot?.querySelector('.favorites')?.style.display === 'none'`);
  if (!builtInFavoritesHidden) throw new Error('套件內建 favorites 列沒有隱藏');
  const favoritesHidden = await sidebar.eval(`document.querySelector('#emoji-favorites')?.hidden`);
  if (!favoritesHidden) throw new Error('沒有常用表情時，常用區應該隱藏');
  await sidebar.eval(`document.querySelector('emoji-picker').database.incrementFavoriteEmojiCount('😀')`);
  await waitFor(
    async () => (await sidebar.eval(`document.querySelector('#emoji-favorites')?.hidden`)) === false,
    { timeout: 5000, what: '常用表情出現' },
  );
  await sidebar.eval(`document.querySelector('.emoji-skin[data-tone="3"]').click()`);
  await waitFor(
    async () => (await sidebar.eval(`document.querySelector('.emoji-skin[data-tone="3"]')?.getAttribute('aria-pressed')`)) === 'true',
    { timeout: 5000, what: '切換膚色' },
  );

  const emojiData = await sidebar.eval(`(async () => {
    const picker = document.querySelector('#panel-emoji emoji-picker');
    if (!picker) return { ok: false, error: 'no-picker' };
    try {
      await picker.database.ready();
      const emoji = await picker.database.getEmojiByUnicodeOrName('😀');
      const results = await picker.database.getEmojiBySearchQuery('smile');
      return { ok: Boolean(emoji), unicode: emoji?.unicode ?? '', results: results.length };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  })()`);
  log('emoji data', JSON.stringify(emojiData));
  if (!emojiData.ok) throw new Error(`表情資料載入失敗：${JSON.stringify(emojiData)}`);

  // 真的走一次 emoji-click → assist-insert，插到頁面輸入框。
  const emojiDispatched = await sidebar.eval(`(() => {
    const picker = document.querySelector('#panel-emoji emoji-picker');
    if (!picker) return false;
    picker.dispatchEvent(new CustomEvent('emoji-click', {
      detail: { unicode: '😀', skinTone: 0, emoji: { unicode: '😀' } },
    }));
    return true;
  })()`);
  if (!emojiDispatched) throw new Error('無法在表情選擇器上 dispatch emoji-click');
  await waitFor(async () => page.eval(`document.getElementById('i').value.includes('😀')`), {
    timeout: 10000,
    what: '表情插入頁面輸入框',
  });
  log('after emoji', JSON.stringify(await page.eval(`document.getElementById('i').value`)));

  // 切回鍵盤再切回表情：同一個 <emoji-picker> 要被沿用，不能重建。
  await sidebar.eval(`(() => {
    const tab = [...document.querySelectorAll('.tab')].find((item) => item.textContent?.trim() === '鍵盤');
    tab?.click();
    window.__emojiPickerRef = document.querySelector('#panel-emoji emoji-picker');
    const emoji = [...document.querySelectorAll('.tab')].find((item) => item.textContent?.trim() === '表情');
    emoji?.click();
    return true;
  })()`);
  const emojiReused = await sidebar.eval(`(() => {
    const picker = document.querySelector('#panel-emoji emoji-picker');
    return Boolean(window.__emojiPickerRef) && window.__emojiPickerRef === picker &&
      document.querySelectorAll('#panel-emoji emoji-picker').length === 1;
  })()`);
  log('emoji reused', emojiReused);
  if (!emojiReused) throw new Error('切換分頁後 emoji-picker 被重建了');

  // 方案下拉：切到朙月拼音·語句流，content script 的 get-state 要跟著變。
  const switched = await sidebar.eval(`(() => {
    const select = document.querySelector('#schema');
    if (!select || select.disabled) return { ok: false, reason: 'select-disabled' };
    select.value = 'luna_pinyin_fluency';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  })()`);
  if (!switched?.ok) throw new Error(`方案下拉不能切換：${JSON.stringify(switched)}`);
  await waitFor(
    async () => {
      const state = await sidebar.eval(SEND_TO_PAGE({ target: 'rime-content', type: 'get-state' }));
      return state && state.schema === 'luna_pinyin_fluency' ? state : null;
    },
    { timeout: 20000, what: 'get-state 方案切換' },
  );
  await waitFor(
    async () => sidebar.eval(`document.querySelector('#schema')?.value === 'luna_pinyin_fluency'`),
    { timeout: 10000, what: '側邊欄 select 同步' },
  );
  const afterSwitch = await sidebar.eval(`(() => {
    const select = document.querySelector('#schema');
    return {
      schema: select?.value,
      label: select?.selectedOptions?.[0]?.textContent ?? '',
      subtitle: document.querySelector('#subtitle')?.textContent,
    };
  })()`);
  log('after switch', JSON.stringify(afterSwitch));
  if (!afterSwitch.label.includes('語句流')) {
    throw new Error(`切換後 select 標籤沒有更新：${afterSwitch.label}`);
  }

  // fallback：沒有 sidePanel API 的瀏覽器，popup 會開 sidepanel.html#tab=ID。
  // 這裡直接開一個帶 hash 的分頁，確認它即使自己是前景分頁，也能操作 popup
  // 指定的那一個頁面（tabs.query currentWindow 會先看到自己）。
  const fallbackTabId = await sidebar.eval(`(async () => {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const target = tabs.find((item) => typeof item.url === 'string' && item.url.startsWith('http'));
    const created = await chrome.tabs.create({
      url: chrome.runtime.getURL('/sidepanel.html#tab=' + target.id),
      active: true,
    });
    return created.id;
  })()`);
  log('fallback tab', fallbackTabId);
  const fallbackTarget = await waitFor(
    async () =>
      (await cdpFetch(CDP_PORT, '/json/list')).find((item) => (item.url ?? '').includes('sidepanel.html#tab=')) ??
      null,
    { timeout: 20000, what: 'fallback sidepanel 分頁' },
  );
  const fallbackPanel = new CDP(fallbackTarget.webSocketDebuggerUrl);
  await fallbackPanel.ready;
  await fallbackPanel.send('Runtime.enable');
  await waitFor(
    async () => fallbackPanel.eval(`document.querySelector('#conn')?.textContent?.includes('已連線')`),
    { timeout: 20000, what: 'fallback 分頁連上指定頁面' },
  );
  const fallbackState = await fallbackPanel.eval(`(() => ({
    schema: document.querySelector('#schema')?.value,
    conn: document.querySelector('#conn')?.textContent,
  }))()`);
  log('fallback state', JSON.stringify(fallbackState));
  if (fallbackState.schema !== 'luna_pinyin_fluency') {
    throw new Error('fallback 分頁沒有沿用目前方案：' + JSON.stringify(fallbackState));
  }

  log('ASSIST SIDEBAR E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
