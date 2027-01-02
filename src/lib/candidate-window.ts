/**
 * 候選窗的共用 DOM 與樣式。
 *
 * 由兩個地方共用：
 *   1. `src/content/overlay.ts`：真正掛在網頁上的候選窗。
 *   2. options 外觀頁的即時預覽。
 *
 * 共用同一份 markup 與 CSS 是刻意的：預覽若自己畫一份，遲早會和真的候選窗
 * 長得不一樣（上一版就是這樣）。
 */

import { resolveLanguage, translateText } from './i18n.ts';

export interface CandidateWindowCandidate {
  text: string;
  comment?: string;
}

export interface CandidateWindowState {
  /** 介面語言；沒給就依瀏覽器語言。 */
  language?: string;
  /** 目前輸入方案的名稱，顯示在候選窗右下角（取代品牌字樣）。 */
  schemaName?: string;
  head: string;
  body: string;
  tail: string;
  page: number;
  isLastPage: boolean;
  highlighted: number;
  selectLabels?: string[];
  candidates: CandidateWindowCandidate[];
}

export interface CandidateWindowHandlers {
  onSelect?: (index: number) => void;
  onPage?: (backward: boolean) => void;
}

export interface CandidateWindowRefs {
  panel: HTMLDivElement;
  preedit: HTMLDivElement;
  candidates: HTMLDivElement;
  bar: HTMLDivElement;
  pageLabel: HTMLSpanElement;
  prev: HTMLButtonElement;
  next: HTMLButtonElement;
  /** 字母選字鍵的提示（注音 Shift + A–E）；不是字母選字時隱藏。 */
  hint: HTMLSpanElement;
  /** 右下角的方案名稱（不再顯示 RIME 品牌字）。 */
  brand: HTMLSpanElement;
  status: HTMLSpanElement;
  /** 由 createCandidateWindow 填入；renderer 用它回呼點選。 */
  handlersSelect?: (index: number) => void;
}

export interface CandidateWindowRenderOptions {
  layout: 'horizontal' | 'vertical';
  showComments: boolean;
  fontSize: number;
  fontFamily: string;
}

