import type { CandidateLayout } from '../lib/settings';
import {
  paletteCssVars,
  type CandidateColors,
} from '../lib/candidate-theme';
import {
  createCandidateWindow,
  renderCandidateWindow,
  type CandidateWindowRefs,
  type CandidateWindowState,
} from '../lib/candidate-window';
import type { CaretRect } from './editor';
import { InlinePreedit } from './inline-preedit';
import { adoptPopover, lower, mountInTopLayer, raise } from './top-layer';

export interface Candidate {
  text: string;
  comment?: string;
}

export interface Appearance {
  palette: CandidateColors;
  fontSize: number;
  showComments: boolean;
  candidateLayout: CandidateLayout;
  radius: number;
  spacing: number;
  fontFamily: string;
  inlinePreedit: boolean;
}

export interface PanelState extends CandidateWindowState {
  /** 介面語言，僅供控制面板翻譯用。 */
  language?: string;
}

export interface OverlayHandlers {
  onSelect: (index: number) => void;
  onPage: (backward: boolean) => void;
}

const HOST_STYLE =
  // 當 popover 用時 UA 樣式會塞 margin／padding／border／inset／overflow，全部清掉；
  // inset 先歸零再指定 left/top，否則 popover 預設的 inset:0 會把 0×0 的宿主置中。
  'inset: auto; left: 0; top: 0; width: 0; height: 0; ' +
  'margin: 0; padding: 0; border: 0; background: transparent; overflow: visible; ' +
  'position: fixed; z-index: 2147483647; pointer-events: none;';

export class RimeOverlay {
  private readonly onSelect: (index: number) => void;
  private readonly onPage: (backward: boolean) => void;
  private host: HTMLDivElement | null = null;
  private refs: CandidateWindowRefs | null = null;
  private rect: CaretRect | null = null;
  /** 宿主是否已設成 popover（舊瀏覽器沒有 Popover API 時為 false）。 */
  private popover = false;
  private appearance: Appearance = {
    palette: {
      back: '#ffffff',
      text: '#1f2328',
      comment: '#4d5866',
      label: '#57606a',
      hilitedBack: '#2f6feb',
      hilitedText: '#ffffff',
      hilitedComment: '#dbe7ff',
      border: '#d5dce6',
      shadow: 'rgba(15, 23, 42, 0.18)',
    },
    fontSize: 14,
    showComments: true,
    candidateLayout: 'horizontal',
    radius: 10,
    spacing: 0,
    fontFamily: '',
    inlinePreedit: false,
  };

  private readonly inline: InlinePreedit;

  /** 面板實際掛載的文件。正常情況是 content script 自己的 document；
   *  Google Docs 這類把輸入區放在 0x0 iframe 的網站，會掛到 top frame，
   *  否則候選窗會畫在看不見的 iframe 裡。 */
  private readonly doc: Document;
  private readonly hostId: string;
  /** 最近一次 show() 的錨點：browser 把 popover 關掉後重開時，要能再找到
   *  同一個 top layer 祖先（modal dialog）才算真正畫得出來。 */
  private anchor: Element | null = null;

  constructor(
    onSelect: (index: number) => void,
    onPage: (backward: boolean) => void,
    doc: Document = document,
    hostId = 'rime-ime-overlay',
  ) {
    this.onSelect = onSelect;
    this.onPage = onPage;
    this.doc = doc;
    this.hostId = hostId;
    this.inline = new InlinePreedit(doc);
  }

  setAppearance(patch: Partial<Appearance>): void {
    this.appearance = { ...this.appearance, ...patch };
    this.applyAppearance();
  }

  get isOpen(): boolean {
    return Boolean(this.refs && this.refs.panel.dataset.open === 'true');
  }

  show(state: PanelState, rect: CaretRect, anchor?: Element | null): void {
    this.anchor = anchor ?? null;
    this.mount(anchor);
    if (!this.refs) return;
    // 網站開著 modal dialog（站內搜尋那種）時，z-index 是打不進 top layer 的：
    // 一定要把宿主搬進那個 dialog 的子樹，否則宿主會是 inert——畫得出來也點不到。
    // 搬家後要重新 showPopover()，才會排在 dialog 之後（畫在它上面）。
    const moved = mountInTopLayer(this.host!, this.doc, anchor);
    raise(this.host!, { reorder: moved });
    this.rect = rect;
    this.applyAppearance();
    renderCandidateWindow(this.refs, state, {
      layout: this.appearance.candidateLayout,
      showComments: this.appearance.showComments,
      fontSize: this.appearance.fontSize,
      fontFamily: this.appearance.fontFamily,
    });
    const inlineText = `${state.head}${state.body}`;
    const useInline = this.appearance.inlinePreedit && inlineText.length > 0;
    this.refs.preedit.hidden = useInline;
    if (useInline) this.inline.show(inlineText, rect, this.appearance, anchor);
    else this.inline.hide();
    this.refs.panel.dataset.open = 'true';
    this.place();
  }

  isMounted(): boolean {
    return Boolean(this.host?.isConnected);
  }

