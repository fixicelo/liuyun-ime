/**
 * 設定頁「接線」煙霧測試：每個 `[data-setting]` 控制項都要真的寫進 storage。
 *
 * 這條測試不是驗外觀，而是驗「控制項有沒有接上 handler」：
 *   - 七個分頁都能用側欄點開、標題與 `aria-current` 正確；
 *   - 進階頁的「整份 /rime」按鈕與短語語意文案存在；
 *   - 每個 data-setting 控制項操作後，對應的 settings key 真的改變；
 *   - 有 `data-setting-value` 的按鈕要寫入該值（checkbox／select／range 由型別推斷）。
 *
 * 新增設定時只要在控制項加 `data-setting="key"`（群組按鈕再加
 * `data-setting-value`），這條測試就會自動涵蓋；`tests/unit/options-controls`
 * 會擋下「有設定但沒有任何控制項」的情況。
 *
 * 執行：node tests/e2e/options-wiring.mjs（需先 pnpm build）
 */
import assert from 'node:assert/strict';
import {
  extensionIdFor,
  launchChrome,
  log,
  openExtensionPage,
  patchSettings,
  profileFor,
  waitFor,
  withCleanup,
} from './lib/harness.mjs';

const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9481);
const cleanup = withCleanup();
const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('options-wiring'), url: 'about:blank' });
cleanup(() => chrome.kill());

const PAGES = [
  { hash: 'general', ready: '#enabled' },
  { hash: 'appearance', ready: '#preview-host' },
  { hash: 'sites', ready: '#site-input' },
  { hash: 'schemas', ready: '#schema-search' },
  { hash: 'advanced', ready: '#sync-settings' },
  { hash: 'diagnostics', ready: '#diag-run' },
  { hash: 'about', ready: '#about-storage' },
];

const getPath = (value, path) => path.split('.').reduce((acc, key) => (acc == null ? acc : acc[key]), value);

/** `data-setting-value` 是 DOM 字串；true/false 還原成 boolean，其餘保持字串。 */
function parseExpected(raw) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  return raw;
}

