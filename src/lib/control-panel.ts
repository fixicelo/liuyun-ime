import { browser } from 'wxt/browser';
import { schemaLabel } from './settings';
import { resolveLanguage, translateText, type Language } from './i18n';

/**
 * popup 的控制面板：啟用、引擎狀態、中／英、方案、常用選項與每頁候選數。
 *
 * 快速選單（content/quick-menu.ts）是貼著游標的精簡列，只放高頻切換；
 * 低頻且需要解釋的選項（例如擴展字集）留在設定頁，不進這兩個面板。
 */

export type PanelTheme = 'light' | 'dark';

/**
 * 狀態卡的語氣：ready（可以打）、loading（準備中）、off（停用／不能輸入）、
 * warn（被排除）、info（這一頁有覆寫）、error（引擎出錯）。
 */
export type PanelStatusState = 'ready' | 'loading' | 'off' | 'warn' | 'info' | 'error';

export interface PanelStatus {
  state: PanelStatusState;
  label: string;
  detail?: string;
  /** 這個狀態下可以做的事，例如「在此網站停用流雲」「取消排除這個網域」。 */
  actionLabel?: string;
}

export interface PanelState {
  asciiMode: boolean;
  currentSchema: string;
  schemas: string[];
  /** 自訂方案不在靜態 catalog 裡，名稱由呼叫端提供。 */
  schemaLabels?: Record<string, string>;
  options: Record<string, boolean>;
  pageSize: number;
  supports: string[];
  /** popup 才有的主開關：關掉時下面的控制一起變灰。 */
  enabled?: boolean;
  /** 這個分頁現在能不能打字；一句話說完，細節放 detail。 */
  status?: PanelStatus;
  /** 自訂方案尚未載入時，方案清單可能只有一個項目。 */
  schemaHint?: string;
  /** quick menu 專用：鍵盤操作提示。 */
  keyboardHint?: string;
  /** popup 專用：右下角版本字。 */
  version?: string;
  /** 介面語言（auto／zh-Hant／en）。 */
  language?: string;
}

export interface PanelHandlers {
  onMode: (ascii: boolean) => void;
  onSchema: (id: string) => void;
  onOption: (name: string, value: boolean) => void;
  onPageSize: (size: number) => void;
  /** quick menu：開啟方案庫；popup：更多設定。 */
  onFooter: () => void;
  /** popup：開啟目前分頁的輸入輔助（虛擬鍵盤／符號）。welcome 的導覽預覽也給 no-op，讓面板跟 popup 長一樣。 */
  onAssist?: () => void;
  /** popup：方案清單底部的「＋ 新增輸入方案」。welcome 的導覽預覽也給 no-op，按鈕才跟 popup 一致。 */
  onAddSchema?: () => void;
  onClose?: () => void;
  onEnable?: (enabled: boolean) => void;
  /** 狀態卡上的動作：取消排除、清掉網站方案、或在這一頁停用。 */
  onStatusAction?: () => void;
}

export interface ControlPanel {
  root: HTMLDivElement;
  update: (state: PanelState, theme: PanelTheme) => void;
  /** 給 quick menu 做方向鍵巡覽：不含關閉鈕與停用項目。 */
  items: () => HTMLButtonElement[];
  clearFocusRing: () => void;
}

/**
 * 面板文字一律用 `loc()` 就地選語系，不再靠 translateDom 事後掃 DOM。
 * 掃描式翻譯的兩個老問題：漏加字典就會中英夾雜，而且把 en 切回 zh 時
 * 無法還原（節點已被改寫）。這裡的文案都只有一兩句，直接寫兩份最穩。
 */
function loc(language: Language, zh: string, en: string): string {
  return language === 'en' ? en : zh;
}