  /**
   * 瀏覽器（`showModal()`、`requestFullscreen()`）會把所有 popover 關掉，但不會
   * 通知我們的邏輯狀態。這裡只把「開著」的旗標收起來，不要和瀏覽器搶著重開；
   * 下一次 show()／reposition() 會重新 raise。
   */
  private readonly onToggle = (event: Event): void => {
    const newState = (event as Event & { newState?: string }).newState;
    if (newState !== 'closed' || !this.isOpen) return;
    // 搬進 top layer／重新 raise 會先關再開，toggle 事件是排隊送的；事件送到時
    // 如果 popover 其實已經重新打開，就不要把邏輯狀態關掉。
    try {
      if (this.host?.matches(':popover-open')) return;
    } catch {
      // 舊瀏覽器不認識 :popover-open，照一般關閉處理。
    }
    if (this.refs) this.refs.panel.dataset.open = 'false';
    this.inline.hide();
    this.rect = null;
  };

  hide(): void {
    if (this.refs) this.refs.panel.dataset.open = 'false';
    this.inline.hide();
    this.rect = null;
    this.anchor = null;
    if (this.host) lower(this.host);
  }

  reposition(rect?: CaretRect): void {
    if (!rect) return;
    this.rect = rect;
    if (!this.isOpen || !this.host) return;
    // showModal()／requestFullscreen() 會把畫面上的 popover 全部關掉，但這裡的
    // dataset.open 還是 true。開著時先重新掛回 top layer 祖先再 raise，
    // 才不會「邏輯上開著、實際被 dialog 蓋住」。
    const moved = mountInTopLayer(this.host, this.doc, this.anchor);
    raise(this.host, { reorder: moved });
    this.place();
    this.inline.reposition(rect);
  }

  private applyAppearance(): void {
    const { palette, radius, spacing, fontSize } = this.appearance;
    if (!this.refs) return;
    const panel = this.refs.panel;
    for (const [name, value] of Object.entries(paletteCssVars(palette))) {
      panel.style.setProperty(name, value);
    }
    panel.style.setProperty('--cw-radius', `${radius}px`);
    panel.style.setProperty('--cw-spacing', `${spacing}px`);
    panel.style.setProperty('--cw-size', `${fontSize}px`);
    if (this.appearance.fontFamily) panel.style.setProperty('--cw-font', this.appearance.fontFamily);
    else panel.style.removeProperty('--cw-font');
  }

  private place(): void {
    const panel = this.refs?.panel;
    if (!panel || !this.rect) return;
    // 先歸零再量測，避免上一個位置／上一輪的 max-height 影響尺寸。
    panel.style.left = '0px';
    panel.style.top = '0px';
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    panel.style.maxHeight = '';
    panel.style.overflow = '';

    const view = this.doc.defaultView ?? window;
    const width = panel.offsetWidth;
    const naturalHeight = panel.offsetHeight;
    const margin = 8;
    const gap = 6;
    let left = this.rect.left;

    // 直向與橫向一致：貼齊游標左下、往右展開，只有真的超出視窗右緣才往左夾住。
    if (left + width > view.innerWidth - margin) left = view.innerWidth - width - margin;
    if (left < margin) left = margin;

    // 面板可能比游標上下的空間都高（矮視窗、dialog 裡、長候選）。挑空間較大的
    // 一側，兩側都塞不下就用 max-height 讓面板在可用空間內捲動，保持與游標相接。
    const belowSpace = view.innerHeight - margin - (this.rect.bottom + gap);
    const aboveSpace = this.rect.top - gap - margin;
    const preferBelow =
      belowSpace >= Math.min(naturalHeight, 240) || belowSpace >= aboveSpace;
    const available = Math.max(96, preferBelow ? belowSpace : aboveSpace);
    const clamped = naturalHeight > available;
    if (clamped) {
      panel.style.maxHeight = `${Math.round(Math.min(naturalHeight, available))}px`;
      // .panel 預設不捲動；截高時讓它吃下多出來的候選（同 quick-menu 的 .wrap）。
      panel.style.overflow = 'auto';
    }
    const height = panel.offsetHeight;
    let top = preferBelow ? this.rect.bottom + gap : this.rect.top - gap - height;
    if (top < margin) top = margin;
    if (top + height > view.innerHeight - margin) top = view.innerHeight - height - margin;
    if (top < margin) top = margin;

    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
  }

  private mount(anchor?: Element | null): void {
    if (this.host?.isConnected) return;
    // 網站把 dialog 關掉時可能連宿主一起移除；重掛一次。
    this.host?.remove();
    this.host = null;
    this.refs = null;
    const container = this.doc.body ?? this.doc.documentElement;
    // 同一頁可能被注入兩次（例如擴充功能重新載入），先清掉舊的。
    const stale = this.doc.getElementById(this.hostId) ?? container.querySelector(`#${this.hostId}`);
    stale?.remove();
    const host = this.doc.createElement('div');
    host.id = this.hostId;
    this.popover = adoptPopover(host);
    if (this.popover) host.addEventListener('toggle', this.onToggle);
    host.style.cssText = HOST_STYLE;
    const shadow = host.attachShadow({ mode: 'open' });
    this.refs = createCandidateWindow(shadow, {
      onSelect: (index) => this.onSelect(index),
      onPage: (backward) => this.onPage(backward),
    });
    host.dataset.popover = String(this.popover);
    (this.doc.body || this.doc.documentElement).appendChild(host);
    this.host = host;
    this.applyAppearance();
    mountInTopLayer(host, this.doc, anchor);
  }
}
