/**
 * Chrome Side Panel 版的輸入輔助。
 *
 * 這個頁面是 extension page（不是 content script）：它自己不會插入文字，
 * 所有按鍵／符號都透過 `tabs.sendMessage` 交給目前分頁的 content script，
 * 由那邊用既有的 `pressVirtualKey()`／`insertLiteral()` 送進最後一個 editable。
 *
 * 好處是點網頁、換焦點都不會把面板關掉；浮動面板（Ctrl+` 快速選單）仍然
 * 保留給「快速插一個符號就關掉」的情境。
 *
 * Chromium 由 sidePanel 托管；Firefox 由原生 sidebar_action 托管。沒有這兩種
 * API 的瀏覽器由 popup 開 `sidepanel.html` 小視窗／分頁，這個檔案本身對各種
 * 容器都一樣（用 tabs.query 找目前分頁，不依賴 sidePanel）。
 */
import { browser } from 'wxt/browser';
import { Picker } from 'emoji-picker-element';
import enEmoji from 'emoji-picker-element/i18n/en';
import zhCnEmoji from 'emoji-picker-element/i18n/zh_CN';
import type { EmojiClickEvent, I18n } from 'emoji-picker-element/shared';
import { callEngine } from '../../src/lib/engine-client';
import { resolveUiMode } from '../../src/lib/candidate-theme';
import { resolveLanguage, translateText, type Language } from '../../src/lib/i18n';
import { getSettings, schemaLabel as knownSchemaLabel, type RimeSettings } from '../../src/lib/settings';
import {
  filterSymbolCategories,
  parseSymbolCategories,
  symbolCount,
  type SymbolCategory,
} from '../../src/lib/symbols';
import {
  keyboardLayoutForSchema,
  numberPadRows,
  virtualKeyboardRows,
  type KeyboardLayout,
  type KeyDef,
  type KeyboardRow,
} from '../../src/lib/keymap';
import {
  dictFilesForSchema,
  lookupCodes,
  parseRimeDict,
  type LookupDictionary,
  type LookupGroup,
} from '../../src/lib/lookup';
import { traditionalVariants, type TraditionalVariant } from '../../src/lib/s2t';

// 和浮動面板用同一份 symbols.yaml。extension page 的 fetch 一定讀得到自己的
// 資源，但 build 時把原檔一起包進來當離線備援，符號清單就不會因為一次 fetch
// 失敗而整頁空白。
import symbolsYamlText from '../../public/engine/prelude/symbols.yaml?raw';

interface TabLike {
  id?: number;
  windowId?: number;
  url?: string;
  title?: string;
  active?: boolean;
}

/** content script 的 `assist-state` 回傳；多一個 labels 讓自訂方案名稱也能顯示。 */
interface AssistState {
  schema: string;
  schemas: string[];
  labels: Record<string, string>;
  label: string;
  enabled: boolean;
  canInsert: boolean;
  asciiMode: boolean;
  fullShape: boolean;
  asciiPunct: boolean;
}

interface AssistResponse {
  ok?: boolean;
  state?: AssistState;
}

type PanelTab = 'keyboard' | 'numbers' | 'symbols' | 'emoji' | 'lookup';
type SymbolLoad = 'idle' | 'loading' | 'ready' | 'error';
type LookupLoad = 'idle' | 'loading' | 'ready';

function must<T extends Element>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`sidepanel: missing ${selector}`);
  return node;
}

const app = must<HTMLElement>('#app');
const titleNode = must<HTMLHeadingElement>('#title');
const subtitleNode = must<HTMLParagraphElement>('#subtitle');
const refreshButton = must<HTMLButtonElement>('#refresh');
const schemaLabelNode = must<HTMLLabelElement>('#schema-label');
const schemaSelect = must<HTMLSelectElement>('#schema');
const modeLabelNode = must<HTMLSpanElement>('#mode-label');
const modeZh = must<HTMLButtonElement>('#mode-zh');
const modeEn = must<HTMLButtonElement>('#mode-en');
const widthToggle = must<HTMLButtonElement>('#width-toggle');
const connNode = must<HTMLSpanElement>('#conn');
const tabKeyboard = must<HTMLButtonElement>('#tab-keyboard');
const tabNumbers = must<HTMLButtonElement>('#tab-numbers');
const tabSymbols = must<HTMLButtonElement>('#tab-symbols');
const tabEmoji = must<HTMLButtonElement>('#tab-emoji');
const tabLookup = must<HTMLButtonElement>('#tab-lookup');
const noteNode = must<HTMLParagraphElement>('#note');
const keyboardPanel = must<HTMLElement>('#panel-keyboard');
const numbersPanel = must<HTMLElement>('#panel-numbers');
const symbolsPanel = must<HTMLElement>('#panel-symbols');
const emojiPanel = must<HTMLElement>('#panel-emoji');
const lookupPanel = must<HTMLElement>('#panel-lookup');
const captionNode = must<HTMLParagraphElement>('#caption');
const numpadCaptionNode = must<HTMLParagraphElement>('#numpad-caption');
const keyboardNode = must<HTMLDivElement>('#keyboard');
const numpadNode = must<HTMLDivElement>('#numpad');
const emojiStatusNode = must<HTMLParagraphElement>('#emoji-status');
const emojiSkinLabel = must<HTMLSpanElement>('#emoji-skin-label');
const emojiSkinsNode = must<HTMLDivElement>('#emoji-skins');
const emojiCountNode = must<HTMLSpanElement>('#emoji-count');
const emojiFavorites = must<HTMLDivElement>('#emoji-favorites');
const emojiFavoritesList = must<HTMLDivElement>('#emoji-favorites-list');
const emojiHost = must<HTMLDivElement>('#emoji-host');
const searchNode = must<HTMLInputElement>('#search');
const clearButton = must<HTMLButtonElement>('#clear');
const categoriesNode = must<HTMLDivElement>('#categories');
const symbolsStatus = must<HTMLParagraphElement>('#symbols-status');
const symbolsListNode = must<HTMLDivElement>('#symbols');
const lookupInput = must<HTMLInputElement>('#lookup-query');
const lookupClear = must<HTMLButtonElement>('#lookup-clear');
const lookupStatusNode = must<HTMLParagraphElement>('#lookup-status');
const lookupResultsNode = must<HTMLDivElement>('#lookup-results');
const liveNode = must<HTMLParagraphElement>('#live');

let settings: RimeSettings | null = null;
/** 自訂方案的顯示名稱（.cin 匯入等）；沒連線時查碼也要用。 */
const customLabels = new Map<string, string>();
let language: Language = 'zh-Hant';
let activeTabId: number | undefined;
let activeUrl: string | undefined;
let trackedWindowId: number | undefined;
/** popup 用 sidepanel.html#tab=ID 帶進來的分頁；fallback 小視窗／分頁才需要。 */
let preferredTabId: number | undefined;
/** 第一次 refresh 跑完之前顯示「正在連線…」，之後才能說「這個頁面不能用」。 */
let scanned = false;
let connected = false;
let state: AssistState | null = null;
let busy = false;
let refreshSeq = 0;
let panelTab: PanelTab = 'keyboard';
let currentLayout: KeyboardLayout | null = null;
let keyButtons: HTMLButtonElement[] = [];
/** 鍵盤左下角的 ABC／中鍵；不隨 keymap 重建而消失。 */
let modeKeyButton: HTMLButtonElement | null = null;
let numpadBuilt = false;
let numberButtons: HTMLButtonElement[] = [];
let symbolButtons: HTMLButtonElement[] = [];
let emojiPicker: Picker | null = null;
let emojiPickerLanguage: Language | null = null;
let emojiFailed = false;
let emojiSkin = 0;
let emojiSkinsBuilt = false;
let categories: SymbolCategory[] | null = null;
let symbolsLoad: SymbolLoad = 'idle';
let activeCategory: string | null = null;
let searchQuery = '';
/** 符號搜尋的輸入防抖；renderSymbols() 會整棵 DOM 重建，逐鍵跑太貴。 */
let searchTimer: number | null = null;
/** 查碼字典以「檔名」快取：多個方案共用同一份檔（例如朙月三方案）時只抓一次。 */
const lookupDictCache = new Map<string, Map<string, string[]>>();
const lookupDictPending = new Map<string, Promise<void>>();
const lookupDictFailed = new Set<string>();
let lookupLoad: LookupLoad = 'idle';
let lookupSignature = '';
let lookupSeq = 0;
let lookupQuery = '';
let lookupTimer: number | null = null;
/** 目前查詢的字形候選；換查詢字時重設。 */
let lookupVariantQuery = '';
let lookupSelectedVariant = '';
let selectSignature = '\u0000';
let pendingSchema: string | null = null;
let flash: { text: string; error: boolean } | null = null;
let flashTimer: number | null = null;

function t(zh: string, en: string): string {
  if (language === 'en') return en;
  // zh-Hans 也要跟著設定頁換字；translateText 對 zh-Hant 是原樣回傳。
  return translateText(zh, language);
}

function canUse(): boolean {
  return connected && Boolean(state?.enabled) && Boolean(state?.canInsert);
}

function applyTheme(): void {
  document.documentElement.dataset.theme = resolveUiMode(settings?.theme ?? 'auto');
  document.documentElement.lang =
    language === 'en' ? 'en' : language === 'zh-Hans' ? 'zh-Hans' : 'zh-Hant';
  syncEmojiAppearance();
}

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.host || parsed.protocol.replace(':', '') || null;
  } catch {
    return null;
  }
}

