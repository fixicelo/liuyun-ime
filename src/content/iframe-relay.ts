import type { CaretRect } from './editor';
// 只用型別不取值：這個模組要能脫離瀏覽器載入（單元測試直接 import），
// overlay 的建構由 ime.ts 透過 factory 注入，依賴方向也單純一點。
import type { Appearance, PanelState, RimeOverlay } from './overlay';

/** 建立 top frame 端候選窗的工廠；由 ime.ts 注入（document／host id 在那邊決定）。 */
export type OverlayFactory = (
  onSelect: (index: number) => void,
  onPage: (backward: boolean) => void,
) => RimeOverlay;

/**
 * 跨來源 iframe 的候選窗轉發。
 *
 * content script 在每個 frame 都會跑，但跨來源 iframe 的 top frame 不可存取，
 * 面板只能留在自己的 document，會被 iframe 邊界裁切。這裡改用 postMessage
 * 逐層把「候選狀態 + 游標座標」往上送，由 top frame 用另一個 overlay 畫；
 * 選字／翻頁再逐層送回來。每一層都用 event.source 對回自己文件裡的 iframe，
 * 不信任訊息內容自稱的來源。
 *
 * 交握（nonce handshake）：子 frame 裡有 editable 取得焦點時先發 `focus` 訊號，
 * 父端才把隨機 nonce 連同自己的 origin 下發（`handshake`）。之後：
 * - 子→父的 show／hide 攜帶 nonce，父端只認「交握過的 frame」；
 * - 父→子的 select／page 必須帶著交握 nonce，子端只認 parent＋相符 nonce，
 *   頁面腳本偽造不了（nonce 只投遞進子 frame 的 window）。
 * 欄位以 src 標示來源，另有 kind／state／rect／index／backward 等。
 */
const TAG = 'rime-iframe-relay';

interface RelayMessage {
  src?: string;
  kind?: 'focus' | 'handshake' | 'show' | 'hide' | 'select' | 'page';
  state?: PanelState;
  rect?: CaretRect;
  index?: number;
  backward?: boolean;
  /** 交握 nonce：子端回傳訊息帶上它，父端（或反方向的子端）才會採信。 */
  nonce?: string;
  /** 父端交握時附帶的 location.origin；子→父 postMessage 的 targetOrigin。 */
  parentOrigin?: string;
}

interface FrameHit {
  element: HTMLIFrameElement;
  left: number;
  top: number;
}

function frameContaining(source: MessageEventSource | null): FrameHit | null {
  if (!source) return null;
  for (const frame of document.querySelectorAll('iframe')) {
    if (frame.contentWindow !== source) continue;
    const rect = frame.getBoundingClientRect();
    return { element: frame, left: rect.left + frame.clientLeft, top: rect.top + frame.clientTop };
  }
  return null;
}

/** nonce 的長度上限：長得離譜的值直接視為不合法。 */
const NONCE_MAX_LENGTH = 128;
/** parentOrigin 的長度上限：同上，防荒謬值。 */
const ORIGIN_MAX_LENGTH = 512;

