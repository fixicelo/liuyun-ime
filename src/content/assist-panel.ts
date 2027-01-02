import { resolveLanguage, translateText, type Language } from '../lib/i18n';
import { schemaLabel } from '../lib/settings';
import {
  filterSymbolCategories,
  parseSymbolCategories,
  symbolCount,
  type SymbolCategory,
} from '../lib/symbols';
import {
  keyboardLayoutForSchema,
  virtualKeyboardRows,
  type KeyboardLayout,
  type KeyDef,
} from '../lib/keymap';
import type { CaretRect } from './editor';
import { mountInTopLayer, lower, raise } from './top-layer';

// Vite 的 ?raw：把 repo 裡的 symbols.yaml 原樣包進 content bundle。
// content script 的 fetch 需要 web_accessible_resources（這裡不能改 manifest），
// 所以執行時先試 fetch；失敗就用這份同檔案的內嵌備援，符號永遠不會開天窗。
import symbolsYamlText from '../../public/engine/prelude/symbols.yaml?raw';

export interface AssistPanelHandlers {
  /** 目前方案；用來決定 QWERTY／注音／倉頡標籤。 */
  getSchema: () => string;
  /** 這個分頁真正可用的方案（已排除 aux）；只有一個時下拉選單會變灰。 */
  getSchemas: () => string[];
  /** 自訂方案名稱在 storage，不在 catalog；沒有提供時只用 schemaLabel()。 */
  getSchemaLabels?: () => Record<string, string>;
  /** 換方案：沿用 IME 既有的 switchSchema()，不要在這裡直接碰設定。 */
  onSchema: (id: string) => void;
  /** settings.language；面板只分繁中與英文。 */
  getLanguage: () => string | undefined;
  /** 已解析的 theme（auto 會依 prefers-color-scheme 變成 light／dark）。 */
  getTheme: () => 'light' | 'dark';
  /** 插入 caret 的位置（hoisted 時已是 top document 座標）。 */
  getAnchor: () => CaretRect | null;
  /** 面板宿主要追隨的 top layer 祖先。 */
  getTopLayerAnchor: () => Element | null;
  /** 現在有沒有可以送鍵／插入的 editable。 */
  canInsert: () => boolean;
  onKey: (key: KeyDef) => void;
  onInsert: (text: string) => boolean;
  /** 面板內的搜尋框拿到焦點後，關閉時把焦點還給原本輸入框。 */
  onRestoreFocus: () => void;
  /** engine/prelude/symbols.yaml 的 runtime URL。 */
  symbolsUrl: string;
}

type Tab = 'keyboard' | 'symbols';
type LoadState = 'idle' | 'loading' | 'ready' | 'error';