function isExtensionUrl(url: string | undefined): boolean {
  if (!url) return false;
  return url.startsWith(browser.runtime.getURL('/'));
}

function flashNote(text: string, error = false): void {
  flash = { text, error };
  if (flashTimer !== null) window.clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => {
    flash = null;
    flashTimer = null;
    renderNote();
  }, 4000);
  renderNote();
}

// ── 與 content script 溝通 ────────────────────────────────────────────────

async function sendToTab<T>(message: Record<string, unknown>): Promise<T | null> {
  if (activeTabId === undefined) return null;
  try {
    const response = await browser.tabs.sendMessage(activeTabId, message);
    return (response ?? null) as T | null;
  } catch {
    return null;
  }
}

function normalizeState(raw: unknown): AssistState | null {
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.schema !== 'string' || !record.schema) return null;
  const schemas = Array.isArray(record.schemas)
    ? record.schemas.filter((id): id is string => typeof id === 'string' && id.length > 0)
    : [];
  const labels: Record<string, string> = {};
  if (record.labels && typeof record.labels === 'object') {
    for (const [id, value] of Object.entries(record.labels as Record<string, unknown>)) {
      if (typeof value === 'string') labels[id] = value;
    }
  }
  return {
    schema: record.schema,
    schemas: schemas.length > 0 ? schemas : [record.schema],
    labels,
    label:
      typeof record.label === 'string' && record.label
        ? record.label
        : labels[record.schema] ?? record.schema,
    enabled: Boolean(record.enabled),
    canInsert: Boolean(record.canInsert),
    asciiMode: Boolean(record.asciiMode),
    fullShape: Boolean(record.fullShape),
    asciiPunct: Boolean(record.asciiPunct),
  };
}

async function selfTabId(): Promise<number | undefined> {
  try {
    const tab = (await browser.tabs.getCurrent()) as TabLike | undefined;
    return typeof tab?.id === 'number' ? tab.id : undefined;
  } catch {
    return undefined;
  }
}

function usableTab(tab: TabLike | null | undefined, selfId: number | undefined): boolean {
  if (!tab || typeof tab.id !== 'number') return false;
  if (selfId !== undefined && tab.id === selfId) return false;
  return !isExtensionUrl(tab.url);
}

/**
 * 目前要操作的分頁。
 *
 * side panel 跟頁面在同一個瀏覽器視窗，`currentWindow` 就是答案；用
 * `windows.create({type:'popup'})` 開的 fallback 小視窗沒有「一般分頁」，
 * 所以先看 `#tab=` 記住的分頁，再退回最後聚焦的一般視窗。測試或臨時分頁
 * （sidepanel.html 被當一般分頁打開）則用 `tabs.query({active:true})` 排除自己。
 */
async function resolveActiveTab(): Promise<TabLike | null> {
  const selfId = await selfTabId();

  if (trackedWindowId !== undefined) {
    const tabs = (await browser.tabs
      .query({ windowId: trackedWindowId, active: true })
      .catch(() => [])) as TabLike[];
    const tab = tabs.find((item) => usableTab(item, selfId));
    if (tab) return tab;
    trackedWindowId = undefined;
  }

  // fallback 小視窗／分頁：popup 用 #tab= 指定一開始要操作的分頁。只有在
  // 「目前視窗找不到一般分頁」時才用它；使用者切到別的分頁後上面就會先回新分頁。
  if (preferredTabId !== undefined && preferredTabId !== selfId) {
    const preferred = (await browser.tabs.get(preferredTabId).catch(() => null)) as TabLike | null;
    if (preferred && usableTab(preferred, selfId)) {
      trackedWindowId = preferred.windowId;
      return preferred;
    }
    preferredTabId = undefined;
  }

  const current = (await browser.tabs
    .query({ active: true, currentWindow: true })
    .catch(() => [])) as TabLike[];
  const direct = current.find((item) => usableTab(item, selfId));
  if (direct) {
    trackedWindowId = direct.windowId;
    return direct;
  }

  // 沒有 windows API 時直接跳過這一步。
  if (browser.windows && typeof browser.windows.getLastFocused === 'function') {
    const lastFocused = (await browser.windows
      .getLastFocused({ populate: true })
      .catch(() => null)) as { type?: string; tabs?: TabLike[] } | null;
    const fromWindow =
      lastFocused?.type === 'normal'
        ? lastFocused.tabs?.find((item) => item.active && usableTab(item, selfId))
        : undefined;
    if (fromWindow) {
      trackedWindowId = fromWindow.windowId;
      return fromWindow;
    }
  }

  const all = (await browser.tabs.query({ active: true }).catch(() => [])) as TabLike[];
  const fallback = all.find((item) => usableTab(item, selfId));
  if (fallback) trackedWindowId = fallback.windowId;
  return fallback ?? null;
}

// ── 畫面 ──────────────────────────────────────────────────────────────────

function renderChrome(): void {
  document.title = t('輸入輔助 — 流雲', 'Input assist — Liuyun');
  app.setAttribute('aria-label', t('流雲輸入輔助', 'Liuyun input assist'));
  titleNode.textContent = t('輸入輔助', 'Input assist');
  subtitleNode.textContent = panelTab === 'lookup'
    ? (connected ? t('查碼', 'Code lookup') : t('查碼 · 離線可用', 'Lookup · offline'))
    : connected
      ? hostOf(activeUrl) ?? t('目前分頁', 'Current tab')
      : scanned
        ? t('這個頁面不能用輸入輔助', 'Input assist is unavailable here')
        : t('正在連線…', 'Connecting…');
  subtitleNode.title = activeUrl ?? '';

  refreshButton.title = t('重新整理', 'Refresh');
  refreshButton.setAttribute('aria-label', t('重新整理', 'Refresh'));

  schemaLabelNode.textContent = t('方案', 'Scheme');
  schemaSelect.setAttribute('aria-label', t('輸入方案', 'Input scheme'));
  modeLabelNode.textContent = t('模式', 'Mode');
  modeZh.textContent = t('中文', 'Chinese');
  modeEn.textContent = t('英文', 'English');
  modeZh.setAttribute('aria-label', t('中文模式', 'Chinese mode'));
  modeEn.setAttribute('aria-label', t('英文直輸', 'English passthrough'));
  renderMode();

  const tabsLabel = t('輸入輔助', 'Input assist');
  tabKeyboard.parentElement?.setAttribute('aria-label', tabsLabel);
  tabKeyboard.textContent = t('鍵盤', 'Keyboard');
  tabNumbers.textContent = t('數字', 'Numbers');
  tabSymbols.textContent = t('符號', 'Symbols');
  tabEmoji.textContent = t('表情', 'Emoji');
  tabLookup.textContent = t('查碼', 'Lookup');
  keyboardPanel.setAttribute('aria-label', t('虛擬鍵盤', 'Virtual keyboard'));
  numbersPanel.setAttribute('aria-label', t('數字鍵盤', 'Number pad'));
  symbolsPanel.setAttribute('aria-label', t('符號', 'Symbols'));
  emojiPanel.setAttribute('aria-label', t('表情', 'Emoji'));
  lookupPanel.setAttribute('aria-label', t('查碼', 'Code lookup'));

  // 表情選擇器的介面語言跟著設定頁走；資料本身固定用英文 emojibase（見 ensureEmojiPicker）。
  syncEmojiI18n();
  renderEmojiStatus();

  searchNode.placeholder = t('搜尋符號或分類…', 'Search symbols or categories…');
  searchNode.setAttribute('aria-label', t('搜尋符號或分類', 'Search symbols or categories'));
  clearButton.setAttribute('aria-label', t('清除搜尋', 'Clear search'));
  categoriesNode.setAttribute('aria-label', t('符號分類', 'Symbol categories'));

  lookupInput.placeholder = t('輸入漢字或詞，查各方案的碼…', 'Type a Han character or word to look up its codes…');
  lookupInput.setAttribute('aria-label', t('查碼查詢', 'Code lookup query'));
  lookupClear.setAttribute('aria-label', t('清除查詢', 'Clear query'));
}

function renderMode(): void {
  const ascii = Boolean(state?.asciiMode);
  // 未連線時仍顯示上一次的模式，但按鈕 disabled，避免使用者以為切了。
  modeZh.setAttribute('aria-pressed', String(!ascii));
  modeEn.setAttribute('aria-pressed', String(ascii));
  modeZh.disabled = !connected;
  modeEn.disabled = !connected;
  // 符號是否全形由兩個 Rime 選項共同決定：full_shape 或中文標點。
  // 任何一個是 true，實際打出來的 `:` 就會是 `：`。
  const full = Boolean(state?.fullShape) || !Boolean(state?.asciiPunct);
  widthToggle.textContent = full ? t('全', 'Full') : t('半', 'Half');
  widthToggle.setAttribute('aria-pressed', String(full));
  widthToggle.title = full
    ? t('目前全形；點一下切半形', 'Full width; click for half width')
    : t('目前半形；點一下切全形', 'Half width; click for full width');
  widthToggle.setAttribute('aria-label', widthToggle.title);
  widthToggle.disabled = !connected;
}

async function setSidebarMode(ascii: boolean): Promise<void> {
  if (!connected) return;
  // 送出前記下目標分頁：await 期間使用者可能切分頁，
  // 晚到的回應屬於舊分頁，不能拿來改新分頁的模式顯示。
  const tabId = activeTabId;
  const response = await sendToTab<AssistResponse>({
    target: 'rime-content',
    type: 'assist-mode',
    ascii,
  });
  // 送出期間已切到別的分頁：丟掉舊分頁的回應，畫面交給 refresh()。
  if (tabId !== activeTabId) return;
  const next = normalizeState(response?.state);
  if (!next) {
    flashNote(t('切換模式失敗：請確認這個分頁還連著 Rime。', 'Could not switch mode; check that this tab is still connected to Rime.'), true);
    return;
  }
  applyState(next);
  renderMode();
  renderKeyboard();
  renderAvailability();
}