function same(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

try {
  const options = await openExtensionPage(CDP_PORT, extensionIdFor(), 'options.html#general');

  await patchSettings(options, {
    enabled: true,
    onboarded: true,
    language: 'zh-Hant',
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin'],
    theme: 'light',
    pageSize: 5,
    fontSize: 14,
    showComments: true,
    showCodeHints: false,
    inlinePreedit: false,
    candidateLayout: 'horizontal',
    menuHotkey: 'both',
    pageKeys: 'pageupdown',
    hanziforms: 'trad',
    hkOpencc: 't2hkf',
    defaultAsciiMode: false,
    digitSeparatorAscii: false,
    showSpellingHints: true,
    syncSettings: false,
    customPhraseScope: 'current',
    candidateTheme: { preset: 'follow', fontFamily: '', radius: 8, spacing: 2, shadow: true, overrides: {} },
  });
  await options.send('Page.reload', { ignoreCache: true });
  // reload 後 init 仍要非同步讀設定、引擎與方案狀態；等它把 zh-Hant 套上再操作，
  // 否則平行跑測試時可能在 render 前就讀到舊的頁面內容。
  await waitFor(
    async () =>
      await options.eval(
        `document.querySelector('.lang-option[data-setting-value="zh-Hant"]')?.getAttribute('aria-pressed') === 'true'`,
      ),
    { timeout: 20000, what: 'options 初始化完成' },
  );
  // reload 會清掉頁面裡的 stub，所以確認框一定要在 reload 之後才換掉。
  await options.eval(`(() => {
    window.confirm = () => true;
    window.prompt = (_message, fallback) => fallback ?? '';
    window.alert = () => {};
    return true;
  })()`);

  const readSettings = () => options.eval(`(async () => (await chrome.storage.local.get('settings')).settings)()`);

  const waitForPage = (page) =>
    waitFor(
      async () =>
        await options.eval(`(() => {
          if (location.hash !== '#${page.hash}') return false;
          const title = document.querySelector('#page-title')?.textContent?.trim() || '';
          return Boolean(title) && Boolean(document.querySelector('${page.ready}'));
        })()`),
      { timeout: 10000, what: `#${page.hash} 渲染` },
    );

  const go = async (hash) => {
    await options.eval(`location.hash = '#${hash}'`);
    const page = PAGES.find((item) => item.hash === hash);
    await waitForPage(page);
  };

  // --- 1. 側欄點擊：7 個分頁都要能切換 --------------------------------------
  const navCount = await options.eval(`document.querySelectorAll('.nav-item').length`);
  assert.equal(navCount, PAGES.length, `側欄應有 ${PAGES.length} 個分頁，實際 ${navCount}`);
  for (const page of PAGES) {
    // 從別頁點過去，確保真的走 click handler（首頁除外）。
    const from = page.hash === 'general' ? 'about' : 'general';
    await go(from);
    await options.eval(`document.querySelector('.nav-item[data-page="${page.hash}"]')?.click()`);
    await waitForPage(page);
    const state = await options.eval(`({
      active: document.querySelector('.nav-item.is-active')?.dataset.page,
      current: document.querySelector('.nav-item[aria-current="page"]')?.dataset.page,
    })`);
    assert.equal(state.active, page.hash, `#${page.hash} 側欄沒有標成 active`);
    assert.equal(state.current, page.hash, `#${page.hash} 側欄 aria-current 不對`);
    log('nav', page.hash, 'ok');
  }

  // --- 1.5 進階頁：整份 /rime 匯出／匯入按鈕與短語語意 ----------------------
  await go('advanced');
  await waitFor(
    async () =>
      await options.eval(
        `Boolean(document.querySelector('#rime-bundle-export')) && Boolean(document.querySelector('#fs-tree'))`,
      ),
    { timeout: 20000, what: '進階頁設定與檔案包按鈕' },
  );
  const advancedCopy = await options.eval(`(() => {
    const text = (selector) => document.querySelector(selector)?.textContent?.trim() ?? '';
    return {
      bundleExport: text('#rime-bundle-export'),
      bundleImport: text('#rime-bundle-import'),
      bundleFile: Boolean(document.querySelector('#rime-bundle-file')),
      bundleNote: text('#rime-bundle-note'),
      phraseScope: text('[data-phrase-scope="current"]'),
      phraseHead: text('#phrase-card .card-head p'),
      phraseTargets: text('#phrase-targets'),
    };
  })()`);
  assert.match(advancedCopy.bundleExport, /整份 \/rime/, '缺少「下載整份 /rime」按鈕');
  assert.match(advancedCopy.bundleImport, /整份 \/rime/, '缺少「上傳整份 /rime」按鈕');
  assert.ok(advancedCopy.bundleFile, '缺少整份 /rime 的檔案 input');
  assert.match(advancedCopy.bundleNote, /build\//, '檔案包說明應提到 build/ 不會被帶走');
  assert.match(advancedCopy.bundleNote, /sync\//, '檔案包說明應提到 sync/ 不會被帶走');
  assert.match(advancedCopy.bundleNote, /userdb/, '檔案包說明應提到 *.userdb');
  assert.match(advancedCopy.phraseHead, /custom_phrase_double/, '短語卡應說明方案可指向不同檔名');
  assert.match(advancedCopy.phraseScope, /只讓目前方案讀取/, '短語範圍標籤應改成「只讓目前方案讀取」');
  assert.match(advancedCopy.phraseTargets, /同一份 custom_phrase\.txt/, '短語範圍說明應強調內容不分檔');
  log('rime bundle controls / phrase wording ok');

  // --- 1.6 方案管理：每個變體有 ☆/★，一般頁列出已啟用清單 ---------------
  await go('schemas');
  const schemaUi = await options.eval(`(() => ({
    stars: [...document.querySelectorAll('[data-action="toggle-schema"]')].map((b) => b.dataset.schemaId),
    toggles: [...document.querySelectorAll('[data-action="toggle-schema"]')].length,
    currentOptions: [...document.querySelectorAll('#scheme-current-select option')].map((o) => o.value),
  }))()`);
  for (const id of ['luna_pinyin', 'luna_pinyin_fluency', 'luna_quanpin']) {
    assert.ok(schemaUi.stars.includes(id), `方案 ${id} 缺少加入／移出快速選單的星號`);
  }
  assert.ok(schemaUi.currentOptions.includes('luna_quanpin'), '目前方案選單應包含朙月全拼');
  await go('general');
  const generalUi = await options.eval(`(() => ({
    rows: [...document.querySelectorAll('[data-general-schema]')].map((b) => b.dataset.generalSchema),
    add: document.querySelector('#sec-schemes a[href="#schemas"]')?.textContent?.trim() ?? '',
  }))()`);
  assert.ok(generalUi.rows.includes('luna_pinyin'), '一般頁應列出已啟用的朙月拼音');
  assert.match(generalUi.add, /新增輸入方案/, '一般頁應有「新增輸入方案」入口');
  log('schema management controls ok');

  // --- 2. 每個 data-setting 控制項都要改變對應的 settings -------------------
  async function listControls() {
    return options.eval(`(() => {
      return [...document.querySelectorAll('[data-setting]')].map((el) => ({
        key: el.dataset.setting,
        expected: el.dataset.settingValue ?? null,
        tag: el.tagName,
        type: el.type || '',
        disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
        current: el.value ?? null,
        min: el.min === '' ? null : el.min,
        max: el.max === '' ? null : el.max,
        options: el.tagName === 'SELECT' ? [...el.options].map((option) => option.value) : null,
      }));
    })()`);
  }

  /** 決定「這個控制項要怎麼操作、預期寫入什麼值」。 */
  function planAction(control, current) {
    if (control.disabled) return null;
    if (control.tag === 'INPUT' && control.type === 'checkbox') {
      return { kind: 'click', expected: !current };
    }
    if (control.tag === 'INPUT' && (control.type === 'range' || control.type === 'number')) {
      const min = Number(control.min ?? 0);
      const max = Number(control.max ?? 100);
      const expected = Number(current) === max ? min : max;
      return { kind: 'range', expected };
    }
    if (control.tag === 'INPUT' && control.type === 'color') {
      const expected = String(current).toLowerCase() === '#3366cc' ? '#cc3366' : '#3366cc';
      return { kind: 'color', expected };
    }
    if (control.tag === 'SELECT') {
      const values = (control.options ?? []).filter(Boolean);
      const expected = values.find((value) => value !== String(current ?? ''));
      return expected == null ? null : { kind: 'select', expected };
    }
    if (control.tag === 'BUTTON') {
      if (control.expected != null) {
        const expected = parseExpected(control.expected);
        if (same(expected, current)) return null; // 已經是這個值，點了也不會變
        return { kind: 'click', expected };
      }
      // 步進器：點一下，值應該往某個方向變。
      return { kind: 'click', expected: undefined };
    }
    return null;
  }

  async function act(key, marker, plan) {
    const ok = await options.eval(`(() => {
      const els = [...document.querySelectorAll('[data-setting=${JSON.stringify(key)}]')];
      const el = els.find((item) => (item.dataset.settingValue ?? null) === ${JSON.stringify(marker)} && !(item.disabled || item.getAttribute('aria-disabled') === 'true'));
      if (!el) return false;
      ${plan.kind === 'select' || plan.kind === 'range' || plan.kind === 'color'
        ? `el.value = ${JSON.stringify(String(plan.expected))};
           el.dispatchEvent(new Event('input', { bubbles: true }));
           el.dispatchEvent(new Event('change', { bubbles: true }));`
        : 'el.click();'}
      return true;
    })()`);
    if (!ok) throw new Error(`找不到可操作的 [data-setting="${key}"]（${marker}）`);
  }

  const results = [];
  for (const page of PAGES.filter((item) => item.hash !== 'schemas')) {
    await go(page.hash);
    // 每次操作都可能重新渲染整個分頁，所以每一輪都重新掃描。
    const seen = new Set();
    for (let guard = 0; guard < 200; guard += 1) {
      const controls = await listControls();
      const settings = await readSettings();
      const next = controls.find((control) => {
        // 語言切換在標頭、每頁都有；留到最後單獨測，避免中途把介面翻成英文。
        if (control.key === 'language') return false;
        if (seen.has(control.key)) return false;
        return planAction(control, getPath(settings, control.key)) != null;
      });
      if (!next) break;
      const marker = next.expected;
      seen.add(next.key);
      const current = getPath(settings, next.key);
      const plan = planAction(next, current);
      log('acting', page.hash, next.key, '→', JSON.stringify(plan.expected));
      await act(next.key, marker, plan);
      const after = await waitFor(
        async () => {
          const stored = await readSettings();
          return same(getPath(stored, next.key), current) ? null : stored;
        },
        { timeout: 5000, what: `${next.key} 寫入 storage` },
      );
      if (plan.expected !== undefined) {
        assert.ok(
          same(getPath(after, next.key), plan.expected),
          `${next.key} 寫入 ${JSON.stringify(getPath(after, next.key))}，預期 ${JSON.stringify(plan.expected)}`,
        );
      }
      results.push(`${page.hash}:${next.key}`);
      log('setting', next.key, '→', JSON.stringify(getPath(after, next.key)));
    }
  }

  // 語言切換在每一頁的標頭，最後切換，避免中途把介面翻成英文影響後續等待。
  const languageBefore = getPath(await readSettings(), 'language');
  const languageTarget = languageBefore === 'en' ? 'zh-Hant' : 'en';
  await act('language', languageTarget, { kind: 'click', expected: languageTarget });
  await waitFor(
    async () => same(getPath(await readSettings(), 'language'), languageTarget),
    { timeout: 5000, what: '語言切換寫入 storage' },
  );
  results.push(`shell:language`);

  // 至少要有足夠數量的設定被這條測試真的操作過；數字下降代表標註被移除。
  assert.ok(
    results.length >= 15,
    `只操作了 ${results.length} 個控制項，data-setting 標註可能被刪掉了：${results.join(', ')}`,
  );
  log('controls exercised', results.length, JSON.stringify(results));

  log('OPTIONS WIRING E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
