import { browser } from 'wxt/browser';
import {
  coveringSite,
  getSettings,
  isBlacklisted,
  isCodeModeHost,
  schemaForHostname,
  schemaLabel,
  updateSettings,
  type RimeSettings,
} from '../lib/settings';
import { isPrintableKey, keyToRime } from '../lib/rime-keys';
import { schemaMeta, schemaSwitches } from '../lib/schema-catalog';
import { resolveLanguage, translateText } from '../lib/i18n';
import { resolvePalette, resolveUiMode } from '../lib/candidate-theme';
import { getCaretRect, getEditableFromEvent, insertText, isEditableElement, type CaretRect, type EditableElement, deepActiveElement } from './editor';
import { RimeOverlay, type Candidate, type PanelState } from './overlay';
import { IframeRelay } from './iframe-relay';
import { RimeQuickMenu } from './quick-menu';
import { RimeAssistPanel } from './assist-panel';
import { keyEventInit, type KeyDef } from '../lib/keymap';

interface RimeResult {
  state: number;
  committed?: string;
  head?: string;
  body?: string;
  tail?: string;
  page?: number;
  isLastPage?: boolean;
  highlighted?: number;
  selectLabels?: string[];
  candidates?: Candidate[];
  updatedSchema?: string;
  updatedOptions?: string[];
}

interface BackgroundResponse<T> {
  ok?: boolean;
  result?: T;
  error?: string;
}

/** 側邊欄 `assist-state` 的回應；labels 讓自訂方案名稱也能出現在下拉選單。 */
interface AssistStateSnapshot {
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

/** 方案 id 只允許英數與常見分隔符；避免把奇怪字串丟進 engine。 */
const ASSIST_SCHEMA_ID = /^[A-Za-z0-9_.-]{1,64}$/;

/** 側邊欄送來的虛擬鍵只取 KeyboardEvent 需要的欄位，不信任其他屬性。 */
function sanitizeAssistKey(value: unknown): KeyDef | null {
  if (!value || typeof value !== 'object') return null;
  const record = value as Record<string, unknown>;
  if (typeof record.key !== 'string' || record.key.length === 0 || record.key.length > 24) return null;
  if (typeof record.code !== 'string' || record.code.length === 0 || record.code.length > 24) return null;
  const label = typeof record.label === 'string' && record.label ? record.label : record.key;
  return { key: record.key, code: record.code, label };
}

async function request<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  const response = (await browser.runtime.sendMessage({
    target: 'background',
    type: 'rime',
    cmd,
    args,
  })) as BackgroundResponse<T> | undefined;
  if (!response) throw new Error('背景服務沒有回應');
  if (!response.ok) throw new Error(response.error || 'Rime 引擎錯誤');
  return response.result as T;
}

export class RimeIme {
  private settings: RimeSettings;
  private readonly overlay: RimeOverlay;
  private readonly quickMenu: RimeQuickMenu;
  private readonly assistPanel: RimeAssistPanel;
  private queue: Promise<void> = Promise.resolve();
  private session: Promise<unknown> | null = null;
  private target: EditableElement | null = null;
  /** 最後一個在這一頁取得焦點的 editable。側邊欄／popup 搶走焦點時頁面會收到
   *  focusout 並把 target 清掉；保留 lastEditable，虛擬鍵盤才有欄位可以送。
   *  focusin 時更新；只有 editable 被移除、停用或別的 frame 取得焦點才失效。 */
  private lastEditable: EditableElement | null = null;
  /** 同一分頁的所有 frame 只有「最後聚焦」的那一個能收側邊欄的按鍵。
   *  tabs.sendMessage 會送到每個 frame，兩個 iframe 都留著 lastEditable 時
   *  同一個按鍵會被送兩次；用 postMessage 在 frame 之間傳遞 token 來選出唯一 owner。 */
  private readonly assistToken = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  private assistOwnerToken: string | null = null;
  private lastAssistBroadcast = '';
  /** focusin／focusout 的世代號；commit 回來時要比對，避免把字插進舊欄位。 */
  private focusGeneration = 0;
  private targetGeneration = -1;
  private composing = false;
  private pending = false;
  /** 最近一次 state 1 的候選窗內容；開快速選單時候選窗會暫時收起，
   *  選單關掉後用它把同一個組字畫面畫回來（不改 Rime session）。 */
  private lastCandidateState: PanelState | null = null;
  private attached = false;
  private asciiMode = false;
  private options: Record<string, boolean> = {};
  private shiftAlone = false;
  /** 每按一次可列印鍵就 +1；結果回來時序號不符代表使用者已經插了符號或停用，
   *  那個字不能再補上（見 insertLiteral／detach）。 */
  private printableEpoch = 0;
  private codeMode = false;
  /** 非拼音方案的碼長提示（例：· ab（2 碼））。 */
  private codeLength = 0;
  private typed = '';

  /** Google Docs 把輸入區放在 0x0 的 about:blank iframe 裡；面板必須掛到 top frame
   *  才看得見，否則候選窗會畫在隱形 iframe 內。 */
  private readonly hoisted: boolean;
  /** 面板（候選窗、行內預編輯、快速選單）實際掛載的文件。hoisted 時是 top document；
   *  三種浮層一定要用同一個 document，座標系才會一致。 */
  private readonly doc: Document;
  private readonly relay = new IframeRelay(
    (index) => this.selectCandidate(index),
    (backward) => this.changePage(backward),
    // top frame 端的轉發候選窗：掛在轉發層自己的 document（座標已在 relay
    // 內換算過），host id 維持 'rime-iframe-overlay' 別動——e2e 認這個 id。
    (onSelect, onPage) =>
      new RimeOverlay(onSelect, onPage, document, 'rime-iframe-overlay'),
  );
  private relayActive = false;
  private readonly topPointer = { x: 0, y: 0 };
  private topPointerListener: { doc: Document; handler: (event: MouseEvent) => void } | null = null;
  private topScrollListener: { view: Window; handler: () => void } | null = null;
  /** hoisted 時用 rAF 追蹤 iframe 在 top viewport 的位置；top scroll 事件在
   *  部分瀏覽器／isolated world 不會送到子 frame 的 window listener，輪詢
   *  frameElement 的位置比依賴 scroll 可靠。只在組字中跑。 */
  private topFrameWatch: ReturnType<typeof setInterval> | null = null;
  private lastFrameRect: { left: number; top: number } | null = null;
  /** 自訂方案不在靜態 catalog 裡，名稱存在 storage；候選窗右下角要顯示它。 */
  private customSchemaLabels = new Map<string, string>();

  constructor(settings: RimeSettings) {
    this.settings = settings;
    this.codeMode = isCodeModeHost(location.hostname, settings);
    // 使用者可設定「每次頁面載入先以英文開始」；Shift 仍可切回中文。
    this.asciiMode = settings.defaultAsciiMode;
    this.options = { ...settings.options };
    const topDoc = topDocument();
    this.hoisted = topDoc !== null;
    this.doc = topDoc ?? document;
    this.overlay = new RimeOverlay(
      (index) => this.selectCandidate(index),
      (backward) => this.changePage(backward),
      this.doc,
    );
    window.addEventListener('message', this.onRelayMessage);
    window.addEventListener('keydown', this.onGlobalToggleKey, true);
    this.quickMenu = new RimeQuickMenu(
      {
        onMode: (ascii) => void this.setAscii(ascii),
        onSchema: (id) => void this.switchSchema(id),
        onOption: (name, value) => this.setOption(name, value),
        onHide: () => {
          // 切方案／切中英等回呼會在 hide() 之後才跑；等它們做完，再依
          // composing 是否還在決定要不要把候選窗畫回來。
          setTimeout(() => this.restoreCandidateAfterQuickMenu(), 0);
        },
      },
      this.doc,
    );
    this.assistPanel = new RimeAssistPanel(
      {
        getSchema: () => this.effectiveSchema(),
        getSchemas: () => this.assistSchemas(),
        getSchemaLabels: () => Object.fromEntries(this.customSchemaLabels),
        onSchema: (id) => {
          // 切方案會重建引擎 session；失敗時不要留下 unhandled rejection，
          // 浮層下一次 refresh() 會顯示實際方案。
          void this.switchSchema(id).catch((error) =>
            console.warn('[rime] assist schema switch failed', error),
          );
        },
        getLanguage: () => this.settings.language,
        getTheme: () => resolveUiMode(this.settings.theme),
        getAnchor: () => this.quickMenuAnchor(),
        getTopLayerAnchor: () => this.topLayerAnchor(),
        canInsert: () => this.hasEditableTarget(),
        onKey: (key) => void this.pressVirtualKey(key),
        onInsert: (text) => this.insertLiteral(text),
        onRestoreFocus: () => this.restoreAssistFocus(),
        // 引擎檔不進版控；由擴充根目錄組 URL，避免 WXT 的 PublicPath 型別缺少此檔。
        symbolsUrl: `${browser.runtime.getURL('/')}engine/prelude/symbols.yaml`,
      },
      this.doc,
    );
    this.syncAppearance();
    this.loadCustomSchemaLabels();
    browser.storage.onChanged.addListener(this.onStorageChanged);
  }