async function setSidebarFullShape(full: boolean): Promise<void> {
  if (!connected) return;
  // 送出前記下目標分頁：await 期間使用者可能切分頁，
  // 晚到的回應屬於舊分頁，不能拿來改新分頁的字寬顯示。
  const tabId = activeTabId;
  const response = await sendToTab<AssistResponse>({
    target: 'rime-content',
    type: 'assist-width',
    full,
  });
  // 送出期間已切到別的分頁：丟掉舊分頁的回應，畫面交給 refresh()。
  if (tabId !== activeTabId) return;
  const next = normalizeState(response?.state);
  if (!next) {
    flashNote(t('切換字寬失敗：請確認這個分頁還連著 Rime。', 'Could not switch width; check that this tab is still connected to Rime.'), true);
    return;
  }
  applyState(next);
  renderMode();
  renderAvailability();
}

function renderTabs(): void {
  tabKeyboard.setAttribute('aria-selected', String(panelTab === 'keyboard'));
  tabNumbers.setAttribute('aria-selected', String(panelTab === 'numbers'));
  tabSymbols.setAttribute('aria-selected', String(panelTab === 'symbols'));
  tabEmoji.setAttribute('aria-selected', String(panelTab === 'emoji'));
  tabLookup.setAttribute('aria-selected', String(panelTab === 'lookup'));
  keyboardPanel.hidden = panelTab !== 'keyboard';
  numbersPanel.hidden = panelTab !== 'numbers';
  symbolsPanel.hidden = panelTab !== 'symbols';
  emojiPanel.hidden = panelTab !== 'emoji';
  lookupPanel.hidden = panelTab !== 'lookup';
  // 查碼只讀本地字典：不需要方案／中英模式，把它們收起來，版面也乾淨。
  const lookupOnly = panelTab === 'lookup';
  schemaLabelNode.closest<HTMLElement>('.schema-row')?.toggleAttribute('hidden', lookupOnly);
  modeLabelNode.closest<HTMLElement>('.mode-row')?.toggleAttribute('hidden', lookupOnly);
}

function renderConnection(): void {
  connNode.className = 'conn';
  if (!connected) {
    connNode.textContent = t('未連線', 'Not connected');
    connNode.classList.add('is-off');
    return;
  }
  if (!state?.enabled) {
    connNode.textContent = t('已停用', 'Disabled');
    connNode.classList.add('is-off');
    return;
  }
  if (!state.canInsert) {
    connNode.textContent = t('待輸入框', 'No field');
    connNode.classList.add('is-warn');
    return;
  }
  connNode.textContent = t('已連線', 'Connected');
  connNode.classList.add('is-live');
}

function renderNote(): void {
  noteNode.hidden = false;
  noteNode.className = 'note';
  if (panelTab === 'lookup' && !flash) {
    noteNode.hidden = true;
    noteNode.textContent = '';
    return;
  }
  if (flash) {
    noteNode.textContent = flash.text;
    noteNode.classList.toggle('is-warn', flash.error);
    noteNode.classList.toggle('is-off', !flash.error);
    return;
  }
  if (!connected) {
    noteNode.classList.add('is-warn');
    noteNode.textContent = t(
      '這個頁面不能用輸入輔助。請切到一般網頁，或重新整理頁面後再試。',
      'Input assist is unavailable on this page. Switch to a regular page or reload it.',
    );
    return;
  }
  if (!state?.enabled) {
    noteNode.classList.add('is-off');
    noteNode.textContent = t(
      'Rime 在這個頁面已停用；用工具列的開關重新啟用即可。',
      'Rime is disabled here. Turn it back on from the toolbar switch.',
    );
    return;
  }
  if (!state.canInsert) {
    noteNode.classList.add('is-warn');
    noteNode.textContent = t(
      '請先點一下網頁的輸入框，按鍵和符號才有地方送。',
      'Click a text field on the page first so keys and symbols have a destination.',
    );
    return;
  }
  noteNode.textContent = t(
    '按鍵會送到上次聚焦的輸入框；面板固定開著，切換分頁會自動更新。',
    'Keys go to the last focused text field; the panel stays open and follows tab changes.',
  );
}

function renderSchemaSelect(): void {
  const ids = state?.schemas ?? [];
  const labels = state?.labels ?? {};
  const signature = `${ids.join('|')}::${ids.map((id) => labels[id] ?? id).join('|')}`;
  if (signature !== selectSignature) {
    selectSignature = signature;
    schemaSelect.replaceChildren();
    if (ids.length === 0) {
      const option = document.createElement('option');
      option.value = '';
      option.textContent = connected ? t('沒有可用方案', 'No schemes') : t('未連線', 'Not connected');
      schemaSelect.append(option);
    } else {
      for (const id of ids) {
        const option = document.createElement('option');
        option.value = id;
        option.textContent = labels[id] ?? id;
        schemaSelect.append(option);
      }
    }
  }
  const value = pendingSchema ?? state?.schema ?? '';
  if (value && Array.from(schemaSelect.options).some((option) => option.value === value)) {
    schemaSelect.value = value;
  }
  schemaSelect.disabled = ids.length <= 1 || busy;
  schemaSelect.title =
    ids.length <= 1 ? t('這個頁面只有一個可用方案', 'Only one scheme is available here') : '';
}

function fillCaption(node: HTMLElement, main: string, detail: string): void {
  const strong = document.createElement('strong');
  strong.textContent = main;
  const span = document.createElement('span');
  span.textContent = detail;
  node.replaceChildren(strong, span);
}

function renderCaption(layout: KeyboardLayout): void {
  if (layout === 'bopomofo') {
    fillCaption(
      captionNode,
      t('注音鍵盤', 'Bopomofo keyboard'),
      t('標籤是注音，送出的仍是實體鍵。', 'Labels are Zhuyin; physical keys are sent.'),
    );
    return;
  }
  if (layout === 'cangjie') {
    fillCaption(
      captionNode,
      t('倉頡字根', 'Cangjie roots'),
      t('速成方案共用同一組字根鍵位。', 'Quick uses the same root keys.'),
    );
    return;
  }
  fillCaption(captionNode, 'QWERTY', t('一般英文鍵盤。', 'Standard English keyboard.'));
}

/** 建立一顆虛擬鍵；字母、數字分頁共用。 */
function createKeyButton(item: KeyDef): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = `kkey${
    item.kind === 'space' ? ' is-space' : item.kind === 'action' ? ' is-action' : ''
  }`;
  button.dataset.key = item.key;
  button.dataset.code = item.code;
  button.style.flexGrow = String(item.size ?? 1);
  const main = document.createElement('span');
  main.className = 'main';
  main.textContent = item.label;
  button.append(main);
  if (item.hint) {
    const hint = document.createElement('span');
    hint.className = 'hint';
    hint.textContent = item.hint;
    button.append(hint);
  }
  const name = item.hint ? `${item.label}（${item.hint}）` : item.label;
  button.setAttribute('aria-label', name);
  button.title = name;
  button.addEventListener('click', () => void pressKey(item));
  return button;
}

function renderKeyRows(
  container: HTMLElement,
  rows: KeyboardRow[],
): HTMLButtonElement[] {
  container.replaceChildren();
  const buttons: HTMLButtonElement[] = [];
  for (const row of rows) {
    const rowNode = document.createElement('div');
    rowNode.className = 'krow';
    for (const item of row.keys) {
      const button = createKeyButton(item);
      rowNode.append(button);
      buttons.push(button);
    }
    container.append(rowNode);
  }
  return buttons;
}

/**
 * 鍵盤左下角的 ABC／中鍵：像 iOS 一樣，不用回到上面找「模式」。
 * 中文時顯示 ABC（切英文），英文時顯示中（切回中文）。
 */
function ensureModeKey(): void {
  if (!modeKeyButton) {
    modeKeyButton = document.createElement('button');
    modeKeyButton.type = 'button';
    modeKeyButton.className = 'kkey is-action is-mode';
    modeKeyButton.dataset.action = 'mode';
    modeKeyButton.addEventListener('click', () => {
      void setSidebarMode(!Boolean(state?.asciiMode));
    });
  }
  const lastRow = keyboardNode.querySelector<HTMLElement>('.krow:last-child');
  if (!lastRow) return;
  if (modeKeyButton.parentElement !== lastRow) lastRow.prepend(modeKeyButton);
  modeKeyButton.style.flexGrow = '2';
  modeKeyButton.textContent = state?.asciiMode ? t('中', '中') : 'ABC';
  const label = state?.asciiMode
    ? t('切換中文輸入', 'Switch to Chinese input')
    : t('切換英文直輸', 'Switch to English passthrough');
  modeKeyButton.setAttribute('aria-label', label);
  modeKeyButton.title = label;
  modeKeyButton.disabled = !connected || !state?.enabled;
  modeKeyButton.classList.toggle('is-on', Boolean(state?.asciiMode));
}

