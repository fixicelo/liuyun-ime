export type EditableElement = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

export interface CaretRect {
  left: number;
  top: number;
  bottom: number;
  height: number;
}

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'url', 'tel', 'email']);

export function isEditableElement(element: Element): element is EditableElement {
  if (getEditContext(element as HTMLElement)) return true;
  if (element instanceof HTMLInputElement) {
    return TEXT_INPUT_TYPES.has(element.type.toLowerCase()) && !element.disabled && !element.readOnly;
  }
  if (element instanceof HTMLTextAreaElement) {
    return !element.disabled && !element.readOnly;
  }
  if (!(element instanceof HTMLElement)) return false;
  if (element.isContentEditable) return true;
  if (document.designMode === 'on') return true;
  return false;
}

const TEXTBOX_ROLES = new Set(['textbox', 'combobox', 'searchbox']);

/** 只有 role 明示是文字欄位的包裝元素才值得往裡面找，不能對任何容器掃。 */
function isTextboxWrapper(element: HTMLElement): boolean {
  const role = element.getAttribute('role');
  return role !== null && TEXTBOX_ROLES.has(role);
}

/** 在 role="textbox" 之類的包裝元素裡找真正的可編輯節點（Dcard、部分 React 編輯器）。 */
function findEditableInside(root: HTMLElement): EditableElement | null {
  const inner = root.querySelector<HTMLElement>(
    'textarea, input, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]',
  );
  if (inner && isEditableElement(inner)) return inner;
  return null;
}

/**
 * `document.activeElement`, but piercing open shadow roots. Firefox content
 * scripts often receive key events whose `target` is null and whose
 * `composedPath()` is empty (page-dispatched or Xrayed events), so the active
 * element is the only reliable anchor there.
 */