const HOST_STYLE = `
:host {
  all: initial;
  position: fixed;
  inset: 0;
  margin: 0;
  padding: 0;
  border: 0;
  width: auto;
  height: auto;
  background: transparent;
  overflow: visible;
  pointer-events: none;
  z-index: 2147483647;
}
:host(:popover-open) { display: block; }
.wrap {
  --ap-bg: #ffffff;
  --ap-fg: #1f2328;
  --ap-muted: #5b6673;
  --ap-line: #e2e8f0;
  --ap-line-strong: #c3ccd8;
  --ap-soft: #f1f5f9;
  --ap-hover: #f5f8fc;
  --ap-accent: #1f6feb;
  --ap-accent-soft: #eaf1ff;
  --ap-on-accent: #ffffff;
  --ap-danger: #cf222e;
  position: fixed;
  display: flex;
  flex-direction: column;
  width: min(560px, calc(100vw - 20px));
  max-height: min(74vh, 640px);
  overflow: hidden;
  color: var(--ap-fg);
  background: var(--ap-bg);
  border: 1px solid var(--ap-line-strong);
  border-radius: 12px;
  box-shadow: 0 20px 54px rgba(15, 23, 42, .26), 0 2px 8px rgba(15, 23, 42, .14);
  font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Microsoft JhengHei", "Noto Sans CJK TC", sans-serif;
  pointer-events: auto;
  opacity: 0;
  transform: translateY(-4px);
  transition: opacity .1s ease, transform .1s ease;
}
:host([data-theme="dark"]) .wrap {
  --ap-bg: #191e26;
  --ap-fg: #e6edf3;
  --ap-muted: #a8b3c2;
  --ap-line: #2f3a47;
  --ap-line-strong: #465365;
  --ap-soft: #222a35;
  --ap-hover: #222a35;
  --ap-accent: #6aa5fb;
  --ap-accent-soft: #1e3350;
  --ap-on-accent: #0b1220;
  --ap-danger: #ff7b72;
  box-shadow: 0 20px 54px rgba(0, 0, 0, .55), 0 2px 8px rgba(0, 0, 0, .4);
}
.wrap.is-open { opacity: 1; transform: none; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 9px 10px 8px;
  border-bottom: 1px solid var(--ap-line);
}
.title-wrap { display: grid; gap: 1px; flex: 1 1 auto; min-width: 0; overflow: hidden; }
.title { font-size: 13.5px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.subtitle { color: var(--ap-muted); font-size: 10.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.schema-pick { flex: 0 1 122px; min-width: 84px; }
.schema-select {
  width: 100%;
  min-height: 28px;
  padding: 3px 5px;
  color: var(--ap-fg);
  background: var(--ap-bg);
  border: 1px solid var(--ap-line-strong);
  border-radius: 6px;
  font: inherit;
  font-size: 11.5px;
}
.schema-select:hover:not(:disabled) { border-color: var(--ap-accent); }
.schema-select:disabled { color: var(--ap-muted); background: var(--ap-soft); }
.tabs { display: flex; gap: 2px; padding: 2px; margin-left: auto; background: var(--ap-soft); border-radius: 7px; }
.tab {
  min-height: 28px;
  padding: 3px 8px;
  color: var(--ap-muted);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  background: transparent;
  border: 0;
  border-radius: 5px;
  cursor: pointer;
}
.tab:hover { color: var(--ap-fg); }
.tab[aria-selected="true"] { color: var(--ap-on-accent); background: var(--ap-accent); font-weight: 650; }
.close {
  flex: none;
  min-width: 28px;
  min-height: 28px;
  padding: 0 4px;
  color: var(--ap-muted);
  font-size: 18px;
  line-height: 1;
  background: transparent;
  border: 0;
  border-radius: 6px;
  cursor: pointer;
}
.close:hover { color: var(--ap-fg); background: var(--ap-soft); }
.note {
  margin: 0;
  padding: 7px 12px;
  color: var(--ap-muted);
  font-size: 11.5px;
  border-bottom: 1px solid var(--ap-line);
  background: var(--ap-soft);
}
.note.is-warn { color: var(--ap-danger); }
.panel { min-height: 0; overflow: auto; padding: 10px; }
.kbd-caption {
  display: flex;
  align-items: baseline;
  gap: 7px;
  margin: 0 1px 7px;
  color: var(--ap-muted);
  font-size: 11px;
}
.kbd-caption strong { color: var(--ap-fg); font-size: 11.5px; }
.keyboard { display: grid; gap: 5px; }
.krow { display: flex; gap: 5px; }
.kkey {
  position: relative;
  flex: 1 1 0;
  min-width: 0;
  height: 41px;
  padding: 1px 2px;
  color: var(--ap-fg);
  background: var(--ap-soft);
  border: 1px solid var(--ap-line);
  border-radius: 6px;
  box-shadow: 0 1px 0 var(--ap-line-strong);
  font: inherit;
  cursor: pointer;
  transition: background .08s ease, transform .06s ease;
}
.kkey:hover { background: var(--ap-hover); border-color: var(--ap-line-strong); }
.kkey:active { transform: translateY(1px); box-shadow: none; }
.kkey .main { display: block; font-size: 16px; font-weight: 650; line-height: 1.05; }
.kkey .hint {
  position: absolute;
  top: 3px;
  left: 4px;
  color: var(--ap-muted);
  font-size: 8.5px;
  line-height: 1;
}
.kkey.is-action, .kkey.is-space { font-size: 10.5px; font-weight: 650; letter-spacing: .01em; }
.kkey.is-action .main, .kkey.is-space .main { font-size: 11px; }
.kkey:disabled, .symbol:disabled { opacity: .42; cursor: not-allowed; }
.kkey:disabled:active { transform: none; }
.symbols-head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.search-wrap { position: relative; flex: 1; min-width: 0; }
.search {
  width: 100%;
  min-height: 32px;
  padding: 5px 28px 5px 9px;
  color: var(--ap-fg);
  background: var(--ap-bg);
  border: 1px solid var(--ap-line-strong);
  border-radius: 7px;
  font: inherit;
  font-size: 12.5px;
  outline: none;
}
.search:focus { border-color: var(--ap-accent); box-shadow: 0 0 0 2px var(--ap-accent-soft); }
.clear {
  position: absolute;
  top: 50%;
  right: 3px;
  transform: translateY(-50%);
  min-width: 24px;
  min-height: 24px;
  color: var(--ap-muted);
  background: transparent;
  border: 0;
  border-radius: 5px;
  font-size: 15px;
  line-height: 1;
  cursor: pointer;
}
.clear:hover { color: var(--ap-fg); background: var(--ap-soft); }
.cat-tabs {
  display: flex;
  gap: 4px;
  margin: 0 -1px 8px;
  padding: 0 1px 2px;
  overflow-x: auto;
  scrollbar-width: thin;
}
.cat-tab {
  flex: none;
  min-height: 28px;
  padding: 3px 8px;
  color: var(--ap-muted);
  background: transparent;
  border: 1px solid var(--ap-line);
  border-radius: 999px;
  font: inherit;
  font-size: 11px;
  white-space: nowrap;
  cursor: pointer;
}
.cat-tab strong { color: var(--ap-fg); font-weight: 650; }
.cat-tab:hover { border-color: var(--ap-line-strong); color: var(--ap-fg); }
.cat-tab[aria-selected="true"] { color: var(--ap-on-accent); background: var(--ap-accent); border-color: var(--ap-accent); }
.cat-tab[aria-selected="true"] strong { color: inherit; }
.symbols-status { min-height: 16px; margin: 0 1px 7px; color: var(--ap-muted); font-size: 11px; }
.symbols-status.is-error { color: var(--ap-danger); }
.symbols-list { display: grid; gap: 12px; }
.symbol-group-head {
  display: flex;
  align-items: baseline;
  gap: 7px;
  margin: 0 1px 5px;
  min-width: 0;
}
.symbol-key { color: var(--ap-accent); font-size: 11px; font-variant-numeric: tabular-nums; }
.symbol-label { color: var(--ap-fg); font-size: 11.5px; font-weight: 650; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.symbol-total { margin-left: auto; color: var(--ap-muted); font-size: 10.5px; white-space: nowrap; }
.symbol-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(42px, 1fr)); gap: 5px; }
.symbol {
  min-width: 0;
  min-height: 40px;
  padding: 2px;
  color: var(--ap-fg);
  background: var(--ap-soft);
  border: 1px solid var(--ap-line);
  border-radius: 6px;
  font: inherit;
  font-size: 20px;
  line-height: 1.15;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.symbol:hover { background: var(--ap-hover); border-color: var(--ap-line-strong); }
.symbol.is-long { font-size: 12px; }
.empty { padding: 18px 4px; color: var(--ap-muted); text-align: center; font-size: 12px; }
.live { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.wrap :is(button, input, select):focus-visible { outline: 2px solid var(--ap-accent); outline-offset: 1px; }
@media (prefers-reduced-motion: reduce) { .wrap { transition: none; } .kkey { transition: none; } }
`;