function renderKeyboard(): void {
  // 英文直輸時一律用 QWERTY 標籤，不能還顯示注音／倉頡字根，
  // 否則使用者切到英文卻看到「ㄅㄆㄇ」或「日月金木」，會以為模式沒切。
  const layout = state?.asciiMode ? 'qwerty' : keyboardLayoutForSchema(state?.schema);
  if (layout !== currentLayout) {
    currentLayout = layout;
    keyButtons = renderKeyRows(keyboardNode, virtualKeyboardRows(layout));
  }
  for (const button of keyButtons) button.disabled = !canUse();
  ensureModeKey();
  if (state?.asciiMode) {
    fillCaption(
      captionNode,
      t('英文直輸', 'English passthrough'),
      t('按鍵直接插入字母，不經 Rime 候選。', 'Keys insert letters directly; Rime candidates are bypassed.'),
    );
  } else {
    renderCaption(layout);
  }
}

/** 數字分頁只建一次；之後切分頁只更新 disabled 狀態，不重建按鈕。 */
function renderNumpad(): void {
  if (!numpadBuilt) {
    numpadBuilt = true;
    numberButtons = renderKeyRows(numpadNode, numberPadRows());
  }
  for (const button of numberButtons) button.disabled = !canUse();
  fillCaption(
    numpadCaptionNode,
    t('數字鍵盤', 'Number pad'),
    t('送出的仍是實體數字鍵。', 'Physical digit keys are sent.'),
  );
}

// ── 表情 ──────────────────────────────────────────────────────────────────

function emojiI18n(): I18n {
  // 套件只有 zh_CN 的介面翻譯；zh-Hant 先共用它（沒有 zh_TW）。
  return language === 'en' ? enEmoji : zhCnEmoji;
}

/** 只在語言真的變了才換 i18n，避免每次 render 都讓 picker 重繪。 */
function syncEmojiI18n(): void {
  if (!emojiPicker || emojiPickerLanguage === language) return;
  emojiPickerLanguage = language;
  emojiPicker.i18n = emojiI18n();
}

/** emoji-picker 的明暗由 host 的 .dark／.light 控制，跟 sidebar 主題同步。 */
function syncEmojiAppearance(): void {
  if (!emojiPicker) return;
  const dark = document.documentElement.dataset.theme === 'dark';
  emojiPicker.classList.toggle('dark', dark);
  emojiPicker.classList.toggle('light', !dark);
}

/**
 * 表情選擇器只建立一次，切分頁時沿用同一個 element。
 *
 * dataSource 指向擴充功能自己打包的 emoji-data.json（431 KB 的英文 emojibase
 * 資料），完全離線，不碰 CDN；locale 固定 en，因為資料本身是英文，也避免切換
 * 介面語言時 IndexedDB 依 locale 再存一份。
 */
function ensureEmojiPicker(): Picker | null {
  if (emojiPicker) return emojiPicker;
  try {
    const picker = new Picker({
      dataSource: browser.runtime.getURL('/emoji-data.json'),
      locale: 'en',
      i18n: emojiI18n(),
    });
    picker.id = 'emoji-picker';
    picker.className = 'emoji-picker';
    picker.addEventListener('emoji-click', onEmojiClick);
    picker.addEventListener('skin-tone-change', (event) => {
      emojiSkin = event.detail?.skinTone ?? 0;
      renderEmojiSkins();
    });

    // fetch 失敗或 IndexedDB 壞掉時，database.ready() 會 reject；套件自己也會在
    // 選擇器裡顯示錯誤，這裡只把狀態列也切成錯誤訊息。
    const database = (picker as Picker & { database?: { ready?: () => Promise<void> } }).database;
    if (database?.ready) {
      database.ready().then(
        () => {
          emojiFailed = false;
          renderEmojiCount();
          renderEmojiStatus();
          void renderEmojiFavorites();
        },
        () => {
          emojiFailed = true;
          renderEmojiStatus();
        },
      );
    }

    emojiHost.replaceChildren(picker);
    emojiPicker = picker;
    emojiPickerLanguage = language;
    renderEmojiCount();
    syncEmojiAppearance();
    return picker;
  } catch (error) {
    console.warn('[rime] emoji picker failed', error);
    emojiFailed = true;
    return null;
  }
}

const EMOJI_SKINS: Array<{ tone: number; emoji: string; label: string }> = [
  { tone: 0, emoji: '🖐️', label: '預設' },
  { tone: 1, emoji: '🖐🏻', label: '淺' },
  { tone: 2, emoji: '🖐🏼', label: '中淺' },
  { tone: 3, emoji: '🖐🏽', label: '中' },
  { tone: 4, emoji: '🖐🏾', label: '中深' },
  { tone: 5, emoji: '🖐🏿', label: '深' },
];

/** emoji-picker 的膚色按鈕藏在搜尋列右側，圖示太小；這裡做一個看得見的列。 */
function renderEmojiSkins(): void {
  emojiSkinLabel.textContent = t('膚色', 'Skin');
  emojiSkinsNode.setAttribute('aria-label', t('膚色', 'Skin tone'));
  if (!emojiSkinsBuilt) {
    emojiSkinsBuilt = true;
    for (const skin of EMOJI_SKINS) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'emoji-skin';
      button.dataset.tone = String(skin.tone);
      button.textContent = skin.emoji;
      button.title = t(`${skin.label}膚色`, `${skin.label} skin tone`);
      button.setAttribute('aria-label', button.title);
      button.addEventListener('click', () => applyEmojiSkin(skin.tone));
      emojiSkinsNode.append(button);
    }
  }
  for (const button of emojiSkinsNode.querySelectorAll<HTMLButtonElement>('.emoji-skin')) {
    button.setAttribute('aria-pressed', String(Number(button.dataset.tone) === emojiSkin));
  }
}

/**
 * 套件沒有公開 skinTone setter；它的膚色選單在 shadow DOM 裡。
 * 直接點對應的 option 會觸發套件自己的 changeSkinTone，並保存到 IndexedDB。
 * 這是 pinned 版本 1.30.0 的內部 id；套件升級時要重測。
 */
function applyEmojiSkin(tone: number): void {
  const root = emojiPicker?.shadowRoot;
  const option = root?.querySelector<HTMLElement>(`#skintone-${tone}`);
  if (option) {
    option.click();
    return;
  }
  // 找不到 option 時退回套件自己的按鈕，至少不要讓使用者按了完全沒反應。
  root?.querySelector<HTMLElement>('#skintone-button')?.click();
}

/** 套件的分類列只有 emoji 圖示；補一個可見的「分類」標籤，並把 aria 在地化。 */
function labelEmojiNav(): void {
  const root = emojiPicker?.shadowRoot;
  const nav = root?.querySelector<HTMLElement>('.nav');
  if (!root || !nav) return;
  nav.setAttribute('aria-label', t('表情分類', 'Emoji categories'));
  let style = root.querySelector<HTMLStyleElement>('style[data-rime-emoji-label]');
  if (!style) {
    style = document.createElement('style');
    style.dataset.rimeEmojiLabel = 'true';
    style.textContent = '.rime-emoji-nav-label{padding:0 12px 2px;color:var(--muted,#888);font:600 10px/1.4 system-ui,sans-serif;letter-spacing:.04em}';
    root.append(style);
  }
  let label = root.querySelector<HTMLElement>('.rime-emoji-nav-label');
  if (!label) {
    label = document.createElement('div');
    label.className = 'rime-emoji-nav-label';
    nav.parentElement?.insertBefore(label, nav);
  }
  label.textContent = t('分類', 'Categories');
}

interface EmojiDatabaseLike {
  ready?: () => Promise<void>;
  getTopFavoriteEmoji?: (limit: number) => Promise<Array<{ unicode?: string }>>;
  incrementFavoriteEmojiCount?: (unicodeOrName: string) => Promise<void>;
  getEmojiByGroup?: (group: number) => Promise<unknown[]>;
}

function emojiDatabase(): EmojiDatabaseLike | undefined {
  return (emojiPicker as Picker & { database?: EmojiDatabaseLike })?.database;
}

/** 套件自己的 favorites 列固定在底部、又先塞預設值；隱藏它，改用上面獨立的「常用」區。 */
function hideBuiltInEmojiFavorites(): void {
  const favorites = emojiPicker?.shadowRoot?.querySelector<HTMLElement>('.favorites');
  if (favorites) favorites.style.display = 'none';
}

/** 只顯示使用者真的用過的表情；沒有就整區隱藏，不再出現随機預設值。 */
async function renderEmojiFavorites(): Promise<void> {
  const database = emojiDatabase();
  if (!database?.getTopFavoriteEmoji) return;
  let favorites: Array<{ unicode?: string }> = [];
  try {
    favorites = await database.getTopFavoriteEmoji(12);
  } catch {
    favorites = [];
  }
  const usable = favorites.filter((item): item is { unicode: string } => typeof item.unicode === 'string');
  if (usable.length === 0) {
    emojiFavorites.hidden = true;
    emojiFavoritesList.replaceChildren();
    return;
  }
  emojiFavorites.hidden = false;
  emojiFavoritesList.replaceChildren();
  for (const item of usable) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'emoji-favorite';
    button.textContent = item.unicode;
    button.title = t(`插入 ${item.unicode}`, `Insert ${item.unicode}`);
    button.setAttribute('aria-label', button.title);
    button.addEventListener('click', () => {
      if (!canUse()) {
        flashNote(t('要插入表情，請先點一下網頁的輸入框。', 'To insert an emoji, click a text field on the page first.'), true);
        return;
      }
      void insertEmoji(item.unicode);
      void database.incrementFavoriteEmojiCount?.(item.unicode)
        .then(() => renderEmojiFavorites())
        .catch(() => undefined);
    });
    emojiFavoritesList.append(button);
  }
}