export const CANDIDATE_WINDOW_STYLES = `
:host { all: initial; }
/* .preedit { display:flex } 會蓋掉 UA 的 [hidden]{display:none}，開啟行內預編輯時
   候選窗裡會多出一份重複的預編輯。hidden 必須贏過作者樣式。 */
[hidden] { display: none !important; }
.panel {
  --cw-back: #ffffff;
  --cw-text: #1f2328;
  --cw-comment: #4d5866;
  --cw-label: #57606a;
  --cw-hilited-back: #2f6feb;
  --cw-hilited-text: #ffffff;
  --cw-hilited-comment: #dbe7ff;
  --cw-border: #d5dce6;
  --cw-shadow: rgba(15, 23, 42, 0.18);
  --cw-radius: 10px;
  --cw-spacing: 0px;
  position: fixed;
  display: none;
  min-width: 200px;
  max-width: min(620px, calc(100vw - 16px));
  padding: 8px 10px 6px;
  color: var(--cw-text);
  background: var(--cw-back);
  border: 1px solid var(--cw-border);
  border-radius: var(--cw-radius);
  box-shadow: 0 12px 32px var(--cw-shadow), 0 2px 8px rgba(15, 23, 42, 0.08);
  font-family: var(--cw-font, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang TC", "PingFang SC",
    "Microsoft JhengHei", "Noto Sans CJK TC", sans-serif);
  font-size: var(--cw-size, 13px);
  line-height: 1.45;
  pointer-events: auto;
  user-select: none;
  -webkit-user-select: none;
}
.panel[data-open="true"] { display: block; }
.preedit {
  display: flex;
  align-items: baseline;
  gap: 2px;
  min-height: 22px;
  padding: 1px 4px 5px;
  border-bottom: 1px dashed var(--cw-border);
  font-size: 1.15em;
  letter-spacing: 0.02em;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.preedit .head,
.preedit .tail { opacity: 0.55; }
.candidates {
  display: flex;
  flex-wrap: wrap;
  gap: calc(2px + var(--cw-spacing)) 8px;
  padding: 6px 0 2px;
}
.candidates[data-layout="vertical"] {
  flex-direction: column;
  flex-wrap: nowrap;
  gap: calc(1px + var(--cw-spacing));
}
.candidates[data-layout="vertical"] .candidate { width: 100%; justify-content: flex-start; }
.candidate {
  display: inline-flex;
  align-items: baseline;
  gap: 5px;
  margin: 0;
  padding: 2px 6px;
  color: inherit;
  background: transparent;
  border: 0;
  border-radius: calc(var(--cw-radius) - 4px);
  font: inherit;
  line-height: 1.5;
  text-align: left;
  cursor: pointer;
  pointer-events: auto;
}
.candidate:hover { background: color-mix(in srgb, var(--cw-hilited-back) 12%, transparent); }
.candidate:focus-visible {
  outline: 2px solid var(--cw-hilited-back);
  outline-offset: 1px;
}
.candidate[data-selected="true"] {
  color: var(--cw-hilited-text);
  background: var(--cw-hilited-back);
}
.candidate .label {
  min-width: 1.3em;
  color: var(--cw-label);
  font-size: 0.95em;
  font-variant-numeric: tabular-nums;
}
.candidate[data-selected="true"] .label { color: var(--cw-hilited-comment); }
.candidate .comment { color: var(--cw-comment); font-size: 0.8em; }
.candidate[data-selected="true"] .comment { color: var(--cw-hilited-comment); }
.panel[data-comments="false"] .comment { display: none; }
.bar {
  display: flex;
  align-items: center;
  gap: 4px;
  padding-top: 5px;
  border-top: 1px solid color-mix(in srgb, var(--cw-border) 70%, transparent);
  color: var(--cw-comment);
  font-size: 0.85em;
}
.bar[data-empty="true"] { display: none; }
.bar button {
  display: grid;
  place-items: center;
  width: 24px;
  height: 24px;
  padding: 0;
  color: inherit;
  background: transparent;
  border: 0;
  border-radius: 6px;
  font: inherit;
  font-size: 14px;
  line-height: 1;
  cursor: pointer;
}
.bar button:hover:not(:disabled) { background: color-mix(in srgb, var(--cw-hilited-back) 12%, transparent); }
.bar button:disabled { opacity: 0.35; cursor: default; }
.bar .page { min-width: 32px; text-align: center; font-variant-numeric: tabular-nums; }
.bar .hint {
  margin-left: auto;
  overflow: hidden;
  color: var(--cw-comment);
  font-size: 0.85em;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.bar .hint:not([hidden]) + .brand { margin-left: 0; }
.bar .brand {
  margin-left: auto;
  max-width: 50%;
  overflow: hidden;
  color: var(--cw-comment);
  font-size: 0.85em;
  letter-spacing: 0.04em;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sr-status {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
@media (prefers-reduced-motion: reduce) {
  * { transition: none !important; animation: none !important; }
}
`;

