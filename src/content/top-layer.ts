/**
 * 浮層（候選窗、行內預編輯、方案選單）要畫在網頁最上層，但 z-index 再大也打不贏兩件事：
 *
 *   1. 網頁把浮層放進 `transform` / `filter` / `contain` 的子樹時，`position: fixed`
 *      會改用那個祖先當座標系，位置會整個偏掉；`overflow` 也可能把它裁掉。
 *   2. 網頁用 `<dialog>.showModal()`（或 fullscreen）把東西推進 top layer 時，
 *      top layer 一律畫在所有 z-index 之上；而且 modal dialog 會讓「子樹以外」的節點
 *      全部變成 inert——候選窗即使畫得出來也點不到。
 *      實例：hantang.github.io/rime-docs 的站內搜尋（Ctrl+K）就是 shadow root 裡的
 *      modal dialog，打字時候選窗整片被壓在後面。
 *
 * 解法分兩步，缺一不可：
 *   - 把浮層宿主搬進「最上層的 top layer 祖先」的子樹（這樣才不會被 inert 擋掉）；
 *   - 再把宿主本身變成 manual popover，讓它也進 top layer（這樣才畫得比 dialog 高，
 *     而且不會被 dialog 的 overflow 裁切）。
 *
 * 沒有 Popover API 的舊瀏覽器只做第一步：畫得出來、點得到，只是少了 top layer 的保險。
 */

/**
 * 會把子樹推進 top layer 的祖先。
 *
 * 刻意拆成一條一條而不是一個選擇器列表：舊瀏覽器不認識 `:popover-open` 時，
 * 整條列表都會變成無效選擇器而丟錯——拆開才能只跳過不認得的那一條，
 * 其餘（尤其 `dialog[open]`）照樣生效。
 */
const TOP_LAYER_SELECTORS = [':modal', 'dialog[open]', ':popover-open', ':fullscreen'];

function safeMatches(element: Element, selector: string): boolean {
  try {
    return element.matches(selector);
  } catch {
    // 舊瀏覽器不認識 :modal / :popover-open 時整條選擇器都會丟錯，退回 false。
    return false;
  }
}

/** 依 composed tree 往上找父節點（會穿過 shadow root 邊界）。 */
function composedParent(element: Element): Element | null {
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

/** 最近一個會把子樹推進 top layer 的祖先；沒有就回 null。 */
export function topLayerAncestor(anchor: Element | null | undefined): Element | null {
  let node: Element | null = anchor ?? null;
  while (node) {
    const current: Element = node;
    if (TOP_LAYER_SELECTORS.some((selector) => safeMatches(current, selector))) return current;
    node = composedParent(current);
  }
  return null;
}

/** 這個瀏覽器有沒有 Popover API（Chrome 114+、Firefox 125+）。 */
export function popoverSupported(): boolean {
  return typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function';
}

/** 把浮層宿主設成 manual popover；不支援時回傳 false。 */
export function adoptPopover(host: HTMLElement): boolean {
  if (!popoverSupported()) return false;
  host.setAttribute('popover', 'manual');
  return true;
}

function isPopoverOpen(host: HTMLElement): boolean {
  try {
    return host.matches(':popover-open');
  } catch {
    return false;
  }
}

/**
 * 把宿主掛到最上層容器（top layer 祖先，否則 body）。回傳 true 表示這次搬過家。
 * 搬完之後必須重呼 `raise(host, { reorder: true })`，讓它在 top layer 排到 dialog 後面。
 */
export function mountInTopLayer(
  host: HTMLElement,
  doc: Document = host.ownerDocument,
  anchor?: Element | null,
): boolean {
  const container = topLayerAncestor(anchor) ?? doc.body ?? doc.documentElement;
  if (host.parentNode === container) return false;
  container.appendChild(host);
  return true;
}

/**
 * 把宿主推進 top layer。`reorder` 為 true 時先關再開，讓它排到目前 top layer 的最後
 * （也就是畫在最上面）——搬進 dialog 子樹之後一定要這樣做。
 */
export function raise(host: HTMLElement, { reorder = false }: { reorder?: boolean } = {}): void {
  if (!host.hasAttribute('popover')) return;
  try {
    if (isPopoverOpen(host)) {
      if (!reorder) return;
      host.hidePopover();
    }
    host.showPopover();
  } catch {
    // 元素還沒接上文件、或舊瀏覽器沒有 Popover API：退回一般的 fixed 圖層。
  }
}

/** 把宿主移出 top layer（收起浮層時用）。 */
export function lower(host: HTMLElement): void {
  try {
    if (isPopoverOpen(host)) host.hidePopover();
  } catch {
    // 同上。
  }
}