function renderEmojiCount(): void {
  emojiCountNode.title = t(
    'Emoji 18 基礎表情；瀏覽器不支援的會自動隱藏，膚色與組合由套件產生。',
    'Emoji 18 base set; unsupported emoji are hidden, and skin tones/sequences are generated.',
  );
  const database = emojiDatabase();
  if (!database?.getEmojiByGroup) {
    emojiCountNode.textContent = '';
    return;
  }
  // 只顯示「基礎表情」數量；膚色與 ZWJ 變體由套件即時產生，不另外加總。
  void Promise.all(Array.from({ length: 10 }, (_, group) => database.getEmojiByGroup!(group)))
    .then((groups) => {
      const count = groups.reduce((sum, group) => sum + group.length, 0);
      emojiCountNode.textContent = t(`${count} 個`, `${count} emoji`);
    })
    .catch(() => {
      emojiCountNode.textContent = '';
    });
}

function renderEmoji(): void {
  ensureEmojiPicker();
  labelEmojiNav();
  hideBuiltInEmojiFavorites();
  renderEmojiSkins();
  renderEmojiStatus();
  void renderEmojiFavorites();
}

function renderEmojiStatus(): void {
  emojiStatusNode.className = 'emoji-status';
  if (emojiFailed) {
    emojiStatusNode.classList.add('is-warn');
    emojiStatusNode.textContent = t(
      '無法載入表情資料；重新整理側邊欄再試。',
      'Could not load emoji data. Reload the sidebar and try again.',
    );
    return;
  }
  if (!emojiPicker) {
    emojiStatusNode.textContent = t('正在準備表情…', 'Preparing emoji…');
    return;
  }
  if (!connected) {
    emojiStatusNode.classList.add('is-warn');
    emojiStatusNode.textContent = t(
      '未連線；仍可瀏覽表情，但插入需要連上網頁。',
      'Not connected; you can browse emoji, but inserting needs a page connection.',
    );
    return;
  }
  if (!state?.enabled) {
    emojiStatusNode.classList.add('is-warn');
    emojiStatusNode.textContent = t(
      'Rime 已停用；仍可瀏覽表情。',
      'Rime is disabled; you can still browse emoji.',
    );
    return;
  }
  if (!state.canInsert) {
    emojiStatusNode.classList.add('is-warn');
    emojiStatusNode.textContent = t(
      '請先點一下網頁的輸入框，才能插入表情。',
      'Click a text field on the page to insert emoji.',
    );
    return;
  }
  emojiStatusNode.textContent = t(
    '點一下插入；上方選膚色，分類列可切換分類。',
    'Click to insert; pick a skin tone above, use the category row to switch categories.',
  );
}

function onEmojiClick(event: EmojiClickEvent): void {
  const unicode = event.detail?.unicode;
  if (!unicode) return;
  void insertEmoji(unicode);
  // 套件的 favorites 列被我們隱藏了；自己累計一次，確保獨立「常用」區一定更新。
  // （套件內部也會累計，次數可能加總，但常用排序不受影響。）
  // 只在 IndexedDB 寫完後重繪一次，避免另排計時器造成重複繪製與殘留計時器。
  const database = emojiDatabase();
  void database?.incrementFavoriteEmojiCount?.(unicode)
    .then(() => renderEmojiFavorites())
    .catch(() => undefined);
}

async function insertEmoji(unicode: string): Promise<void> {
  if (!canUse()) {
    flashNote(
      t('要插入表情，請先點一下網頁的輸入框。', 'To insert an emoji, click a text field on the page first.'),
      true,
    );
    renderEmojiStatus();
    return;
  }
  // 送出前記下目標分頁：await 期間使用者可能切分頁，
  // 晚到的回應屬於舊分頁，套上去會蓋掉新分頁的狀態。
  const tabId = activeTabId;
  const response = await sendToTab<AssistResponse>({
    target: 'rime-content',
    type: 'assist-insert',
    text: unicode,
  });
  // 送出期間已切到別的分頁：丟掉舊分頁的回應，畫面交給 refresh()。
  if (tabId !== activeTabId) return;
  const next = normalizeState(response?.state);
  if (next) {
    applyState(next);
    renderAvailability();
  }
  if (response?.ok !== true) {
    flashNote(
      t('插入表情失敗：請先點一下網頁輸入框。', 'Emoji insertion failed: click a text field on the page first.'),
      true,
    );
    renderEmojiStatus();
    return;
  }
  liveNode.textContent = t(`已插入「${unicode}」。`, `Inserted “${unicode}”.`);
  renderEmojiStatus();
}


function setSymbolsStatus(text: string, error = false): void {
  symbolsStatus.className = `symbols-status${error ? ' is-error' : ''}`;
  symbolsStatus.textContent = text;
}

function renderSymbols(): void {
  if (panelTab !== 'symbols') return;
  symbolButtons = [];
  categoriesNode.replaceChildren();
  symbolsListNode.replaceChildren();

  if (symbolsLoad === 'loading' || symbolsLoad === 'idle') {
    setSymbolsStatus(t('正在載入符號…', 'Loading symbols…'));
    return;
  }
  if (symbolsLoad === 'error' || !categories) {
    setSymbolsStatus(t('無法載入符號。', 'Could not load symbols.'), true);
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'cat-tab';
    retry.textContent = t('重試', 'Retry');
    retry.addEventListener('click', () => {
      symbolsLoad = 'idle';
      void loadSymbols(true);
    });
    symbolsListNode.append(retry);
    return;
  }

  const all = categories;
  const filtered = searchQuery
    ? filterSymbolCategories(all, searchQuery)
    : all.filter((category) => category.key === activeCategory);

  for (const category of all) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cat-tab';
    button.dataset.category = category.key;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(!searchQuery && category.key === activeCategory));
    const strong = document.createElement('strong');
    strong.textContent = category.key;
    button.append(strong, document.createTextNode(` ${category.label}`));
    button.addEventListener('click', () => {
      searchQuery = '';
      searchNode.value = '';
      clearButton.hidden = true;
      activeCategory = category.key;
      renderSymbols();
    });
    categoriesNode.append(button);
  }

  if (filtered.length === 0) {
    setSymbolsStatus(t('沒有符合的符號。', 'No matching symbols.'));
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = t('換個關鍵字試試。', 'Try another keyword.');
    symbolsListNode.append(empty);
    return;
  }

  setSymbolsStatus(
    searchQuery
      ? t(
          `找到 ${filtered.length} 個分類、${symbolCount(filtered)} 個符號。`,
          `${filtered.length} categories, ${symbolCount(filtered)} symbols found.`,
        )
      : t(
          `${activeCategory ?? ''} ${filtered[0]?.label ?? ''}`,
          `${activeCategory ?? ''} ${filtered[0]?.label ?? ''}`,
        ),
  );

  for (const category of filtered) {
    const group = document.createElement('div');
    group.className = 'symbol-group';
    const head = document.createElement('div');
    head.className = 'symbol-group-head';
    const key = document.createElement('span');
    key.className = 'symbol-key';
    key.textContent = category.key;
    const label = document.createElement('span');
    label.className = 'symbol-label';
    label.textContent = category.label;
    const total = document.createElement('span');
    total.className = 'symbol-total';
    total.textContent = String(category.symbols.length);
    head.append(key, label, total);

    const grid = document.createElement('div');
    grid.className = 'symbol-grid';
    for (const symbol of category.symbols) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `symbol${symbol.length > 2 ? ' is-long' : ''}`;
      button.textContent = symbol;
      button.title = `${t('插入', 'Insert')} ${symbol}（${category.key}）`;
      button.setAttribute('aria-label', button.title);
      button.disabled = !canUse();
      button.addEventListener('click', () => void insertSymbol(symbol));
      grid.append(button);
      symbolButtons.push(button);
    }
    group.append(head, grid);
    symbolsListNode.append(group);
  }
}

async function loadSymbols(force = false): Promise<void> {
  if (symbolsLoad === 'loading') return;
  if (symbolsLoad === 'ready' && !force) return;
  symbolsLoad = 'loading';
  renderSymbols();

  let text = '';
  try {
    // 引擎檔由 engine:fetch 產生、不進版控；WXT 型別在引擎下載前就產生，
    // 所以由擴充根目錄組 URL，避免 PublicPath 缺少這些檔案。
    const response = await fetch(`${browser.runtime.getURL('/')}engine/prelude/symbols.yaml`, {
      cache: 'force-cache',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    text = await response.text();
  } catch {
    text = symbolsYamlText;
  }

  const parsed = parseSymbolCategories(text);
  if (parsed.length === 0) {
    symbolsLoad = 'error';
    categories = null;
    renderSymbols();
    return;
  }
  categories = parsed;
  symbolsLoad = 'ready';
  if (!activeCategory || !parsed.some((category) => category.key === activeCategory)) {
    activeCategory = parsed[0]?.key ?? null;
  }
  renderSymbols();
}

// ── 查碼 ──────────────────────────────────────────────────────────────────

interface LookupSchemaFiles {
  schema: string;
  /** repo 內 bundled 的原始字典檔；自訂 .cin 會用 enginePath。 */
  files: string[];
  /** 自訂 .cin 的 `<id>.dict.yaml` 在 engine FS 裡，透過 fsRead 讀。 */
  enginePath?: string;
}

/** cache key：static 檔名直接當 key；engine 檔加前綴避免撞名。 */
function engineLookupKey(path: string): string {
  return `engine:${path}`;
}

/** 已啟用的方案；頁面還沒連上時退回 sidebar 讀到的設定。 */
function lookupCandidateIds(): string[] {
  const ids = state?.schemas?.length
    ? [...state.schemas]
    : [...(settings?.enabledSchemas ?? [])];
  const current = state?.schema ?? settings?.schema;
  if (current && !ids.includes(current)) ids.unshift(current);
  return ids;
}

/** 自訂方案（.cin 或 Plum／GitHub）優先試 /rime/<id>.dict.yaml。 */
function isCustomLookupSchema(id: string): boolean {
  return /^cin_[a-z0-9_]+$/.test(id) || customLabels.has(id);
}

/** 目前啟用、而且有原始碼表可查的方案。 */
function lookupEnabledSchemas(): LookupSchemaFiles[] {
  const seen = new Set<string>();
  const result: LookupSchemaFiles[] = [];
  for (const id of lookupCandidateIds()) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const files = dictFilesForSchema(id);
    if (files.length > 0) {
      result.push({ schema: id, files });
    } else if (isCustomLookupSchema(id)) {
      // 自訂 .cin／Plum／GitHub 若有 `<id>.dict.yaml`，直接從 /rime 讀；
      // 這樣使用者匯入的碼表也能查，不用另存一份索引。
      result.push({ schema: id, files: [], enginePath: `/rime/${id}.dict.yaml` });
    }
  }
  return result;
}

/** 已啟用、但只有 `.table.bin`（沒有原始 dict）的方案。 */
function lookupUnsupportedSchemas(): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of lookupCandidateIds()) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (dictFilesForSchema(id).length === 0 && !isCustomLookupSchema(id)) result.push(id);
  }
  return result;
}