export function createCandidateWindow(
  shadow: ShadowRoot,
  handlers: CandidateWindowHandlers = {},
): CandidateWindowRefs {
  const style = document.createElement('style');
  style.textContent = CANDIDATE_WINDOW_STYLES;

  const panel = document.createElement('div');
  panel.className = 'panel';
  panel.setAttribute('role', 'listbox');
  panel.setAttribute('aria-label', '候選字');

  const preedit = document.createElement('div');
  preedit.className = 'preedit';
  preedit.setAttribute('aria-hidden', 'true');

  const candidates = document.createElement('div');
  candidates.className = 'candidates';

  const bar = document.createElement('div');
  bar.className = 'bar';

  const prev = document.createElement('button');
  prev.type = 'button';
  prev.textContent = '‹';
  prev.title = '上一頁';
  prev.setAttribute('aria-label', '上一頁');
  // 只保留 click 翻頁；mousedown 只負責阻止搶焦點。兩個都呼叫 onPage 的話，
  // 一次點擊會翻兩頁（mousedown → click）。
  prev.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  prev.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    handlers.onPage?.(true);
  });

  const pageLabel = document.createElement('span');
  pageLabel.className = 'page';

  const next = document.createElement('button');
  next.type = 'button';
  next.textContent = '›';
  next.title = '下一頁';
  next.setAttribute('aria-label', '下一頁');
  next.addEventListener('mousedown', (event) => {
    event.preventDefault();
    event.stopPropagation();
  });
  next.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    handlers.onPage?.(false);
  });

  // 候選標籤如果是大寫字母（注音的 alternative_select_keys: A–J），要按住
  // Shift 才按得出來；只標 A–E 會讓人以為直接按 A 就可以。這裡跟著候選窗
  // 一起顯示提示，切換語言（en／zh-Hans／zh-Hant）會重新翻譯。
  const hint = document.createElement('span');
  hint.className = 'hint';
  hint.hidden = true;

  const brand = document.createElement('span');
  brand.className = 'brand';
  brand.hidden = true;

  const status = document.createElement('span');
  status.className = 'sr-status';
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');

  bar.append(prev, pageLabel, next, hint, brand);
  panel.append(preedit, candidates, bar, status);
  shadow.append(style, panel);

  return {
    panel,
    preedit,
    candidates,
    bar,
    pageLabel,
    prev,
    next,
    hint,
    brand,
    status,
    handlersSelect: handlers.onSelect,
  };
}

function preeditSpan(className: string, text: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = className;
  span.textContent = text;
  return span;
}

/**
 * 候選窗每次按鍵都會重畫。原本用 replaceChildren 重建所有節點並重掛
 * mousedown listener，一次要配置幾十個 DOM 物件；這裡改成重用既有節點，
 * 只更新文字與狀態。容器上的 listener 只掛一次，用 data-index 找回索引。
 */
interface CandidateButtonParts {
  label: HTMLSpanElement;
  text: HTMLSpanElement;
  comment: HTMLSpanElement | null;
}

const candidatePools = new WeakMap<HTMLDivElement, HTMLButtonElement[]>();
const candidateParts = new WeakMap<HTMLButtonElement, CandidateButtonParts>();
const preeditFields = new WeakMap<HTMLDivElement, [HTMLSpanElement, HTMLSpanElement, HTMLSpanElement]>();
const delegatedCandidates = new WeakSet<HTMLDivElement>();

function ensureCandidateDelegation(refs: CandidateWindowRefs): void {
  if (delegatedCandidates.has(refs.candidates)) return;
  delegatedCandidates.add(refs.candidates);
  refs.candidates.addEventListener('mousedown', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest('button.candidate');
    if (!(button instanceof HTMLElement)) return;
    // 不讓候選窗搶走輸入框的 focus；只擋真的按在候選上的事件。
    event.preventDefault();
    event.stopPropagation();
    const index = Number(button.dataset.index);
    if (Number.isInteger(index) && index >= 0) refs.handlersSelect?.(index);
  });
}

function createCandidateButton(): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'candidate';
  button.tabIndex = -1;
  button.setAttribute('role', 'option');
  const label = document.createElement('span');
  label.className = 'label';
  label.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.className = 'text';
  button.append(label, text);
  candidateParts.set(button, { label, text, comment: null });
  return button;
}

/**
 * 候選標籤是大寫字母 A–E 時（注音的 alternative_select_keys），
 * 真正要按的是 Shift + 字母；回傳對應的提示文字，其餘情況回空字串。
 * 數字（1–5）或符號（! @ #）的方案照舊，不加多餘的說明。
 * 只有一個候選時不寫成「A–A」。
 */
export function selectionHint(
  selectLabels: readonly string[] | undefined,
  candidateCount: number,
  language?: string,
): string {
  const pageLabels = (selectLabels ?? []).slice(0, candidateCount);
  if (pageLabels.length === 0 || !pageLabels.every((label) => /^[A-Z]$/.test(label))) return '';
  const first = pageLabels[0];
  const last = pageLabels[pageLabels.length - 1];
  return translateText(`Shift + ${first === last ? first : `${first}–${last}`} 選字`, resolveLanguage(language));
}