export function deepActiveElement(doc: Document = document): Element | null {
  let active: Element | null = doc.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

export function getEditableFromEvent(event: Event): EditableElement | null {
  const path = typeof event.composedPath === 'function' ? event.composedPath() : [];
  const candidates = path.length > 0 ? path : [event.target];
  const wrappers: HTMLElement[] = [];

  // 先找真正的 input/textarea/contenteditable；role="textbox" 只當候補，
  // 因為包裝元素本身通常不能插入文字（插進去等於打在 div 上，網站收不到）。
  for (const node of candidates) {
    if (!(node instanceof HTMLElement)) continue;
    if (isEditableElement(node)) return node;
    const element: HTMLElement = node;
    if (isTextboxWrapper(element)) wrappers.push(element);
  }

  for (const wrapper of wrappers) {
    const inner = findEditableInside(wrapper);
    if (inner) return inner;
  }

  // 最後才是 activeElement（Firefox 的按鍵事件可能沒有 target／path）。
  // 這裡只能接受「本身就是輸入框」或「role 明示的文字欄位包裝」，不能對
  // 任意容器（body、播放器、卡片…）往裡面掃：body 底下幾乎一定有搜尋框，
  // 一掃就會把整頁的按鍵都劫持進那個欄位，網站的 f／t 之類快捷鍵全失效。
  const active = deepActiveElement();
  if (active instanceof HTMLElement) {
    if (isEditableElement(active)) return active;
    if (isTextboxWrapper(active)) {
      const inner = findEditableInside(active);
      if (inner) return inner;
    }
  }
  return null;
}

/** 實際把字送進編輯器的方式；給診斷頁與除錯用。 */
export type InsertStrategy = 'exec' | 'input' | 'range' | 'paste' | 'beforeinput' | 'editcontext' | 'failed';

/** Chrome 121+ 的 EditContext（新版 Monaco／VS Code 網頁版）。畫面上沒有
 *  textarea/contenteditable，只有一個帶著 editContext 的 div；文字要透過
 *  editContext.updateText() 寫入，而且必須自己補一個 TextUpdateEvent。 */
interface EditContextLike {
  readonly text: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  /** Chrome 121+ 的字元 bounds（編輯器經 characterboundsupdate 回報）；
   *  呼叫前先做特徵偵測。 */
  characterBounds?(rangeStart: number, rangeEnd: number): Iterable<RectLike>;
  updateText(rangeStart: number, rangeEnd: number, text: string): void;
  updateSelection(start: number, end: number): void;
  dispatchEvent(event: Event): boolean;
}

/** DOMRect／DOMRectReadOnly 的形狀（這裡用到的欄位）。 */
interface RectLike {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}

type EditContextElement = HTMLElement & { editContext?: EditContextLike | null };

type TextUpdateEventCtor = new (
  type: string,
  init: {
    text: string;
    updateRangeStart: number;
    updateRangeEnd: number;
    selectionStart: number;
    selectionEnd: number;
    compositionStart: number;
    compositionEnd: number;
  },
) => Event;

export function getEditContext(element: HTMLElement): EditContextLike | null {
  const ctx = (element as EditContextElement).editContext;
  return ctx ?? null;
}

/** Google Docs 的輸入區放在 about:blank iframe 裡的一個 contenteditable div，
 *  execCommand / Range 都會被它清掉；只有合成 beforeinput 事件它會接受。
 *  這是 Google Docs 唯一可用（而且不污染剪貼簿）的上屏方式。 */
export function isGoogleDocsTextbox(element: HTMLElement): boolean {
  return (
    element.getAttribute('role') === 'textbox' &&
    element.getAttribute('aria-label') === 'Document content' &&
    element.ownerDocument.location.href === 'about:blank'
  );
}

function insertViaBeforeInputEvent(element: HTMLElement, text: string): void {
  const view = element.ownerDocument.defaultView;
  if (!view) return;
  const event = new view.InputEvent('beforeinput', {
    inputType: 'insertText',
    data: text,
    bubbles: true,
    cancelable: true,
    composed: true,
  });
  element.dispatchEvent(event);
  // 合成事件不會觸發瀏覽器的預設插入，編輯器自己的 listener 收到才會把字
  // 寫進去。dispatch 同步完成不代表成功寫入，成敗由呼叫端用 changed()
  // 快照判定。
}

export interface InsertOptions {
  /** 編輯器不接受直接插入時，改用合成 paste 事件（Google Docs、Figma 類）。 */
}

function insertSnapshot(element: EditableElement): string {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) return element.value;
  return element.textContent ?? '';
}

function fireInput(element: EditableElement, text: string): void {
  element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
}

/**
 * 合成 paste 事件。很多 canvas／自繪編輯器（Google Docs、Figma、Excalidraw）
 * 不接受 DOM 插入，但會處理 paste；`dispatchEvent` 回 false 代表有人
 * preventDefault()，也就是編輯器接手機率很高。
 */
function insertViaPaste(element: EditableElement, text: string): boolean {
  try {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    const event = new ClipboardEvent('paste', {
      bubbles: true,
      cancelable: true,
      clipboardData: data,
    });
    return !element.dispatchEvent(event);
  } catch {
    return false;
  }
}

/** 這個可編輯元素（或它裡面的節點）是不是目前的 activeElement。 */
function isEditableFocused(element: EditableElement): boolean {
  const doc = element.ownerDocument;
  if (!doc || !element.isConnected) return false;
  const active = deepActiveElement(doc);
  if (!active) return false;
  return active === element || (active instanceof Node && element.contains(active));
}

/**
 * Insert committed text at the current selection. execCommand is deprecated but
 * still the most reliable way to keep native undo and React/Vue controlled
 * inputs in sync. When the editor ignores both execCommand and DOM insertion
 * (canvas editors with a hidden textarea), fall back to a synthetic paste event.
 */
