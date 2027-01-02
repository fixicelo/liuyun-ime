import { schemaLabel } from '../lib/settings';
import { resolveLanguage, translateText, type Language } from '../lib/i18n';
import { toSimplified } from '../lib/i18n-zh-hans';
import { deepActiveElement } from './editor';
import { mountInTopLayer, raise } from './top-layer';

/**
 * Ctrl+` 的「方案選單」。
 *
 * 刻意做成小狼毫／Rime 原生選單的樣子：深色、編號、單擊即套用。
 * 內容只放原生選單會有的東西（目前方案、中／西、標點、繁／簡、字寬、其他方案），
 * 不再塞入符號、字級、頁數這些 popup 才該做的事，兩邊就不會看起來像兩個產品。
 */

export interface QuickMenuState {
  /** 介面語言；給選單翻譯用。 */
  language?: string;
  asciiMode: boolean;
  currentSchema: string;
  schemas: string[];
  /** Display names for custom schemes that are not in the static catalog. */
  schemaLabels?: Record<string, string>;
  options: Record<string, boolean>;
  supports: string[];
}

interface QuickMenuHandlers {
  onMode: (ascii: boolean) => void;
  onSchema: (id: string) => void;
  onOption: (name: string, value: boolean) => void;
  /** 選單關掉後通知（Esc、選項列、點外面、popover 被瀏覽器關掉等所有路徑）。 */
  onHide?: () => void;
}

interface MenuRow {
  kind: 'schema' | 'mode' | 'option';
  id: string;
  label: string;
  hint?: string;
  current: boolean;
  run: () => void;
}

const HOST_STYLE = `
:host { all: initial; position: fixed; inset: 0; margin: 0; padding: 0; border: 0; width: auto; height: auto; background: transparent; overflow: visible; pointer-events: none; }
:host(:popover-open) { display: block; }
.sr-live { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.wrap {
  position: fixed;
  width: 264px;
  box-sizing: border-box;
  max-height: min(70vh, 460px);
  overflow: auto;
  padding: 5px;
  color: #f3f3f3;
  background: #2b2b2b;
  border: 1px solid #4a4a4a;
  border-radius: 8px;
  box-shadow: 0 18px 46px rgba(0, 0, 0, .48), 0 2px 8px rgba(0, 0, 0, .3);
  font: 14px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Microsoft JhengHei", "Noto Sans CJK TC", sans-serif;
  pointer-events: auto;
  opacity: 0;
  transform: translateY(-4px);
  transition: opacity .1s ease, transform .1s ease;
}
.wrap.is-open { opacity: 1; transform: none; }
.menu { display: flex; flex-direction: column; gap: 1px; }
.menu-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 34px;
  padding: 4px 8px;
  color: inherit;
  font: inherit;
  text-align: left;
  background: transparent;
  border: 0;
  border-radius: 4px;
  cursor: pointer;
}
.menu-row .num { flex: none; width: 1.55em; color: #d0d0d0; font-variant-numeric: tabular-nums; }
.menu-row .label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.menu-row.is-current .label { font-weight: 650; }
.menu-row:hover { background: #3a3a3a; }
.menu-row.is-focus,
.menu-row.is-focus:hover { color: #062a2e; background: #2ec8d4; }
.menu-row.is-focus .num { color: #074047; }
.menu-hint { margin: 3px 0 0; padding: 5px 8px 2px; color: #b8b8b8; font-size: 11px; line-height: 1.4; border-top: 1px solid #453a3a; }
@media (prefers-reduced-motion: reduce) { .wrap { transition: none; } }
`;

export class RimeQuickMenu {
  private host: HTMLDivElement;
  private shadow: ShadowRoot;
  private wrap: HTMLDivElement;
  private menu: HTMLDivElement;
  private live: HTMLParagraphElement;
  private menuHint: HTMLParagraphElement;
  private rows: MenuRow[] = [];
  private rowNodes: HTMLButtonElement[] = [];
  private visible = false;
  private language: Language = 'zh-Hant';
  private focusIndex = 0;
  private previousFocus: HTMLElement | null = null;
  /** 選單實際掛載的文件。hoisted（Google Docs 的 0x0 iframe）時是 top document：
   *  宿主一定要和使用者看得到的座標系同一個 document，否則選單開在隱形 frame 裡，
   *  卻仍然吃掉所有按鍵。 */
  private readonly doc: Document;
  private readonly view: Window;