export function renderCandidateWindow(
  refs: CandidateWindowRefs,
  state: CandidateWindowState,
  options: CandidateWindowRenderOptions,
): void {
  refs.panel.dataset.comments = String(options.showComments);
  refs.candidates.dataset.layout = options.layout;
  refs.panel.style.setProperty('--cw-size', `${options.fontSize}px`);
  if (options.fontFamily) refs.panel.style.setProperty('--cw-font', options.fontFamily);
  else refs.panel.style.removeProperty('--cw-font');

  let fields = preeditFields.get(refs.preedit);
  if (!fields) {
    fields = [preeditSpan('head', ''), preeditSpan('body', ''), preeditSpan('tail', '')];
    refs.preedit.replaceChildren(...fields);
    preeditFields.set(refs.preedit, fields);
  }
  fields[0].textContent = state.head;
  fields[1].textContent = state.body;
  fields[2].textContent = state.tail;

  ensureCandidateDelegation(refs);
  const pool = candidatePools.get(refs.candidates) ?? [];
  const visible: HTMLButtonElement[] = [];
  state.candidates.forEach((candidate, index) => {
    let button = pool[index];
    if (!button) {
      button = createCandidateButton();
      pool[index] = button;
    }
    const parts = candidateParts.get(button);
    if (!parts) return;
    const selected = index === state.highlighted;
    button.dataset.index = String(index);
    button.dataset.selected = String(selected);
    button.setAttribute('aria-selected', String(selected));
    button.title = candidate.comment || candidate.text;
    parts.label.textContent = state.selectLabels?.[index] ?? String(index + 1);
    parts.text.textContent = candidate.text;
    if (candidate.comment) {
      if (!parts.comment) {
        parts.comment = document.createElement('span');
        parts.comment.className = 'comment';
        button.append(parts.comment);
      }
      parts.comment.textContent = candidate.comment;
    } else if (parts.comment) {
      parts.comment.remove();
      parts.comment = null;
    }
    if (refs.candidates.children[index] !== button) {
      refs.candidates.insertBefore(button, refs.candidates.children[index] ?? null);
    }
    visible.push(button);
  });
  for (let index = visible.length; index < pool.length; index += 1) {
    pool[index]?.remove();
  }
  candidatePools.set(refs.candidates, visible);

  // 候選窗在 shadow DOM 裡，不在 translateDom 的掃描範圍，所以自己在這裡翻。
  const language = resolveLanguage(state.language);
  const english = language === 'en';
  refs.panel.setAttribute('aria-label', translateText('候選字', language));
  refs.pageLabel.textContent = english
    ? `Page ${state.page + 1}`
    : translateText(`第 ${state.page + 1} 頁`, language);
  const prevLabel = translateText('上一頁', language);
  const nextLabel = translateText('下一頁', language);
  refs.prev.title = prevLabel;
  refs.prev.setAttribute('aria-label', prevLabel);
  refs.next.title = nextLabel;
  refs.next.setAttribute('aria-label', nextLabel);
  refs.prev.disabled = state.page <= 0;
  refs.next.disabled = state.isLastPage;

  // 注音頁面上的候選標籤是大寫字母 A–E：真的選字鍵是 Shift + 字母。
  const hintText = selectionHint(state.selectLabels, state.candidates.length, state.language);
  refs.hint.textContent = hintText;
  refs.hint.hidden = hintText.length === 0;

  // 右下角顯示目前方案，例如「朙月拼音」；空字串時整塊收起來，
  // 不要留下一個空白欄位或舊的品牌字樣。
  const schemaName = state.schemaName?.trim() ?? '';
  refs.brand.textContent = schemaName;
  refs.brand.title = schemaName;
  refs.brand.hidden = schemaName.length === 0;
  refs.bar.dataset.empty = String(state.candidates.length === 0);
  refs.bar.hidden = state.candidates.length === 0;

  const highlighted = state.candidates[state.highlighted];
  refs.status.textContent = highlighted
    ? english
      ? `${state.body || state.head} — candidate ${state.highlighted + 1}: ${highlighted.text}`
      : translateText(`${state.body || state.head}，第 ${state.highlighted + 1} 候選：${highlighted.text}`, language)
    : '';
}