async function loadCustomLabels(): Promise<void> {
  try {
    const stored = await browser.storage.local.get('customSchemas');
    const list = stored.customSchemas;
    if (!Array.isArray(list)) return;
    for (const entry of list as Array<{ id?: unknown; name?: unknown }>) {
      if (typeof entry?.id === 'string' && typeof entry?.name === 'string') {
        customLabels.set(entry.id, entry.name);
      }
    }
  } catch {
    // 名稱載不到時退回 catalog／id，不能讓 sidebar 掛掉。
  }
}

function schemaLabel(id: string): string {
  // 連線時 content script 會給已翻譯的名稱；沒連線（或查碼時頁面不能用）
  // 也不能顯示 luna_pinyin_fluency 這種內部 id，退回 catalog 名稱再翻譯。
  const fromPage = state?.labels?.[id];
  if (fromPage) return fromPage;
  const custom = customLabels.get(id);
  if (custom) return translateText(custom, language);
  return translateText(knownSchemaLabel(id), language);
}

/** 一份字典只 fetch／parse 一次；同檔被多個方案共用時直接命中快取。 */
function ensureLookupDict(file: string): Promise<void> {
  if (lookupDictCache.has(file) || lookupDictFailed.has(file)) return Promise.resolve();
  const pending = lookupDictPending.get(file);
  if (pending) return pending;

  const task = (async () => {
    try {
      if (file.startsWith('engine:')) {
        const path = file.slice('engine:'.length);
        const read = await callEngine<{ text?: string; base64?: string; tooLarge?: boolean }>(
          'fsRead',
          { path },
        );
        if (read.tooLarge) throw new Error('dictionary is too large');
        let text = read.text;
        if (text === undefined && read.base64) {
          const bytes = Uint8Array.from(atob(read.base64), (char) => char.charCodeAt(0));
          text = new TextDecoder().decode(bytes);
        }
        if (typeof text !== 'string') throw new Error('dictionary has no text');
        lookupDictCache.set(file, parseRimeDict(text));
      } else {
        const response = await fetch(
          `${browser.runtime.getURL('/')}engine/source/${file}`,
          { cache: 'force-cache' },
        );
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        lookupDictCache.set(file, parseRimeDict(await response.text()));
      }
    } catch (error) {
      console.warn('[rime] lookup dictionary failed', file, error);
      lookupDictFailed.add(file);
    } finally {
      lookupDictPending.delete(file);
    }
  })();
  lookupDictPending.set(file, task);
  return task;
}

/**
 * 切到查碼時才載入目前方案需要的字典；只載入一次，之後都走記憶體快取。
 * 已啟用方案變動（換設定／換分頁）時 signature 會變，再補抓缺的檔案。
 */
async function ensureLookupLoaded(): Promise<void> {
  const supported = lookupEnabledSchemas();
  const signature = supported
    .map((item) => `${item.schema}:${item.files.join(',')}:${item.enginePath ?? ''}`)
    .join('|');
  if (signature === lookupSignature && lookupLoad !== 'idle') {
    if (lookupLoad === 'ready') renderLookup();
    return;
  }
  lookupSignature = signature;
  const seq = ++lookupSeq;
  const files = [...new Set(supported.flatMap((item) => (
    item.files.length > 0 ? item.files : item.enginePath ? [engineLookupKey(item.enginePath)] : []
  )))];
  const missing = files.filter(
    (file) => !lookupDictCache.has(file) && !lookupDictFailed.has(file),
  );
  if (missing.length === 0) {
    lookupLoad = 'ready';
    renderLookup();
    return;
  }

  lookupLoad = 'loading';
  renderLookup();
  await Promise.all(missing.map((file) => ensureLookupDict(file)));
  if (seq !== lookupSeq) return;
  lookupLoad = 'ready';
  if (panelTab === 'lookup') renderLookup();
}

function lookupEntriesFor(source: LookupSchemaFiles): LookupDictionary['entries'] {
  const maps: Array<ReadonlyMap<string, string[]>> = [];
  const keys = source.files.length > 0
    ? source.files
    : source.enginePath ? [engineLookupKey(source.enginePath)] : [];
  for (const key of keys) {
    const map = lookupDictCache.get(key);
    if (map) maps.push(map);
  }
  return maps;
}

function setLookupStatus(text: string, error = false): void {
  lookupStatusNode.className = `lookup-status${error ? ' is-error' : ''}`;
  lookupStatusNode.textContent = text;
}

function appendLookupNote(text: string, tone: 'off' | 'warn' = 'off'): void {
  const note = document.createElement('p');
  note.className = `lookup-note is-${tone}`;
  note.textContent = text;
  lookupResultsNode.append(note);
}

function renderLookupGroup(group: MergedLookupGroup): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'lookup-group';
  wrap.dataset.schema = group.schemas.join(' ');

  const head = document.createElement('div');
  head.className = 'lookup-group-head';
  const name = document.createElement('span');
  name.className = 'lookup-schema';
  name.textContent = group.schemas.map(schemaLabel).join('／');
  const total = document.createElement('span');
  total.className = 'lookup-total';
  total.textContent = t(
    `${group.codes.length} 個碼`,
    `${group.codes.length} code${group.codes.length === 1 ? '' : 's'}`,
  );
  if (group.composed) {
    const tag = document.createElement('span');
    tag.className = 'lookup-composed';
    tag.textContent = t('逐字組合', 'Composed');
    head.append(name, tag, total);
  } else {
    head.append(name, total);
  }

  const list = document.createElement('div');
  list.className = 'lookup-codes';
  for (const code of group.codes) {
    const row = document.createElement('div');
    row.className = 'lookup-code-row';

    const value = document.createElement('code');
    value.className = 'lookup-code';
    value.textContent = code;

    const copy = document.createElement('button');
    copy.type = 'button';
    copy.className = 'lookup-copy';
    copy.dataset.code = code;
    copy.textContent = t('複製', 'Copy');
    const label = t(`複製碼「${code}」`, `Copy code “${code}”`);
    copy.setAttribute('aria-label', label);
    copy.title = label;
    copy.addEventListener('click', () => copyLookupCode(code));

    row.append(value, copy);
    list.append(row);
  }

  wrap.append(head, list);
  return wrap;
}

function lookupCopyFailed(code: string): void {
  const message = t(
    `無法複製「${code}」；請手動選取碼。`,
    `Could not copy “${code}”; select the code manually.`,
  );
  flashNote(message, true);
  liveNode.textContent = message;
}

function copyLookupCode(code: string): void {
  try {
    const clipboard = navigator.clipboard;
    if (!clipboard || typeof clipboard.writeText !== 'function') {
      lookupCopyFailed(code);
      return;
    }
    void clipboard.writeText(code).then(
      () => {
        const message = t(`已複製「${code}」。`, `Copied “${code}”.`);
        flashNote(message);
        liveNode.textContent = message;
      },
      () => lookupCopyFailed(code),
    );
  } catch {
    lookupCopyFailed(code);
  }
}

interface MergedLookupGroup {
  schemas: string[];
  codes: string[];
  composed?: boolean;
}

/** 朙月拼音／語句流共用同一份字典，碼相同時合併成一組。 */
function mergeLookupGroups(groups: LookupGroup[]): MergedLookupGroup[] {
  const merged = new Map<string, MergedLookupGroup>();
  for (const group of groups) {
    const key = `${group.composed ? '1' : '0'}:${group.codes.join('\u0000')}`;
    const existing = merged.get(key);
    if (existing) existing.schemas.push(group.schema);
    else merged.set(key, { schemas: [group.schema], codes: group.codes, composed: group.composed });
  }
  return [...merged.values()];
}

function variantTag(variant: TraditionalVariant, query: string): string | null {
  if (variant.preferred) return t('預設', 'Default');
  if (variant.text === query) return t('原字', 'Original');
  return null;
}

/** 兩組候選的碼與方案完全相同，就可以合併顯示。 */
function lookupGroupSignature(groups: MergedLookupGroup[]): string {
  return groups
    .map((group) => `${group.composed ? '1' : '0'}:${group.codes.join(',')}@${group.schemas.join(',')}`)
    .join('|');
}