export function insertText(
  element: EditableElement,
  text: string,
  options: InsertOptions = {},
): InsertStrategy {
  if (!text) return 'failed';
  if (!element.isConnected) return 'failed';
  const doc = element.ownerDocument;
  // commit 可能在輸入框失焦後才回來（使用者點了別的欄位）。這時絕對不能
  // focus() 把焦點搶回舊欄位；只有在它仍是 activeElement 時才補 focus。
  if (isEditableFocused(element)) element.focus({ preventScroll: true });

  const editContext = getEditContext(element);
  if (editContext) {
    const start = editContext.selectionStart;
    const end = editContext.selectionEnd;
    editContext.updateText(start, end, text);
    editContext.updateSelection(start + text.length, start + text.length);
    // updateText() 依規範「不會」觸發 textupdate，而編輯器（Monaco）只聽事件，
    // 所以這裡手動派送一次，畫面才會真的更新。
    const TextUpdate = (globalThis as { TextUpdateEvent?: TextUpdateEventCtor }).TextUpdateEvent;
    if (!TextUpdate) return 'editcontext';
    try {
      editContext.dispatchEvent(
        new TextUpdate('textupdate', {
          text,
          updateRangeStart: start,
          updateRangeEnd: end,
          selectionStart: start + text.length,
          selectionEnd: start + text.length,
          compositionStart: start,
          compositionEnd: end,
        }),
      );
      return 'editcontext';
    } catch {
      // 事件建構失敗（很舊的 Chromium）就退回一般流程。
    }
  }

  const before = insertSnapshot(element);
  const changed = (): boolean => insertSnapshot(element) !== before;

  // Google Docs：只認由瀏覽器送進來的 beforeinput，execCommand/Range 一律被清掉。
  // 照其他插入路徑一樣用 changed() 快照驗證：沒真的吃下字就繼續往下走
  // （execCommand／Range 都會被它清掉，最後落到 paste fallback）。
  if (isGoogleDocsTextbox(element)) {
    insertViaBeforeInputEvent(element, text);
    if (changed()) return 'beforeinput';
  }

  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    if (doc.execCommand('insertText', false, text) && changed()) return 'exec';

    const start = element.selectionStart ?? element.value.length;
    const end = element.selectionEnd ?? start;
    const next = `${element.value.slice(0, start)}${text}${element.value.slice(end)}`;
    // React／Vue 的受控 input 會追蹤 value setter；直接改 value 再送 input
    // 事件，框架才知道「這是使用者輸入」，不會在下一次 render 把它蓋回去。
    const proto = element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(element, next);
    else element.value = next;
    element.setSelectionRange(start + text.length, start + text.length);
    fireInput(element, text);
    if (changed()) return 'input';
  } else {
    if (doc.execCommand('insertText', false, text) && changed()) return 'exec';

    const selection = doc.defaultView?.getSelection() ?? null;
    if (!selection || selection.rangeCount === 0) {
      // 選取遺失不等於想把字貼到元素最尾（會落到尾端 <br>／標記節點後面）：
      // 改用 Range 插在「焦點節點」後面——焦點在元素裡的內層節點就用它，
      // 否則用元素內最後一個有字的文字節點；都找不到才退回 append。
      const anchor = insertAnchorAfterFocus(element, doc);
      let placed = false;
      if (anchor) {
        try {
          const range = doc.createRange();
          range.setStartAfter(anchor);
          range.collapse(true);
          range.insertNode(doc.createTextNode(text));
          placed = true;
        } catch {
          // 錨點被編輯器重繪抽走：退回 append。
        }
      }
      if (!placed) element.append(doc.createTextNode(text));
      fireInput(element, text);
      if (changed()) return 'range';
    } else {
      const range = selection.getRangeAt(0);
      range.deleteContents();
      const node = doc.createTextNode(text);
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
      fireInput(element, text);
      if (changed()) return 'range';
    }
  }

  // 最後手段：有些編輯器只認自己的貼上流程。只有在前面所有插入方式都沒有
  // 讓內容改變時才會走到這裡，不會重複插入。
  if (insertViaPaste(element, text)) return 'paste';

  // 最後一招：有些編輯器（ProseMirror／Slate 系）只認 beforeinput，
  // 收到 insertText 就自己把字寫進去。
  const beforeInput = new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: true,
    inputType: 'insertText',
    data: text,
  });
  element.dispatchEvent(beforeInput);
  if (changed()) return 'beforeinput';
  return 'failed';
}

