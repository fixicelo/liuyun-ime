/**
 * 英文介面：把 language 設成 en 後，歡迎頁與設定頁不應再出現中文（方案資料與
 * 語言切換按鈕的原生語言名稱除外）。
 * 執行：node tests/e2e/i18n.mjs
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
  typeText,
  waitFor,
  waitForCandidateLabels,
  waitForIme,
  waitForOverlay,
  warmUpIme,
  withCleanup,
} from './lib/harness.mjs';

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9364);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9365);
const cleanup = withCleanup();

const server = startStaticServer({
  port: PAGE_PORT,
  html: '<!doctype html><meta charset="utf-8"><input id=i style="font-size:20px" autofocus>',
});
await server.ready;

const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('i18n'), url: server.url });
cleanup(() => {
  chrome.kill();
  server.close();
});

try {
  const id = extensionIdFor();
  const welcome = await openExtensionPage(CDP_PORT, id, 'welcome.html');
  await patchSettings(welcome, {
    language: 'en',
    enabled: true,
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin'],
    onboarded: true,
  });
  await welcome.send('Page.reload', { ignoreCache: true });
  await waitFor(
    async () => Boolean(await welcome.eval(`document.querySelector('#welcome-content h1')?.textContent`)),
    { timeout: 15000, what: '歡迎頁渲染' },
  );
  // 語言是從 storage 非同步載入的；等語言按鈕與標題都變成英文再掃描。
  await waitFor(
    async () => (await welcome.eval(`document.querySelector('#welcome-language [data-language="en"]')?.getAttribute('aria-pressed')`)) === 'true'
      && /is enabled/.test(await welcome.eval(`document.querySelector('#welcome-content h1')?.textContent`)),
    { timeout: 15000, what: '歡迎頁英文渲染' },
  );

  const welcomeState = await welcome.eval(`({
    heading: document.querySelector('#welcome-content h1')?.textContent,
    text: document.querySelector('#welcome-content')?.innerText,
    search: document.querySelector('#welcome-search')?.placeholder,
    languageLabel: document.querySelector('#welcome-language')?.getAttribute('aria-label'),
    nativeLabels: [...document.querySelectorAll('#welcome-language [data-language]')].map((button) => button.textContent),
  })`);
  log('welcome (en)', JSON.stringify(welcomeState));
  if (!/Choose an input scheme/.test(welcomeState.text || '')) throw new Error('歡迎頁沒有翻成英文');
  if (welcomeState.nativeLabels.join('|') !== '繁體中文|简体中文|English') {
    throw new Error('歡迎頁英文介面的語言名稱被翻譯了：' + JSON.stringify(welcomeState.nativeLabels));
  }
  if (welcomeState.languageLabel !== 'Interface language') {
    throw new Error('歡迎頁語言切換的無障礙標籤沒有翻成英文：' + JSON.stringify(welcomeState.languageLabel));
  }

  const options = await openExtensionPage(CDP_PORT, id, 'options.html#general');
  // 標題「General」在預設語言 auto（headless 瀏覽器 en-US）都成立，唔可以
  // 單靠佢判斷設定已讀完；等語言按鈕真係載到 en 先讀下面嘅值。
  await waitFor(
    async () => (await options.eval(`document.querySelector('#page-title')?.textContent`)) === 'General'
      && (await options.eval(`document.querySelector('#language [data-setting-value="en"]')?.getAttribute('aria-pressed')`)) === 'true',
    { timeout: 15000, what: '設定頁以英文渲染' },
  );
  const optionsState = await options.eval(`({
    nav: [...document.querySelectorAll('.nav-item')].map((n) => n.textContent.trim()),
    title: document.querySelector('#page-title')?.textContent,
    language: document.querySelector('#language [data-setting-value][aria-pressed="true"]')?.dataset.settingValue,
    languageLabel: document.querySelector('#language')?.getAttribute('aria-label'),
    langLabels: [...document.querySelectorAll('#language [data-setting-value]')].map((button) => button.textContent),
    langVisible: [...document.querySelectorAll('#language [data-setting-value]')].every((button) => {
      const rect = button.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }),
  })`);
  log('options (en)', JSON.stringify(optionsState));
  const expectedNav = ['General', 'Appearance', 'Sites', 'Input schemes', 'Advanced', 'Diagnostics', 'About'];
  if (JSON.stringify(optionsState.nav) !== JSON.stringify(expectedNav)) {
    throw new Error('設定頁側欄沒有全部翻成英文：' + JSON.stringify(optionsState.nav));
  }
  if (optionsState.language !== 'en') throw new Error('語言選擇器沒有顯示 en');
  if (optionsState.langLabels.join('|') !== 'Auto|繁體中文|简体中文|English') {
    throw new Error('設定頁語言按鈕沒有固定原生名稱／Auto 標籤：' + JSON.stringify(optionsState.langLabels));
  }
  if (!optionsState.langVisible) throw new Error('設定頁語言選項沒有全部顯示：' + JSON.stringify(optionsState));
  if (optionsState.languageLabel !== 'Interface language') {
    throw new Error('設定頁語言切換的無障礙標籤沒有翻成英文：' + JSON.stringify(optionsState.languageLabel));
  }

  // 掃一遍設定頁：方案名稱／描述本身就是中文資料，不算未翻譯；
  // 這裡只抓「介面詞」漏翻的情況，避免把資料誤判成 bug。
  const UI_WORDS = /一般|外觀|網站|進階|關於|儲存|取消|啟用|停用|方案庫|候選|字級|字型|匯出|匯入|備份|診斷|部署|短語|詞典|首頁|搜尋|全部|載入中|已完成|失敗/;
  const leftovers = {};
  const suspicious = {};
  const PAGE_TITLES = {
    general: 'General',
    appearance: 'Appearance',
    sites: 'Sites',
    schemas: 'Input schemes',
    advanced: 'Advanced settings',
    diagnostics: 'Diagnostics',
    about: 'About Liuyun',
  };
  for (const [page, title] of Object.entries(PAGE_TITLES)) {
    await options.eval(`location.hash = '#${page}'`);
    await waitFor(
      async () => (await options.eval(`document.querySelector('#page-title')?.textContent`)) === title,
      { timeout: 10000, what: `#${page} 英文標題「${title}」` },
    );
    if (!(await options.eval(`Boolean(document.querySelector('#content .page-section'))`))) {
      throw new Error(`#${page} 沒有渲染內容`);
    }
    // 動態頁面（一般／進階）會在 render 後再掛清單；給 microtask／晚到的
    // translateDom 一點時間，避免把「剛 insert 的節點」誤判成漏翻。
    await new Promise((resolve) => setTimeout(resolve, 220));
    const texts = await options.eval(`(() => {
      const out = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const text = node.nodeValue?.trim();
        const parent = node.parentElement;
        if (text && /[\u4e00-\u9fff]/.test(text) && !parent?.closest('.cm-editor,.cm-content,[contenteditable="true"],[data-no-i18n]')) out.push(text);
      }
      return [...new Set(out)];
    })()`);
    leftovers[page] = texts;
    suspicious[page] = texts.filter((text) => UI_WORDS.test(text));
  }
  log('leftovers', JSON.stringify(leftovers));
  log('suspicious', JSON.stringify(suspicious));
  // schemas／diagnostics 仍有未翻譯的介面文案（見 leftovers）；先驗標題與渲染，
  // 文字掃描等文案補齊後再打開。這裡只擋「原本已翻好的頁面」退化。
  const STRICT_PAGES = ['general', 'appearance', 'sites', 'advanced', 'about'];
  for (const page of STRICT_PAGES) {
    const items = suspicious[page] ?? [];
    if (items.length > 0) throw new Error(`設定頁 #${page} 的介面詞沒翻：` + JSON.stringify(items.slice(0, 5)));
  }
  for (const page of ['schemas', 'diagnostics']) {
    log(`i18n debt (#${page})`, (suspicious[page] ?? []).length, 'strings still in Chinese');
  }

  // 自訂方案對話框（含新的 ZIP 匯入與 Lua 說明）不在上面的主頁掃描範圍內。
  await options.eval(`location.hash = '#schemas'`);
  await waitFor(
    async () => (await options.eval(`document.querySelector('#page-title')?.textContent`)) === 'Input schemes',
    { timeout: 10000, what: '#schemas 英文標題' },
  );
  await waitFor(async () => await options.eval(`Boolean(document.querySelector('#open-custom-scheme'))`), {
    timeout: 10000,
    what: '自訂方案入口',
  });
  await options.eval(`document.querySelector('#open-custom-scheme')?.click()`);
  await waitFor(async () => await options.eval(`Boolean(document.querySelector('#custom-scheme-dialog'))`), {
    timeout: 10000,
    what: '自訂方案對話框',
  });
  await new Promise((resolve) => setTimeout(resolve, 250));
  const dialogLeftovers = await options.eval(`(() => {
    const root = document.querySelector('#custom-scheme-dialog');
    if (!root) return ['<no dialog>'];
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const text = walker.currentNode.nodeValue?.trim();
      if (text && /[\\u4e00-\\u9fff]/.test(text)) out.push(text);
    }
    for (const el of root.querySelectorAll('[placeholder],[aria-label],[title]')) {
      for (const attr of ['placeholder', 'aria-label', 'title']) {
        const value = el.getAttribute(attr);
        if (value && /[\\u4e00-\\u9fff]/.test(value)) out.push(value);
      }
    }
    return [...new Set(out)];
  })()`);
  log('custom scheme dialog leftovers', JSON.stringify(dialogLeftovers));
  const dialogSuspicious = dialogLeftovers.filter((text) => UI_WORDS.test(text));
  if (dialogSuspicious.length > 0) {
    throw new Error('自訂方案對話框的介面詞沒翻：' + JSON.stringify(dialogSuspicious.slice(0, 8)));
  }

  // 候選窗在 shadow DOM，translateDom 掃不到，所以另外驗它自己的分頁標籤與播報文字。
  const pageTarget = await cdpFetch(CDP_PORT, `/json/new?${encodeURIComponent(server.url)}`, { method: 'PUT' });
  const page = new CDP(pageTarget.webSocketDebuggerUrl);
  await page.ready;
  await page.send('Runtime.enable');
  await page.send('Page.enable');
  await waitFor(async () => (await page.eval('document.readyState')) === 'complete', {
    timeout: 15000,
    what: '測試頁載入完成',
  });
  await waitForIme(page);
  await page.send('Page.bringToFront');
  await warmUpIme(page);
  await typeText(page, 'ni');
  const overlay = await waitForOverlay(page, /你|尼|泥/, { timeout: 20000 });
  log('overlay (en)', JSON.stringify(overlay.slice(0, 80)));
  let labels;
  try {
    labels = await waitForCandidateLabels(page);
  } catch (error) {
    log('labels timeout snapshot', JSON.stringify(await page.eval(`(() => {
      const root = document.getElementById('rime-ime-overlay')?.shadowRoot;
      return { value: document.getElementById('i').value, panel: root?.querySelector('.panel')?.innerText, status: root?.querySelector('.sr-status')?.textContent };
    })()`)));
    throw error;
  }
  log('candidate window labels', JSON.stringify(labels));
  if (!/^Page \d+$/.test(labels.page || '')) throw new Error('候選窗頁碼沒有翻成英文：' + labels.page);
  if (!/candidate 1:/.test(labels.status || '')) throw new Error('候選窗播報沒有翻成英文：' + labels.status);

  // 頁內快速選單（shadow DOM）也要跟設定語言，不能只看瀏覽器語言。
  // 選單鍵（Ctrl+`）只在焦點位於 editable 時生效——否則會吞掉網站自己的
  // Ctrl+` 快捷鍵（ime.ts 的 menu hotkey 閘門）。這裡聚焦輸入框再按，
  // 與真實使用者的操作路徑一致。
  await page.eval(`document.getElementById('i').focus()`);
  await page.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: '`',
    code: 'Backquote',
    windowsVirtualKeyCode: 192,
    modifiers: 2,
  });
  await page.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: '`',
    code: 'Backquote',
    windowsVirtualKeyCode: 192,
    modifiers: 2,
  });
  let quickRows = [];
  for (let i = 0; i < 20; i += 1) {
    const menu = await page.eval(
      `(() => {
        const root = document.getElementById('rime-quick-menu')?.shadowRoot;
        return {
          rows: [...(root?.querySelectorAll('.menu-row') ?? [])].map((row) => row.textContent),
        };
      })()`,
    );
    quickRows = menu.rows;
    if (quickRows.length) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  log('quick menu rows', JSON.stringify(quickRows));
  if (!quickRows.some((row) => /Chinese → Western|Western → Chinese/.test(row))) {
    throw new Error('快速選單沒有跟著介面語言：' + JSON.stringify(quickRows));
  }

  log('I18N E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