function renderVariantChip(
  variant: TraditionalVariant,
  query: string,
  selected: boolean,
): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'lookup-variant-chip';
  button.dataset.variant = variant.text;
  button.setAttribute('aria-pressed', String(selected));
  const name = document.createElement('span');
  name.className = 'lookup-variant-chip-name';
  name.textContent = variant.text;
  button.append(name);
  const tag = variantTag(variant, query);
  if (tag) {
    const badge = document.createElement('span');
    badge.className = 'lookup-variant-tag';
    badge.textContent = tag;
    button.append(badge);
  }
  button.addEventListener('click', () => {
    lookupSelectedVariant = variant.text;
    renderLookup();
  });
  return button;
}

function renderLookup(): void {
  lookupResultsNode.replaceChildren();

  const supported = lookupEnabledSchemas();
  const unsupported = lookupUnsupportedSchemas();
  const failed = supported.filter((item) => {
    const keys = item.files.length > 0
      ? item.files
      : item.enginePath ? [engineLookupKey(item.enginePath)] : [];
    return keys.some((key) => lookupDictFailed.has(key));
  });
  const loaded = supported.filter((item) => {
    const keys = item.files.length > 0
      ? item.files
      : item.enginePath ? [engineLookupKey(item.enginePath)] : [];
    return keys.some((key) => lookupDictCache.has(key));
  });

  if (supported.length === 0) {
    setLookupStatus(
      unsupported.length > 0
        ? t('已啟用的方案都沒有可查的原始碼表。', 'None of the enabled schemes has a source dictionary.')
        : t('目前沒有已啟用的方案。', 'No schemes are enabled.'),
    );
  } else if (lookupLoad === 'loading') {
    setLookupStatus(t('正在載入…', 'Loading…'));
  } else if (loaded.length === 0) {
    setLookupStatus(
      t(
        '無法載入可查的碼表；請重新整理側邊欄再試。',
        'Could not load the dictionaries. Reload the sidebar and try again.',
      ),
      true,
    );
  } else {
    const term = lookupQuery.trim();
    if (!term) {
      setLookupStatus(
        t('輸入漢字或詞，查它在各方案中的碼。', 'Type a Han character or word to look up its codes.'),
      );
    } else {
      const variants = traditionalVariants(term);
      const dictionaries = supported.map((item) => ({
        schema: item.schema,
        entries: lookupEntriesFor(item),
      }));
      const rendered: Array<{ variant: TraditionalVariant; groups: MergedLookupGroup[] }> = [];
      for (const variant of variants) {
        const groups = lookupCodes(variant.text, dictionaries);
        if (groups.length === 0) continue;
        rendered.push({
          variant,
          groups: mergeLookupGroups(groups),
        });
      }
      const totalGroups = rendered.reduce((sum, item) => sum + item.groups.length, 0);
      if (lookupVariantQuery !== term) {
        lookupVariantQuery = term;
        lookupSelectedVariant = '';
      }
      if (rendered.length === 0) {
        setLookupStatus(t('查無此字。', 'No code found.'));
        const empty = document.createElement('p');
        empty.className = 'empty';
        empty.textContent = t('換一個字或詞試試。', 'Try another character or word.');
        lookupResultsNode.append(empty);
      } else if (rendered.length === 1) {
        setLookupStatus(t(`找到 ${totalGroups} 組碼。`, `${totalGroups} code group(s) matched.`));
        for (const group of rendered[0]!.groups) lookupResultsNode.append(renderLookupGroup(group));
      } else {
        const signatures = rendered.map((item) => lookupGroupSignature(item.groups));
        const sameCodes = signatures.every((signature) => signature === signatures[0]);
        if (sameCodes) {
          // 雲／云、後／后 在拼音下碼相同；合併成一張卡，不要重複。
          const labels = rendered.map((item) => item.variant.text);
          const head = document.createElement('div');
          head.className = 'lookup-combined-head';
          const name = document.createElement('span');
          name.className = 'lookup-combined-name';
          name.textContent = labels.join('／');
          const tag = document.createElement('span');
          tag.className = 'lookup-variant-tag';
          tag.textContent = t('同碼', 'Same codes');
          head.append(name, tag);
          lookupResultsNode.append(head);
          setLookupStatus(
            t(
              `${rendered.length} 種寫法同碼、${rendered[0]!.groups.length} 組碼。`,
              `${rendered.length} spellings share ${rendered[0]!.groups.length} code group(s).`,
            ),
          );
          for (const group of rendered[0]!.groups) lookupResultsNode.append(renderLookupGroup(group));
        } else {
          const selected = rendered.find((item) => item.variant.text === lookupSelectedVariant)
            ?? rendered.find((item) => item.variant.preferred)
            ?? rendered[0]!;
          lookupSelectedVariant = selected.variant.text;
          const chips = document.createElement('div');
          chips.className = 'lookup-variants';
          chips.setAttribute('role', 'group');
          chips.setAttribute('aria-label', t('字形候選', 'Variant'));
          const label = document.createElement('span');
          label.className = 'lookup-variants-label';
          label.textContent = t('字形', 'Variant');
          chips.append(label);
          for (const item of rendered) {
            chips.append(renderVariantChip(item.variant, term, item.variant.text === lookupSelectedVariant));
          }
          lookupResultsNode.append(chips);
          setLookupStatus(
            t(
              `${rendered.length} 種寫法、${totalGroups} 組碼。`,
              `${rendered.length} spellings, ${totalGroups} code group(s).`,
            ),
          );
          for (const group of selected.groups) lookupResultsNode.append(renderLookupGroup(group));
        }
      }
    }
  }

  // 誠實說明沒有結果的原因：沒有原始碼表，或檔案載入失敗。
  for (const id of unsupported) {
    appendLookupNote(
      `${schemaLabel(id)}：${t('此方案沒有可查的原始碼表。', 'No source dictionary is available for this scheme.')}`,
    );
  }
  for (const item of failed) {
    appendLookupNote(
      `${schemaLabel(item.schema)}：${t('碼表載入失敗；請重新整理側邊欄再試。', 'The dictionary failed to load; reload the sidebar and try again.')}`,
      'warn',
    );
  }
}

function applyLookupQuery(): void {
  if (lookupTimer !== null) {
    window.clearTimeout(lookupTimer);
    lookupTimer = null;
  }
  lookupQuery = lookupInput.value;
  renderLookup();
}

function scheduleLookupQuery(): void {
  if (lookupTimer !== null) window.clearTimeout(lookupTimer);
  lookupTimer = window.setTimeout(() => {
    lookupTimer = null;
    lookupQuery = lookupInput.value;
    renderLookup();
  }, 200);
}

function applySymbolSearch(): void {
  searchQuery = searchNode.value;
  renderSymbols();
}

/**
 * 符號搜尋的輸入防抖。renderSymbols() 每次都會 replaceChildren 重建分類列與
 * 符號列，逐鍵重建在大分類（標點數十個）上會明顯卡；和查碼輸入一致用 150ms。
 */
function scheduleSymbolSearch(): void {
  if (searchTimer !== null) window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    searchTimer = null;
    applySymbolSearch();
  }, 150);
}

function render(): void {
  applyTheme();
  renderChrome();
  renderConnection();
  renderSchemaSelect();
  renderMode();
  renderTabs();
  renderNote();
  renderKeyboard();
  if (panelTab === 'numbers') renderNumpad();
  else if (panelTab === 'symbols') renderSymbols();
  else if (panelTab === 'emoji') renderEmoji();
  else if (panelTab === 'lookup') void ensureLookupLoaded();
}

function renderAvailability(): void {
  for (const button of keyButtons) button.disabled = !canUse();
  for (const button of numberButtons) button.disabled = !canUse();
  for (const button of symbolButtons) button.disabled = !canUse();
  renderNote();
  renderEmojiStatus();
}

function applyState(next: AssistState): void {
  state = next;
  connected = true;
  pendingSchema = null;
}

async function refresh(): Promise<void> {
  const seq = ++refreshSeq;
  refreshButton.classList.add('is-busy');
  app.setAttribute('aria-busy', 'true');
  try {
    const tab = await resolveActiveTab();
    if (seq !== refreshSeq) return;

    if (tab?.id !== activeTabId) {
      state = null;
      connected = false;
      pendingSchema = null;
      selectSignature = '\u0000';
    }
    activeTabId = typeof tab?.id === 'number' ? tab.id : undefined;
    activeUrl = tab?.url;

    if (activeTabId === undefined) {
      connected = false;
      state = null;
      render();
      return;
    }

    const next = normalizeState(
      await sendToTab<unknown>({ target: 'rime-content', type: 'assist-state' }),
    );
    if (seq !== refreshSeq) return;
    if (!next) {
      connected = false;
      state = null;
      render();
      return;
    }
    applyState(next);
    render();
  } finally {
    if (seq === refreshSeq) {
      scanned = true;
      refreshButton.classList.remove('is-busy');
      app.setAttribute('aria-busy', 'false');
    }
  }
}

// ── 使用者動作 ────────────────────────────────────────────────────────────

async function pressKey(key: KeyDef): Promise<void> {
  if (!canUse()) {
    renderAvailability();
    return;
  }
  // 送出前記下目標分頁：await 期間使用者可能切分頁，
  // 晚到的回應屬於舊分頁，套上去會蓋掉新分頁的狀態。
  const tabId = activeTabId;
  const response = await sendToTab<AssistResponse>({
    target: 'rime-content',
    type: 'assist-key',
    key,
  });
  // 送出期間已切到別的分頁：丟掉舊分頁的回應，畫面交給 refresh()。
  if (tabId !== activeTabId) return;
  const next = normalizeState(response?.state);
  if (next) {
    applyState(next);
    renderSchemaSelect();
    renderAvailability();
  }
  if (response?.ok === false) {
    flashNote(
      t('按鍵沒有送出：請先點一下網頁的輸入框。', 'The key was not sent: click a text field first.'),
      true,
    );
  }
}