  constructor(private handlers: QuickMenuHandlers, doc: Document = document) {
    this.doc = doc;
    this.view = doc.defaultView ?? window;
    this.host = doc.createElement('div');
    this.host.id = 'rime-quick-menu';
    this.host.setAttribute('popover', 'manual');
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const style = doc.createElement('style');
    style.textContent = HOST_STYLE;

    this.wrap = doc.createElement('div');
    this.wrap.className = 'wrap';
    this.wrap.setAttribute('role', 'dialog');
    this.wrap.setAttribute('aria-modal', 'false');
    this.wrap.setAttribute('aria-label', 'Rime 方案選單');

    this.live = doc.createElement('p');
    this.live.className = 'sr-live';
    this.live.setAttribute('role', 'status');
    this.live.setAttribute('aria-live', 'polite');

    this.menu = doc.createElement('div');
    this.menu.className = 'menu';
    this.menu.setAttribute('role', 'menu');
    this.menu.setAttribute('aria-label', '方案選單');

    this.menuHint = doc.createElement('p');
    this.menuHint.className = 'menu-hint';
    this.menuHint.hidden = true;

    this.wrap.append(this.menu, this.menuHint, this.live);
    this.shadow.append(style, this.wrap);

    this.wrap.addEventListener('mousedown', (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    this.doc.addEventListener('mousedown', this.onDocumentMouseDown, true);
    this.view.addEventListener('resize', this.onViewportChange);
    this.view.addEventListener('scroll', this.onViewportChange, true);
    this.host.addEventListener('toggle', this.onToggle);
    // 宿主延後到第一次 show() 才接進文件：content script 在 document_start 就跑，
    // hoisted 時 top document 可能還沒解析完（甚至還沒有 body）。
  }

  get isVisible(): boolean {
    return this.visible;
  }

  /** 回傳 false 表示這份文件／視窗不可用，選單沒有開起來（呼叫端不必處理）。 */
  show(state: QuickMenuState, anchor?: { left: number; top: number; bottom: number } | null): boolean {
    // hoisted 時 doc 是 top document；拿不到 documentElement 代表現在不能安全地
    // 把選單放進使用者看得到的座標系，寧可不開，也不要進 visible 狀態吃按鍵。
    if (!this.doc.documentElement) return false;
    this.language = resolveLanguage(state.language);
    this.rows = this.buildRows(state);
    this.renderRows();
    this.menu.setAttribute('aria-label', this.language === 'en' ? 'Schema menu' : '方案選單');
    this.wrap.setAttribute('aria-label', this.language === 'en' ? 'Rime schema menu' : 'Rime 方案選單');
    this.host.style.display = 'block';
    // 和候選窗一樣：網頁開著 modal dialog 時，只有搬進 dialog 子樹才不會被 inert 擋掉。
    // mountInTopLayer() 也會把宿主接進文件（第一次 show 時才掛載）。
    const moved = mountInTopLayer(this.host, this.doc, deepActiveElement(this.doc));
    raise(this.host, { reorder: moved });
    if (!this.host.isConnected) {
      this.host.style.display = 'none';
      return false;
    }
    this.wrap.classList.remove('is-open');
    this.wrap.style.left = '0px';
    this.wrap.style.top = '0px';
    // 每次開啟都重新量天然高度；上次為了塞進小視窗而加的 inline max-height 不能沿用。
    this.wrap.style.maxHeight = '';

    const margin = 10;
    const gap = 8;
    const anchorTop = anchor?.top ?? 90;
    const anchorBottom = anchor?.bottom ?? 90;
    const width = this.wrap.getBoundingClientRect().width;
    const left = Math.min(
      Math.max(margin, (anchor?.left ?? this.view.innerWidth / 2) - 12),
      this.view.innerWidth - width - margin,
    );

    // 8 列選單在矮視窗（例如 dialog 內 413px 高）可能上下都塞不下。
    // 優先放在空間較大的一側，避免夾到視窗頂端而蓋住輸入框，
    // 用 max-height 讓它自己捲動，至少保持和 anchor 相接。
    const naturalHeight = Math.min(
      Math.max(this.wrap.scrollHeight, 0) + 2,
      this.view.innerHeight - margin * 2,
    );
    const belowSpace = this.view.innerHeight - anchorBottom - gap - margin;
    const aboveSpace = anchorTop - gap - margin;
    const preferBelow = belowSpace >= Math.min(naturalHeight, 240) || belowSpace >= aboveSpace;
    const available = Math.max(96, preferBelow ? belowSpace : aboveSpace);
    this.wrap.style.maxHeight = `${Math.round(Math.min(naturalHeight, available))}px`;

    const height = this.wrap.getBoundingClientRect().height;
    let top = preferBelow ? anchorBottom + gap : anchorTop - gap - height;
    if (top + height > this.view.innerHeight - margin) top = this.view.innerHeight - height - margin;
    top = Math.max(margin, top);
    this.wrap.style.left = `${Math.round(left)}px`;
    this.wrap.style.top = `${Math.round(top)}px`;

    this.previousFocus = this.doc.activeElement instanceof HTMLElement ? this.doc.activeElement : null;
    this.visible = true;
    this.focusIndex = Math.min(1, Math.max(0, this.rows.length - 1));
    this.updateFocus();
    const overflow = this.rows.length > 9;
    this.menuHint.hidden = !overflow;
    this.menuHint.textContent = overflow
      ? (this.language === 'en'
        ? `${this.rows.length} items: 1–9 select directly, 0 selects the 10th, use ↑↓ for the rest.`
        : `共 ${this.rows.length} 項：1–9 直接選，0 選第 10 項，其餘用 ↑↓。`)
      : '';
    this.live.textContent = this.language === 'en'
      ? 'Schema menu opened: use the arrow keys, Enter to apply, Esc to close.'
      : '方案選單已開啟：上下鍵移動，Enter 套用，Esc 關閉。';
    this.view.requestAnimationFrame(() => this.wrap.classList.add('is-open'));
    return true;
  }

  hide(): void {
    if (!this.visible) return;
    // 焦點是否已被方向鍵搬進選單：要在把 host 藏起來之前讀，
    // display:none 會立刻把選單內的 DOM 焦點丟回 body。
    const focusedInMenu = this.shadow.activeElement !== null;
    this.visible = false;
    this.wrap.classList.remove('is-open');
    this.host.style.display = 'none';
    try {
      if (this.host.matches(':popover-open')) this.host.hidePopover();
    } catch {
      // 同上。
    }
    this.live.textContent = '';
    this.menuHint.hidden = true;
    this.menuHint.textContent = '';
    this.menu.removeAttribute('aria-activedescendant');
    // 只在焦點真的掉到 document/body、或焦點已被搬進選單時才還原；
    // 不要把使用者剛點的其他元素搶回來。（hoisted 時 previousFocus 是 iframe
    // 元素，focus() 它可能反而重置子 frame 的焦點，維持不還原。）
    const previous = this.previousFocus;
    this.previousFocus = null;
    const active = this.doc.activeElement;
    const lostFocus = !active || active === this.doc.body || active === this.doc.documentElement;
    if (previous?.isConnected && (lostFocus || focusedInMenu)
      && !(previous instanceof this.viewIframeCtor())) {
      previous.focus({ preventScroll: true });
    }
    this.handlers.onHide?.();
  }

  toggle(state: QuickMenuState, anchor?: { left: number; top: number; bottom: number } | null): void {
    if (this.visible) this.hide();
    else this.show(state, anchor);
  }

  destroy(): void {
    this.doc.removeEventListener('mousedown', this.onDocumentMouseDown, true);
    this.view.removeEventListener('resize', this.onViewportChange);
    this.view.removeEventListener('scroll', this.onViewportChange, true);
    this.host.removeEventListener('toggle', this.onToggle);
    this.visible = false;
    this.host.remove();
  }

  /**
   * showModal()／requestFullscreen() 會把 popover 關掉，但 visible 還是 true，
   * 選單可能留在 top layer 外卻仍吃掉按鍵。只同步邏輯狀態，不要和瀏覽器搶著重開。
   */
  private readonly onToggle = (event: Event): void => {
    const newState = (event as Event & { newState?: string }).newState;
    if (newState !== 'closed' || !this.visible) return;
    // 重新 raise 的「先關再開」也會排一個 closed 事件；事件送到時若已經重新打開，
    // 就不要把 visible 關掉。
    try {
      if (this.host.matches(':popover-open')) return;
    } catch {
      // 舊瀏覽器：照一般關閉處理。
    }
    this.visible = false;
    this.previousFocus = null;
    this.wrap.classList.remove('is-open');
    this.host.style.display = 'none';
    this.live.textContent = '';
    this.handlers.onHide?.();
  };

  /** 由 IME 的 keydown 轉進來。回傳 true 表示這個按鍵已被選單吃掉。 */
  handleKeyDown(event: KeyboardEvent): boolean {
    if (!this.visible) return false;
    const key = event.key;

    if (key === 'Escape') {
      this.hide();
      return true;
    }
    if (/^[0-9]$/.test(key)) {
      // 1–9 對應前九項；0 對應第 10 項（超過 9 項時仍可用鍵盤選）。
      const index = key === '0' ? 9 : Number(key) - 1;
      if (index < this.rows.length) {
        this.rows[index]!.run();
        return true;
      }
    }
    if (key === 'ArrowDown' || key === 'ArrowRight' || key === 'Tab') {
      this.moveFocus(event.shiftKey && key === 'Tab' ? -1 : 1, true);
      return true;
    }
    if (key === 'ArrowUp' || key === 'ArrowLeft') {
      this.moveFocus(-1, true);
      return true;
    }
    if (key === 'Home') {
      this.focusIndex = 0;
      this.updateFocus(true);
      return true;
    }
    if (key === 'End') {
      this.focusIndex = Math.max(0, this.rows.length - 1);
      this.updateFocus(true);
      return true;
    }
    if (key === 'Enter') {
      this.rows[this.focusIndex]?.run();
      return true;
    }
    return false;
  }

  private schemaName(id: string, labels?: Record<string, string>): string {
    return translateText(labels?.[id] ?? schemaLabel(id), this.language);
  }

  private buildRows(state: QuickMenuState): MenuRow[] {
    const t = (zh: string, en: string): string =>
      this.language === 'en' ? en : this.language === 'zh-Hans' ? toSimplified(zh) : zh;
    const current = state.currentSchema;
    const currentName = this.schemaName(current, state.schemaLabels);
    const rows: MenuRow[] = [
      {
        kind: 'schema',
        id: current,
        label: currentName,
        hint: t('目前方案', 'Current scheme'),
        current: true,
        run: () => this.hide(),
      },
      {
        kind: 'mode',
        id: 'ascii_mode',
        label: state.asciiMode ? t('西文 → 中文', 'Western → Chinese') : t('中文 → 西文', 'Chinese → Western'),
        hint: t('中／西模式', 'Chinese / Western mode'),
        current: false,
        run: () => {
          this.hide();
          this.handlers.onMode(!state.asciiMode);
        },
      },
    ];

    const supports = new Set(state.supports);
    if (supports.has('ascii_punct')) {
      const ascii = Boolean(state.options.ascii_punct);
      rows.push({
        kind: 'option',
        id: 'ascii_punct',
        label: ascii ? '·， → 。，' : '。， → ·，',
        hint: t('標點樣式', 'Punctuation style'),
        current: false,
        run: () => {
          this.hide();
          this.handlers.onOption('ascii_punct', !ascii);
        },
      });
    }
    if (supports.has('simplification')) {
      const simplified = Boolean(state.options.simplification);
      rows.push({
        kind: 'option',
        id: 'simplification',
        label: simplified ? t('簡 → 繁', 'Simp → Trad') : t('繁 → 簡', 'Trad → Simp'),
        hint: t('字形', 'Script'),
        current: false,
        run: () => {
          this.hide();
          this.handlers.onOption('simplification', !simplified);
        },
      });
    }
    if (supports.has('emoji_suggestion')) {
      const emoji = Boolean(state.options.emoji_suggestion);
      rows.push({
        kind: 'option',
        id: 'emoji_suggestion',
        label: emoji ? '😄 → 💀' : '💀 → 😄',
        hint: t('表情建議', 'Emoji suggestions'),
        current: false,
        run: () => {
          this.hide();
          this.handlers.onOption('emoji_suggestion', !emoji);
        },
      });
    }
    if (supports.has('full_shape')) {
      const full = Boolean(state.options.full_shape);
      rows.push({
        kind: 'option',
        id: 'full_shape',
        label: full ? t('全角 → 半角', 'Full → Half') : t('半角 → 全角', 'Half → Full'),
        hint: t('字寬', 'Width'),
        current: false,
        run: () => {
          this.hide();
          this.handlers.onOption('full_shape', !full);
        },
      });
    }

    for (const id of state.schemas) {
      if (id === current) continue;
      const name = this.schemaName(id, state.schemaLabels);
      rows.push({
        kind: 'schema',
        id,
        label: name,
        current: false,
        run: () => {
          this.hide();
          this.handlers.onSchema(id);
        },
      });
    }
    return rows;
  }

  private renderRows(): void {
    this.menu.replaceChildren();
    this.rowNodes = [];
    const fragment = this.doc.createDocumentFragment();
    this.rows.forEach((row, index) => {
      const button = this.doc.createElement('button');
      button.type = 'button';
      button.className = `menu-row${row.current ? ' is-current' : ''}`;
      button.setAttribute('role', 'menuitem');
      button.dataset.menuRow = String(index);
      // roving tabindex：預設全部退出 tab 序，updateFocus() 只把目前項設回 0。
      button.id = `rime-quick-menu-item-${index}`;
      button.tabIndex = -1;
      if (row.current) button.setAttribute('aria-current', 'true');
      button.title = row.hint ?? row.label;
      button.setAttribute('aria-label', row.hint ? `${row.label}（${row.hint}）` : row.label);

      const num = this.doc.createElement('span');
      num.className = 'num';
      // 九項以內用 1–9；第 10 項用 0；更多項目仍可用方向鍵／滑鼠，但不硬塞數字。
      num.textContent = index < 9 ? `${index + 1}.` : index === 9 ? '0.' : '·';
      num.setAttribute('aria-hidden', 'true');

      const label = this.doc.createElement('span');
      label.className = 'label';
      label.textContent = row.label;

      button.append(num, label);
      button.addEventListener('mouseenter', () => {
        this.focusIndex = index;
        this.updateFocus();
      });
      button.addEventListener('click', () => row.run());
      fragment.append(button);
      this.rowNodes.push(button);
    });
    this.menu.append(fragment);
  }


  /** fromKeyboard：方向鍵導覽時除了視覺焦點，也把真焦點搬到目前項。 */
  private updateFocus(fromKeyboard = false): void {
    this.rowNodes.forEach((node, index) => {
      const active = index === this.focusIndex;
      node.classList.toggle('is-focus', active);
      node.tabIndex = active ? 0 : -1;
    });
    const row = this.rowNodes[this.focusIndex];
    if (!row) {
      this.menu.removeAttribute('aria-activedescendant');
      return;
    }
    // 讀屏靠 aria-activedescendant 知道目前項；真焦點也會落在同一顆按鈕上。
    this.menu.setAttribute('aria-activedescendant', row.id);
    row.scrollIntoView({ block: 'nearest' });
    if (fromKeyboard) this.takeFocus(row);
    const label = this.rows[this.focusIndex]?.label ?? '';
    this.live.textContent = this.language === 'en'
      ? `${label}, item ${this.focusIndex + 1} of ${this.rows.length}`
      : `${label}，第 ${this.focusIndex + 1} 項，共 ${this.rows.length} 項`;
  }

  private moveFocus(delta: number, fromKeyboard = false): void {
    if (!this.rows.length) return;
    this.focusIndex = (this.focusIndex + delta + this.rows.length) % this.rows.length;
    this.updateFocus(fromKeyboard);
  }

  /** 鍵盤導覽時把 DOM 焦點移到目前項；開啟選單與滑鼠 hover 只走視覺焦點。 */
  private takeFocus(row: HTMLButtonElement): void {
    // hoisted（例如 Google Docs 的 0x0 iframe）時，按鍵從子 frame 的輸入法轉進來；
    // 焦點還在子 frame 內就搬走，後續按鍵會留在子 frame、選單反而收不到。
    if (this.doc.activeElement instanceof this.viewIframeCtor()) return;
    row.focus({ preventScroll: true });
  }

  /**
   * 跨 realm 的 instanceof 必須用「該 window」的建構子；TS 的 Window 型別
   * 沒有 HTMLIFrameElement 屬性（它是全域而非 window 成員），補個窄轉型。
   */
  private viewIframeCtor(): abstract new () => HTMLIFrameElement {
    const ctor = (this.view as { HTMLIFrameElement?: abstract new () => HTMLIFrameElement })
      .HTMLIFrameElement;
    return ctor ?? HTMLIFrameElement;
  }

  private onDocumentMouseDown = (event: MouseEvent): void => {
    if (this.visible && !event.composedPath().includes(this.wrap)) this.hide();
  };

  private onViewportChange = (event?: Event): void => {
    if (!this.visible) return;
    // 鍵盤移動焦點時，選單自己會 scrollIntoView；那不是「使用者離開選單」。
    if (event?.type === 'scroll' && event.target instanceof Node && this.wrap.contains(event.target)) return;
    this.hide();
  };
}