  start(): void {
    this.applyState();
    browser.runtime.onMessage.addListener(this.onRuntimeMessage);
    window.addEventListener('message', this.onAssistFocusMessage);
    // 介面主題設為「跟隨系統」時，作業系統切換深色／淺色要立即反映在候選窗。
    if (typeof window.matchMedia === 'function') {
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
        if (this.settings.theme === 'auto') this.syncAppearance();
      });
    }
  }

  private readonly onRuntimeMessage = (
    message: {
      target?: string;
      type?: string;
      value?: boolean;
      key?: unknown;
      text?: unknown;
      schema?: unknown;
      ascii?: unknown;
      option?: unknown;
      full?: unknown;
    },
    _sender: unknown,
    sendResponse: (value: unknown) => void,
  ): boolean | void => {
    if (!message || message.target !== 'rime-content') return;
    if (message.type === 'get-state') {
      sendResponse(this.statusSnapshot());
      return;
    }
    if (message.type === 'open-quick-menu') {
      void this.toggleQuickMenu();
      sendResponse({ ok: true });
      return true;
    }
    if (message.type === 'open-assist-panel') {
      sendResponse({ ok: this.toggleAssistPanel() });
      return true;
    }
    // 側邊欄（sidepanel.html）的協定：查狀態、送虛擬鍵、插符號、換方案。
    // 只有最後聚焦的 frame 回答；否則 tabs.sendMessage 會隨機拿到某個 iframe
    // 的 canInsert=false，側邊欄就一直是灰的。
    if (message.type === 'assist-state') {
      if (!this.isAssistOwner()) return;
      sendResponse(this.assistSnapshot());
      return;
    }
    if (message.type === 'assist-key') {
      if (!this.isAssistOwner()) return;
      const key = sanitizeAssistKey(message.key);
      sendResponse({ ok: key ? this.pressVirtualKey(key) : false, state: this.assistSnapshot() });
      return true;
    }
    if (message.type === 'assist-insert') {
      if (!this.isAssistOwner()) return;
      const text = typeof message.text === 'string' ? message.text : '';
      const ok = text.length > 0 && text.length <= 64 ? this.insertLiteral(text) : false;
      sendResponse({ ok, state: this.assistSnapshot() });
      return true;
    }
    if (message.type === 'assist-schema') {
      if (!this.isAssistOwner()) return;
      const id = typeof message.schema === 'string' ? message.schema : '';
      if (!ASSIST_SCHEMA_ID.test(id)) {
        sendResponse({ ok: false, state: this.assistSnapshot() });
        return true;
      }
      void this.switchSchemaFromAssist(id)
        .then(() => sendResponse({ ok: true, state: this.assistSnapshot() }))
        .catch((error) => {
          console.warn('[rime] assist schema switch failed', error);
          sendResponse({ ok: false, state: this.assistSnapshot() });
        });
      return true;
    }
    if (message.type === 'assist-mode') {
      if (!this.isAssistOwner()) return;
      void this.setAscii(Boolean(message.ascii))
        .then(() => sendResponse({ ok: true, state: this.assistSnapshot() }))
        .catch(() => sendResponse({ ok: false, state: this.assistSnapshot() }));
      return true;
    }
    if (message.type === 'assist-width') {
      if (!this.isAssistOwner()) return;
      const full = Boolean(message.full);
      // 半形＝ASCII 標點、非全形；全形＝中文標點、全形字寬。
      this.setOption('full_shape', full);
      this.setOption('ascii_punct', !full);
      sendResponse({ ok: true, state: this.assistSnapshot() });
      return true;
    }
    if (message.type === 'assist-option') {
      if (!this.isAssistOwner()) return;
      const option = message.option === 'full_shape' ? 'full_shape' : '';
      if (!option) {
        sendResponse({ ok: false, state: this.assistSnapshot() });
        return true;
      }
      this.setOption(option, Boolean(message.value));
      sendResponse({ ok: true, state: this.assistSnapshot() });
      return true;
    }
    if (message.type === 'set-ascii') {
      void this.setAscii(Boolean(message.value));
      sendResponse({ ok: true });
      return true;
    }
    if (message.type === 'toggle-ascii') {
      void this.setAscii(!this.asciiMode);
      sendResponse({ ok: true });
      return true;
    }
    if (message.type === 'diagnose-type') {
      // 診斷頁用：真的送一個樣本碼給引擎，確認「方案已載入、組字有候選」，
      // 不是只看 content script 有沒有掛上 listener。測完立刻 Escape，不碰頁面。
      const schema = this.settings.schema;
      const sample = /^bopomofo/.test(schema) ? 'su3' : schema === 'quick5' || schema === 'cangjie5' ? 'ab' : 'ni';
      void this.enqueue(async () => {
        try {
          await this.ensureSession();
          const result = await request<{ state: number; candidates?: unknown[] }>('process', { input: sample });
          sendResponse({ ok: true, sample, state: result.state, candidates: result.candidates?.length ?? 0 });
        } catch (error) {
          sendResponse({ ok: false, sample, error: String(error) });
        } finally {
          // Always leave the shared session empty; a failed probe must not
          // leave a half-composed sample behind for the next tab.
          await request('process', { input: '{Escape}' }).catch(() => undefined);
        }
      });
      return true;
    }
    if (message.type === 'diagnose') {
      // 診斷頁用：回報這一個 frame 的實際狀態，讓使用者看得出「哪一層斷了」。
      sendResponse({
        ok: true,
        enabled: this.settings.enabled,
        attached: this.attached,
        active: this.active,
        asciiMode: this.asciiMode,
        schema: this.settings.schema,
        blacklisted: isBlacklisted(location.hostname, this.settings.blacklist),
        overlayMounted: this.overlay.isMounted(),
        quickMenuHost: Boolean(this.doc.getElementById('rime-quick-menu')),
        topFrame: window.top === window,
        insertStrategy: this.lastInsertStrategy,
        visibility: document.visibilityState,
        focused: document.hasFocus(),
      });
      return;
    }
  };

  // ── 側邊欄輸入輔助 ─────────────────────────────────────────────────────

  /**
   * 這個分頁真正可切的方案：settings.enabledSchemas 排除 aux（例如當地基的
   * 朙月全拼），目前方案一定要在清單裡，否則下拉選單會顯示一個不存在的值。
   */
  private assistSchemas(): string[] {
    const current = this.effectiveSchema();
    const ids = this.settings.enabledSchemas.filter((id) => schemaMeta(id)?.kind !== 'aux');
    if (!ids.includes(current)) ids.unshift(current);
    return [...new Set(ids)];
  }

  private assistSnapshot(): AssistStateSnapshot {
    const language = resolveLanguage(this.settings.language);
    const schemas = this.assistSchemas();
    const labels: Record<string, string> = {};
    for (const id of schemas) {
      const label = this.customSchemaLabels.get(id) ?? schemaLabel(id);
      labels[id] = translateText(label, language);
    }
    return {
      schema: this.effectiveSchema(),
      schemas,
      labels,
      label: this.schemaDisplayName(),
      enabled: this.settings.enabled && !isBlacklisted(location.hostname, this.settings.blacklist),
      canInsert: this.hasEditableTarget(),
      asciiMode: this.asciiMode,
      fullShape: this.options.full_shape === true,
      asciiPunct: this.options.ascii_punct === true,
    };
  }

  /** 只有最後聚焦的 frame 回答側邊欄、也才真的送按鍵。 */
  private isAssistOwner(): boolean {
    return this.assistOwnerToken === null || this.assistOwnerToken === this.assistToken;
  }

  /**
   * 宣告「這個 frame 現在是最後聚焦的」。
   *
   * 先送給 top frame，由 top 往下轉發給所有子 frame（含巢狀 iframe）；收到
   * 別的 token 的 frame 會清掉自己的 lastEditable，確保側邊欄的按鍵只送一次。
   */
  private claimAssistFocus(): void {
    this.assistOwnerToken = this.assistToken;
    this.lastAssistBroadcast = '';
    try {
      // targetOrigin 原本用 '*'：父頁若中途導航到別的 origin，token 會投過去。
      // 已交握（父端是 top）時鎖定交握收到的 origin；巢狀或未交握時維持 '*'。
      (window.top ?? window).postMessage({ __rimeAssistFocus: this.assistToken }, this.relay.pinnedTopOrigin() ?? '*');
    } catch {
      // 跨來源或文件已卸載：至少這個 frame 自己知道。
    }
  }

  private relayAssistFocus(token: string): void {
    let count = 0;
    try {
      count = window.frames.length;
    } catch {
      return;
    }
    for (let index = 0; index < count; index += 1) {
      try {
        window.frames[index]?.postMessage({ __rimeAssistFocus: token }, '*');
      } catch {
        // 子 frame 已卸載；下一個 focusin 會重新宣告。
      }
    }
  }

  private applyAssistOwner(token: string): void {
    if (this.assistOwnerToken === token) return;
    this.assistOwnerToken = token;
    if (token === this.assistToken) {
      this.lastAssistBroadcast = '';
      return;
    }
    // 別的 frame 拿到焦點：這裡留著的欄位不能再收側邊欄的鍵，否則同一個
    // 按鍵會在兩個 iframe 各插一次。組字中的 target 先留著讓 commit 有機會
    // 完成（commit 自己會檢查焦點，不會插錯）。
    this.lastEditable = null;
    if (!this.composing && !this.pending) this.target = null;
  }

  private readonly onAssistFocusMessage = (event: MessageEvent): void => {
    const data = event.data as { __rimeAssistFocus?: unknown } | null;
    if (!data || typeof data !== 'object') return;
    const token = data.__rimeAssistFocus;
    if (typeof token !== 'string' || token.length === 0 || token.length > 80) return;
    this.applyAssistOwner(token);
    this.relayAssistFocus(token);
  };

  /**
   * 把目前狀態推給側邊欄：focusin／focusout、方案或語言變更時呼叫。
   * 側邊欄開著但沒在輪詢，沒有這則廣播就要手動按「重新整理」才會亮起來。
   */
  private broadcastAssistState(): void {
    if (!this.isAssistOwner()) return;
    const state = this.assistSnapshot();
    const key = JSON.stringify(state);
    if (key === this.lastAssistBroadcast) return;
    this.lastAssistBroadcast = key;
    void browser.runtime
      .sendMessage({ target: 'rime-assist', type: 'assist-state', state })
      .catch(() => undefined);
  }

  /** 側邊欄換方案用的公開入口；實際邏輯仍走既有的 switchSchema()。 */
  public async switchSchemaFromAssist(id: string): Promise<void> {
    await this.switchSchema(id);
    this.broadcastAssistState();
  }

  private trackTopPointer(): void {
    if (!this.hoisted || this.topPointerListener) return;
    try {
      const topDoc = this.doc;
      if (topDoc === document) return;
      const handler = (event: MouseEvent): void => {
        this.topPointer.x = event.clientX;
        this.topPointer.y = event.clientY;
      };
      topDoc.addEventListener('mousemove', handler, { capture: true, passive: true });
      this.topPointerListener = { doc: topDoc, handler };
    } catch {
      // top frame 不可存取時（跨網域）就退回 .kix-cursor 或固定位置。
    }
  }

  private untrackTopPointer(): void {
    const tracked = this.topPointerListener;
    if (!tracked) return;
    this.topPointerListener = null;
    try {
      tracked.doc.removeEventListener('mousemove', tracked.handler, true);
    } catch {
      // 文件已經卸載，listener 會跟著消失。
    }
  }

  /** 追蹤 iframe 在 top viewport 的位置；top frame 捲動時子 frame 的 scroll
   *  不一定會收到，所以組字期間用 rAF 檢查 frameElement 的 rect。 */
  private startTopFrameWatch(): void {
    if (!this.hoisted || this.topFrameWatch) return;
    const tick = (): void => {
      if (!this.hoisted || !this.active || !this.target) {
        this.lastFrameRect = null;
        return;
      }
      const rect = visibleFrameRect();
      if (!rect) return;
      const last = this.lastFrameRect;
      if (!last || Math.abs(rect.left - last.left) > 0.5 || Math.abs(rect.top - last.top) > 0.5) {
        this.lastFrameRect = { left: rect.left, top: rect.top };
        this.overlay.reposition(this.anchorRect());
      }
    };
    // 不用 requestAnimationFrame：部分瀏覽器在子 frame／背景頁會把 rAF 節流到
    // 幾乎不跑，setInterval 才能穩定追上 top frame 捲動。
    this.topFrameWatch = setInterval(tick, 120);
    tick();
  }

  private stopTopFrameWatch(): void {
    if (this.topFrameWatch !== null) clearInterval(this.topFrameWatch);
    this.topFrameWatch = null;
    this.lastFrameRect = null;
  }

  /** hoisted 時候選窗畫在 top frame；top frame 捲動不會觸發子 frame 的 scroll，
   *  一定要另外監聽 top window，否則候選窗會留在舊位置。 */
  private trackTopScroll(): void {
    if (!this.hoisted || this.topScrollListener) return;
    const view = this.doc.defaultView;
    if (!view) return;
    const handler = (): void => {
      if (!this.active || this.relayActive || !this.target) return;
      // 等到下一個 frame 再量：scroll 事件可能在版面位置更新前就送出，
      // 立刻讀 frameElement／caret 會拿到捲動前的舊座標（候選窗留在原處）。
      requestAnimationFrame(() => {
        if (!this.active || this.relayActive || !this.target) return;
        this.overlay.reposition(this.anchorRect());
      });
    };
    try {
      view.addEventListener('scroll', handler, true);
      this.topScrollListener = { view, handler };
    } catch {
      // 拿不到 top window 就維持原本（子 frame）的 scroll 行為。
    }
  }

  private untrackTopScroll(): void {
    const tracked = this.topScrollListener;
    if (!tracked) return;
    this.topScrollListener = null;
    try {
      tracked.view.removeEventListener('scroll', tracked.handler, true);
    } catch {
      // 同上。
    }
  }

  /** top layer 的 anchor：hoisted 時游標在子 frame，但 iframe 元素在 top doc；
   *  用 frameElement 才能讓候選窗找到包住 iframe 的 modal dialog。 */
  private topLayerAnchor(): Element | null {
    if (!this.hoisted) return this.target;
    try {
      return window.frameElement;
    } catch {
      return null;
    }
  }

  private anchorRect(): CaretRect {
    if (this.hoisted) {
      const frame = visibleFrameRect();
      if (frame && this.target) {
        const rect = getCaretRect(this.target);
        const offset = frameOffset();
        return {
          left: rect.left + offset.left,
          top: rect.top + offset.top,
          bottom: rect.bottom + offset.top,
          height: rect.height,
        };
      }
      try {
        const topDoc = window.top!.document;
        // Google Docs 會在 DOM 裡放一個 0 寬的 caret 標記（kix-cursor），
        // 位置就是畫布上的游標；用它來定位候選窗。
        const cursor = topDoc.querySelector<HTMLElement>('.kix-cursor');
        if (cursor) {
          const rect = cursor.getBoundingClientRect();
          if (rect.left || rect.top) {
            const height = Math.max(18, rect.height);
            return { left: rect.left, top: rect.top, bottom: rect.top + height, height };
          }
        }
      } catch {
        // 忽略，往下用滑鼠位置。
      }
      if (this.topPointer.x || this.topPointer.y) {
        return {
          left: this.topPointer.x,
          top: this.topPointer.y,
          bottom: this.topPointer.y,
          height: 18,
        };
      }
      return { left: 120, top: 120, bottom: 120, height: 18 };
    }
    return this.target ? getCaretRect(this.target) : { left: 0, top: 0, bottom: 0, height: 20 };
  }

  private syncAppearance(): void {
    const theme = this.settings.candidateTheme;
    const mode = resolveUiMode(this.settings.theme);
    this.overlay.setAppearance({
      palette: resolvePalette(theme, mode),
      fontSize: this.settings.fontSize,
      showComments: this.settings.showComments,
      candidateLayout: this.settings.candidateLayout,
      radius: theme.radius,
      spacing: theme.spacing,
      fontFamily: theme.fontFamily,
      inlinePreedit: this.settings.inlinePreedit,
    });
    this.relay.setAppearance({
      palette: resolvePalette(theme, mode),
      fontSize: this.settings.fontSize,
      showComments: this.settings.showComments,
      candidateLayout: this.settings.candidateLayout,
      radius: theme.radius,
      spacing: theme.spacing,
      fontFamily: theme.fontFamily,
      inlinePreedit: this.settings.inlinePreedit,
    });
    this.assistPanel.refresh();
    this.broadcastAssistState();
  }

  private get active(): boolean {
    return this.composing || this.pending;
  }

  private applyState(): void {
    const blacklisted = isBlacklisted(location.hostname, this.settings.blacklist);
    const shouldAttach = this.settings.enabled && !blacklisted;
    if (shouldAttach && !this.attached) this.attach();
    if (!shouldAttach && this.attached) this.detach();
    this.reportStatus();
    this.broadcastAssistState();
  }

  private attach(): void {
    if (this.attached) return;
    this.attached = true;
    window.addEventListener('keydown', this.onKeyDownProxy, true);
    window.addEventListener('keyup', this.onKeyUpProxy, true);
    window.addEventListener('scroll', this.onScroll, true);
    window.addEventListener('resize', this.onResize, true);
    document.addEventListener('focusin', this.onFocusIn, true);
    // bfcache 回來後 page 沒有重新載入，設定可能已在別的分頁改過。
    window.addEventListener('pageshow', this.onPageShow);
    document.addEventListener('focusout', this.onFocusOut, true);
    // 所有分頁共用同一個 Rime session；切走或重新載入時一定要取消組字，
    // 否則下一個分頁的第一個按鍵會接在舊的 preedit 後面（疊字）。
    document.addEventListener('visibilitychange', this.onVisibilityChange);
    window.addEventListener('pagehide', this.onPageHide);
    window.addEventListener('focus', this.onWindowFocus);
    this.trackTopPointer();
    this.trackTopScroll();
    // focusin 不會再來：掛上之前可編輯欄位可能已經有焦點（autofocus、bfcache
    // 回來，或停用後再啟用時原本的欄位還focus著）。這裡主動宣告一次，
    // 子 frame 的候選窗轉發才拿得到父端的 nonce。
    const active = deepActiveElement();
    if (active && isEditableElement(active)) this.relay.claimEditableFocus();
  }

  private detach(): void {
    if (!this.attached) return;
    this.attached = false;
    window.removeEventListener('keydown', this.onKeyDownProxy, true);
    window.removeEventListener('keyup', this.onKeyUpProxy, true);
    window.removeEventListener('scroll', this.onScroll, true);
    window.removeEventListener('resize', this.onResize, true);
    document.removeEventListener('focusin', this.onFocusIn, true);
    window.removeEventListener('pageshow', this.onPageShow);
    document.removeEventListener('focusout', this.onFocusOut, true);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    window.removeEventListener('pagehide', this.onPageHide);
    window.removeEventListener('focus', this.onWindowFocus);
    this.untrackTopPointer();
    this.untrackTopScroll();
    this.pending = false;
    this.composing = false;
    this.focusGeneration += 1;
    this.target = null;
    this.lastEditable = null;
    // 停用後還在路上的按鍵結果不能再補字。
    this.printableEpoch += 1;
    this.quickMenu.hide();
    this.assistPanel.hide();
    this.hidePanel();
    // 所有分頁共用同一個 Rime session。停用／黑名單後 session 若沒重置，
    // 下一個字會接在舊的 preedit 後面；Escape 只送不等待，不能卡住停用流程。
    if (this.session) {
      this.session = null;
      void request('process', { input: '{Escape}' }).catch(() => undefined);
    }
  }

  private readonly onStorageChanged = (
    changes: Record<string, unknown>,
    area: string,
  ): void => {
    if (area !== 'local') return;
    if (changes.customSchemas) this.loadCustomSchemaLabels();
    if (!changes.settings) return;
    void getSettings().then((next) => {
      // getSettings() 有快取：同一個物件代表這段期間沒有任何實際變更（也包含
      // 自己剛寫回的設定），不必再整輪同步。
      if (next === this.settings) return;
      const previous = this.settings;
      const previousSchema = schemaForHostname(location.hostname, previous, location.pathname);
      this.settings = next;
      this.codeMode = isCodeModeHost(location.hostname, next);
      const schemaChanged = schemaForHostname(location.hostname, next, location.pathname) !== previousSchema;
      const pageSizeChanged = next.pageSize !== previous.pageSize;
      const optionsChanged = !sameOptions(next.options, previous.options);
      if (optionsChanged) {
        this.options = { ...next.options };
        if (this.session) void this.applyOptions().catch((error) => console.warn('[rime] option sync failed', error));
      }
      this.syncAppearance();
      if (pageSizeChanged && next.enabled) {
        void request('setPageSize', { size: next.pageSize }).catch((error) =>
          console.warn('[rime] page size sync failed', error),
        );
      }
      if (schemaChanged) {
        this.session = null;
        this.pending = false;
        this.composing = false;
        this.hidePanel();
      }
      this.applyState();
      if (schemaChanged && this.attached) {
        void this.ensureSession().catch((error) => console.warn('[rime] schema switch failed', error));
      }
    });
  };

  /** 工具列 action badge 的資料來源；狀態真的變了才送，避免每次按鍵都發訊息。 */
  private reportedStatus = '';
  private engineState: 'loading' | 'ready' | 'error' = 'loading';

  private statusSnapshot(): {
    enabled: boolean;
    blocked: boolean;
    asciiMode: boolean;
    schema: string;
    engine: 'loading' | 'ready' | 'error';
    active: boolean;
  } {
    return {
      enabled: this.settings.enabled,
      blocked: isBlacklisted(location.hostname, this.settings.blacklist),
      asciiMode: this.asciiMode,
      schema: this.effectiveSchema(),
      engine: this.engineState,
      active: this.active,
    };
  }

  private reportStatus(): void {
    if (window.top !== window) return;
    const snapshot = this.statusSnapshot();
    const key = JSON.stringify(snapshot);
    if (key === this.reportedStatus) return;
    this.reportedStatus = key;
    void browser.runtime
      .sendMessage({ target: 'background', type: 'status', ...snapshot })
      .catch(() => undefined);
  }

  private markEngine(state: 'loading' | 'ready' | 'error'): void {
    if (this.engineState === state) return;
    this.engineState = state;
    this.reportStatus();
  }

  private matchesMenuHotkey(event: KeyboardEvent): boolean {
    if (this.settings.menuHotkey === 'off') return false;
    const plain = !event.shiftKey && !event.metaKey && !event.altKey;
    if (!plain) return false;
    // 與 F4 同款：選單鍵只在焦點位於 editable 時生效，否則 Ctrl+` 會被
    // 全站吞掉，使用者按不到網站自己的 Ctrl+` 快捷鍵（如 Slack 的 code block）。
    const byCtrlBackquote =
      this.settings.menuHotkey !== 'f4' &&
      event.ctrlKey &&
      event.key === '`' &&
      Boolean(getEditableFromEvent(event));
    const byF4 =
      this.settings.menuHotkey !== 'ctrl-backquote' &&
      !event.ctrlKey &&
      event.key === 'F4' &&
      Boolean(getEditableFromEvent(event));
    return byCtrlBackquote || byF4;
  }

  /**
   * 同步例外會讓整個 keydown 監聽器看起來「沒反應」，包一層把錯誤留在 console。
   */
  private readonly onRelayMessage = (event: MessageEvent): void => {
    this.relay.handle(event);
  };

  private readonly onKeyDownProxy = (event: KeyboardEvent): void => {
    try {
      this.onKeyDown(event);
    } catch (error) {
      console.error('[rime] keydown failed:', String(error), (error as Error)?.stack);
    }
  };

  private readonly onKeyUpProxy = (event: KeyboardEvent): void => {
    try {
      this.onKeyUp(event);
    } catch (error) {
      console.error('[rime] keyup failed:', String(error), (error as Error)?.stack);
    }
  };

  /**
   * 全擴充功能的開關（Ctrl+Shift+Space）。Chrome／Firefox 的 `commands` API 會在
   * 瀏覽器層先攔到；頁面內仍補一次監聽，作為 commands API 沒有觸發時的備援。
   * 這個監聽器不受 `attached` 影響，關掉之後才還能用同一個鍵打開；
   * background 會用 400ms 去重，兩邊同時觸發也只切一次。
   */
  private readonly onGlobalToggleKey = (event: KeyboardEvent): void => {
    if (!event.ctrlKey || !event.shiftKey || event.metaKey || event.altKey) return;
    if (event.key !== ' ' && event.code !== 'Space') return;
    if (isBlacklisted(location.hostname, this.settings.blacklist)) return;
    event.preventDefault();
    event.stopPropagation();
    void browser.runtime
      .sendMessage({ target: 'background', type: 'toggle-enabled' })
      .catch(() => undefined);
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (!this.attached) return;
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    // Some pages / IMEs emit placeholder keydowns; treating them as real keys
    // would clear the "lone Shift" state before its keyup arrives.
    if (event.key === 'Unidentified') return;

    // 面板內的搜尋框在打字：那是面板自己的輸入，不能轉給 Rime，也不能因為
    // 焦點跑到 shadow DOM 就把目前 editable 清掉。面板的 Esc 由它自己處理。
    if (this.assistPanel.ownsEvent(event) || this.assistPanel.ownsNode(event.target as Node | null)) return;

    // 面板開著時 Esc 先收面板；不要順手取消組字，讓使用者再按一次 Esc 才取消。
    if (this.assistPanel.isOpen && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.assistPanel.hide();
      return;
    }

    // 程式碼模式：編輯器的 Tab 與快捷鍵優先。Tab 若在組字中，先取消組字再放行。
    if (this.codeMode) {
      if (event.key === 'Tab') {
        if (this.composing) this.cancelComposition();
        return;
      }
      if (this.matchesMenuHotkey(event)) return;
    }

    // The native Rime schema menu (Ctrl+` / F4) is configurable because
    // both keys are also used by websites and the browser itself.
    if (this.matchesMenuHotkey(event)) {
      const editable = getEditableFromEvent(event);
      if (editable) {
        this.target = editable;
        this.lastEditable = editable;
        this.targetGeneration = this.focusGeneration;
      }
      event.preventDefault();
      event.stopPropagation();
      void this.toggleQuickMenu();
      return;
    }

    // 快速選單開啟時，所有按鍵都先歸它處理。面板本身不搶 focus，
    // 所以按鍵必須由這裡轉進去，否則選單只能用滑鼠操作。
    if (this.quickMenu.isVisible) {
      // 未選擇前，任何按鍵都不要漏進頁面或 Rime；只由選單處理方向鍵、
      // 數字、Enter、Esc。連 Ctrl+V 貼上也一併擋住，避免繞過「選單開著時
      // 不輸入」的規則。要恢復打字請先 Esc 關閉選單。
      this.quickMenu.handleKeyDown(event);
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    const target = getEditableFromEvent(event);
    if (!target) return;
    this.target = target;
    this.lastEditable = target;
    this.targetGeneration = this.focusGeneration;

    // Tab 是編輯器的呼吸鍵（縮排／接受 suggestion）；組字中不要送進 Rime
    // （朙月拼音會把 Tab 當 Shift+Right 切音節）。先取消組字，再把 Tab 交給頁面。
    if (event.key === 'Tab' && this.composing) {
      this.cancelComposition();
      return;
    }

    // Lone Shift toggles Chinese/English in both directions, so it has to be
    // handled before the English-mode pass-through below.
    if (event.key === 'Shift') {
      this.shiftAlone = !this.active;
      return;
    }
    this.shiftAlone = false;

    // English mode is a pass-through; do not swallow keystrokes just to
    // insert them again ourselves.
    if (!this.active && this.asciiMode) return;

    // While composing, let browser / OS shortcuts through. Rime only needs
    // Ctrl+` (toggle ASCII) from this set; everything else would otherwise
    // block Cmd+R, Ctrl+C, Ctrl+Z, etc. 修正後的 Ctrl+` 選單鍵只在 editable
    // 內生效（上方已先消費），所以這裡的 Ctrl+` 例外只剩 menuHotkey 關閉
    // 或設成 F4 時會走到——此時它仍交給 Rime 當 ASCII 切換。
    if (
      this.active &&
      (event.metaKey || event.altKey || (event.ctrlKey && !(event.key === '`' && !event.shiftKey)))
    ) {
      this.cancelComposition();
      return;
    }

    // 翻頁鍵：Rime 預設 PageUp/PageDown；有些人習慣 -/=、,/. 或左右方向鍵。
    // 只在組字中接手，其他時候一律讓頁面自己處理。
    if (this.composing && !this.codeMode) {
      const page = this.pagingInput(event);
      if (page) {
        event.preventDefault();
        event.stopPropagation();
        this.enqueue(async () => {
          await this.ensureSession();
          const result = await request<RimeResult>('process', { input: page });
          this.handleResult(result);
        });
        return;
      }
    }

    if (!this.active) {
      if (event.key === ' ') return;
      if (!(isPrintableKey(event) || event.key === 'F4')) return;
    }

    // 程式碼模式：非組字時標點直接給編輯器，避免半形符號被 Rime 吃掉。
    if (this.codeMode && !this.composing && /^[=+\-*/\\[\]{}()<>;:'"`,.!?@#$%^&|~_]$/.test(event.key)) return;

    // 注音（bopomofo）的非組字狀態：`,` `.` 在注音鍵盤上是 ㄝ／ㄡ，但台灣
    // 用家（微軟注音習慣）預期打的是全形逗號、句號。組字中仍然把按鍵交給
    // Rime（選字／翻頁不變），非組字時直接插入，不讓注音方案把它吃成注音碼。
    if (
      !this.composing &&
      !this.pending &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      (event.key === ',' || event.key === '.') &&
      /^bopomofo/.test(this.effectiveSchema())
    ) {
      event.preventDefault();
      event.stopPropagation();
      this.insert(event.key === ',' ? '，' : '。');
      return;
    }

    let mapped = keyToRime(event);
    if (!mapped) return;
    // 注音（bopomofo）的 schema 把空白綁成 toggle_selection（多重選字），
    // 但使用者（尤其微軟注音）期待空白＝上屏。組字中把空白改成 Return，
    // 與 Enter 等價；非組字時仍讓空白正常通過。
    // 用 effectiveSchema()：站點方案覆寫（siteSchemas）也可能把這一頁換成注音，
    // 只看全域 settings.schema 會讓覆寫站點的空白鍵行為不對。
    // 用 composing || pending：冷啟動（第一鍵還在路上）或 queue 堵住時
    // composing 尚未翻 true，只看 composing 會把空白直送 toggle_selection
    // （選字鍵誤動作）。pending 代表「鍵已送出、結果未回」，此時引擎內
    // 已有 preedit，空白應視為組字中。
    if ((this.composing || this.pending) && event.key === ' ' && /^bopomofo/.test(this.effectiveSchema())) {
      mapped = { ...mapped, input: '{Return}', release: '{Release+Return}' };
    }

    event.preventDefault();
    event.stopPropagation();
    this.pending = true;
    // 這顆字的字面與當下的作廢序號要跟著 task 一起排隊；不能放在共用欄位，
    // 否則連打兩個字時後一個會蓋掉前一個，state 3 補字就補錯。
    const printable = mapped.printable ? event.key : null;
    const printableEpoch = this.printableEpoch;
    if (event.key === 'Backspace') {
      this.codeLength = Math.max(0, this.codeLength - 1);
      this.typed = this.typed.slice(0, -1);
    } else if (isPrintableKey(event) && event.key.length === 1) {
      this.codeLength += 1;
      this.typed += event.key;
    }

    this.enqueue(async () => {
      await this.ensureSession();
      const result = await request<RimeResult>('process', { input: mapped.input });
      this.handleResult(result, printable, printableEpoch);
    });
  };

  /** 依設定把按鍵翻成 Rime 的翻頁指令；不是翻頁鍵就回 null。 */
  private pagingInput(event: KeyboardEvent): '{Page_Up}' | '{Page_Down}' | null {
    if (event.ctrlKey || event.metaKey || event.altKey) return null;
    switch (this.settings.pageKeys) {
      case 'minus_equal':
        if (event.key === '-') return '{Page_Up}';
        if (event.key === '=') return '{Page_Down}';
        return null;
      case 'comma_period':
        if (event.key === ',') return '{Page_Up}';
        if (event.key === '.') return '{Page_Down}';
        return null;
      case 'left_right':
        if (event.key === 'ArrowLeft') return '{Page_Up}';
        if (event.key === 'ArrowRight') return '{Page_Down}';
        return null;
      default:
        if (event.key === 'PageUp') return '{Page_Up}';
        if (event.key === 'PageDown') return '{Page_Down}';
        return null;
    }
  }

  private readonly onKeyUp = (event: KeyboardEvent): void => {
    if (!this.attached) return;
    if (event.key === 'Unidentified') return;
    if (this.assistPanel.ownsEvent(event) || this.assistPanel.ownsNode(event.target as Node | null)) return;
    if (event.key === 'Shift') {
      if (this.shiftAlone && !this.active) void this.toggleAscii();
      this.shiftAlone = false;
      return;
    }
    this.shiftAlone = false;
    if (!this.active) return;
    const mapped = keyToRime(event);
    if (!mapped) return;
    event.preventDefault();
    event.stopPropagation();
    this.enqueue(async () => {
      await this.ensureSession();
      await request('process', { input: mapped.release });
    });
  };

  private readonly onScroll = (): void => {
    if (!this.active || !this.target) return;
    // 座標一律走 anchorRect()：hoisted 時它會把子 frame 的 caret 換成 top frame 座標，
    // 直接 reposition(getCaretRect(target)) 會少掉 frameOffset，面板黏在左上角。
    // scroll 事件可能先於版面更新，延到下一帧再量。
    requestAnimationFrame(() => {
      if (this.active && this.target) this.overlay.reposition(this.anchorRect());
    });
  };

  private readonly onResize = (): void => {
    if (!this.active || !this.target) return;
    requestAnimationFrame(() => {
      if (this.active && this.target) this.overlay.reposition(this.anchorRect());
    });
  };

  /**
   * 所有分頁共用同一個 Rime session。別的 tab 切過方案後，回到這個 tab
   * 要把 session 切回這個網站該用的方案，否則會拿到上一個 tab 的方案。
   */
  private readonly onWindowFocus = (): void => {
    if (!this.attached || document.hidden || this.active || !this.session) return;
    void request('setIME', { schema: this.effectiveSchema() }).catch((error) =>
      console.warn('[rime] tab schema restore failed', error),
    );
  };

  private readonly onPageShow = (): void => {
    // pagehide 會拆掉 top frame 的 scroll／mousemove 監聽；bfcache 回來後要補回來。
    if (this.attached) {
      this.trackTopPointer();
      this.trackTopScroll();
    }
    void getSettings()
      .then((next) => {
        this.settings = next;
        this.codeMode = isCodeModeHost(location.hostname, next);
        this.options = { ...next.options };
        this.applyState();
        this.syncAppearance();
      })
      .catch(() => undefined);
  };

  private readonly onFocusIn = (event: FocusEvent): void => {
    // 焦點跑到面板（符號搜尋框）時，頁面的 editable 還是同一個；保留 target。
    if (this.assistPanel.ownsEvent(event) || this.assistPanel.ownsNode(event.target as Node | null)) return;
    const next = getEditableFromEvent(event);
    if (next) {
      // 記住最後一個 editable：之後焦點被側邊欄／popup 搶走時，虛擬鍵盤
      // 還知道要送回哪個欄位。同時宣告這個 frame 是側邊欄的目標。
      this.lastEditable = next;
      this.claimAssistFocus();
      // 向父端發「可編輯焦點」訊號：父端只跟發過訊號的 frame 做 nonce 交握，
      // 跨來源子 frame 的候選窗轉發（show／hide／select）才有真來源保證。
      this.relay.claimEditableFocus();
    }
    // 焦點換了就不能再用舊 target 收 commit；世代號讓 in-flight 的結果自動失效。
    this.focusGeneration += 1;
    if (next && next === this.target) {
      this.broadcastAssistState();
      return;
    }
    this.target = null;
    if (this.active) this.cancelComposition();
    this.broadcastAssistState();
  };

  /**
   * focus 離開輸入框（例如點到頁面空白處）時，候選窗不該留在畫面上。
   * 這裡只收起浮層並取消組字，避免下一次按鍵從舊狀態接續。
   *
   * 例外：焦點離開整個分頁（點了側邊欄、popup、開發者工具或別的視窗）時，
   * 頁面的 editable 還是同一個，不能把 target／lastEditable 清掉——側邊欄的
   * 虛擬鍵盤要靠它把字送回去。換到同一分頁的另一個 iframe 時這裡也會看到
   * document.hasFocus() === false，那種情況由拿到焦點的 frame 發出 claim，
   * 把其他 frame 的 lastEditable 清掉。
   */
  private readonly onFocusOut = (event: FocusEvent): void => {
    const next = event.relatedTarget;
    // 面板開著時點它的搜尋框：relatedTarget 會被 shadow DOM 重定向成面板宿主；
    // hoisted 時（面板在 top document）子 frame 的 relatedTarget 是 null。
    if (this.assistPanel.isOpen) {
      if (next instanceof Node && this.assistPanel.ownsNode(next)) return;
    }
    if (!next && !document.hasFocus()) {
      this.broadcastAssistState();
      return;
    }
    this.focusGeneration += 1;
    if (next instanceof Element && next.closest('#rime-ime-overlay, #rime-quick-menu, #rime-assist-panel')) {
      this.broadcastAssistState();
      return;
    }
    // 不管焦點有沒有跑到別的輸入框，舊 target 都不能再收 commit（也不要搶回焦點）。
    this.target = null;
    if (!this.active) {
      this.broadcastAssistState();
      return;
    }
    const stillEditable = next instanceof Element && isEditableElement(next);
    if (stillEditable) {
      this.broadcastAssistState();
      return;
    }
    this.cancelComposition();
    this.broadcastAssistState();
  };

  private readonly onVisibilityChange = (): void => {
    if (document.hidden && this.composing) this.cancelComposition();
  };

  private readonly onPageHide = (event: PageTransitionEvent): void => {
    if (this.composing) this.cancelComposition();
    this.stopTopFrameWatch();
    this.untrackTopPointer();
    this.untrackTopScroll();
    // bfcache 會把頁面原樣帶回來（pageshow 會補回監聽）；真正卸載時才釋放選單的
    // document／window listener，否則整份文件會被這些 listener 拖住。
    if (!event.persisted) {
      this.quickMenu.destroy();
      this.assistPanel.destroy();
    }
  };

  private cancelComposition(): void {
    this.pending = false;
    this.composing = false;
    this.hidePanel();
    if (!this.session) return;
    this.enqueue(async () => {
      await this.ensureSession();
      await request('process', { input: '{Escape}' });
    });
  }

  private hidePanel(): void {
    this.codeLength = 0;
    this.typed = '';
    this.stopTopFrameWatch();
    if (this.relayActive) this.relay.hide();
    this.relayActive = false;
    this.overlay.hide();
    this.lastCandidateState = null;
    // 候選窗收起來後，面板可以回到 caret 旁邊比較高的位置。
    this.assistPanel.reposition();
  }

  /** 開快速選單時先收起候選窗（不取消組字），選單關掉後再畫回來。 */
  private hideCandidatePanelForQuickMenu(): void {
    this.stopTopFrameWatch();
    if (this.relayActive) this.relay.hide();
    this.relayActive = false;
    this.overlay.hide();
  }

  /**
   * 把 state 1 的候選窗畫出來。暫存最近一次內容，讓快速選單關掉後可以
   * 原樣重畫；選單開著期間若有結果回來（例如開選單前最後一鍵還在路上），
   * 只更新暫存，不搶在選單上面畫。
   */
  private presentCandidateState(state: PanelState): void {
    this.lastCandidateState = state;
    if (this.quickMenu.isVisible) return;
    // caret 只量一次：候選窗與輸入輔助面板共用同一組座標，避免一次按鍵
    // 量兩次 caret（input／textarea 各要一次強制 layout）。
    const rect = this.anchorRect();
    if (!this.hoisted && window.top !== window) {
      this.relayActive = true;
      this.relay.show(state, rect);
    } else {
      this.relayActive = false;
      // 候選窗要畫進和游標同一個 top layer（網站開著 modal dialog 時才不會被壓住）；
      // hoisted 版的目標在子 frame 裡，跨文件拿不到祖先，交給 overlay 自己退回路文件。
      this.overlay.show(state, rect, this.topLayerAnchor());
      this.startTopFrameWatch();
    }
    // 候選窗剛出現；輸入輔助面板若開著，要讓它避開候選窗。
    this.assistPanel.reposition(rect);
  }

  /**
   * 快速選單關掉後把組字的候選窗畫回來。切方案／切中英／焦點離開輸入框都會
   * 令 composing 變 false（狀態已被清走），這種情況不要還原；只有選項切換
   * （例如繁→簡）保留了組字，才需要把同一個 preedit 與候選接回去。
   */
  private restoreCandidateAfterQuickMenu(): void {
    if (!this.attached || !this.composing || this.quickMenu.isVisible) return;
    const state = this.lastCandidateState;
    if (!state) return;
    this.presentCandidateState(state);
  }

  private enqueue(task: () => Promise<void>): void {
    this.queue = this.queue.then(task).catch((error) => {
      console.warn('[rime]', error);
      // 引擎（worker／offscreen）可能已經重啟：新 worker 的 session 是空的，
      // 但這裡的快取仍是舊的 resolved promise，不重的話之後每個按鍵都會
      // 失敗到使用者重載頁面。清掉快取，下一個按鍵會自動 setIME 重建。
      this.session = null;
      this.pending = false;
      this.composing = false;
      this.hidePanel();
    });
  }

  /** 這個分頁實際要用的方案（網站覆寫優先）。 */
  private effectiveSchema(): string {
    return schemaForHostname(location.hostname, this.settings, location.pathname);
  }

  /** 候選窗右下角顯示的方案名稱；跟介面語言一起翻（例如 Luna Pinyin）。 */
  private schemaDisplayName(): string {
    const id = this.effectiveSchema();
    const label = this.customSchemaLabels.get(id) ?? schemaLabel(id);
    return translateText(label, resolveLanguage(this.settings.language));
  }

  private loadCustomSchemaLabels(): void {
    void browser.storage.local
      .get('customSchemas')
      .then((stored) => {
        const labels = new Map<string, string>();
        if (Array.isArray(stored.customSchemas)) {
          for (const entry of stored.customSchemas as Array<{ id?: unknown; name?: unknown }>) {
            if (typeof entry?.id === 'string' && typeof entry?.name === 'string') {
              labels.set(entry.id, entry.name);
            }
          }
        }
        this.customSchemaLabels = labels;
        // 自訂方案名稱變了：浮層下拉與側邊欄都要換字。
        this.assistPanel.refresh();
        this.broadcastAssistState();
      })
      .catch(() => undefined);
  }

  private ensureSession(): Promise<unknown> {
    if (!this.session) {
      this.session = request('setIME', { schema: this.effectiveSchema() })
        .then(() => this.applyOptions())
        // setIME 會把 session 的 ascii_mode 重設成方案預設；切換方案後仍要保留使用者當下的中／英模式。
        .then(() => request('setOption', { option: 'ascii_mode', value: this.asciiMode }))
        .catch((error) => {
          this.session = null;
          throw error;
        });
    }
    return this.session;
  }

  /** 建立／重建 session 後補回選項；一次送出，不要 N 次跨 context 往返。 */
  private async applyOptions(): Promise<void> {
    const entries = Object.entries(this.options);
    if (entries.length === 0) return;
    await request('setOptions', {
      options: entries.map(([option, value]) => ({ option, value })),
    });
  }

  private handleResult(result: RimeResult, printable: string | null = null, printableEpoch = -1): void {
    this.pending = false;
    if (result.committed) this.insert(result.committed);
    if (result.updatedOptions) this.syncOptions(result.updatedOptions);
    if (result.updatedSchema) this.syncSchema(result.updatedSchema);

    switch (result.state) {
      case 0:
        this.composing = false;
        this.hidePanel();
        break;
      case 1: {
        this.composing = true;
        const shapeLike = !/pinyin|bopomofo|double_pinyin/.test(this.effectiveSchema());
        const state: PanelState = {
          head: result.head ?? '',
          body: result.body ?? '',
          tail: `${result.tail ?? ''}${
            shapeLike && this.settings.showCodeHints && this.codeLength > 0
              ? (() => {
                  const lang = resolveLanguage(this.settings.language);
                  if (lang === 'en') return ` · ${this.typed} (${this.codeLength} keys)`;
                  return ` · ${this.typed}（${this.codeLength} ${lang === 'zh-Hans' ? '码' : '碼'}）`;
                })()
              : ''
          }`,
          page: result.page ?? 0,
          isLastPage: result.isLastPage ?? true,
          highlighted: result.highlighted ?? 0,
          selectLabels: result.selectLabels,
          candidates: result.candidates ?? [],
          language: this.settings.language,
          schemaName: this.schemaDisplayName(),
        };
        this.presentCandidateState(state);
        break;
      }
      case 2:
        this.composing = false;
        this.hidePanel();
        break;
      case 3:
        this.composing = false;
        this.hidePanel();
        // 引擎沒接手這顆鍵：把它的字面補回去。序號對不上代表使用者已經插了
        // 符號（insertLiteral）或內容腳本已停用，這時再補就是重複插字。
        if (printable && printableEpoch === this.printableEpoch) this.insert(printable);
        break;
      default:
        this.composing = false;
        this.hidePanel();
        break;
    }
  }

  private syncOptions(updated: string[]): void {
    const options = { ...this.settings.options };
    let hanziforms = this.settings.hanziforms;
    for (const raw of updated) {
      const value = !raw.startsWith('!');
      const name = raw.replace(/^!/, '');
      this.options[name] = value;
      if (name === 'ascii_mode') this.asciiMode = value;
      if (name in options) options[name] = value;
      if (name === 'simplification') {
        hanziforms = value ? (hanziforms === 'tw' || hanziforms === 'hk' ? hanziforms : 'simp') : 'trad';
      }
    }
    this.settings = { ...this.settings, options, hanziforms };
    // 原生選單／快捷鍵改到的選項要寫回設定，popup 與下一次開啟才會一致。
    void updateSettings({ options, hanziforms }).catch(() => undefined);
    this.reportStatus();
  }

  private setOption(name: string, value: boolean): void {
    this.options = { ...this.options, [name]: value };
    this.settings = {
      ...this.settings,
      options: { ...this.settings.options, [name]: value },
      // 快速選單只有繁／簡兩顆；把字形拉回 trad/simp，避免設定頁顯示臺灣卻打簡體。
      ...(name === 'simplification'
        ? {
            hanziforms: value
              ? (this.settings.hanziforms === 'tw' || this.settings.hanziforms === 'hk'
                  ? this.settings.hanziforms
                  : ('simp' as const))
              : ('trad' as const),
          }
        : {}),
    };
    void updateSettings({
      options: this.settings.options,
      ...(name === 'simplification' ? { hanziforms: this.settings.hanziforms } : {}),
    });
    // set_option 不會重設 Rime session（實測組字中的 preedit／候選仍在），
    // 所以這裡不要 cancelComposition：在快速選單切繁／簡時，打了一半的字要保留。
    this.enqueue(async () => {
      await this.ensureSession();
      await request('setOption', { option: name, value });
    });
    this.broadcastAssistState();
  }

  private async setPageSize(size: number): Promise<void> {
    this.settings = { ...this.settings, pageSize: size };
    await updateSettings({ pageSize: size });
    this.enqueue(async () => {
      await this.ensureSession();
      await request('setPageSize', { size });
    });
  }

  private syncSchema(schema: string): void {
    const base = schema.split('/')[0] ?? '';
    if (!/^[a-z0-9_]+$/.test(base) || base === this.settings.schema) return;
    const override = coveringSite(location.hostname, location.pathname, this.settings.siteSchemas);
    const siteSchemas = { ...this.settings.siteSchemas };
    if (override) delete siteSchemas[override.rule];
    this.settings = { ...this.settings, schema: base, siteSchemas };
    this.session = null;
    void updateSettings({ schema: base, siteSchemas });
    this.assistPanel.refresh();
    this.broadcastAssistState();
  }

  private selectCandidate(index: number): void {
    this.enqueue(async () => {
      await this.ensureSession();
      const result = await request<RimeResult | null>('selectCandidate', { index });
      if (result && typeof result === 'object') this.handleResult(result);
    });
  }

  private changePage(backward: boolean): void {
    this.enqueue(async () => {
      await this.ensureSession();
      const result = await request<RimeResult | null>('changePage', { backward });
      if (result && typeof result === 'object') this.handleResult(result);
    });
  }

  private async toggleQuickMenu(): Promise<void> {
    if (this.quickMenu.isVisible) {
      this.quickMenu.hide();
      return;
    }
    // 兩個浮層不疊在一起；開選單前先把輸入輔助收起來。
    this.assistPanel.hide();
    // hoisted 的座標是 top frame 的座標；top document 不可用時不要開，
    // 否則選單會進 visible 狀態、吃掉所有按鍵，但使用者根本看不到它。
    if (!this.panelDocumentUsable()) return;
    const current = this.effectiveSchema();
    // 和 popup 用同一個來源：settings.enabledSchemas 的順序。
    // 不再從引擎 status 重新推導，否則兩邊會少一個、多一個。
    const schemas = this.settings.enabledSchemas.filter((id) => schemaMeta(id)?.kind !== 'aux');
    if (!schemas.includes(current)) schemas.unshift(current);
    const schemaLabels: Record<string, string> = {};
    try {
      const stored = await browser.storage.local.get('customSchemas');
      if (Array.isArray(stored.customSchemas)) {
        for (const entry of stored.customSchemas) {
          if (entry && typeof entry.id === 'string' && typeof entry.name === 'string') {
            schemaLabels[entry.id] = entry.name;
          }
        }
      }
    } catch {
      // Custom scheme names are optional decoration.
    }
    this.hideCandidatePanelForQuickMenu();
    const shown = this.quickMenu.show(
      {
        asciiMode: this.asciiMode,
        currentSchema: current,
        schemas: [...new Set(schemas)],
        schemaLabels,
        options: { ...this.options, simplification: this.settings.hanziforms !== 'trad' },
        supports: schemaSwitches(current),
        language: this.settings.language,
      },
      this.quickMenuAnchor(),
    );
    if (!shown) this.restoreCandidateAfterQuickMenu();
  }

  /** 浮層要掛的文件是否還可用（hoisted 時是 top document）。 */
  private panelDocumentUsable(): boolean {
    try {
      return Boolean(this.doc.documentElement);
    } catch {
      return false;
    }
  }

  /** 把子 frame 的座標換成浮層所在文件的座標。 */
  private toPanelRect(rect: CaretRect): CaretRect {
    if (!this.hoisted) return rect;
    const offset = frameOffset();
    return {
      left: rect.left + offset.left,
      top: rect.top + offset.top,
      bottom: rect.bottom + offset.top,
      height: rect.height,
    };
  }

  private quickMenuAnchor(): CaretRect {
    const active = document.activeElement;
    const target = this.target?.isConnected
      ? this.target
      : active && isEditableElement(active)
        ? active
        : null;
    if (target) {
      try {
        const rect = this.anchorRect();
        if (rect.left || rect.top || rect.bottom) return rect;
        // 空輸入框的 caret rect 可能是 0,0；退回整個輸入框的位置，
        // 選單才不會跑到視窗左上角蓋住輸入框。hoisted 時要換成 top 座標，
        // anchor 與 host 必須在同一個 document／座標系。
        const box = target.getBoundingClientRect();
        return this.toPanelRect({ left: box.left, top: box.top, bottom: box.bottom, height: box.height });
      } catch {
        // Fall through to a stable viewport anchor.
      }
    }
    // 沒有 caret 時退回「浮層所在視窗」的上方中央（不是子 frame 的視窗）。
    const view = this.hoisted ? this.doc.defaultView ?? window : window;
    return { left: view.innerWidth / 2, top: 96, bottom: 96, height: 0 };
  }

  private async switchSchema(id: string): Promise<void> {
    if (!id) return;
    const siteSchemas = { ...this.settings.siteSchemas };
    const covered = coveringSite(location.hostname, location.pathname, siteSchemas);
    if (covered) delete siteSchemas[covered.rule];
    this.settings = { ...this.settings, schema: id, siteSchemas };
    this.session = null;
    // 選了一個輸入方案，就是要在這個方案打中文；不要讓上一個方案的英文模式
    // 跟著過來，否則使用者會以為「選了方案卻不能打中文」。
    this.asciiMode = false;
    this.pending = false;
    this.composing = false;
    this.hidePanel();
    await updateSettings({ schema: id, siteSchemas });
    this.reportStatus();
    // 浮層與側邊欄都要立刻看到新方案；不要等下一次 storage.onChanged。
    this.assistPanel.refresh();
    this.broadcastAssistState();
    if (this.attached) await this.ensureSession();
  }

  private async toggleAscii(): Promise<void> {
    await this.setAscii(!this.asciiMode);
  }

  private async setAscii(next: boolean): Promise<void> {
    if (next === this.asciiMode) return;
    this.asciiMode = next;
    this.reportStatus();
    if (this.active) this.cancelComposition();
    this.enqueue(async () => {
      await this.ensureSession();
      await request('setOption', { option: 'ascii_mode', value: next });
    });
    this.broadcastAssistState();
  }

  private lastInsertStrategy: string = 'none';

  /** target 是否還是目前焦點；input／textarea／contenteditable 都要判斷。 */
  private isTargetFocused(target: EditableElement): boolean {
    if (!target.isConnected) return false;
    const doc = target.ownerDocument;
    if (!doc) return false;
    const active = deepActiveElement(doc);
    if (!active) return false;
    if (active === target) return true;
    // contenteditable 的焦點可能落在子節點上；只要仍在 target 子樹就算。
    return active instanceof Node && target.contains(active);
  }

  /** 目前可送鍵／插入的 editable；面板自己的搜尋框不算。 */
  private assistTarget(): EditableElement | null {
    const active = deepActiveElement(document);
    if (
      active instanceof HTMLElement &&
      isEditableElement(active) &&
      !this.assistPanel.ownsNode(active)
    ) {
      return active;
    }
    // 焦點在側邊欄／popup／別的分頁時，document.activeElement 是 body；
    // 退回最後一個 editable，送鍵前再 focus() 回去。
    for (const candidate of [this.target, this.lastEditable]) {
      if (!candidate?.isConnected || this.assistPanel.ownsNode(candidate)) continue;
      if (isEditableElement(candidate)) return candidate;
    }
    return null;
  }

  /** 給輸入輔助面板判斷按鈕要不要 disabled。 */
  public hasEditableTarget(): boolean {
    return this.assistTarget() !== null;
  }

  /**
   * 輸入輔助面板的符號：不經過 Rime，直接插在 caret。
   *
   * 若正在組字（或已送出、結果還在路上），先取消組字再插入；否則符號會被
   * 下一次 handleResult() 的 commit 蓋掉，或反過來把 preedit 留在畫面上。
   * 插入本身沿用 insertText()，保留 undo 與 React/Vue controlled value 行為。
   */
  public insertLiteral(text: string): boolean {
    if (!text) return false;
    if (this.composing || this.pending) {
      // 作廢所有還在路上的按鍵：使用者已經改用符號直接插入，之後不能再補字。
      this.printableEpoch += 1;
      this.cancelComposition();
    }
    const target = this.assistTarget();
    if (!target) return false;
    // 焦點可能正在面板的搜尋框；先還給頁面輸入框，execCommand 才有效。
    if (!this.isTargetFocused(target)) {
      try {
        target.focus({ preventScroll: true });
      } catch {
        // 跨文件或已卸載的欄位：insertText 會自己再判斷一次。
      }
    }
    this.target = target;
    this.lastEditable = target;
    this.targetGeneration = this.focusGeneration;
    this.lastInsertStrategy = insertText(target, text, {});
    return this.lastInsertStrategy !== 'failed';
  }

  /**
   * 輸入輔助面板的虛擬按鍵：合成 KeyboardEvent 丟進目前 editable，
   * 讓 window capture 的 onKeyDown（含 Rime 組字、注音空白上屏、翻頁鍵）處理。
   * 只有 IME／網頁都沒有 preventDefault 時，才補上實體鍵的預設輸入行為。
   */
  public pressVirtualKey(key: KeyDef): boolean {
    const target = this.assistTarget();
    if (!target) return false;
    if (!this.isTargetFocused(target)) {
      try {
        target.focus({ preventScroll: true });
      } catch {
        // 同上。
      }
    }
    this.target = target;
    this.lastEditable = target;
    this.targetGeneration = this.focusGeneration;
    const view = target.ownerDocument?.defaultView ?? window;
    let event: KeyboardEvent;
    try {
      event = new view.KeyboardEvent('keydown', keyEventInit(key));
    } catch {
      return false;
    }
    const notHandled = target.dispatchEvent(event);
    if (notHandled) this.applyVirtualKeyFallback(target, key);
    return true;
  }

  /** 實體鍵的預設行為（英文直輸、未組字時的空白／退格）在這裡補齊。 */
  private applyVirtualKeyFallback(target: EditableElement, key: KeyDef): void {
    if (this.composing || this.pending) return;
    if (key.key === 'Backspace') {
      this.deleteBackward(target);
      return;
    }
    if (key.key === 'Enter') {
      // input 的 Enter 可能送出表單；不替頁面決定。textarea／contenteditable
      // 則和實體鍵一樣換行。
      if (!(target instanceof HTMLInputElement)) {
        this.lastInsertStrategy = insertText(target, '\n', {});
      }
      return;
    }
    if (key.key === 'Tab') return;
    if (key.key.length === 1) this.lastInsertStrategy = insertText(target, key.key, {});
  }

  private deleteBackward(target: EditableElement): void {
    const doc = target.ownerDocument;
    if (!doc) return;
    try {
      if (doc.execCommand('delete')) return;
    } catch {
      // 舊編輯器不支援 execCommand：往下用 value setter 保底。
    }
    if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLTextAreaElement)) return;
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? start;
    if (start === 0 && end === 0) return;
    const from = start === end ? start - 1 : start;
    const value = `${target.value.slice(0, from)}${target.value.slice(end)}`;
    const proto =
      target instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(target, value);
    else target.value = value;
    target.setSelectionRange(from, from);
    target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
  }

  private openAssistPanel(): boolean {
    if (!this.panelDocumentUsable()) return false;
    this.quickMenu.hide();
    return this.assistPanel.show(this.quickMenuAnchor());
  }

  private toggleAssistPanel(): boolean {
    if (this.assistPanel.isOpen) {
      this.assistPanel.hide();
      return true;
    }
    return this.openAssistPanel();
  }

  /** 面板關閉時若焦點還留在它的搜尋框，把焦點還給原本的 editable。 */
  private restoreAssistFocus(): void {
    const target = this.assistTarget();
    if (!target || this.isTargetFocused(target)) return;
    try {
      target.focus({ preventScroll: true });
    } catch {
      return;
    }
    this.target = target;
    this.lastEditable = target;
    this.targetGeneration = this.focusGeneration;
  }

  /**
   * 快速選單的符號不經過 Rime；直接插到目前輸入框的游標位置。
   *
   * commit 是非同步排隊回來的：使用者可能在組字途中就點到別的欄位。這時必須丟棄，
   * 不能 insertText()（它會 focus() 舊欄位，把焦點從剛點的新欄位搶回去）。
   */
  private insert(text: string): void {
    const target = this.target;
    if (!target) return;
    if (this.targetGeneration !== this.focusGeneration) return;
    if (!this.isTargetFocused(target)) return;
    this.lastInsertStrategy = insertText(target, text, {
    });
    if (this.composing) this.overlay.reposition(this.anchorRect());
  }
}