function element<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class RimeAssistPanel {
  private readonly doc: Document;
  private readonly frameDoc: Document;
  private readonly view: Window;
  private readonly host: HTMLDivElement;
  private readonly shadow: ShadowRoot;
  private readonly wrap: HTMLDivElement;
  private readonly title: HTMLDivElement;
  private readonly subtitle: HTMLDivElement;
  private readonly schemaSelect: HTMLSelectElement;
  private readonly tabKeyboard: HTMLButtonElement;
  private readonly tabSymbols: HTMLButtonElement;
  private readonly closeButton: HTMLButtonElement;
  private readonly note: HTMLParagraphElement;
  private readonly keyboardPanel: HTMLElement;
  private readonly symbolsPanel: HTMLElement;
  private readonly kbdCaption: HTMLParagraphElement;
  private readonly keyboard: HTMLDivElement;
  private readonly searchWrap: HTMLDivElement;
  private readonly search: HTMLInputElement;
  private readonly clearSearch: HTMLButtonElement;
  private readonly categoryTabs: HTMLDivElement;
  private readonly symbolsStatus: HTMLParagraphElement;
  private readonly symbolsList: HTMLDivElement;
  private readonly live: HTMLParagraphElement;

  private visible = false;
  private tab: Tab = 'keyboard';
  private language: Language = 'zh-Hant';
  private layout: KeyboardLayout | null = null;
  private categories: SymbolCategory[] | null = null;
  private loadState: LoadState = 'idle';
  private activeCategory: string | null = null;
  private query = '';
  private targetAvailable = false;
  private keyButtons: HTMLButtonElement[] = [];
  private lastAnchor: CaretRect | null = null;
  private repositionFrame: number | null = null;
  private symbolButtons: HTMLButtonElement[] = [];
  private schemaSignature = '';
  private pendingSchema: string | null = null;

  constructor(
    private readonly handlers: AssistPanelHandlers,
    doc: Document = document,
  ) {
    this.doc = doc;
    this.frameDoc = document;
    this.view = doc.defaultView ?? window;

    this.host = doc.createElement('div');
    this.host.id = 'rime-assist-panel';
    this.host.setAttribute('popover', 'manual');
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const style = doc.createElement('style');
    style.textContent = HOST_STYLE;

    this.wrap = element(doc, 'div', 'wrap');
    this.wrap.setAttribute('role', 'dialog');
    this.wrap.setAttribute('aria-modal', 'false');
    this.wrap.setAttribute('aria-label', '輸入輔助');

    const head = element(doc, 'div', 'head');
    const titleWrap = element(doc, 'div', 'title-wrap');
    this.title = element(doc, 'div', 'title', '輸入輔助');
    this.subtitle = element(doc, 'div', 'subtitle', '');
    titleWrap.append(this.title, this.subtitle);

    // 方案下拉：和側邊欄共用同一份 enabledSchemas；切換走 handlers.onSchema，
    // 不直接寫 settings（網站覆寫、引擎 session 都交給 RimeIme）。
    const schemaPick = element(doc, 'div', 'schema-pick');
    this.schemaSelect = element(doc, 'select', 'schema-select');
    this.schemaSelect.setAttribute('aria-label', '輸入方案');
    this.schemaSelect.addEventListener('change', () => {
      const id = this.schemaSelect.value;
      if (!id) return;
      this.pendingSchema = id;
      this.handlers.onSchema(id);
    });
    schemaPick.append(this.schemaSelect);

    const tabs = element(doc, 'div', 'tabs');
    tabs.setAttribute('role', 'tablist');
    this.tabKeyboard = element(doc, 'button', 'tab', '鍵盤');
    this.tabSymbols = element(doc, 'button', 'tab', '符號');
    for (const button of [this.tabKeyboard, this.tabSymbols]) {
      button.type = 'button';
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', 'false');
    }
    this.tabKeyboard.dataset.tab = 'keyboard';
    this.tabSymbols.dataset.tab = 'symbols';
    this.tabKeyboard.addEventListener('click', () => this.setTab('keyboard'));
    this.tabSymbols.addEventListener('click', () => this.setTab('symbols'));
    tabs.append(this.tabKeyboard, this.tabSymbols);

    this.closeButton = element(doc, 'button', 'close', '×');
    this.closeButton.type = 'button';
    this.closeButton.setAttribute('aria-label', '關閉');
    this.closeButton.addEventListener('click', () => this.hide());
    head.append(titleWrap, schemaPick, tabs, this.closeButton);

    this.note = element(doc, 'p', 'note', '');
    this.note.setAttribute('role', 'status');

    this.keyboardPanel = element(doc, 'section', 'panel');
    this.keyboardPanel.dataset.panel = 'keyboard';
    this.kbdCaption = element(doc, 'p', 'kbd-caption');
    this.keyboard = element(doc, 'div', 'keyboard');
    this.keyboardPanel.append(this.kbdCaption, this.keyboard);

    this.symbolsPanel = element(doc, 'section', 'panel');
    this.symbolsPanel.dataset.panel = 'symbols';
    this.symbolsPanel.hidden = true;
    const symbolsHead = element(doc, 'div', 'symbols-head');
    this.searchWrap = element(doc, 'div', 'search-wrap');
    this.search = element(doc, 'input', 'search');
    this.search.type = 'search';
    this.search.setAttribute('aria-label', '搜尋符號或分類');
    this.search.autocomplete = 'off';
    this.search.spellcheck = false;
    this.search.addEventListener('input', () => {
      this.query = this.search.value;
      this.clearSearch.hidden = this.query.length === 0;
      this.renderSymbols();
    });
    this.clearSearch = element(doc, 'button', 'clear', '×');
    this.clearSearch.type = 'button';
    this.clearSearch.setAttribute('aria-label', '清除搜尋');
    this.clearSearch.hidden = true;
    this.clearSearch.addEventListener('click', () => {
      this.query = '';
      this.search.value = '';
      this.clearSearch.hidden = true;
      this.renderSymbols();
    });
    this.searchWrap.append(this.search, this.clearSearch);
    symbolsHead.append(this.searchWrap);
    this.categoryTabs = element(doc, 'div', 'cat-tabs');
    this.categoryTabs.setAttribute('role', 'tablist');
    this.categoryTabs.setAttribute('aria-label', '符號分類');
    this.symbolsStatus = element(doc, 'p', 'symbols-status', '');
    this.symbolsStatus.setAttribute('role', 'status');
    this.symbolsList = element(doc, 'div', 'symbols-list');
    this.symbolsPanel.append(symbolsHead, this.categoryTabs, this.symbolsStatus, this.symbolsList);

    this.live = element(doc, 'p', 'live', '');
    this.live.setAttribute('role', 'status');
    this.live.setAttribute('aria-live', 'polite');

    this.wrap.append(head, this.note, this.keyboardPanel, this.symbolsPanel, this.live);
    this.shadow.append(style, this.wrap);

    // 點按鍵不要搶走網頁輸入框的焦點；搜尋框例外，它本來就需要焦點。
    this.wrap.addEventListener('pointerdown', (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest('button')) event.preventDefault();
    });
    this.wrap.addEventListener('keydown', (event) => {
      // 搜尋框的按鍵不要冒泡回網頁（例如網站的 / 快速搜尋）。
      if (event.key === 'Escape') return;
      event.stopPropagation();
    });

    this.host.addEventListener('toggle', this.onToggle);
    this.doc.addEventListener('pointerdown', this.onDocPointerDown, true);
    this.doc.addEventListener('keydown', this.onDocKeyDown, true);
    this.doc.addEventListener('focusin', this.onFocusChange, true);
    this.doc.addEventListener('focusout', this.onFocusChange, true);
    this.doc.addEventListener('scroll', this.onViewportChange, true);
    this.view.addEventListener('resize', this.onViewportChange);
    if (this.frameDoc !== this.doc) {
      this.frameDoc.addEventListener('pointerdown', this.onDocPointerDown, true);
      this.frameDoc.addEventListener('keydown', this.onDocKeyDown, true);
      this.frameDoc.addEventListener('focusin', this.onFocusChange, true);
      this.frameDoc.addEventListener('focusout', this.onFocusChange, true);
      this.frameDoc.addEventListener('scroll', this.onViewportChange, true);
      this.frameDoc.defaultView?.addEventListener('resize', this.onViewportChange);
    }
    // 宿主延後到第一次 show() 才接進文件：content script 在 document_start 就跑了。
  }

  get isOpen(): boolean {
    return this.visible;
  }

  /** 這個事件是不是從面板（含 shadow 內）發出的。 */
  ownsEvent(event: Event): boolean {
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
    return path.includes(this.host);
  }

  /** 節點是否在面板內；focusout 的 relatedTarget 會是 shadow 宿主，不會有 composedPath。 */
  ownsNode(node: Node | null | undefined): boolean {
    if (!node) return false;
    if (node === this.host) return true;
    const root = node.getRootNode();
    return root === this.shadow;
  }

  focusIsInside(): boolean {
    const active = this.shadow.activeElement ?? this.doc.activeElement;
    return this.ownsNode(active);
  }

  show(anchor?: CaretRect | null): boolean {
    if (!this.doc.documentElement) return false;
    this.lastAnchor = anchor ?? this.handlers.getAnchor() ?? this.lastAnchor;
    this.pendingSchema = null;
    this.applyEnvironment();
    this.host.style.display = 'block';

    const moved = mountInTopLayer(this.host, this.doc, this.handlers.getTopLayerAnchor());
    raise(this.host, { reorder: moved });
    if (!this.host.isConnected) {
      this.host.style.display = 'none';
      return false;
    }

    if (!this.visible) {
      this.visible = true;
      this.wrap.classList.remove('is-open');
      this.setTab(this.tab);
      this.updateTarget();
      if (this.loadState === 'idle') void this.loadSymbols();
    } else {
      this.refresh();
    }

    // 不用 rAF 才加 class：popup 關閉時 content page 可能還是 hidden，
    // rAF 會停住，面板看起來就「開了但沒顯示」。
    this.wrap.classList.add('is-open');
    this.place(this.lastAnchor);
    this.live.textContent = this.t('輸入輔助已開啟：Esc 關閉。', 'Input assist opened: press Esc to close.');
    return true;
  }

  hide(restoreFocus = true): void {
    if (!this.visible) return;
    const focusInside = this.focusIsInside();
    this.visible = false;
    this.wrap.classList.remove('is-open');
    this.host.style.display = 'none';
    this.live.textContent = '';
    lower(this.host);
    if (restoreFocus && focusInside) this.handlers.onRestoreFocus();
  }

  toggle(anchor?: CaretRect | null): boolean {
    if (this.visible) {
      this.hide();
      return false;
    }
    return this.show(anchor);
  }

  /**
   * 候選窗開／關或 caret 移動時重新貼齊；面板沒開就什麼都不做。
   * 呼叫端已經量過 caret 時可以直接傳進來，省掉再一次 caret 量測。
   */
  reposition(anchor?: CaretRect | null): void {
    if (!this.visible) return;
    this.lastAnchor = anchor ?? this.handlers.getAnchor() ?? this.lastAnchor;
    this.place(this.lastAnchor);
  }

  /** 設定／方案／語言變更時由 IME 呼叫；面板沒開就只留在下次 show() 套用。 */
  refresh(): void {
    if (!this.visible) return;
    this.applyEnvironment();
    this.updateTarget();
    this.renderSymbols();
    this.place(this.lastAnchor ?? this.handlers.getAnchor());
  }

  destroy(): void {
    this.visible = false;
    this.host.remove();
    this.doc.removeEventListener('pointerdown', this.onDocPointerDown, true);
    this.doc.removeEventListener('keydown', this.onDocKeyDown, true);
    this.doc.removeEventListener('focusin', this.onFocusChange, true);
    this.doc.removeEventListener('focusout', this.onFocusChange, true);
    this.doc.removeEventListener('scroll', this.onViewportChange, true);
    this.view.removeEventListener('resize', this.onViewportChange);
    if (this.frameDoc !== this.doc) {
      this.frameDoc.removeEventListener('pointerdown', this.onDocPointerDown, true);
      this.frameDoc.removeEventListener('keydown', this.onDocKeyDown, true);
      this.frameDoc.removeEventListener('focusin', this.onFocusChange, true);
      this.frameDoc.removeEventListener('focusout', this.onFocusChange, true);
      this.frameDoc.removeEventListener('scroll', this.onViewportChange, true);
      this.frameDoc.defaultView?.removeEventListener('resize', this.onViewportChange);
    }
    this.host.removeEventListener('toggle', this.onToggle);
  }

  private t(zh: string, en: string): string {
    if (this.language === 'en') return en;
    // 簡中使用者也要看到簡體（translateText 對 zh-Hant 是原樣回傳）。
    return translateText(zh, this.language);
  }

  /** 方案名稱：自訂方案用 storage 的名稱，其餘用 catalog，英文介面再翻一次。 */
  private schemaDisplayLabel(id: string): string {
    const custom = this.handlers.getSchemaLabels?.()[id];
    return translateText(custom ?? schemaLabel(id), this.language);
  }

  /**
   * 方案下拉：只在清單或介面語言真的變了才重建 option，避免使用者的
   * 選單開著時被 refresh() 抽換掉。pendingSchema 讓切換當下先停在選取值，
   * 等 IME 把 settings 寫回來、refresh() 看到新方案後再交棒。
   */
  private updateSchemaSelect(current: string): void {
    let schemas = this.handlers.getSchemas();
    if (!schemas.includes(current)) schemas = [current, ...schemas];
    const labels = this.handlers.getSchemaLabels?.() ?? {};
    const signature = `${this.language}::${schemas.join('|')}::${schemas
      .map((id) => labels[id] ?? id)
      .join('|')}`;
    if (signature !== this.schemaSignature) {
      this.schemaSignature = signature;
      this.schemaSelect.replaceChildren();
      for (const id of schemas) {
        const option = element(this.doc, 'option');
        option.value = id;
        option.textContent = this.schemaDisplayLabel(id);
        this.schemaSelect.append(option);
      }
    }
    if (this.pendingSchema && current === this.pendingSchema) this.pendingSchema = null;
    const value = this.pendingSchema ?? current;
    if (Array.from(this.schemaSelect.options).some((option) => option.value === value)) {
      this.schemaSelect.value = value;
    }
    this.schemaSelect.disabled = schemas.length <= 1;
    this.schemaSelect.setAttribute('aria-label', this.t('輸入方案', 'Input scheme'));
    this.schemaSelect.title =
      schemas.length <= 1
        ? this.t('這個分頁只有一個可用方案', 'Only one scheme is available on this page')
        : this.t('切換輸入方案', 'Switch input scheme');
  }

  private applyEnvironment(): void {
    this.language = resolveLanguage(this.handlers.getLanguage());
    this.host.dataset.theme = this.handlers.getTheme();
    const schema = this.handlers.getSchema();
    const layout = keyboardLayoutForSchema(schema);

    this.wrap.setAttribute('aria-label', this.t('輸入輔助', 'Input assist'));
    this.title.textContent = this.t('輸入輔助', 'Input assist');
    this.subtitle.textContent = this.schemaDisplayLabel(schema);
    this.subtitle.title = schema;
    this.updateSchemaSelect(schema);
    this.tabKeyboard.textContent = this.t('鍵盤', 'Keyboard');
    this.tabSymbols.textContent = this.t('符號', 'Symbols');
    this.tabKeyboard.setAttribute('aria-selected', String(this.tab === 'keyboard'));
    this.tabSymbols.setAttribute('aria-selected', String(this.tab === 'symbols'));
    this.keyboardPanel.setAttribute('aria-label', this.t('虛擬鍵盤', 'Virtual keyboard'));
    this.symbolsPanel.setAttribute('aria-label', this.t('符號', 'Symbols'));
    this.categoryTabs.setAttribute('aria-label', this.t('符號分類', 'Symbol categories'));
    this.closeButton.setAttribute('aria-label', this.t('關閉', 'Close'));
    this.search.placeholder = this.t('搜尋符號或分類…', 'Search symbols or categories…');
    this.search.setAttribute('aria-label', this.t('搜尋符號或分類', 'Search symbols or categories'));
    this.clearSearch.setAttribute('aria-label', this.t('清除搜尋', 'Clear search'));

    if (layout !== this.layout) {
      this.layout = layout;
      this.renderKeyboard(layout);
    }
    this.updateCaption();
  }

  private updateCaption(): void {
    if (this.layout === 'bopomofo') {
      this.kbdCaption.replaceChildren(
        element(this.doc, 'strong', undefined, this.t('注音鍵盤', 'Bopomofo keyboard')),
        element(this.doc, 'span', undefined, this.t('標籤是注音，送出的仍是實體鍵。', 'Labels are Zhuyin; physical keys are sent.')),
      );
      return;
    }
    if (this.layout === 'cangjie') {
      this.kbdCaption.replaceChildren(
        element(this.doc, 'strong', undefined, this.t('倉頡字根', 'Cangjie roots')),
        element(this.doc, 'span', undefined, this.t('速成方案共用同一組字根鍵位。', 'Quick uses the same root keys.')),
      );
      return;
    }
    this.kbdCaption.replaceChildren(
      element(this.doc, 'strong', undefined, 'QWERTY'),
      element(this.doc, 'span', undefined, this.t('一般英文鍵盤。', 'Standard English keyboard.')),
    );
  }

  private setTab(tab: Tab): void {
    this.tab = tab;
    this.tabKeyboard.setAttribute('aria-selected', String(tab === 'keyboard'));
    this.tabSymbols.setAttribute('aria-selected', String(tab === 'symbols'));
    this.keyboardPanel.hidden = tab !== 'keyboard';
    this.symbolsPanel.hidden = tab !== 'symbols';
    if (tab === 'symbols') {
      if (this.loadState === 'idle') void this.loadSymbols();
      this.renderSymbols();
    }
    if (this.visible) this.place(this.lastAnchor);
  }

  private renderKeyboard(layout: KeyboardLayout): void {
    this.keyboard.replaceChildren();
    this.keyButtons = [];
    for (const row of virtualKeyboardRows(layout)) {
      const rowNode = element(this.doc, 'div', 'krow');
      for (const item of row.keys) {
        const button = element(this.doc, 'button', `kkey${item.kind === 'space' ? ' is-space' : item.kind === 'action' ? ' is-action' : ''}`);
        button.type = 'button';
        button.dataset.key = item.key;
        button.dataset.code = item.code;
        button.style.flexGrow = String(item.size ?? 1);
        const label = element(this.doc, 'span', 'main', item.label);
        button.append(label);
        if (item.hint) button.append(element(this.doc, 'span', 'hint', item.hint));
        const name = item.hint ? `${item.label}（${item.hint}）` : item.label;
        button.setAttribute('aria-label', name);
        button.title = name;
        button.disabled = !this.targetAvailable;
        button.addEventListener('click', () => {
          if (!this.handlers.canInsert()) {
            this.updateTarget();
            return;
          }
          this.handlers.onKey(item);
        });
        rowNode.append(button);
        this.keyButtons.push(button);
      }
      this.keyboard.append(rowNode);
    }
  }

  private updateTarget(): void {
    let available = false;
    try {
      available = this.handlers.canInsert();
    } catch {
      available = false;
    }
    this.targetAvailable = available;
    this.note.classList.toggle('is-warn', !available);
    this.note.textContent = available
      ? this.t(
          '按鍵會送到目前輸入框；面板開著時實體鍵盤仍可打字。',
          'Keys go to the focused text field; the physical keyboard still works.',
        )
      : this.t(
          '請先點一下網頁輸入框，再使用鍵盤或插入符號。',
          'Click a text field first to use the keyboard or insert symbols.',
        );
    for (const button of this.keyButtons) button.disabled = !available;
    for (const button of this.symbolButtons) button.disabled = !available;
  }

  private async loadSymbols(): Promise<void> {
    if (this.loadState === 'loading' || this.loadState === 'ready') return;
    this.loadState = 'loading';
    this.renderSymbols();

    let text = '';
    try {
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      const timer = controller ? setTimeout(() => controller.abort(), 2500) : null;
      try {
        const response = await fetch(this.handlers.symbolsUrl, {
          cache: 'force-cache',
          signal: controller?.signal,
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        text = await response.text();
      } finally {
        if (timer !== null) clearTimeout(timer);
      }
    } catch {
      // content script 沒有 web_accessible_resources 時 fetch 會被瀏覽器擋下；
      // 直接退回合約裡的同一個 YAML 檔（build 時嵌入）。
      text = symbolsYamlText;
    }

    const categories = parseSymbolCategories(text);
    if (categories.length === 0) {
      this.loadState = 'error';
      this.renderSymbols();
      return;
    }
    this.categories = categories;
    this.loadState = 'ready';
    if (!this.activeCategory || !categories.some((item) => item.key === this.activeCategory)) {
      this.activeCategory = categories[0]?.key ?? null;
    }
    this.renderSymbols();
    // 分類格子載入後面板高度可能變了，重新貼齊 caret／避開候選窗。
    this.place(this.lastAnchor);
  }

  private renderSymbols(): void {
    if (!this.visible || this.tab !== 'symbols') return;
    this.symbolButtons = [];
    this.categoryTabs.replaceChildren();
    this.symbolsList.replaceChildren();

    if (this.loadState === 'loading' || this.loadState === 'idle') {
      this.symbolsStatus.className = 'symbols-status';
      this.symbolsStatus.textContent = this.t('正在載入符號…', 'Loading symbols…');
      this.settle();
      return;
    }
    if (this.loadState === 'error' || !this.categories) {
      this.symbolsStatus.className = 'symbols-status is-error';
      this.symbolsStatus.textContent = this.t('無法載入符號。', 'Could not load symbols.');
      const retry = element(this.doc, 'button', 'cat-tab', this.t('重試', 'Retry'));
      retry.type = 'button';
      retry.addEventListener('click', () => {
        this.loadState = 'idle';
        void this.loadSymbols();
      });
      this.symbolsList.append(retry);
      this.settle();
      return;
    }

    const categories = this.categories;
    const filtered = this.query
      ? filterSymbolCategories(categories, this.query)
      : categories.filter((category) => category.key === this.activeCategory);

    for (const category of categories) {
      const button = element(this.doc, 'button', 'cat-tab');
      button.type = 'button';
      button.dataset.category = category.key;
      button.setAttribute('role', 'tab');
      const selected = !this.query && category.key === this.activeCategory;
      button.setAttribute('aria-selected', String(selected));
      button.append(
        element(this.doc, 'strong', undefined, category.key),
        this.doc.createTextNode(` ${category.label}`),
      );
      button.addEventListener('click', () => {
        this.query = '';
        this.search.value = '';
        this.clearSearch.hidden = true;
        this.activeCategory = category.key;
        this.renderSymbols();
      });
      this.categoryTabs.append(button);
    }

    if (filtered.length === 0) {
      this.symbolsStatus.className = 'symbols-status';
      this.symbolsStatus.textContent = this.t('沒有符合的符號。', 'No matching symbols.');
      this.symbolsList.append(element(this.doc, 'p', 'empty', this.t('換個關鍵字試試。', 'Try another keyword.')));
      this.settle();
      return;
    }

    this.symbolsStatus.className = 'symbols-status';
    this.symbolsStatus.textContent = this.query
      ? this.t(
          `找到 ${filtered.length} 個分類、${symbolCount(filtered)} 個符號。`,
          `${filtered.length} categories, ${symbolCount(filtered)} symbols found.`,
        )
      : this.t(
          `${this.activeCategory ?? ''} ${filtered[0]?.label ?? ''}`,
          `${this.activeCategory ?? ''} ${filtered[0]?.label ?? ''}`,
        );

    for (const category of filtered) {
      const group = element(this.doc, 'div', 'symbol-group');
      const head = element(this.doc, 'div', 'symbol-group-head');
      head.append(
        element(this.doc, 'span', 'symbol-key', category.key),
        element(this.doc, 'span', 'symbol-label', category.label),
        element(this.doc, 'span', 'symbol-total', String(category.symbols.length)),
      );
      const grid = element(this.doc, 'div', 'symbol-grid');
      for (const symbol of category.symbols) {
        const button = element(this.doc, 'button', 'symbol', symbol);
        button.type = 'button';
        button.title = `${this.t('插入', 'Insert')} ${symbol}（${category.key}）`;
        button.setAttribute('aria-label', `${this.t('插入', 'Insert')} ${symbol}（${category.key}）`);
        if (symbol.length > 2) button.classList.add('is-long');
        button.disabled = !this.targetAvailable;
        button.addEventListener('click', () => this.insertSymbol(symbol));
        grid.append(button);
        this.symbolButtons.push(button);
      }
      group.append(head, grid);
      this.symbolsList.append(group);
    }
    this.settle();
  }

  private settle(): void {
    if (this.visible) this.place(this.lastAnchor);
  }

  private insertSymbol(symbol: string): void {
    if (!this.handlers.canInsert()) {
      this.updateTarget();
      return;
    }
    const inserted = this.handlers.onInsert(symbol);
    if (!inserted) {
      this.updateTarget();
      this.symbolsStatus.className = 'symbols-status is-error';
      this.symbolsStatus.textContent = this.t(
        '插入失敗：請先點一下網頁輸入框。',
        'Insertion failed: click a text field first.',
      );
      return;
    }
    this.symbolsStatus.className = 'symbols-status';
    this.symbolsStatus.textContent = this.t(`已插入「${symbol}」。`, `Inserted “${symbol}”.`);
    this.live.textContent = this.symbolsStatus.textContent;
  }

  /** 候選窗現在的實際位置；沒有開著就回 null。用來避免面板壓住候選。 */
  private candidateRect(): DOMRect | null {
    const host = this.doc.getElementById('rime-ime-overlay');
    const panel = host?.shadowRoot?.querySelector<HTMLElement>('.panel');
    if (!panel || panel.dataset.open !== 'true') return null;
    return panel.getBoundingClientRect();
  }

  private place(anchor: CaretRect | null): void {
    if (!this.visible) return;
    this.wrap.style.left = '0px';
    this.wrap.style.top = '0px';
    // 上一輪為了避開候選窗可能把高度夾小；先還原再量自然高度。
    this.wrap.style.removeProperty('max-height');
    const rect = this.wrap.getBoundingClientRect();
    const margin = 10;
    const gap = 8;
    const width = rect.width || 360;
    let height = rect.height || 320;
    const left = Math.round(
      Math.min(
        Math.max(margin, (anchor?.left ?? this.view.innerWidth / 2) - 10),
        Math.max(margin, this.view.innerWidth - width - margin),
      ),
    );

    // 優先放 caret 上方（候選窗通常在下方），真的放不下才往下；
    // 若和候選窗重疊，再退到候選窗的下方或上方。
    const candidate = this.candidateRect();
    const overlaps = (top: number): boolean => {
      if (!candidate) return false;
      return !(
        left + width <= candidate.left ||
        left >= candidate.right ||
        top + height <= candidate.top ||
        top >= candidate.bottom
      );
    };
    const fits = (top: number): boolean =>
      top >= margin && top + height <= this.view.innerHeight - margin;
    const anchorTop = anchor?.top ?? 100;
    const anchorBottom = anchor?.bottom ?? 100;
    const options: number[] = [anchorTop - height - gap, anchorBottom + gap];
    if (candidate) options.push(candidate.bottom + gap, candidate.top - height - gap);
    let top = options.find((value) => fits(value) && !overlaps(value));
    if (top === undefined && candidate) {
      // 畫面不夠高（例如筆電 768 或 headless 的小視窗）：把面板夾到候選窗
      // 上方／下方的剩餘空間，內部自己捲動，也不要蓋住候選。
      const aboveSpace = candidate.top - gap - margin;
      const belowSpace = this.view.innerHeight - margin - candidate.bottom - gap;
      const below = belowSpace >= aboveSpace;
      const space = Math.floor((below ? belowSpace : aboveSpace) - 1);
      if (space >= 96) {
        this.wrap.style.maxHeight = `${space}px`;
        height = this.wrap.getBoundingClientRect().height;
        top = below ? candidate.bottom + gap : candidate.top - gap - height;
      }
    }
    if (top === undefined) top = options.find(fits);
    if (top === undefined) top = Math.max(margin, this.view.innerHeight - height - margin);
    this.wrap.style.left = `${left}px`;
    this.wrap.style.top = `${Math.round(top)}px`;
  }

  private scheduleReposition(): void {
    if (!this.visible || this.repositionFrame !== null) return;
    this.repositionFrame = this.view.requestAnimationFrame(() => {
      this.repositionFrame = null;
      if (!this.visible) return;
      this.lastAnchor = this.handlers.getAnchor() ?? this.lastAnchor;
      this.place(this.lastAnchor);
    });
  }

  private readonly onToggle = (event: Event): void => {
    const newState = (event as Event & { newState?: string }).newState;
    if (newState !== 'closed' || !this.visible) return;
    // reorder 的「先關再開」也會排一個 closed 事件；事件送到時若已重開就別關。
    try {
      if (this.host.matches(':popover-open')) return;
    } catch {
      // 舊瀏覽器：照一般關閉處理。
    }
    this.visible = false;
    this.wrap.classList.remove('is-open');
    this.host.style.display = 'none';
    this.live.textContent = '';
  };

  private readonly onDocPointerDown = (event: PointerEvent): void => {
    if (!this.visible) return;
    if (this.ownsEvent(event)) return;
    this.hide();
  };

  private readonly onDocKeyDown = (event: KeyboardEvent): void => {
    if (!this.visible || event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    this.hide();
  };

  private readonly onFocusChange = (): void => {
    if (!this.visible) return;
    this.updateTarget();
  };

  private readonly onViewportChange = (event?: Event): void => {
    if (!this.visible) return;
    if (event?.type === 'scroll' && event.composedPath().includes(this.host)) return;
    this.scheduleReposition();
  };
}