export function getCaretRect(element: EditableElement): CaretRect {
  const editContext = getEditContext(element as HTMLElement);
  if (editContext) {
    // EditContext 編輯器（新版 Monaco／VS Code 網頁版）畫面上沒有選取 rects，
    // 直接拿整框 rect 會令面板跳到編輯器左上角。優先用 EditContext 的
    // 字元 bounds 把游標真實位置量出來；量不到才退回整框。
    const fromBounds = editContextCaretRect(editContext);
    if (fromBounds) return fromBounds;
    const rect = (element as HTMLElement).getBoundingClientRect();
    const height = rect.height || 20;
    return { left: rect.left, top: rect.top, bottom: rect.top + height, height };
  }
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    return inputCaretRect(element);
  }
  return contentEditableCaretRect(element);
}

/** EditContext 的字元 bounds：selection 起點貼鄰的字元 rect 就是游標位置。
 *  先看游標後面那個字，再退游標前面那個字的右緣；編輯器沒回報（bounds 全
 *  是 0）或 API 不存在就回 null，由呼叫端退回整框 rect。（純函式，可單測） */
export function editContextCaretRect(ctx: EditContextLike): CaretRect | null {
  if (typeof ctx.characterBounds !== 'function') return null;
  const anchor = Math.max(0, Math.min(ctx.selectionStart, ctx.text.length));
  try {
    for (const rect of ctx.characterBounds(anchor, anchor + 1)) {
      if (rect && (rect.width || rect.height)) {
        return { left: rect.left, top: rect.top, bottom: rect.bottom, height: rect.height || 20 };
      }
    }
    for (const rect of ctx.characterBounds(anchor - 1, anchor)) {
      if (rect && (rect.width || rect.height)) {
        return { left: rect.right, top: rect.top, bottom: rect.bottom, height: rect.height || 20 };
      }
    }
  } catch {
    // 舊 Chromium 沒實作或參數越界：退回整框 rect。
  }
  return null;
}

function contentEditableCaretRect(element: HTMLElement): CaretRect {
  const selection = window.getSelection();
  if (selection && selection.rangeCount > 0) {
    const range = selection.getRangeAt(0);
    if (element.contains(range.startContainer)) {
      const collapsed = range.cloneRange();
      collapsed.collapse(false);
      const rects = collapsed.getClientRects();
      const last = rects[rects.length - 1];
      if (last) return toCaretRect(last);
      const rect = collapsed.getBoundingClientRect();
      if (rect.width || rect.height) return toCaretRect(rect);
    }
  }
  // 量不到 rects（空 contenteditable、選取在不顯示的節點）時退回「元素第一
  // 行」而不是整框：整框高度是全部行數，面板會被拉到元素底端很遠的位置。
  const box = element.getBoundingClientRect();
  const computed = window.getComputedStyle(element);
  const lineHeight =
    parseFloat(computed.lineHeight) ||
    (parseFloat(computed.fontSize) || 0) * 1.2 ||
    20;
  const height = Math.min(lineHeight, box.height || lineHeight);
  return { left: box.left, top: box.top, bottom: box.top + height, height };
}

/** 選取遺失時找 Range 插入錨點：焦點落在元素裡的內層節點就用它；否則用
 *  元素內最後一個有字的文字節點（打字位置通常緊跟在文字後，早於尾端的
 *  <br>／標記節點）；都沒有回 null（呼叫端退回 append）。 */
function insertAnchorAfterFocus(element: EditableElement, doc: Document): Node | null {
  const active = deepActiveElement(doc);
  if (active instanceof Node && active !== element && element.contains(active)) return active;
  const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let last: Node | null = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeValue) last = node;
  }
  return last;
}

