import type { CaretRect } from './editor';
import type { Appearance } from './overlay';
import { adoptPopover, lower, mountInTopLayer, raise } from './top-layer';

/**
 * 行內預編輯的「浮層」版本。
 *
 * 直接改 input.value 會破壞網站的 undo、React controlled value 與輸入驗證，
 * 所以這裡不改輸入框，只在游標位置畫一段同樣字級的文字。候選窗仍負責選字，
 * 使用者看到的效果接近桌面輸入法的 inline preedit。
 *
 * 和候選窗一樣要進 top layer：網站開著 modal dialog 時，一般的 fixed 圖層會被壓在後面。
 * 另外它必須畫在「候選窗所在的那個 document」：候選窗被提升到 top frame 時
 * （Google Docs 的 0x0 iframe），行內預編輯留在子 frame 裡就完全看不見。
 */
export class InlinePreedit {
  private host: HTMLDivElement | null = null;
  private text: HTMLSpanElement | null = null;
  private popover = false;

  constructor(private readonly doc: Document = document) {}

  show(content: string, rect: CaretRect, appearance: Appearance, anchor?: Element | null): void {
    this.mount(anchor);
    if (!this.host || !this.text) return;
    const moved = mountInTopLayer(this.host, this.doc, anchor);
    raise(this.host, { reorder: moved });
    this.text.textContent = content;
    this.applyAppearance(appearance);
    this.setVisible(true);
    this.place(rect);
  }

  hide(): void {
    if (!this.host) return;
    this.setVisible(false);
    lower(this.host);
  }

  reposition(rect: CaretRect): void {
    if (this.host?.dataset.visible !== 'true') return;
    // showModal()／requestFullscreen() 會把 popover 關掉；開著時重新 raise，
    // 下一次捲動就會回到 top layer，而不是留在被 dialog 蓋住的一般圖層。
    raise(this.host);
    this.place(rect);
  }

  private setVisible(visible: boolean): void {
    if (!this.host) return;
    this.host.dataset.visible = String(visible);
    // popover 自己會用 display:none 收起，不要再覆寫 display，否則收起時仍會顯示。
    if (!this.popover) this.host.style.display = visible ? 'block' : 'none';
  }

  private mount(anchor?: Element | null): void {
    if (this.host?.isConnected) return;
    this.host?.remove();
    const host = this.doc.createElement('div');
    host.id = 'rime-inline-preedit';
    this.popover = adoptPopover(host);
    host.style.cssText =
      'position:fixed;z-index:2147483646;pointer-events:none;left:0;top:0;' +
      'inset:auto;margin:0;padding:0;border:0;background:transparent;overflow:visible;' +
      (this.popover ? '' : 'display:none;');
    const text = this.doc.createElement('span');
    text.style.cssText = [
      'display:inline-block',
      'white-space:pre',
      'padding:0 2px',
      'border-radius:3px',
      'border-bottom:2px solid currentColor',
      'box-shadow:0 1px 4px rgba(15,23,42,.18)',
      'line-height:1.3',
    ].join(';');
    host.append(text);
    (this.doc.body ?? this.doc.documentElement).append(host);
    this.host = host;
    this.text = text;
    mountInTopLayer(host, this.doc, anchor);
  }

  private applyAppearance(appearance: Appearance): void {
    if (!this.text) return;
    const { palette, fontSize, fontFamily } = appearance;
    this.text.style.fontSize = `${fontSize}px`;
    this.text.style.fontFamily = fontFamily || 'system-ui, sans-serif';
    this.text.style.background = palette.back;
    this.text.style.color = palette.text;
  }

  private place(rect: CaretRect): void {
    if (!this.host) return;
    const height = Math.max(rect.height || 0, (this.text ? parseFloat(this.text.style.fontSize || '14') * 1.3 : 18));
    this.host.style.left = `${Math.max(0, rect.left)}px`;
    this.host.style.top = `${Math.max(0, rect.top)}px`;
    this.host.style.height = `${height}px`;
    this.host.style.lineHeight = `${height}px`;
  }
}