export const CONTROL_PANEL_CSS = `
.cp-panel {
  --cp-bg: #ffffff;
  --cp-fg: #1f2328;
  --cp-muted: #5b6673;
  --cp-line: #e2e8f0;
  --cp-line-strong: #c3ccd8;
  --cp-soft: #f1f5f9;
  --cp-hover: #f5f8fc;
  --cp-accent: #1f6feb;
  --cp-accent-soft: #eaf1ff;
  --cp-on-accent: #ffffff;
  --cp-ok: #1a7f37;
  --cp-ok-soft: #eef8f1;
  --cp-ok-line: #cbe7d5;
  --cp-warn: #9a6700;
  --cp-warn-soft: #fff7e6;
  --cp-warn-line: #f0dfb5;
  --cp-danger: #cf222e;
  --cp-danger-soft: #fdecec;
  --cp-danger-line: #f4c9c9;
  --cp-info-line: #cfe0ff;
  width: 100%;
  box-sizing: border-box;
  padding: 10px;
  color: var(--cp-fg);
  background: var(--cp-bg);
  font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "Microsoft JhengHei", sans-serif;
}
.cp-panel[data-theme="dark"] {
  --cp-bg: #191e26;
  --cp-fg: #e6edf3;
  --cp-muted: #a8b3c2;
  --cp-line: #2f3a47;
  --cp-line-strong: #465365;
  --cp-soft: #222a35;
  --cp-hover: #222a35;
  --cp-accent: #6aa5fb;
  --cp-accent-soft: #1e3350;
  --cp-on-accent: #0b1220;
  --cp-ok: #3fb950;
  --cp-ok-soft: #12241a;
  --cp-ok-line: #1e4030;
  --cp-warn: #d29922;
  --cp-warn-soft: #241d10;
  --cp-warn-line: #453614;
  --cp-danger: #ff7b72;
  --cp-danger-soft: #2a1517;
  --cp-danger-line: #4c2528;
  --cp-info-line: #2b4468;
}
.cp-panel * { box-sizing: border-box; }
.cp-panel [hidden] { display: none !important; }
.cp-head { display: flex; align-items: center; gap: 9px; padding: 1px 1px 9px; }
/* 品牌圖示直接用打包的 icon.svg，跟工具列、設定頁是同一個檔，
   不再另外手畫一個漸層「中」方塊，換 icon 時只要換 public/icon/。 */
.cp-brand {
  flex: none; width: 24px; height: 24px; border-radius: 7px; overflow: hidden;
  box-shadow: 0 0 0 1px var(--cp-line);
}
.cp-brand img { display: block; width: 100%; height: 100%; }
.cp-brand-text { display: grid; flex: 1; min-width: 0; gap: 1px; line-height: 1.25; }
.cp-title { font-size: 13.5px; font-weight: 700; letter-spacing: .01em; }
.cp-brand-sub { color: var(--cp-muted); font-size: 10.5px; }
.cp-close {
  border: 0; background: transparent; color: var(--cp-muted); font-size: 17px; line-height: 1;
  padding: 2px 4px; border-radius: 6px; cursor: pointer; min-height: 28px; min-width: 28px;
}
.cp-close:hover { background: var(--cp-soft); color: var(--cp-fg); }
/* 主開關放在品牌列：它管的是整個擴充功能，不是眼前這一頁，
   所以跟下面的頁面狀態分開，不要混在同一張卡裡。 */
.cp-switch { position: relative; width: 40px; height: 24px; flex: none; }
.cp-switch input { position: absolute; inset: 0; z-index: 1; margin: 0; opacity: 0; cursor: pointer; }
.cp-switch .track {
  position: absolute; inset: 0; border-radius: 999px; background: #c8d1dd;
  box-shadow: inset 0 1px 2px rgba(15, 23, 42, .18);
  transition: background .16s ease, box-shadow .16s ease;
}
.cp-panel[data-theme="dark"] .cp-switch input:not(:checked) + .track {
  background: #3a4656; box-shadow: inset 0 1px 2px rgba(0, 0, 0, .4);
}
.cp-switch .track::after {
  content: ""; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%;
  background: #fff; box-shadow: 0 1px 3px rgba(15, 23, 42, .35);
  transition: transform .18s cubic-bezier(.2, .8, .3, 1);
}
.cp-switch input:checked + .track {
  background: var(--cp-accent); box-shadow: inset 0 1px 2px rgba(0, 0, 0, .12);
}
.cp-switch input:checked + .track::after { transform: translateX(16px); }
.cp-switch input:focus-visible + .track { outline: 2px solid var(--cp-accent); outline-offset: 2px; }
/* 狀態卡：進 popup 第一眼要回答「這一頁能不能打字」，顏色就是答案。
   文字只用 label／detail 兩層，不加徽章或圖示底座。 */
.cp-status {
  display: grid; grid-template-columns: 18px 1fr; gap: 9px; align-items: start;
  margin: 0 0 10px; padding: 9px 10px; border: 1px solid var(--cp-line);
  border-radius: 12px; background: var(--cp-soft);
}
.cp-status-icon { display: grid; place-items: center; width: 18px; height: 18px; margin-top: 1px; color: var(--cp-muted); }
.cp-status-icon svg { display: block; width: 16px; height: 16px; }
.cp-status-text { display: grid; gap: 2px; min-width: 0; }
.cp-status-label { font-size: 13px; font-weight: 650; line-height: 1.35; }
.cp-status-detail { margin: 0; color: var(--cp-muted); font-size: 11.5px; line-height: 1.45; }
.cp-status-action {
  justify-self: start; border: 0; background: transparent; color: var(--cp-fg);
  font: inherit; font-size: 11.5px; font-weight: 600; padding: 3px 0 1px; min-height: 24px;
  text-decoration: underline; text-decoration-thickness: 1px;
  text-decoration-color: var(--cp-line-strong); text-underline-offset: 3px; cursor: pointer;
}
.cp-status-action:hover { color: var(--cp-accent); text-decoration-color: currentColor; }
.cp-status[data-state="ready"] { background: var(--cp-ok-soft); border-color: var(--cp-ok-line); }
.cp-status[data-state="ready"] .cp-status-icon { color: var(--cp-ok); }
.cp-status[data-state="loading"],
.cp-status[data-state="warn"] { background: var(--cp-warn-soft); border-color: var(--cp-warn-line); }
.cp-status[data-state="loading"] .cp-status-icon,
.cp-status[data-state="warn"] .cp-status-icon { color: var(--cp-warn); }
.cp-status[data-state="error"] { background: var(--cp-danger-soft); border-color: var(--cp-danger-line); }
.cp-status[data-state="error"] .cp-status-icon { color: var(--cp-danger); }
.cp-status[data-state="info"] { background: var(--cp-accent-soft); border-color: var(--cp-info-line); }
.cp-status[data-state="info"] .cp-status-icon { color: var(--cp-accent); }
.cp-status[data-state="loading"] .cp-status-icon { animation: cp-breathe 1.6s ease-in-out infinite; }
@keyframes cp-breathe { 0%, 100% { opacity: 1; } 50% { opacity: .4; } }
/* 停用時下面的控制按了也沒用：整段變灰，並由 JS 加 inert 讓它真的按不到。 */
.cp-body { transition: opacity .16s ease; }
.cp-body[data-inactive="true"] { opacity: .5; }
.cp-label { padding: 8px 2px 5px; color: var(--cp-muted); font-size: 10.5px; font-weight: 700; letter-spacing: .08em; }
.cp-modes { display: grid; grid-template-columns: 1fr 1fr; gap: 3px; padding: 3px; border-radius: 9px; background: var(--cp-soft); }
.cp-modes button {
  border: 0; border-radius: 7px; background: transparent; color: var(--cp-muted); font: inherit;
  font-size: 12.5px; padding: 6px 0; min-height: 32px; cursor: pointer;
}
.cp-modes button.on { background: var(--cp-bg); color: var(--cp-fg); font-weight: 700; box-shadow: 0 1px 3px rgba(15, 23, 42, .12); }
.cp-mode-note { margin: 4px 2px 0; color: var(--cp-muted); font-size: 10.5px; line-height: 1.45; }
.cp-schemas { display: grid; gap: 4px; margin: 4px 0 2px; max-height: 190px; overflow: auto; }
/* 方案列是 radio，不是純文字：外框、圓點與選中底色一起講「這裡可以按」。 */
.cp-schema {
  display: flex; align-items: center; gap: 8px; width: 100%;
  border: 1px solid var(--cp-line); border-radius: 8px; background: var(--cp-bg);
  color: var(--cp-fg); font: inherit; text-align: left; padding: 7px 9px; min-height: 36px;
  cursor: pointer; transition: border-color .12s ease, background .12s ease;
}
.cp-schema:hover { border-color: var(--cp-line-strong); background: var(--cp-hover); }
.cp-schema[aria-checked="true"] { border-color: var(--cp-accent); background: var(--cp-accent-soft); }
.cp-schema .check {
  position: relative; flex: none; width: 15px; height: 15px; border-radius: 50%;
  border: 1.5px solid var(--cp-line-strong); background: var(--cp-bg);
}
.cp-schema[aria-checked="true"] .check { border-color: var(--cp-accent); }
.cp-schema[aria-checked="true"] .check::after {
  content: ""; position: absolute; inset: 2.5px; border-radius: 50%; background: var(--cp-accent);
}
.cp-schema .name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cp-schema .tag { flex: none; color: var(--cp-muted); font-size: 10.5px; }
.cp-schema[aria-checked="true"] .name { font-weight: 700; }
.cp-schema[aria-checked="true"] .tag { color: var(--cp-accent); font-weight: 700; }
/* 方案清單底部的「＋ 新增輸入方案」：文字連結，不是另一顆無線電，
   才不會看起來像第五個可選的方案。 */
.cp-schema-add {
  justify-self: start;
  display: inline-flex;
  align-items: center;
  margin: 2px 0 0;
  padding: 5px 2px;
  min-height: 30px;
  color: var(--cp-accent);
  background: transparent;
  border: 0;
  font: inherit;
  font-size: 11.5px;
  font-weight: 650;
  cursor: pointer;
  text-align: left;
}
.cp-schema-add:hover { text-decoration: underline; }
.cp-schema-add:disabled { opacity: .45; cursor: not-allowed; }
.cp-opt-row { display: flex; align-items: center; gap: 8px; padding: 3px 2px; min-width: 0; }
/* 標籤用固定欄寬，四列的左右分段按鈕才會對齊；6em 足以容納
   「表情建議」與英文「Punctuation」，不會把控制項推出面板。 */
.cp-opt-name {
  flex: 0 0 6em; min-width: 6em; color: var(--cp-muted);
  font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.cp-opt-row .cp-modes { flex: 1; min-width: 0; }
.cp-opt-row .cp-modes button { padding: 5px 2px; min-height: 28px; min-width: 0; overflow-wrap: anywhere; }
.cp-opt-row .cp-modes button:disabled { opacity: .45; cursor: not-allowed; }
.cp-page { display: flex; align-items: center; gap: 8px; padding: 4px 2px 2px; color: var(--cp-muted); font-size: 11.5px; }
.cp-page .spacer { flex: 1; }
.cp-stepper { display: inline-flex; align-items: center; border: 1px solid var(--cp-line); border-radius: 7px; overflow: hidden; background: var(--cp-bg); }
.cp-stepper button { width: 30px; height: 30px; border: 0; background: transparent; color: var(--cp-fg); font: inherit; font-size: 14px; cursor: pointer; }
.cp-stepper button:hover { background: var(--cp-soft); }
.cp-stepper button:disabled { opacity: .35; cursor: default; background: transparent; }
.cp-stepper .count { min-width: 24px; text-align: center; color: var(--cp-fg); font-variant-numeric: tabular-nums; }
.cp-foot { margin-top: 6px; padding-top: 7px; border-top: 1px solid var(--cp-line); display: flex; align-items: center; gap: 8px; color: var(--cp-muted); font-size: 11px; }
.cp-foot .link { border: 0; background: transparent; color: var(--cp-accent); font: inherit; font-size: 12.5px; min-height: 28px; padding: 4px 2px; cursor: pointer; }
.cp-foot .link:hover { text-decoration: underline; }
.cp-hint { margin-left: auto; letter-spacing: .02em; }
.cp-schemas .cp-hint { margin: 4px 2px; color: var(--cp-muted); font-size: 11.5px; margin-left: 0; }
.cp-version { margin-left: auto; color: var(--cp-muted); }
.cp-panel button:focus-visible,
.cp-panel .is-focus { outline: 2px solid var(--cp-accent); outline-offset: 1px; }
@media (prefers-reduced-motion: reduce) {
  .cp-panel *, .cp-panel *::after { transition: none !important; }
  .cp-status[data-state="loading"] .cp-status-icon { animation: none !important; }
}
`;