/**
 * 量 caret 用的隱藏 mirror。
 *
 * 每次 createElement → append 到 body → 量 → remove 會在一個按鍵至少量兩次
 * （候選窗＋輸入輔助面板），每次都要重新插入節點並強制 layout。
 * 每個文件共用一個，只覆寫樣式與文字，避免反覆增刪 DOM。
 */
const caretMirrors = new WeakMap<Document, { mirror: HTMLDivElement; marker: HTMLSpanElement }>();

const MIRROR_BASE_STYLE =
  // direction／text-align 明示初始值：inputCaretRect 每次都會拿本尊的
  // computed 值覆寫，RTL 欄位量出來的游標位置才會準。
  'all: initial; direction: ltr; text-align: start; position: absolute; visibility: hidden; pointer-events: none; ' +
  'top: 0; left: -9999px; overflow: hidden;';

function caretMirror(doc: Document): { mirror: HTMLDivElement; marker: HTMLSpanElement } {
  const cached = caretMirrors.get(doc);
  if (cached && cached.mirror.isConnected) return cached;
  const mirror = doc.createElement('div');
  mirror.setAttribute('aria-hidden', 'true');
  mirror.style.cssText = MIRROR_BASE_STYLE;
  const marker = doc.createElement('span');
  mirror.appendChild(marker);
  (doc.body || doc.documentElement)?.appendChild(mirror);
  const rig = { mirror, marker };
  caretMirrors.set(doc, rig);
  return rig;
}

function inputCaretRect(element: HTMLInputElement | HTMLTextAreaElement): CaretRect {
  const computed = getComputedStyle(element);
  const { mirror, marker } = caretMirror(element.ownerDocument ?? document);
  const style = mirror.style;
  style.boxSizing = computed.boxSizing;
  style.width = `${element.clientWidth}px`;
  style.height = `${element.clientHeight}px`;
  style.padding = computed.padding;
  style.borderStyle = 'solid';
  style.borderWidth = computed.borderWidth;
  style.borderColor = 'transparent';
  style.fontFamily = computed.fontFamily;
  style.fontSize = computed.fontSize;
  style.fontWeight = computed.fontWeight;
  style.fontStyle = computed.fontStyle;
  style.fontVariant = computed.fontVariant;
  style.lineHeight = computed.lineHeight;
  style.letterSpacing = computed.letterSpacing;
  style.textTransform = computed.textTransform;
  style.textIndent = computed.textIndent;
  // RTL 輸入框（direction: rtl）的鏡像若用 LTR 排會量錯游標水平位置；
  // 文字流向與對齊必須跟本尊一致。
  style.direction = computed.direction;
  style.textAlign = computed.textAlign;
  style.whiteSpace = element instanceof HTMLTextAreaElement ? 'pre-wrap' : 'pre';
  style.wordWrap = 'break-word';
  style.overflowWrap = 'break-word';
  style.tabSize = computed.tabSize;

  const value = element.value;
  const start = element.selectionStart ?? value.length;
  const end = element.selectionEnd ?? start;
  // textContent 會清掉所有子節點（含 marker），所以每次都要把同一個 marker 掛回去。
  mirror.textContent = value.slice(0, start);
  marker.textContent = value.slice(start, end) || '\u200b';
  mirror.appendChild(marker);

  const mirrorRect = mirror.getBoundingClientRect();
  const markerRect = marker.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  const height = markerRect.height || parseFloat(computed.lineHeight) || parseFloat(computed.fontSize) * 1.2 || 20;
  const left = box.left + markerRect.left - mirrorRect.left - element.scrollLeft;
  const top = box.top + markerRect.top - mirrorRect.top - element.scrollTop;

  return { left, top, bottom: top + height, height };
}

function toCaretRect(rect: DOMRect): CaretRect {
  return {
    left: rect.left,
    top: rect.top,
    bottom: rect.bottom,
    height: rect.height || 20,
  };
}