/** 可見 iframe 的邊界（相對父頁 viewport）；不可見或拿不到時回 null。
 *
 *  frame.getBoundingClientRect() 是「父頁 viewport」座標，所以要拿父頁的
 *  innerWidth／innerHeight 判斷可見性。拿子 frame 自己的 innerWidth／Height
 *  相比，iframe 只要放得比子 frame 高就會被判成不可見，座標換算失效。 */
function visibleFrameRect(): DOMRect | null {
  let frame: Element | null = null;
  try {
    frame = window.frameElement;
  } catch {
    return null;
  }
  if (!frame) return null;
  const rect = frame.getBoundingClientRect();
  const view = frame.ownerDocument?.defaultView;
  const viewWidth = view?.innerWidth ?? Number.POSITIVE_INFINITY;
  const viewHeight = view?.innerHeight ?? Number.POSITIVE_INFINITY;
  const visible =
    rect.width > 2 &&
    rect.height > 2 &&
    rect.right > 0 &&
    rect.bottom > 0 &&
    rect.left < viewWidth &&
    rect.top < viewHeight;
  return visible ? rect : null;
}

/** 把內容 frame 的座標換成 top frame 的 viewport 座標（含巢狀 iframe）。 */
function frameOffset(): { left: number; top: number } {
  let left = 0;
  let top = 0;
  let win: Window = window;
  while (win !== window.top) {
    let frame: HTMLElement | null = null;
    try {
      frame = win.frameElement as HTMLElement | null;
    } catch {
      // 中間某一層是跨來源：拿不到它的位置，只能用目前累積的 offset。
      break;
    }
    if (!frame) break;
    const rect = frame.getBoundingClientRect();
    left += rect.left + frame.clientLeft;
    top += rect.top + frame.clientTop;
    try {
      win = win.parent as Window;
    } catch {
      break;
    }
  }
  return { left, top };
}

/** 固定幾個 key 的淺比較；比 JSON.stringify 兩次便宜，也避免 key 順序影響。 */
function sameOptions(a: Record<string, boolean>, b: Record<string, boolean>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

/** 只要 top frame 可存取（同源），就把候選窗掛到 top frame：
 *  可見 iframe 需要換算座標才不會被 iframe 邊界裁切；Google Docs 這類
 *  0x0 輸入框 iframe 則是原本就必須掛到 top frame。跨來源 iframe 仍留在
 *  自己的 document（top.document 會拋錯），維持原本的行為。 */
function topDocument(): Document | null {
  if (window.top === window) return null;
  try {
    const doc = window.top?.document;
    return doc?.documentElement ? doc : null;
  } catch {
    return null;
  }
}