function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function createControlPanel(handlers: PanelHandlers): ControlPanel {
  const root = element('div', 'cp-panel');
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', '流雲輸入法控制面板');
  let state: PanelState | null = null;

  const head = element('div', 'cp-head');
  const brand = element('div', 'cp-brand');
  brand.setAttribute('aria-hidden', 'true');
  const brandIcon = element('img');
  brandIcon.src = browser.runtime.getURL('/icon/icon.svg');
  brandIcon.alt = '';
  brandIcon.width = 24;
  brandIcon.height = 24;
  brandIcon.decoding = 'async';
  brand.append(brandIcon);

  const brandText = element('div', 'cp-brand-text');
  brandText.append(element('div', 'cp-title', 'Rime'));
  let brandScope: HTMLElement | null = null;
  let enableInput: HTMLInputElement | null = null;
  if (handlers.onEnable) {
    // 「所有網站」這一行是主開關的作用範圍；開關本身只放得下一個軌道，
    // 範圍說明貼在品牌名稱下面，讀屏再用 aria-describedby 接回去。
    brandScope = element('div', 'cp-brand-sub', '在此瀏覽器所有網站使用');
    brandScope.id = 'cp-brand-scope';
    brandText.append(brandScope);
  }
  head.append(brand, brandText);

  if (handlers.onEnable) {
    const power = element('label', 'cp-switch');
    enableInput = element('input');
    enableInput.type = 'checkbox';
    enableInput.setAttribute('aria-label', '啟用');
    if (brandScope) enableInput.setAttribute('aria-describedby', brandScope.id);
    const track = element('span', 'track');
    track.setAttribute('aria-hidden', 'true');
    power.append(enableInput, track);
    head.append(power);
  }

  let closeButton: HTMLButtonElement | null = null;
  if (handlers.onClose) {
    closeButton = element('button', 'cp-close', '×');
    closeButton.type = 'button';
    closeButton.setAttribute('aria-label', '關閉');
    closeButton.addEventListener('click', () => handlers.onClose?.());
    head.append(closeButton);
  }
  root.append(head);

  const status = element('div', 'cp-status');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const statusIcon = element('span', 'cp-status-icon');
  statusIcon.setAttribute('aria-hidden', 'true');
  const statusText = element('div', 'cp-status-text');
  const statusLabel = element('strong', 'cp-status-label');
  const statusDetail = element('p', 'cp-status-detail');
  statusDetail.hidden = true;
  const statusAction = element('button', 'cp-status-action');
  statusAction.type = 'button';
  statusAction.hidden = true;
  statusAction.addEventListener('click', () => handlers.onStatusAction?.());
  statusText.append(statusLabel, statusDetail, statusAction);
  status.append(statusIcon, statusText);
  status.hidden = true;
  root.append(status);

  /** 狀態圖示自己畫：一組 24 格、1.8 筆畫的線稿，跟面板其他圖示同一種筆觸。 */
  const STATUS_ICONS: Record<PanelStatusState, string> = {
    ready: '<path d="m4.5 12.5 4.2 4.2 10.8-11.4"/>',
    loading: '<circle cx="12" cy="12" r="8.2"/><path d="M12 7.4V12l3.1 1.9"/>',
    off: '<path d="M12 3.6v8"/><path d="M7.1 6.1a8.2 8.2 0 1 0 9.8 0"/>',
    warn: '<path d="M12 3.9 2.9 19.6h18.2z"/><path d="M12 9.3v4.3"/><path d="M12 16.7h.01"/>',
    info: '<circle cx="12" cy="12" r="8.2"/><path d="M12 11v4.8"/><path d="M12 8.1h.01"/>',
    error: '<circle cx="12" cy="12" r="8.2"/><path d="M12 7.6v5.2"/><path d="M12 16.4h.01"/>',
  };
  const iconFor = (state: PanelStatusState): string =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ` +
    `stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${STATUS_ICONS[state]}</svg>`;

  // 下面的控制是「這一頁／所有網站要怎麼打」，停用時一起收起來。
  const body = element('div', 'cp-body');
  root.append(body);

  const modeLabel = element('div', 'cp-label', '中／英模式');
  body.append(modeLabel);
  const modes = element('div', 'cp-modes');
  modes.setAttribute('role', 'group');
  modes.setAttribute('aria-label', '中／英模式');
  const zhButton = element('button', undefined, '中文');
  const enButton = element('button', undefined, '英文');
  for (const button of [zhButton, enButton]) {
    button.type = 'button';
    button.addEventListener('click', () => {
      const ascii = button === enButton;
      // 先反映按下狀態，不等引擎來回；慢的時候才不會看起來沒反應。
      zhButton.classList.toggle('on', !ascii);
      enButton.classList.toggle('on', ascii);
      zhButton.setAttribute('aria-pressed', String(!ascii));
      enButton.setAttribute('aria-pressed', String(ascii));
      handlers.onMode(ascii);
    });
  }
  modes.append(zhButton, enButton);
  const modeNote = element('p', 'cp-mode-note', '');
  body.append(modes, modeNote);

  const schemaLabelNode = element('div', 'cp-label', '輸入方案');
  body.append(schemaLabelNode);
  const schemaList = element('div', 'cp-schemas');
  schemaList.setAttribute('role', 'radiogroup');
  schemaList.setAttribute('aria-label', '輸入方案');
  const addSchemaButton = element('button', 'cp-schema-add', '＋ 新增輸入方案');
  addSchemaButton.type = 'button';
  // welcome 的方案預覽沒有 handler：不要顯示一個按了沒反應的入口。
  addSchemaButton.hidden = !handlers.onAddSchema;
  addSchemaButton.addEventListener('click', () => handlers.onAddSchema?.());
  body.append(schemaList, addSchemaButton);

  const optionsLabel = element('div', 'cp-label', '常用選項');
  body.append(optionsLabel);
  const optRows: Array<{
    label: HTMLElement;
    labelCopy: { zh: string; en: string };
    buttons: [HTMLButtonElement, HTMLButtonElement];
    option: string;
    left: { zh: string; en: string };
    right: { zh: string; en: string };
    group: { zh: string; en: string };
    hint?: { zh: string; en: string };
  }> = [];
  const optionRows: Array<{
    label: { zh: string; en: string };
    option: string;
    left: { zh: string; en: string };
    right: { zh: string; en: string };
    group: { zh: string; en: string };
    hint?: { zh: string; en: string };
  }> = [
    {
      label: { zh: '字形', en: 'Script' },
      option: 'simplification',
      left: { zh: '繁體', en: 'Traditional' },
      right: { zh: '簡體', en: 'Simplified' },
      group: { zh: '字形', en: 'Script' },
    },
    {
      label: { zh: '標點', en: 'Punctuation' },
      option: 'ascii_punct',
      left: { zh: '中文標點', en: 'Chinese' },
      right: { zh: '英文標點', en: 'English' },
      group: { zh: '標點', en: 'Punctuation' },
    },
    {
      // 「表情」太像外觀設定；這裡實際上是候選窗的 emoji 建議，標題講清楚。
      label: { zh: '表情建議', en: 'Emoji' },
      option: 'emoji_suggestion',
      left: { zh: '關', en: 'Off' },
      right: { zh: '開', en: 'On' },
      group: { zh: '表情建議', en: 'Emoji suggestions' },
      hint: {
        zh: '打關鍵詞時在候選提供 emoji',
        en: 'Offer emoji in the candidate window while you type keywords',
      },
    },
    {
      label: { zh: '字寬', en: 'Width' },
      option: 'full_shape',
      left: { zh: '半角', en: 'Half-width' },
      right: { zh: '全角', en: 'Full-width' },
      group: { zh: '字寬', en: 'Width' },
    },
  ];
  for (const row of optionRows) {
    const wrap = element('div', 'cp-opt-row');
    const name = element('span', 'cp-opt-name', row.label.zh);
    const group = element('div', 'cp-modes');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', row.group.zh);
    const left = element('button', undefined, row.left.zh);
    const right = element('button', undefined, row.right.zh);
    left.type = 'button';
    right.type = 'button';
    // 第一個按鈕代表「false」（繁體／中文標點／半角），第二個代表 true。
    left.addEventListener('click', () => handlers.onOption(row.option, false));
    right.addEventListener('click', () => handlers.onOption(row.option, true));
    group.append(left, right);
    wrap.append(name, group);
    body.append(wrap);
    optRows.push({
      label: name,
      labelCopy: row.label,
      buttons: [left, right],
      option: row.option,
      left: row.left,
      right: row.right,
      group: row.group,
      hint: row.hint,
    });
  }

  const foot = element('div', 'cp-foot');
  const footerLink = element('button', 'link', '管理方案庫 →');
  footerLink.type = 'button';
  footerLink.addEventListener('click', () => handlers.onFooter());
  let assistLink: HTMLButtonElement | null = null;
  if (handlers.onAssist) {
    assistLink = element('button', 'link assist', '輸入輔助…');
    assistLink.type = 'button';
    assistLink.addEventListener('click', () => handlers.onAssist?.());
  }
  const keyboardHint = element('span', 'cp-hint');
  const versionLabel = element('span', 'cp-version');
  versionLabel.hidden = true;
  foot.append(footerLink, ...(assistLink ? [assistLink] : []), keyboardHint, versionLabel);
  root.append(foot);

  const supports = (option: string): boolean => state?.supports.includes(option) ?? true;

  function render(): void {
    if (!state) return;
    const language = resolveLanguage(state.language);

    root.setAttribute('aria-label', loc(language, '流雲輸入法控制面板', 'Liuyun control panel'));
    closeButton?.setAttribute('aria-label', loc(language, '關閉', 'Close'));
    if (brandScope) {
      brandScope.textContent = loc(
        language,
        '在此瀏覽器所有網站使用',
        'On every site in this browser',
      );
    }
    enableInput?.setAttribute('aria-label', loc(language, '啟用', 'Enable'));

    modeLabel.textContent = loc(language, '中／英模式', 'Chinese / English mode');
    modes.setAttribute('aria-label', loc(language, '中／英模式', 'Chinese / English mode'));
    zhButton.textContent = loc(language, '中文', 'Chinese');
    enButton.textContent = loc(language, '英文', 'English');
    zhButton.classList.toggle('on', !state.asciiMode);
    enButton.classList.toggle('on', state.asciiMode);
    zhButton.setAttribute('aria-pressed', String(!state.asciiMode));
    enButton.setAttribute('aria-pressed', String(state.asciiMode));

    // 中文模式的「已就緒」交給狀態列講；這裡只在英文模式提醒怎麼回中文，
    // 免得同一個面板出現兩句「已就緒」。
    modeNote.textContent = state.asciiMode
      ? loc(language, '要打中文請按上面的「中文」。', 'Press “Chinese” above to type Chinese.')
      : '';
    modeNote.hidden = !state.asciiMode;

    schemaLabelNode.textContent = loc(language, '輸入方案', 'Input scheme');
    schemaList.setAttribute('aria-label', loc(language, '輸入方案', 'Input scheme'));
    optionsLabel.textContent = loc(language, '常用選項', 'Common options');

    const statusState = state.status;
    status.hidden = !statusState;
    if (statusState) {
      // 圖示只在狀態真的換了才重畫，免得每次 storage 更新都重啟 loading 的呼吸動畫。
      if (status.dataset.state !== statusState.state) {
        status.dataset.state = statusState.state;
        statusIcon.innerHTML = iconFor(statusState.state);
      }
      statusLabel.textContent = statusState.label;
      statusDetail.textContent = statusState.detail ?? '';
      statusDetail.hidden = !statusState.detail;
      statusAction.textContent = statusState.actionLabel ?? '';
      statusAction.hidden = !statusState.actionLabel;
    }

    if (enableInput) enableInput.checked = Boolean(state.enabled);

    // 停用時把下面整段收成 inert：滑鼠按不到、Tab 也跳不過去，跟灰掉的樣子一致。
    const inactive = state.enabled === false;
    body.toggleAttribute('inert', inactive);
    body.dataset.inactive = String(inactive);

    schemaList.replaceChildren();
    for (const id of state.schemas) {
      const button = element('button', 'cp-schema');
      button.type = 'button';
      button.dataset.schema = id;
      button.setAttribute('role', 'radio');
      const checked = id === state.currentSchema;
      button.setAttribute('aria-checked', String(checked));
      const check = element('span', 'check');
      check.setAttribute('aria-hidden', 'true');
      const name = element(
        'span',
        'name',
        translateText(state.schemaLabels?.[id] ?? schemaLabel(id), language),
      );
      const tag = element('span', 'tag', checked ? loc(language, '目前', 'Current') : '');
      button.append(check, name, tag);
      button.addEventListener('click', () => handlers.onSchema(id));
      schemaList.append(button);
    }
    if (state.schemaHint) {
      schemaList.append(element('p', 'cp-hint', state.schemaHint));
    }

    for (const row of optRows) {
      const [left, right] = row.buttons;
      row.label.textContent = loc(language, row.labelCopy.zh, row.labelCopy.en);
      left.textContent = loc(language, row.left.zh, row.left.en);
      right.textContent = loc(language, row.right.zh, row.right.en);
      const groupLabel = loc(language, row.group.zh, row.group.en);
      left.parentElement?.setAttribute('aria-label', groupLabel);
      const supported = supports(row.option);
      left.disabled = !supported;
      right.disabled = !supported;
      const value = Boolean(state.options[row.option]);
      left.classList.toggle('on', !value);
      right.classList.toggle('on', value);
      left.setAttribute('aria-pressed', String(!value));
      right.setAttribute('aria-pressed', String(value));
      // 不支援的方案維持 disabled（不是 hidden）：列數固定，切方案時版面
      // 不會跳動，而且 title／aria 會說明原因。
      const unsupported = loc(language, '此方案不支援', 'Not available for this scheme');
      const hint = row.hint ? loc(language, row.hint.zh, row.hint.en) : '';
      const title = supported ? hint : hint ? `${hint} · ${unsupported}` : unsupported;
      left.title = title;
      right.title = title;
      if (row.hint) {
        const sep = language === 'en' ? ': ' : '：';
        const describe = (text: string): string =>
          supported ? `${text}${sep}${hint}` : `${text}${sep}${hint} · ${unsupported}`;
        left.setAttribute('aria-label', describe(left.textContent ?? ''));
        right.setAttribute('aria-label', describe(right.textContent ?? ''));
      } else {
        left.removeAttribute('aria-label');
        right.removeAttribute('aria-label');
      }
    }

    addSchemaButton.textContent = loc(language, '＋ 新增輸入方案', '+ Add input scheme');
    addSchemaButton.setAttribute(
      'aria-label',
      loc(language, '新增輸入方案（會開新分頁）', 'Add input scheme (opens a new tab)'),
    );

    footerLink.textContent = handlers.onEnable
      ? loc(language, '更多設定 →', 'More settings →')
      : loc(language, '管理方案庫 →', 'Manage schemes →');
    if (assistLink) {
      const label = loc(language, '輸入輔助…', 'Input assist…');
      assistLink.textContent = label;
      assistLink.setAttribute('aria-label', loc(language, '開啟輸入輔助', 'Open input assist'));
    }
    keyboardHint.textContent = state.keyboardHint ?? '';
    versionLabel.textContent = state.version ?? '';
    versionLabel.hidden = !state.version;
  }

  if (enableInput) {
    enableInput.addEventListener('change', () => handlers.onEnable?.(enableInput.checked));
  }

  return {
    root,
    update(next, theme) {
      state = next;
      root.dataset.theme = theme;
      render();
    },
    items() {
      return Array.from(root.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')).filter(
        (button) =>
          !button.classList.contains('cp-close') &&
          !button.hidden &&
          button.getClientRects().length > 0,
      );
    },
    clearFocusRing() {
      root.querySelectorAll('.is-focus').forEach((node) => node.classList.remove('is-focus'));
    },
  };
}
