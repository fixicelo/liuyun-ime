/**
 * 歡迎頁：首次安裝的線性引導（settings 視覺系統）。
 *
 * 安裝後朙月拼音預設已啟用，第一屏說明「現在就能打字」並可搜尋／選方案，
 * 主要 CTA 是「下一步」→「候選窗外觀（可選）」→ 獨立的 popup 步驟教學頁
 * → 才真正開始打字或安裝。方案清單仍要能搜尋、安裝、下載、預覽，並且「常用」
 * chips 是可加可減的多選，不會點一個就把其他選掉。
 * 執行：node tests/e2e/welcome.mjs（會下載 scj 方案，需要網路）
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

const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9344);
const cleanup = withCleanup();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('welcome'), url: 'about:blank' });
cleanup(() => chrome.kill());

const waitForFirstScreen = (page) =>
  page.eval(`new Promise((resolve) => {
    if (document.querySelector('.schema-row')) return resolve(true);
    const observer = new MutationObserver(() => {
      if (document.querySelector('.schema-row')) { observer.disconnect(); resolve(true); }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    setTimeout(() => { observer.disconnect(); resolve(false); }, 15000);
  })`);

const waitFor = async (page, selector, what) => {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (await page.eval(`!!document.querySelector(${JSON.stringify(selector)})`)) return;
    await sleep(100);
  }
  throw new Error(`等待 ${what} 逾時（${selector}）`);
};

const goToStyle = async (page) => {
  await page.eval(`document.querySelector('[data-wizard-next]')?.click()`);
  await waitFor(page, '#welcome-style-title', '候選窗外觀頁');
};

const goToGuide = async (page) => {
  await goToStyle(page);
  await page.eval(`document.querySelector('#welcome-next')?.click()`);
  await waitFor(page, '#welcome-tour', 'popup 教學頁');
};

const reloadWelcome = async (page, patch) => {
  await patchSettings(page, patch);
  await page.eval('window.__welcomeBeforeReload = true');
  await page.send('Page.reload', { ignoreCache: true });
  // Page.reload 的回覆不代表舊文件已經換掉；若這時 eval，會讀到重新載入前
  // 的舊 DOM（用上一輪的語言／主題），所以先等新文件真的出現。
  let reloaded = false;
  for (let attempt = 0; attempt < 50 && !reloaded; attempt += 1) {
    await sleep(attempt === 0 ? 400 : 200);
    try {
      reloaded = await page.eval('window.__welcomeBeforeReload !== true', 5000);
    } catch {
      reloaded = false; // 舊 context 被換掉了，下一輪讀新文件
    }
  }
  if (!reloaded) throw new Error('歡迎頁重新載入後沒有換到新文件');
  await waitForFirstScreen(page);
};

try {
  // 這個 profile 是全新安裝，onInstalled 會自動把歡迎頁開在前景；直接用
  // 那個分頁，不要再用 /json/new 另開第二個 welcome。否則自動分頁會搶走
  // 前景，測試用的分頁被 Chrome 節流 setTimeout 到約 1 秒，歡迎頁 160ms 的
  // 設定 debounce 會慢過下面 500ms 的等待，誤報「沒有寫入」。
  let welcome;
  try {
    const target = await waitForPageTarget(
      CDP_PORT,
      `chrome-extension://${extensionIdFor()}/welcome.html`,
      30000,
    );
    welcome = new CDP(target.webSocketDebuggerUrl);
    await welcome.ready;
    await welcome.send('Runtime.enable');
    await welcome.send('Page.enable');
  } catch (error) {
    log('welcome 沒有自動出現，改為手動開啟：', String(error.message || error));
    welcome = await openExtensionPage(CDP_PORT, extensionIdFor(), 'welcome.html');
  }
  await welcome.send('Page.bringToFront');

  // 全新安裝（settings.language 還是 auto）即使瀏覽器是英文，引導頁也要
  // 預設顯示繁體中文；等到首屏渲染完成再驗，才抓得到非同步載入後的語言。
  await waitForFirstScreen(welcome);
  const fresh = await welcome.eval(`({
    browser: navigator.language,
    lang: document.documentElement.lang,
    value: document.querySelector('#welcome-language [data-language][aria-pressed="true"]')?.dataset.language,
    heading: document.querySelector('#welcome-content h1')?.textContent,
  })`);
  log('fresh install language', JSON.stringify(fresh));
  if (fresh.lang !== 'zh-Hant' || fresh.value !== 'zh-Hant' || !/已啟用/.test(fresh.heading || '')) {
    throw new Error('全新安裝引導頁沒有預設繁體中文：' + JSON.stringify(fresh));
  }

  // 明確指定 light，先驗 light 的視覺 token。
  await reloadWelcome(welcome, { language: 'zh-Hant', theme: 'light' });

  const counts = await welcome.eval(`({
    rows: document.querySelectorAll('.schema-row').length,
    series: document.querySelectorAll('.series').length,
    cards: document.querySelectorAll('.card').length,
    heading: document.querySelector('#welcome-content h1')?.textContent,
    schemes: document.querySelector('#welcome-schemes-title')?.textContent,
    next: document.querySelector('#welcome-next-hero')?.textContent,
    nextDisabled: document.querySelector('#welcome-next-hero')?.disabled,
    choose: document.querySelector('#welcome-choose')?.textContent,
    appearance: [...document.querySelectorAll('[data-appearance]')].length,
    tourOnHome: !!document.querySelector('#welcome-tour'),
    startOnHome: !!document.querySelector('#welcome-start'),
    facts: document.querySelector('.ready-facts')?.textContent || '',
    factItems: document.querySelectorAll('.ready-facts li').length,
    shortcutLabel: document.querySelector('.shortcut-keys')?.getAttribute('aria-label') || '',
    shortcutKeyCount: document.querySelectorAll('.shortcut-keys kbd').length,
    numberedFacts: document.querySelectorAll('.ready-fact-mark').length,
    quickHint: document.querySelector('.quick-hint')?.textContent,
    quickLabel: document.querySelector('.quick-picks')?.getAttribute('aria-label'),
    search: document.querySelector('#welcome-search')?.placeholder,
    steps: !!document.querySelector('.steps, .titlebar, .window'),
    langControl: document.querySelector('#welcome-language')?.tagName,
    langOptions: [...document.querySelectorAll('#welcome-language [data-language]')].map((button) => button.dataset.language),
    langLabels: [...document.querySelectorAll('#welcome-language [data-language]')].map((button) => button.textContent),
    langVisible: [...document.querySelectorAll('#welcome-language [data-language]')].every((button) => {
      const rect = button.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    }),
    langValue: document.querySelector('#welcome-language [data-language][aria-pressed="true"]')?.dataset.language,
    langNode: !!document.querySelector('.page-header #welcome-language'),
    closeButton: document.querySelector('#welcome-later')?.textContent,
    body: document.querySelector('#welcome-content')?.innerText || '',
    bg: getComputedStyle(document.body).backgroundColor,
    cardBg: getComputedStyle(document.querySelector('.card')).backgroundColor,
    pageWidth: Math.round(document.querySelector('.page').getBoundingClientRect().width),
  })`);
  log('counts', JSON.stringify(counts));
  if (counts.rows !== 35 || counts.series !== 18) throw new Error('方案／方案包數量不對：' + JSON.stringify(counts));
  // 第一屏是「已啟用、可以直接打字」，不是「必須先選方案」。
  if (!/已啟用/.test(counts.heading || '')) throw new Error('第一屏沒有顯示已啟用：' + counts.heading);
  if (counts.schemes !== '換輸入方案') throw new Error('方案清單標題不對：' + counts.schemes);
  if (counts.next !== '下一步') throw new Error('第一屏主要 CTA 不是下一步：' + counts.next);
  if (counts.nextDisabled) throw new Error('第一屏的下一步按鈕不該被停用');
  if (counts.choose !== '換輸入方案') throw new Error('第二個入口不是換輸入方案：' + counts.choose);
  if (counts.appearance || counts.startOnHome) throw new Error('外觀入口／開始打字不應再直接掛在首屏：' + JSON.stringify(counts));
  if (counts.tourOnHome) throw new Error('popup 教學應是獨立一頁，不應堆在首屏');
  if (counts.cards < 2) throw new Error('歡迎頁不是 settings 的白卡版面：' + counts.cards);
  // 系統輸入法的提醒必須寫在第一屏，但不再是 1／2 編號的 facts。
  if (!/(ABC|英文（美國）)/.test(counts.facts) || !/系統輸入法/.test(counts.facts)) {
    throw new Error('第一屏沒有提醒切換系統輸入法：' + counts.facts);
  }
  // 快捷鍵一定要是瀏覽器實際指派的（commands.getAll()），不是 manifest 的
  // suggested_key；沒有指派時就整句不出現，也不顯示假的 Ctrl+Shift+Space。
  const toggleShortcut = await welcome.eval(`chrome.commands.getAll()
    .then((commands) => commands.find((command) => command.name === 'toggle-rime')?.shortcut ?? '')`);
  log('toggle shortcut', JSON.stringify(toggleShortcut));
  const expectedFacts = toggleShortcut ? 3 : 2;
  if (counts.factItems !== expectedFacts || counts.numberedFacts > 0) {
    throw new Error('第一屏的 facts 數量不對：' + JSON.stringify({ toggleShortcut, counts }));
  }
  if (toggleShortcut) {
    // Chrome 在 macOS 回傳的是「⇧⌘Space」（修飾鍵符號黏在一起），其他平台是
    // 「Ctrl+Shift+Space」。鍵帽數要跟這個格式對得上。
    const expectedKeyCount = toggleShortcut.includes('+')
      ? toggleShortcut.split('+').length
      : [...toggleShortcut].filter((char) => '⌃⌥⇧⌘'.includes(char)).length + 1;
    if (counts.shortcutLabel !== toggleShortcut || counts.shortcutKeyCount !== expectedKeyCount) {
      throw new Error('快捷鍵不是瀏覽器實際指派的：' + JSON.stringify({ toggleShortcut, counts }));
    }
  } else if (counts.shortcutLabel) {
    throw new Error('瀏覽器沒有指派快捷鍵，頁面不應顯示快捷鍵：' + counts.shortcutLabel);
  }
  // 第一屏要用一條 fact 指向工具列控制面板，介紹 popup 的實用設定
  // （中／英、方案、字形、標點、字寬）。
  if (!/工具列/.test(counts.facts) || !/控制面板/.test(counts.facts)) {
    throw new Error('第一屏沒有介紹工具列控制面板：' + counts.facts);
  }
  for (const word of ['中／英', '輸入方案', '字形', '標點', '字寬']) {
    if (!counts.facts.includes(word)) throw new Error('控制面板內容沒有提到 ' + word + '：' + counts.facts);
  }
  // 線性引導：首屏「下一步」先到候選窗外觀（可選），再到獨立的 popup 教學頁。
  await goToStyle(welcome);
  const appearanceStep = await welcome.eval(`({
    heading: document.querySelector('#welcome-style-title')?.textContent,
    subtitle: document.querySelector('.card-head p')?.textContent,
    back: document.querySelector('#welcome-back')?.textContent,
    next: document.querySelector('#welcome-next')?.textContent,
    tour: !!document.querySelector('#welcome-tour'),
  })`);
  log('appearance step', JSON.stringify(appearanceStep));
  if (!/候選窗外觀（可選）/.test(appearanceStep.heading || '')) {
    throw new Error('首屏下一步沒有到候選窗外觀（可選）：' + JSON.stringify(appearanceStep));
  }
  if (!/不影響打字/.test(appearanceStep.subtitle || '')) {
    throw new Error('候選窗外觀頁沒有標明可選：' + appearanceStep.subtitle);
  }
  if (appearanceStep.back !== '返回' || appearanceStep.next !== '下一步' || appearanceStep.tour) {
    throw new Error('候選窗外觀頁的頁尾按鈕不對：' + JSON.stringify(appearanceStep));
  }
  await welcome.eval(`document.querySelector('#welcome-next')?.click()`);
  await waitFor(welcome, '#welcome-tour', 'popup 教學頁');
  const guideStep = await welcome.eval(`({
    heading: document.querySelector('#welcome-tour-title')?.textContent,
    back: document.querySelector('#welcome-back')?.textContent,
    finish: document.querySelector('#welcome-finish')?.textContent,
  })`);
  log('popup guide step', JSON.stringify(guideStep));
  if (!/控制面板/.test(guideStep.heading || '')) throw new Error('popup 教學頁標題不對：' + JSON.stringify(guideStep));
  if (guideStep.back !== '返回' || guideStep.finish !== '開始打字') {
    throw new Error('popup 教學頁的頁尾按鈕不對：' + JSON.stringify(guideStep));
  }
  // 工具列導覽：三步圖解（拼圖圖示 → 圖釘 → 流雲圖示）＋ 真的控制面板
  // （createControlPanel 的 DOM，不是另外畫的假圖）；預覽 inert，不可操作。
  const tour = await welcome.eval(`(() => {
    const host = document.querySelector('#welcome-panel-preview');
    const button = host?.querySelector('button');
    let focusable = false;
    if (button) {
      button.focus({ preventScroll: true });
      focusable = host.contains(document.activeElement);
      document.activeElement?.blur();
    }
    return {
      exists: !!document.querySelector('#welcome-tour'),
      title: document.querySelector('#welcome-tour h2')?.textContent || '',
      steps: [...document.querySelectorAll('.tour-steps li')].map((li) => li.textContent || ''),
      more: document.querySelector('.tour-more')?.textContent || '',
      cues: document.querySelectorAll('#welcome-tour .tour-cue').length,
      panel: !!document.querySelector('#welcome-panel-preview .cp-panel'),
      panelText: document.querySelector('#welcome-panel-preview .cp-panel')?.innerText || '',
      panelInert: host?.hasAttribute('inert'),
      panelFocusable: focusable,
      panelWidth: Math.round(host?.getBoundingClientRect().width || 0),
      tourIndex: [...document.querySelectorAll('#welcome-content .card')].findIndex((card) => card.id === 'welcome-tour'),
      pickerIndex: [...document.querySelectorAll('#welcome-content .card')].findIndex((card) => card.querySelector('#welcome-schemes-title')),
      overflow: document.documentElement.scrollWidth - innerWidth,
    };
  })()`);
  log('toolbar tour', JSON.stringify(tour));
  if (!tour.exists || !/控制面板/.test(tour.title)) throw new Error('找不到工具列控制面板導覽：' + JSON.stringify(tour));
  if (tour.steps.length !== 3 || tour.cues !== 3) throw new Error('工具列導覽不是三步（缺圖解）：' + JSON.stringify(tour));
  if (!/拼圖/.test(tour.steps[0]) || !/圖釘/.test(tour.steps[1]) || !/流雲圖示/.test(tour.steps[2])) {
    throw new Error('工具列導覽的三步文案不對：' + JSON.stringify(tour.steps));
  }
  if (!/更多設定/.test(tour.more) || !/網站規則/.test(tour.more)) {
    throw new Error('工具列導覽缺少「更多設定」補充：' + tour.more);
  }
  if (!tour.panel) throw new Error('工具列導覽沒有真的控制面板預覽');
  for (const word of ['中／英模式', '輸入方案', '字形', '標點', '字寬']) {
    if (!tour.panelText.includes(word)) throw new Error('控制面板預覽缺少 ' + word + '：' + tour.panelText.slice(0, 300));
  }
  if (!tour.panelInert || tour.panelFocusable) throw new Error('控制面板預覽應該不可操作（inert）：' + JSON.stringify(tour));
  if (tour.panelWidth < 300 || tour.panelWidth > 360) throw new Error('控制面板預覽寬度不像真的 popup：' + tour.panelWidth);
  if (!(tour.tourIndex >= 0) || tour.pickerIndex !== -1) throw new Error('popup 教學應是獨立一頁，不應與方案清單同頁：' + JSON.stringify(tour));
  if (tour.overflow > 1) throw new Error('工具列導覽把頁面撐出橫向捲軸：' + tour.overflow);
  // 作者其他擴充功能的 icon 就種在模擬工具列上：兩個 icon 都在，Chrome 環境指去 Chrome Web Store。
  const readSiblings = () => welcome.eval(`[...document.querySelectorAll('.tour-bar .tour-sibling')].map((link) => ({
    href: link.href,
    label: link.getAttribute('aria-label') || '',
    target: link.target,
    rel: link.rel,
    icon: link.querySelector('img')?.getAttribute('src') || '',
    iconLoaded: (link.querySelector('img')?.naturalWidth || 0) > 0,
  }))`);
  const siblings = await readSiblings();
  log('sibling icons', JSON.stringify(siblings));
  if (siblings.length !== 2) throw new Error('工具列上缺少姊妹擴充功能的 icon 連結：' + JSON.stringify(siblings));
  if (!siblings.every((link) => link.iconLoaded && link.icon.startsWith('chrome-extension://'))) {
    throw new Error('工具列上的姊妹擴充功能 icon 未載入：' + JSON.stringify(siblings));
  }
  if (!siblings.every((link) => link.href.startsWith('https://chromewebstore.google.com/') && link.href.includes('utm_source=rime-browser'))) {
    throw new Error('Chrome 的姊妹擴充功能 icon 沒有指去 Chrome Web Store：' + JSON.stringify(siblings));
  }
  if (!siblings.every((link) => link.target === '_blank' && /noopener/.test(link.rel))) {
    throw new Error('姊妹擴充功能 icon 要在新分頁開並帶 noopener：' + JSON.stringify(siblings));
  }
  if (!siblings.some((link) => /繁簡易搜/.test(link.label)) || !siblings.some((link) => /拼音標註/.test(link.label))) {
    throw new Error('工具列上的姊妹擴充功能 icon 缺了無障礙名稱：' + JSON.stringify(siblings));
  }
  // 導覽卡底部的「作者的其他擴充功能」promo 卡仍然要保留（工具列 icon 是額外加上）。
  const readPromo = () => welcome.eval(`[...document.querySelectorAll('#welcome-tour .tour-promo-link')].map((link) => ({
    href: link.href,
    text: link.innerText,
    target: link.target,
    rel: link.rel,
    icon: link.querySelector('img')?.getAttribute('src') || '',
    iconLoaded: (link.querySelector('img')?.naturalWidth || 0) > 0,
  }))`);
  const promo = await readPromo();
  log('sibling promo', JSON.stringify(promo));
  if (promo.length !== 2) throw new Error('導覽卡缺少「作者的其他擴充功能」promo 卡：' + JSON.stringify(promo));
  if (!promo.every((link) => link.iconLoaded && link.icon.startsWith('chrome-extension://'))) {
    throw new Error('promo 卡 icon 未載入：' + JSON.stringify(promo));
  }
  if (!promo.every((link) => link.href.startsWith('https://chromewebstore.google.com/') && link.href.includes('utm_source=rime-browser'))) {
    throw new Error('Chrome 的 promo 卡沒有指去 Chrome Web Store：' + JSON.stringify(promo));
  }
  if (!promo.every((link) => link.target === '_blank' && /noopener/.test(link.rel))) {
    throw new Error('promo 卡連結要在新分頁開並帶 noopener：' + JSON.stringify(promo));
  }
  if (!promo.some((link) => /繁簡易搜/.test(link.text)) || !promo.some((link) => /拼音標註/.test(link.text))) {
    throw new Error('promo 卡缺少其中一個擴充功能：' + JSON.stringify(promo));
  }
  // 同一個 welcome 頁在 Edge／Firefox 要換成對應的商店（用 UA override 模擬）。
  const uaBefore = await welcome.eval(`navigator.userAgent`);
  for (const [label, userAgent, host] of [
    ['Edge', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0', 'microsoftedge.microsoft.com'],
    ['Firefox', 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 'addons.mozilla.org'],
  ]) {
    await welcome.send('Emulation.setUserAgentOverride', { userAgent });
    await reloadWelcome(welcome, {});
    await goToGuide(welcome);
    const links = await readSiblings();
    log(`${label} sibling icons`, JSON.stringify(links.map((link) => link.href)));
    if (!links.every((link) => link.href.startsWith(`https://${host}/`))) {
      throw new Error(`${label} 的姊妹擴充功能 icon 沒有指去 ${host}：` + JSON.stringify(links));
    }
    const promos = await readPromo();
    if (!promos.every((link) => link.href.startsWith(`https://${host}/`))) {
      throw new Error(`${label} 的 promo 卡沒有指去 ${host}：` + JSON.stringify(promos));
    }
  }
  await welcome.send('Emulation.setUserAgentOverride', { userAgent: uaBefore });
  await reloadWelcome(welcome, {});
  // 不再有桌面安裝器的 window frame／titlebar／steps。
  if (counts.steps) throw new Error('歡迎頁仍有安裝器外觀（steps／titlebar／window）');
  // 右上角是三個同時可見的語言按鈕（不是下拉），名稱固定用該語言自己的寫法，預設繁中。
  if (counts.langControl === 'SELECT' || counts.langOptions.join(',') !== 'zh-Hant,zh-Hans,en') {
    throw new Error('語言切換不是三個按鈕：' + JSON.stringify(counts.langOptions));
  }
  if (counts.langLabels.join('|') !== '繁體中文|简体中文|English') {
    throw new Error('語言按鈕沒有各自使用原生名稱：' + JSON.stringify(counts.langLabels));
  }
  if (!counts.langVisible) throw new Error('語言選項沒有全部顯示：' + JSON.stringify(counts));
  if (counts.langValue !== 'zh-Hant' || !counts.langNode) throw new Error('語言切換沒有預設繁中：' + JSON.stringify(counts));
  if (counts.closeButton !== '關閉') throw new Error('右上角沒有關閉按鈕：' + counts.closeButton);
  // 淺灰底 + 白卡，和 options 同一套 token。
  if (counts.bg !== 'rgb(242, 245, 249)') throw new Error('頁面背景不是 #f2f5f9：' + counts.bg);
  if (counts.cardBg !== 'rgb(255, 255, 255)') throw new Error('卡片不是白底：' + counts.cardBg);
  if (counts.pageWidth > 1000) throw new Error('版面超過 1000px：' + counts.pageWidth);
  // 「常用」要明示可多選。
  if (!/可多選/.test(counts.quickHint || '') || !/多選/.test(counts.quickLabel || '')) {
    throw new Error('常用 chips 沒有可多選提示：' + JSON.stringify(counts));
  }

  // 深色：依 settings.theme 套 data-theme，文字與背景都要可讀。
  await reloadWelcome(welcome, { theme: 'dark' });
  const dark = await welcome.eval(`({
    theme: document.documentElement.dataset.theme,
    bg: getComputedStyle(document.body).backgroundColor,
    cardBg: getComputedStyle(document.querySelector('.card')).backgroundColor,
    fg: getComputedStyle(document.body).color,
  })`);
  log('dark theme', JSON.stringify(dark));
  if (dark.theme !== 'dark') throw new Error('settings.theme=dark 沒有套用 data-theme：' + JSON.stringify(dark));
  if (dark.bg === 'rgb(242, 245, 249)' || dark.cardBg === 'rgb(255, 255, 255)') {
    throw new Error('深色模式仍是淺色背景：' + JSON.stringify(dark));
  }
  await reloadWelcome(welcome, { theme: 'light' });
  const light = await welcome.eval(`document.documentElement.dataset.theme`);
  if (light !== 'light') throw new Error('settings.theme=light 沒有套用 data-theme：' + light);

  // 右上角語言切換：click → 立即重繪 + 寫入 settings，不用重載。
  const toEnglish = await welcome.eval(`(async () => {
    document.querySelector('#welcome-language [data-language="en"]').click();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const stored = (await chrome.storage.local.get('settings')).settings;
    return {
      lang: document.documentElement.lang,
      value: document.querySelector('#welcome-language [data-language][aria-pressed="true"]')?.dataset.language,
      labels: [...document.querySelectorAll('#welcome-language [data-language]')].map((button) => button.textContent),
      title: document.querySelector('#welcome-schemes-title')?.textContent,
      next: document.querySelector('#welcome-next-hero')?.textContent,
      nextFoot: document.querySelector('#welcome-next')?.textContent,
      stored: stored.language,
      brand: document.querySelector('.brand-copy strong')?.textContent,
      brandSmall: document.querySelector('.brand-copy small')?.textContent,
      firstScheme: document.querySelector('.schema-name')?.textContent,
      detailTitle: document.querySelector('.detail h2')?.textContent,
      detailCopy: document.querySelector('.detail p')?.textContent,
      quickLabels: [...document.querySelectorAll('[data-quick-pack] strong')].map((node) => node.textContent),
      search: document.querySelector('#welcome-search')?.placeholder,
      facts: document.querySelector('.ready-facts')?.textContent || '',
      shortcutLabel: document.querySelector('.shortcut-keys')?.getAttribute('aria-label') || '',
    };
  })()`);
  log('language -> en', JSON.stringify(toEnglish));
  if (toEnglish.lang !== 'en' || toEnglish.value !== 'en' || toEnglish.stored !== 'en') {
    throw new Error('語言選單切到 English 沒有生效／寫入：' + JSON.stringify(toEnglish));
  }
  if (toEnglish.labels.join('|') !== '繁體中文|简体中文|English') {
    throw new Error('英文介面把語言按鈕名稱翻成英文了：' + JSON.stringify(toEnglish.labels));
  }
  if (!/Choose an input scheme/.test(toEnglish.title || '') || toEnglish.next !== 'Next' || toEnglish.nextFoot !== 'Next') {
    throw new Error('語言選單切換後沒有立即重繪：' + JSON.stringify(toEnglish));
  }
  // 英文介面不只 shell UI：品牌、方案名、方案說明、常用 chips 都要一併英譯，
  // 不可再殘留方案目錄的中文字串（英文介面仍見「朙月拼音」）。
  if (toEnglish.brand !== 'Liuyun' || toEnglish.brandSmall !== 'Rime in your browser') {
    throw new Error('英文介面的品牌列未翻：' + JSON.stringify(toEnglish));
  }
  if (toEnglish.firstScheme !== 'Luna Pinyin') {
    throw new Error('英文介面的方案名未翻：' + JSON.stringify(toEnglish));
  }
  if (!/Rime’s default Hanyu Pinyin scheme/.test(toEnglish.detailCopy || '')) {
    throw new Error('英文介面的方案說明未翻：' + JSON.stringify(toEnglish));
  }
  if (toEnglish.detailTitle !== 'Luna Pinyin') {
    throw new Error('英文介面的方案預覽標題未翻：' + JSON.stringify(toEnglish));
  }
  if ((toEnglish.quickLabels ?? []).join('|') !== 'Bopomofo (Zhuyin)|Hanyu Pinyin|Quick|Cantonese Pinyin') {
    throw new Error('英文介面的常用 chips 未翻：' + JSON.stringify(toEnglish.quickLabels));
  }
  if (!/Search/.test(toEnglish.search || '')) {
    throw new Error('英文介面的搜尋 placeholder 未翻：' + JSON.stringify(toEnglish.search));
  }
  if (!/toolbar/i.test(toEnglish.facts) || !/control panel/i.test(toEnglish.facts)) {
    throw new Error('英文介面沒有介紹工具列控制面板：' + toEnglish.facts);
  }
  if (toggleShortcut && toEnglish.shortcutLabel !== toggleShortcut) {
    throw new Error('切到英文後快捷鍵不見了：' + JSON.stringify(toEnglish));
  }
  // 英文介面也要走完線性引導：下一步 → 外觀（可選）→ popup 教學頁。
  await goToStyle(welcome);
  const styleEn = await welcome.eval(`({
    heading: document.querySelector('#welcome-style-title')?.textContent,
    back: document.querySelector('#welcome-back')?.textContent,
    next: document.querySelector('#welcome-next')?.textContent,
  })`);
  log('style -> en', JSON.stringify(styleEn));
  if (!/Candidate window look \(optional\)/i.test(styleEn.heading || '') || styleEn.back !== 'Back' || styleEn.next !== 'Next') {
    throw new Error('英文介面的候選窗外觀頁未翻：' + JSON.stringify(styleEn));
  }
  await welcome.eval(`document.querySelector('#welcome-next')?.click()`);
  await waitFor(welcome, '#welcome-tour', '英文 popup 教學頁');
  const tourEn = await welcome.eval(`({
    title: document.querySelector('#welcome-tour h2')?.textContent || '',
    steps: [...document.querySelectorAll('.tour-steps li')].map((li) => li.textContent || ''),
    panel: document.querySelector('#welcome-panel-preview')?.innerText || '',
    siblings: [...document.querySelectorAll('.tour-bar .tour-sibling')].map((link) => link.getAttribute('aria-label') || '').join('|'),
    promo: [...document.querySelectorAll('.tour-promo-link')].map((link) => link.textContent || '').join('|'),
    back: document.querySelector('#welcome-back')?.textContent,
    finish: document.querySelector('#welcome-finish')?.textContent,
  })`);
  log('popup guide -> en', JSON.stringify(tourEn));
  if (!/toolbar is the control panel/i.test(tourEn.title)) {
    throw new Error('英文介面的工具列導覽標題未翻：' + tourEn.title);
  }
  if (!tourEn.steps.some((step) => /puzzle-piece icon/.test(step))) {
    throw new Error('英文介面的工具列導覽步驟未翻：' + JSON.stringify(tourEn.steps));
  }
  if (!/Chinese \/ English mode/.test(tourEn.panel) || !/Input scheme/.test(tourEn.panel)) {
    throw new Error('英文介面的控制面板預覽未翻：' + tourEn.panel.slice(0, 200));
  }
  if (!/Chinese-Find/.test(tourEn.siblings) || !/Pinyin Annotator/.test(tourEn.siblings)) {
    throw new Error('英文介面的姊妹擴充功能 icon 無障礙名稱未翻：' + tourEn.siblings);
  }
  if (!/Chinese-Find/.test(tourEn.promo) || !/Pinyin Annotator/.test(tourEn.promo)) {
    throw new Error('英文介面的 cross-promo 未翻：' + tourEn.promo);
  }
  if (tourEn.back !== 'Back' || tourEn.finish !== 'Start typing') {
    throw new Error('英文介面 popup 教學頁的頁尾按鈕未翻：' + JSON.stringify(tourEn));
  }
  // 回到首屏（仍是英文）測「預設英文模式」選項。
  await reloadWelcome(welcome, {});
  // 英文介面給了第一次「預設英文」選擇：預設跟 settings（false），勾選寫入
  // defaultAsciiMode、取消寫回 false；唔跟 locale 自動強開，由用家自己揀。
  const englishMode = await welcome.eval(`(async () => {
    const box = document.querySelector('#welcome-default-ascii');
    if (!box) return { error: 'missing' };
    const label = box.closest('label')?.innerText || '';
    const before = box.checked;
    const waitForMode = async (want) => {
      let value;
      for (let i = 0; i < 40; i += 1) {
        value = (await chrome.storage.local.get('settings')).settings.defaultAsciiMode;
        if (value === want) return value;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return value;
    };
    box.click();
    const on = await waitForMode(true);
    const checkedAfterOn = box.checked;
    box.click();
    const off = await waitForMode(false);
    const checkedAfterOff = box.checked;
    return { label, before, on, off, checkedAfterOn, checkedAfterOff };
  })()`);
  log('english default mode option', JSON.stringify(englishMode));
  if (englishMode.error) throw new Error('英文介面找不到預設英文模式選項：' + JSON.stringify(englishMode));
  if (englishMode.before !== false) throw new Error('預設英文模式選項不應該是預設勾選：' + JSON.stringify(englishMode));
  if (!/Start pages in English mode/.test(englishMode.label) || !/Press Shift to switch to Chinese/.test(englishMode.label)) {
    throw new Error('預設英文模式選項文案不完整：' + JSON.stringify(englishMode));
  }
  if (englishMode.on !== true || englishMode.checkedAfterOn !== true) {
    throw new Error('勾選預設英文模式後沒有寫入 defaultAsciiMode：' + JSON.stringify(englishMode));
  }
  if (englishMode.off !== false || englishMode.checkedAfterOff !== false) {
    throw new Error('取消預設英文模式後沒有寫回 defaultAsciiMode false：' + JSON.stringify(englishMode));
  }
  const backToHant = await welcome.eval(`(async () => {
    document.querySelector('#welcome-language [data-language="zh-Hant"]').click();
    await new Promise((resolve) => setTimeout(resolve, 500));
    const stored = (await chrome.storage.local.get('settings')).settings;
    return {
      lang: document.documentElement.lang,
      value: document.querySelector('#welcome-language [data-language][aria-pressed="true"]')?.dataset.language,
      title: document.querySelector('#welcome-schemes-title')?.textContent,
      stored: stored.language,
      brand: document.querySelector('.brand-copy strong')?.textContent,
      firstScheme: document.querySelector('.schema-name')?.textContent,
      detailCopy: document.querySelector('.detail p')?.textContent,
    };
  })()`);
  log('language -> zh-Hant', JSON.stringify(backToHant));
  if (backToHant.lang !== 'zh-Hant' || backToHant.value !== 'zh-Hant' || backToHant.stored !== 'zh-Hant') {
    throw new Error('語言選單切回繁中沒有生效／寫入：' + JSON.stringify(backToHant));
  }
  if (backToHant.title !== '換輸入方案') throw new Error('切回繁中沒有重繪：' + backToHant.title);
  if (backToHant.brand !== '流雲輸入法' || backToHant.firstScheme !== '朙月拼音' || !/Rime 預設的漢語拼音方案/.test(backToHant.detailCopy || '')) {
    throw new Error('切回繁中未還原品牌／方案名／說明：' + JSON.stringify(backToHant));
  }
  if (await welcome.eval(`!!document.querySelector('#welcome-default-ascii')`)) {
    throw new Error('非英文介面不應該顯示英文用的「預設英文模式」選項');
  }

  // 「常用」chips 是多選：加一個不會清掉原本的；再按一次才取消，
  // 若取消的是主要方案，primary 會 fallback 到其他已選方案。
  const quickStart = await welcome.eval(`(() => {
    const chips = [...document.querySelectorAll('[data-quick-pack]')];
    const active = chips.filter((chip) => chip.classList.contains('is-active'));
    const target = chips.find((chip) => !chip.classList.contains('is-active'));
    if (!target) return { error: 'no inactive chip' };
    const info = {
      initial: active.map((chip) => chip.dataset.quickPack),
      target: target.dataset.quickPack,
    };
    target.click();
    return info;
  })()`);
  log('quick pick add', JSON.stringify(quickStart));
  if (quickStart.error) throw new Error('常用 chips 找不到可加入的項目');
  const quickAdded = await welcome.eval(`({
    active: [...document.querySelectorAll('.quick-pick.is-active')].map((chip) => chip.dataset.quickPack),
    pressed: [...document.querySelectorAll('.quick-pick[aria-pressed="true"]')].length,
    status: document.querySelector('#welcome-status-foot')?.textContent || '',
  })`);
  log('quick pick after add', JSON.stringify(quickAdded));
  for (const id of quickStart.initial) {
    if (!quickAdded.active.includes(id)) throw new Error('加入常用方案時把原本的選項清掉了：' + JSON.stringify({ quickStart, quickAdded }));
  }
  if (!quickAdded.active.includes(quickStart.target)) throw new Error('常用方案沒有加入：' + JSON.stringify(quickAdded));
  if (quickAdded.active.length !== quickStart.initial.length + 1) throw new Error('常用方案不是 additive 多選：' + JSON.stringify(quickAdded));
  if (quickAdded.pressed !== quickAdded.active.length) throw new Error('chip 的 aria-pressed 與選取狀態不一致：' + JSON.stringify(quickAdded));
  if (!quickAdded.status.includes(`已選 ${quickAdded.active.length}`)) {
    throw new Error('多選後摘要數量不對：' + quickAdded.status);
  }

  await welcome.eval(`document.querySelector('[data-quick-pack="${quickStart.target}"]').click()`);
  const quickRemoved = await welcome.eval(`({
    active: [...document.querySelectorAll('.quick-pick.is-active')].map((chip) => chip.dataset.quickPack),
    status: document.querySelector('#welcome-status-foot')?.textContent || '',
  })`);
  log('quick pick after remove', JSON.stringify(quickRemoved));
  if (quickRemoved.active.includes(quickStart.target)) throw new Error('再按一次沒有取消常用方案：' + JSON.stringify(quickRemoved));
  if (quickRemoved.active.length !== quickStart.initial.length) throw new Error('取消後其他已選方案沒有保留：' + JSON.stringify(quickRemoved));
  if (!/已選 1/.test(quickRemoved.status) || !/朙月拼音/.test(quickRemoved.status)) {
    throw new Error('取消主要晶片後沒有 fallback 到其他已選方案：' + quickRemoved.status);
  }

  // 迴歸測試：清單是 block 版面，方案卡不能被 flex 壓成 28px 高、內容被裁掉
  const geometry = await welcome.eval(`(() => {
    const series = document.querySelector('.series.is-open') ?? document.querySelector('.series');
    const list = document.querySelector('.listbox');
    return {
      series: Math.round(series.getBoundingClientRect().height),
      head: Math.round(series.querySelector('.series-head').getBoundingClientRect().height),
      row: Math.round(series.querySelector('.schema-row').getBoundingClientRect().height),
      scrolls: list.scrollHeight > list.clientHeight,
      overflow: getComputedStyle(list).overflowY,
    };
  })()`);
  log('geometry', JSON.stringify(geometry));
  if (geometry.row < 20 || geometry.series < geometry.head + geometry.row - 1) throw new Error('方案卡被壓扁：' + JSON.stringify(geometry));
  if (!geometry.scrolls || geometry.overflow !== 'auto') throw new Error('清單沒有正常滾動：' + JSON.stringify(geometry));

  // 搜尋要真的過濾方案包，而且分組標題不能留下空殼
  const filtered = await welcome.eval(`(() => {
    const input = document.querySelector('#welcome-search');
    input.value = '倉頡';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return {
      visible: [...document.querySelectorAll('.series')].filter((el) => !el.hidden).map((el) => el.dataset.series),
      count: document.querySelector('#welcome-count')?.textContent,
      groups: [...document.querySelectorAll('.list-group')].filter((el) => !el.hidden).length,
    };
  })()`);
  log('search filter', JSON.stringify(filtered));
  if (!filtered.visible.includes('cangjie') || filtered.visible.length >= 18) throw new Error('搜尋沒有過濾');
  if (filtered.groups < 1) throw new Error('搜尋後分組被錯誤隱藏');
  // 簡繁折疊：簡體關鍵字要找到仍以繁體命名的「袖珍簡化字拼音」；英文 alias 要找到注音。
  const foldedSearch = await welcome.eval(`(() => {
    const results = {};
    for (const q of ['简体', '简化', 'zhuyin']) {
      const input = document.querySelector('#welcome-search');
      input.value = q;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      results[q] = [...document.querySelectorAll('.schema-row')]
        .filter((row) => !row.closest('li')?.hidden)
        .map((row) => row.dataset.pickSchema);
    }
    return results;
  })()`);
  log('folded search', JSON.stringify(foldedSearch));
  if (!foldedSearch['简体']?.includes('pinyin_simp') || !foldedSearch['简化']?.includes('pinyin_simp')) {
    throw new Error('搜尋「简体／简化」沒有命中袖珍簡化字拼音：' + JSON.stringify(foldedSearch));
  }
  if (!foldedSearch['zhuyin']?.includes('bopomofo')) {
    throw new Error('搜尋「zhuyin」沒有命中注音：' + JSON.stringify(foldedSearch));
  }
  await welcome.eval(`(() => {
    const input = document.querySelector('#welcome-search');
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);

  // 安裝一個下載方案（快速倉頡），先確認頁尾摘要與 CTA 都反映選擇
  await welcome.eval(
    `window.__long = []; try { new PerformanceObserver((list) => list.getEntries().forEach((entry) => window.__long.push({ start: Math.round(entry.startTime), dur: Math.round(entry.duration) }))).observe({ entryTypes: ['longtask'] }); } catch (error) { window.__long = [{ err: String(error) }]; } 'ok'`,
  );
  // 一次點擊方案列就選定快速倉頡，不需要先勾選、再設主要
  await welcome.eval(`document.querySelector('[data-detail-pack="scj"]').click()`);
  await sleep(300);

  const stepOne = await welcome.eval(`({
    cta: document.querySelector('#welcome-next')?.textContent,
    heroNext: document.querySelector('#welcome-next-hero')?.textContent,
    status: document.querySelector('.foot-status')?.textContent,
    detail: document.querySelector('.detail h2')?.textContent,
    tour: !!document.querySelector('#welcome-tour'),
    body: document.querySelector('#welcome-content')?.innerText || '',
  })`);
  log('step 1', JSON.stringify(stepOne));
  // 選了下載方案後，首屏與頁尾仍一致是「下一步」，先到候選窗外觀；
  // 真正安裝按鈕留到最後的 popup 教學頁。
  if (stepOne.cta !== '下一步' || stepOne.heroNext !== '下一步') {
    throw new Error('選了下載方案後首屏／頁尾的下一步按鈕不一致：' + JSON.stringify(stepOne));
  }
  if (!/快速倉頡/.test(stepOne.status || '')) throw new Error('第一步摘要沒有主要方案：' + stepOne.status);
  if (!/已選 1/.test(stepOne.status || '')) throw new Error('點一次方案列應該只選一個：' + stepOne.status);
  if (stepOne.detail !== '快速倉頡') throw new Error('右側說明沒有跟著選擇：' + stepOne.detail);
  if (stepOne.tour) throw new Error('popup 教學不應再放在首屏：' + stepOne.body.slice(0, 160));

  // 首屏下一步進到候選窗外觀（可選）
  await goToStyle(welcome);
  await sleep(600);
  const preview = await welcome.eval(`({
    heading: document.querySelector('#welcome-content h2')?.textContent,
    subtitle: document.querySelector('.card-head p')?.textContent,
    host: !!document.querySelector('#welcome-preview-host'),
    panel: document.querySelector('#welcome-preview-host')?.shadowRoot?.querySelector('.panel')?.textContent?.slice(0, 60),
  })`);
  log('style preview', JSON.stringify(preview));
  if (!/候選窗外觀（可選）/.test(preview.heading || '')) throw new Error('外觀頁標題不對：' + preview.heading);
  if (!preview.host || !/你好/.test(preview.panel || '')) throw new Error('介面風格沒有真候選窗預覽');
  if (!/不影響打字/.test(preview.subtitle || '')) throw new Error('外觀頁沒有「不影響打字」說明：' + preview.subtitle);

  // 介面風格：預設 → 直向 → 字級 17 → 字型 Georgia，四步都要即時寫入 settings
  await welcome.eval(`document.querySelector('[data-preset="luna"]').click()`);
  await sleep(500);
  await welcome.eval(`document.querySelector('[data-layout-value="vertical"]').click()`);
  await sleep(500);
  await welcome.eval(`(() => {
    const el = document.querySelector('#welcome-font-size');
    el.value = '17';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return document.querySelector('#welcome-font-size-value').textContent;
  })()`);
  await sleep(500);
  await welcome.eval(`(() => {
    const el = document.querySelector('#welcome-font-family');
    el.value = 'Georgia, serif';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return el.value;
  })()`);
  await sleep(500);
  const saved = await welcome.eval(`(async () => {
    const settings = (await chrome.storage.local.get('settings')).settings;
    return { preset: settings.candidateTheme?.preset, font: settings.candidateTheme?.fontFamily, fontSize: settings.fontSize, layout: settings.candidateLayout };
  })()`);
  log('saved style', JSON.stringify(saved));
  if (saved.preset !== 'luna' || saved.fontSize !== 17 || saved.font !== 'Georgia, serif' || saved.layout !== 'vertical') {
    throw new Error('介面風格沒有寫入設定：' + JSON.stringify(saved));
  }

  const styleNext = await welcome.eval(`document.querySelector('#welcome-next')?.textContent`);
  if (styleNext !== '下一步') throw new Error('外觀頁的下一步按鈕不對：' + styleNext);

  // 外觀頁下一步才到獨立的 popup 教學頁；最後一步的按鈕要反映非內建方案與下載量。
  await welcome.eval(`document.querySelector('#welcome-next').click()`);
  await waitFor(welcome, '#welcome-tour', 'popup 教學頁');
  const callToAction = await welcome.eval(`document.querySelector('#welcome-finish')?.textContent`);
  log('install cta', callToAction);
  if (!/快速倉頡/.test(callToAction || '') || !/1\.6 MB/.test(callToAction || '')) {
    throw new Error('最後一步的安裝按鈕沒有反映方案與下載量：' + callToAction);
  }

  await welcome.eval(`document.querySelector('#welcome-finish').click()`);
  let reachedDone = false;
  for (let i = 0; i < 240; i++) {
    await sleep(1000);
    const state = await welcome.eval(`({
      error: document.querySelector('.welcome-error')?.textContent || '',
      done: !!document.querySelector('.done-summary'),
    })`);
    if (state.done) {
      reachedDone = true;
      log('install finished at', i + 1, 's');
      break;
    }
    if (state.error) throw new Error('安裝失敗：' + state.error);
  }
  if (!reachedDone) throw new Error('安裝後沒有進到完成頁');

  const settings = await welcome.eval(`(async () => {
    const stored = (await chrome.storage.local.get('settings')).settings;
    return { schema: stored.schema, enabled: stored.enabled, onboarded: stored.onboarded };
  })()`);
  log('long tasks', JSON.stringify(await welcome.eval('window.__long')));
  log('post-install settings', JSON.stringify(settings));
  if (settings.schema !== 'scj6' || !settings.enabled || !settings.onboarded) {
    throw new Error('安裝後設定沒有套用：' + JSON.stringify(settings));
  }

  const done = await welcome.eval(`({
    heading: document.querySelector('#welcome-content h1')?.textContent,
    summary: document.querySelector('.done-summary')?.textContent,
    note: document.querySelector('.done-note')?.textContent,
  })`);
  log('done', JSON.stringify(done));
  if (!/可以開始了/.test(done.heading || '')) throw new Error('完成頁沒有出現：' + done.heading);
  if (!/快速倉頡/.test(done.summary || '')) throw new Error('完成頁沒有列出主要方案：' + done.summary);
  if (/試打結果|打一句/.test(done.summary || '')) throw new Error('完成頁不該再要求指定試打：' + done.summary);
  if (!/網址列/.test(done.note || '')) throw new Error('完成頁缺少簡短支援範圍提醒：' + done.note);

  log('ALL WELCOME CHECKS PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