/** 產生交握 nonce：優先 crypto.randomUUID，退回時間戳＋隨機數。 */
export function createRelayNonce(): string {
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID();
    }
  } catch {
    // crypto 不可用（罕見的沙箱環境）：退回時間戳＋隨機數。
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * 父端驗收子端上送訊息（show／hide）：來源必須是交握過（持有有效 nonce）
 * 的 frame；訊息有帶 nonce 時還要相符。只認「發過可編輯焦點訊號」的 frame，
 * 文件裡來路不明的 iframe（例如攻擊者塞的 srcdoc）交握不到，自然進不來。
 */
export function childNonceAccepted(
  nonces: ReadonlyMap<unknown, string>,
  source: unknown,
  nonce: unknown,
): boolean {
  if (source === null || source === undefined) return false;
  const expected = nonces.get(source);
  if (expected === undefined) return false;
  if (nonce === undefined || nonce === null) return true;
  return nonce === expected;
}

/**
 * 子端驗收父端下行指令（select／page）：來源必須是自己的 parent，
 * 且帶著交握時收到的 nonce。沒交握過（parentNonce 還沒到位）一律拒收。
 */
export function parentNonceMatches(
  parent: unknown,
  source: unknown,
  parentNonce: string | null,
  nonce: unknown,
): boolean {
  if (source === null || source === undefined) return false;
  if (source !== parent) return false;
  if (typeof parentNonce !== 'string' || parentNonce.length === 0) return false;
  return nonce === parentNonce;
}

/**
 * 子端驗收父端交握（handshake）：來源必須是自己的 parent，
 * nonce／parentOrigin 都要是合理長度的字串。
 */
export function handshakeAcceptable(
  parent: unknown,
  source: unknown,
  nonce: unknown,
  parentOrigin: unknown,
): boolean {
  if (source === null || source === undefined) return false;
  if (source !== parent) return false;
  if (typeof nonce !== 'string' || nonce.length === 0 || nonce.length > NONCE_MAX_LENGTH) return false;
  if (typeof parentOrigin !== 'string' || parentOrigin.length === 0 || parentOrigin.length > ORIGIN_MAX_LENGTH) {
    return false;
  }
  return true;
}

export class IframeRelay {
  private readonly topFrame = window.top === window;
  private overlay: RimeOverlay | null = null;
  private appearance: Appearance | null = null;
  /** 目前把候選狀態往上送的那個子 frame（選字時要送回去）。 */
  private child: Window | null = null;
  /** 交握過的子 frame → 有效 nonce。只有發過可編輯焦點訊號的 frame 會進來。 */
  private readonly childNonces = new Map<Window, string>();
  /** 父端交握下發的 nonce；沒交握過就是 null，父端指令一律不收。 */
  private parentNonce: string | null = null;
  /** 父端交握附帶的 origin；子→父 postMessage 的 targetOrigin 用它取代 '*'。 */
  private parentOrigin: string | null = null;
  /** 自己這層真的有組字時，選字／翻頁回呼（鏈的最底層才會被觸發）。 */
  private readonly onSelect: (index: number) => void;
  private readonly onPage: (backward: boolean) => void;
  /** top frame 端候選窗的建立工廠（ime.ts 注入）。 */
  private readonly createOverlay: OverlayFactory;

  constructor(
    onSelect: (index: number) => void,
    onPage: (backward: boolean) => void,
    createOverlay: OverlayFactory,
  ) {
    this.onSelect = onSelect;
    this.onPage = onPage;
    this.createOverlay = createOverlay;
  }

  setAppearance(appearance: Appearance): void {
    this.appearance = appearance;
    this.overlay?.setAppearance(appearance);
  }

  /**
   * 子 frame 裡有 editable 取得焦點：向父端發「可編輯焦點」訊號。
   * 父端只把交握 nonce 發給這種 frame，不會來者不拒；訊號本身沒有秘密，
   * 用 '*' 廣播沒關係。
   */
  claimEditableFocus(): void {
    if (this.topFrame) return;
    window.parent.postMessage({ src: TAG, kind: 'focus' }, '*');
  }

  /**
   * 側邊欄 focus 宣告原本用 '*' 廣播 token。父端是 top 且已交握時，
   * 可改鎖定父端 origin；巢狀 iframe（top 的 origin 未知）或尚未交握時維持 '*'。
   */
  pinnedTopOrigin(): string | null {
    if (this.topFrame) return null;
    if (window.parent !== (window.top ?? window)) return null;
    const origin = this.parentOrigin;
    if (!origin || origin === 'null') return null;
    return origin;
  }

  /** 自己這個 frame 正在組字：往上送，或由 top frame 直接畫。 */
  show(state: PanelState, rect: CaretRect): void {
    if (this.topFrame) {
      this.ensureOverlay().show(state, rect);
      return;
    }
    this.postUp({ kind: 'show', state, rect });
  }

  hide(): void {
    if (this.topFrame) {
      this.hideOverlay();
      return;
    }
    this.postUp({ kind: 'hide' });
  }

  /** 子→父訊息統一走這裡：targetOrigin 用交握收到的 parentOrigin，並附上 nonce。 */
  private postUp(message: RelayMessage): void {
    const target = this.parentOrigin && this.parentOrigin !== 'null' ? this.parentOrigin : '*';
    window.parent.postMessage({ ...message, src: TAG, nonce: this.parentNonce ?? undefined }, target);
  }

  handle(event: MessageEvent): void {
    const data = event.data as RelayMessage | null;
    if (!data || data.src !== TAG) return;

    // 選字／翻頁：只接受「父視窗」帶著交握 nonce 送來的，避免頁面腳本偽造。
    if (data.kind === 'select' || data.kind === 'page') {
      if (!parentNonceMatches(window.parent, event.source, this.parentNonce, data.nonce)) return;
      if (this.child) {
        this.down(data);
        return;
      }
      if (data.kind === 'select') this.onSelect(Number(data.index) || 0);
      else this.onPage(Boolean(data.backward));
      return;
    }

    // 父端交握：記下 nonce 與 parentOrigin，之後上送鎖目標、下行驗 nonce 都靠它們。
    if (data.kind === 'handshake') {
      if (!handshakeAcceptable(window.parent, event.source, data.nonce, data.parentOrigin)) return;
      this.parentNonce = data.nonce ?? null;
      this.parentOrigin = data.parentOrigin ?? null;
      return;
    }

    // 可編輯焦點訊號：只有自己文件裡的子 frame 才回交握（把 nonce 發給它）。
    // 中繼層同時把訊號往 top 轉，巢狀 iframe 的鏈才交握得通。
    if (data.kind === 'focus') {
      if (!frameContaining(event.source)) return;
      this.grantNonce(event.source as Window);
      if (!this.topFrame) this.postUp({ kind: 'focus' });
      return;
    }

    // hide 一定要在 frameContaining 之前處理：子 frame 被移除（Google Docs 換編輯區、
    // 單頁應用拆掉 iframe）時，iframe 已經不在 DOM 裡，對不回元素，但這正是最需要
    // 收起 top frame 候選窗的時候；晚一步就會留下一塊永遠關不掉的候選窗。
    if (data.kind === 'hide') {
      const fromTrackedChild = event.source !== null && event.source === this.child;
      // 往上轉送的上一層：只可能是自己的 parent。
      const fromParent = !this.topFrame && event.source === window.parent;
      // 參考弄丟了（例如子 frame 重新載入）但元素還在：可以接受它收面板。
      // child 指向別的子 frame 時不接受，避免舊 frame 誤關目前的面板；
      // 且來源必須交握過，文件裡來路不明的 iframe 不能亂關。
      const fromOrphanFrame =
        this.child === null &&
        frameContaining(event.source) !== null &&
        childNonceAccepted(this.childNonces, event.source, data.nonce);
      // iframe 被移除時，部分瀏覽器會把 event.source 收成 null（或換一個對不回 DOM 的
      // WindowProxy）；只有「還記著 child、但它的 iframe 已經不在 DOM」這個移除情境
      // 才接受，避免其他還活著的 frame 亂關面板。
      const trackedChildGone = this.child !== null && !frameContaining(this.child);
      const fromRemovedChild =
        trackedChildGone &&
        // 部分瀏覽器會把已移除 frame 的 source 收成 null：這個情境無法驗 nonce，
        // 直接放行（頁面腳本最多能關掉面板，關不掉別人的輸入）。
        // source 還在的窗口一律要交握過才准收面板。
        (event.source === null ||
          ((event.source === this.child || !frameContaining(event.source)) &&
            childNonceAccepted(this.childNonces, event.source, data.nonce)));
      if (!fromTrackedChild && !fromParent && !fromOrphanFrame && !fromRemovedChild) return;
      this.hideOverlay();
      if (!this.topFrame) this.postUp({ kind: 'hide' });
      return;
    }

    // 以下只接受交握過（持有有效 nonce）的子 iframe 送來的狀態。
    if (!childNonceAccepted(this.childNonces, event.source, data.nonce)) return;
    const frame = frameContaining(event.source);
    if (!frame) return;

    if (!data.state || !data.rect) return;
    const rect: CaretRect = {
      left: data.rect.left + frame.left,
      top: data.rect.top + frame.top,
      bottom: data.rect.bottom + frame.top,
      height: data.rect.height,
    };
    this.child = event.source as Window;
    if (this.topFrame) {
      // 把子 frame 的元素當錨點，overlay 才能找到它所在的 modal dialog／top layer
      // 祖先，把候選窗搬進同一層（否則 modal 會讓候選窗 inert）。
      this.ensureOverlay().show(data.state, rect, frame.element);
      return;
    }
    this.postUp({ kind: 'show', state: data.state, rect });
  }

  private hideOverlay(): void {
    this.overlay?.hide();
    this.child = null;
    this.pruneChildNonces();
  }

  /** 清掉已不在文件裡的子 frame nonce：SPA 常拆 iframe，別抱著 Window 參考洩漏。 */
  private pruneChildNonces(): void {
    for (const source of this.childNonces.keys()) {
      if (!frameContaining(source)) this.childNonces.delete(source);
    }
  }

  /** 給發過焦點訊號的子 frame 交握：下發 nonce 與自己的 origin。 */
  private grantNonce(target: Window): void {
    const existing = this.childNonces.get(target);
    const nonce = existing ?? createRelayNonce();
    if (existing === undefined) this.childNonces.set(target, nonce);
    // 同一 frame 再發訊號時沿用原 nonce 重送 handshake：子 frame 若重新載入會
    // 丟失 state，重送讓它拿回 nonce（reload 後 WindowProxy 換新，通常落到新建分支）。
    target.postMessage({ src: TAG, kind: 'handshake', nonce, parentOrigin: location.origin }, '*');
  }

  private ensureOverlay(): RimeOverlay {
    if (!this.overlay) {
      this.overlay = this.createOverlay(
        (index) => this.down({ src: TAG, kind: 'select', index }),
        (backward) => this.down({ src: TAG, kind: 'page', backward }),
      );
      if (this.appearance) this.overlay.setAppearance(this.appearance);
    }
    return this.overlay;
  }

  private down(message: RelayMessage): void {
    const child = this.child;
    if (!child) return;
    // 子 iframe 已被移除時不要一直抱著舊的 WindowProxy；清掉參考，
    // 下一個 show 會重新綁定。
    if (!frameContaining(child)) {
      this.child = null;
      return;
    }
    // 只把指令送給交握過的 child，並換上「授給這層 child」的 nonce。
    const nonce = this.childNonces.get(child);
    if (!nonce) {
      this.child = null;
      return;
    }
    child.postMessage({ ...message, src: TAG, nonce }, '*');
  }
}