async function insertSymbol(symbol: string): Promise<void> {
  if (!canUse()) {
    renderAvailability();
    return;
  }
  // 送出前記下目標分頁：await 期間使用者可能切分頁，
  // 晚到的回應屬於舊分頁，套上去會蓋掉新分頁的狀態。
  const tabId = activeTabId;
  const response = await sendToTab<AssistResponse>({
    target: 'rime-content',
    type: 'assist-insert',
    text: symbol,
  });
  // 送出期間已切到別的分頁：丟掉舊分頁的回應，畫面交給 refresh()。
  if (tabId !== activeTabId) return;
  const next = normalizeState(response?.state);
  if (next) {
    applyState(next);
    renderAvailability();
  }
  const ok = response?.ok !== false;
  setSymbolsStatus(
    ok
      ? t(`已插入「${symbol}」。`, `Inserted “${symbol}”.`)
      : t('插入失敗：請先點一下網頁輸入框。', 'Insertion failed: click a text field first.'),
    !ok,
  );
  if (ok) liveNode.textContent = t(`已插入「${symbol}」。`, `Inserted “${symbol}”.`);
}

async function changeSchema(id: string): Promise<void> {
  if (!id || !state || id === state.schema) return;
  // 送出前記下目標分頁：await 期間使用者可能切分頁，
  // 晚到的回應屬於舊分頁，套上去會蓋掉新分頁的狀態。
  const tabId = activeTabId;
  pendingSchema = id;
  busy = true;
  renderSchemaSelect();
  const response = await sendToTab<AssistResponse>({
    target: 'rime-content',
    type: 'assist-schema',
    schema: id,
  });
  busy = false;
  // 送出期間已切到別的分頁：丟掉舊分頁的回應，新分頁的畫面交給 refresh()。
  if (tabId !== activeTabId) {
    pendingSchema = null;
    return;
  }
  const next = normalizeState(response?.state);
  if (!next) {
    pendingSchema = null;
    renderSchemaSelect();
    flashNote(
      t('切換方案失敗：請確認這個分頁還連著 Rime。', 'Could not switch schemes: this tab is not connected to Rime.'),
      true,
    );
    await refresh();
    return;
  }
  applyState(next);
  render();
  flashNote(t(`已切換到「${next.label}」。`, `Switched to “${next.label}”.`));
  liveNode.textContent = t(`已切換到「${next.label}」。`, `Switched to “${next.label}”.`);
}

function setTab(next: PanelTab): void {
  panelTab = next;
  renderChrome();
  renderTabs();
  renderNote();
  if (next === 'numbers') {
    renderNumpad();
    return;
  }
  if (next === 'symbols') {
    if (symbolsLoad === 'idle') void loadSymbols();
    else renderSymbols();
    return;
  }
  if (next === 'emoji') {
    renderEmoji();
    return;
  }
  if (next === 'lookup') {
    void ensureLookupLoaded();
    return;
  }
  renderKeyboard();
}

// ── 啟動 ──────────────────────────────────────────────────────────────────

async function adoptHashTab(): Promise<void> {
  const raw = new URLSearchParams(location.hash.replace(/^#/, '')).get('tab');
  if (!raw || !/^\d+$/.test(raw)) return;
  preferredTabId = Number(raw);
  const tab = (await browser.tabs.get(preferredTabId).catch(() => null)) as TabLike | null;
  if (tab && typeof tab.windowId === 'number') trackedWindowId = tab.windowId;
}

refreshButton.addEventListener('click', () => void refresh());
widthToggle.addEventListener('click', () => {
  const full = Boolean(state?.fullShape) || !Boolean(state?.asciiPunct);
  void setSidebarFullShape(!full);
});
modeZh.addEventListener('click', () => void setSidebarMode(false));
modeEn.addEventListener('click', () => void setSidebarMode(true));
/**
 * 側邊欄開著時，實體鍵盤也應該能用：焦點在 sidebar 的空白／按鈕上時，
 * 把字母、數字、Backspace、Enter、Space 轉給目前分頁；第一次送出後
 * content script 會把焦點還給頁面輸入框，之後就由頁面直接收鍵。
 * 搜尋框、方案選單、emoji picker 裡的輸入要留給自己，不能轉走。
 */
document.addEventListener('keydown', (event) => {
  if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
  const path = event.composedPath();
  if (path.some((node) => node instanceof Element && (
    node.matches('input, textarea, select, [contenteditable="true"]')
    || node.tagName === 'EMOJI-PICKER'
  ))) return;
  if (!connected || !state?.enabled || !state.canInsert) return;
  const key = event.key;
  const printable = key.length === 1;
  if (!printable && key !== 'Backspace' && key !== 'Enter' && key !== ' ') return;
  // 按鈕上的 Space／Enter 是啟動按鈕，不要當成輸入。
  if ((key === ' ' || key === 'Enter') && event.target instanceof Element && event.target.closest('button')) return;
  event.preventDefault();
  event.stopPropagation();
  void pressKey({
    key,
    code: event.code || (printable ? `Key${key.toUpperCase()}` : key),
    label: key,
  });
}, true);
tabKeyboard.addEventListener('click', () => setTab('keyboard'));
tabNumbers.addEventListener('click', () => setTab('numbers'));
tabSymbols.addEventListener('click', () => setTab('symbols'));
tabEmoji.addEventListener('click', () => setTab('emoji'));
tabLookup.addEventListener('click', () => setTab('lookup'));
schemaSelect.addEventListener('change', () => void changeSchema(schemaSelect.value));

searchNode.addEventListener('input', () => {
  // 先更新清除鈕，篩選結果等打到一個段落再畫（見 scheduleSymbolSearch）。
  clearButton.hidden = searchNode.value.length === 0;
  scheduleSymbolSearch();
});
searchNode.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
  // Enter 直接套用目前輸入，不用等防抖。
  event.preventDefault();
  applySymbolSearch();
});
clearButton.addEventListener('click', () => {
  if (searchTimer !== null) {
    window.clearTimeout(searchTimer);
    searchTimer = null;
  }
  searchQuery = '';
  searchNode.value = '';
  clearButton.hidden = true;
  renderSymbols();
  searchNode.focus();
});

lookupInput.addEventListener('input', () => {
  lookupClear.hidden = lookupInput.value.length === 0;
  scheduleLookupQuery();
});
lookupInput.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  applyLookupQuery();
});
lookupClear.addEventListener('click', () => {
  lookupInput.value = '';
  lookupQuery = '';
  lookupClear.hidden = true;
  if (lookupTimer !== null) {
    window.clearTimeout(lookupTimer);
    lookupTimer = null;
  }
  renderLookup();
  lookupInput.focus();
});

browser.tabs.onActivated.addListener((info) => {
  if (typeof info.tabId === 'number' && info.tabId === activeTabId) return;
  if (trackedWindowId !== undefined && info.windowId !== trackedWindowId) return;
  void refresh();
});

browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (tabId !== activeTabId) return;
  if (changeInfo.status !== 'complete' && !changeInfo.url) return;
  void refresh();
});

browser.tabs.onRemoved.addListener(() => {
  void refresh();
});

// 沒有 windows API 時就只跟目前分頁。
if (browser.windows?.onFocusChanged) {
  browser.windows.onFocusChanged.addListener((windowId) => {
    if (windowId === browser.windows.WINDOW_ID_NONE) return;
    if (windowId === trackedWindowId) {
      void refresh();
      return;
    }
    void (async () => {
      const win = (await browser.windows.get(windowId, { populate: true }).catch(() => null)) as
        | { type?: string; tabs?: TabLike[] }
        | null;
      if (!win || win.type !== 'normal') return;
      const tab = win.tabs?.find((item) => item.active);
      if (!tab || typeof tab.id !== 'number') return;
      trackedWindowId = windowId;
      void refresh();
    })();
  });
}

browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (!changes.settings && !changes.customSchemas) return;
  void getSettings()
    .then((next) => {
      settings = next;
      language = resolveLanguage(next.language);
      applyTheme();
      renderChrome();
      void refresh();
    })
    .catch(() => undefined);
});

// content script 在 focusin／方案切換時會廣播；側邊欄收到就同步，不必輪詢。
browser.runtime.onMessage.addListener((message, sender) => {
  if (!message || typeof message !== 'object') return;
  const payload = message as { target?: string; type?: string; state?: unknown };
  if (payload.target !== 'rime-assist' || payload.type !== 'assist-state') return;
  const senderTabId = (sender as { tab?: { id?: number } } | undefined)?.tab?.id;
  if (senderTabId === undefined || senderTabId !== activeTabId) return;
  const next = normalizeState(payload.state);
  if (!next) return;
  applyState(next);
  render();
});

window.addEventListener('focus', () => {
  void refresh();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refresh();
});

if (typeof window.matchMedia === 'function') {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (settings?.theme === 'auto') applyTheme();
  });
}

void (async () => {
  settings = await getSettings().catch(() => null);
  await loadCustomLabels();
  language = resolveLanguage(settings?.language);
  applyTheme();
  setTab('keyboard');
  render();
  await adoptHashTab();
  await refresh();
})();
