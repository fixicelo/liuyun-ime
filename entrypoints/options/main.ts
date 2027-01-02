import { browser } from 'wxt/browser';
// 只留型別：CodeMirror 本身改成第一次要編輯 YAML 時才動態載入（見 loadCodeMirror）。
import type { EditorView } from 'codemirror';
import { isMap, isSeq, parseDocument } from 'yaml';
import { callEngine } from '../../src/lib/engine-client';
import {
  PACK_BY_ID,
  SCHEMA_CATALOG,
  SCHEMA_PACKS,
  defaultOptionsForSchema,
  formatBytes,
  packSchemas,
  resolvePackInstall,
  schemaMeta,
  schemaPack,
  supportsRimeOption,
  TAG_ORDER,
  tagRank,
  type RimeRuntimeOption,
  type SchemaMeta,
  type SchemaPack,
} from '../../src/lib/schema-catalog';
import {
  getStoredHash,
  listInstalledMeta,
  removeInstalled,
  saveInstalled,
  saveCustomSource,
  saveStoredHash,
  storageReport,
  type StoredSchemaFile,
} from '../../src/lib/schema-store';
import { verifySchemaFile } from '../../src/lib/integrity';
import type { CustomSchemeHooks, CustomSchemeResult } from '../../src/lib/custom-scheme';
import { SCHEMA_FILE_HASHES } from '../../src/lib/schema-hashes';
import { resolveLanguage, translateDom, translateText, watchI18n } from '../../src/lib/i18n';
import {
  CANDIDATE_COLOR_FIELDS,
  CANDIDATE_PRESETS,
  DEFAULT_CANDIDATE_THEME,
  candidateThemeToBrowserYaml,
  candidateThemeToRimeYaml,
  normalizeCandidateTheme,
  paletteCssVars,
  parseBrowserThemeYaml,
  parseCandidateThemeYaml,
  resolvePalette,
  resolveUiMode,
  type CandidateColors,
  type CandidatePreset,
  type CandidateTheme,
  type UiMode,
} from '../../src/lib/candidate-theme';
import {
  createCandidateWindow,
  renderCandidateWindow,
  type CandidateWindowRefs,
} from '../../src/lib/candidate-window';
import { canApplyConfigWithoutDeploy, needsFullDeploy } from '../../src/lib/deploy-policy';
import { cinToRimeFiles } from '../../src/lib/cin-import';
import {
  appendPhrase,
  deletePhrase,
  duplicateTermCounts,
  parsePhraseDocument,
  updatePhrase,
  type PhraseDocument,
  type PhraseEntry,
} from '../../src/lib/phrases';
import {
  RIME_BUNDLE_MAX_FILES,
  RIME_BUNDLE_MAX_JSON_BYTES,
  RIME_BUNDLE_MAX_TOTAL_BYTES,
  buildRimeBundle,
  serializeRimeBundle,
  validateRimeBundle,
  type RimeBundle,
  type RimeBundleIssue,
} from '../../src/lib/rime-bundle';
import {
  applyHanziFormToDeployedSchema,
  insertUnderPatch,
  managedConfigSummary,
  mergeManagedConfig,
  openccForDesktopDownload,
  readDefaultManaged,
  readSchemaManaged,
  type RimeConfigKind,
} from '../../src/lib/rime-config';
import {
  DEFAULT_BLACKLIST,
  getSettings,
  schemaLabel,
  splitSiteRule,
  updateSettings,
  type HanziForms,
  type RimeSettings,
  type RimeTheme,
  type SavedTheme,
} from '../../src/lib/settings';

type PageId = 'general' | 'schemas' | 'appearance' | 'sites' | 'advanced' | 'diagnostics' | 'about';

/** A scheme compiled from Plum/GitHub sources and deployed inside /rime. */
interface CustomSchemeRecord {
  id: string;
  name: string;
  installedAt: number;
  fingerprint?: string;
  /** Imported from a traditional .cin table rather than Plum/GitHub. */
  kind?: 'cin';
  /** Per-table options; source of truth for the CIN card. */
  cin?: { sentence: boolean; frequency: boolean };
}

interface ConfigFile {
  name: string;
  exists: boolean;
  size: number;
  /** A raw text file under /rime (schema/dict/txt/lua/json/cin), not a custom YAML. */
  raw?: boolean;
}

interface UserDataStats {
  count: number;
  size: number;
}

interface UserDataExport extends UserDataStats {
  version: number;
  exportedAt: string;
  files: Array<{ path: string; data: string }>;
  /** 擴充設定（主題、字級、站點規則等）；匯入時可選。 */
  settings?: RimeSettings;
}

interface RimeBundleExport extends RimeBundle {
  count: number;
  totalBytes: number;
}

interface ConfigRead {
  name: string;
  exists: boolean;
  content: string;
}

interface EngineStatus {
  ready: boolean;
  schema: string | null;
  pageSize: number;
  schemas: string[];
}

interface DeployResult {
  status: string;
  schemas: { id: string; name: string }[];
}

interface Validation {
  tone: 'ok' | 'warn' | 'bad';
  message: string;
}

let settingsQueue: Promise<void> = Promise.resolve();

interface SettingsHistoryEntry { before: RimeSettings; after: RimeSettings; label: string; }
const SETTING_LABELS: Partial<Record<keyof RimeSettings, string>> = {
  enabled: '啟用流雲', schema: '目前方案', enabledSchemas: '啟用的方案', pageSize: '每頁候選字數',
  theme: '介面主題', fontSize: '候選窗字級', candidateLayout: '候選排列', showComments: '候選註解', showCodeHints: '碼長提示', inlinePreedit: '行內預編輯',
  blacklist: '停用網站', siteSchemas: '網站方案', codeModeSites: '程式碼模式',
  hanziforms: '字形', hkOpencc: '香港字形檔案', options: '輸出選項', menuHotkey: '選單快捷鍵', pageKeys: '翻頁鍵',
  defaultAsciiMode: '預設英文',
  digitSeparatorAscii: '數字後標點', showSpellingHints: '候選詞拼音提示',
  customPhraseText: '自訂短語', customPhraseScope: '短語範圍', syncSettings: '跨裝置同步',
  candidateTheme: '候選窗主題', onboarded: '首次引導',
};
let settingsHistory: SettingsHistoryEntry[] = [];
let historyCursor = -1;

function tr(text: string): string {
  return translateText(text, resolveLanguage(settings.language));
}

/** 目前介面語言；動態文案在寫進 DOM／對話框前都要走這裡。 */
function localized(message: string): string {
  return translateText(message, resolveLanguage(settings.language));
}

/** 一次 askDialog 的結果：確認與否，加上輸入框的值（沒有輸入框時為空字串）。 */
type AskResult = { confirmed: boolean; value: string };

type AskSpec = {
  title?: string;
  message?: string;
  lines?: string[];
  input?: { value: string; label: string };
  confirmLabel: string;
  cancelLabel: string;
  tone?: 'danger' | 'default';
};

/**
 * 全站唯一的確認／輸入對話框。
 *
 * 用原生 <dialog>：modal 語意、焦點陷阱、Esc 都由瀏覽器提供；破壞性動作把焦點
 * 放在「取消」，Enter 不會誤觸。訊息用 pre-line，呼叫端可以用 \n 排版。
 */
function openAskDialog(spec: AskSpec): Promise<AskResult> {
  // 同一個時間只留一個確認框；先把上一個關掉，它的 promise 才會正常結束。
  const previous = document.querySelector<HTMLDialogElement>('#ask-dialog');
  if (previous) {
    previous.querySelector<HTMLButtonElement>('[data-ask-cancel]')?.click();
    previous.close();
    previous.remove();
  }
  const dialog = document.createElement('dialog');
  dialog.id = 'ask-dialog';
  dialog.className = 'dialog ask-dialog';
  dialog.setAttribute('aria-labelledby', 'ask-dialog-title');
  const label = spec.input?.label ?? spec.title ?? spec.message ?? '';
  dialog.innerHTML = `
    <div class="dialog-head">
      <div class="ask-dialog-copy">
        <h2 id="ask-dialog-title">${escapeHtml(spec.title ?? label.split('\n')[0] ?? '')}</h2>
        ${spec.message ? `<p class="ask-dialog-message">${escapeHtml(spec.message)}</p>` : ''}
        ${spec.lines?.length ? `<ul class="ask-dialog-list">${spec.lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>` : ''}
        ${spec.input ? `<input class="ask-dialog-input" type="text" aria-label="${escapeHtml(spec.input.label)}" value="${escapeHtml(spec.input.value)}" />` : ''}
      </div>
    </div>
    <div class="dialog-foot">
      <button type="button" class="btn" data-ask-cancel>${escapeHtml(spec.cancelLabel)}</button>
      <button type="button" class="btn ${spec.tone === 'danger' ? 'danger' : 'primary'}" data-ask-confirm>${escapeHtml(spec.confirmLabel)}</button>
    </div>`;
  document.body.append(dialog);
  const input = dialog.querySelector<HTMLInputElement>('.ask-dialog-input');
  return new Promise<AskResult>((resolve) => {
    let settled = false;
    const finish = (confirmed: boolean): void => {
      if (settled) return;
      settled = true;
      const value = input?.value ?? '';
      resolve({ confirmed, value });
      dialog.close();
      dialog.remove();
    };
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) finish(false);
    });
    dialog.querySelector('[data-ask-cancel]')?.addEventListener('click', () => finish(false));
    dialog.querySelector('[data-ask-confirm]')?.addEventListener('click', () => finish(true));
    if (input) {
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && !event.isComposing) {
          event.preventDefault();
          finish(true);
        }
      });
    }
    dialog.showModal();
    translateDom(dialog, resolveLanguage(settings.language));
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    } else {
      dialog.querySelector<HTMLElement>('[data-ask-cancel]')?.focus();
    }
  });
}

/** 標題＋列點的確認框（方案移除用）；其餘確認走 askConfirm。 */
async function askDialog(options: {
  title: string;
  lines?: string[];
  titleEn?: string;
  linesEn?: string[];
  confirmLabel?: string;
  confirmLabelEn?: string;
  tone?: 'danger' | 'default';
}): Promise<boolean> {
  const english = resolveLanguage(settings.language) === 'en';
  const { confirmed } = await openAskDialog({
    title: (english && options.titleEn) || options.title,
    lines: (english && options.linesEn) || options.lines,
    confirmLabel: (english && options.confirmLabelEn) || options.confirmLabel || (english ? 'OK' : '確定'),
    cancelLabel: english ? 'Cancel' : '取消',
    tone: options.tone,
  });
  return confirmed;
}

/**
 * 確認框：中文原文＋英文原文。
 *
 * `translateText` 只認得整句對照與模板；這裡的訊息多半含方案名、檔名、數量，
 * 硬翻一定會漏英文。所以英文直接在呼叫端寫好，zh-Hant 用中文、zh-Hans 轉
 * 簡體、en 用英文，三種語言都完整。
 */
async function askConfirm(
  zh: string,
  en: string,
  options: { confirmLabel?: string; confirmLabelEn?: string; tone?: 'danger' | 'default' } = {},
): Promise<boolean> {
  const english = resolveLanguage(settings.language) === 'en';
  const { confirmed } = await openAskDialog({
    title: english ? 'Confirm' : '確認',
    message: english ? en : localized(zh),
    confirmLabel: (english ? options.confirmLabelEn : options.confirmLabel) ?? (english ? 'OK' : '確定'),
    cancelLabel: english ? 'Cancel' : '取消',
    tone: options.tone,
  });
  return confirmed;
}

/** 文字輸入框：同一個對話框，只是多一個 input；Enter 送出、Esc 取消。 */
async function askPrompt(zh: string, en: string, defaultValue: string): Promise<string | null> {
  const english = resolveLanguage(settings.language) === 'en';
  const { confirmed, value } = await openAskDialog({
    title: english ? en : localized(zh),
    input: { value: defaultValue, label: english ? en : localized(zh) },
    confirmLabel: english ? 'OK' : '確定',
    cancelLabel: english ? 'Cancel' : '取消',
  });
  return confirmed ? value : null;
}


function changeLabel(patch: Partial<RimeSettings>): string {
  const keys = Object.keys(patch) as (keyof RimeSettings)[];
  return keys.map((key) => SETTING_LABELS[key] ?? String(key)).join('、') || '設定';
}

function paintHistoryButtons(): void {
  const undo = document.querySelector<HTMLButtonElement>('#settings-undo');
  const redo = document.querySelector<HTMLButtonElement>('#settings-redo');
  if (undo) {
    undo.disabled = historyCursor < 0 || deploying;
    undo.title = historyCursor >= 0 ? `復原：${settingsHistory[historyCursor]!.label}` : '沒有可復原的變更';
  }
  if (redo) {
    redo.disabled = historyCursor >= settingsHistory.length - 1 || deploying;
    redo.title = historyCursor < settingsHistory.length - 1 ? `重做：${settingsHistory[historyCursor + 1]!.label}` : '沒有可重做的變更';
  }
}

function pushHistory(before: RimeSettings, after: RimeSettings, label: string): void {
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  settingsHistory = settingsHistory.slice(0, historyCursor + 1);
  settingsHistory.push({ before, after, label });
  if (settingsHistory.length > 30) settingsHistory.shift();
  historyCursor = settingsHistory.length - 1;
  paintHistoryButtons();
}

function queueSettings(patch: Partial<RimeSettings>): Promise<RimeSettings> {
  const label = changeLabel(patch);
  const run = settingsQueue.then(async () => {
    const before = settings;
    const next = await updateSettings(patch);
    settings = next;
    pushHistory(before, next, label);
    return next;
  });
  settingsQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function stepHistory(direction: -1 | 1): Promise<void> {
  const entry = direction === -1 ? settingsHistory[historyCursor] : settingsHistory[historyCursor + 1];
  const nextCursor = historyCursor + direction;
  if (!entry || deploying) return;
  if (page === 'advanced' && editorDirty) {
    toast('進階設定有未儲存的 YAML，請先儲存或離開這一頁。', 'error');
    return;
  }
  const desired = direction === -1 ? entry.before : entry.after;
  settings = await updateSettings(desired);
  historyCursor = nextCursor;
  paintHistoryButtons();
  render();
  await applyEngineForSettings().catch(() => undefined);
}

const PAGES: Record<PageId, { eyebrow: string; title: string; subtitle: string }> = {
  general: {
    eyebrow: '設定',
    title: '一般',
    subtitle: '啟用、選擇方案，調整日常輸入行為。',
  },
  appearance: {
    eyebrow: '介面',
    title: '外觀',
    subtitle: '讓候選窗與你的瀏覽器、網站風格一致。',
  },
  schemas: {
    eyebrow: '下載與管理',
    title: '輸入方案',
    subtitle: '安裝、切換與移除；目前方案在上方。',
  },
  sites: {
    eyebrow: '相容性',
    title: '網站',
    subtitle: '在編輯器或快捷鍵衝突的網站暫時停用流雲。',
  },
  advanced: {
    eyebrow: '進階',
    title: '進階設定',
    subtitle: '直接編輯 Rime 的 custom YAML，儲存後部署。',
  },
  diagnostics: {
    eyebrow: '支援',
    title: '診斷',
    subtitle: '從引擎到按鍵，找出打不出字的那一層；有問題可直接修。',
  },
  about: {
    eyebrow: '關於',
    title: '關於流雲輸入法',
    subtitle: '引擎、授權與這個擴充的運作方式。',
  },
};

// 版本只有一個來源：manifest。硬寫在程式裡每次改版都會忘記同步。
const VERSION = browser.runtime.getManifest().version;

/** 各平台的「英文輸入法」名稱不同；寫「ABC」會讓 Windows 使用者找不到。 */
function englishImeLabel(): string {
  const platform = navigator.platform || '';
  return /Mac|iPhone|iPad/i.test(platform) ? 'ABC' : '英文（美國）';
}

let settings: RimeSettings;
let page: PageId = 'general';
/** Installed packs → the schema ids this extension has registered for each pack. */
let installedPacks = new Map<string, Set<string>>();
let installingPackId = '';
let installPercent = 0;
let installNote = '';
let schemaQuery = '';
let schemaTag = '';
/** 搜尋框的 IME／debounce 狀態：組字中不重繪，停手 150ms 才過濾。 */
let schemaComposing = false;
let schemaSearchTimer = 0;
let customSchemeNote = '';
let zipNote = '';
let customFingerprint = '';
let customInstalling = false;
let cinImporting = false;
let cinNote = '';
/** Newly imported scheme: open its options and scroll it into view. */
let cinFocusId = '';
let customSchemas: CustomSchemeRecord[] = [];
let yamlView: EditorView | null = null;

interface FsEntry {
  path: string;
  name: string;
  dir: boolean;
  size: number;
  writable: boolean;
  text: boolean;
  exists?: boolean;
}

interface FsRead {
  path: string;
  size: number;
  binary: boolean;
  tooLarge?: boolean;
  text?: string;
  base64?: string;
}

interface FsNode extends Partial<FsEntry> {
  name: string;
  path: string;
  dir: boolean;
  size: number;
  writable: boolean;
  text: boolean;
  children: FsNode[];
  exists?: boolean;
  note?: string;
}

let fsEntries: FsEntry[] = [];
let fsSelected = '';
let fsReadResult: FsRead | null = null;
let fsContent = '';
let fsSaved = '';
let fsDirty = false;
let fsLoading = false;
let fsLoadingDoc = false;

let configFiles: ConfigFile[] = [];
let configLoading = false;
let configError = '';
let activeConfig = 'default.custom.yaml';
const THEME_CONFIG = 'theme.yaml';
const isThemeConfig = (name: string): boolean => name === THEME_CONFIG;
let editorContent = '';
let editorSaved = '';
let editorDirty = false;
let nativeDirty = false;

interface NativeFormState {
  pageSize: number;
  digitSeparatorAscii: boolean;
  showSpellingHints: boolean;
  hanziforms: RimeSettings['hanziforms'];
  /** 預設英文；沒有 ascii_mode switch 的方案不寫 YAML，靠 baseline 對齊避免誤報。 */
  defaultAsciiMode: boolean;
  /** schema_list 也要算「未套用」，否則勾選／排序方案不會顯示提示。 */
  enabledSchemas: string[];
}

let nativeBaseline: NativeFormState | null = null;

function currentNativeForm(): NativeFormState {
  return {
    pageSize: settings.pageSize,
    digitSeparatorAscii: settings.digitSeparatorAscii,
    showSpellingHints: settings.showSpellingHints,
    hanziforms: settings.hanziforms,
    defaultAsciiMode: settings.defaultAsciiMode,
    enabledSchemas: enabledInstalledSchemas(),
  };
}

function nativeFormDiffers(): boolean {
  if (!nativeBaseline) return false;
  const now = currentNativeForm();
  if (now.pageSize !== nativeBaseline.pageSize) return true;
  if (now.enabledSchemas.join('|') !== nativeBaseline.enabledSchemas.join('|')) return true;
  if (now.digitSeparatorAscii !== nativeBaseline.digitSeparatorAscii) return true;
  if (now.showSpellingHints !== nativeBaseline.showSpellingHints) return true;
  if (now.defaultAsciiMode !== nativeBaseline.defaultAsciiMode) return true;
  // 字形任何變化都要算 dirty（simp 也要寫 switches/@N/reset），但只有方案
  // 真的宣告 simplification 才比較；否則 wubi_trad 這類方案會永遠顯示未套用。
  return supportsRimeOption(settings.schema, 'simplification') && now.hanziforms !== nativeBaseline.hanziforms;
}

/**
 * 這次「套用」是否真的需要重新編譯。
 *
 * pageSize、schema_list、trad↔simp 只改 YAML／runtime option，不需要 deploy；
 * spelling hints、數字後標點、臺灣／香港的 opencc 與短語 translator 才要。
 * 若 baseline 還沒建立，保守地 deploy。
 */
function requiresFullDeploy(): boolean {
  return needsFullDeploy(
    currentNativeForm(),
    nativeBaseline,
    hasCustomPhrases(settings.customPhraseText),
    settings.customPhraseSchemas.length > 0,
  );
}

/**
 * 給按鈕文案用：這次真的會重編字典嗎？
 *
 * 字形（含臺灣／香港）雖然讓 needsFullDeploy 回 true，但現在走 config-only
 * 快速套用，不該再顯示「套用並部署」嚇使用者。
 */
function needsSlowDeploy(): boolean {
  return requiresFullDeploy() && !canApplyConfigWithoutDeploy(
    currentNativeForm(),
    nativeBaseline,
    hasCustomPhrases(settings.customPhraseText),
    settings.customPhraseSchemas.length > 0,
  );
}

async function refreshNativeBaseline(): Promise<void> {
  try {
    const [def, schema, indexes] = await Promise.all([
      callEngine<ConfigRead>('configRead', { name: 'default.custom.yaml' }),
      callEngine<ConfigRead>('configRead', { name: `${settings.schema}.custom.yaml` }),
      // 只有方案真的宣告對應的 switch 才讀；讀不到就當沒有，
      // 不能隨便把檔案裡任何 switches/@N/reset 當成字形或 ascii_mode。
      schemaSwitchIndexes(settings.schema).catch(() => null),
    ]);
    const defaultManaged = readDefaultManaged(def.content || '');
    const schemaManaged = readSchemaManaged(
      schema.content || '',
      indexes?.simplification ?? null,
      indexes?.asciiMode ?? null,
    );
    const fallback = currentNativeForm();
    nativeBaseline = {
      pageSize: defaultManaged.pageSize ?? fallback.pageSize,
      digitSeparatorAscii: defaultManaged.digitSeparatorAscii ?? false,
      showSpellingHints: schemaManaged.showSpellingHints ?? fallback.showSpellingHints,
      hanziforms: schemaManaged.hanziforms ?? 'trad',
      // 方案沒有 ascii_mode switch 時，YAML 不會有這個 key；用目前表單值當
      // baseline，避免永遠顯示「有未套用的變更」。有 switch 但檔案沒寫時，
      // 以 false（Rime 方案預設）為準，讓未部署的變更看得到。
      defaultAsciiMode:
        indexes?.asciiMode != null
          ? (schemaManaged.defaultAsciiMode ?? false)
          : fallback.defaultAsciiMode,
      enabledSchemas: defaultManaged.enabledSchemas ?? fallback.enabledSchemas,
    };
    nativeDirty = nativeFormDiffers();
    updateNativeDirtyBadge();
  } catch {
    nativeBaseline = null;
  }
}
let deploying = false;
const DEPLOY_LOCK_NAME = 'liuyun-deploy';
const DEPLOY_LOCK_TTL_MS = 120_000;
let localDeployLock = false;

/**
 * 跨設定頁的部署鎖。
 *
 * deploy 會佔住唯一的 engine worker 10–30 秒；兩個設定頁同時按下去，
 * 第二個會在第一個改寫 /rime 之後才被 worker 的 deployWaiter 擋下，
 * 失敗路徑還會把檔案 rollback 成第二個分頁記下的舊內容。用 Web Locks
 * 讓第二個分頁在寫入前就放棄；沒有 Web Locks 的瀏覽器退回 storage 鎖。
 */
async function acquireDeployLock(): Promise<(() => void) | null> {
  if (localDeployLock) return null;
  localDeployLock = true;
  const releaseLocal = (): void => {
    localDeployLock = false;
  };

  const lockManager = (navigator as unknown as {
    locks?: {
      request: (
        name: string,
        options: { ifAvailable: boolean },
        callback: (lock: unknown) => Promise<void>,
      ) => Promise<void>;
    };
  }).locks;
  if (lockManager) {
    try {
      let releaseGate!: () => void;
      const gate = new Promise<void>((resolve) => {
        releaseGate = resolve;
      });
      let resolveAcquired!: (value: boolean) => void;
      const acquired = new Promise<boolean>((resolve) => {
        resolveAcquired = resolve;
      });
      let settled = false;
      void lockManager
        .request(DEPLOY_LOCK_NAME, { ifAvailable: true }, async (lock) => {
          settled = true;
          resolveAcquired(Boolean(lock));
          if (lock) await gate;
        })
        .catch(() => {
          if (!settled) {
            settled = true;
            resolveAcquired(false);
          }
        });
      if (await acquired) {
        return () => {
          releaseGate();
          releaseLocal();
        };
      }
      releaseLocal();
      return null;
    } catch {
      // fall through to storage lock
    }
  }

  const key = 'rimeDeployLock';
  try {
    const stored = (await browser.storage.local.get(key)) as Record<string, unknown>;
    const current = stored[key] as { id?: string; until?: number } | undefined;
    const now = Date.now();
    if (current?.until && current.until > now) {
      releaseLocal();
      return null;
    }
    const id = `${now}-${Math.random().toString(36).slice(2)}`;
    await browser.storage.local.set({ [key]: { id, until: now + DEPLOY_LOCK_TTL_MS } });
    // 兩個分頁同時讀到「沒有鎖」時，後寫的會覆蓋；短暫等待後確認自己仍持有。
    await new Promise((resolve) => setTimeout(resolve, 40));
    const check = (await browser.storage.local.get(key)) as Record<string, unknown>;
    if ((check[key] as { id?: string } | undefined)?.id !== id) {
      releaseLocal();
      return null;
    }
    return () => {
      releaseLocal();
      void browser.storage.local
        .get(key)
        .then((value) => {
          if ((value[key] as { id?: string } | undefined)?.id === id) {
            return browser.storage.local.remove(key);
          }
          return undefined;
        })
        .catch(() => undefined);
    };
  } catch {
    releaseLocal();
    return null;
  }
}

let toastTimer = 0;
/** render() 末尾那次晚到的翻譯；只留最後一個，避免連續 render 疊一堆計時器。 */
let translateTimer = 0;
/** 部署前自動留下的 /rime 快照（只含表單會寫的檔案）。 */
let deploySnapshot: { at: number; files: { name: string; content: string }[] } | null = null;
let deployTimer = 0;
let deployStartedAt = 0;

// 網站頁的列表狀態。DOM 只負責呈現，真正的資料仍是 settings.blacklist。
let siteQuery = '';
let appearanceSavedUntil = 0;
let appearanceSavedTimer = 0;
/** 自訂顏色目前編輯淺色或深色；預設淺色。 */
let colorEditMode: UiMode = 'light';
/** 尚未寫入 storage 的候選窗主題；讓預覽可以先反映輸入，undo 仍能拿到舊值。 */
let pendingCandidateTheme: CandidateTheme | null = null;
let candidateSaveSeq = 0;
let editingSite: string | null = null;
let toastAction: (() => void) | null = null;

function el<T extends Element>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`missing element: ${selector}`);
  return node;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}


function customSchemeRecord(id: string): CustomSchemeRecord | undefined {
  return customSchemas.find((entry) => entry.id === id);
}

/** 方案顯示名稱：自訂方案不在 catalog，要用安裝時記錄的名稱。 */
function displaySchemaName(id: string): string {
  return customSchemeRecord(id)?.name ?? schemaLabel(id);
}

function isSchemaInstalled(id: string): boolean {
  if (customSchemeRecord(id)) return true;
  const meta = schemaMeta(id);
  if (!meta) return false;
  if (meta.builtin) return true;
  return Boolean(installedPacks.get(meta.packId)?.has(id));
}

async function loadCustomSchemes(): Promise<void> {
  try {
    const stored = await browser.storage.local.get('customSchemas');
    const value = stored.customSchemas;
    customSchemas = Array.isArray(value)
      ? value
          .filter((entry): entry is CustomSchemeRecord => Boolean(entry && typeof entry.id === 'string' && typeof entry.name === 'string'))
          .map((entry) => ({
            id: entry.id,
            name: entry.name,
            installedAt: Number(entry.installedAt) || 0,
            ...(entry.fingerprint ? { fingerprint: entry.fingerprint } : {}),
            ...(entry.kind === 'cin' ? { kind: 'cin' as const } : {}),
            ...(entry.cin
              ? {
                  cin: {
                    sentence: entry.cin.sentence === true,
                    frequency: entry.cin.frequency === true,
                  },
                }
              : {}),
          }))
      : [];
  } catch (error) {
    console.warn('[rime] could not read custom schemes', error);
    customSchemas = [];
  }
}

async function saveCustomSchemes(): Promise<void> {
  await browser.storage.local.set({ customSchemas });
}

/** Installed schemes that can be selected, optionally including auxiliary ones. */
function installedCatalog(includeAux = false): SchemaMeta[] {
  return SCHEMA_CATALOG.filter((schema) => isSchemaInstalled(schema.id) && (includeAux || schema.kind !== 'aux'));
}

/**
 * 表單管理的部署目標：已啟用且已安裝的方案（含自訂），順序照 settings。
 *
 * 不再用引擎 status：status 會把 catalog 裡存在、但這台機器沒安裝的方案也列進來，
 * 部署時就會為它們生出 custom.yaml，甚至寫進 schema_list。
 */
function enabledInstalledSchemas(): string[] {
  const enabled = [...new Set(settings.enabledSchemas.filter((id) => isSchemaInstalled(id)))];
  if (enabled.length > 0) return enabled;
  return isSchemaInstalled(settings.schema) ? [settings.schema] : [];
}

function packTitle(pack: SchemaPack): string {
  const schemas = packSchemas(pack.id);
  const primary = schemas.find((schema) => schema.kind === 'primary') ?? schemas[0];
  return primary?.label ?? pack.id;
}

function packPrimary(pack: SchemaPack): SchemaMeta | undefined {
  const schemas = packSchemas(pack.id);
  return schemas.find((schema) => schema.kind === 'primary') ?? schemas[0];
}

function packName(pack: SchemaPack): string {
  const primary = packPrimary(pack);
  const extra = pack.schemaIds.length > 1 ? `系列（${pack.schemaIds.length} 個方案）` : '';
  return `${primary?.label ?? pack.id}${extra}`;
}

interface SchemeSelectGroup {
  label: string;
  /** Pack titles are scheme data; only the custom group label is UI copy. */
  dataLabel: boolean;
  schemes: { id: string; label: string }[];
}

/** Installed packs (current first) plus custom schemes, grouped for the current-scheme select. */
function installedSchemeGroups(): SchemeSelectGroup[] {
  const currentPackId = schemaMeta(settings.schema)?.packId ?? '';
  const groups: SchemeSelectGroup[] = [];
  const packs = SCHEMA_PACKS.filter((pack) => pack.builtin || installedPacks.has(pack.id)).sort((a, b) => {
    const activeA = a.id === currentPackId ? 0 : 1;
    const activeB = b.id === currentPackId ? 0 : 1;
    if (activeA !== activeB) return activeA - activeB;
    return SCHEMA_PACKS.indexOf(a) - SCHEMA_PACKS.indexOf(b);
  });
  for (const pack of packs) {
    const installedIds = installedPacks.get(pack.id);
    const schemes = packSchemas(pack.id)
      .filter((schema) => schema.kind !== 'aux' || schema.id === settings.schema)
      .filter((schema) => pack.builtin || !installedIds || installedIds.has(schema.id))
      .map((schema) => ({ id: schema.id, label: schema.label }));
    if (schemes.length) groups.push({ label: packTitle(pack), dataLabel: true, schemes });
  }
  const customs = [...customSchemas].sort(
    (a, b) => Number(b.id === settings.schema) - Number(a.id === settings.schema),
  );
  if (customs.length) {
    groups.push({
      label: resolveLanguage(settings.language) === 'en' ? 'Custom schemes' : '自訂方案',
      dataLabel: false,
      schemes: customs.map((entry) => ({ id: entry.id, label: entry.name || entry.id })),
    });
  }
  return groups;
}

/** Shared by the current-scheme select on both pages; variants are grouped by pack. */
function schemeSelectOptionsHtml(): string {
  const groups = installedSchemeGroups();
  const options = (group: SchemeSelectGroup): string =>
    group.schemes
      .map(
        (scheme) =>
          `<option value="${escapeHtml(scheme.id)}"${scheme.id === settings.schema ? ' selected' : ''} lang="zh-Hant">${escapeHtml(scheme.label)}</option>`,
      )
      .join('');
  const html = groups
    .map((group) => {
      const attrs = '';
      return group.label
        ? `<optgroup label="${escapeHtml(group.label)}"${attrs}>${options(group)}</optgroup>`
        : options(group);
    })
    .join('');
  // 保底：目前方案不在任何已安裝 pack（例如資料還在載入）時也要有選項。
  if (!groups.some((group) => group.schemes.some((scheme) => scheme.id === settings.schema))) {
    return `${html}<option value="${escapeHtml(settings.schema)}" selected lang="zh-Hant">${escapeHtml(displaySchemaName(settings.schema))}</option>`;
  }
  return html;
}

/**
 * 「一般」頁的輸入方案卡：直接列出已啟用方案，和 popup 的清單同一份資料。
 * 只有啟用（★）的方案會出現在這裡、popup 與快速選單；按一下切換目前方案。
 */
function generalSchemeListHtml(): string {
  const current = settings.schema;
  const ids = settings.enabledSchemas.filter((id) => isSchemaInstalled(id));
  if (!ids.includes(current) && isSchemaInstalled(current)) ids.unshift(current);
  if (ids.length === 0) {
    return '<p class="action-note">目前沒有已啟用的方案；請到「輸入方案」安裝或啟用一個。</p>';
  }
  return `<div class="general-scheme-list" role="radiogroup" aria-label="已啟用的輸入方案">${ids
    .map((id) => {
      const active = id === current;
      return `<button type="button" class="general-scheme-row${active ? ' is-current' : ''}"
          data-general-schema="${escapeHtml(id)}" role="radio" aria-checked="${active}"
          data-focus-key="general-schema:${escapeHtml(id)}">
        <span class="general-scheme-check" aria-hidden="true">${active ? '✓' : ''}</span>
        <span class="general-scheme-name" lang="zh-Hant">${escapeHtml(displaySchemaName(id))}</span>
        ${active ? `<span class="general-scheme-tag">${tr('目前')}</span>` : ''}
      </button>`;
    })
    .join('')}</div>`;
}

function generalSchemeCardHtml(): string {
  return `<div class="card general-scheme" id="sec-schemes">
    <div class="card-head">
      <div>
        <h2 class="card-head-title">輸入方案</h2>
        <p>目前方案與已啟用清單；只有這份清單會出現在 popup 與快速選單。</p>
      </div>
      <a class="btn small" href="#schemas">＋ 新增輸入方案</a>
    </div>
    <div class="card-body">
      ${generalSchemeListHtml()}
    </div>
  </div>`;
}

function packDependencyLabels(pack: SchemaPack): string[] {
  // 只列「還沒裝」的依賴；裝好後下一次 render 就不會再顯示，避免使用者以為沒生效。
  return pack.dependencies
    .filter((id) => {
      const dependency = PACK_BY_ID.get(id);
      return !dependency || !dependency.schemaIds.some((schemaId) => isSchemaInstalled(schemaId));
    })
    .map((id) => {
      const dependency = PACK_BY_ID.get(id);
      return dependency ? packTitle(dependency) : id;
    });
}

function updateNativeDirtyBadge(): void {
  const badge = document.querySelector<HTMLElement>('#native-dirty');
  if (badge) badge.style.display = nativeDirty ? 'inline-flex' : 'none';
  // 讓使用者按之前就知道這次會不會重新編譯；不需要 deploy 時不要寫「部署」。
  const apply = document.querySelector<HTMLButtonElement>('#apply-native');
  if (apply && !deploying) apply.textContent = tr(needsSlowDeploy() ? '套用並部署' : '套用設定');
}

function markNativeDirty(): void {
  nativeDirty = nativeFormDiffers();
  updateNativeDirtyBadge();
}

/**
 * 把 settings 目前的值畫回頁面上的原生設定控制項。
 *
 * 進階編輯器存檔後，managed key 可能被使用者改過；表單要立刻反映檔案，
 * 否則頁面會同時顯示「檔案是 8」與「開關是舊值」。
 */
function paintNativeFormFromSettings(): void {
  const digit = document.querySelector<HTMLInputElement>('#digit-separator-ascii');
  if (digit) digit.checked = settings.digitSeparatorAscii;
  const hints = document.querySelector<HTMLInputElement>('#spelling-hints');
  if (hints) hints.checked = settings.showSpellingHints;
  const ascii = document.querySelector<HTMLInputElement>('#default-ascii');
  if (ascii) ascii.checked = settings.defaultAsciiMode;
  const hk = document.querySelector<HTMLSelectElement>('#hk-opencc');
  if (hk) hk.value = settings.hkOpencc;
  const pageSize = document.querySelector<HTMLOutputElement>('#page-size-value');
  if (pageSize) pageSize.textContent = String(settings.pageSize);
  syncOptionSegments();
}

function formatElapsed(startedAt: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function setDeployStatus(text: string, busy = false, busyLabel = '部署中…'): void {
  const status = document.querySelector<HTMLElement>('#deploy-status');
  if (status) status.textContent = tr(text);
  const button = document.querySelector<HTMLButtonElement>('#apply-native');
  if (button) {
    button.disabled = busy;
    button.setAttribute('aria-busy', String(busy));
    button.textContent = busy ? tr(busyLabel) : tr('套用並部署');
  }
}

function tickDeployTimer(): void {
  window.clearInterval(deployTimer);
  deployTimer = window.setInterval(() => {
    if (!deploying) return;
    setDeployStatus(
      `部署中：重新編譯方案與字典（已等待 ${formatElapsed(deployStartedAt)}）；所有分頁輸入會暫停…`,
      true,
    );
  }, 1000);
}

async function loadDeploySnapshot(): Promise<void> {
  try {
    const stored = await browser.storage.local.get('deploySnapshot');
    const value = stored.deploySnapshot as
      | { at?: number; files?: { name?: string; content?: string }[] }
      | undefined;
    const files = (value?.files ?? [])
      .filter((file): file is { name: string; content: string } =>
        Boolean(file && typeof file.name === 'string' && typeof file.content === 'string'),
      );
    deploySnapshot = value && files.length > 0 ? { at: Number(value.at) || 0, files } : null;
  } catch {
    deploySnapshot = null;
  }
}

async function saveDeploySnapshot(files: { name: string; content: string }[]): Promise<void> {
  const snapshot = { at: Date.now(), files };
  deploySnapshot = snapshot;
  try {
    await browser.storage.local.set({ deploySnapshot: snapshot });
  } catch {
    // Snapshot is best-effort; deployment still proceeds.
  }
}

function toast(message: string, tone: 'ok' | 'error' = 'ok', action?: { label: string; run: () => void }): void {
  const node = document.querySelector<HTMLElement>('#toast');
  if (!node) return;
  window.clearTimeout(toastTimer);
  // 動態文案（部署進度、安裝結果、已儲存）都在這裡統一翻譯，避免只有靜態
  // 模板被 translateDom 翻到、toast 卻留在中文。
  const language = resolveLanguage(settings.language);
  node.innerHTML = `<span>${escapeHtml(translateText(message, language))}</span>`;
  toastAction = action?.run ?? null;
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'toast-action';
    button.textContent = translateText(action.label, language);
    button.addEventListener('click', () => {
      node.classList.remove('is-visible');
      const run = toastAction;
      toastAction = null;
      run?.();
    });
    node.append(button);
  }
  node.dataset.tone = tone;
  node.classList.toggle('has-action', Boolean(action));
  node.classList.add('is-visible');
  toastTimer = window.setTimeout(() => node.classList.remove('is-visible'), action ? 6000 : 2800);
}

function render(): void {
  if (page !== 'advanced' && yamlView) {
    // 離開進階頁也先存游標：下次回來重掛編輯器時能回到原位置。
    snapshotYamlSelection();
    yamlView.destroy();
    yamlView = null;
  }
  const language = resolveLanguage(settings.language);
  document.documentElement.lang = language;
  document.title = language === 'en' ? 'Liuyun · Settings' : translateText('流雲輸入法 · 設定', language);
  const languageSwitch = document.querySelector<HTMLElement>('#language');
  if (languageSwitch) {
    const languageLabel = translateText('介面語言', language);
    languageSwitch.setAttribute('aria-label', languageLabel);
    languageSwitch.title = languageLabel;
    languageSwitch.querySelectorAll<HTMLButtonElement>('[data-setting="language"]').forEach((button) => {
      const active = button.dataset.settingValue === settings.language;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    const autoButton = languageSwitch.querySelector<HTMLButtonElement>('[data-setting-value="auto"]');
    if (autoButton) {
      autoButton.textContent = translateText('自動', language);
      autoButton.lang = language;
    }
  }
  const meta = PAGES[page];
  const title = document.querySelector<HTMLElement>('#page-title');
  const eyebrow = document.querySelector<HTMLElement>('#page-eyebrow');
  const subtitle = document.querySelector<HTMLElement>('#page-subtitle');
  if (title) title.textContent = meta.title;
  if (eyebrow) eyebrow.textContent = meta.eyebrow;
  if (subtitle) subtitle.textContent = meta.subtitle;
  document.querySelectorAll<HTMLElement>('.nav-item').forEach((item) => {
    item.classList.toggle('is-active', item.dataset.page === page);
    item.setAttribute('aria-current', item.dataset.page === page ? 'page' : 'false');
  });

  syncPageActions();
  if (page === 'general') renderGeneral();
  else if (page === 'schemas') renderSchemas();
  else if (page === 'appearance') renderAppearance();
  else if (page === 'sites') renderSites();
  else if (page === 'advanced') renderAdvanced();
  else if (page === 'diagnostics') renderDiagnostics();
  else renderAbout();
  translateDom(document.body, language);
  // 頁面剛 insert 的節點（例如一般頁的方案清單）可能在同一個 task 之後才被
  // 觀察到；microtask 先補一次，讓第一次掃描就不會留下中文。
  queueMicrotask(() => translateDom(document.body, language));
  // 進階頁的 YAML 工具列與狀態是非同步掛上的，補一次晚到的翻譯。
  // 只保留最後一次：連續 render（例如同步回寫設定）會疊出多個計時器，
  // 到期後重複掃整棵 DOM。
  window.clearTimeout(translateTimer);
  translateTimer = window.setTimeout(() => translateDom(document.body, language), 120);
}

function pageSizeStepper(): string {
  return `<div class="stepper" role="group" aria-label="每頁候選字數">
    <button type="button" data-page-step="-1" data-setting="pageSize" aria-label="減少">−</button>
    <output id="page-size-value">${settings.pageSize}</output>
    <button type="button" data-page-step="1" data-setting="pageSize" aria-label="增加">+</button>
  </div>`;
}

function layoutSegmented(): string {
  return `<div class="segmented" role="group" aria-label="候選排列">
    <button type="button" data-layout-value="horizontal" data-setting="candidateLayout" data-setting-value="horizontal" aria-pressed="${settings.candidateLayout === 'horizontal'}" class="${settings.candidateLayout === 'horizontal' ? 'is-active' : ''}">橫向</button>
    <button type="button" data-layout-value="vertical" data-setting="candidateLayout" data-setting-value="vertical" aria-pressed="${settings.candidateLayout === 'vertical'}" class="${settings.candidateLayout === 'vertical' ? 'is-active' : ''}">直向</button>
  </div>`;
}

function pageKeysSegmented(): string {
  const options: [string, string][] = [
    ['pageupdown', 'PageUp / Down'],
    ['minus_equal', '− / ='],
    ['comma_period', ', / .'],
    ['left_right', '← / →'],
  ];
  return `<div class="segmented is-wrap" role="group" aria-label="候選翻頁鍵">
    ${options
      .map(
        ([value, label]) =>
          `<button type="button" data-page-keys="${value}" data-setting="pageKeys" data-setting-value="${value}" aria-pressed="${settings.pageKeys === value}" class="${settings.pageKeys === value ? 'is-active' : ''}">${label}</button>`,
      )
      .join('')}
  </div>`;
}

function menuHotkeySegmented(): string {
  const options: [string, string][] = [
    ['both', '兩者'],
    ['ctrl-backquote', 'Ctrl + `'],
    ['f4', 'F4'],
    ['off', '關閉'],
  ];
  return `<div class="segmented is-wrap" role="group" aria-label="方案選單快捷鍵">
    ${options
      .map(
        ([value, label]) =>
          `<button type="button" data-menu-hotkey="${value}" data-setting="menuHotkey" data-setting-value="${value}" aria-pressed="${settings.menuHotkey === value}" class="${settings.menuHotkey === value ? 'is-active' : ''}">${label}</button>`,
      )
      .join('')}
  </div>`;
}

function syncChoice(attr: string, active: string): void {
  document.querySelectorAll<HTMLButtonElement>(`[${attr}]`).forEach((button) => {
    const on = button.getAttribute(attr) === active;
    button.classList.toggle('is-active', on);
    button.setAttribute('aria-pressed', String(on));
  });
}

function optionButton(
  attr: string,
  value: string,
  active: boolean,
  label: string,
  supported: boolean,
  dataSettingAttrs: string,
): string {
  const state = active ? 'is-active' : '';
  const disabled = supported ? '' : ' disabled aria-disabled="true" title="此方案未宣告這個選項"';
  // dataSettingAttrs 由呼叫端帶入完整的 data-setting／data-setting-value 字串，
  // 讓覆蓋守門測試（tests/unit/options-controls.test.mjs）能直接掃到 key。
  return `<button type="button" ${attr}="${value}" ${dataSettingAttrs} aria-pressed="${active}" class="${state}${supported ? '' : ' is-unsupported'}"${disabled}>${label}</button>`;
}

const HANZI_FORM_OPTIONS: Array<{ value: HanziForms; label: string; hint: string }> = [
  { value: 'trad', label: '傳統', hint: '保留原字形（simplification 關閉）' },
  { value: 'tw', label: '臺灣', hint: 'OpenCC t2tw：臺灣字形' },
  { value: 'hk', label: '香港', hint: 'OpenCC t2hk：香港字形' },
  { value: 'simp', label: '簡體', hint: 'OpenCC t2s：簡化字' },
];

function scriptSegmented(): string {
  const supported = supportsRimeOption(settings.schema, 'simplification');
  return `<div class="segmented" role="group" aria-label="字形">
    ${HANZI_FORM_OPTIONS.map((item) =>
      optionButton(
        'data-hanzi',
        item.value,
        settings.hanziforms === item.value,
        item.label,
        supported,
        `data-setting="hanziforms" data-setting-value="${item.value}"`,
      ),
    ).join('')}
  </div>`;
}

/** 字形切換：simplification 是即時選項，但字形要寫進 custom YAML，需部署。 */
async function setHanziForm(value: HanziForms): Promise<void> {
  if (!supportsRimeOption(settings.schema, 'simplification')) return;
  settings = await updateSettings({
    hanziforms: value,
    options: { ...settings.options, simplification: value !== 'trad' },
  });
  syncOptionSegments();
  if (settings.enabled) {
    await callEngine('setOption', { option: 'simplification', value: value !== 'trad' }).catch(() => undefined);
  }
  markNativeDirty();
  if (nativeDirty) toast('字形已切換；按「套用並部署」才會寫入 Rime 設定');
}

function punctuationSegmented(): string {
  const ascii = Boolean(settings.options.ascii_punct);
  const supported = supportsRimeOption(settings.schema, 'ascii_punct');
  return `<div class="segmented" role="group" aria-label="標點">
    ${optionButton('data-punct-value', 'chinese', !ascii, '中文標點', supported, 'data-setting="options.ascii_punct" data-setting-value="false"')}
    ${optionButton('data-punct-value', 'ascii', ascii, '英文標點', supported, 'data-setting="options.ascii_punct" data-setting-value="true"')}
  </div>`;
}

function widthSegmented(): string {
  const full = Boolean(settings.options.full_shape);
  const supported = supportsRimeOption(settings.schema, 'full_shape');
  return `<div class="segmented" role="group" aria-label="字寬">
    ${optionButton('data-width-value', 'half', !full, '半角', supported, 'data-setting="options.full_shape" data-setting-value="false"')}
    ${optionButton('data-width-value', 'full', full, '全角', supported, 'data-setting="options.full_shape" data-setting-value="true"')}
  </div>`;
}

function syncOptionSegments(): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-hanzi]')) {
    const active = button.dataset.hanzi === settings.hanziforms;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-punct-value]')) {
    const active = (button.dataset.punctValue === 'ascii') === settings.options.ascii_punct;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  }
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-width-value]')) {
    const active = (button.dataset.widthValue === 'full') === settings.options.full_shape;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  }
}

async function setRuntimeOption(name: RimeRuntimeOption, value: boolean): Promise<void> {
  if (!supportsRimeOption(settings.schema, name)) return;
  settings = await updateSettings({ options: { ...settings.options, [name]: value } });
  syncOptionSegments();
  if (settings.enabled) {
    await callEngine('setOption', { option: name, value }).catch((error) => toast(String(error), 'error'));
  }
}

function onboardingCard(): string {
  if (settings.onboarded) return '';
  return `<div class="card">
    <div class="card-head">
      <div>
        <h2>第一次用？</h2>
        <p>用引導頁一步一步設定：選輸入法、介面風格，再切換系統輸入法。</p>
      </div>
      <div class="card-actions">
        <a class="btn small" href="/welcome.html" target="_blank" rel="noopener">開始引導</a>
        <button class="btn small ghost" type="button" id="onboard-skip">先跳過</button>
      </div>
    </div>
  </div>`;
}

function wireOnboarding(): void {
  document.querySelector<HTMLButtonElement>('#onboard-skip')?.addEventListener('click', () => {
    void updateSettings({ onboarded: true }).then(() => renderGeneral());
  });
}

function nativeSettingsCard(): string {
  return `
    <div class="card">
      <div class="card-head">
        <h2>Rime 原生設定</h2>
        <p>表單與 YAML 兩邊都能改：這裡按「套用」寫進檔案；在上方 YAML 改則以檔案為準回寫表單。部署前會自動快照。</p>
      </div>
      <div class="setting-row">
        <div class="setting-copy">
          <label for="digit-separator-ascii">數字後標點直出</label>
          <p>數字後的「, . ;」直接輸出半角符號。</p>
        </div>
        <label class="switch"><input type="checkbox" id="digit-separator-ascii" data-setting="digitSeparatorAscii" ${settings.digitSeparatorAscii ? 'checked' : ''} aria-label="數字後標點直出" /><span></span></label>
      </div>
      <div class="setting-row">
        <div class="setting-copy">
          <label for="spelling-hints">候選詞拼音提示</label>
          <p>只控制候選後的拼音提示，不是關閉逐鍵提示；逐鍵提示要另寫 <code>translator/enable_completion</code>。</p>
        </div>
        <label class="switch"><input type="checkbox" id="spelling-hints" data-setting="showSpellingHints" ${settings.showSpellingHints ? 'checked' : ''} aria-label="候選詞拼音提示" /><span></span></label>
      </div>
      <div class="setting-row">
        <div class="setting-copy">
          <label for="hk-opencc">香港字形檔案（下載用）</label>
          <p>瀏覽器部署固定使用內建的 <code>t2hkf.json</code>；下載 custom YAML 給桌面版時，可改成部分桌面才有的 <code>t2hk.json</code>。</p>
        </div>
        <div class="setting-control">
          <select class="setting-select" id="hk-opencc" data-setting="hkOpencc" aria-label="香港字形 OpenCC 檔名">
            <option value="t2hkf" ${settings.hkOpencc === 't2hkf' ? 'selected' : ''}>t2hkf（瀏覽器內建）</option>
            <option value="t2hk" ${settings.hkOpencc === 't2hk' ? 'selected' : ''}>t2hk（部分桌面）</option>
          </select>
        </div>
      </div>
      <div class="card-pad">
        <details class="managed-keys">
          <summary>會寫入哪些 key？</summary>
          <ul>
            <li><code>default.custom.yaml</code>：<code>schema_list</code>（已啟用方案）、<code>menu/page_size</code>、<code>punctuator/digit_separators</code>／<code>digit_separator_action</code></li>
            <li><code>&lt;schema&gt;.custom.yaml</code>：<code>translator/spelling_hints</code>、<code>translator/always_show_comments</code>、<code>simplifier/opencc_config</code>、<code>switches/@N/reset</code>（字形）、<code>custom_phrase/*</code>（有短語時）</li>
          </ul>
          <p>這些 key 也可以在上方 YAML 直接改；存 YAML 時以你的檔案為準，沒寫的 key 才由表單補上。</p>
        </details>
      </div>
      <div class="deploy-bar">
        <span class="badge warn" id="native-dirty" ${nativeDirty ? '' : 'hidden'}>有未套用的變更</span>
        <p class="action-note deploy-status" id="deploy-status" role="status" aria-live="polite"></p>
        <div class="deploy-actions">
          <button class="btn small ghost" type="button" id="restore-deploy" ${deploySnapshot ? '' : 'hidden'}>復原上次部署</button>
          <button class="btn small primary" type="button" id="apply-native">套用並部署</button>
        </div>
      </div>
    </div>

  `;
}

function renderGeneral(): void {
  const content = el<HTMLDivElement>('#content');
  content.innerHTML = `<section class="page-section">
    ${onboardingCard()}
    <div class="card" id="sec-engine">
      <div class="card-head">
        <div>
          <h2 class="card-head-title">啟用流雲</h2>
          <p>總開關；關閉時所有按鍵交還網站，所有網站都先用回你原本的輸入法。工具列圖示或 Ctrl+Shift+Space 也可切換。<button class="link-button" type="button" id="open-shortcuts">自訂啟用快捷鍵</button></p>
        </div>
        <label class="switch"><input type="checkbox" id="enabled" data-setting="enabled" ${settings.enabled ? 'checked' : ''} aria-label="啟用流雲" /><span></span></label>
      </div>
    </div>

    ${generalSchemeCardHtml()}

    <div class="card" id="sec-behavior">
      <div class="card-head">
        <h2>輸入選項</h2>
        <p>只影響這個擴充的引擎；臺灣／香港字形與 YAML 需按「套用並部署」。</p>
      </div>
      <div class="setting-row">
        <div class="setting-copy">
          <label>字形對應</label>
          <p>Rime 原生的 simplifier／OpenCC；預設「傳統」＝不轉換。</p>
        </div>
        <div class="setting-control">${scriptSegmented()}</div>
      </div>
      <div class="setting-row">
        <div class="setting-copy">
          <label>標點</label>
        </div>
        <div class="setting-control">${punctuationSegmented()}</div>
      </div>
      <div class="setting-row">
        <div class="setting-copy">
          <label>字寬</label>
        </div>
        <div class="setting-control">${widthSegmented()}</div>
      </div>
      <div class="setting-row">
        <div class="setting-copy">
          <label for="default-ascii">預設英文</label>
          <p>每次載入頁面先以英文模式開始；仍可用 Shift 切回中文。</p>
        </div>
        <label class="switch"><input type="checkbox" id="default-ascii" data-setting="defaultAsciiMode" ${settings.defaultAsciiMode ? 'checked' : ''} aria-label="預設英文" /><span></span></label>
      </div>
      ${
        supportsRimeOption(settings.schema, 'emoji_suggestion')
          ? `<div class="setting-row">
        <div class="setting-copy">
          <label for="emoji-suggestion">表情建議</label>
          <p>打關鍵詞時在候選窗提供 emoji。</p>
        </div>
        <label class="switch"><input type="checkbox" id="emoji-suggestion" data-setting="options.emoji_suggestion" ${settings.options.emoji_suggestion ? 'checked' : ''} aria-label="表情建議" /><span></span></label>
      </div>`
          : ''
      }
      ${
        supportsRimeOption(settings.schema, 'extended_charset')
          ? `<div class="setting-row">
        <div class="setting-copy">
          <label>擴展字集</label>
          <p>允許目前方案以外的罕用字。</p>
        </div>
        <label class="switch"><input type="checkbox" id="extended-charset" data-setting="options.extended_charset" ${settings.options.extended_charset ? 'checked' : ''} aria-label="擴展字集" /><span></span></label>
      </div>`
          : ''
      }
      <div class="setting-row">
        <div class="setting-copy">
          <label>每頁候選字數</label>
        </div>
        <div class="setting-control">${pageSizeStepper()}</div>
      </div>
      <div class="setting-row">
        <div class="setting-copy">
          <label>擴充快速選單快捷鍵</label>
          <p>在網頁按快捷鍵開啟本擴充的快速選單；不是 Rime 的 <code>switcher/hotkeys</code>，不會寫入設定檔。選單內的繁簡、標點、全半角是全域設定。</p>
        </div>
        <div class="setting-control">${menuHotkeySegmented()}</div>
      </div>
      <div class="setting-row">
        <div class="setting-copy">
          <label>候選翻頁鍵</label>
        </div>
        <div class="setting-control">${pageKeysSegmented()}</div>
      </div>
      <div class="setting-row">
        <div class="setting-copy">
          <label>重設學習詞典</label>
          <p>清除學習統計；短語與 YAML 保留。</p>
        </div>
        <div class="setting-control"><button class="btn small" type="button" id="reset-learning">重設</button></div>
      </div>
      <div class="deploy-bar">
        <span class="badge warn" id="native-dirty" hidden>有未套用的變更</span>
        <p class="action-note deploy-status" id="deploy-status" role="status" aria-live="polite">按「套用設定」寫入 custom YAML；需要重編字典時才會花 10–30 秒。</p>
        <div class="deploy-actions">
          <button class="btn small ghost" type="button" id="restore-deploy" ${deploySnapshot ? '' : 'hidden'}>復原上次部署</button>
          <button class="btn small primary" type="button" id="apply-native">套用並部署</button>
        </div>
      </div>
    </div>

  </section>`;

  document.querySelector<HTMLInputElement>('#enabled')?.addEventListener('change', async (event) => {
    const input = event.currentTarget as HTMLInputElement;
    const checked = input.checked;
    if (
      !checked &&
      !await askConfirm(
        '關閉流雲後，所有網站都會先用回你原本的輸入法；正在組的字會消失。要關閉嗎？',
        'Turning Liuyun off makes every site fall back to your original input method; characters being composed will be lost. Turn it off?',
      )
    ) {
      input.checked = true;
      return;
    }
    void queueSettings({ enabled: checked }).then(() => render());
  });
  document.querySelector<HTMLButtonElement>('#open-shortcuts')?.addEventListener('click', () => {
    void browser.tabs.create({ url: 'chrome://extensions/shortcuts' }).catch(() => {
      toast('請在網址列開 chrome://extensions/shortcuts 自訂快捷鍵', 'error');
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-hanzi]').forEach((button) => {
    button.addEventListener('click', () => {
      const value = button.dataset.hanzi;
      if (value) void setHanziForm(value as HanziForms);
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-punct-value]').forEach((button) => {
    button.addEventListener('click', () => {
      const ascii = button.dataset.punctValue === 'ascii';
      void setRuntimeOption('ascii_punct', ascii).then(() => renderGeneral());
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-width-value]').forEach((button) => {
    button.addEventListener('click', () => {
      const full = button.dataset.widthValue === 'full';
      void setRuntimeOption('full_shape', full).then(() => renderGeneral());
    });
  });
  document.querySelector<HTMLInputElement>('#default-ascii')?.addEventListener('change', (event) => {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    void queueSettings({ defaultAsciiMode: checked }).then(() => {
      markNativeDirty();
      renderGeneral();
    });
  });
  document.querySelector<HTMLInputElement>('#emoji-suggestion')?.addEventListener('change', (event) => {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    void setRuntimeOption('emoji_suggestion', checked).then(() => renderGeneral());
  });
  document.querySelector<HTMLInputElement>('#extended-charset')?.addEventListener('change', (event) => {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    void setRuntimeOption('extended_charset', checked).then(() => renderGeneral());
  });
  document.querySelectorAll<HTMLButtonElement>('[data-page-step]').forEach((button) => {
    button.addEventListener('click', () => {
      const step = Number(button.dataset.pageStep);
      const next = Math.max(1, Math.min(10, settings.pageSize + step));
      if (next === settings.pageSize) return;
      const output = document.querySelector<HTMLOutputElement>('#page-size-value');
      if (output) output.textContent = String(next);
      void queueSettings({ pageSize: next });
      void callEngine('setPageSize', { size: next }).catch(() => undefined);
      // page_size 是部署時寫進 default.custom.yaml 的；未部署前檔案仍是舊值。
      markNativeDirty();
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-menu-hotkey]').forEach((button) => {
    button.addEventListener('click', () => {
      const value = button.dataset.menuHotkey as RimeSettings['menuHotkey'];
      if (!value || value === settings.menuHotkey) return;
      syncChoice('data-menu-hotkey', value);
      void queueSettings({ menuHotkey: value });
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-page-keys]').forEach((button) => {
    button.addEventListener('click', () => {
      const value = button.dataset.pageKeys as RimeSettings['pageKeys'];
      if (!value || value === settings.pageKeys) return;
      syncChoice('data-page-keys', value);
      void queueSettings({ pageKeys: value });
    });
  });
  document.querySelector<HTMLInputElement>('#digit-separator-ascii')?.addEventListener('change', (event) => {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    void queueSettings({ digitSeparatorAscii: checked });
    markNativeDirty();
  });
  document.querySelector<HTMLInputElement>('#spelling-hints')?.addEventListener('change', (event) => {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    void queueSettings({ showSpellingHints: checked });
    markNativeDirty();
  });
  document.querySelector<HTMLButtonElement>('#apply-native')?.addEventListener('click', () => void applyNativeSettings());
  document.querySelector<HTMLButtonElement>('#restore-deploy')?.addEventListener('click', () => void restoreDeploySnapshot());
  if (deploySnapshot) setDeployStatus(`可用「復原上次部署」回到 ${new Date(deploySnapshot.at).toLocaleString()} 的設定。`);
  document.querySelector<HTMLButtonElement>('#reset-learning')?.addEventListener('click', () => {
    void clearUserDictionary();
  });
  document.querySelectorAll<HTMLElement>('[data-general-schema]').forEach((button) => {
    button.addEventListener('click', () => {
      const id = button.dataset.generalSchema;
      if (id) void useSchema(id);
    });
  });

  updateNativeDirtyBadge();
  wireOnboarding();
  // renderGeneral 也會被 async 操作直接呼叫，不一定經過 render()；補一次，
  // 避免非同步重繪把英文介面換回中文。
  translateDom(content, resolveLanguage(settings.language));
};

const FS_ROOTS = ['/rime', '/usr/share/rime-data', '/usr/share/opencc'];
const THEME_TREE_PATH = 'theme.yaml';

function isSharedConfig(name: string): boolean {
  return name.startsWith('/usr/share/');
}

/**
 * 共享檔在 /rime 的覆蓋路徑；和 worker 的 fsPersist 規則一致。
 * 使用者目錄的同名檔案在 Rime 裡會蓋過共享檔，所以「編輯內建檔」= 先複製到這裡。
 */
function sharedOverridePath(path: string): string {
  if (path.startsWith('/usr/share/rime-data/build/')) {
    return `/rime/${path.slice('/usr/share/rime-data/build/'.length)}`;
  }
  if (path.startsWith('/usr/share/rime-data/')) {
    return `/rime/${path.slice('/usr/share/rime-data/'.length)}`;
  }
  if (path.startsWith('/usr/share/opencc/')) {
    return `/rime/opencc/${path.slice('/usr/share/opencc/'.length)}`;
  }
  return '';
}

/** Tree key for the current editor file. /rime files use relative names in activeConfig. */
function activeTreePath(): string {
  if (isThemeConfig(activeConfig)) return THEME_TREE_PATH;
  if (isSharedConfig(activeConfig)) return activeConfig;
  return `/rime/${activeConfig}`;
}

/**
 * 「還原」一個 /rime 覆蓋檔後，原本的內建檔在哪裡？找不到就代表這不是覆蓋，
 * 而是使用者自己新增的檔案。
 */
function sharedSourceOf(relative: string): string {
  const candidates = relative.startsWith('opencc/')
    ? [`/usr/share/opencc/${relative.slice('opencc/'.length)}`]
    : [`/usr/share/rime-data/${relative}`, `/usr/share/rime-data/build/${relative}`];
  return candidates.find((path) => fsEntries.some((entry) => entry.path === path)) ?? '';
}

function fsSort(nodes: FsNode[]): void {
  nodes.sort((a, b) => {
    if (a.dir !== b.dir) return a.dir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true });
  });
  for (const node of nodes) if (node.children.length) fsSort(node.children);
}

function fsBuildRoot(root: string, entries: FsEntry[]): FsNode {
  const top: FsNode = {
    name: root,
    path: root,
    dir: true,
    size: 0,
    writable: false,
    text: false,
    children: [],
    exists: true,
  };
  const nodes = new Map<string, FsNode>([[root, top]]);
  for (const entry of entries) {
    if (entry.path === root || !entry.path.startsWith(`${root}/`)) continue;
    const parts = entry.path.slice(root.length + 1).split('/').filter(Boolean);
    let parent = top;
    let parentPath = root;
    for (let index = 0; index < parts.length; index += 1) {
      const name = parts[index] ?? '';
      if (!name) continue;
      const path = `${parentPath}/${name}`;
      const last = index === parts.length - 1;
      let node = nodes.get(path);
      if (!node) {
        node = {
          name,
          path,
          dir: last ? entry.dir : true,
          size: last ? entry.size : 0,
          writable: last ? entry.writable : false,
          text: last ? entry.text : false,
          children: [],
          exists: last ? entry.exists !== false : true,
        };
        nodes.set(path, node);
        parent.children.push(node);
      } else if (last) {
        node.dir = entry.dir;
        node.size = entry.size;
        node.writable = entry.writable;
        node.text = entry.text;
        node.exists = entry.exists !== false;
      }
      parent = node;
      parentPath = path;
    }
  }
  fsSort(top.children);
  return top;
}

function fsRenderNodes(nodes: FsNode[], depth: number): string {
  const selected = activeTreePath();
  return nodes.map((node) => {
    if (node.dir) {
      const body = node.children.length
        ? `<div class="fs-children">${fsRenderNodes(node.children, depth + 1)}</div>`
        : '<div class="fs-empty">（空）</div>';
      return `<details class="fs-dir" ${depth === 0 ? 'open' : ''}>
        <summary><span class="fs-dir-name">${escapeHtml(node.name)}</span></summary>${body}
      </details>`;
    }
    const active = node.path === selected ? ' is-active' : '';
    const missing = node.exists === false ? ' is-missing' : '';
    const note = node.note
      ? `<span class="fs-note">${escapeHtml(node.note)}</span>`
      : node.writable
        ? ''
        : node.text
          ? '<span class="fs-note">內建</span>'
          : '<span class="fs-lock">唯讀</span>';
    return `<button type="button" class="fs-file${active}${missing}" data-fs-path="${escapeHtml(node.path)}" title="${escapeHtml(node.path)}">
      <span class="fs-name">${escapeHtml(node.name)}</span>
      <span class="fs-size">${node.exists === false ? '＋' : formatBytes(node.size)}</span>
      ${note}
    </button>`;
  }).join('');
}

function fsCreatableNames(): string[] {
  const names = new Set<string>(['default.custom.yaml']);
  if (settings.schema && isSchemaInstalled(settings.schema)) names.add(`${settings.schema}.custom.yaml`);
  for (const id of settings.enabledSchemas) {
    if (isSchemaInstalled(id)) names.add(`${id}.custom.yaml`);
  }
  for (const record of customSchemas) names.add(`${record.id}.custom.yaml`);
  const existing = new Set(fsEntries.map((entry) => entry.path));
  return [...names]
    .filter((name) => !existing.has(`/rime/${name}`))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

function renderFsTree(): void {
  const host = document.querySelector<HTMLElement>('#fs-tree');
  if (!host) return;
  const themeText = isThemeConfig(activeConfig) && editorContent
    ? editorContent
    : candidateThemeToBrowserYaml(settings.candidateTheme);
  const theme: FsNode = {
    name: 'theme.yaml',
    path: THEME_TREE_PATH,
    dir: false,
    size: new TextEncoder().encode(themeText).length,
    writable: true,
    text: true,
    children: [],
    exists: true,
    note: '瀏覽器',
  };
  const roots = FS_ROOTS.map((root) => fsBuildRoot(root, fsEntries));
  const creatable = fsCreatableNames().map((name): FsNode => ({
    name,
    path: `/rime/${name}`,
    dir: false,
    size: 0,
    writable: true,
    text: true,
    children: [],
    exists: false,
  }));
  const creatableHtml = creatable.length
    ? `<details class="fs-dir fs-creatable"><summary>可建立 <span class="fs-count">${creatable.length}</span></summary><div class="fs-children">${fsRenderNodes(creatable, 1)}</div></details>`
    : '';
  host.innerHTML = fsRenderNodes([theme, ...roots], 0) + creatableHtml;
}

function updateTreeSelection(): void {
  const selected = activeTreePath();
  document.querySelectorAll<HTMLElement>('#fs-tree [data-fs-path]').forEach((button) => {
    button.classList.toggle('is-active', button.dataset.fsPath === selected);
  });
}

async function loadFsTree(): Promise<void> {
  if (fsLoading) return;
  fsLoading = true;
  const tree = document.querySelector<HTMLElement>('#fs-tree');
  if (tree && !fsEntries.length) tree.innerHTML = '<p class="empty-note">正在讀取檔案…</p>';
  try {
    const lists = await Promise.all(FS_ROOTS.map((path) => (
      callEngine<FsEntry[]>('fsList', { path }).catch(() => [])
    )));
    // The tree is the real filesystem; do not synthesize "not created"
    // custom YAML placeholders here. Use the editor's「新增」button instead.
    fsEntries = lists.flat();
    renderFsTree();
  } catch (error) {
    if (tree) tree.innerHTML = `<p class="empty-note">讀取檔案失敗：${escapeHtml(String(error))}</p>`;
  } finally {
    fsLoading = false;
  }
}

function selectTreeFile(path: string): void {
  if (!path) return;
  if (path === THEME_TREE_PATH) {
    void loadConfigFile(THEME_CONFIG);
    return;
  }
  if (path.startsWith('/rime/')) {
    void loadConfigFile(path.slice('/rime/'.length));
    return;
  }
  if (path.startsWith('/usr/share/')) {
    void loadConfigFile(path);
  }
}

function fsFileTarget(): string {
  if (isThemeConfig(activeConfig) || !activeConfig) return '';
  if (isSharedConfig(activeConfig)) return activeConfig;
  return `/rime/${activeConfig}`;
}

function fsBase64ToBytes(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function fsBytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

async function downloadSharedFile(result: FsRead, name: string): Promise<void> {
  let blob: Blob;
  if (typeof result.text === 'string') {
    blob = new Blob([result.text], { type: 'text/plain;charset=utf-8' });
  } else if (result.base64) {
    const bytes = fsBase64ToBytes(result.base64);
    blob = new Blob([bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer], {
      type: 'application/octet-stream',
    });
  } else {
    return;
  }
  const filename = name.split('/').pop() || 'rime-file';
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function persistActiveFile(): Promise<void> {
  if (!isSharedConfig(activeConfig)) return;
  if (!await askConfirm(`把 ${activeConfig} 複製到 /rime？同名檔案會被覆蓋。`, `Copy ${activeConfig} into /rime? An existing file with the same path is overwritten.`)) return;
  try {
    const result = await callEngine<{ path: string }>('fsPersist', { path: activeConfig });
    await loadFsTree();
    await loadConfigFile(result.path.slice('/rime/'.length));
    toast(`已複製到 ${result.path}；改完按「儲存並部署」才會生效。`);
  } catch (error) {
    toast(`複製失敗：${String(error)}`, 'error');
  }
}

function wireFileTree(): void {
  const tree = document.querySelector<HTMLElement>('#fs-tree');
  tree?.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-fs-path]');
    if (target?.dataset.fsPath) selectTreeFile(target.dataset.fsPath);
  });
  document.querySelector<HTMLButtonElement>('#fs-refresh')?.addEventListener('click', () => void loadFsTree());
  document.querySelector<HTMLButtonElement>('[data-action="persist"]')?.addEventListener('click', () => void persistActiveFile());
  document.querySelector<HTMLButtonElement>('[data-action="replace"]')?.addEventListener('click', () => {
    if (isThemeConfig(activeConfig)) return;
    document.querySelector<HTMLInputElement>('#fs-file-upload')?.click();
  });
  document.querySelector<HTMLInputElement>('#fs-file-upload')?.addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    const target = fsFileTarget();
    if (!file || !target) return;
    void (async () => {
      try {
        const shared = isSharedConfig(activeConfig);
        if (shared && !await askConfirm(
          `「${target}」是共享檔案，取代只在目前 session 生效，重新載入會還原。要繼續嗎？`,
          `“${target}” lives in the shared data; replacing it only lasts for this session and is lost on reload. Continue?`,
        )) return;
        const bytes = new Uint8Array(await file.arrayBuffer());
        await callEngine('fsWrite', { path: target, base64: fsBytesToBase64(bytes) });
        await loadFsTree();
        await loadConfigFile(shared ? target : activeConfig);
        toast(`已寫入 ${target}${shared ? '（本次 session 有效）' : '；重新部署後生效'}`);
      } catch (error) {
        toast(`取代失敗：${String(error)}`, 'error');
      }
    })();
  });
  updateEditorMeta();
  void loadFsTree();
}

function packExample(pack: SchemaPack): string {
  const id = packPrimary(pack)?.id ?? '';
  if (id === 'jyut6ping3') return 'nei';
  if (id.startsWith('bopomofo')) return 'su3';
  if (id === 'array30') return 'ab';
  if (id === 'wubi86' || id === 'wubi98') return 'wq';
  if (/^(cangjie|quick)/.test(id)) return 'ab';
  if (id.startsWith('double_pinyin') || id === 'luna_pinyin') return 'nihao';
  return '';
}

/** 方案卡左上角的 1–2 字母代碼；tag 的中文不進 i18n，避免被翻成整詞。 */
const LIBRARY_MARK_CODES: Record<string, string> = {
  音碼: 'P',
  雙拼: 'D',
  形碼: 'S',
  方言: 'V',
  並擊: 'C',
  古音: 'A',
  音標: 'I',
  自訂: 'U',
};

function libraryMark(tag: string | undefined): string {
  return LIBRARY_MARK_CODES[tag ?? ''] ?? '方';
}

/** 方案包的可搜尋文字（L1＋L2）：標題、別名、id、方案名、tag、授權。 */
function packSearchText(pack: SchemaPack): string {
  const schemas = packSchemas(pack.id);
  return [
    packTitle(pack),
    packName(pack),
    pack.id,
    pack.license,
    ...schemas.map((schema) => schema.label),
    ...schemas.map((schema) => schema.tag ?? ''),
  ]
    .join(' ')
    .toLowerCase();
}

/** 含依賴的下載大小；依賴已安裝就不再重複計算。 */
function packSizeLabel(pack: SchemaPack): string {
  const base = formatBytes(pack.size);
  const extras = (resolvePackInstall(pack.id)?.packs ?? []).filter(
    (entry) => entry.id !== pack.id && !entry.builtin && !installedPacks.has(entry.id),
  );
  if (!extras.length) return base;
  const extraBytes = extras.reduce((sum, entry) => sum + entry.size, 0);
  const uiLanguage = resolveLanguage(settings.language);
  const names = extras
    .map((entry) => translateText(packTitle(entry), uiLanguage))
    .join(uiLanguage === 'en' ? ', ' : '、');
  // 英文用半角括號；原本嘅「（+ …）」全形模板只係中文用。
  return uiLanguage === 'en'
    ? `${base} (+ ${names} ${formatBytes(extraBytes)})`
    : `${base}（+ ${names} ${formatBytes(extraBytes)}）`;
}

interface SchemasUiState {
  focusKey: string | null;
  packId: string | null;
  selectionStart: number | null;
  selectionEnd: number | null;
  details: Set<string>;
  scrollY: number;
}

function schemasFocusKey(node: Element | null): string | null {
  if (!node) return null;
  return node.closest<HTMLElement>('[data-focus-key]')?.dataset.focusKey ?? null;
}

function schemasPackId(node: Element | null): string | null {
  if (!node) return null;
  return node.closest<HTMLElement>('[data-pack-id]')?.dataset.packId ?? null;
}

/**
 * 重繪前記住焦點、details 展開狀態與捲動位置。
 *
 * 只有焦點在 `#content` 內才回傳狀態：切換側欄分頁時焦點在導覽列，
 * 不能把上一頁的捲動位置帶到新頁。
 */
function captureSchemasUiState(): SchemasUiState | null {
  const content = document.querySelector<HTMLElement>('#content');
  const active = document.activeElement;
  if (!content || !active || !content.contains(active)) return null;
  const state: SchemasUiState = {
    focusKey: schemasFocusKey(active),
    packId: schemasPackId(active),
    selectionStart: null,
    selectionEnd: null,
    details: new Set<string>(),
    scrollY: window.scrollY,
  };
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
    state.selectionStart = active.selectionStart;
    state.selectionEnd = active.selectionEnd;
  }
  content.querySelectorAll<HTMLDetailsElement>('details[data-details-key][open]').forEach((node) => {
    const key = node.dataset.detailsKey;
    if (key) state.details.add(key);
  });
  return state;
}

function restoreSchemasUiState(state: SchemasUiState | null): void {
  if (!state) return;
  const content = document.querySelector<HTMLElement>('#content');
  if (!content) return;
  content.querySelectorAll<HTMLDetailsElement>('details[data-details-key]').forEach((node) => {
    const key = node.dataset.detailsKey;
    node.open = Boolean(key && state.details.has(key));
  });
  let target: HTMLElement | null = null;
  if (state.focusKey) {
    target =
      [...content.querySelectorAll<HTMLElement>('[data-focus-key]')].find(
        (node) => node.dataset.focusKey === state.focusKey,
      ) ?? null;
    if (target instanceof HTMLButtonElement && target.disabled) target = null;
  }
  let fellBack = false;
  if (!target && state.packId) {
    // 原本的按鈕可能已變成「目前方案」徽章（或被移除）；退到該卡標題。
    const card =
      [...content.querySelectorAll<HTMLElement>('[data-pack-id]')].find(
        (node) => node.dataset.packId === state.packId,
      ) ?? null;
    const heading = card?.querySelector<HTMLElement>('.scheme-name') ?? null;
    if (heading) {
      heading.tabIndex = -1;
      target = heading;
    } else {
      target = card;
    }
    fellBack = Boolean(target);
  }
  if (!target) {
    const title = document.querySelector<HTMLElement>('#page-title');
    if (title) {
      title.tabIndex = -1;
      target = title;
    }
    fellBack = Boolean(target);
  }
  target?.focus({ preventScroll: true });
  if (target instanceof HTMLInputElement && state.selectionStart !== null) {
    const end = state.selectionEnd ?? state.selectionStart;
    try {
      target.setSelectionRange(state.selectionStart, end);
    } catch {
      // 非文字型 input 沒有 selection；忽略。
    }
  }
  window.scrollTo(0, state.scrollY);
  if (fellBack) announce('方案清單已更新');
}

/** 只切換 hidden，不重建 DOM；搜尋、類型與狀態篩選共用。 */
function applySchemaFilter(announceResults = false): void {
  const content = document.querySelector<HTMLElement>('#content');
  if (!content) return;
  const query = schemaQuery.trim().toLowerCase();
  let shownInstalled = 0;
  let shownAvailable = 0;
  content.querySelectorAll<HTMLElement>('.scheme-row[data-pack-id]').forEach((row) => {
    const installed = row.dataset.installed === '1';
    const tag = row.dataset.tag ?? '';
    const matches =
      (schemaStatus === 'all' || (schemaStatus === 'installed' ? installed : !installed)) &&
      (!schemaTag || tag === schemaTag) &&
      (!query || (row.dataset.search ?? '').includes(query));
    row.hidden = !matches;
    if (!matches) return;
    if (installed) shownInstalled += 1;
    else shownAvailable += 1;
  });
  const shown = shownInstalled + shownAvailable;
  const installedCount = content.querySelector<HTMLElement>('[data-count-installed]');
  if (installedCount) installedCount.textContent = String(shownInstalled);
  const availableCount = content.querySelector<HTMLElement>('[data-count-available]');
  if (availableCount) availableCount.textContent = String(shownAvailable);
  const filtered = Boolean(query || schemaTag || schemaStatus !== 'all');
  const message = shown
    ? `顯示 ${shown} 個方案`
    : query
      ? `找不到符合「${schemaQuery.trim()}」的方案包`
      : '找不到符合篩選條件的方案包';
  const result = content.querySelector<HTMLElement>('[data-result-count]');
  if (result) result.textContent = message;
  const empty = content.querySelector<HTMLElement>('[data-scheme-empty]');
  if (empty) {
    empty.hidden = shown > 0 || !filtered;
    const emptyMessage = empty.querySelector<HTMLElement>('[data-empty-message]');
    if (emptyMessage) emptyMessage.textContent = message;
  }
  if (announceResults) announce(message);
}

type SchemeStatusFilter = 'all' | 'installed' | 'available';

interface SchemeRowScheme {
  id: string;
  label: string;
  primary: boolean;
}

interface SchemeRowModel {
  id: string;
  kind: 'pack' | 'custom';
  title: string;
  tag: string;
  builtin: boolean;
  installed: boolean;
  dependencyOnly: boolean;
  dependencyOf: string[];
  current: boolean;
  quick: boolean;
  installing: boolean;
  update: string;
  sizeLabel: string;
  schemeCount: number;
  license: string;
  deps: { name: string; size: string }[];
  schemes: SchemeRowScheme[];
  searchText: string;
  warnings: string[];
  version: string;
  custom?: CustomSchemeRecord;
}

let schemaStatus: SchemeStatusFilter = 'all';
let schemeRowsCache: SchemeRowModel[] = [];
let schemeEventsBound = false;
let schemeMenu: { node: HTMLElement; anchor: HTMLElement; cleanup: () => void } | null = null;

function schemeRowPrimaryId(row: SchemeRowModel): string {
  return row.schemes.find((scheme) => scheme.primary)?.id ?? row.schemes[0]?.id ?? row.id;
}

/** 哪些已安裝的 pack 依賴這個 pack（決定「依賴」狀態與移除警告）。 */
function schemeDependencyMap(installedPacksList: SchemaPack[]): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const pack of installedPacksList) {
    const quick = pack.schemaIds.some((id) => settings.enabledSchemas.includes(id));
    if (!quick) continue;
    for (const dependencyId of schemaPack(pack.id)?.dependencies ?? []) {
      if (dependencyId === pack.id) continue;
      const list = map.get(dependencyId) ?? [];
      const title = packTitle(pack);
      if (!list.includes(title)) list.push(title);
      map.set(dependencyId, list);
    }
  }
  return map;
}

function buildSchemeRow(pack: SchemaPack, dependencyOf: Map<string, string[]>): SchemeRowModel {
  const installedIds = installedPacks.get(pack.id);
  const installed = Boolean(pack.builtin) || installedPacks.has(pack.id);
  const schemes = packSchemas(pack.id)
    .filter((schema) => pack.builtin || !installedIds || installedIds.has(schema.id))
    .map((schema) => ({ id: schema.id, label: schema.label, primary: schema.kind === 'primary' }));
  const effectiveSchemes = schemes.length
    ? schemes
    : packSchemas(pack.id).map((schema) => ({
        id: schema.id,
        label: schema.label,
        primary: schema.kind === 'primary',
      }));
  const primary = packPrimary(pack);
  const current =
    pack.schemaIds.includes(settings.schema) || effectiveSchemes.some((scheme) => scheme.id === settings.schema);
  const quick = effectiveSchemes.some((scheme) => settings.enabledSchemas.includes(scheme.id));
  const deps = (resolvePackInstall(pack.id)?.packs ?? [])
    .filter((entry) => entry.id !== pack.id && !entry.builtin && !installedPacks.has(entry.id))
    .map((entry) => ({ name: packTitle(entry), size: formatBytes(entry.size) }));
  return {
    id: pack.id,
    kind: 'pack',
    title: packTitle(pack),
    tag: primary?.tag ?? '其他',
    builtin: Boolean(pack.builtin),
    installed,
    dependencyOnly: installed && !quick && dependencyOf.has(pack.id),
    dependencyOf: dependencyOf.get(pack.id) ?? [],
    current,
    quick,
    installing: installingPackId === pack.id,
    update: packUpdates.get(pack.id) ?? '',
    sizeLabel: packSizeLabel(pack),
    schemeCount: effectiveSchemes.length,
    license: pack.license,
    deps,
    schemes: effectiveSchemes,
    searchText: [packSearchText(pack), ...deps.map((dep) => dep.name)].join(' ').toLowerCase(),
    warnings: primary?.warnings ?? [],
    version: pack.version,
  };
}

function buildCustomSchemeRow(record: CustomSchemeRecord): SchemeRowModel {
  const title = record.name || record.id;
  return {
    id: record.id,
    kind: 'custom',
    title,
    tag: '自訂',
    builtin: false,
    installed: true,
    dependencyOnly: false,
    dependencyOf: [],
    current: record.id === settings.schema,
    quick: settings.enabledSchemas.includes(record.id),
    installing: false,
    update: '',
    sizeLabel: record.kind === 'cin' ? 'CIN' : 'Plum／GitHub',
    schemeCount: 1,
    license: '',
    deps: [],
    schemes: [{ id: record.id, label: title, primary: true }],
    searchText: `${record.id} ${record.name} 自訂 ${record.kind === 'cin' ? 'cin 碼表' : 'plum github'}`.toLowerCase(),
    warnings: [],
    version: '',
    custom: record,
  };
}

function sortedInstalledRows(rows: SchemeRowModel[]): SchemeRowModel[] {
  return [...rows].sort((a, b) => {
    if (a.current !== b.current) return a.current ? -1 : 1;
    if (a.dependencyOnly !== b.dependencyOnly) return a.dependencyOnly ? 1 : -1;
    if (a.kind !== b.kind) return a.kind === 'pack' ? -1 : 1;
    if (a.kind === 'pack') {
      return SCHEMA_PACKS.findIndex((pack) => pack.id === a.id) - SCHEMA_PACKS.findIndex((pack) => pack.id === b.id);
    }
    return a.title.localeCompare(b.title);
  });
}

function buildSchemeRows(): { installed: SchemeRowModel[]; available: SchemeRowModel[] } {
  const installedPacksList = SCHEMA_PACKS.filter((pack) => pack.builtin || installedPacks.has(pack.id));
  const dependencyOf = schemeDependencyMap(installedPacksList);
  const allPacks = SCHEMA_PACKS.map((pack) => buildSchemeRow(pack, dependencyOf));
  const installed = sortedInstalledRows([
    ...allPacks.filter((row) => row.installed),
    ...customSchemas.map(buildCustomSchemeRow),
  ]);
  const available = allPacks.filter((row) => !row.installed);
  return { installed, available };
}

function schemeMetaHtml(row: SchemeRowModel, language: string): string {
  if (row.kind === 'custom') {
    const record = row.custom;
    const flags = [
      record?.kind === 'cin' ? '<span>CIN</span>' : '<span>Plum／GitHub</span>',
      `<code data-no-i18n>${escapeHtml(row.id)}</code>`,
      record?.cin?.sentence ? '<span>連打</span>' : '',
      record?.cin?.frequency ? '<span>字頻</span>' : '',
    ].filter(Boolean);
    return flags.join(' · ');
  }
  const parts: string[] = [];
  if (row.builtin) parts.push('<span>內建</span>');
  parts.push(`<span>${row.schemeCount} 個方案</span>`);
  parts.push(`<span>${escapeHtml(row.sizeLabel)}</span>`);
  parts.push(`<span>${escapeHtml(row.license)}</span>`);
  if (row.update) parts.push(`<span class="is-update"><span>可更新</span> ${escapeHtml(row.update)}</span>`);
  if (row.dependencyOnly && row.dependencyOf.length) {
    const names = `<span lang="zh-Hant">${escapeHtml(row.dependencyOf.join(language === 'en' ? ', ' : '、'))}</span>`;
    parts.push(
      language === 'en'
        ? `<span class="is-dep">required by ${names}</span>`
        : `<span class="is-dep">↳ ${names}的依賴</span>`,
    );
  }
  if (!row.installed && row.deps.length === 0) parts.push('<span>免依賴</span>');
  return parts.join(' · ');
}

/**
 * 方案包內含的每個方案：各自有「加入／移出快速選單」與「使用」。
 *
 * 這是「啟用」與「使用」的分界：
 * - ☆／★ = 這個方案要不要出現在 popup／快速選單（settings.enabledSchemas）；
 * - 點方案名稱 = 設為目前方案（settings.schema）。
 * 同一個 pack 可以只留全拼、句子流其中一個，不會一次被整包綁定。
 */
function schemeRowSchemesHtml(row: SchemeRowModel): string {
  if (!row.installed || row.schemes.length === 0) return '';
  const items = row.schemes.map((scheme) => {
    const name = `<span lang="zh-Hant">${escapeHtml(scheme.label)}</span>`;
    const enabled = settings.enabledSchemas.includes(scheme.id);
    const current = scheme.id === settings.schema;
    const star = `<button type="button" class="scheme-scheme-star" data-action="toggle-schema"
        data-schema-id="${escapeHtml(scheme.id)}" aria-pressed="${enabled}"
        aria-label="${enabled ? tr('移出快速選單') : tr('加入快速選單')}"
        title="${enabled ? tr('移出快速選單') : tr('加入快速選單')}"
        data-focus-key="toggle-schema:${escapeHtml(scheme.id)}">${enabled ? '★' : '☆'}</button>`;
    const action = current
      ? `<span class="scheme-scheme is-current" aria-current="true">${name}<span class="scheme-scheme-tag">${tr('目前')}</span></span>`
      : `<button type="button" class="scheme-scheme" data-action="use-schema" data-schema-id="${escapeHtml(scheme.id)}"
          data-focus-key="use-schema:${escapeHtml(scheme.id)}">${name}</button>`;
    return `<span class="scheme-scheme-item">${star}${action}</span>`;
  });
  return `<div class="scheme-schemes" role="group" aria-label="${tr('方案包內的方案')}">${items.join('')}</div>`;
}

function schemeRowHtml(row: SchemeRowModel, language: string): string {
  const primaryId = schemeRowPrimaryId(row);
  const glyph = language === 'en'
    ? ({ 音碼: 'P', 雙拼: 'D', 形碼: 'S', 方言: 'V', 並擊: 'C', 古音: 'A', 音標: 'I', 自訂: 'U' } as Record<string, string>)[row.tag] ?? '·'
    : row.tag.slice(0, 1);
  // 多方案包由下方的方案列各自切換，不再用一顆固定跳主方案的「切換」。
  const use =
    row.installed && !row.current && row.schemes.length <= 1
      ? `<button type="button" class="btn small" data-action="use" data-use-pack="${escapeHtml(primaryId)}"
           data-pack-id="${escapeHtml(row.id)}" data-focus-key="use:${escapeHtml(row.id)}">切換</button>`
      : '';
  const installing = row.installing;
  const install = !row.installed
    ? installing
      ? `<button type="button" class="btn small scheme-install" data-action="install" data-install-pack="${escapeHtml(row.id)}" disabled
           data-focus-key="install:${escapeHtml(row.id)}">安裝中 ${installPercent}%</button>`
      : `<button type="button" class="btn small scheme-install" data-action="install" data-install-pack="${escapeHtml(row.id)}"
           data-focus-key="install:${escapeHtml(row.id)}" ${installingPackId ? 'disabled' : ''}>安裝</button>`
    : '';
  const state = row.current
    ? '<span class="scheme-state is-current"><i></i>目前</span>'
    : row.dependencyOnly
      ? '<span class="scheme-state is-dep">依賴</span>'
      : row.installed
        ? '<span class="scheme-state">已安裝</span>'
        : '<span class="scheme-state"></span>';
  // 唔好將「⚠」同 warning 放同一個 text node：translateText 用整句對照，
  // 前綴會令英文對照唔命中，first warning 就會跌落中文。
  const warnings = row.warnings.length
    ? `<div class="scheme-warn" lang="zh-Hant"><span aria-hidden="true">⚠</span> ${row.warnings.map(escapeHtml).join('<br />')}</div>`
    : '';
  const progress = installing
    ? `<div class="scheme-progress" data-install-progress role="progressbar" aria-valuemin="0" aria-valuemax="100"
         aria-valuenow="${installPercent}" aria-label="安裝進度"><span data-install-bar style="width:${installPercent}%"></span></div>
       <div class="scheme-progress-row">
         <span class="scheme-progress-note" data-install-note role="status" aria-live="polite">${escapeHtml(installNote)}</span>
         <button type="button" class="btn small ghost" data-action="cancel-install" data-focus-key="cancel-install">取消</button>
       </div>`
    : '';
  return `<div class="scheme-row${row.current ? ' is-current' : ''}" data-pack-id="${escapeHtml(row.id)}"
      data-tag="${escapeHtml(row.tag)}" data-installed="${row.installed ? 1 : 0}"
      data-search="${escapeHtml(row.searchText)}">
    <span class="scheme-tile ${row.installed ? '' : 'is-muted'}" aria-hidden="true" data-no-i18n>${escapeHtml(glyph)}</span>
    <div class="scheme-main">
      <div class="scheme-name" lang="zh-Hant">${escapeHtml(row.title)}</div>
      <div class="scheme-meta">${schemeMetaHtml(row, language)}</div>
      ${warnings}
      ${schemeRowSchemesHtml(row)}
      ${progress}
    </div>
    ${state}
    <div class="scheme-actions">
      ${use}${install}
      <button type="button" class="btn small ghost" data-action="more" data-pack-id="${escapeHtml(row.id)}"
        aria-haspopup="menu" aria-label="更多：${escapeHtml(row.title)}" data-focus-key="more:${escapeHtml(row.id)}">⋯</button>
    </div>
  </div>`;
}

function schemeSectionHtml(
  kind: 'installed' | 'available',
  rows: SchemeRowModel[],
  language: string,
): string {
  const label = kind === 'installed' ? '已安裝' : '可下載';
  const hint =
    kind === 'installed'
      ? language === 'en'
        ? `<span>Current</span>: <span lang="zh-Hant">${escapeHtml(displaySchemaName(settings.schema))}</span>`
        : `<span>目前</span>：<span lang="zh-Hant">${escapeHtml(displaySchemaName(settings.schema))}</span>`
      : '<span>下載後離線可用</span>';
  return `<div class="scheme-section" data-section="${kind}">
      <span>${label}</span><span class="scheme-section-count" data-count-${kind}>${rows.length}</span>
      <span class="scheme-section-hint">${hint}</span>
    </div>
    ${rows.map((row) => schemeRowHtml(row, language)).join('')}`;
}

/** Header action: the custom/.cin entry point lives in the topbar and opens a dialog. */
function syncPageActions(): void {
  const host = document.querySelector<HTMLElement>('.topbar-actions');
  const existing = document.querySelector<HTMLButtonElement>('#open-custom-scheme');
  if (page !== 'schemas') {
    existing?.remove();
    return;
  }
  if (!host || existing) return;
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'open-custom-scheme';
  button.className = 'btn';
  button.setAttribute('aria-label', '自訂／匯入 .cin');
  button.title = '自訂／匯入 .cin';
  button.innerHTML = '<span class="btn-label">自訂／匯入 .cin</span>';
  button.addEventListener('click', () => openCustomSchemeDialog());
  host.append(button);
}

function closeSchemeMenu(returnFocus = true): void {
  if (!schemeMenu) return;
  const { node, anchor, cleanup } = schemeMenu;
  schemeMenu = null;
  cleanup();
  node.remove();
  if (returnFocus && anchor.isConnected) anchor.focus({ preventScroll: true });
}

function clearSchemeFilter(): void {
  schemaQuery = '';
  schemaTag = '';
  schemaStatus = 'all';
  const search = document.querySelector<HTMLInputElement>('#schema-search');
  if (search) search.value = '';
  const type = document.querySelector<HTMLSelectElement>('[data-action="type"]');
  if (type) type.value = '';
  const status = document.querySelector<HTMLSelectElement>('[data-action="status"]');
  if (status) status.value = 'all';
  applySchemaFilter(true);
  search?.focus();
}


/** 快速選單順序＝settings.enabledSchemas 的順序；上下移就是換位。 */
function moveSchemeQuick(row: SchemeRowModel, direction: -1 | 1): void {
  const primaryId = schemeRowPrimaryId(row);
  const list = [...settings.enabledSchemas];
  const index = list.indexOf(primaryId);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= list.length) return;
  [list[index], list[target]] = [list[target]!, list[index]!];
  void queueSettings({ enabledSchemas: list })
    .then(() => {
      toast(direction < 0 ? '已在快速選單上移' : '已在快速選單下移');
      render();
    })
    .catch((error) => toast(`儲存失敗：${String(error)}`, 'error'));
}

/** 「全部更新」：逐個重裝有新版本的已安裝方案包。 */
async function updateAllPacks(): Promise<void> {
  const targets = [...packUpdates.keys()].filter((id) => installedPacks.has(id));
  if (!targets.length) return;
  for (const id of targets) {
    if (installingPackId) break;
    await installPack(id, { force: true });
  }
}

function openSchemeMenu(anchor: HTMLElement, packId: string): void {
  const row = schemeRowsCache.find((item) => item.id === packId);
  if (!row) return;
  closeSchemeMenu(false);
  const items: string[] = [
    '<button type="button" role="menuitem" data-menu-action="yaml">檢視 YAML</button>',
  ];
  if (row.custom?.kind === 'cin') {
    items.push('<button type="button" role="menuitem" data-menu-action="cin">碼表選項…</button>');
  }
  if (row.update) {
    items.push(
      `<button type="button" role="menuitem" data-menu-action="update">更新到 v${escapeHtml(row.update)}</button>`,
    );
  }
  if (row.quick) {
    const index = settings.enabledSchemas.indexOf(schemeRowPrimaryId(row));
    if (index > 0) {
      items.push('<button type="button" role="menuitem" data-menu-action="move-up">在快速選單上移</button>');
    }
    if (index >= 0 && index < settings.enabledSchemas.length - 1) {
      items.push('<button type="button" role="menuitem" data-menu-action="move-down">在快速選單下移</button>');
    }
  }
  if (row.kind === 'pack') {
    items.push('<button type="button" role="menuitem" data-menu-action="check">檢查更新</button>');
  }
  if (row.installed && !row.builtin) {
    items.push('<button type="button" role="menuitem" class="is-danger" data-menu-action="remove">移除…</button>');
  }
  const note = `<div class="menu-note">${row.kind === 'pack' ? `<span lang="zh-Hant">${escapeHtml(row.title)}</span> · v${escapeHtml(row.version)}` : '<span>自訂方案</span>'}</div>`;
  const menu = document.createElement('div');
  menu.className = 'scheme-menu';
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `${items.join('')}${note}`;
  document.body.append(menu);
  const rect = anchor.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  const left = Math.max(8, Math.min(window.innerWidth - menuRect.width - 8, rect.right - menuRect.width));
  let top = rect.bottom + 6;
  if (top + menuRect.height > window.innerHeight - 8) top = Math.max(8, rect.top - menuRect.height - 6);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  translateDom(menu, resolveLanguage(settings.language));

  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    closeSchemeMenu(true);
  };
  const onPointerDown = (event: PointerEvent): void => {
    const target = event.target as Node | null;
    if (target && (menu.contains(target) || anchor.contains(target))) return;
    closeSchemeMenu(false);
  };
  document.addEventListener('keydown', onKeydown);
  document.addEventListener('pointerdown', onPointerDown, true);
  schemeMenu = {
    node: menu,
    anchor,
    cleanup: () => {
      document.removeEventListener('keydown', onKeydown);
      document.removeEventListener('pointerdown', onPointerDown, true);
    },
  };

  menu.addEventListener('click', (event) => {
    const item = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-menu-action]');
    if (!item) return;
    const action = item.dataset.menuAction;
    closeSchemeMenu(false);
    if (anchor.isConnected) anchor.focus({ preventScroll: true });
    if (action === 'yaml') {
      void openSchemaYamlDialog(row.schemes.map((scheme) => scheme.id), row.title);
    } else if (action === 'cin' && row.custom) {
      openCinOptionsDialog(row.custom);
    } else if (action === 'check') {
      void checkPackUpdates();
    } else if (action === 'update') {
      void installPack(row.id, { force: true });
    } else if (action === 'move-up') {
      moveSchemeQuick(row, -1);
    } else if (action === 'move-down') {
      moveSchemeQuick(row, 1);
    } else if (action === 'remove') {
      if (row.kind === 'custom') void uninstallCustomScheme(row.id);
      else void uninstallPack(row.id);
    }
  });
  (menu.querySelector<HTMLButtonElement>('[data-menu-action]') ?? menu).focus({ preventScroll: true });
}

function openCinOptionsDialog(record: CustomSchemeRecord): void {
  document.querySelector('#cin-options-dialog')?.remove();
  const dialog = document.createElement('dialog');
  dialog.id = 'cin-options-dialog';
  dialog.className = 'dialog scheme-dialog';
  dialog.setAttribute('aria-labelledby', 'cin-options-title');
  dialog.innerHTML = `
    <div class="dialog-head">
      <div>
        <h2 id="cin-options-title"><span data-no-i18n lang="zh-Hant">${escapeHtml(record.name)}</span> · <span>碼表選項</span></h2>
        <p>連打會令組合句排第一；常用字優先會用原始 <code>.cin</code> 重新排序字典。兩者都要重新部署。</p>
      </div>
      <button class="btn small ghost" type="button" id="close-cin-options" aria-label="關閉">關閉</button>
    </div>
    <div class="dialog-body">
      <label class="scheme-option-row"><input type="checkbox" data-cin-sentence="${escapeHtml(record.id)}" ${record.cin?.sentence ? 'checked' : ''} /> <span>連打（組合候選）</span></label>
      <label class="scheme-option-row"><input type="checkbox" data-cin-frequency="${escapeHtml(record.id)}" ${record.cin?.frequency ? 'checked' : ''} /> <span>常用字優先（1994 字頻）</span></label>
      <div class="scheme-dialog-actions">
        <button class="btn primary" type="button" data-cin-apply="${escapeHtml(record.id)}" ${deploying ? 'disabled' : ''}>套用並部署</button>
        <span class="inline-note" data-cin-status="${escapeHtml(record.id)}"></span>
      </div>
    </div>`;
  const returnFocus =
    document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : document.querySelector<HTMLElement>('#open-custom-scheme');
  document.body.append(dialog);
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  });
  dialog.querySelector('#close-cin-options')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.querySelector('[data-cin-apply]')?.addEventListener('click', () => {
    const id = dialog.querySelector<HTMLInputElement>('[data-cin-sentence]')?.dataset.cinSentence ?? '';
    if (!id) return;
    const sentence = dialog.querySelector<HTMLInputElement>(`[data-cin-sentence="${CSS.escape(id)}"]`)?.checked ?? false;
    const frequency = dialog.querySelector<HTMLInputElement>(`[data-cin-frequency="${CSS.escape(id)}"]`)?.checked ?? false;
    void applyCinOptions(id, sentence, frequency);
  });
  dialog.showModal();
  translateDom(dialog, resolveLanguage(settings.language));
  dialog.querySelector<HTMLInputElement>('input')?.focus();
}

/** 自訂方案／.cin 的 header 入口；沿用 installCustomScheme／importCinFile／importCinUrl。 */
function openCustomSchemeDialog(): void {
  document.querySelector('#custom-scheme-dialog')?.remove();
  zipNote = '';
  // 只有「從網路下載」的 .lua 會在寫入前剔除（librime-lua 會執行它們，而下載後
  // 執行正是 MV3 禁止的遠端程式碼）。本機方案包（zip／資料夾）是使用者自己提供
  // 的檔案，會保留 .lua。
  const luaNote =
    '<p class="action-note">從網路下載的方案會略過 .lua；本機方案包的 .lua 會保留。</p>';
  const githubSection = `
      <section class="scheme-dialog-section">
        <h3>GitHub／Plum</h3>
        <form class="inline-form" id="custom-schema-form">
          <input id="custom-schema-input" type="text" placeholder="rime/rime-ice 或 https://github.com/.../xxx.schema.yaml" autocomplete="off" spellcheck="false" aria-label="Plum 配方或 schema 網址" />
          <button class="btn primary" type="submit" id="custom-schema-install" ${customInstalling ? 'disabled' : ''}>${customInstalling ? '部署中…' : '安裝並部署'}</button>
        </form>
        <p class="action-note">支援 <code>owner/repo</code>（可加 <code>@分支</code>）、<code>owner/repo/schema1,schema2</code>，或 GitHub 上的 <code>.schema.yaml</code> 網址。會下載詞典與 prelude 等依賴並在瀏覽器內部署。</p>
        ${luaNote}
        <div class="custom-schema-status" id="custom-schema-status" role="status" aria-live="polite">${escapeHtml(customSchemeNote)}</div>
      </section>`;
  const dialog = document.createElement('dialog');
  dialog.id = 'custom-scheme-dialog';
  dialog.className = 'dialog scheme-dialog';
  dialog.setAttribute('aria-labelledby', 'custom-scheme-title');
  dialog.innerHTML = `
    <div class="dialog-head">
      <div>
        <h2 id="custom-scheme-title">自訂方案</h2>
        <p>從 GitHub／Plum 安裝、匯入方案包 .zip，或匯入 .cin 碼表；會在瀏覽器內部署（約 10–60 秒）。</p>
      </div>
      <button class="btn small ghost" type="button" id="close-custom-dialog" aria-label="關閉">關閉</button>
    </div>
    <div class="dialog-body scheme-dialog-body">
      ${githubSection}
      <section class="scheme-dialog-section">
        <h3>匯入方案包（.zip）</h3>
        <p class="action-note">適合 GitHub 上沒有 Plum 配方的方案：把方案資料夾依原路徑壓成 zip；也可以先用我們的方案轉換器把倉庫轉成 zip。解壓後走與 GitHub 安裝相同的檢查與部署。</p>
        <div class="cin-import-row">
          <button class="btn small" type="button" id="zip-pick">選擇 .zip 檔</button>
          <input id="zip-file-input" class="sr-only" type="file" accept=".zip,application/zip" tabindex="-1" aria-hidden="true" />
        </div>
        <div class="custom-schema-status" id="zip-status" role="status" aria-live="polite">${escapeHtml(zipNote)}</div>
      </section>
      <section class="cin-import scheme-dialog-section">
        <h3>匯入 .cin 碼表</h3>
        <p class="action-note">支援 OpenVanilla／傳統 .cin（UTF-8、Big5、GB18030），本機檔案或 https 網址皆可，上限 8 MB。匯入後會另外建立方案並加入快速選單，不會動到內建方案；連打與常用字優先可在方案卡的「碼表選項」調整。</p>
        <div class="cin-import-row">
          <button class="btn small" type="button" id="cin-pick">選擇 .cin 檔</button>
          <input id="cin-file-input" class="sr-only" type="file" accept=".cin,.txt,text/plain" tabindex="-1" aria-hidden="true" />
          <span class="cin-or">或從網址</span>
          <form class="inline-form" id="cin-url-form">
            <input id="cin-url" type="url" placeholder="https://raw.githubusercontent.com/.../qcode.cin" autocomplete="off" spellcheck="false" aria-label=".cin 網址" />
            <button class="btn" type="submit" ${cinImporting ? 'disabled' : ''}>從網址匯入</button>
          </form>
        </div>
        <div class="custom-schema-status" id="cin-status" role="status" aria-live="polite">${escapeHtml(cinNote)}</div>
      </section>
    </div>`;
  const returnFocus =
    document.activeElement instanceof HTMLElement && document.activeElement !== document.body
      ? document.activeElement
      : document.querySelector<HTMLElement>('#open-custom-scheme');
  document.body.append(dialog);
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
  });
  dialog.querySelector('#close-custom-dialog')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.querySelector<HTMLFormElement>('#custom-schema-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = dialog.querySelector<HTMLInputElement>('#custom-schema-input');
    void installCustomScheme(input?.value ?? '');
  });
  dialog.querySelector<HTMLButtonElement>('#cin-pick')?.addEventListener('click', () => {
    dialog.querySelector<HTMLInputElement>('#cin-file-input')?.click();
  });
  dialog.querySelector<HTMLInputElement>('#cin-file-input')?.addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void importCinFile(file);
  });
  dialog.querySelector<HTMLButtonElement>('#zip-pick')?.addEventListener('click', () => {
    dialog.querySelector<HTMLInputElement>('#zip-file-input')?.click();
  });
  dialog.querySelector<HTMLInputElement>('#zip-file-input')?.addEventListener('change', (event) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void importSchemeZip(file);
  });
  dialog.querySelector<HTMLFormElement>('#cin-url-form')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = dialog.querySelector<HTMLInputElement>('#cin-url');
    void importCinUrl(input?.value ?? '');
  });
  dialog.showModal();
  translateDom(dialog, resolveLanguage(settings.language));
  dialog.querySelector<HTMLInputElement>('#custom-schema-input')?.focus();
}

function bindSchemePageEvents(): void {
  if (schemeEventsBound) return;
  const content = document.querySelector<HTMLElement>('#content');
  if (!content) return;
  schemeEventsBound = true;
  content.addEventListener('click', (event) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (!target || !content.contains(target)) return;
    const action = target.dataset.action;
    const packId = target.dataset.packId ?? '';
    if (action === 'toggle-schema') {
      const schemaId = target.dataset.schemaId ?? '';
      const enabled = target.getAttribute('aria-pressed') !== 'true';
      void toggleSchemaEnabled(schemaId, enabled);
    }
    else if (action === 'more') openSchemeMenu(target, packId);
    else if (action === 'use') void useSchema(target.dataset.usePack ?? '');
    else if (action === 'use-schema') void useSchema(target.dataset.schemaId ?? '');
    else if (action === 'install') void installPack(target.dataset.installPack ?? '');
    else if (action === 'cancel-install') cancelInstall();
    else if (action === 'check-updates') void checkPackUpdates();
    else if (action === 'update-all') void updateAllPacks();
    else if (action === 'clear-filter') clearSchemeFilter();
  });
}

function renderSchemas(): void {
  const content = el<HTMLDivElement>('#content');
  // 重繪前先記住焦點／展開狀態／捲動；只有焦點原本在 #content 內才會還原。
  const uiState = captureSchemasUiState();
  closeSchemeMenu(false);
  const language = resolveLanguage(settings.language);
  const model = buildSchemeRows();
  schemeRowsCache = [...model.installed, ...model.available];
  const allTags = [...new Set(schemeRowsCache.map((row) => row.tag).filter(Boolean))];
  if (schemaTag && !allTags.includes(schemaTag)) schemaTag = '';
  const orderedTags = [
    ...TAG_ORDER.filter((tag) => allTags.includes(tag)),
    ...allTags.filter((tag) => !(TAG_ORDER as readonly string[]).includes(tag)),
  ];
  const tagOptions = orderedTags
    .map(
      (tag) =>
        `<option value="${escapeHtml(tag)}"${schemaTag === tag ? ' selected' : ''}>${escapeHtml(tag)}</option>`,
    )
    .join('');
  const statusOptions: { value: SchemeStatusFilter; label: string }[] = [
    { value: 'all', label: '全部狀態' },
    { value: 'installed', label: '已安裝' },
    { value: 'available', label: '可下載' },
  ];
  const statusHtml = statusOptions
    .map(
      (option) =>
        `<option value="${option.value}"${schemaStatus === option.value ? ' selected' : ''}>${option.label}</option>`,
    )
    .join('');

  content.innerHTML = `<section class="scheme-page page-section" data-view="schemas">
    <div class="scheme-status">
      <span><strong>${model.installed.length}</strong> <span>已安裝</span></span><span class="dot" aria-hidden="true"></span>
      <span><strong>${model.available.length}</strong> <span>可下載</span></span><span class="dot" aria-hidden="true"></span>
      <span>部署約 10–60 秒</span>
      <span class="spacer"></span>
      ${packUpdates.size ? `<span class="scheme-updates" role="status">${packUpdates.size} 個方案包可更新</span>` : ''}
      ${packUpdates.size ? `<button class="btn small" type="button" data-action="update-all" data-focus-key="update-all">全部更新</button>` : ''}
      <button class="btn small ghost" type="button" id="check-updates" data-action="check-updates" data-focus-key="check-updates" ${checkingUpdates ? 'disabled' : ''}>${checkingUpdates ? '檢查中…' : '檢查更新'}</button>
    </div>

    <div class="scheme-current">
      <label for="scheme-current-select">目前方案</label>
      <select id="scheme-current-select" data-action="current" data-focus-key="current-select" aria-label="目前方案">${schemeSelectOptionsHtml()}</select>
      <span class="scheme-hint">變體也在這個選單</span>
    </div>

    <div class="scheme-toolbar">
      <input id="schema-search" type="search" placeholder="搜尋方案、類型、授權…" autocomplete="off" spellcheck="false"
        aria-label="搜尋方案" value="${escapeHtml(schemaQuery)}" data-focus-key="schema-search" />
      <select data-action="type" aria-label="依類型篩選">
        <option value="">全部類型</option>${tagOptions}
      </select>
      <select data-action="status" aria-label="依狀態篩選">${statusHtml}</select>
      <span class="scheme-count" data-result-count role="status" aria-live="polite"></span>
    </div>

    <div class="scheme-list">
      ${schemeSectionHtml('installed', model.installed, language)}
      ${schemeSectionHtml('available', model.available, language)}
      <div class="scheme-empty" data-scheme-empty hidden><span data-empty-message>找不到符合的方案包</span> <button type="button" class="btn small ghost" data-action="clear-filter" data-focus-key="clear-filter">清除篩選</button></div>
    </div>

    <p class="scheme-footnote"><span>方案資料來自</span> <code>@rime-contrib</code><span>；版本、授權與 YAML 在每列 ⋯。下載後離線可用；部署約 10–60 秒。</span></p>
  </section>`;

  const search = content.querySelector<HTMLInputElement>('#schema-search');
  // 中文 IME：組字中不重建／不過濾，compositionend 才套用一次。
  search?.addEventListener('compositionstart', () => {
    schemaComposing = true;
  });
  search?.addEventListener('compositionend', () => {
    schemaComposing = false;
    if (!search) return;
    schemaQuery = search.value;
    window.clearTimeout(schemaSearchTimer);
    applySchemaFilter(true);
  });
  search?.addEventListener('input', (event) => {
    if (schemaComposing || (event as InputEvent).isComposing) return;
    schemaQuery = search.value;
    window.clearTimeout(schemaSearchTimer);
    schemaSearchTimer = window.setTimeout(() => applySchemaFilter(true), 150);
  });
  content.querySelector<HTMLSelectElement>('[data-action="type"]')?.addEventListener('change', (event) => {
    schemaTag = (event.currentTarget as HTMLSelectElement).value;
    applySchemaFilter(true);
  });
  content.querySelector<HTMLSelectElement>('[data-action="status"]')?.addEventListener('change', (event) => {
    schemaStatus = (event.currentTarget as HTMLSelectElement).value as SchemeStatusFilter;
    applySchemaFilter(true);
  });
  content.querySelector<HTMLSelectElement>('#scheme-current-select')?.addEventListener('change', (event) => {
    const id = (event.currentTarget as HTMLSelectElement).value;
    if (id) void useSchema(id);
  });

  bindSchemePageEvents();
  applySchemaFilter(false);
  restoreSchemasUiState(uiState);
}

async function reloadEngine(): Promise<void> {
  try {
    await callEngine('reload');
    toast('引擎已重新載入');
  } catch (error) {
    toast(`引擎重新載入失敗：${String(error)}`, 'error');
  }
}

function bindLayoutButtons(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-layout-value]').forEach((button) => {
    button.addEventListener('click', () => {
      const value = button.dataset.layoutValue === 'vertical' ? 'vertical' : 'horizontal';
      if (value === settings.candidateLayout) return;
      document.querySelectorAll<HTMLButtonElement>('[data-layout-value]').forEach((item) => {
        const active = item.getAttribute('data-layout-value') === value;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-pressed', String(active));
      });
      void queueSettings({ candidateLayout: value })
        .then(() => {
          paintCandidatePreview();
          markAppearanceSaved();
        })
        .catch(markAppearanceSaveFailed);
    });
  });
}

function updateInstallProgress(): void {
  const bar = document.querySelector<HTMLElement>('[data-install-bar]');
  if (bar) bar.style.width = `${installPercent}%`;
  const progress = document.querySelector<HTMLElement>('[data-install-progress]');
  if (progress) progress.setAttribute('aria-valuenow', String(installPercent));
  const note = document.querySelector<HTMLElement>('[data-install-note]');
  if (note) note.textContent = tr(installNote);
  document.querySelectorAll<HTMLButtonElement>('[data-install-pack]').forEach((button) => {
    if (installingPackId && button.dataset.installPack === installingPackId) {
      button.textContent = tr(`安裝中 ${installPercent}%`);
      button.disabled = true;
    }
  });
}

function packSchemaEntries(pack: SchemaPack): { id: string; name: string }[] {
  return packSchemas(pack.id).map((schema) => ({ id: schema.id, name: schema.label }));
}

async function loadSchemaState(): Promise<void> {
  await loadCustomSchemes();
  installedPacks = new Map<string, Set<string>>();
  for (const pack of SCHEMA_PACKS) {
    if (pack.builtin) installedPacks.set(pack.id, new Set(pack.schemaIds));
  }
  try {
    const stored = await listInstalledMeta();
    for (const entry of stored) {
      if (!PACK_BY_ID.has(entry.id)) continue;
      installedPacks.set(entry.id, new Set(entry.schemaIds));
    }
  } catch (error) {
    console.warn('[rime] could not read schema store', error);
  }
  if (!isSchemaInstalled(settings.schema)) {
    settings = await updateSettings({
      schema: 'luna_pinyin',
      options: { ...settings.options, ...defaultOptionsForSchema('luna_pinyin') },
    });
  }
}

/**
 * 啟用／停用一個方案（是否出現在 popup／快速選單）。
 *
 * 停用目前方案時必須先切到另一個已啟用方案；只剩一個方案時拒絕，
 * 避免 settings 出現「目前方案不在啟用清單」的狀態。
 */
async function toggleSchemaEnabled(id: string, enabled: boolean): Promise<void> {
  if (!id || !isSchemaInstalled(id)) return;
  if (enabled === settings.enabledSchemas.includes(id)) return;
  if (enabled) {
    settings = await updateSettings({ enabledSchemas: [...new Set([...settings.enabledSchemas, id])] });
    render();
    return;
  }
  if (id === settings.schema) {
    const fallback = settings.enabledSchemas.find((candidate) => candidate !== id && isSchemaInstalled(candidate));
    if (!fallback) {
      toast('至少要保留一個方案在快速選單', 'error');
      render();
      return;
    }
    const defaults = defaultOptionsForSchema(fallback);
    settings = await updateSettings({
      schema: fallback,
      enabledSchemas: settings.enabledSchemas.filter((candidate) => candidate !== id),
      options: { ...settings.options, ...defaults },
    });
    if (settings.enabled) {
      try {
        await applyEngineForSettings();
      } catch (error) {
        toast(`切換失敗：${String(error)}`, 'error');
      }
    }
    render();
    return;
  }
  settings = await updateSettings({
    enabledSchemas: settings.enabledSchemas.filter((candidate) => candidate !== id),
  });
  render();
}

async function useSchema(id: string): Promise<void> {
  if (!id || !isSchemaInstalled(id)) return;
  const previous = settings.schema;
  const enabledSchemas = settings.enabledSchemas.includes(id)
    ? settings.enabledSchemas
    : [...settings.enabledSchemas, id];
  if (id === settings.schema && enabledSchemas === settings.enabledSchemas) return;
  const defaults = defaultOptionsForSchema(id);
  settings = await updateSettings({ schema: id, enabledSchemas, onboarded: true, options: { ...settings.options, ...defaults } });
  if (settings.enabled) {
    try {
      await applyEngineForSettings();
    } catch (error) {
      // 切換失敗要把設定退回上一個方案，否則 UI 會停在一個引擎沒套用的狀態。
      if (previous !== id && isSchemaInstalled(previous)) {
        settings = await updateSettings({
          schema: previous,
          options: { ...settings.options, ...defaultOptionsForSchema(previous) },
        }).catch(() => settings);
      }
      toast(`切換失敗：${String(error)}`, 'error');
      render();
      return;
    }
  }
  toast(`已切換至「${displaySchemaName(id)}」`);
  render();
}

/** 內建 pack 沒有遠端來源（隨擴充打包），其餘走 jsDelivr。 */
function packFilesAreRemote(pack: SchemaPack): boolean {
  return !pack.builtin;
}

const packUpdates = new Map<string, string>();
let checkingUpdates = false;
let lastUpdateCheck = 0;

/** 安裝期間的取消狀態：AbortController 斷網絡請求，旗標讓循環在每個 await 後退出。 */
class InstallCancelledError extends Error {
  constructor() {
    super('cancelled');
    this.name = 'InstallCancelledError';
  }
}
let installCancelRequested = false;
let installAbort: AbortController | null = null;
let installStartedAt = 0;

function cancelInstall(): void {
  if (!installingPackId) return;
  installCancelRequested = true;
  installAbort?.abort();
  toast('正在取消安裝…');
}

/**
 * 帶逾時的 fetch：設定頁的網路請求寧可看到失敗，也不要讓整頁無限轉圈。
 * AbortError 換成看得懂的訊息，避免使用者只看到 "The user aborted a request"。
 */
async function fetchWithTimeout(url: string, init: RequestInit, ms: number): Promise<Response> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if ((error as { name?: string } | null)?.name === 'AbortError') {
      throw new Error(`請求逾時（${Math.round(ms / 1000)} 秒）`);
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

/**
 * 下載檔案（fetch → arrayBuffer）整段共用同一個逾時。
 * 逾時要涵蓋 body 讀取，不能 response headers 一回來就清掉 timer。
 */
async function fetchBytesWithTimeout(
  url: string,
  init: RequestInit,
  ms: number,
  maxBytes?: number,
): Promise<{ ok: boolean; status: number; data: ArrayBuffer }> {
  const controller = new AbortController();
  const external = init.signal;
  const forward = (): void => controller.abort();
  if (external) {
    if (external.aborted) controller.abort();
    else external.addEventListener('abort', forward, { once: true });
  }
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    if (maxBytes !== undefined) {
      const declared = Number(response.headers.get('content-length') ?? '0');
      if (declared > maxBytes) throw new Error(`檔案太大（上限 ${Math.round(maxBytes / (1024 * 1024))} MB）。`);
    }
    const data = await response.arrayBuffer();
    if (maxBytes !== undefined && data.byteLength > maxBytes) {
      throw new Error(`檔案太大（上限 ${Math.round(maxBytes / (1024 * 1024))} MB）。`);
    }
    return { ok: response.ok, status: response.status, data };
  } catch (error) {
    if (timedOut) throw new Error(`請求逾時（${Math.round(ms / 1000)} 秒）`);
    throw error;
  } finally {
    window.clearTimeout(timer);
    external?.removeEventListener('abort', forward);
  }
}

async function checkPackUpdates(): Promise<void> {
  if (checkingUpdates) return;
  checkingUpdates = true;
  renderSchemas();
  let found = 0;
  try {
    for (const pack of SCHEMA_PACKS) {
      if (!pack.builtin && !installedPacks.has(pack.id)) continue;
      if (!packFilesAreRemote(pack)) continue;
      try {
        const response = await fetchWithTimeout(
          `https://registry.npmjs.org/@rime-contrib/${pack.id}`,
          { headers: { accept: 'application/json' } },
          8000,
        );
        if (!response.ok) continue;
        const data = (await response.json()) as { 'dist-tags'?: { latest?: string } };
        const latest = data['dist-tags']?.latest;
        if (latest && latest !== pack.version) {
          packUpdates.set(pack.id, latest);
          found += 1;
        }
      } catch {
        // 單一 pack 查不到不影響其他 pack。
      }
    }
    lastUpdateCheck = Date.now();
    toast(found ? `有 ${found} 個方案包可更新` : '所有方案包都是最新版本');
  } catch (error) {
    toast(`檢查更新失敗：${String(error)}`, 'error');
  } finally {
    checkingUpdates = false;
    renderSchemas();
  }
}

async function installPack(packId: string, options: { force?: boolean } = {}): Promise<void> {
  if (installingPackId) return;
  const target = schemaPack(packId);
  const plan = resolvePackInstall(packId);
  if (!target || !plan) return;
  // force＝更新：同一個包即使已安裝也要重新下載（saveInstalled 會覆寫舊紀錄）。
  const needed = plan.packs.filter(
    (pack) => !installedPacks.has(pack.id) || (options.force === true && pack.id === packId),
  );
  if (needed.length === 0) {
    toast(`「${packTitle(target)}」已經安裝`);
    return;
  }
  const totalFiles = Math.max(1, needed.reduce((sum, pack) => sum + pack.files.length, 0));
  installingPackId = packId;
  installPercent = 0;
  installNote = '準備下載…';
  installCancelRequested = false;
  installAbort = new AbortController();
  installStartedAt = Date.now();
  render();
  let done = 0;
  const installedNow: string[] = [];
  try {
    for (const pack of needed) {
      const downloads = plan.files.filter((file) => file.packId === pack.id);
      const storedFiles: StoredSchemaFile[] = [];
      for (const file of downloads) {
        if (installCancelRequested) throw new InstallCancelledError();
        const eta =
          done > 0
            ? Math.max(1, Math.round(((Date.now() - installStartedAt) / done) * (totalFiles - done) / 1000))
            : null;
        installNote = `下載 ${packTitle(pack)} · ${done + 1}/${totalFiles}${eta ? ` · 約剩 ${eta} 秒` : ''}`;
        updateInstallProgress();
        let result: { ok: boolean; status: number; data: ArrayBuffer };
        try {
          result = await fetchBytesWithTimeout(
            file.url,
            { cache: 'force-cache', signal: installAbort?.signal },
            30000,
          );
        } catch (error) {
          if (installCancelRequested) throw new InstallCancelledError();
          throw error;
        }
        if (!result.ok) throw new Error(`${file.name}：HTTP ${result.status}`);
        const data = result.data;
        const integrity = await verifySchemaFile(file.url, data);
        if (!integrity.ok) {
          throw new Error(
            `${file.name} 校驗失敗（預期 ${integrity.expected.slice(0, 12)}…，實得 ${integrity.actual.slice(0, 12)}…）`,
          );
        }
        storedFiles.push({ name: file.name, data });
        done += 1;
        installPercent = Math.min(88, Math.round((done / totalFiles) * 88));
        updateInstallProgress();
      }
      if (installCancelRequested) throw new InstallCancelledError();
      installNote = `寫入 ${packTitle(pack)}…`;
      installPercent = 90;
      updateInstallProgress();
      await saveInstalled({
        id: pack.id,
        name: packName(pack),
        version: pack.version,
        files: storedFiles,
        schemaIds: pack.schemaIds,
        installedAt: Date.now(),
      });
      if (installCancelRequested) throw new InstallCancelledError();
      installNote = `載入 ${packTitle(pack)}…`;
      installPercent = 94;
      updateInstallProgress();
      // Binaries cannot travel through chrome.runtime messaging (JSON
      // serialization), so hand the offscreen document the IndexedDB record.
      await callEngine('installStoredSchema', { id: pack.id });
      installedPacks.set(pack.id, new Set(pack.schemaIds));
      installedNow.push(pack.id);
    }
    // 安裝只寫檔案；新字典（例如粵語拼音的 loengfan）要等部署才編譯。
    // 少了這步，從這裡裝完再按「切換」，打出來會沒有候選。
    installPercent = 96;
    installNote = `部署 ${packTitle(target)}…`;
    updateInstallProgress();
    await callEngine('deploy', {});
    installPercent = 100;
    installNote = '完成';
    updateInstallProgress();
    // 讓 100% 狀態有機會畫出；不用 rAF（背景／headless tab 可能永遠不出 frame）。
    await new Promise<void>((resolve) => window.setTimeout(resolve, 80));
    // 只把主方案加進快速選單；其他變體（例如粵拼的多種拼法）留給使用者在
    // 「輸入方案」按 ★ 加入，否則裝一個系列會突然多出五、六個輸入方案。
    const primaryId = packSchemas(target.id).find((item) => item.kind === 'primary')?.id;
    if (primaryId && !settings.enabledSchemas.includes(primaryId)) {
      settings = await updateSettings({
        enabledSchemas: [...settings.enabledSchemas, primaryId],
      });
    }
    // 安裝不會改 settings.schema；toast 說清楚，並給一個真的能切換的 action
    //（toast 有 action 時會延長到 6 秒）。
    const updatedTo = options.force ? packUpdates.get(packId) : undefined;
    if (options.force) packUpdates.delete(packId);
    const toastText = updatedTo
      ? `已將「${packTitle(target)}」更新到 v${updatedTo}`
      : `已安裝「${packTitle(target)}」並加入快速選單；按「切換」選用`;
    toast(
      toastText,
      'ok',
      !options.force && primaryId ? { label: '切換', run: () => void useSchema(primaryId) } : undefined,
    );
  } catch (error) {
    for (const id of installedNow) {
      const ids = [...(installedPacks.get(id) ?? [])];
      for (const schemaId of ids) await callEngine('uninstallSchema', { id: schemaId }).catch(() => undefined);
      await removeInstalled(id).catch(() => undefined);
      installedPacks.delete(id);
    }
    if (error instanceof InstallCancelledError) toast('已取消安裝');
    else toast(`安裝失敗：${String(error)}`, 'error');
  } finally {
    installingPackId = '';
    installPercent = 0;
    installNote = '';
    installCancelRequested = false;
    installAbort = null;
    render();
  }
}

/**
 * 把剛移除的方案從設定裡一次清乾淨：啟用清單、網站規則、短語托管範圍。
 *
 * 只從 installedPacks／customSchemas 移除資料不夠：`enabledSchemas` 與
 * `siteSchemas` 都還留著 id，快速選單會繼續列出已經不存在的方案。
 * 必須用一次 `queueSettings` patch 完成，避免 normalize 在中途把舊值補回來。
 *
 * 回傳目前方案是否因此被換掉（呼叫端負責重新套用引擎）。
 */
async function forgetRemovedSchemas(removed: Iterable<string>): Promise<boolean> {
  const gone = new Set(removed);
  if (gone.size === 0) return false;
  // 先等前面排隊的設定寫完，才不會用舊的 settings 蓋掉剛改的 enabledSchemas。
  await settingsQueue;
  const remainingEnabled = settings.enabledSchemas.filter((id) => !gone.has(id));
  // 「第一個仍安裝的 enabled」對自訂方案也成立（customSchemas 已先更新）。
  const fallback = remainingEnabled.find((id) => isSchemaInstalled(id)) ?? 'luna_pinyin';
  const schemaChanged = gone.has(settings.schema);
  const nextEnabled = [...remainingEnabled];
  // 目前方案被換掉時，fallback 一定要在啟用清單裡；否則 normalize 會把
  // schema 改成 enabledSchemas[0]（可能是另一個已解除安裝的 id）。
  if (nextEnabled.length === 0 || (schemaChanged && !nextEnabled.includes(fallback))) {
    nextEnabled.push(fallback);
  }
  settings = await queueSettings({
    enabledSchemas: nextEnabled,
    // 網站規則的值被移除時直接刪掉規則，讓它回到跟隨全域方案。
    siteSchemas: Object.fromEntries(
      Object.entries(settings.siteSchemas).filter(([, id]) => !gone.has(id)),
    ),
    customPhraseSchemas: settings.customPhraseSchemas.filter((id) => !gone.has(id)),
    ...(schemaChanged
      ? { schema: fallback, options: { ...settings.options, ...defaultOptionsForSchema(fallback) } }
      : {}),
  });
  return schemaChanged;
}

/**
 * 自訂方案從 `customSchemas` 移除後，`mergeManagedConfig` 會把 schema_list
 * 裡的 id 當成「未知手寫條目」保留。這裡在寫回 default.custom.yaml 時把
 * 移除的 id 一起放進 `customSchemeIds`，讓 merge 只清掉這一個 app 管理的
 * 條目；使用者手寫的其他 id 仍會原樣保留。
 *
 * 清理是 best-effort：引擎沒開或部署失敗時，設定已經清乾淨，下次部署也
 * 不會再把 id 加回來。
 */
async function pruneCustomSchemeFromSchemaList(removedId: string): Promise<void> {
  try {
    const read = await callEngine<ConfigRead>('configRead', { name: 'default.custom.yaml' });
    const existing = read.content || '';
    // 只有 schema_list 真的列出這個 id 才需要寫檔／部署；否則不必為了清理
    // 重寫使用者的 default.custom.yaml（merge 會正規化整份 YAML）。
    const schemaList = parseDocument(existing).getIn(['patch', 'schema_list']);
    const listed =
      isSeq(schemaList) &&
      schemaList.items.some((item) => isMap(item) && String(item.get('schema')) === removedId);
    if (!listed) return;
    const releaseDeployLock = await acquireDeployLock();
    if (!releaseDeployLock) return;
    try {
      const content = mergeManagedConfig(
        existing,
        'default',
        { ...settings, enabledSchemas: enabledInstalledSchemas() },
        undefined,
        undefined,
        undefined,
        [...customSchemas.map((entry) => entry.id), removedId],
      );
      await callEngine('configWrite', { name: 'default.custom.yaml', content });
      await callEngine('deploy', { files: [{ name: 'default.custom.yaml', content }] });
      await refreshFileList();
      // 進階頁剛好停在 default.custom.yaml 時同步編輯器；有草稿就不覆蓋。
      if (activeConfig === 'default.custom.yaml' && !editorDirty) {
        editorContent = content;
        editorSaved = editorContent;
      }
    } finally {
      releaseDeployLock();
    }
  } catch (error) {
    console.warn('[rime] could not prune removed custom scheme from schema_list', error);
  }
}

async function uninstallPack(packId: string): Promise<void> {
  const pack = schemaPack(packId);
  const ids = [...(installedPacks.get(packId) ?? [])];
  if (!pack || ids.length === 0) return;
  const affected = new Set([...ids, ...pack.schemaIds]);
  const fallback =
    settings.enabledSchemas.find((id) => !affected.has(id) && isSchemaInstalled(id)) ?? 'luna_pinyin';
  const dependents = SCHEMA_PACKS.filter(
    (other) =>
      other.id !== packId &&
      (other.builtin || installedPacks.has(other.id)) &&
      other.dependencies.includes(packId),
  ).map((other) => packTitle(other));
  const lines = [
    `會刪除 ${ids.length} 個輸入方案與其本機資料。`,
    affected.has(settings.schema) ? `目前方案會切換到「${displaySchemaName(fallback)}」。` : '',
    dependents.length ? `「${dependents.join('、')}」會失效。` : '',
    '之後仍可重新安裝。',
  ].filter(Boolean);
  const linesEn = [
    `This deletes ${ids.length} input scheme${ids.length === 1 ? '' : 's'} and their local data.`,
    affected.has(settings.schema) ? `The current scheme will switch to “${displaySchemaName(fallback)}”.` : '',
    dependents.length ? `${dependents.join(', ')} will stop working.` : '',
    'You can install it again later.',
  ].filter(Boolean);
  const confirmed = await askDialog({
    title: `移除「${packTitle(pack)}」？`,
    titleEn: `Remove “${packTitle(pack)}”?`,
    lines,
    linesEn,
    confirmLabel: '移除',
    confirmLabelEn: 'Remove',
    tone: 'danger',
  });
  if (!confirmed) return;
  try {
    for (const id of ids) await callEngine('uninstallSchema', { id }).catch(() => undefined);
    await removeInstalled(packId);
    installedPacks.delete(packId);
    // 一併清掉整個 pack 內所有方案，包括目前未啟用的。
    const schemaChanged = await forgetRemovedSchemas([...ids, ...pack.schemaIds]);
    if (schemaChanged && settings.enabled) {
      await applyEngineForSettings().catch(() => undefined);
    }
    toast(`已移除「${packTitle(pack)}」`, 'ok', { label: '復原', run: () => void installPack(packId) });
  } catch (error) {
    toast(`移除失敗：${String(error)}`, 'error');
  }
  render();
}

/** 方案資料用量卡：列出每個 pack 佔多少，並提供「清除未使用」。
 *
 * 「未使用」的定義是：這個 pack 提供的方案都不在 `settings.enabledSchemas` 裡。
 * 正在使用的方案不會被清掉，內建資料也不在這個清單裡（它不佔 IndexedDB）。
 */
function wireStorageCard(): void {
  const usageHost = document.querySelector<HTMLElement>('#storage-usage');
  const list = document.querySelector<HTMLElement>('#storage-list');
  const status = document.querySelector<HTMLElement>('#storage-status');
  if (!usageHost || !list) return;

  const renderRows = (report: Awaited<ReturnType<typeof storageReport>>): void => {
    const rows = [...report.packs, ...report.custom];
    list.innerHTML = rows.length
      ? rows
          .map((row) => {
            const detail = [
              row.kind === 'custom' ? '自訂方案' : (row.version ? `v${row.version}` : ''),
              `${row.fileCount} 個檔案`,
              row.schemaIds.length ? row.schemaIds.slice(0, 3).join('、') : '',
            ]
              .filter(Boolean)
              .map((part) => escapeHtml(part))
              .join(' · ');
            return `<li class="storage-row">
              <div class="storage-copy">
                <strong>${escapeHtml(row.name)}</strong>
                <span class="storage-detail">${detail}</span>
              </div>
              <span class="storage-size">${formatBytes(row.bytes)}</span>
              <button class="btn small ghost" type="button" data-storage-remove="${escapeHtml(row.id)}" data-storage-kind="${row.kind}" data-storage-ids="${escapeHtml(row.schemaIds.join(','))}" data-storage-label="${escapeHtml(row.name)}">移除</button>
            </li>`;
          })
          .join('')
      : '<li class="storage-empty">目前只有內建資料，沒有額外佔用。</li>';
    list.querySelectorAll<HTMLButtonElement>('[data-storage-remove]').forEach((button) => {
      button.addEventListener('click', () =>
        void removeStorageEntry(
          {
            id: button.dataset.storageRemove ?? '',
            kind: button.dataset.storageKind === 'custom' ? 'custom' : 'pack',
            schemaIds: (button.dataset.storageIds ?? '').split(',').filter(Boolean),
            label: button.dataset.storageLabel ?? '',
          },
          refresh,
        ),
      );
    });
  };

  const refresh = async (): Promise<void> => {
    usageHost.textContent = '正在計算…';
    try {
      const report = await storageReport();
      const detail = report.usage
        ? `${tr('擴充功能總用量')} ${formatBytes(report.usage)}${report.quota ? ` · ${tr('可用')} ${formatBytes(report.quota)}` : ''}`
        : '';
      usageHost.textContent = report.totalBytes > 0
        ? `${tr('方案資料')} ${formatBytes(report.totalBytes)}${detail ? `（${detail}）` : ''}`
        : '目前沒有額外下載的方案資料。';
      renderRows(report);
      if (status) {
        status.textContent = `${report.packs.length} 個方案包${report.custom.length ? `、${report.custom.length} 個自訂方案` : ''}`;
      }
    } catch (error) {
      usageHost.textContent = `無法讀取用量：${String(error)}`;
    }
  };

  document.querySelector<HTMLButtonElement>('#storage-refresh')?.addEventListener('click', () => void refresh());
  document.querySelector<HTMLButtonElement>('#storage-clear-unused')?.addEventListener('click', () => {
    void clearUnusedPackData(refresh);
  });
  void refresh();
}

interface StorageEntryRef {
  id: string;
  kind: 'pack' | 'custom';
  schemaIds: string[];
  label: string;
}

async function removeStorageEntry(entry: StorageEntryRef, after: () => Promise<void>): Promise<void> {
  const { id, kind, schemaIds, label } = entry;
  const pack = kind === 'pack' ? schemaPack(id) : undefined;
  const ids = kind === 'pack' ? [...(installedPacks.get(id) ?? [])] : schemaIds;
  if (ids.length === 0 && kind === 'pack') {
    toast('這個項目已經不在清單裡了', 'error');
    await after();
    return;
  }
  const name = pack ? packTitle(pack) : (label || schemaLabel(id));
  if (
    !await askConfirm(
      `移除「${name}」？會刪除 ${ids.length} 個輸入方案與其本機資料，之後仍可重新安裝。`,
      `Remove “${name}”? This deletes ${ids.length} input scheme${ids.length === 1 ? '' : 's'} and their local data; you can install it again later.`,
    )
  ) {
    return;
  }
  try {
    for (const schemaId of ids) await callEngine('uninstallSchema', { id: schemaId }).catch(() => undefined);
    await removeInstalled(id);
    let schemaChanged = false;
    if (kind === 'pack') {
      installedPacks.delete(id);
      // 和「輸入方案」頁的卸載共用同一套設定清理，快速選單才不會留下死 id。
      schemaChanged = await forgetRemovedSchemas([...ids, ...(pack?.schemaIds ?? [])]);
    }
    await refreshAfterRemoval();
    // refreshAfterRemoval 只在「目前方案已不存在」時才換引擎；上面已經先換掉
    // schema 時要自己補一次，否則引擎仍停在被移除的方案。
    if (schemaChanged && settings.enabled) {
      await applyEngineForSettings().catch(() => undefined);
    }
    toast(`已移除「${name}」`);
  } catch (error) {
    toast(`移除失敗：${String(error)}`, 'error');
  }
  await after();
}

/** 清掉「所有方案都沒被啟用」的 pack 資料，正在用的不動。 */
async function clearUnusedPackData(after: () => Promise<void>): Promise<void> {
  const enabled = new Set(settings.enabledSchemas);
  const unused = [...installedPacks.entries()].filter(
    ([packId, ids]) => ids.size > 0 && ![...ids].some((id) => enabled.has(id)),
  );
  if (unused.length === 0) {
    toast('沒有可清除的方案資料：已安裝的方案都在快速選單');
    return;
  }
  const bytes = unused.reduce((sum, [packId]) => sum + (schemaPack(packId)?.size ?? 0), 0);
  const labelFor = (packId: string): string => {
    const pack = schemaPack(packId);
    return pack ? packTitle(pack) : schemaLabel(packId);
  };
  const names = unused.map(([packId]) => labelFor(packId)).join('、');
  if (
    !await askConfirm(
      `清除 ${unused.length} 個未啟用的方案資料（約 ${formatBytes(bytes)}）：${names}。\n\n` +
        '只會刪除本機的方案檔；之後想再用可以重新安裝。',
      `Clear data for ${unused.length} unused scheme${unused.length === 1 ? '' : 's'} (about ${formatBytes(bytes)}): ${names}.\n\n` +
        'Only local scheme files are deleted; you can install them again later.',
    )
  ) {
    return;
  }
  let removed = 0;
  for (const [packId, ids] of unused) {
    try {
      for (const schemaId of ids) await callEngine('uninstallSchema', { id: schemaId }).catch(() => undefined);
      await removeInstalled(packId);
      installedPacks.delete(packId);
      removed += 1;
    } catch (error) {
      toast(`清除「${labelFor(packId)}」失敗：${String(error)}`, 'error');
    }
  }
  toast(`已清除 ${removed} 個未啟用方案的資料`);
  await after();
  render();
}

/** 移除方案資料後把 runtime 拉回一致狀態（目前方案若被砍掉就退回朙月拼音）。 */
async function refreshAfterRemoval(): Promise<void> {
  await loadSchemaState().catch(() => undefined);
  if (!isSchemaInstalled(settings.schema)) {
    settings = await updateSettings({
      schema: 'luna_pinyin',
      options: { ...settings.options, ...defaultOptionsForSchema('luna_pinyin') },
    });
    if (settings.enabled) await applyEngineForSettings().catch(() => undefined);
  }
  render();
}

async function sha256Hex(data: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function installCustomScheme(rawInput: string): Promise<void> {
  const input = rawInput.trim();
  if (cinImporting) {
    toast('正在匯入 .cin，請稍候', 'error');
    return;
  }
  const status = document.querySelector<HTMLElement>('#custom-schema-status');
  const setNote = (text: string): void => {
    customSchemeNote = text;
    if (status) status.textContent = text;
  };
  if (!input) {
    setNote('請輸入 Plum 配方（owner/repo）或 schema 網址。');
    return;
  }
  if (customInstalling) return;
  const proceed = await askConfirm(
    `自訂方案會從網路下載並在瀏覽器內編譯：\n\n` +
      `· 來源：GitHub／jsDelivr（依你貼上的配方）\n` +
      `· 這條路沒有內建 SHA-256 校驗，請只安裝你信任的來源\n` +
      `· 安裝後只會加入快速選單，不會自動切換目前方案\n` +
      `· 從網路下載的自訂方案會略過 .lua 腳本；本機 zip 的 .lua 會保留\n` +
      `· 部署約需 10–60 秒\n\n` +
      `確定要安裝？`,
    `Custom schemes are downloaded from the internet and compiled in your browser:\n\n` +
      `· Source: GitHub / jsDelivr (from the recipe you paste)\n` +
      `· There is no built-in SHA-256 verification on this path; only install sources you trust\n` +
      `· Installing only adds it to the quick menu; it does not switch the current scheme\n` +
      `· Downloaded custom schemes skip .lua scripts; local .lua files are kept\n` +
      `· Deployment takes about 10–60 seconds\n\n` +
      `Install now?`,
  );
  if (!proceed) return;
  customInstalling = true;
  const button = document.querySelector<HTMLButtonElement>('#custom-schema-install');
  if (button) button.disabled = true;
  try {
    setNote('解析配方…');
    const { installCustomSchemeFromSource } = await import('../../src/lib/custom-scheme');
    let result: CustomSchemeResult;
    try {
      result = await installCustomSchemeFromSource(input, customSchemeHooks(setNote));
    } catch (error) {
      const retrusted = await confirmRetrust(error, setNote);
      if (!retrusted) throw error;
      result = await installCustomSchemeFromSource(input, customSchemeHooks(setNote, retrusted));
    }
    await finishCustomSchemeInstall(result, setNote);
  } catch (error) {
    if (error instanceof ImportCancelledError) {
      setNote('已取消匯入，沒有寫入任何檔案。');
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    setNote(`安裝失敗：${message}`);
    toast('自訂方案安裝失敗', 'error');
  } finally {
    customInstalling = false;
    if (button) button.disabled = false;
  }
}

/**
 * 自訂方案的 TOFU 指紋和第一次安裝時不同。這不代表一定有問題（作者可能
 * 真的更新了），所以要讓使用者明確確認後「重新信任」，而不是只說「先移除」。
 */
class TofuMismatchError extends Error {
  readonly keys: string[];
  constructor(message: string, keys: string[]) {
    super(message);
    this.name = 'TofuMismatchError';
    this.keys = keys;
  }
}

/**
 * 問一次要不要重新信任。同意只回傳「這次允許哪些 key 換新」——
 * 不在確認的當下清掉舊指紋：若重試載入失敗，舊指紋還在，下次才不會
 * 因為沒有可比的指紋而默默接受任何內容。新指紋要等 persist 走到才覆寫。
 */
async function confirmRetrust(
  error: unknown,
  setNote: (text: string) => void,
): Promise<Set<string> | null> {
  if (!(error instanceof TofuMismatchError)) return null;
  const proceed = await askConfirm(
    `這個方案有檔案和第一次安裝時不同：\n\n${error.message}\n\n` +
      `如果這是作者更新，可以按「重新信任」：會改用這次的內容重新安裝並更新指紋。\n` +
      `如果你不確定為什麼內容變了，請按「取消」。`,
    `Some files differ from the first install:\n\n${error.message}\n\n` +
      `If the author updated the scheme, choose "Trust again" to reinstall with these files and update the fingerprints.` +
      ` If you are not sure why they changed, cancel.`,
  );
  if (!proceed) return null;
  setNote('重新信任這版檔案，重新安裝中…');
  return new Set(error.keys);
}

/** 使用者在覆蓋確認框按了取消：整個匯入中止，不寫入任何檔案。 */
class ImportCancelledError extends Error {
  constructor() {
    super('已取消匯入');
    this.name = 'ImportCancelledError';
  }
}

interface SchemeConflictPreview {
  source?: string;
  path?: string;
  size: number;
  binary?: boolean;
  text?: string;
  truncated?: boolean;
}

interface SchemeConflict {
  name: string;
  existing: SchemeConflictPreview[];
}

const OVERWRITE_PREVIEW_CHARS = 2400;

function previewIncomingFile(data: ArrayBuffer): { size: number; binary: boolean; text: string; truncated: boolean } {
  const bytes = new Uint8Array(data);
  const head = bytes.subarray(0, 16000);
  let binary = false;
  for (let i = 0; i < head.length; i += 1) {
    if (head[i] === 0) {
      binary = true;
      break;
    }
  }
  if (binary) return { size: bytes.length, binary: true, text: '', truncated: false };
  let text = new TextDecoder().decode(head);
  const truncated = bytes.length > head.length || text.length > OVERWRITE_PREVIEW_CHARS;
  text = text.slice(0, OVERWRITE_PREVIEW_CHARS);
  return { size: bytes.length, binary: false, text, truncated };
}

/**
 * 匯入會覆蓋既有檔案時，把「現有內容」與「新內容」並排列出，由使用者決定。
 * 用原生 <dialog>（modal、焦點陷阱、Esc 由瀏覽器處理）；按取消回傳 false，
 * 呼叫端就不寫入任何檔案。內容預覽加 data-no-i18n，避免被介面翻譯動到。
 */
function showOverwriteDialog(
  conflicts: SchemeConflict[],
  files: { name: string; data: ArrayBuffer }[],
): Promise<boolean> {
  const english = resolveLanguage(settings.language) === 'en';
  const incoming = new Map(files.map((file) => [file.name, previewIncomingFile(file.data)]));
  const sizeText = (bytes: number): string =>
    bytes < 1024
      ? `${bytes} B`
      : bytes < 1024 * 1024
        ? `${(bytes / 1024).toFixed(1)} KB`
        : `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  const previous = document.querySelector<HTMLDialogElement>('#overwrite-dialog');
  if (previous) {
    previous.close();
    previous.remove();
  }
  const dialog = document.createElement('dialog');
  dialog.id = 'overwrite-dialog';
  dialog.className = 'dialog overwrite-dialog';
  dialog.setAttribute('aria-labelledby', 'overwrite-dialog-title');
  const rows = conflicts
    .map((conflict, index) => {
      const next = incoming.get(conflict.name) ?? { size: 0, binary: true, text: '', truncated: false };
      const nextBlock = next.binary
        ? `<div class="overwrite-binary">${english ? '(binary file — not shown)' : '（二進位檔案，不顯示內容）'}</div>`
        : `<pre class="overwrite-pre" data-no-i18n>${escapeHtml(next.text)}</pre>${
            next.truncated
              ? `<div class="overwrite-more">${english ? `…only the first ${OVERWRITE_PREVIEW_CHARS} characters shown (${sizeText(next.size)} total)` : `…只顯示前 ${OVERWRITE_PREVIEW_CHARS} 字（完整 ${sizeText(next.size)}）`}</div>`
              : ''
          }`;
      const existingBlocks = conflict.existing
        .map((existing) => {
          const label =
            existing.source === 'user'
              ? english
                ? 'Existing — user file'
                : '現有內容 — 使用者檔案'
              : english
                ? 'Existing — built-in / shared file'
                : '現有內容 — 內建／共享檔案';
          const body = existing.binary
            ? `<div class="overwrite-binary">${english ? '(binary file — not shown)' : '（二進位檔案，不顯示內容）'}</div>`
            : `<pre class="overwrite-pre" data-no-i18n>${escapeHtml(existing.text ?? '')}</pre>`;
          const more = existing.truncated
            ? `<div class="overwrite-more">${english ? `…only the first ${OVERWRITE_PREVIEW_CHARS} characters shown (${sizeText(existing.size)} total)` : `…只顯示前 ${OVERWRITE_PREVIEW_CHARS} 字（完整 ${sizeText(existing.size)}）`}</div>`
            : '';
          return `<div class="overwrite-col"><div class="overwrite-col-title">${label} · ${sizeText(existing.size)}</div>${body}${more}</div>`;
        })
        .join('');
      return `<details class="overwrite-file"${index === 0 ? ' open' : ''}>
        <summary><span class="overwrite-name">${escapeHtml(conflict.name)}</span><span class="overwrite-meta">${english ? `new ${sizeText(next.size)} · existing ${sizeText(conflict.existing[0]?.size ?? 0)}` : `新 ${sizeText(next.size)} · 現有 ${sizeText(conflict.existing[0]?.size ?? 0)}`}</span></summary>
        <div class="overwrite-compare">${existingBlocks}<div class="overwrite-col"><div class="overwrite-col-title">${english ? 'New content — being imported' : '新內容 — 這次要匯入的'} · ${sizeText(next.size)}</div>${nextBlock}</div></div>
      </details>`;
    })
    .join('');
  dialog.innerHTML = `
    <div class="dialog-head">
      <div>
        <h2 id="overwrite-dialog-title">${english ? 'Overwrite existing files?' : '覆蓋既有檔案？'}</h2>
        <p>${
          english
            ? `${conflicts.length} file(s) already exist in 流雲. “Overwrite all and import” replaces them with the new content; “Cancel” imports nothing.`
            : `以下 ${conflicts.length} 個檔案已經存在於流雲。按「全部覆蓋並匯入」會用新內容取代；按「取消」不會匯入任何檔案。`
        }</p>
      </div>
      <button type="button" class="btn" data-overwrite-close>${english ? 'Close' : '關閉'}</button>
    </div>
    <div class="dialog-body overwrite-body">${rows}</div>
    <div class="dialog-foot">
      <button type="button" class="btn" data-overwrite-cancel>${english ? 'Cancel' : '取消'}</button>
      <button type="button" class="btn primary" data-overwrite-confirm>${english ? `Overwrite all and import (${conflicts.length})` : `全部覆蓋並匯入（${conflicts.length} 個檔案）`}</button>
    </div>`;
  document.body.append(dialog);
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const finish = (confirmed: boolean): void => {
      if (settled) return;
      settled = true;
      resolve(confirmed);
      dialog.close();
      dialog.remove();
    };
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) finish(false);
    });
    dialog.querySelector('[data-overwrite-close]')?.addEventListener('click', () => finish(false));
    dialog.querySelector('[data-overwrite-cancel]')?.addEventListener('click', () => finish(false));
    dialog.querySelector('[data-overwrite-confirm]')?.addEventListener('click', () => finish(true));
    dialog.showModal();
    translateDom(dialog, resolveLanguage(settings.language));
    dialog.querySelector<HTMLElement>('[data-overwrite-cancel]')?.focus();
  });
}

/** GitHub 安裝與 zip 匯入共用的 persist／install：驗 TOFU 雜湊、存方案來源、部署。 */
function customSchemeHooks(
  setNote: (text: string) => void,
  retrustedKeys?: ReadonlySet<string>,
): CustomSchemeHooks {
  return {
    onProgress: (text) => setNote(text),
    persist: async (request) => {
      const group = request.groups[0];
      const primary = group?.schemas[0];
      if (!group || !primary) throw new Error('解析後沒有可安裝的方案');
      // 覆蓋確認：先問 worker 這批檔案會不會蓋到 /rime 或共享目錄的既有檔。
      // 有衝突就並列「現有內容／新內容」讓使用者決定；按取消整個匯入中止。
      let conflictReport: { conflicts?: SchemeConflict[] };
      try {
        conflictReport = await callEngine<{ conflicts?: SchemeConflict[] }>('customSchemeConflicts', {
          names: group.files.map((file) => file.name),
        });
      } catch (error) {
        throw new Error(
          `無法確認是否會覆蓋既有檔案：${error instanceof Error ? error.message : String(error)}`,
        );
      }
      const conflicts = Array.isArray(conflictReport?.conflicts) ? conflictReport.conflicts : [];
      const confirmedOverwrite = new Set<string>();
      if (conflicts.length > 0) {
        const confirmed = await showOverwriteDialog(conflicts, group.files);
        if (!confirmed) throw new ImportCancelledError();
        for (const conflict of conflicts) confirmedOverwrite.add(conflict.name);
      }
      // TOFU：第一次安裝記住每個檔案的 SHA-256；之後同一路徑必須一致。
      // 這不是「信任作者」，而是「信任第一次下載的內容」，至少能抓到中途換檔。
      const pending: { key: string; hash: string }[] = [];
      const fingerprintParts: string[] = [];
      const mismatched: string[] = [];
      const mismatchedKeys: string[] = [];
      for (const file of group.files) {
        const hash = await sha256Hex(file.data);
        const key = `custom:${primary.id}:${file.name}`;
        const known = await getStoredHash(key);
        if (known && known !== hash && !retrustedKeys?.has(key) && !confirmedOverwrite.has(file.name)) {
          mismatched.push(`${file.name}：${known.slice(0, 12)}… → ${hash.slice(0, 12)}…`);
          mismatchedKeys.push(key);
        }
        pending.push({ key, hash });
        fingerprintParts.push(`${file.name}:${hash}`);
      }
      // 全部驗完才丟錯：不要寫進一半的新指紋，之後才有機會在「重新信任」後重試。
      if (mismatched.length > 0) {
        throw new TofuMismatchError(
          `有 ${mismatched.length} 個檔案與第一次安裝時的內容不同：${mismatched.slice(0, 5).join('；')}${mismatched.length > 5 ? '…' : ''}`,
          mismatchedKeys,
        );
      }
      for (const item of pending) await saveStoredHash(item.key, item.hash);
      const fingerprint = await sha256Hex(new TextEncoder().encode(fingerprintParts.join('\n')).buffer as ArrayBuffer);
      await saveCustomSource({
        id: primary.id,
        files: group.files,
        schemas: group.schemas,
        installedAt: Date.now(),
        fingerprint,
      });
      customFingerprint = fingerprint;
    },
    install: (schemaId) => callEngine('installCustomScheme', { id: schemaId }),
  };
}

/** 安裝完成後把自訂方案寫進 settings、加入快速選單，並提示切換。 */
async function finishCustomSchemeInstall(
  result: CustomSchemeResult,
  setNote: (text: string) => void,
): Promise<void> {
  const skippedLua = result.strippedLua.length;
  // normalize 會用 storage 的 customSchemas 驗證 id；必須先把新方案寫進
  // customSchemas，updateSettings 才不會把剛安裝的 id 當成垃圾濾掉。
  customSchemas = [
    ...customSchemas.filter((entry) => entry.id !== result.schemaId),
    { id: result.schemaId, name: result.name, installedAt: Date.now(), fingerprint: customFingerprint || undefined },
  ];
  await saveCustomSchemes();
  settings = await queueSettings({
    enabledSchemas: [...new Set([...settings.enabledSchemas, result.schemaId])],
  });
  const skippedNote = skippedLua ? `（已略過 ${skippedLua} 個 Lua 腳本）` : '';
  setNote(`已安裝「${result.name}」並加入快速選單；按「切換」選用。${skippedNote}Rime 設定檔可在進階頁檢視。`);
  toast(`已安裝「${result.name}」並加入快速選單；按「切換」選用${skippedNote}`, 'ok', {
    label: '切換',
    run: () => void useSchema(result.schemaId),
  });
  render();
}

const ZIP_MAX_BYTES = 64 * 1024 * 1024;

/** 使用者自己選的 .zip：解壓後走與 GitHub 安裝相同的 persist／部署流程。 */
async function importSchemeZip(file: File): Promise<void> {
  const status = document.querySelector<HTMLElement>('#zip-status');
  const setNote = (text: string): void => {
    zipNote = text;
    if (status) status.textContent = text;
  };
  if (cinImporting) {
    setNote('正在匯入 .cin，請稍候再匯入方案包。');
    return;
  }
  if (customInstalling) {
    setNote('正在安裝自訂方案，請稍候再匯入方案包。');
    return;
  }
  if (file.size > ZIP_MAX_BYTES) {
    setNote(`檔案太大（${Math.ceil(file.size / 1024 / 1024)} MB，上限 ${ZIP_MAX_BYTES / 1024 / 1024} MB）。`);
    return;
  }
  setNote(`讀取「${file.name}」…`);
  try {
    const { readZip } = await import('../../src/lib/zip-read');
    const entries = await readZip(new Uint8Array(await file.arrayBuffer()));
    const usable = entries.filter(
      (entry) => !entry.name.startsWith('__MACOSX/') && !/(^|\/)\.DS_Store$/.test(entry.name),
    );
    const schemas = usable.filter((entry) => entry.name.endsWith('.schema.yaml')).map((entry) => entry.name);
    if (schemas.length === 0) {
      setNote('zip 內找不到 *.schema.yaml；請確認這是方案本身的檔案（保留相對路徑）。');
      return;
    }
    const preview = usable.slice(0, 8).map((entry) => `· ${entry.name}`).join('\n');
    const proceed = await askConfirm(
      `匯入方案包「${file.name}」：\n\n` +
        `${usable.length} 個檔案，方案 ${schemas.map((name) => name.split('/').pop()?.replace(/\.schema\.yaml$/, '')).join('、')}\n` +
        `${preview}${usable.length > 8 ? `\n…另有 ${usable.length - 8} 個` : ''}\n\n` +
        `· 與既有檔案同路徑時會先並列「現有內容／新內容」讓你確認，確認後才覆蓋\n` +
        `· 安裝後只會加入快速選單，不會自動切換目前方案\n` +
        `· 本機方案包的 .lua 會保留（只有網路下載的方案會略過）\n` +
        `· 部署約需 10–60 秒\n\n確定要匯入？`,
      `Import scheme bundle "${file.name}"?\n\n` +
        `${usable.length} files · ${schemas.length} schema(s)\n${preview}${usable.length > 8 ? `\n…plus ${usable.length - 8} more` : ''}\n\n` +
        `Files that already exist are shown side by side with the new content; they are replaced only after you confirm.` +
        ` It is added to the quick menu without switching to it.` +
        ' Local .lua files are kept; only downloaded schemes have them stripped.' +
        ' Deployment takes 10–60 seconds.',
    );
    if (!proceed) return;
    // 與 GitHub 來源安裝、.cin 匯入共用同一把旗標，避免兩個安裝流程交錯
    // 改寫 customSchemas／TOFU 指紋／部署狀態。
    customInstalling = true;
    try {
      setNote('解壓並部署中（約 10–60 秒）…');
      const { installCustomSchemeEntries } = await import('../../src/lib/custom-scheme');
      const bundleEntries = usable.map((entry) => ({ file: entry.name, content: entry.bytes }));
      let result: CustomSchemeResult;
      try {
        result = await installCustomSchemeEntries(bundleEntries, customSchemeHooks(setNote), { keepLua: true });
      } catch (error) {
        const retrusted = await confirmRetrust(error, setNote);
        if (!retrusted) throw error;
        result = await installCustomSchemeEntries(bundleEntries, customSchemeHooks(setNote, retrusted), { keepLua: true });
      }
      await finishCustomSchemeInstall(result, setNote);
    } finally {
      customInstalling = false;
    }
  } catch (error) {
    if (error instanceof ImportCancelledError) {
      setNote('已取消匯入，沒有寫入任何檔案。');
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    setNote(`匯入失敗：${message}`);
    toast('方案包匯入失敗', 'error');
  }
}


const CIN_MAX_BYTES = 8 * 1024 * 1024;

function setCinNote(text: string): void {
  cinNote = text;
  const status = document.querySelector<HTMLElement>('#cin-status');
  if (status) status.textContent = localized(text);
}

/** GitHub blob/raw URLs are CORS-hostile; rewrite them to raw.githubusercontent.com. */
function normalizeCinUrl(raw: string): string {
  const text = raw.trim();
  if (!text) throw new Error('請貼上 .cin 網址。');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error('網址格式不正確。');
  }
  if (url.protocol !== 'https:') throw new Error('只接受 https 網址。');
  if (/^(?:www\.)?github\.com$/i.test(url.hostname)) {
    const match = /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/([^/]+)\/(.+)$/.exec(url.pathname);
    if (!match) throw new Error('GitHub 網址要指向檔案（/blob/ 或 /raw/）。');
    const [, owner, repo, branch, file] = match;
    return `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${file}`;
  }
  return url.href;
}

function cinFileNameFromUrl(url: string): string {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');
    return name || 'table.cin';
  } catch {
    return 'table.cin';
  }
}

async function importCinFile(file: File): Promise<void> {
  if (cinImporting) return;
  if (file.size === 0) {
    setCinNote('檔案是空的。');
    return;
  }
  if (file.size > CIN_MAX_BYTES) {
    setCinNote('檔案太大（上限 8 MB）。');
    return;
  }
  setCinNote(`讀取 ${file.name}…`);
  let buffer: ArrayBuffer;
  try {
    buffer = await file.arrayBuffer();
  } catch (error) {
    setCinNote(`讀取失敗：${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  await installCinBuffer(buffer, file.name, file.name);
}

async function importCinUrl(raw: string): Promise<void> {
  if (cinImporting) return;
  let url: string;
  try {
    url = normalizeCinUrl(raw);
  } catch (error) {
    setCinNote(error instanceof Error ? error.message : String(error));
    return;
  }
  setCinNote('下載碼表…');
  try {
    // 30 秒：碼表上限 8 MB，慢速伺服器也夠用；卡住就明確失敗而不是永久轉圈。
    const downloaded = await fetchBytesWithTimeout(
      url,
      { credentials: 'omit', redirect: 'follow' },
      30000,
      CIN_MAX_BYTES,
    );
    if (!downloaded.ok) throw new Error(`HTTP ${downloaded.status}`);
    const buffer = downloaded.data;
    if (buffer.byteLength > CIN_MAX_BYTES) throw new Error('檔案太大（上限 8 MB）。');
    await installCinBuffer(buffer, cinFileNameFromUrl(url), url);
  } catch (error) {
    setCinNote(`下載失敗：${error instanceof Error ? error.message : String(error)}`);
    toast('匯入 .cin 失敗', 'error');
  }
}

function textFile(name: string, content: string): StoredSchemaFile {
  const bytes = new TextEncoder().encode(content);
  return {
    name,
    data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  };
}

/** Merge `translator/enable_sentence` into <id>.custom.yaml, preserving other keys. */
async function cinSentenceOverrideContent(id: string, enabled: boolean): Promise<string> {
  const name = `${id}.custom.yaml`;
  const read = await callEngine<ConfigRead>('configRead', { name });
  const content = read.exists && read.content ? read.content : 'patch:\n';
  const doc = parseDocument(content);
  if (doc.errors.length) {
    throw new Error(`既有 ${name} 有語法錯誤：${doc.errors[0]?.message ?? ''}`);
  }
  if (!isMap(doc.get('patch'))) {
    if (doc.get('patch') !== undefined) throw new Error(`${name} 的 patch 不是 mapping，請先修正。`);
    if (!isMap(doc.contents)) doc.contents = doc.createNode({}) as never;
    doc.set('patch', doc.createNode({}) as never);
  }
  doc.setIn(['patch', 'translator/enable_sentence'], enabled);
  return doc.toString();
}

/** Parse a local/remote .cin, show what will be installed, then deploy it. */
async function installCinBuffer(buffer: ArrayBuffer, fileName: string, sourceLabel: string): Promise<void> {
  if (cinImporting) return;
  if (customInstalling) {
    setCinNote('正在安裝自訂方案，請稍候再匯入 .cin。');
    return;
  }
  let built;
  try {
    built = cinToRimeFiles(new Uint8Array(buffer), fileName, sourceLabel);
  } catch (error) {
    setCinNote(`無法解析：${error instanceof Error ? error.message : String(error)}`);
    toast('匯入 .cin 失敗', 'error');
    return;
  }
  // 重新匯入時保留這個碼表的使用者選項：字頻排序直接反映在 dict，
  // 連打則是 <id>.custom.yaml 的 override。
  const previous = customSchemeRecord(built.schemaId)?.cin;
  if (previous?.frequency) {
    try {
      built = cinToRimeFiles(new Uint8Array(buffer), fileName, sourceLabel, { frequency: true });
    } catch {
      // 上面已經成功解析過，這裡不應失敗；保留預設結果即可。
    }
  }

  const warnings = built.warnings.length
    ? `\n\n注意：\n· ${built.warnings.join('\n· ')}`
    : '';
  const proceed = await askConfirm(
    `匯入 .cin 碼表？\n\n` +
      `· 名稱：${built.name}（${built.schemaId}）\n` +
      `· 編碼：${built.encoding}\n` +
      `· ${built.entryCount} 條、最長 ${built.maxCodeLength} 碼\n` +
      `· 部署約 10–30 秒；同名碼表會被覆蓋；選項可在「⋯ → 碼表選項」再改${warnings}\n\n` +
      `只會加入快速選單，不會自動切換目前方案。`,
    `Import this .cin table?\n\n` +
      `· Name: ${built.name} (${built.schemaId})\n` +
      `· Encoding: ${built.encoding}\n` +
      `· ${built.entryCount} entries, longest ${built.maxCodeLength} codes\n` +
      `· Deploy takes about 10–30 seconds; an existing table with the same id is replaced; options can be changed from ⋯ → Table options\n\n` +
      `It is added to the quick menu; the current scheme does not change.`,
  );
  if (!proceed) {
    setCinNote('已取消匯入。');
    return;
  }

  cinImporting = true;
  setCinNote(`部署「${built.name}」（${built.entryCount} 條）…`);
  try {
    const files = [...built.files, textFile(`${built.schemaId}.cin`, built.sourceText)];
    if (previous?.sentence) {
      files.push(textFile(
        `${built.schemaId}.custom.yaml`,
        await cinSentenceOverrideContent(built.schemaId, true),
      ));
    }
    await saveCustomSource({
      id: built.schemaId,
      files,
      schemas: [{ id: built.schemaId, name: built.name }],
      installedAt: Date.now(),
    });
    await callEngine('installCustomScheme', { id: built.schemaId });
    // 先寫 customSchemas，queueSettings 的 normalize 才不會把新 id 當成垃圾。
    customSchemas = [
      ...customSchemas.filter((entry) => entry.id !== built.schemaId),
      {
        id: built.schemaId,
        name: built.name,
        installedAt: Date.now(),
        kind: 'cin',
        cin: {
          sentence: previous?.sentence ?? false,
          frequency: previous?.frequency ?? false,
        },
      },
    ];
    await saveCustomSchemes();
    settings = await queueSettings({
      enabledSchemas: [...new Set([...settings.enabledSchemas, built.schemaId])],
    });
    cinImporting = false;
    cinFocusId = built.schemaId;
    setCinNote(`已匯入「${built.name}」並加入快速選單；「⋯ → 碼表選項」可設定連打／常用字優先。`);
    toast(`已匯入「${built.name}」並加入快速選單；按「切換」選用`, 'ok', {
      label: '切換',
      run: () => void useSchema(built.schemaId),
    });
    render();
  } catch (error) {
    cinImporting = false;
    setCinNote(`部署失敗：${error instanceof Error ? error.message : String(error)}`);
    toast('匯入 .cin 失敗', 'error');
    render();
  }
}


/**
 * Apply the two per-scheme CIN options. Sentence is a native Rime override in
 * <id>.custom.yaml; frequency re-generates the dict from the stored source
 * .cin. Both need a deploy, so this is a button, not an instant switch.
 */
async function applyCinOptions(id: string, sentence: boolean, frequency: boolean): Promise<void> {
  const record = customSchemeRecord(id);
  if (!record) return;
  if (deploying || customInstalling || cinImporting) {
    toast('正在部署或安裝，請稍候', 'error');
    return;
  }
  const status = document.querySelector<HTMLElement>(`[data-cin-status="${id}"]`);
  const setStatus = (text: string): void => {
    if (status) status.textContent = text;
  };
  let source: ConfigRead;
  try {
    source = await callEngine<ConfigRead>('userFileRead', { name: `${id}.cin` });
  } catch (error) {
    setStatus(`讀取原始 .cin 失敗：${String(error)}`);
    return;
  }
  if (!source.exists) {
    setStatus('找不到原始 .cin；請重新匯入這個碼表。');
    return;
  }

  const releaseDeployLock = await acquireDeployLock();
  if (!releaseDeployLock) {
    toast('另一個設定頁正在部署，請稍候', 'error');
    return;
  }
  deploying = true;
  setStatus('套用中…');
  try {
    // 連打：用 Rime 原生的 custom YAML override，保留使用者其他 patch。
    const override = await cinSentenceOverrideContent(id, sentence);
    await callEngine('configWrite', { name: `${id}.custom.yaml`, content: override });

    // 字頻：從 /rime/<id>.cin 重新產生 dict，原始順序也能切回來。
    const built = cinToRimeFiles(
      new TextEncoder().encode(source.content),
      `${id}.cin`,
      id,
      { schemaId: id, frequency },
    );
    const dict = built.files.find((file) => file.name.endsWith('.dict.yaml'));
    if (!dict) throw new Error('轉換後找不到 dict.yaml');
    await callEngine('userFileWrite', {
      name: dict.name,
      content: new TextDecoder().decode(dict.data),
    });

    setStatus('部署中…');
    const result = await callEngine<DeployResult>('deploy');
    record.cin = { sentence, frequency };
    await saveCustomSchemes();
    if (settings.enabled) {
      await callEngine('setIME', { schema: settings.schema }).catch(() => undefined);
      for (const [name, value] of Object.entries(settings.options)) {
        await callEngine('setOption', { option: name, value }).catch(() => undefined);
      }
      await callEngine('setPageSize', { size: settings.pageSize }).catch(() => undefined);
    }
    setStatus(`已套用並部署（${result.schemas.length} 個方案）`);
    toast(`已套用「${record.name}」的碼表選項`);
    deploying = false;
    render();
  } catch (error) {
    setStatus(`套用失敗：${error instanceof Error ? error.message : String(error)}`);
    toast('套用碼表選項失敗', 'error');
  } finally {
    releaseDeployLock();
    deploying = false;
  }
}

async function uninstallCustomScheme(id: string): Promise<void> {
  const record = customSchemeRecord(id);
  if (!record) return;
  const confirmed = await askDialog({
    title: `移除自訂方案「${record.name}」？`,
    titleEn: `Remove custom scheme “${record.name}”?`,
    lines: ['相關檔案會從 /rime 刪除。', '之後要重新匯入才能再用。'],
    linesEn: ['Its files will be deleted from /rime.', 'You will need to import it again to use it.'],
    confirmLabel: '移除',
    confirmLabelEn: 'Remove',
    tone: 'danger',
  });
  if (!confirmed) return;
  try {
    await callEngine('uninstallSchema', { id });
  } catch (error) {
    toast(`移除失敗：${String(error)}`, 'error');
    return;
  }
  customSchemas = customSchemas.filter((entry) => entry.id !== id);
  // 先更新 storage 的 customSchemas，後面的 normalize 才不會把這個 id 當成
  // 仍然有效的自訂方案補回 enabledSchemas／schema。
  await saveCustomSchemes();
  const schemaChanged = await forgetRemovedSchemas([id]);
  if (schemaChanged && settings.enabled) {
    await applyEngineForSettings().catch(() => undefined);
  }
  // 把 schema_list 裡的 id 也清掉，否則之後 merge 會把它當未知手寫條目保留。
  await pruneCustomSchemeFromSchemaList(id);
  toast(`已移除「${record.name}」`);
  render();
}

function paintVersion(): void {
  const pill = document.querySelector<HTMLElement>('#version-pill');
  if (pill) pill.textContent = `v${VERSION}`;
}

function applyUiTheme(): void {
  document.documentElement.dataset.theme = resolveUiMode(settings.theme);
}

/** 跟隨系統時，作業系統換主題要立刻反映，不必重新載入設定頁。 */
function watchSystemTheme(): void {
  const media = window.matchMedia?.('(prefers-color-scheme: dark)');
  media?.addEventListener('change', () => {
    if (settings.theme !== 'auto') return;
    applyUiTheme();
    paintCandidatePreview();
  });
}

/** 螢幕閱讀器用的即時播報；視覺上不顯示。 */
function announce(message: string): void {
  const region = document.querySelector<HTMLElement>('#live-region');
  if (!region) return;
  region.textContent = '';
  window.setTimeout(() => {
    region.textContent = tr(message);
  }, 30);
}

function customColorCount(theme: CandidateTheme): number {
  // 淺色與深色各算一份；同一個欄位在兩邊都調過就是兩次自訂。
  return Object.keys(theme.overrides).length + Object.keys(theme.overridesDark ?? {}).length;
}

/** 更新 preset 卡與「自訂顏色」摘要上的自訂色數。 */
function paintCustomColorCount(theme: CandidateTheme): void {
  const count = customColorCount(theme);
  document.querySelectorAll<HTMLElement>('[data-custom-count]').forEach((node) => {
    node.textContent = count > 0 ? `已自訂 ${count} 色` : '';
    node.hidden = count === 0;
  });
  document.querySelectorAll<HTMLElement>('[data-color-count]').forEach((node) => {
    node.textContent = count > 0 ? `已自訂 ${count} 色` : '9';
  });
}

/** 外觀設定沒有儲存鈕；只有寫入成功才顯示「已儲存」。 */
function markAppearanceSaved(): void {
  appearanceSavedUntil = Date.now() + 2200;
  window.clearTimeout(appearanceSavedTimer);
  // 有些控制項會同步 render()，所以要等新 DOM 出現後再寫狀態。
  window.setTimeout(() => {
    const status = document.querySelector<HTMLElement>('#autosave-status');
    if (status) status.textContent = tr('已儲存');
  }, 0);
  appearanceSavedTimer = window.setTimeout(() => {
    const status = document.querySelector<HTMLElement>('#autosave-status');
    if (status) status.textContent = '';
  }, 2200);
}

function markAppearanceSaveFailed(error: unknown): void {
  appearanceSavedUntil = 0;
  window.clearTimeout(appearanceSavedTimer);
  const message = error instanceof Error ? error.message : String(error);
  const status = document.querySelector<HTMLElement>('#autosave-status');
  if (status) status.textContent = tr('儲存失敗');
  toast(`儲存失敗：${message}`, 'error');
}

let previewRefs: CandidateWindowRefs | null = null;

function candidatePreviewState() {
  const language = resolveLanguage(settings.language);
  return {
    head: '',
    body: 'ni hao',
    tail: '',
    language,
    // 預覽也要顯示方案名稱，不然右下角會空一塊。
    schemaName: translateText(displaySchemaName(settings.schema), language),
    page: 0,
    isLastPage: false,
    highlighted: 0,
    selectLabels: ['1', '2', '3', '4'],
    candidates: [
      { text: '你好', comment: 'nǐ hǎo' },
      { text: '妳好', comment: 'nǐ hǎo' },
      { text: '擬好', comment: 'nǐ hǎo' },
      { text: '逆號', comment: 'nì hào' },
    ],
  };
}

function mountCandidatePreview(): void {
  const host = document.querySelector<HTMLElement>('#preview-host');
  if (!host) return;
  const shadow = host.attachShadow({ mode: 'open' });
  // 預覽不需要 fixed：讓候選窗留在卡片裡。
  const override = document.createElement('style');
  override.textContent = ':host { all: initial; } .panel { position: static !important; display: block !important; }';
  previewRefs = createCandidateWindow(shadow);
  shadow.append(override);
  paintCandidatePreview();
}

function paintCandidatePreview(): void {
  if (!previewRefs) return;
  const theme = pendingCandidateTheme ?? settings.candidateTheme;
  // 預覽跟隨「自訂顏色」目前編輯的淺色／深色，才能一邊調深色一邊看結果。
  const palette = resolvePalette(theme, colorEditMode);
  for (const [name, value] of Object.entries(paletteCssVars(palette))) {
    previewRefs.panel.style.setProperty(name, value);
  }
  previewRefs.panel.style.setProperty('--cw-radius', `${theme.radius}px`);
  previewRefs.panel.style.setProperty('--cw-spacing', `${theme.spacing}px`);
  renderCandidateWindow(previewRefs, candidatePreviewState(), {
    layout: settings.candidateLayout,
    showComments: settings.showComments,
    fontSize: settings.fontSize,
    fontFamily: theme.fontFamily,
  });
  previewRefs.panel.dataset.open = 'true';
  previewRefs.bar.hidden = false;
}

/**
 * 拖曳／輸入中的即時預覽：只更新 pendingCandidateTheme 與畫面，
 * 不寫入 storage、不進 undo 歷史。radius／spacing／color 的 input 事件每個
 * tick 都會打進來，直接 saveCandidateTheme 的話一次拖曳就把 30 條 undo
 * 擠光；持久化改掛 change 事件，一次調整＝一條 undo。
 */
function previewCandidateTheme(patch: Partial<CandidateTheme>): void {
  // 使用者又改了 preview：讓先前送出、晚到的 save 回呼不要清掉這份更新的預覽（N3）。
  candidateSaveSeq += 1;
  pendingCandidateTheme = normalizeCandidateTheme({
    ...(pendingCandidateTheme ?? settings.candidateTheme),
    ...patch,
  });
  paintCandidatePreview();
  paintCustomColorCount(pendingCandidateTheme);
}

/**
 * 寫入候選窗主題。走 queueSettings 是為了讓 undo／redo 能救回，
 * 也只有在真正寫入成功後才標記「已儲存」。
 */
function saveCandidateTheme(patch: Partial<CandidateTheme>): Promise<boolean> {
  const seq = ++candidateSaveSeq;
  const next = normalizeCandidateTheme({ ...(pendingCandidateTheme ?? settings.candidateTheme), ...patch });
  pendingCandidateTheme = next;
  paintCandidatePreview();
  return queueSettings({ candidateTheme: next })
    .then(() => {
      if (seq === candidateSaveSeq) {
        pendingCandidateTheme = null;
        paintCandidatePreview();
      }
      paintCustomColorCount(settings.candidateTheme);
      markAppearanceSaved();
      return true;
    })
    .catch((error) => {
      if (seq === candidateSaveSeq) {
        pendingCandidateTheme = null;
        paintCandidatePreview();
      }
      markAppearanceSaveFailed(error);
      return false;
    });
}

/** 切換淺色／深色顏色編輯時，只重畫輸入值與預覽，不重建整個外觀頁。 */
function paintColorInputs(): void {
  const theme = pendingCandidateTheme ?? settings.candidateTheme;
  const palette = resolvePalette(theme, colorEditMode);
  document.querySelectorAll<HTMLInputElement>('[data-color]').forEach((input) => {
    const key = input.dataset.color as keyof CandidateColors | undefined;
    if (!key) return;
    const value =
      colorEditMode === 'dark'
        ? (theme.overridesDark?.[key] ?? palette[key])
        : (theme.overrides[key] ?? palette[key]);
    input.value = toHexInput(value);
  });
  document.querySelectorAll<HTMLButtonElement>('[data-color-mode]').forEach((button) => {
    const active = button.dataset.colorMode === colorEditMode;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  paintCandidatePreview();
}

let schemaYamlView: EditorView | null = null;

type CodeMirrorModules = {
  EditorView: typeof import('codemirror').EditorView;
  // `codemirror` 套件只在型別與執行期重匯 EditorView／basicSetup，
  // EditorSelection 要直接從 @codemirror/state 拿（lockfile 本就有此傳依賴）。
  EditorSelection: typeof import('@codemirror/state').EditorSelection;
  basicSetup: typeof import('codemirror').basicSetup;
  yaml: typeof import('@codemirror/lang-yaml').yaml;
  oneDark: typeof import('@codemirror/theme-one-dark').oneDark;
};

/**
 * CodeMirror 只在「進階」頁的 YAML 編輯器與方案 YAML 對話框用到，但原本是
 * 靜態 import，設定頁一開啟就得多下載／解析兩三百 KB。改成第一次真的要用
 * 編輯器時才載入；載入過就快取在同一個 promise。
 */
let codeMirrorModules: Promise<CodeMirrorModules> | null = null;

function loadCodeMirror(): Promise<CodeMirrorModules> {
  if (!codeMirrorModules) {
    codeMirrorModules = Promise.all([
      import('codemirror'),
      import('@codemirror/state'),
      import('@codemirror/lang-yaml'),
      import('@codemirror/theme-one-dark'),
    ])
      .then(([core, cmState, langYaml, theme]) => ({
        EditorView: core.EditorView,
        EditorSelection: cmState.EditorSelection,
        basicSetup: core.basicSetup,
        yaml: langYaml.yaml,
        oneDark: theme.oneDark,
      }))
      .catch((error) => {
        // 失敗就別快取失敗的 promise，下次開啟再試。
        codeMirrorModules = null;
        throw error;
      });
  }
  return codeMirrorModules;
}

/**
 * 唯讀檢視方案定義檔。內容由 worker 從 librime 的虛擬檔案系統讀出，
 * 所以內建、方案庫下載、自訂方案走同一條路徑，不會出現「這顆看得到、那顆看不到」。
 */
function downloadText(name: string, content: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/yaml;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

async function openSchemaYamlDialog(ids: string[], title: string): Promise<void> {
  if (!ids.length) return;
  document.querySelector('#schema-yaml-dialog')?.remove();
  schemaYamlView?.destroy();
  schemaYamlView = null;

  const dialog = document.createElement('dialog');
  dialog.id = 'schema-yaml-dialog';
  dialog.className = 'dialog schema-yaml-dialog';
  dialog.setAttribute('aria-labelledby', 'schema-yaml-title');
  dialog.innerHTML = `
    <div class="dialog-head">
      <div>
        <h2 id="schema-yaml-title"><span>${escapeHtml(title)}</span> · 方案 YAML</h2>
        <p>這是 librime 實際載入的 <code>.schema.yaml</code>，唯讀。要看自己的 <code>.custom.yaml</code> 請到「進階」。</p>
      </div>
      <button class="btn small ghost" type="button" id="close-yaml-dialog" aria-label="關閉">關閉</button>
    </div>
    <div class="dialog-body">
      <div class="yaml-toolbar">
        <select id="yaml-schema-select" class="schema-select" aria-label="選擇方案">${ids
          .map((id) => `<option value="${escapeHtml(id)}">${escapeHtml(schemaLabel(id))}</option>`)
          .join('')}</select>
        <button class="btn small" type="button" id="download-schema-yaml">下載 .yaml</button>
        <span class="inline-note" id="yaml-schema-note"></span>
      </div>
      <div class="yaml-view" id="yaml-view"></div>
    </div>`;
  document.body.append(dialog);
  dialog.addEventListener('close', () => {
    schemaYamlView?.destroy();
    schemaYamlView = null;
    dialog.remove();
  });
  dialog.querySelector('#close-yaml-dialog')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });

  const select = dialog.querySelector<HTMLSelectElement>('#yaml-schema-select')!;
  const note = dialog.querySelector<HTMLElement>('#yaml-schema-note')!;
  const host = dialog.querySelector<HTMLElement>('#yaml-view')!;

  const load = async (): Promise<void> => {
    note.textContent = '讀取中…';
    try {
      const result = await callEngine<{ name: string; content: string }>('schemaYaml', {
        schemaId: select.value,
      });
      const view = schemaYamlView;
      if (!view) return;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: result.content } });
      note.textContent = `${result.content.split('\n').length} 行`;
      dialog.dataset.fileName = result.name;
    } catch (error) {
      note.textContent = `讀不到：${String(error)}`;
    }
  };

  select.addEventListener('change', () => void load());
  dialog.querySelector('#download-schema-yaml')?.addEventListener('click', () => {
    const view = schemaYamlView;
    if (!view) return;
    const name = dialog.dataset.fileName || `${select.value}.schema.yaml`;
    downloadText(name, view.state.doc.toString());
  });

  dialog.showModal();
  translateDom(dialog, resolveLanguage(settings.language));
  select.focus();

  // 先把對話框畫出來，再等 (或載入) CodeMirror；載入期間使用者已經看得到標題與按鈕。
  let cm: CodeMirrorModules;
  try {
    cm = await loadCodeMirror();
  } catch (error) {
    note.textContent = `編輯器載入失敗：${String(error)}`;
    return;
  }
  if (!dialog.isConnected) return;
  schemaYamlView = new cm.EditorView({
    doc: '',
    extensions: [
      cm.basicSetup,
      ...(resolveUiMode(settings.theme) === 'dark' ? [cm.oneDark] : []),
      cm.yaml(),
      cm.EditorView.editable.of(false),
    ],
    parent: host,
  });
  void load();
}

type ThemeSummaryInput = {
  overrides?: Partial<CandidateColors>;
  overridesDark?: Partial<CandidateColors>;
  fontFamily?: string;
  radius?: number;
  spacing?: number;
};

function themeImportSummary(theme: ThemeSummaryInput): string {
  const colors = Object.keys(theme.overrides ?? {}).length;
  const darkColors = Object.keys(theme.overridesDark ?? {}).length;
  const parts = [`${colors} 個顏色`];
  if (darkColors > 0) parts.push(`深色 ${darkColors} 個顏色`);
  if (theme.fontFamily) parts.push(`字體 ${theme.fontFamily}`);
  if (theme.radius !== undefined && theme.radius !== DEFAULT_CANDIDATE_THEME.radius) parts.push(`圓角 ${theme.radius}px`);
  if (theme.spacing !== undefined && theme.spacing !== DEFAULT_CANDIDATE_THEME.spacing) parts.push(`行距 ${theme.spacing}px`);
  return parts.join('、');
}

function describeThemeYaml(text: string): { ok: boolean; message: string } {
  const result = parseCandidateThemeYaml(text);
  if (result.error || !result.theme) return { ok: false, message: result.error ?? '匯入失敗' };
  const warnings = result.warnings.length ? `（${result.warnings.join('；')}）` : '';
  return { ok: true, message: `讀到 ${themeImportSummary(result.theme)}${warnings}` };
}

function openThemeDialog(mode: 'import' | 'export'): void {
  document.querySelector('#theme-dialog')?.remove();
  const yaml = candidateThemeToRimeYaml(settings.candidateTheme, {
    fontSize: settings.fontSize,
    candidateLayout: settings.candidateLayout,
    inlinePreedit: settings.inlinePreedit,
  });
  const dialog = document.createElement('dialog');
  dialog.id = 'theme-dialog';
  dialog.className = 'dialog';
  dialog.setAttribute('aria-labelledby', 'theme-dialog-title');
  dialog.innerHTML = `
    <div class="dialog-head">
      <div>
        <h2 id="theme-dialog-title">${mode === 'import' ? '匯入 Rime 主題' : '匯出 Rime 主題'}</h2>
        <p>${mode === 'import' ? '只影響候選窗；接受桌面版 Rime 的 style／preset_color_schemes。' : '只含候選窗外觀；會一併帶入字級、排列、行內預編輯給桌面版。Windows 貼進 weasel.custom.yaml、macOS 貼進 squirrel.custom.yaml。完整備份請到「進階 → 備份與還原」。'}</p>
      </div>
      <button class="btn small ghost" type="button" id="close-theme-dialog" aria-label="關閉">關閉</button>
    </div>
    <div class="dialog-body">
      ${
        mode === 'import'
          ? `<div class="theme-file-row">
        <button class="btn small" type="button" id="pick-theme-file">選擇 YAML 檔…</button>
        <input type="file" id="theme-file" accept=".yaml,.yml,text/yaml,application/yaml" hidden />
        <span class="inline-note">或把內容貼在下面</span>
      </div>`
          : ''
      }
      <textarea id="theme-yaml" spellcheck="false" aria-label="Rime 主題 YAML">${mode === 'export' ? escapeHtml(yaml) : ''}</textarea>
      <p class="inline-note" id="theme-dialog-note"></p>
    </div>
    <div class="dialog-foot">
      ${mode === 'import' ? '<button class="btn primary" type="button" id="apply-theme-import">匯入</button>' : '<button class="btn primary" type="button" id="copy-theme-export">複製</button><button class="btn" type="button" id="download-theme-export">下載 .yaml</button>'}
    </div>`;
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove());
  dialog.querySelector('#close-theme-dialog')?.addEventListener('click', () => dialog.close());
  const textarea = dialog.querySelector<HTMLTextAreaElement>('#theme-yaml');
  const note = dialog.querySelector<HTMLElement>('#theme-dialog-note');
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });

  if (mode === 'import') {
    const themeFile = dialog.querySelector<HTMLInputElement>('#theme-file');
    const paintSummary = (): void => {
      const text = textarea?.value ?? '';
      if (!text.trim()) {
        if (note) note.textContent = '選一個 .yaml，或把內容貼在下面。';
        const apply = dialog.querySelector<HTMLButtonElement>('#apply-theme-import');
        if (apply) apply.disabled = true;
        return;
      }
      const summary = describeThemeYaml(text);
      if (note) note.textContent = summary.message;
      const apply = dialog.querySelector<HTMLButtonElement>('#apply-theme-import');
      if (apply) apply.disabled = !summary.ok;
    };
    paintSummary();
    textarea?.addEventListener('input', paintSummary);
    dialog.querySelector('#pick-theme-file')?.addEventListener('click', () => themeFile?.click());
    themeFile?.addEventListener('change', () => {
      const file = themeFile.files?.[0];
      if (!file) return;
      void file
        .text()
        .then((text) => {
          if (textarea) textarea.value = text;
          paintSummary();
          if (note) note.textContent = `${file.name}：${note.textContent ?? ''}`;
        })
        .catch((error) => {
          if (note) note.textContent = `讀取失敗：${String(error)}`;
        });
      themeFile.value = '';
    });
    dialog.querySelector('#apply-theme-import')?.addEventListener('click', () => {
      const result = parseCandidateThemeYaml(textarea?.value ?? '');
      if (result.error || !result.theme) {
        if (note) note.textContent = result.error ?? '匯入失敗';
        announce(result.error ?? '匯入失敗');
        return;
      }
      const patch = result.theme;
      const current = pendingCandidateTheme ?? settings.candidateTheme;
      // overridesDark 只在 patch 真的有深色顏色時合併；沒有就保留目前深色設定，
      // 不能因為匯入一份只有淺色的 YAML 就把深色調整丟掉。
      const merged: Partial<CandidateTheme> = {
        overrides: { ...current.overrides, ...(patch.overrides ?? {}) },
        overridesDark:
          patch.overridesDark !== undefined
            ? { ...(current.overridesDark ?? {}), ...patch.overridesDark }
            : current.overridesDark,
        fontFamily: patch.fontFamily ?? current.fontFamily,
        radius: patch.radius ?? current.radius,
        spacing: patch.spacing ?? current.spacing,
      };
      const nextTheme = normalizeCandidateTheme({ ...current, ...merged });
      const summary = themeImportSummary(nextTheme);
      void saveCandidateTheme(merged).then((ok) => {
        if (!ok) return;
        dialog.close();
        render();
        toast(`已匯入主題：${summary}；可按「另存目前…」保留`);
        announce(`已匯入 Rime 主題：${summary}`);
      });
    });
  } else {
    dialog.querySelector('#copy-theme-export')?.addEventListener('click', () => {
      void navigator.clipboard
        ?.writeText(textarea?.value ?? yaml)
        .then(() => {
          toast('已複製到剪貼簿');
          announce('已複製 Rime 主題 YAML');
        })
        .catch(() => toast('無法存取剪貼簿', 'error'));
    });
    dialog.querySelector('#download-theme-export')?.addEventListener('click', () => {
      const blob = new Blob([textarea?.value ?? yaml], { type: 'text/yaml' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'rime-theme.yaml';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    });
  }
  dialog.showModal();
  translateDom(dialog, resolveLanguage(settings.language));
}

function savedThemeSwatch(theme: CandidateTheme): string {
  const palette = resolvePalette(theme, colorEditMode);
  return `<span class="preset-swatch" style="background:${palette.back}; border-color:${palette.border}" aria-hidden="true">
    <span class="chip" style="background:${palette.hilitedBack}"></span>
    <span class="chip" style="background:${palette.text}"></span>
    <span class="chip" style="background:${palette.comment}"></span>
  </span>`;
}

function savedThemesHtml(): string {
  if (settings.savedThemes.length === 0) {
    return '<p class="inline-note">調整顏色、字體或圓角後，按「另存目前…」建立自己的主題；之後可以一鍵套用、更新或刪除。</p>';
  }
  return `<div class="saved-theme-list">${settings.savedThemes
    .map(
      (item) => `<div class="saved-theme-row">
        <button type="button" class="saved-theme-apply" data-apply-theme="${escapeHtml(item.id)}" title="套用「${escapeHtml(item.name)}」">
          ${savedThemeSwatch(item.theme)}
          <span class="saved-theme-copy">
            <strong data-no-i18n>${escapeHtml(item.name)}</strong>
            <small>${customColorCount(item.theme)} 個顏色 · 圓角 ${item.theme.radius}px</small>
          </span>
        </button>
        <span class="saved-theme-actions">
          <button class="btn small ghost" type="button" data-update-theme="${escapeHtml(item.id)}" title="用目前的外觀覆蓋這個主題">更新</button>
          <button class="btn small ghost" type="button" data-delete-theme="${escapeHtml(item.id)}" title="刪除這個主題">刪除</button>
        </span>
      </div>`,
    )
    .join('')}</div>`;
}

async function saveSavedThemes(next: SavedTheme[]): Promise<void> {
  settings = await updateSettings({ savedThemes: next });
}

function renderAppearance(): void {
  const content = el<HTMLDivElement>('#content');
  const theme = pendingCandidateTheme ?? settings.candidateTheme;
  const customCount = customColorCount(theme);
  const palette = resolvePalette(theme, colorEditMode);
  const fontChoices: Array<[string, string]> = [
    ['', '跟隨介面字型'],
    ['system-ui, -apple-system, "Segoe UI", "PingFang TC", "Microsoft JhengHei", sans-serif', '系統無襯線'],
    ['Georgia, "Songti TC", "Noto Serif CJK TC", serif', '系統襯線'],
    ['ui-monospace, SFMono-Regular, Menlo, "Noto Sans Mono CJK TC", monospace', '等寬'],
  ];

  content.innerHTML = `<section class="page-section">
    <div class="card">
      <div class="card-head">
        <div>
          <h2>介面主題</h2>
          <p>設定頁、popup 與快速選單都跟著它；候選窗另有主題。</p>
        </div>
      </div>
      <div class="card-body">
        <div class="setting-row" style="padding-top: 0">
          <div class="setting-copy">
            <span class="label">明暗</span>
            <p>跟隨系統的淺色／深色模式。</p>
          </div>
          <div class="setting-control">
            <div class="segmented" role="group" aria-label="介面明暗">
              <button type="button" data-theme-value="auto" data-setting="theme" data-setting-value="auto" class="${settings.theme === 'auto' ? 'is-active' : ''}" aria-pressed="${settings.theme === 'auto'}">跟隨系統</button>
              <button type="button" data-theme-value="light" data-setting="theme" data-setting-value="light" class="${settings.theme === 'light' ? 'is-active' : ''}" aria-pressed="${settings.theme === 'light'}">淺色</button>
              <button type="button" data-theme-value="dark" data-setting="theme" data-setting-value="dark" class="${settings.theme === 'dark' ? 'is-active' : ''}" aria-pressed="${settings.theme === 'dark'}">深色</button>
            </div>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-copy">
            <span class="label">介面</span>
          </div>
          <div class="setting-control">
            <button class="btn small ghost" type="button" id="reset-interface-look" title="重設介面明暗、候選窗字級、候選排列與顯示候選註解">重設</button>
          </div>
        </div>
      </div>
    </div>

    <div class="appearance-grid">
    <div class="card">
      <div class="card-head">
        <div>
          <h2>候選窗</h2>
          <p>打字時浮在輸入框旁；對應本機 Rime 的 <code>style</code>，可匯出／匯入。</p>
        </div>
        <div class="library-actions">
          <button class="btn small" type="button" id="import-theme">匯入 YAML…</button>
          <button class="btn small" type="button" id="export-theme">匯出 YAML</button>
        </div>
      </div>
      <div class="card-body">
        <div class="preset-grid" role="radiogroup" aria-label="候選窗主題">
          ${CANDIDATE_PRESETS.map((preset) => {
            const swatch = preset.palette[colorEditMode];
            // 只有 preset 決定選中與否；有自訂顏色時 preset 仍然是選中的。
            const active = theme.preset === preset.id;
            return `<button type="button" class="preset-card${active ? ' is-active' : ''}" data-preset="${preset.id}" data-setting="candidateTheme.preset" data-setting-value="${preset.id}" role="radio" aria-checked="${active}" title="${escapeHtml(preset.hint)}">
              <span class="preset-swatch" style="background:${swatch.back}; border-color:${swatch.border}" aria-hidden="true">
                <span class="chip" style="background:${swatch.hilitedBack}"></span>
                <span class="chip" style="background:${swatch.text}"></span>
                <span class="chip" style="background:${swatch.comment}"></span>
              </span>
              <span class="preset-name">${preset.label}</span>
              ${active ? `<span class="preset-custom" data-custom-count ${customCount > 0 ? '' : 'hidden'}>${customCount > 0 ? `已自訂 ${customCount} 色` : ''}</span>` : ''}
            </button>`;
          }).join('')}
        </div>

        <div class="theme-library">
          <div class="theme-library-head">
            <span class="theme-library-title">我的主題 <span class="badge">${settings.savedThemes.length}</span></span>
            <button class="btn small" type="button" id="save-current-theme">另存目前…</button>
          </div>
          ${savedThemesHtml()}
        </div>

        <details class="color-customize">
          <summary>自訂顏色 <span class="badge" data-color-count>${customCount > 0 ? `已自訂 ${customCount} 色` : '9'}</span></summary>
          <p class="inline-note">會覆寫所選主題；按「重設」可回到主題預設值。對應 Rime 的 <code>back_color</code>、<code>text_color</code>、<code>hilited_*</code>。</p>
          <div class="segmented color-mode-switch" role="group" aria-label="編輯淺色或深色顏色">
            <button type="button" data-color-mode="light" class="${colorEditMode === 'light' ? 'is-active' : ''}" aria-pressed="${colorEditMode === 'light'}">淺色</button>
            <button type="button" data-color-mode="dark" class="${colorEditMode === 'dark' ? 'is-active' : ''}" aria-pressed="${colorEditMode === 'dark'}">深色</button>
          </div>
          <div class="color-grid">
          ${CANDIDATE_COLOR_FIELDS.map((field) => {
            const value =
              colorEditMode === 'dark'
                ? (theme.overridesDark?.[field.key] ?? palette[field.key])
                : (theme.overrides[field.key] ?? palette[field.key]);
            return `<label class="color-field">
            <input type="color" data-color="${field.key}" data-setting="candidateTheme.overrides.${field.key}" value="${toHexInput(value)}" aria-label="${field.label}" title="${field.label}（Rime ${field.rime}）" />
            <span class="color-name">${field.label}</span>
            <output>${field.rime}</output>
          </label>`;
          }).join('')}
          </div>
        </details>

        <div class="setting-row">
          <div class="setting-copy">
            <span class="label">候選窗字級</span>
          </div>
          <div class="setting-control">
            <div class="stepper" role="group" aria-label="候選窗字級">
              <button type="button" data-font-step="-1" data-setting="fontSize" aria-label="縮小">−</button>
              <output id="font-size-value">${settings.fontSize}</output>
              <button type="button" data-font-step="1" data-setting="fontSize" aria-label="放大">+</button>
            </div>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-copy">
            <span class="label">候選窗字體</span>
            <p>只影響候選窗，不影響介面。</p>
          </div>
          <div class="setting-control">
            <select class="setting-select" id="candidate-font" data-setting="candidateTheme.fontFamily" aria-label="候選窗字體">
              ${fontChoices.map(([value, label]) => `<option value="${escapeHtml(value)}" ${theme.fontFamily === value ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-copy">
            <span class="label">圓角</span>
          </div>
          <div class="setting-control">
            <div class="range-row">
              <input id="candidate-radius" type="range" min="4" max="20" step="1" value="${theme.radius}" data-setting="candidateTheme.radius" aria-label="候選窗圓角" />
              <output id="candidate-radius-value">${theme.radius}px</output>
            </div>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-copy">
            <span class="label">行距</span>
          </div>
          <div class="setting-control">
            <div class="range-row">
              <input id="candidate-spacing" type="range" min="0" max="12" step="1" value="${theme.spacing}" data-setting="candidateTheme.spacing" aria-label="候選窗行距" />
              <output id="candidate-spacing-value">${theme.spacing}px</output>
            </div>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-copy">
            <label for="candidate-shadow">陰影</label>
          </div>
          <div class="setting-control">
            <label class="switch">
              <input id="candidate-shadow" type="checkbox" data-setting="candidateTheme.shadow" ${theme.shadow ? 'checked' : ''} />
              <span></span>
            </label>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-copy">
            <span class="label">候選排列</span>
          </div>
          <div class="setting-control">${layoutSegmented()}</div>
        </div>
        <div class="setting-row">
          <div class="setting-copy">
            <label for="inline-preedit">行內預編輯</label>
            <p>把組字字串畫在游標旁；不會改寫輸入框。</p>
          </div>
          <div class="setting-control">
            <label class="switch">
              <input id="inline-preedit" type="checkbox" data-setting="inlinePreedit" ${settings.inlinePreedit ? 'checked' : ''} />
              <span></span>
            </label>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-copy">
            <label for="show-code-hints">碼長提示</label>
            <p>在非拼音方案的組字區後面顯示按鍵與碼數；預設關閉。</p>
          </div>
          <div class="setting-control">
            <label class="switch">
              <input id="show-code-hints" type="checkbox" data-setting="showCodeHints" ${settings.showCodeHints ? 'checked' : ''} />
              <span></span>
            </label>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-copy">
            <label for="show-comments">顯示候選註解</label>
            <p>例如拼音或詞頻提示。</p>
          </div>
          <div class="setting-control">
            <label class="switch">
              <input id="show-comments" type="checkbox" data-setting="showComments" ${settings.showComments ? 'checked' : ''} />
              <span></span>
            </label>
          </div>
        </div>
      </div>
    </div>

      <div class="card appearance-preview">
        <div class="card-head">
          <div>
            <h2>預覽 <span id="autosave-status" class="autosave-status" role="status" aria-live="polite"></span></h2>
            <p>切換設定即時更新；這是範例，不能打字。</p>
          </div>
          <button class="btn small ghost" type="button" id="reset-appearance">重設候選窗</button>
        </div>
        <div class="preview-stage">
          <div class="preview-host" id="preview-host"></div>
        </div>
        <div class="preview-caption">
          <span>輸入 <code>nihao</code>，按空白鍵選字。</span>
          <span>Shift 切中／英 · ${escapeHtml(menuHotkeyLabel())} 快速選單</span>
        </div>
      </div>
    </div>
  </section>`;

  mountCandidatePreview();

  document.querySelector<HTMLButtonElement>('#save-current-theme')?.addEventListener('click', async () => {
    const suggested = resolveLanguage(settings.language) === 'en'
      ? `My theme ${settings.savedThemes.length + 1}`
      : localized(`我的主題 ${settings.savedThemes.length + 1}`);
    const name = (await askPrompt('主題名稱', 'Theme name', suggested))?.trim().slice(0, 40);
    if (!name) return;
    const id = typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `theme-${Date.now().toString(36)}`;
    const next: SavedTheme[] = [
      ...settings.savedThemes,
      { id, name, theme: settings.candidateTheme, updatedAt: Date.now() },
    ];
    void saveSavedThemes(next).then(() => {
      renderAppearance();
      toast(`已儲存主題「${name}」`);
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-apply-theme]').forEach((button) => {
    button.addEventListener('click', () => {
      const item = settings.savedThemes.find((theme) => theme.id === button.dataset.applyTheme);
      if (!item) return;
      settings = { ...settings, candidateTheme: item.theme };
      void updateSettings({ candidateTheme: item.theme }).then(() => {
        renderAppearance();
        toast(`已套用「${item.name}」`);
      });
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-update-theme]').forEach((button) => {
    button.addEventListener('click', () => {
      const id = button.dataset.updateTheme;
      const next = settings.savedThemes.map((theme) =>
        theme.id === id ? { ...theme, theme: settings.candidateTheme, updatedAt: Date.now() } : theme,
      );
      void saveSavedThemes(next).then(() => {
        renderAppearance();
        toast('已用目前外觀更新主題');
      });
    });
  });
  document.querySelectorAll<HTMLButtonElement>('[data-delete-theme]').forEach((button) => {
    button.addEventListener('click', async () => {
      const item = settings.savedThemes.find((theme) => theme.id === button.dataset.deleteTheme);
      if (!item) return;
      if (!await askConfirm(`刪除主題「${item.name}」？`, `Delete theme “${item.name}”?`)) return;
      void saveSavedThemes(settings.savedThemes.filter((theme) => theme.id !== item.id)).then(() => {
        renderAppearance();
        toast('已刪除主題');
      });
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-theme-value]').forEach((button) => {
    button.addEventListener('click', async () => {
      const value = button.dataset.themeValue as RimeTheme | undefined;
      if (!value || value === settings.theme) return;
      document.querySelectorAll<HTMLButtonElement>('[data-theme-value]').forEach((item) => {
        const active = item.dataset.themeValue === value;
        item.classList.toggle('is-active', active);
        item.setAttribute('aria-pressed', String(active));
      });
      // 先讓畫面立即反映，寫入成功後再由 storage 的值確認；失敗會回到舊主題。
      document.documentElement.dataset.theme = resolveUiMode(value);
      void queueSettings({ theme: value })
        .then(() => {
          applyUiTheme();
          paintCandidatePreview();
          markAppearanceSaved();
        })
        .catch((error) => {
          applyUiTheme();
          markAppearanceSaveFailed(error);
        });
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((button) => {
    button.addEventListener('click', async () => {
      const preset = button.dataset.preset as CandidatePreset | undefined;
      if (!preset) return;
      const current = pendingCandidateTheme ?? settings.candidateTheme;
      const count = customColorCount(current);
      const samePreset = current.preset === preset;
      if (samePreset && count === 0) return;
      if (count > 0) {
        const label = CANDIDATE_PRESETS.find((item) => item.id === preset)?.label ?? preset;
        const labelEn = translateText(label, 'en');
        const message =
          `切換到「${label}」會清除目前的 ${count} 個自訂顏色（淺色與深色），` +
          `顏色會回到「${label}」的預設值。\n\n確定要切換並清除自訂顏色嗎？`;
        const messageEn =
          `Switching to “${labelEn}” clears the current ${count} custom color${count === 1 ? '' : 's'} (light and dark), ` +
          `and colors return to the “${labelEn}” defaults.\n\nSwitch and clear the custom colors?`;
        if (!await askConfirm(message, messageEn)) return;
      }
      void saveCandidateTheme({ preset, overrides: {}, overridesDark: undefined }).then((ok) => {
        if (ok) render();
      });
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-color-mode]').forEach((button) => {
    button.addEventListener('click', () => {
      const mode: UiMode = button.dataset.colorMode === 'dark' ? 'dark' : 'light';
      if (mode === colorEditMode) return;
      colorEditMode = mode;
      paintColorInputs();
    });
  });

  document.querySelectorAll<HTMLInputElement>('[data-color]').forEach((input) => {
    const key = input.dataset.color as keyof CandidateColors | undefined;
    if (!key) return;
    const buildPatch = (): Partial<CandidateTheme> => {
      const current = pendingCandidateTheme ?? settings.candidateTheme;
      if (colorEditMode === 'dark') {
        // 深色只寫 overridesDark，絕不覆寫淺色的 overrides。
        return { overridesDark: { ...(current.overridesDark ?? {}), [key]: input.value } };
      }
      return { overrides: { ...current.overrides, [key]: input.value } };
    };
    // input：只跑即時預覽，避免每 tick 寫入灌爆 undo 歷史。
    input.addEventListener('input', () => previewCandidateTheme(buildPatch()));
    // change（選色器關閉或輸入框失焦）：真正寫入，一次調整＝一條 undo。
    input.addEventListener('change', () => saveCandidateTheme(buildPatch()));
  });

  document.querySelector<HTMLSelectElement>('#candidate-font')?.addEventListener('change', (event) => {
    const select = event.currentTarget as HTMLSelectElement;
    saveCandidateTheme({ fontFamily: select.value });
  });

  const radius = document.querySelector<HTMLInputElement>('#candidate-radius');
  radius?.addEventListener('input', () => {
    const value = Number(radius.value);
    const output = document.querySelector('#candidate-radius-value');
    if (output) output.textContent = `${value}px`;
    previewCandidateTheme({ radius: value });
  });
  radius?.addEventListener('change', () => saveCandidateTheme({ radius: Number(radius.value) }));

  const spacing = document.querySelector<HTMLInputElement>('#candidate-spacing');
  spacing?.addEventListener('input', () => {
    const value = Number(spacing.value);
    const output = document.querySelector('#candidate-spacing-value');
    if (output) output.textContent = `${value}px`;
    previewCandidateTheme({ spacing: value });
  });
  spacing?.addEventListener('change', () => saveCandidateTheme({ spacing: Number(spacing.value) }));

  document.querySelector<HTMLInputElement>('#candidate-shadow')?.addEventListener('change', (event) => {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    saveCandidateTheme({ shadow: checked });
  });

  bindLayoutButtons();

  document.querySelector<HTMLInputElement>('#show-comments')?.addEventListener('change', (event) => {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    void queueSettings({ showComments: checked })
      .then(() => {
        paintCandidatePreview();
        markAppearanceSaved();
      })
      .catch(markAppearanceSaveFailed);
  });

  document.querySelector<HTMLInputElement>('#inline-preedit')?.addEventListener('change', (event) => {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    void queueSettings({ inlinePreedit: checked })
      .then(() => {
        paintCandidatePreview();
        markAppearanceSaved();
      })
      .catch(markAppearanceSaveFailed);
  });

  document.querySelector<HTMLInputElement>('#show-code-hints')?.addEventListener('change', (event) => {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    void queueSettings({ showCodeHints: checked })
      .then(() => markAppearanceSaved())
      .catch(markAppearanceSaveFailed);
  });

  document.querySelectorAll<HTMLButtonElement>('[data-font-step]').forEach((button) => {
    button.addEventListener('click', () => {
      const step = Number(button.dataset.fontStep);
      const next = Math.max(12, Math.min(18, settings.fontSize + step));
      if (next === settings.fontSize) return;
      const output = document.querySelector<HTMLOutputElement>('#font-size-value');
      if (output) output.textContent = String(next);
      void queueSettings({ fontSize: next })
        .then(() => {
          paintCandidatePreview();
          markAppearanceSaved();
        })
        .catch((error) => {
          if (output) output.textContent = String(settings.fontSize);
          markAppearanceSaveFailed(error);
        });
    });
  });

  document.querySelector('#import-theme')?.addEventListener('click', () => openThemeDialog('import'));
  document.querySelector('#export-theme')?.addEventListener('click', () => openThemeDialog('export'));

  document.querySelector('#reset-appearance')?.addEventListener('click', async () => {
    const message =
      '重設候選窗主題？\n\n' +
      '會重設：自訂顏色（淺色與深色）、候選窗 preset、候選窗字型、圓角、行距與陰影。\n' +
      '不會改動：介面明暗、候選窗字級、候選排列、顯示候選註解。\n\n' +
      '確定要重設嗎？';
    const messageEn =
      'Reset the candidate window look?\n\n' +
      'Resets: custom colors (light and dark), candidate window preset, candidate font, corner radius, line spacing, and shadow.\n' +
      'Keeps: UI mode, candidate font size, candidate layout, and candidate comments.\n\n' +
      'Reset now?';
    if (!await askConfirm(message, messageEn)) return;
    // DEFAULT_CANDIDATE_THEME 沒有 overridesDark 欄位；明確帶 undefined 才會清掉深色調整。
    void saveCandidateTheme({ ...DEFAULT_CANDIDATE_THEME, overridesDark: undefined }).then((ok) => {
      if (!ok) return;
      toast('已還原預設外觀');
      render();
    });
  });

  document.querySelector('#reset-interface-look')?.addEventListener('click', async () => {
    const message =
      '重設介面外觀？\n\n' +
      '會重設：介面明暗（跟隨系統）、候選窗字級（14 px）、候選排列（橫向）、顯示候選註解（開）。\n' +
      '不會改動：候選窗主題與自訂顏色。\n\n' +
      '確定要重設嗎？';
    const messageEn =
      'Reset the interface look?\n\n' +
      'Resets: UI mode (follow system), candidate font size (14 px), candidate layout (horizontal), candidate comments (on).\n' +
      'Keeps: candidate theme and custom colors.\n\n' +
      'Reset now?';
    if (!await askConfirm(message, messageEn)) return;
    void queueSettings(DEFAULT_INTERFACE_RESET)
      .then(() => {
        applyUiTheme();
        paintCandidatePreview();
        toast('已重設介面外觀');
        render();
      })
      .catch(markAppearanceSaveFailed);
  });

  // 外觀沒有「儲存」按鈕，改為每次成功寫入後在預覽標題顯示已儲存。
  const savedStatus = document.querySelector<HTMLElement>('#autosave-status');
  if (savedStatus && Date.now() < appearanceSavedUntil) savedStatus.textContent = tr('已儲存');
  paintCustomColorCount(pendingCandidateTheme ?? theme);
}

const DEFAULT_INTERFACE_RESET: Partial<RimeSettings> = {
  theme: 'auto',
  fontSize: 14,
  candidateLayout: 'horizontal',
  showComments: true,
};

function menuHotkeyLabel(): string {
  return settings.menuHotkey === 'off' ? '（已關閉）' : settings.menuHotkey === 'f4' ? 'F4' : settings.menuHotkey === 'ctrl-backquote' ? 'Ctrl + `' : 'Ctrl + ` / F4';
}

function toHexInput(color: string): string {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color;
  if (/^#[0-9a-f]{3}$/i.test(color)) {
    return `#${color
      .slice(1)
      .split('')
      .map((ch) => ch + ch)
      .join('')}`;
  }
  return '#ffffff';
}

function normalizeDomain(raw: string): string {
  let value = raw.trim();
  if (!value) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `https://${value}`;
  try {
    const url = new URL(value);
    return url.hostname.toLowerCase().replace(/^\.+|\.+$/g, '');
  } catch {
    return raw.trim().toLowerCase().replace(/^\.+|\.+$/g, '');
  }
}

type DomainCheck = { ok: true; domain: string } | { ok: false; error: string };

/** 網站方案規則可帶路徑前綴：example.com/docs 或 example.com/wiki/*。 */
function normalizeSiteRule(raw: string): string {
  const { host, path } = splitSiteRule(raw);
  if (!host) return '';
  return `${host}${path}`;
}

function validateSiteRule(raw: string): DomainCheck {
  const rule = normalizeSiteRule(raw);
  if (!rule) return { ok: false, error: '請輸入網域，例如 example.com 或 example.com/docs' };
  const { host, path } = splitSiteRule(rule);
  // 只允許開頭的 `*.`；`*` 出現在其他地方幾乎都是打錯。
  const wildcard = host.startsWith('*.');
  const base = wildcard ? host.slice(2) : host;
  if (!/^[a-z0-9.-]+$/.test(base)) {
    return { ok: false, error: '網域只能包含英文字母、數字、連字號與句點（子網域請寫 *.example.com）' };
  }
  if (base.startsWith('.') || base.endsWith('.') || base.includes('..')) {
    return { ok: false, error: '網域格式不正確，例如 example.com' };
  }
  if (!base.includes('.')) return { ok: false, error: '請輸入完整網域，例如 example.com' };
  if (path && !/^\/[^\s]*$/.test(path)) return { ok: false, error: '路徑要以 / 開頭，且不能有空白' };
  return { ok: true, domain: rule };
}

function validateDomain(raw: string): DomainCheck {
  const domain = normalizeDomain(raw);
  if (!domain) return { ok: false, error: '請輸入網域，例如 example.com' };
  if (!/^[a-z0-9.-]+$/.test(domain) || domain.includes('*')) {
    return { ok: false, error: '網域只能包含英文字母、數字、連字號與句點' };
  }
  if (domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) {
    return { ok: false, error: '網域格式不正確，例如 example.com' };
  }
  if (!domain.includes('.')) return { ok: false, error: '請輸入完整網域，例如 example.com' };
  return { ok: true, domain };
}

async function saveBlacklist(domains: string[]): Promise<void> {
  settings = { ...settings, blacklist: domains };
  await updateSettings({ blacklist: domains });
}

async function saveCodeModeSites(next: string[]): Promise<void> {
  settings = await updateSettings({ codeModeSites: next });
  toast(next.length ? `程式碼模式：${next.length} 個網站` : '已清空程式碼模式網站');
}

async function saveSiteSchemas(siteSchemas: Record<string, string>): Promise<void> {
  settings = { ...settings, siteSchemas };
  await updateSettings({ siteSchemas });
  toast('已更新這個網站的方案');
}

type SiteEntry = { domain: string; isDefault: boolean };

function siteEntries(): SiteEntry[] {
  const query = siteQuery.trim().toLowerCase();
  return settings.blacklist
    .map((domain) => ({ domain, isDefault: DEFAULT_BLACKLIST.includes(domain) }))
    .filter(({ domain }) => !query || domain.toLowerCase().includes(query))
    .sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      return a.domain.localeCompare(b.domain, 'en');
    });
}

function siteRow(domain: string): string {
  if (editingSite === domain) {
    return `<div class="site-row is-editing" role="listitem" data-domain="${escapeHtml(domain)}">
      <span class="site-globe" aria-hidden="true">◎</span>
      <form class="site-edit" data-edit-form>
        <input type="text" value="${escapeHtml(domain)}" aria-label="編輯網域" autocomplete="off" spellcheck="false" />
        <button class="btn small primary" type="submit">儲存</button>
        <button class="btn small ghost" type="button" data-cancel-edit>取消</button>
      </form>
    </div>`;
  }
  return `<div class="site-row" role="listitem" data-domain="${escapeHtml(domain)}">
    <span class="site-globe" aria-hidden="true">◎</span>
    <div class="site-main">
      <span class="site-domain" data-no-i18n>${escapeHtml(domain)}</span>
    </div>
    <div class="site-actions">
      <button class="site-action" type="button" data-edit-site="${escapeHtml(domain)}" aria-label="編輯 ${escapeHtml(domain)}">編輯</button>
      <button class="site-action danger" type="button" data-remove-site="${escapeHtml(domain)}" aria-label="移除 ${escapeHtml(domain)}">移除</button>
    </div>
  </div>`;
}

function updateSiteCount(): void {
  const count = document.querySelector<HTMLElement>('#site-count');
  if (count) count.textContent = String(settings.blacklist.length);
}

async function addBlacklistDomain(raw: string): Promise<void> {
  const result = validateDomain(raw);
  if (!result.ok) {
    toast(result.error, 'error');
    return;
  }
  if (settings.blacklist.includes(result.domain)) {
    toast(`${result.domain} 已在名單中`);
    return;
  }
  await saveBlacklist([...settings.blacklist, result.domain]);
  toast(`已排除 ${result.domain}`);
  render();
}

async function addCurrentSite(): Promise<void> {
  // 取「目前分頁」，不是任意一個 http 分頁：在設定頁按這個按鈕時，
  // 使用者期待的是他剛剛在看的那個網站。
  const extensionRoot = browser.runtime.getURL('/');
  const tabs = await browser.tabs.query({ active: true });
  const candidates = tabs.filter((tab) => tab.url && /^https?:/i.test(tab.url) && !tab.url.startsWith(extensionRoot));
  if (candidates.length === 0) {
    toast('找不到可加入的網站分頁。請先切到要排除的網站，或直接輸入網域。', 'error');
    return;
  }
  if (candidates.length > 1) {
    toast('同時有多個視窗。請切到要排除的網站再按一次，或直接輸入網域。', 'error');
    return;
  }
  const target = candidates[0];
  if (!target?.url) return;
  await addBlacklistDomain(target.url);
}

async function removeSite(domain: string): Promise<void> {
  const index = settings.blacklist.indexOf(domain);
  if (index < 0) return;
  await saveBlacklist(settings.blacklist.filter((item) => item !== domain));
  if (editingSite === domain) editingSite = null;
  renderSites();
  toast(`已移除 ${domain}`, 'ok', {
    label: '復原',
    run: () => {
      if (settings.blacklist.includes(domain)) return;
      const next = [...settings.blacklist];
      next.splice(Math.min(index, next.length), 0, domain);
      void saveBlacklist(next).then(() => {
        renderSites();
        toast(`已還原 ${domain}`);
      });
    },
  });
}

async function renameSite(from: string, raw: string): Promise<void> {
  const result = validateDomain(raw);
  if (!result.ok) {
    toast(result.error, 'error');
    return;
  }
  const to = result.domain;
  if (to === from) {
    editingSite = null;
    renderSiteList();
    return;
  }
  if (settings.blacklist.includes(to)) {
    toast(`${to} 已在名單中`, 'error');
    return;
  }
  await saveBlacklist(settings.blacklist.map((item) => (item === from ? to : item)));
  editingSite = null;
  renderSiteList();
  updateSiteCount();
  toast(`已更新為 ${to}`);
}

interface SchemaChoice {
  id: string;
  label: string;
  custom: boolean;
}

/**
 * 網站規則可選的方案：catalog 已安裝方案＋自訂方案。
 *
 * 自訂方案不在 SCHEMA_CATALOG，必須從 customSchemas 補進來；目前方案
 * 若尚未載入 catalog／customSchemas，也要補一個選項，否則選單會顯示空白。
 */
function schemaChoices(): SchemaChoice[] {
  const choices: SchemaChoice[] = installedCatalog(false).map((schema) => ({
    id: schema.id,
    label: schema.label,
    custom: false,
  }));
  const seen = new Set(choices.map((choice) => choice.id));
  for (const entry of customSchemas) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    choices.push({ id: entry.id, label: entry.name, custom: true });
  }
  if (settings.schema && !seen.has(settings.schema)) {
    choices.push({
      id: settings.schema,
      label: displaySchemaName(settings.schema),
      custom: !schemaMeta(settings.schema),
    });
  }
  return choices;
}

function schemaOptionHtml(choice: SchemaChoice, selected = false): string {
  return `<option value="${escapeHtml(choice.id)}"${selected ? ' selected' : ''}${choice.custom ? ' data-no-i18n' : ''}>${escapeHtml(choice.label)}</option>`;
}

function siteSchemaRows(): string {
  const entries = Object.entries(settings.siteSchemas).sort(([a], [b]) => a.localeCompare(b, 'en'));
  if (entries.length === 0) {
    return '<p class="site-empty">目前沒有網站專屬方案。所有網站都跟隨全域方案。</p>';
  }
  const choices = schemaChoices();
  return `<div class="site-rules">${entries
    .map(
      ([domain, schemaId]) => `<div class="site-rule" data-rule="${escapeHtml(domain)}">
        <span class="site-domain" data-no-i18n>${escapeHtml(domain)}</span>
        <select data-rule-schema="${escapeHtml(domain)}" aria-label="${escapeHtml(domain)} 使用的方案">
          <option value="">跟隨全域（${escapeHtml(displaySchemaName(settings.schema))}）</option>
          ${choices.map((choice) => schemaOptionHtml(choice, choice.id === schemaId)).join('')}
        </select>
        <button class="site-action danger" type="button" data-remove-rule="${escapeHtml(domain)}" aria-label="移除 ${escapeHtml(domain)} 的方案規則">移除</button>
      </div>`,
    )
    .join('')}</div>`;
}

function renderSiteList(): void {
  const list = document.querySelector<HTMLElement>('#site-list');
  if (!list) return;
  const entries = siteEntries();
  if (entries.length === 0) {
    list.innerHTML = settings.blacklist.length
      ? `<p class="site-empty">沒有符合「${escapeHtml(siteQuery.trim())}」的網域。<button class="text-link" type="button" data-clear-site-filter>清除篩選</button></p>`
      : '<p class="site-empty">目前沒有排除的網站。所有網站都會啟用流雲。</p>';
    list.querySelector<HTMLButtonElement>('[data-clear-site-filter]')?.addEventListener('click', () => {
      siteQuery = '';
      const filter = document.querySelector<HTMLInputElement>('#site-filter');
      if (filter) filter.value = '';
      renderSiteList();
    });
    return;
  }

  // 有篩選條件時只給一份平面清單；平常分成「預設／自訂」，讓使用者一眼看出
  // 哪些是自己加的、哪些是擴充帶來的。
  const groups: { title: string; entries: SiteEntry[] }[] = siteQuery.trim()
    ? [{ title: '', entries }]
    : [
        { title: '預設', entries: entries.filter((entry) => entry.isDefault) },
        { title: '自訂', entries: entries.filter((entry) => !entry.isDefault) },
      ];

  list.innerHTML = groups
    .filter((group) => group.entries.length > 0)
    .map(
      (group) => `${group.title ? `<div class="site-group-title" role="presentation">${group.title} <span class="badge">${group.entries.length}</span></div>` : ''}
      <div class="site-group" role="group" aria-label="${group.title || '排除網站'}">${group.entries.map((entry) => siteRow(entry.domain)).join('')}</div>`,
    )
    .join('');

  list.querySelectorAll<HTMLButtonElement>('[data-edit-site]').forEach((button) => {
    button.addEventListener('click', () => {
      editingSite = button.dataset.editSite ?? null;
      renderSiteList();
      window.requestAnimationFrame(() => {
        const input = document.querySelector<HTMLInputElement>('.site-edit input');
        input?.focus();
        input?.select();
      });
    });
  });

  list.querySelectorAll<HTMLButtonElement>('[data-remove-site]').forEach((button) => {
    button.addEventListener('click', () => void removeSite(button.dataset.removeSite ?? ''));
  });

  list.querySelectorAll<HTMLButtonElement>('[data-cancel-edit]').forEach((button) => {
    button.addEventListener('click', () => {
      editingSite = null;
      renderSiteList();
    });
  });

  const form = list.querySelector<HTMLFormElement>('[data-edit-form]');
  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = form.querySelector<HTMLInputElement>('input');
    const domain = form.closest<HTMLElement>('[data-domain]')?.dataset.domain ?? '';
    void renameSite(domain, input?.value ?? '');
  });
  form?.querySelector('input')?.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    editingSite = null;
    renderSiteList();
  });
}

function importSites(): void {
  const picker = document.createElement('input');
  picker.type = 'file';
  picker.accept = '.json,application/json,.txt,text/plain';
  picker.addEventListener('change', () => {
    const file = picker.files?.[0];
    if (!file) return;
    void file
      .text()
      .then(async (text) => {
        const parsed: unknown = JSON.parse(text);
        const rawList = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object' && Array.isArray((parsed as { blacklist?: unknown }).blacklist)
            ? (parsed as { blacklist: unknown[] }).blacklist
            : null;
        if (!rawList) throw new Error('格式應為網域陣列，或 {"blacklist": [...]}');
        const next = [...settings.blacklist];
        let added = 0;
        for (const entry of rawList) {
          const result = validateDomain(String(entry));
          if (result.ok && !next.includes(result.domain)) {
            next.push(result.domain);
            added += 1;
          }
        }
        await saveBlacklist(next);
        renderSites();
        toast(added ? `已匯入 ${added} 個網域` : '沒有新的網域可匯入');
      })
      .catch((error) => toast(`匯入失敗：${error instanceof Error ? error.message : String(error)}`, 'error'));
  });
  picker.click();
}

function exportSites(): void {
  const payload = JSON.stringify({ blacklist: settings.blacklist }, null, 2);
  const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'rime-excluded-sites.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast('已匯出排除名單');
}

/** 只匯出「網站 → 方案」這一組規則；設定備份會包含它，但這裡可以單獨帶走。 */
function exportSiteSchemas(): void {
  const count = Object.keys(settings.siteSchemas).length;
  if (count === 0) {
    toast('目前沒有網站方案規則可匯出');
    return;
  }
  const payload = JSON.stringify({ siteSchemas: settings.siteSchemas }, null, 2);
  const url = URL.createObjectURL(new Blob([payload], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'rime-site-schemes.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast(`已匯出 ${count} 條網站方案規則`);
}

function importSiteSchemas(): void {
  document.querySelector<HTMLInputElement>('#site-schemas-file')?.click();
}

async function applySiteSchemasFile(file: File): Promise<void> {
  try {
    const parsed: unknown = JSON.parse(await file.text());
    const raw =
      parsed && typeof parsed === 'object' && 'siteSchemas' in parsed
        ? (parsed as { siteSchemas?: unknown }).siteSchemas
        : parsed;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('格式應為 {"siteSchemas": {"example.com": "luna_pinyin"}} 或直接一個對照表');
    }
    const next = { ...settings.siteSchemas };
    let added = 0;
    let skipped = 0;
    for (const [rule, value] of Object.entries(raw as Record<string, unknown>)) {
      const checked = validateSiteRule(rule);
      const schemaId = typeof value === 'string' ? value : '';
      if (!checked.ok || !isSchemaInstalled(schemaId)) {
        skipped += 1;
        continue;
      }
      if (next[checked.domain] !== schemaId) {
        next[checked.domain] = schemaId;
        added += 1;
      }
    }
    if (added === 0) {
      toast(skipped ? `沒有可用的規則（${skipped} 條格式不符或方案未安裝）` : '沒有新的規則可匯入');
      return;
    }
    await saveSiteSchemas(next);
    renderSites();
    toast(`已匯入 ${added} 條規則${skipped ? `，略過 ${skipped} 條` : ''}`);
  } catch (error) {
    toast(`匯入失敗：${String(error)}`, 'error');
  }
}

function renderSites(): void {
  const content = el<HTMLDivElement>('#content');
  const siteChoices = schemaChoices();
  content.innerHTML = `<section class="page-section">
    <div class="card">
      <div class="card-head">
        <h2>在這些網站停用流雲 <span class="badge" id="site-count" aria-live="polite">${settings.blacklist.length}</span></h2>
        <p>符合網域或子網域時，流雲不攔任何按鍵，這些網站會先用回你原本的輸入法。</p>
      </div>
      <div class="card-body">
        <form class="inline-form" id="add-site">
          <input id="site-input" type="text" placeholder="example.com" autocomplete="off" spellcheck="false" aria-label="要排除的網域" />
          <button class="btn primary" type="submit">加入</button>
        </form>
        <div class="site-toolbar">
          <input id="site-filter" class="site-filter" type="search" placeholder="篩選網域…" autocomplete="off" spellcheck="false" aria-label="篩選排除名單" value="${escapeHtml(siteQuery)}" />
          <span class="spacer"></span>
          <button class="btn small" type="button" id="add-current-site" aria-describedby="add-current-note">加入目前分頁</button>
          <button class="btn small" type="button" id="import-sites">匯入</button>
          <button class="btn small" type="button" id="export-sites">匯出</button>
          ${settings.blacklist.length ? '<button class="btn small ghost" type="button" id="reset-sites">清空名單</button>' : ''}
        </div>
        <div class="site-list" id="site-list" role="list" aria-label="排除網站清單"></div>
        <p class="action-note" id="add-current-note">一個網域含所有子網域；預設不排除任何網站。設定頁不是網站分頁，請用工具列 popup。</p>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2 class="card-head-title">網站輸入方案 <span class="badge">${Object.keys(settings.siteSchemas).length}</span></h2>
        <p>這些網站固定用指定方案；在 popup 改方案會清掉該站覆寫。</p>
      </div>
      <div class="card-body">
        ${siteSchemaRows()}
        <div class="site-toolbar">
          <span class="inline-note">規則存在設定裡（開啟同步會一起同步）；也可以只匯出這一組給其他裝置。</span>
          <span class="spacer"></span>
          <button class="btn small" type="button" id="import-site-schemas">匯入規則</button>
          <button class="btn small" type="button" id="export-site-schemas">匯出規則</button>
          <input type="file" id="site-schemas-file" accept=".json,application/json" hidden />
        </div>
        <form class="inline-form" id="add-site-schema">
          <input id="site-schema-domain" type="text" placeholder="example.com、*.example.com 或 example.com/docs" autocomplete="off" spellcheck="false" aria-label="要指定輸入方案的網域或路徑" />
          <select id="site-schema-value" aria-label="這個網域使用的輸入方案">
            ${siteChoices.map((choice) => schemaOptionHtml(choice)).join('')}
          </select>
          <button class="btn primary" type="submit">加入</button>
        </form>
        <p class="action-note">
          <span>例：example.com 固定用速成（含子網域）。</span>
          <span>*.example.com 只套用子網域。</span>
          <span>example.com/docs 只套用在該路徑。</span>
          <span>路徑可用 * 跨段（例：example.com/wiki/*）。</span>
        </p>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2 class="card-head-title">程式碼模式 <span class="badge">${settings.codeModeSites.length} 個網站</span></h2>
        <p>這些網站把 Tab、翻頁鍵與標點交還編輯器；不是關掉中文輸入，只是不攔那些鍵。</p>
      </div>
      <div class="card-body">
        ${
          settings.codeModeSites.length
            ? `<div class="code-chips">${settings.codeModeSites
                .map(
                  (domain) => `<span class="code-chip">
                    <span class="code-chip-dot" aria-hidden="true"></span>
                    <span class="code-chip-name" data-no-i18n>${escapeHtml(domain)}</span>
                    <button type="button" class="code-chip-remove" data-remove-code="${escapeHtml(domain)}" aria-label="從程式碼模式移除 ${escapeHtml(domain)}" title="移除">×</button>
                  </span>`,
                )
                .join('')}</div>`
            : '<p class="empty-note">目前沒有網站。常見編輯器已幫你加入過；如果清空了，可以在下面重新加。</p>'
        }
        <form class="inline-form" id="add-code-site">
          <input id="code-site-input" type="text" placeholder="example.com" autocomplete="off" spellcheck="false" aria-label="要啟用程式碼模式的網域" />
          <button class="btn primary" type="submit">加入</button>
        </form>
        <p class="action-note">按 × 移除；例：vscode.dev、codepen.io。只影響按鍵轉送，不會停用中文輸入。</p>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2>什麼時候該在這裡停用流雲？</h2>
      </div>
      <div class="card-body">
        <div class="setting-row" style="padding-top: 0">
          <div class="setting-copy">
            <span class="label">畫布型編輯器</span>
            <p>Figma 畫布沒有原生輸入欄位；Docs、Word、vscode.dev、Monaco 等已支援。</p>
          </div>
        </div>
        <div class="setting-row">
          <div class="setting-copy">
            <span class="label">快捷鍵衝突</span>
            <p>少數網站（例如某些網頁 IDE 或遊戲）會自訂大量按鍵；若輸入法與它的快捷鍵打架，再把該網域加入。</p>
          </div>
        </div>
      </div>
    </div>
  </section>`;

  renderSiteList();

  const form = document.querySelector<HTMLFormElement>('#add-site');
  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = document.querySelector<HTMLInputElement>('#site-input');
    void addBlacklistDomain(input?.value ?? '');
  });

  document.querySelector<HTMLInputElement>('#site-filter')?.addEventListener('input', (event) => {
    siteQuery = (event.currentTarget as HTMLInputElement).value;
    renderSiteList();
  });

  document.querySelector<HTMLButtonElement>('#add-current-site')?.addEventListener('click', () => {
    void addCurrentSite();
  });
  document.querySelector<HTMLButtonElement>('#import-sites')?.addEventListener('click', () => importSites());
  document.querySelector<HTMLButtonElement>('#export-sites')?.addEventListener('click', () => exportSites());
  document
    .querySelector<HTMLButtonElement>('#export-site-schemas')
    ?.addEventListener('click', () => exportSiteSchemas());
  document
    .querySelector<HTMLButtonElement>('#import-site-schemas')
    ?.addEventListener('click', () => importSiteSchemas());
  document.querySelector<HTMLInputElement>('#site-schemas-file')?.addEventListener('change', (event) => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (file) void applySiteSchemasFile(file);
  });

  document.querySelector<HTMLFormElement>('#add-site-schema')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const domainInput = document.querySelector<HTMLInputElement>('#site-schema-domain');
    const schemaSelect = document.querySelector<HTMLSelectElement>('#site-schema-value');
    const checked = validateSiteRule(domainInput?.value ?? '');
    if (!checked.ok) {
      toast(checked.error, 'error');
      return;
    }
    const domain = checked.domain;
    const schemaId = schemaSelect?.value ?? '';
    if (!schemaId) return;
    void saveSiteSchemas({ ...settings.siteSchemas, [domain]: schemaId }).then(() => renderSites());
  });

  content.querySelectorAll<HTMLSelectElement>('[data-rule-schema]').forEach((select) => {
    select.addEventListener('change', () => {
      const domain = select.dataset.ruleSchema ?? '';
      const siteSchemas = { ...settings.siteSchemas };
      if (select.value) siteSchemas[domain] = select.value;
      else delete siteSchemas[domain];
      void saveSiteSchemas(siteSchemas).then(() => renderSites());
    });
  });

  content.querySelectorAll<HTMLButtonElement>('[data-remove-rule]').forEach((button) => {
    button.addEventListener('click', () => {
      const domain = button.dataset.removeRule ?? '';
      const siteSchemas = { ...settings.siteSchemas };
      delete siteSchemas[domain];
      void saveSiteSchemas(siteSchemas).then(() => renderSites());
    });
  });

  document.querySelector<HTMLFormElement>('#add-code-site')?.addEventListener('submit', (event) => {
    event.preventDefault();
    const input = document.querySelector<HTMLInputElement>('#code-site-input');
    const domain = normalizeDomain(input?.value ?? '');
    if (!domain) {
      toast('請輸入網域，例如 codepen.io', 'error');
      return;
    }
    void saveCodeModeSites([...settings.codeModeSites, domain]).then(() => renderSites());
  });
  content.querySelectorAll<HTMLButtonElement>('[data-remove-code]').forEach((button) => {
    button.addEventListener('click', () => {
      const domain = button.dataset.removeCode ?? '';
      void saveCodeModeSites(settings.codeModeSites.filter((item) => item !== domain)).then(() => renderSites());
    });
  });

  document.querySelector<HTMLButtonElement>('#reset-sites')?.addEventListener('click', () => {
    const previous = settings.blacklist;
    if (previous.length === 0) return;
    void saveBlacklist([]).then(() => {
      editingSite = null;
      siteQuery = '';
      renderSites();
      toast(`已清空 ${previous.length} 個網站`, 'ok', {
        label: '復原',
        run: () => {
          void saveBlacklist(previous).then(() => {
            renderSites();
            toast(`已復原 ${previous.length} 個網站`);
          });
        },
      });
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLButtonElement>('.toast-action')?.focus();
      });
    });
  });

  void browser.tabs
    .query({ active: true, currentWindow: true })
    .then(([tab]) => {
      const url = tab?.url ?? '';
      const button = document.querySelector<HTMLButtonElement>('#add-current-site');
      if (!button || /^https?:/i.test(url)) return;
      button.disabled = true;
      button.title = tr('設定頁不是網站分頁；請在目標網站開啟工具列 popup 使用「在此網站停用」。');
    })
    .catch(() => undefined);
}

function configKind(name: string): RimeConfigKind {
  return name === 'default.custom.yaml' ? 'default' : 'schema';
}

function isRawConfig(name: string): boolean {
  if (isThemeConfig(name) || isSharedConfig(name)) return false;
  // Any /rime text file that is not a managed *.custom.yaml is raw. This also
  // covers files created by upload/persist after the tree was built.
  return !name.endsWith('.custom.yaml');
}

/** Read either a managed custom YAML or a raw /rime text file. */
async function readConfigContent(name: string): Promise<string> {
  if (isRawConfig(name)) {
    const read = await callEngine<ConfigRead>('userFileRead', { name });
    return read.content || '';
  }
  // 進階頁顯示檔案真正長怎樣：表單管理的 key 也在裡面，可以直接改。
  // 存檔時再由 syncSettingsFromManagedYaml 把 YAML 的值回寫表單。
  const read = await callEngine<ConfigRead>('configRead', { name });
  return read.content || configTemplate(name);
}

function configTemplate(name: string): string {
  const schema = schemaMeta(name.split('.')[0] ?? '');
  const label = schema ? schema.label : 'Rime';
  return `# ${label} 個人設定
# 修改後按「儲存並部署」才會套用。
# 完整選項請參考 https://rime.im/docs/
# 注意：這個擴充不轉送 Shift／Control／CapsLock 單鍵，
#       ascii_composer/switch_key 這類設定不會生效；切中英請單擊 Shift。
patch:
  # 用上面的「插入片段…」加入方括號換頁、半形標點等範例。
`;
}

function validateConfig(content: string): Validation {
  if (isThemeConfig(activeConfig)) {
    const parsed = parseBrowserThemeYaml(content);
    if (parsed.error) return { tone: 'bad', message: parsed.error };
    const theme = parsed.theme;
    if (!theme) return { tone: 'bad', message: '外觀檔沒有可讀的內容。' };
    const colors = Object.keys(theme.overrides).length;
    return { tone: 'ok', message: `外觀檔語法正確 · ${colors} 個自訂顏色、圓角 ${theme.radius}px、行距 ${theme.spacing}px` };
  }
  if (!content.trim()) return { tone: 'warn', message: '空白設定檔；儲存後會移除自訂內容。' };
  let doc;
  try {
    doc = parseDocument(content, { prettyErrors: true });
  } catch (error) {
    return { tone: 'bad', message: `YAML 無法解析：${String(error)}` };
  }
  if (doc.errors.length > 0) {
    const error = doc.errors[0];
    if (!error) return { tone: 'bad', message: 'YAML 語法錯誤。' };
    const line = error.linePos?.[0]?.line;
    const message = error.message.split('\n')[0] ?? '語法錯誤';
    return { tone: 'bad', message: `YAML 語法錯誤${line ? `（第 ${line} 行）` : ''}：${message}` };
  }
  const value = doc.toJS() as unknown;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { tone: 'bad', message: '最外層必須是 mapping，例如 patch: { ... }。' };
  }
  const patch = (value as Record<string, unknown>).patch;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { tone: 'warn', message: 'patch 目前是空的；儲存時會自動補上表單管理的 key。' };
  }
  return { tone: 'ok', message: `YAML 語法正確 · patch 內有 ${Object.keys(patch).length} 個項目` };
}

const NATIVE_FILE_NAMES = /^(default|[a-z0-9_]+)\.custom\.yaml$/;

function isNativeUserFile(path: string): boolean {
  const parts = path.split('/');
  const name = parts[parts.length - 1] ?? '';
  if (parts.length === 1) return NATIVE_FILE_NAMES.test(name) || name === 'custom_phrase.txt';
  return path.includes('.userdb/') && !path.includes('../');
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * 從剛匯入的 custom YAML／短語回填表單值。
 *
 * 「匯入原生 Rime 設定」與「上傳整份 /rime」共用：表單之後重新部署時會用
 * settings 覆寫 managed key，若不回填，剛匯入的 page_size／字形／短語會被
 * 畫面上的舊值蓋回去。
 */
async function adoptManagedValues(texts: Map<string, string>): Promise<void> {
  const adopted: Partial<RimeSettings> = {};
  const defaultYaml = texts.get('default.custom.yaml');
  if (defaultYaml) {
    try {
      Object.assign(adopted, readDefaultManaged(defaultYaml));
    } catch {
      // 使用者檔案有語法錯誤時保留原檔，讓進階頁去修。
    }
  }
  const schemaYaml = texts.get(`${settings.schema}.custom.yaml`);
  if (schemaYaml) {
    try {
      // 用目前 schema 的定義找 simplification／ascii_mode 索引；只有 id／
      // 讀不到時回 null，readSchemaManaged 就會跳過 switches，只依 opencc_config。
      const indexes = await schemaSwitchIndexes(settings.schema);
      Object.assign(
        adopted,
        readSchemaManaged(schemaYaml, indexes.simplification, indexes.asciiMode),
      );
    } catch {
      // 同上
    }
  }
  const phrase = texts.get('custom_phrase.txt');
  if (typeof phrase === 'string') adopted.customPhraseText = phrase;
  if (Object.keys(adopted).length > 0) settings = await updateSettings(adopted);
}

/** 匯入桌面版 Rime 的使用者資料夾：只取官方使用者資料，逐檔原樣寫入。 */
async function importNativeRime(files: File[]): Promise<void> {
  const payload: { path: string; data: string }[] = [];
  const texts = new Map<string, string>();
  let skipped = 0;
  for (const file of files) {
    const path = ((file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name).replace(/^\/+/, '');
    if (!isNativeUserFile(path)) {
      skipped += 1;
      continue;
    }
    const buffer = new Uint8Array(await file.arrayBuffer());
    payload.push({ path, data: bytesToBase64(buffer) });
    if (!path.includes('/')) texts.set(path, new TextDecoder().decode(buffer));
  }
  if (payload.length === 0) {
    toast('這個資料夾裡沒有可匯入的 Rime 使用者檔案', 'error');
    return;
  }
  const preview = payload.slice(0, 8).map((file) => `· ${file.path}`).join('\n');
  const proceeded = await askConfirm(
    `找到 ${payload.length} 個檔案（略過 ${skipped} 個）：\n${preview}${payload.length > 8 ? `\n…另有 ${payload.length - 8} 個` : ''}\n\n會覆蓋同路徑的使用者檔案，並以你的檔案為準調整表單值，然後重新部署一次。表單管理的 key（page_size、字形等）之後仍會由表單覆寫；不想被覆寫請改在進階頁直接編輯 YAML。`,
    `Found ${payload.length} files (skipped ${skipped}):\n${preview}${payload.length > 8 ? `\n…plus ${payload.length - 8} more` : ''}\n\nFiles at the same paths will be overwritten, form values will follow your files, and the app will deploy once. Form-managed keys (page_size, character forms, etc.) will still be overwritten by the form afterwards; to avoid that, edit the YAML directly on the Advanced page.`,
  );
  if (!proceeded) return;

  try {
    const result = await callEngine<{ written: number }>('userDataImport', { files: payload });
    await adoptManagedValues(texts);

    const releaseDeployLock = await acquireDeployLock();
    if (!releaseDeployLock) {
      toast('另一個設定頁正在部署，請稍候', 'error');
      return;
    }
    try {
      toast(`已匯入 ${result.written} 個檔案，正在部署；所有分頁輸入會暫停…`);
      const deployed = await callEngine<DeployResult>('deploy', { files: [] });
      if (settings.enabled) {
        await callEngine('setIME', { schema: settings.schema }).catch(() => undefined);
        for (const [name, value] of Object.entries(settings.options)) {
          await callEngine('setOption', { option: name, value }).catch(() => undefined);
        }
        await callEngine('setPageSize', { size: settings.pageSize }).catch(() => undefined);
      }
      toast(`已匯入並部署：${deployed.schemas.map((schema) => schema.name).join('、')}`);
    } finally {
      releaseDeployLock();
    }
    await loadUserDataStats();
    await loadCustomPhrases();
  } catch (error) {
    toast(`匯入失敗：${String(error)}`, 'error');
  }
}

/**
 * 備份卡片的按鈕用事件委派：設定頁會因為引擎狀態多次重繪，
 * 直接綁在元素上的 listener 會隨著 innerHTML 被換掉而消失。
 */
let backupWired = false;

function wireBackupDelegates(): void {
  if (backupWired) return;
  backupWired = true;
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const action = target.closest<HTMLElement>('#userdata-export, #userdata-import, #native-import');
    if (!action) return;
    event.preventDefault();
    if (action.id === 'userdata-export') void exportUserData();
    if (action.id === 'userdata-import') document.querySelector<HTMLInputElement>('#userdata-file')?.click();
    if (action.id === 'native-import') document.querySelector<HTMLInputElement>('#native-files')?.click();
  });
  document.addEventListener('change', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement)) return;
    if (input.id === 'userdata-file') {
      const file = input.files?.[0];
      input.value = '';
      if (file) void importUserData(file);
    }
    if (input.id === 'native-files') {
      // 先把 File 複製出來再清 value：清空 input 會讓 FileList 變成空的。
      const files = Array.from(input.files ?? []);
      input.value = '';
      if (files.length > 0) void importNativeRime(files);
    }
  });
}

async function clearUserDictionary(): Promise<void> {
  // 先備份再刪。備份失敗就中止，避免「按了確認才發現來不及」。
  let backup: UserDataExport;
  try {
    backup = await callEngine<UserDataExport>('userDataExport');
    const stamp = new Date().toISOString().slice(0, 10);
    downloadText(`rime-userdata-before-clear-${stamp}.json`, JSON.stringify(backup, null, 2));
  } catch (error) {
    toast(`備份失敗，未清除詞典：${String(error)}`, 'error');
    return;
  }
  const ok = await askConfirm(
    `已先匯出備份（${backup.count} 個檔案，下載資料夾的 rime-userdata-before-clear-*.json）。\n\n` +
      '仍要清除使用者詞典？會刪除 librime 的 *.userdb（學習紀錄、詞頻），保留自訂短語與 custom YAML。\n' +
      '要還原時，用上方「匯入備份」選這份 JSON。',
    `A backup was exported first (${backup.count} files, rime-userdata-before-clear-*.json in your Downloads folder).\n\n` +
      'Clear the user dictionaries anyway? This deletes librime *.userdb files (learning history and word frequencies) but keeps custom phrases and custom YAML.\n' +
      'To restore, use “Import backup” above and select this JSON file.',
  );
  if (!ok) return;
  try {
    const result = (await callEngine('clearUserDict', {})) as { removed?: string[] };
    await callEngine('reload', {}).catch(() => undefined);
    await loadUserDataStats();
    toast(`已清除 ${result.removed?.length ?? 0} 個詞典；備份已下載`);
  } catch (error) {
    toast(`清除失敗：${String(error)}`, 'error');
  }
}

async function loadUserDataStats(attempt = 0): Promise<void> {
  const target = document.querySelector<HTMLElement>('#userdata-stats');
  if (!target) return;
  try {
    const stats = await callEngine<UserDataStats>('userDataStats');
    target.textContent = `${stats.count} 個檔案 · ${formatBytes(stats.size)}`;
  } catch {
    if (attempt < 6) {
      target.textContent = '等待引擎就緒…';
      window.setTimeout(() => void loadUserDataStats(attempt + 1), 1500);
    } else {
      target.textContent = '引擎尚未就緒，請到「診斷」重新啟動引擎後再試';
    }
  }
}

async function exportUserData(): Promise<void> {
  const button = document.querySelector<HTMLButtonElement>('#userdata-export');
  if (button) button.disabled = true;
  try {
    const data = await callEngine<UserDataExport>('userDataExport');
    const includeUserDb = await askConfirm(
      `即將匯出 ${data.count} 個檔案到瀏覽器的下載資料夾。\n\n確定＝包含學習詞典（*.userdb，會記錄你打過的詞）；取消＝只匯出 custom YAML 與短語。\n\n備份是明文 JSON；若下載資料夾會同步到雲端，請自行判斷。`,
      `About to export ${data.count} files to your browser's Downloads folder.\n\nOK = include the learning dictionaries (*.userdb, which record the words you have typed); Cancel = export only custom YAML and phrases.\n\nThe backup is plain-text JSON; use your own judgment if Downloads syncs to the cloud.`,
    );
    const files = includeUserDb ? data.files : data.files.filter((file) => !file.path.includes('.userdb'));
    const stamp = new Date().toISOString().slice(0, 10);
    downloadText(
      `rime-userdata-${stamp}.json`,
      JSON.stringify({ ...data, files, count: files.length, settings }, null, 2),
    );
    toast(`已匯出 ${files.length} 個檔案＋擴充設定（明文 JSON）`);
  } catch (error) {
    toast(`匯出失敗：${String(error)}`, 'error');
  } finally {
    if (button) button.disabled = false;
  }
}

async function importUserData(file: File): Promise<void> {
  let payload: { files?: { path?: string; data?: string }[]; settings?: unknown };
  try {
    payload = JSON.parse(await file.text()) as typeof payload;
  } catch {
    toast('備份檔不是有效的 JSON', 'error');
    return;
  }
  const files = Array.isArray(payload.files) ? payload.files : [];
  const hasSettings = Boolean(payload.settings && typeof payload.settings === 'object');
  if (files.length === 0 && !hasSettings) {
    toast('備份檔裡沒有可還原的檔案或設定', 'error');
    return;
  }
  const parts = [
    files.length ? `${files.length} 個使用者資料檔案` : '',
    hasSettings ? '擴充設定（主題、字級、站點規則等）' : '',
  ].filter(Boolean);
  const partsEn = [
    files.length ? `${files.length} user data file${files.length === 1 ? '' : 's'}` : '',
    hasSettings ? 'extension settings (theme, font size, site rules, etc.)' : '',
  ].filter(Boolean);
  if (
    !await askConfirm(
      `要還原 ${parts.join(' 與 ')}嗎？${files.length ? '同路徑的檔案會被覆蓋。' : ''}`,
      `Restore ${partsEn.join(' and ')}?${files.length ? ' Files at the same paths will be overwritten.' : ''}`,
    )
  ) {
    return;
  }
  try {
    if (hasSettings) {
      await queueSettings(payload.settings as Partial<RimeSettings>);
      settings = await getSettings();
    }
    const result = files.length
      ? await callEngine<{ written: number }>('userDataImport', { files })
      : { written: 0 };
    const phrase = await callEngine<{ content: string }>('userFileRead', { name: 'custom_phrase.txt' });
    await updateSettings({ customPhraseText: phrase.content ?? '' });
    await callEngine('reload').catch(() => undefined);
    if (settings.enabled) {
      await callEngine('setIME', { schema: settings.schema }).catch(() => undefined);
    }
    toast(`已還原 ${result.written} 個檔案${hasSettings ? '與擴充設定' : ''}；custom YAML 請按「儲存並部署」套用`);
    await loadUserDataStats();
    if (hasSettings) render();
  } catch (error) {
    toast(`匯入失敗：${String(error)}`, 'error');
  }
}

/* ------------------------------------------------------------------ *
 * 整份 /rime：下載／上傳一個 JSON 檔案包
 *
 * 和「備份與還原」的差別：
 * - 檔案包 = /rime 下所有使用者檔案（含原始 .cin／schema／dict／lua／json、
 *   opencc、registry、*.userdb），不含擴充設定；排除 build/、sync/ 與 *.bin。
 * - 備份 = 只取 custom YAML、短語、*.userdb，並可一起帶走擴充設定。
 * 匯入只寫檔、不刪檔，所以 build/ 與沒列在包裡的 *.userdb 都會保留。
 * ------------------------------------------------------------------ */

const RIME_BUNDLE_PATH_REASONS: Record<string, string> = {
  'path must be a string': '路徑必須是文字',
  'path is empty': '路徑是空的',
  'path has leading or trailing whitespace': '路徑前後有空白',
  'path must use "/" separators': '路徑要用「/」分隔',
  'path must be relative to /rime': '不能用絕對路徑',
  'absolute Windows path is not allowed': '不能用 Windows 絕對路徑',
  'path contains a control character': '路徑含控制字元',
  'path contains a character that is not allowed in a file name': '檔名含不允許的字元',
  'path contains an empty segment': '路徑有空段',
  'path contains a "." or ".." segment': '路徑含「.」或「..」段',
};

function rimeBundlePathReason(reason: string | undefined): string {
  if (!reason) return '';
  if (RIME_BUNDLE_PATH_REASONS[reason]) return RIME_BUNDLE_PATH_REASONS[reason];
  if (reason.startsWith('path is longer than')) return '路徑太長';
  return reason;
}

function rimeBundleErrorText(error: RimeBundleIssue): string {
  const path = error.path ? `（${error.path}）` : '';
  switch (error.code) {
    case 'invalid-bundle':
      return '檔案不是有效的 /rime 檔案包';
    case 'unsupported-version':
      return `不支援的檔案包版本${error.version === undefined ? '' : `（${error.version}）`}；請用這個版本重新下載`;
    case 'invalid-files':
      return '檔案包缺少 files 陣列';
    case 'empty-bundle':
      return '檔案包裡沒有檔案';
    case 'too-many-files':
      return `檔案數超過上限（${error.limit ?? RIME_BUNDLE_MAX_FILES} 個）`;
    case 'invalid-file':
      return `檔案項目格式不正確${path}`;
    case 'invalid-path':
      return `路徑不安全${path}${error.reason ? `：${rimeBundlePathReason(error.reason)}` : ''}`;
    case 'excluded-path':
      return `檔案包含不匯入的路徑${path}（build/、sync/、.DS_Store 或下載方案二進位）`;
    case 'duplicate-path':
      return `檔案包有重複路徑${path}`;
    case 'invalid-base64':
      return `檔案內容不是有效的 base64${path}`;
    case 'file-too-large':
      return `單檔超過 ${formatBytes(error.limit ?? 0)}${path}`;
    case 'bundle-too-large':
      return `檔案包超過 ${formatBytes(error.limit ?? 0)}；請改用「備份與還原」或先清除詞典`;
    default:
      return '檔案包格式不正確';
  }
}

function setRimeBundleStatus(text: string): void {
  const status = document.querySelector<HTMLElement>('#rime-bundle-status');
  if (status) status.textContent = text;
}

async function exportRimeBundle(): Promise<void> {
  const button = document.querySelector<HTMLButtonElement>('#rime-bundle-export');
  if (button) button.disabled = true;
  const releaseDeployLock = await acquireDeployLock();
  if (!releaseDeployLock) {
    const message = '另一個設定頁正在部署，請稍候再匯出';
    setRimeBundleStatus(message);
    toast(message, 'error');
    if (button) button.disabled = false;
    return;
  }
  setRimeBundleStatus('正在讀取 /rime…');
  try {
    const data = await callEngine<RimeBundleExport>('exportAllFiles');
    const stamp = new Date().toISOString().slice(0, 10);
    downloadText(`rime-all-${stamp}.json`, serializeRimeBundle(buildRimeBundle(data.files, data.exportedAt)));
    const message = `已下載 ${data.count} 個檔案 · ${formatBytes(data.totalBytes)}（明文 JSON）`;
    setRimeBundleStatus(message);
    toast(message);
  } catch (error) {
    const message = `匯出失敗：${String(error)}`;
    setRimeBundleStatus(message);
    toast(message, 'error');
  } finally {
    releaseDeployLock();
    if (button) button.disabled = false;
  }
}

/** 只把會影響表單的頂層文字檔解碼出來；其他檔案原樣交給 worker。 */
function bundleTextFiles(files: RimeBundle['files']): Map<string, string> {
  const texts = new Map<string, string>();
  for (const file of files) {
    if (file.path.includes('/')) continue;
    if (file.path !== 'custom_phrase.txt' && !file.path.endsWith('.custom.yaml')) continue;
    try {
      const bytes = fsBase64ToBytes(file.data);
      // custom YAML／短語都是小檔；過大的內容不解碼，交給進階頁處理。
      if (bytes.length <= 2 * 1024 * 1024) {
        texts.set(file.path, new TextDecoder().decode(bytes));
      }
    } catch {
      // 上面已驗證 base64；這裡只是 defensive，不讓單一檔案擋住匯入。
    }
  }
  return texts;
}

async function importRimeBundle(file: File): Promise<void> {
  if (file.size > RIME_BUNDLE_MAX_JSON_BYTES) {
    const message = `檔案包太大（${formatBytes(file.size)}，上限 ${formatBytes(RIME_BUNDLE_MAX_JSON_BYTES)}）`;
    setRimeBundleStatus(message);
    toast(message, 'error');
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    const message = '檔案包不是有效的 JSON';
    setRimeBundleStatus(message);
    toast(message, 'error');
    return;
  }
  const validation = validateRimeBundle(parsed);
  if (!validation.ok) {
    const message = `無法匯入：${rimeBundleErrorText(validation.error)}`;
    setRimeBundleStatus(message);
    toast(message, 'error');
    return;
  }
  const { files, totalBytes } = validation;
  const preview = files.slice(0, 8).map((entry) => `· ${entry.path}`).join('\n');
  const proceeded = await askConfirm(
    `要匯入整份 /rime 嗎？\n\n${files.length} 個檔案 · ${formatBytes(totalBytes)}\n${preview}${files.length > 8 ? `\n…另有 ${files.length - 8} 個` : ''}\n\n` +
      '會覆蓋同路徑的檔案；包裡沒有的檔案（包含 build/、sync/ 與其他 *.userdb）不會被刪除。\n' +
      '匯入後會自動部署一次，所有分頁輸入暫停約 10–30 秒。表單管理的 key（page_size、字形等）之後仍由表單覆寫；不想被覆寫請到進階頁直接編輯 YAML。',
    `Import the whole /rime bundle?\n\n${files.length} files · ${formatBytes(totalBytes)}\n${preview}${files.length > 8 ? `\n…plus ${files.length - 8} more` : ''}\n\n` +
      'Files at the same paths will be overwritten; files not in the bundle (including build/, sync/ and other *.userdb files) are kept.\n' +
      'The app will deploy once afterwards, pausing typing in all tabs for about 10–30 seconds. Form-managed keys (page_size, character forms, etc.) will still be overwritten by the form afterwards; edit the YAML directly on the Advanced page to avoid that.',
  );
  if (!proceeded) return;
  const button = document.querySelector<HTMLButtonElement>('#rime-bundle-import');
  if (button) button.disabled = true;
  // 先拿部署鎖再寫檔：避免匯入排在某個 deploy 後面，撞上 host 的較短 timeout。
  const releaseDeployLock = await acquireDeployLock();
  if (!releaseDeployLock) {
    const message = '另一個設定頁正在部署，請稍候再匯入';
    setRimeBundleStatus(message);
    toast(message, 'error');
    if (button) button.disabled = false;
    return;
  }
  setRimeBundleStatus('正在寫入 /rime…');
  try {
    // 先讓 worker 寫檔，再回填表單：adoptManagedValues 需要讀剛匯入的
    // schema YAML 才能找對 switches 索引；部署前回填即可，不會被舊值蓋掉。
    const result = await callEngine<{ written: number }>('importAllFiles', { files });
    await adoptManagedValues(bundleTextFiles(files));
    toast(`已匯入 ${result.written} 個檔案，正在部署；所有分頁輸入會暫停…`);
    const deployed = await callEngine<DeployResult>('deploy', { files: [] });
    if (settings.enabled) {
      await callEngine('setIME', { schema: settings.schema }).catch(() => undefined);
      for (const [name, value] of Object.entries(settings.options)) {
        await callEngine('setOption', { option: name, value }).catch(() => undefined);
      }
      await callEngine('setPageSize', { size: settings.pageSize }).catch(() => undefined);
    }
    const message = `已匯入整份 /rime 並部署：${deployed.schemas.map((schema) => schema.name).join('、')}`;
    setRimeBundleStatus(message);
    toast(message);
    await loadUserDataStats();
    await loadCustomPhrases();
    await loadFsTree();
  } catch (error) {
    const message = `匯入失敗：${String(error)}`;
    setRimeBundleStatus(message);
    toast(message, 'error');
  } finally {
    releaseDeployLock();
    if (button) button.disabled = false;
  }
}

/**
 * 檔案包按鈕用事件委派：進階頁會隨引擎狀態重繪，直接綁在按鈕上的 listener
 * 會隨著 innerHTML 被換掉而消失。
 */
let rimeBundleWired = false;

function wireRimeBundle(): void {
  if (rimeBundleWired) return;
  rimeBundleWired = true;
  document.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const action = target.closest<HTMLElement>('#rime-bundle-export, #rime-bundle-import');
    if (!action) return;
    event.preventDefault();
    if (action.id === 'rime-bundle-export') void exportRimeBundle();
    else document.querySelector<HTMLInputElement>('#rime-bundle-file')?.click();
  });
  document.addEventListener('change', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.id !== 'rime-bundle-file') return;
    const file = input.files?.[0];
    // 先取出 File 再清 value：清空 input 會讓 FileList 變成空的。
    input.value = '';
    if (file) void importRimeBundle(file);
  });
}

/* ------------------------------------------------------------------ *
 * 自訂短語：視覺化列表 ↔ 原始文字
 *
 * 兩邊共用同一份 text（textarea 是唯一來源）；列表的新增／編輯／刪除會立刻
 * 寫回 textarea，但和原本一樣要按「儲存」或「儲存並部署」才寫檔／部署。
 * 註解、空行與格式錯誤的行由 src/lib/phrases.ts 原樣保留，列表只顯示有效
 * 短語，錯誤行會在上方提示並可切回原始文字修。
 * ------------------------------------------------------------------ */

let phraseDocument: PhraseDocument | null = null;
let phraseQuery = '';
let phraseEditingLine: number | null = null;

/** 這張卡的新文案不進 i18n.ts（分工上不能改）；英文直接寫在這裡，簡體由 translateText 轉。 */
function phraseText(zh: string, en: string): string {
  return resolveLanguage(settings.language) === 'en' ? en : zh;
}

function phraseEnglishCount(count: number): string {
  return `${count} phrase${count === 1 ? '' : 's'}`;
}

function setPhraseStatus(message: string): void {
  const node = document.querySelector<HTMLElement>('#phrase-status');
  if (node) node.textContent = message;
}

/** textarea 是目前編輯中的唯一來源；列表操作前都先讀它，避免覆蓋手動修改。 */
function currentPhraseSource(): string {
  const editor = document.querySelector<HTMLTextAreaElement>('#phrase-editor');
  return editor?.value ?? phraseDocument?.text ?? '';
}

/**
 * 把整份文字套進 textarea 與列表。列表的所有變更都走這裡，
 * 因此 textarea 與列表永遠同步；實際寫檔仍只發生在「儲存」。
 */
function applyPhraseSource(text: string, options: { revealErrors?: boolean } = {}): PhraseDocument {
  const editor = document.querySelector<HTMLTextAreaElement>('#phrase-editor');
  if (editor) editor.value = text;
  phraseDocument = parsePhraseDocument(text);
  phraseEditingLine = null;
  paintPhraseManager();
  if (options.revealErrors && !phraseDocument.ok) {
    const raw = document.querySelector<HTMLDetailsElement>('#phrase-raw-pane');
    if (raw) raw.open = true;
  }
  return phraseDocument;
}

function phraseRowHtml(entry: PhraseEntry, duplicates: Map<string, number>): string {
  const line = entry.line;
  const duplicate = (duplicates.get(entry.term) ?? 0) > 1;
  if (phraseEditingLine === line) {
    return `<tr class="phrase-row is-editing" data-phrase-line="${line}">
      <td><input class="phrase-edit-input" data-phrase-edit-field="term" data-no-i18n value="${escapeHtml(entry.term)}" aria-label="${escapeHtml(phraseText('詞', 'Phrase'))}" /></td>
      <td><input class="phrase-edit-input" data-phrase-edit-field="code" data-no-i18n value="${escapeHtml(entry.code)}" aria-label="${escapeHtml(phraseText('碼', 'Code'))}" /></td>
      <td><div class="phrase-row-actions">
        <button class="btn small primary" type="button" data-phrase-edit-save="${line}">${phraseText('儲存', 'Save')}</button>
        <button class="btn small ghost" type="button" data-phrase-edit-cancel="${line}">${phraseText('取消', 'Cancel')}</button>
      </div></td>
    </tr>`;
  }
  return `<tr class="phrase-row" data-phrase-line="${line}">
    <td class="phrase-term-cell"><span data-no-i18n>${escapeHtml(entry.term)}</span>${duplicate ? ` <span class="badge warn" title="${escapeHtml(phraseText('同一個詞有多條，Rime 會一起載入', 'This phrase appears more than once; Rime loads all of them'))}">${phraseText('重複', 'duplicate')}</span>` : ''}</td>
    <td class="phrase-code-cell"><code data-no-i18n>${escapeHtml(entry.code)}</code></td>
    <td><div class="phrase-row-actions">
      <button class="btn small ghost" type="button" data-phrase-edit="${line}">${phraseText('編輯', 'Edit')}</button>
      <button class="btn small ghost" type="button" data-phrase-delete="${line}">${phraseText('刪除', 'Delete')}</button>
    </div></td>
  </tr>`;
}

function paintPhraseManager(): void {
  const doc = phraseDocument;
  const entries = doc?.entries ?? [];
  const badge = document.querySelector<HTMLElement>('#phrase-count');
  if (badge) badge.textContent = String(entries.length);

  const query = phraseQuery.trim();
  const normalized = query.toLowerCase();
  const visible = entries.filter((entry) => (
    !normalized
    || entry.term.toLowerCase().includes(normalized)
    || entry.code.toLowerCase().includes(normalized)
    // 正在編輯的那條不要因為搜尋字改變就消失，避免輸入被吃掉。
    || entry.line === phraseEditingLine
  ));

  const rows = document.querySelector<HTMLElement>('#phrase-rows');
  if (rows) {
    const duplicates = duplicateTermCounts(entries);
    rows.innerHTML = visible.length > 0
      ? visible.map((entry) => phraseRowHtml(entry, duplicates)).join('')
      : `<tr class="phrase-empty-row"><td colspan="3">${escapeHtml(
        query
          ? phraseText(`沒有符合「${query}」的短語。`, `No phrase matches “${query}”.`)
          : phraseText('還沒有短語；用下面的表單新增第一條。', 'No phrases yet. Add the first one below.'),
      )}</td></tr>`;
  }

  const countLabel = document.querySelector<HTMLElement>('#phrase-list-count');
  if (countLabel) {
    countLabel.textContent = query
      ? phraseText(`顯示 ${visible.length} / 共 ${entries.length} 條`, `showing ${visible.length} of ${entries.length}`)
      : phraseText(`${entries.length} 條`, phraseEnglishCount(entries.length));
  }

  const warning = document.querySelector<HTMLElement>('#phrase-invalid-note');
  if (warning) {
    if (!doc || doc.ok) {
      warning.hidden = true;
      warning.replaceChildren();
    } else {
      const lineNumbers = doc.errors.map((error) => error.line);
      const shown = lineNumbers.slice(0, 12).join(phraseText('、', ', '))
        + (lineNumbers.length > 12 ? '…' : '');
      const detail = phraseText(
        `第 ${shown} 行格式不正確，已原樣保留、未列入列表。`,
        `Invalid line${lineNumbers.length === 1 ? '' : 's'} ${shown}: kept as-is and not listed.`,
      );
      warning.hidden = false;
      warning.innerHTML = `<span>${escapeHtml(detail)}</span> <button type="button" class="text-link" data-phrase-open-raw>${phraseText('切到原始文字修正', 'Fix in raw text')}</button>`;
    }
  }

  paintPhraseAddHint();
}

/** 新增表單的提示：碼依目前方案拼法；清單已有同詞時提供帶入碼（不是查引擎）。 */
function paintPhraseAddHint(): void {
  const hint = document.querySelector<HTMLElement>('#phrase-add-hint');
  if (!hint) return;
  const term = document.querySelector<HTMLInputElement>('#phrase-add-term')?.value.trim() ?? '';
  const code = document.querySelector<HTMLInputElement>('#phrase-add-code')?.value.trim() ?? '';
  const existing = term && phraseDocument
    ? phraseDocument.entries.find((entry) => entry.term === term)
    : undefined;
  if (existing && !code) {
    hint.innerHTML = `${escapeHtml(phraseText(`清單裡已有「${term}」，碼是 `, `“${term}” is already in the list with code `))}<code data-no-i18n>${escapeHtml(existing.code)}</code>${escapeHtml(phraseText('；', '. '))}<button type="button" class="text-link" data-phrase-fill-code="${escapeHtml(existing.code)}">${phraseText('帶入這個碼', 'Use this code')}</button>`;
    return;
  }
  hint.textContent = phraseText(
    `碼依「${displaySchemaName(settings.schema)}」的拼法（例如拼音 liulanqi）；本頁不會查引擎，請參考該方案的 dict.yaml。`,
    `Codes follow the current scheme “${displaySchemaName(settings.schema)}” (e.g. liulanqi for Pinyin). This page does not query the engine; check the scheme's dict.yaml.`,
  );
}

/** 只在 renderAdvanced() 重建 DOM 後呼叫一次；列表列本身用事件委派。 */
function wirePhraseCard(): void {
  const card = document.querySelector<HTMLElement>('#phrase-card');
  if (!card) return;
  const editor = card.querySelector<HTMLTextAreaElement>('#phrase-editor');
  const search = card.querySelector<HTMLInputElement>('#phrase-search');
  const addForm = card.querySelector<HTMLFormElement>('#phrase-add');
  const termInput = card.querySelector<HTMLInputElement>('#phrase-add-term');
  const codeInput = card.querySelector<HTMLInputElement>('#phrase-add-code');
  const addError = card.querySelector<HTMLElement>('#phrase-add-error');

  editor?.addEventListener('input', () => {
    phraseDocument = parsePhraseDocument(editor.value);
    phraseEditingLine = null;
    paintPhraseManager();
    setPhraseStatus(phraseDocument.ok
      ? phraseText(`${phraseDocument.count} 條（未儲存）`, `${phraseEnglishCount(phraseDocument.count)} (unsaved)`)
      : (phraseDocument.error ?? phraseText('格式不正確', 'Invalid format')));
  });

  search?.addEventListener('input', () => {
    phraseQuery = search.value;
    paintPhraseManager();
  });

  termInput?.addEventListener('input', paintPhraseAddHint);

  addForm?.addEventListener('submit', (event) => {
    event.preventDefault();
    const result = appendPhrase(currentPhraseSource(), termInput?.value ?? '', codeInput?.value ?? '');
    if (!result.ok) {
      if (addError) {
        addError.textContent = result.error;
        addError.hidden = false;
      }
      termInput?.focus();
      return;
    }
    const addedTerm = termInput?.value.trim() ?? '';
    if (addError) {
      addError.hidden = true;
      addError.textContent = '';
    }
    if (termInput) termInput.value = '';
    if (codeInput) codeInput.value = '';
    applyPhraseSource(result.text);
    paintPhraseAddHint();
    setPhraseStatus(phraseText(`已新增「${addedTerm}」；按「儲存」才寫入`, `Added “${addedTerm}”; press Save to write it`));
    termInput?.focus();
  });

  card.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const openRaw = target.closest<HTMLElement>('[data-phrase-open-raw]');
    if (openRaw) {
      const raw = card.querySelector<HTMLDetailsElement>('#phrase-raw-pane');
      if (raw) {
        raw.open = true;
        editor?.focus();
      }
      return;
    }

    const fill = target.closest<HTMLElement>('[data-phrase-fill-code]');
    if (fill) {
      if (codeInput) {
        codeInput.value = fill.dataset.phraseFillCode ?? '';
        codeInput.focus();
        paintPhraseAddHint();
      }
      return;
    }

    const edit = target.closest<HTMLElement>('[data-phrase-edit]');
    if (edit) {
      phraseEditingLine = Number(edit.dataset.phraseEdit);
      paintPhraseManager();
      window.setTimeout(() => {
        card.querySelector<HTMLInputElement>(`tr[data-phrase-line="${phraseEditingLine}"] [data-phrase-edit-field="term"]`)?.focus();
      }, 0);
      return;
    }

    if (target.closest('[data-phrase-edit-cancel]')) {
      phraseEditingLine = null;
      paintPhraseManager();
      return;
    }

    const save = target.closest<HTMLElement>('[data-phrase-edit-save]');
    if (save) {
      const line = Number(save.dataset.phraseEditSave);
      const row = save.closest('tr');
      const term = row?.querySelector<HTMLInputElement>('[data-phrase-edit-field="term"]')?.value ?? '';
      const code = row?.querySelector<HTMLInputElement>('[data-phrase-edit-field="code"]')?.value ?? '';
      const result = updatePhrase(currentPhraseSource(), line, term, code);
      if (!result.ok) {
        toast(result.error, 'error');
        return;
      }
      applyPhraseSource(result.text);
      setPhraseStatus(phraseText(`已更新第 ${line} 行；按「儲存」才寫入`, `Updated line ${line}; press Save to write it`));
      return;
    }

    const remove = target.closest<HTMLElement>('[data-phrase-delete]');
    if (remove) {
      const line = Number(remove.dataset.phraseDelete);
      const before = currentPhraseSource();
      const removed = phraseDocument?.entries.find((entry) => entry.line === line);
      const result = deletePhrase(before, line);
      if (!result.ok) {
        toast(result.error, 'error');
        return;
      }
      applyPhraseSource(result.text);
      setPhraseStatus(removed
        ? phraseText(`已刪除「${removed.term}」；按「儲存」才寫入`, `Deleted “${removed.term}”; press Save to write it`)
        : phraseText('已刪除；按「儲存」才寫入', 'Deleted; press Save to write it'));
      toast(
        phraseText('已從列表移除（尚未儲存）', 'Removed from the list (not saved yet)'),
        'ok',
        {
          label: '復原',
          run: () => {
            // Toast 有 6 秒壽命；期間若又改了列表，復原會蓋掉新變更。
            if (currentPhraseSource() !== result.text) {
              toast(phraseText('列表已有其他變更，這次不復原', 'The list changed; nothing was restored'), 'error');
              return;
            }
            applyPhraseSource(before);
            setPhraseStatus(phraseText('已復原；按「儲存」才寫入', 'Restored; press Save to write it'));
          },
        },
      );
    }
  });

  card.addEventListener('keydown', (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.matches('[data-phrase-edit-field]')) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      input.closest('tr')?.querySelector<HTMLButtonElement>('[data-phrase-edit-save]')?.click();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      phraseEditingLine = null;
      paintPhraseManager();
    }
  });
}

async function loadCustomPhrases(): Promise<void> {
  paintPhraseTargets();
  const editor = document.querySelector<HTMLTextAreaElement>('#phrase-editor');
  if (!editor) return;
  try {
    const file = await callEngine<{ content: string }>('userFileRead', { name: 'custom_phrase.txt' });
    const text = file.content || settings.customPhraseText;
    const doc = applyPhraseSource(text, { revealErrors: true });
    setPhraseStatus(doc.count > 0
      ? phraseText(`已載入 ${doc.count} 條短語`, `Loaded ${phraseEnglishCount(doc.count)}`)
      : phraseText('目前沒有自訂短語', 'No custom phrases yet'));
  } catch (error) {
    applyPhraseSource(settings.customPhraseText, { revealErrors: true });
    setPhraseStatus(phraseText(`讀取失敗：${String(error)}`, `Read failed: ${String(error)}`));
  }
}


function paintPhraseTargets(): void {
  const target = document.querySelector<HTMLElement>('#phrase-targets');
  if (!target) return;
  const plan = phraseDeployPlan();
  const names = plan.targets.map((id) => displaySchemaName(id));
  const scope = settings.customPhraseScope === 'all'
    ? '讓所有已啟用且已安裝的方案讀取'
    : '只讓目前方案讀取';
  const spelling = settings.customPhraseScope === 'all' ? '各方案' : '目前方案';
  target.textContent = plan.targets.length > 0
    ? `${scope}這份短語：${names.join('、')}。內容仍是同一份 custom_phrase.txt，碼要符合${spelling}的拼法。留空再部署會移除這個 translator（只移除我們加的那一項）；沒列到的方案之後部署時會一併清掉舊 patch。`
    : '沒有可部署的方案；留空等於移除自訂短語：會清掉 custom_phrase 的 patch，回到方案原本行為。';
}

async function saveCustomPhrases(deploy: boolean): Promise<void> {
  const editor = document.querySelector<HTMLTextAreaElement>('#phrase-editor');
  const status = document.querySelector<HTMLElement>('#phrase-status');
  if (!editor) return;
  const text = editor.value.replace(/\r\n?/g, '\n');
  const parsed = parsePhraseDocument(text);
  if (!parsed.ok) {
    toast(parsed.error ?? '格式不正確', 'error');
    if (status) status.textContent = parsed.error ?? '格式不正確';
    return;
  }
  try {
    await callEngine('userFileWrite', { name: 'custom_phrase.txt', content: text });
    settings = await updateSettings({ customPhraseText: text });
    // 儲存後把 textarea／列表收斂到寫入內容（例如把匯入的 CRLF 正規化）。
    applyPhraseSource(text);
    if (status) {
      status.textContent = phraseText(
        `已儲存 ${parsed.count} 條短語${deploy ? '，正在部署…' : '（尚未部署，重新部署後生效）'}`,
        `Saved ${phraseEnglishCount(parsed.count)}${deploy ? '; deploying…' : ' (not deployed yet; deploy to apply)'}`,
      );
    }
    if (deploy) {
      await applyNativeSettings();
      if (status) {
        status.textContent = phraseText(
          `${parsed.count} 條短語已部署（套用到 ${phraseDeployTargets().length} 個方案）`,
          `Deployed ${phraseEnglishCount(parsed.count)} to ${phraseDeployTargets().length} scheme${phraseDeployTargets().length === 1 ? '' : 's'}`,
        );
      }
    } else {
      toast('已儲存；部署後生效');
    }
  } catch (error) {
    toast(`儲存失敗：${String(error)}`, 'error');
  }
}

/**
 * 顯示背景同步的最後一次失敗；只讀 storage.local，不在 options 自己觸發同步。
 * 成功推送／拉取後 background 會清掉這個 key，這裡也會跟著隱藏。
 */
async function paintSyncError(): Promise<void> {
  const node = document.querySelector<HTMLElement>('#sync-last-error');
  if (!node) return;
  try {
    const stored = await browser.storage.local.get('syncLastError');
    const value = stored.syncLastError as { at?: unknown; message?: unknown } | undefined;
    const message = typeof value?.message === 'string' ? value.message.trim() : '';
    if (!message) {
      node.hidden = true;
      node.textContent = '';
      return;
    }
    const at = Number(value?.at);
    const time = Number.isFinite(at) && at > 0 ? new Date(at).toLocaleString() : '';
    const text = `上次同步失敗${time ? `（${time}）` : ''}：${message}`;
    node.replaceChildren();
    const label = document.createElement('span');
    label.textContent = text;
    const clear = document.createElement('button');
    clear.type = 'button';
    clear.className = 'text-link';
    clear.textContent = '清除';
    clear.addEventListener('click', () => {
      void browser.storage.local.remove('syncLastError').catch(() => undefined);
      node.hidden = true;
    });
    node.append(label, clear);
    node.hidden = false;
  } catch {
    // 讀不到同步錯誤只影響這行提示，不該讓整個進階頁失敗。
    node.hidden = true;
  }
}


/** 重掛 YAML 編輯器的序號；等模組載入期間又換檔時，只留最後一次。 */
let yamlViewToken = 0;
/**
 * 讀檔序號：loadConfigFile 要 await 引擎／askConfirm，讀到一半又切去另一個檔
 * 時，舊的那次返嚟唔可以覆蓋新檔（否則檔名同內容會錯配）。
 */
let configLoadToken = 0;
/** 目前 CodeMirror 實例載入的是哪個檔案（切檔後 snapshot 才知道來源）。 */
let yamlViewFile = '';

/** 編輯器重建前的游標快照：進階頁每次重掛後夾回新文件。 */
let savedYamlSelection: {
  file: string;
  text: string;
  ranges: { anchor: number; head: number }[];
  main: number;
} | null = null;

/** 銷毀編輯器前存下 selection ranges；mountYamlEditor 重建後會轉移過去。 */
function snapshotYamlSelection(): void {
  if (!yamlView) return;
  savedYamlSelection = {
    file: yamlViewFile,
    text: yamlView.state.doc.toString(),
    ranges: yamlView.state.selection.ranges.map((range) => ({ anchor: range.anchor, head: range.head })),
    main: yamlView.state.selection.mainIndex,
  };
}

async function mountYamlEditor(): Promise<void> {
  const host = document.querySelector<HTMLElement>('#yaml-editor');
  if (!host) return;
  const token = ++yamlViewToken;
  let cm: CodeMirrorModules;
  try {
    cm = await loadCodeMirror();
  } catch (error) {
    toast(`YAML 編輯器載入失敗：${String(error)}`, 'error');
    return;
  }
  // 等載入的期間可能已經換頁、換檔或重新 render：不要建第二個編輯器。
  if (token !== yamlViewToken || !host.isConnected) return;
  const readOnly = fsReadResult !== null && fsReadResult.text === undefined;
  // 重建會掉游標：銷毀前存 selection，重建後夾回新文件。
  snapshotYamlSelection();
  yamlView?.destroy();
  yamlView = new cm.EditorView({
    doc: editorContent,
    extensions: [
      cm.basicSetup,
      cm.EditorView.editable.of(!readOnly),
      // 編輯器跟著介面主題走：淺色頁面裡放一塊 One Dark 會像貼上去的終端機。
      ...(resolveUiMode(settings.theme) === 'dark' ? [cm.oneDark] : []),
      cm.yaml(),
      cm.EditorView.updateListener.of((update) => {
        if (!update.docChanged) return;
        editorContent = update.state.doc.toString();
        updateEditorMeta();
      }),
    ],
    parent: host,
  });
  const snapshot = savedYamlSelection;
  savedYamlSelection = null;
  // 只有同一個檔案、同一份內容的重掛才還原游標（N4）：切檔時舊檔的位置會
  // 污染新檔（例如長度一樣的兩份 YAML），寧可重設到開頭。
  if (snapshot && snapshot.file === activeConfig && snapshot.text === yamlView.state.doc.toString()) {
    const max = yamlView.state.doc.length;
    const clamp = (pos: number): number => Math.max(0, Math.min(pos, max));
    yamlView.dispatch({
      selection: cm.EditorSelection.create(
        snapshot.ranges.map((range) => cm.EditorSelection.range(clamp(range.anchor), clamp(range.head))),
        Math.min(snapshot.main, snapshot.ranges.length - 1),
      ),
    });
  }
  yamlViewFile = activeConfig;
  updateEditorMeta();
}

function renderAdvanced(): void {
  const keepScroll = document.querySelector('#fs-tree') ? window.scrollY : null;
  const content = el<HTMLDivElement>('#content');
  if (configLoading) {
    content.innerHTML = `<section class="page-section"><div class="card"><div class="card-body"><p class="empty-note">正在讀取 Rime 設定檔…</p></div></div></section>`;
    return;
  }
  if (configError) {
    content.innerHTML = `<section class="page-section"><div class="card"><div class="card-body"><p class="empty-note">${escapeHtml(configError)}</p><button class="btn" type="button" id="retry-config">重試</button></div></div></section>`;
    document.querySelector<HTMLButtonElement>('#retry-config')?.addEventListener('click', () => void loadConfigs());
    return;
  }

  content.innerHTML = `<section class="page-section">
    <div class="card">
      <div class="card-head">
        <h2>Rime 設定與檔案</h2>
        <p>同一棵樹看 <code>/rime</code>、librime 共享資料與 <code>theme.yaml</code>。所有文字檔都能直接改：custom YAML 的 managed key 會回寫表單；內建共享檔存檔時會複製到 <code>/rime</code> 覆蓋。</p>
      </div>
      <div class="advanced-grid">
        <div class="file-panel">
          <div class="file-panel-head">
            <h3>檔案</h3>
            <button class="btn small ghost" type="button" id="fs-refresh">重新整理</button>
          </div>
          <div class="fs-tree" id="fs-tree"><p class="empty-note">正在讀取檔案…</p></div>
        </div>
        <div class="editor-panel">
          <div class="editor-toolbar">
            <span class="editor-file"><span id="editor-name">${escapeHtml(activeConfig)}</span><span class="dirty" id="editor-dirty" style="display: none">● 未儲存</span></span>
            <span class="spacer"></span>
            <button class="btn small ghost" type="button" data-action="new">新增</button>
            <button class="btn small ghost" type="button" data-action="download">下載</button>
            <button class="btn small ghost" type="button" data-action="upload">匯入</button>
            <button class="btn small ghost" type="button" data-action="replace">上傳／取代</button>
            <button class="btn small ghost" type="button" data-action="persist">複製到 /rime</button>
            <button class="btn small ghost" type="button" data-action="delete">還原</button>
            <select id="snippet-select" class="snippet-select" aria-label="插入常用片段">
              <option value="">插入片段…</option>
              <option value="keybinder">方括號換頁</option>
              <option value="punct">半形標點</option>
            </select>
            <input type="file" id="config-upload" accept=".yaml,.yml,text/yaml" hidden />
            <input type="file" id="fs-file-upload" hidden />
          </div>
          <div class="editor-cm" id="yaml-editor" aria-label="Rime 設定檔內容"></div>
          <div class="editor-status" id="editor-status"></div>
        </div>
      </div>
      <div class="actions" style="padding: 14px 22px; border-top: 1px solid var(--line)">
        <span class="action-note" id="deploy-hint">Ctrl / Cmd + S 儲存；Shift + Ctrl / Cmd + S 儲存並部署。部署約需 10–30 秒。</span>
        <span class="spacer"></span>
        <button class="btn" type="button" data-action="save" title="只寫入檔案；不會重新編譯，也不會生效">儲存（只寫檔）</button>
        <button class="btn primary" type="button" data-action="deploy" title="寫入檔案並重新編譯方案；約 10–30 秒">儲存並部署（會生效）</button>
      </div>
      <div class="setting-row" style="border-top: 1px solid var(--line)">
        <div class="setting-copy">
          <strong>整份 /rime（檔案包）</strong>
          <p>把 <code>/rime</code> 下所有使用者檔案打包成一個 JSON：custom YAML、<code>custom_phrase.txt</code>、原始 <code>.cin</code>／schema／dict／lua／json、opencc 與 <code>*.userdb</code>。<strong>不含擴充設定</strong>；「備份與還原」只取 custom YAML、短語與 <code>*.userdb</code>，並可一起還原表單設定。</p>
        </div>
        <div class="backup-actions" style="flex-wrap: wrap; justify-content: flex-end">
          <span class="inline-note" id="rime-bundle-status" role="status" aria-live="polite"></span>
          <button class="btn small" type="button" id="rime-bundle-export">下載整份 /rime</button>
          <button class="btn small ghost" type="button" id="rime-bundle-import">上傳整份 /rime</button>
          <input type="file" id="rime-bundle-file" accept=".json,application/json" hidden />
        </div>
      </div>
      <p class="action-note" id="rime-bundle-note">檔案包不含 <code>build/</code>（部署產物，會重新產生）、<code>sync/</code>（Rime 同步副本）與下載方案／OpenCC 的二進位（<code>*.bin</code>／<code>*.gram</code>／<code>*.ocd2</code>）；<code>*.userdb</code> 會包含在內。上限 ${formatBytes(RIME_BUNDLE_MAX_TOTAL_BYTES)}；超過請用「備份與還原」或先清除詞典。匯入只覆蓋同路徑檔案，不會刪掉包裡沒有的檔案。</p>
    </div>

    <p class="action-note advanced-docs">官方文件：<a href="https://github.com/rime/home/wiki/CustomizationGuide" target="_blank" rel="noreferrer">Rime 定製指南</a> · <a href="https://github.com/rime/home/wiki/RimeWithSchemata" target="_blank" rel="noreferrer">設定項速查手冊</a></p>
    <p class="action-note advanced-docs">不在表單管理範圍的 key（例如 <code>key_binder</code>、<code>recognizer</code>、<code>translator/*</code>）原樣保留；表單管理的 key（<code>menu/page_size</code>、拼音提示、字形…）也能直接改，存檔後以 YAML 為準回寫表單。</p>
    <p class="action-note advanced-docs">標「內建」的共享檔也能直接改，第一次存檔會複製到 <code>/rime</code> 覆蓋；按「還原」可刪掉覆蓋、回到內建版。標「原始」的檔案例如 <code>.cin</code> 匯入產生的 <code>cin_*.schema.yaml</code>／<code>cin_*.dict.yaml</code>，存檔後要按「儲存並部署」。<code>build/</code>、<code>*.userdb</code>、下載方案包的二進位與內建 dict 不在清單裡。</p>

    ${nativeSettingsCard()}

    <div class="card" id="phrase-card">
      <style>
        #phrase-card .phrase-dict-note { margin: 0 0 12px; padding: 10px 12px; border-left: 3px solid color-mix(in srgb, var(--accent) 45%, transparent); background: var(--bg-soft, var(--bg)); border-radius: 0 8px 8px 0; font-size: 12.5px; line-height: 1.75; color: var(--muted); }
        #phrase-card .phrase-dict-note strong { color: var(--fg); font-weight: 600; }
        #phrase-card .phrase-toolbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 2px 0 6px; }
        #phrase-card .phrase-search { flex: 1 1 220px; min-width: 170px; min-height: 36px; padding: 0 12px; color: var(--fg); background: var(--bg-field); border: 1px solid var(--line); border-radius: 8px; font-size: 12.5px; }
        #phrase-card .phrase-search:focus-visible { outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: 1px; }
        #phrase-card .phrase-sync-note { margin: 0 0 10px; font-size: 11.5px; line-height: 1.6; color: var(--muted); }
        #phrase-card .phrase-table-wrap { overflow-x: auto; border: 1px solid var(--line); border-radius: 10px; }
        #phrase-card .phrase-table { width: 100%; min-width: 420px; border-collapse: collapse; font-size: 12.5px; }
        #phrase-card .phrase-table th { padding: 8px 12px; text-align: left; font-size: 11.5px; font-weight: 600; color: var(--muted); background: var(--bg-soft, var(--bg)); border-bottom: 1px solid var(--line); white-space: nowrap; }
        #phrase-card .phrase-table th.phrase-ops-head { text-align: right; }
        #phrase-card .phrase-table td { padding: 8px 12px; border-top: 1px solid var(--line); vertical-align: middle; }
        #phrase-card .phrase-table tbody tr:first-child td { border-top: 0; }
        #phrase-card .phrase-table tbody tr:hover { background: color-mix(in srgb, var(--fg) 3%, transparent); }
        #phrase-card .phrase-term-cell { font-weight: 600; overflow-wrap: anywhere; }
        #phrase-card .phrase-code-cell code { font: 12px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
        #phrase-card .phrase-row-actions { display: flex; gap: 6px; justify-content: flex-end; white-space: nowrap; }
        #phrase-card .phrase-edit-input { width: 100%; min-width: 90px; min-height: 32px; padding: 4px 8px; color: var(--fg); background: var(--bg-field); border: 1px solid var(--line); border-radius: 7px; font-size: 12.5px; }
        #phrase-card .phrase-edit-input:focus-visible { outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: 1px; }
        #phrase-card .phrase-empty-row td { padding: 20px 12px; text-align: center; color: var(--muted); }
        #phrase-card .phrase-warning { margin: 10px 0 0; padding: 9px 12px; border-radius: 8px; background: var(--warning-soft); color: var(--warning); font-size: 12px; line-height: 1.65; }
        #phrase-card .phrase-warning .text-link { color: inherit; }
        #phrase-card .phrase-add { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 10px; margin-top: 12px; padding: 12px; border: 1px dashed var(--line); border-radius: 10px; background: var(--bg-soft, var(--bg)); }
        #phrase-card .phrase-field { display: grid; gap: 4px; flex: 1 1 180px; min-width: 140px; }
        #phrase-card .phrase-field label { font-size: 11.5px; color: var(--muted); }
        #phrase-card .phrase-field input { min-height: 34px; padding: 0 10px; color: var(--fg); background: var(--bg-field); border: 1px solid var(--line); border-radius: 7px; font-size: 12.5px; }
        #phrase-card .phrase-field input:focus-visible { outline: 2px solid color-mix(in srgb, var(--accent) 55%, transparent); outline-offset: 1px; }
        #phrase-card .phrase-add-hint { flex: 1 1 100%; margin: 0; font-size: 11.5px; line-height: 1.65; color: var(--muted); }
        #phrase-card .phrase-add-hint code { color: var(--fg); }
        #phrase-card .phrase-add-hint .text-link { margin-left: 2px; }
        #phrase-card .phrase-add-error { flex: 1 1 100%; margin: 0; font-size: 12px; color: var(--danger); }
        #phrase-card .phrase-raw { margin-top: 12px; border-top: 1px solid var(--line); padding-top: 10px; }
        #phrase-card .phrase-raw summary { cursor: pointer; font-size: 12.5px; color: var(--muted); }
        #phrase-card .phrase-raw summary:hover { color: var(--fg); }
        #phrase-card .phrase-raw .phrase-editor { margin-bottom: 0; }
        #phrase-card .phrase-snippet { margin: 8px 0; padding: 10px 12px; overflow-x: auto; color: var(--fg); background: var(--bg-field); border: 1px solid var(--line); border-radius: 8px; font: 12px/1.65 ui-monospace, SFMono-Regular, Menlo, monospace; }
        #phrase-card .phrase-scope-note { margin-top: -2px; }
        #phrase-card .phrase-actions { flex-wrap: wrap; }
        @media (max-width: 640px) {
          #phrase-card .phrase-field { flex-basis: 100%; }
          #phrase-card .phrase-add .btn { width: 100%; }
        }
      </style>
      <div class="card-head">
        <h2 class="card-head-title">自訂短語 <span class="badge" id="phrase-count">0</span></h2>
        <p>Rime 預設是所有方案共用一份 <code>custom_phrase.txt</code>；方案可以用 <code>custom_phrase/user_dict</code> 指向別的檔名（例如 rime-ice 的 <code>custom_phrase_double.txt</code>）。這個頁面只管理共用的一份，不會把短語內容依方案分檔。</p>
      </div>
      <div class="card-body">
        <p class="phrase-dict-note"><strong>${phraseText('學習詞典（*.userdb）', 'Learned dictionary (*.userdb)')}</strong>${phraseText('是 librime 管理的二進位檔，只能整包備份／清除，不能逐條列出或刪除；這張表管理的是', ' is a binary file managed by librime. It can only be backed up or cleared as a whole — individual words cannot be listed or deleted here. This card manages')}<strong>${phraseText('自訂短語', 'custom phrases')}</strong>${phraseText('。', '.')}</p>
        <div class="phrase-scope" role="group" aria-label="要讓哪些方案讀取這份短語">
          <span class="phrase-scope-label">讓哪些方案讀取</span>
          <div class="segmented is-wrap" data-segmented="phrase-scope">
            <button type="button" data-phrase-scope="current" data-setting="customPhraseScope" data-setting-value="current" aria-pressed="false">只讓目前方案讀取</button>
            <button type="button" data-phrase-scope="all" data-setting="customPhraseScope" data-setting-value="all" aria-pressed="false">讓所有已啟用且已安裝方案讀取</button>
          </div>
        </div>
        <p class="action-note phrase-scope-note">這個選項只決定部署時把 <code>table_translator@custom_phrase</code> 掛到哪些方案；短語內容仍是同一份 <code>custom_phrase.txt</code>。碼要符合各方案拼法（拼音、倉頡、行列…各不相同）。</p>

        <div class="phrase-toolbar">
          <input id="phrase-search" class="phrase-search" type="search" value="${escapeHtml(phraseQuery)}" placeholder="${escapeHtml(phraseText('搜尋詞或碼…', 'Search term or code…'))}" aria-label="${escapeHtml(phraseText('搜尋短語', 'Search phrases'))}" />
          <span class="inline-note" id="phrase-list-count"></span>
        </div>
        <p class="phrase-sync-note">${phraseText('列表與原始文字即時雙向同步；按「儲存」或「儲存並部署」才會寫入檔案。', 'The list and raw text stay in sync; press Save or Save & deploy to write the file.')}</p>

        <div class="phrase-table-wrap">
          <table class="phrase-table">
            <thead>
              <tr>
                <th scope="col">${phraseText('詞', 'Phrase')}</th>
                <th scope="col">${phraseText('碼', 'Code')}</th>
                <th scope="col" class="phrase-ops-head">${phraseText('操作', 'Actions')}</th>
              </tr>
            </thead>
            <tbody id="phrase-rows">
              <tr class="phrase-empty-row"><td colspan="3">${phraseText('正在載入短語…', 'Loading phrases…')}</td></tr>
            </tbody>
          </table>
        </div>
        <p class="phrase-warning" id="phrase-invalid-note" role="status" hidden></p>

        <form class="phrase-add" id="phrase-add" autocomplete="off">
          <div class="phrase-field">
            <label for="phrase-add-term">${phraseText('詞', 'Phrase')}</label>
            <input id="phrase-add-term" name="term" type="text" maxlength="80" placeholder="${escapeHtml(phraseText('例如：瀏覽器', 'e.g. 你好'))}" />
          </div>
          <div class="phrase-field">
            <label for="phrase-add-code">${phraseText('碼（必填）', 'Code (required)')}</label>
            <input id="phrase-add-code" name="code" type="text" maxlength="120" placeholder="${escapeHtml(phraseText('例如：liulanqi', 'e.g. nihao'))}" />
          </div>
          <button class="btn small primary" type="submit">${phraseText('新增短語', 'Add phrase')}</button>
          <p class="phrase-add-hint" id="phrase-add-hint"></p>
          <p class="phrase-add-error" id="phrase-add-error" role="alert" hidden></p>
        </form>

        <details class="phrase-raw" id="phrase-raw-pane">
          <summary>${phraseText('原始文字（進階）', 'Raw text (advanced)')}</summary>
          <p class="action-note">${phraseText('每行「詞<TAB>碼」，# 開頭是註解；格式錯誤的行會原樣保留。這裡的修改會即時反映到上方列表，按「儲存」才寫入。', 'One phrase per line as term<TAB>code; lines starting with # are comments, and invalid lines are kept as-is. Edits here update the list above immediately; press Save to write.')}</p>
          <textarea id="phrase-editor" class="phrase-editor" spellcheck="false" aria-label="custom_phrase.txt 內容" placeholder="輸入法	rime
瀏覽器	liulanqi"></textarea>
        </details>

        <details class="phrase-raw" id="phrase-advanced-pane">
          <summary>進階：每個方案使用不同的短語檔（目前未支援）</summary>
          <p class="action-note">Rime 允許方案在 <code>*.custom.yaml</code> 用 <code>custom_phrase/user_dict</code> 指向別的檔名。例如要讓某個方案讀 <code>custom_phrase_double.txt</code>：</p>
          <pre class="phrase-snippet"><code>patch:
  custom_phrase/user_dict: custom_phrase_double
  engine/translators/+:
    - table_translator@custom_phrase</code></pre>
          <p class="action-note">這樣該方案會讀自己的檔案；沒有另外指定的方案仍讀共用的一份。這個 UI 目前只管理共用的一份，獨立檔案是後續功能；現在請到「進階」直接編輯該方案的 custom YAML。 <a class="text-link" href="https://github.com/rime/home/wiki/RimeWithSchemata" target="_blank" rel="noreferrer">官方設定說明</a></p>
        </details>

        <div class="phrase-actions">
          <span class="inline-note" id="phrase-status">尚未載入</span>
          <span class="spacer"></span>
          <button class="btn small ghost" type="button" id="phrase-import">匯入 .txt</button>
          <button class="btn small ghost" type="button" id="phrase-export">下載</button>
          <button class="btn small" type="button" id="phrase-save">儲存</button>
          <button class="btn primary" type="button" id="phrase-deploy">儲存並部署</button>
          <input type="file" id="phrase-file" accept=".txt,text/plain" hidden />
        </div>
        <p class="action-note" id="phrase-targets">正在確認會套用到哪些方案…</p>
      </div>
    </div>


    <div class="card">
      <div class="card-head">
        <h2 class="card-head-title">備份與還原</h2>
        <p>匯出 custom YAML、短語與學習詞典成一個 JSON。</p>
      </div>
      <div class="card-body">
        <div class="backup-actions">
          <span class="inline-note" id="userdata-stats">尚未載入</span>
          <span class="spacer"></span>
          <button class="btn small" type="button" id="userdata-export">匯出使用者資料</button>
          <button class="btn small ghost" type="button" id="userdata-import">匯入備份</button>
          <input type="file" id="userdata-file" accept=".json,application/json" hidden />
          <button class="btn small ghost" type="button" id="native-import">匯入原生 Rime 設定…</button>
          <input type="file" id="native-files" webkitdirectory multiple hidden />
        </div>
        <div class="setting-row">
          <div class="setting-copy">
            <strong>跨裝置同步設定</strong>
            <p>用<strong>瀏覽器帳號</strong>同步設定（不是我們的伺服器）；詞典與短語不跟著走；網站名單會同步。</p>
          </div>
          <label class="switch">
            <input id="sync-settings" type="checkbox" data-setting="syncSettings" aria-label="跨裝置同步設定" ${settings.syncSettings ? 'checked' : ''} />
            <span></span>
          </label>
        </div>
        ${settings.syncSettings ? '<div class="setting-row"><div class="setting-copy"><span class="label">雲端副本</span><p>關閉同步不會刪掉已上傳的資料；要清掉請按右邊。</p></div><button class="btn small danger" type="button" id="clear-cloud">清除雲端副本</button></div>' : ''}
        <p class="action-note sync-error" id="sync-last-error" hidden></p>
        <p class="action-note">會覆蓋同路徑檔案；custom YAML 需再到上方部署。<br />
        <strong>備份是明文 JSON；若包含 <code>*.userdb</code>，等於包含你打過的詞。</strong><br />
        如果你是從桌面版 Rime 搬過來：按「匯入原生 Rime 設定」選你的使用者資料夾（<code>~/Library/Rime</code>、<code>%APPDATA%\Rime</code> 或 <code>~/.local/share/fcitx5/rime</code>），
        只會取 <code>*.custom.yaml</code>、<code>custom_phrase.txt</code>、<code>*.userdb</code>，匯入後會依你的檔案調整表單值並自動部署一次。</p>
      </div>
    </div>

    <div class="card">
      <div class="card-head">
        <h2 class="card-head-title">方案資料用量</h2>
        <p>下載的方案存在這個瀏覽器的 IndexedDB，不會上傳；這裡看得到每個方案佔多少，也可以先清掉沒在用的。</p>
      </div>
      <div class="card-body">
        <div class="storage-usage" id="storage-usage">正在計算…</div>
        <ul class="storage-list" id="storage-list"></ul>
        <div class="storage-actions">
          <span class="inline-note" id="storage-status"></span>
          <span class="spacer"></span>
          <button class="btn small ghost" type="button" id="storage-refresh">重新計算</button>
          <button class="btn small danger" type="button" id="storage-clear-unused">清除未使用方案資料</button>
        </div>
      </div>
    </div>

    <p class="action-note">目前表單值：${managedConfigSummary(settings)}；其餘 YAML 由你控制。</p>
    <div class="deploy-log" id="deploy-log"></div>
  </section>`;

  wireStorageCard();

  wirePhraseCard();

  const paintPhraseScope = (): void => {
    document.querySelectorAll<HTMLButtonElement>('[data-phrase-scope]').forEach((button) => {
      const active = button.dataset.phraseScope === settings.customPhraseScope;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', String(active));
    });
  };
  paintPhraseScope();
  document.querySelectorAll<HTMLButtonElement>('[data-phrase-scope]').forEach((button) => {
    button.addEventListener('click', () => {
      const scope = button.dataset.phraseScope === 'all' ? 'all' : 'current';
      if (scope === settings.customPhraseScope) return;
      // 走 queueSettings 進 undo：queue 內部會更新 settings，
      // 這裡只負責畫面；一個範圍切換＝一條「短語範圍」的復原紀錄。
      void queueSettings({ customPhraseScope: scope }).then(() => {
        paintPhraseScope();
        paintPhraseTargets();
        toast(scope === 'all'
          ? '部署時會讓所有已啟用且已安裝方案讀取這份短語（內容仍是同一份）'
          : '部署時只讓目前方案讀取這份短語（官方 Rime 文件的做法）');
      });
    });
  });

  document.querySelector<HTMLInputElement>('#digit-separator-ascii')?.addEventListener('change', (event) => {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    // 走 queueSettings 進 undo；change 一次才寫一次，不會灌歷史。
    void queueSettings({ digitSeparatorAscii: checked }).then(() => {
      markNativeDirty();
    });
  });
  document.querySelector<HTMLInputElement>('#spelling-hints')?.addEventListener('change', (event) => {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    // 走 queueSettings 進 undo。
    void queueSettings({ showSpellingHints: checked }).then(() => {
      markNativeDirty();
    });
  });

  document.querySelector<HTMLSelectElement>('#hk-opencc')?.addEventListener('change', (event) => {
    const value = (event.currentTarget as HTMLSelectElement).value === 't2hk' ? 't2hk' : 't2hkf';
    // 走 queueSettings 進 undo。
    void queueSettings({ hkOpencc: value }).then(() => {
      toast(value === 't2hk' ? '下載的香港字形會寫成 t2hk.json；瀏覽器內仍用 t2hkf' : '下載的香港字形會寫成 t2hkf.json');
    });
  });
  document.querySelector<HTMLButtonElement>('#apply-native')?.addEventListener('click', () => void applyNativeSettings());
  document.querySelector<HTMLButtonElement>('#restore-deploy')?.addEventListener('click', () => void restoreDeploySnapshot());
  if (deploySnapshot) setDeployStatus(`可用「復原上次部署」回到 ${new Date(deploySnapshot.at).toLocaleString()} 的設定。`);
  updateNativeDirtyBadge();

  void loadCustomPhrases();
  void paintSyncError();
  void loadUserDataStats();
  wireBackupDelegates();
  document.querySelector<HTMLInputElement>('#sync-settings')?.addEventListener('change', (event) => {
    const input = event.currentTarget as HTMLInputElement;
    // 走 queueSettings 進 undo。
    void queueSettings({ syncSettings: input.checked }).then(() => {
      toast(input.checked ? '已開啟設定同步；下一次修改會推送到瀏覽器帳號' : '已關閉設定同步（雲端資料保留）');
    });
  });
  document.querySelector<HTMLButtonElement>('#clear-cloud')?.addEventListener('click', async () => {
    if (
      !await askConfirm(
        '清除瀏覽器帳號裡的 Rime 設定副本？本機設定不受影響，但其他裝置將不會再收到這份設定。',
        'Clear the Rime settings copy in your browser account? Local settings are unaffected, but other devices will no longer receive this settings copy.',
      )
    ) {
      return;
    }
    void import('../../src/lib/sync')
      .then(({ clearRemote }) => clearRemote())
      .then(() => toast('已清除雲端副本；本機設定保留'))
      .catch((error) => toast(`清除失敗：${String(error)}`, 'error'));
  });
  document.querySelector<HTMLButtonElement>('#phrase-save')?.addEventListener('click', () => void saveCustomPhrases(false));
  document.querySelector<HTMLButtonElement>('#phrase-deploy')?.addEventListener('click', () => void saveCustomPhrases(true));
  document.querySelector<HTMLButtonElement>('#phrase-export')?.addEventListener('click', () => {
    const editor = document.querySelector<HTMLTextAreaElement>('#phrase-editor');
    downloadText('custom_phrase.txt', editor?.value ?? '');
  });
  document.querySelector<HTMLButtonElement>('#phrase-import')?.addEventListener('click', () => {
    document.querySelector<HTMLInputElement>('#phrase-file')?.click();
  });
  document.querySelector<HTMLInputElement>('#phrase-file')?.addEventListener('change', (event) => {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    void file.text().then((text) => {
      const doc = applyPhraseSource(text, { revealErrors: true });
      setPhraseStatus(doc.ok
        ? phraseText(`${doc.count} 條（未儲存）`, `${phraseEnglishCount(doc.count)} (unsaved)`)
        : (doc.error ?? phraseText('格式不正確', 'Invalid format')));
      input.value = '';
      toast('已讀入檔案，按「儲存並部署」套用');
    });
  });

  void mountYamlEditor();

  document.querySelectorAll<HTMLButtonElement>('[data-config]').forEach((button) => {
    button.addEventListener('click', () => {
      const name = button.dataset.config;
      if (!name || name === activeConfig) return;
      void loadConfigFile(name);
    });
  });

  document.querySelectorAll<HTMLButtonElement>('[data-action]').forEach((button) => {
    button.addEventListener('click', () => {
      const action = button.dataset.action;
      if (action === 'new') void createConfigFile();
      else if (action === 'download') void downloadConfig();
      else if (action === 'upload') document.querySelector<HTMLInputElement>('#config-upload')?.click();
      else if (action === 'delete') void deleteConfig();
      else if (action === 'save') void saveConfig(false);
      else if (action === 'deploy') void saveConfig(true);
    });
  });

  document.querySelector<HTMLInputElement>('#config-upload')?.addEventListener('change', () => {
    void importConfig();
  });

  document.querySelector<HTMLSelectElement>('#snippet-select')?.addEventListener('change', (event) => {
    const select = event.target as HTMLSelectElement;
    insertSnippet(select.value);
    select.value = '';
  });

  updateEditorMeta();
  wireFileTree();
  wireRimeBundle();
  if (keepScroll !== null) window.scrollTo(0, keepScroll);
  // 同 renderGeneral：進階頁也會被匯入／存檔等 async 流程直接重繪。
  translateDom(content, resolveLanguage(settings.language));
}

const SNIPPETS: Record<string, { label: string; text: string }> = {
  keybinder: {
    label: '方括號換頁',
    text: `  # 用 [ ] 翻頁（Rime 原生 key_binder）
  key_binder/bindings:
    - { when: paging, accept: bracketleft, send: Page_Up }
    - { when: has_menu, accept: bracketright, send: Page_Down }
`,
  },
  punct: {
    label: '半形標點',
    text: `  # 這些標點輸出半形，其餘交給方案預設
  punctuator/half_shape:
    ",": ","
    ".": "."
    "!": "!"
    "?": "?"
`,
  },
};

function insertSnippet(key: string): void {
  const snippet = SNIPPETS[key];
  if (!snippet || !yamlView) return;
  const view = yamlView;
  const doc = view.state.doc.toString();
  // 落點交給 insertUnderPatch：regex 找 `patch:` 行在 flow-style（`patch: {}`）
  // 會漏接，於檔尾插出第二個 patch（重複 key）；改由 YAML AST 定位，
  // flow 寫法會轉 block、殘缺文件直接拒插不加工。
  const plan = insertUnderPatch(doc, snippet.text);
  if (!plan.ok) {
    toast(`無法插入「${snippet.label}」：${plan.reason ?? 'patch 節點格式不支援'}`, 'error');
    return;
  }
  view.dispatch({
    changes: { from: 0, to: doc.length, insert: plan.content },
    selection: { anchor: plan.caret },
  });
  view.focus();
  editorContent = view.state.doc.toString();
  editorDirty = editorContent !== editorSaved;
  updateEditorMeta();
  toast(`已插入「${snippet.label}」，確認縮排後再部署`);
}

function updateEditorMeta(): void {
  // editorContent 由 editor 的 update listener 同各個載入路徑維護，係唯一來源。
  // 喺呢度由 yamlView 倒讀會出事：loadConfigFile 先 set editorContent，再 async
  // mount 新 view；同步 updateEditorMeta 會攞返舊 view 嘅文字倒灌，
  // 之後新 view 就用舊檔內容去建（切檔／新增檔顯示上一個檔嘅 BUG-1）。
  // 同理 yamlView 未存在（首次載入或模組載入失敗）時，meta 仍然要更新。
  editorDirty = editorContent !== editorSaved;

  const shared = isSharedConfig(activeConfig);
  const raw = !shared && isRawConfig(activeConfig);
  const binary = (shared || raw) && fsReadResult?.text === undefined;
  // .lua 會被 librime-lua 在引擎內執行。進階編輯器仍允許編輯，但要在
  // 存檔前就把「這是可執行腳本」講清楚，不能只依賴 UI 沒接線的 worker 欄位。
  // 用檔名判斷是否 Lua：>2MB 的原始檔會以 base64 回傳（text 是 undefined），
  // 但仍是可執行的 .lua，不能因此被當成二進位而跳過警示。
  const luaFile = raw && /\.lua$/i.test(activeConfig);
  // 共享檔與原始檔不是 managed custom YAML：只驗語法，不套 patch 的規則。
  const rawError = (shared || raw) && !binary ? validateRawFile(activeConfig, editorContent) : null;
  const validation: Validation = shared
    ? {
        tone: rawError ? 'bad' : 'ok',
        message: binary
          ? '共享的二進位／過大檔案；只能下載或上傳取代'
          : rawError ?? '內建檔案可直接改；儲存會複製到 /rime 覆蓋，按「還原」可刪掉覆蓋。',
      }
    : raw
      ? {
          tone: rawError ? 'bad' : luaFile ? 'warn' : 'ok',
          message: binary
            ? '二進位／過大檔案；只能下載或上傳取代'
            : rawError ?? (luaFile
              ? '這是會由 librime-lua 在引擎內執行的腳本；只保存信任來源的內容。存檔後按「儲存並部署」才會生效'
              : '原始檔；存檔後按「儲存並部署」才會生效'),
        }
      : validateConfig(editorContent);
  const overridePath = shared ? sharedOverridePath(activeConfig) : '';
  const status = document.querySelector<HTMLElement>('#editor-status');
  if (status) {
    const toneClass = validation.tone === 'ok' ? 'ok' : validation.tone === 'warn' ? 'warn' : 'bad';
    const path = isThemeConfig(activeConfig)
      ? '瀏覽器外觀（不寫入 /rime）'
      : shared
        ? `${activeConfig}${overridePath ? ` → ${overridePath}` : ''}`
        : `/rime/${activeConfig}`;
    // 草稿註記獨立成 span：一來吃自己的色調（不再跟著 ok／warn／bad 變色），
    // 二來 translateDom 以「文字節點」為單位翻譯，黏在同一個節點裡會漏翻。
    status.innerHTML = `<span class="${toneClass}">${escapeHtml(validation.message)}</span>${
      editorDirty ? '<span class="draft">（草稿，尚未儲存）</span>' : ''
    }<span class="path">${escapeHtml(path)}</span>`;
  }

  const dirty = document.querySelector<HTMLElement>('#editor-dirty');
  if (dirty) dirty.style.display = editorDirty ? 'inline' : 'none';

  const deployButton = document.querySelector<HTMLButtonElement>('[data-action="deploy"]');
  if (deployButton) {
    deployButton.disabled = deploying || binary || validation.tone === 'bad';
    deployButton.textContent = isThemeConfig(activeConfig) ? '套用外觀' : '儲存並部署（會生效）';
    deployButton.title = isThemeConfig(activeConfig)
      ? '套用到這個擴充的候選窗；不需要部署'
      : shared
        ? '先複製到 /rime 再部署；之後以你的版本為準'
        : '寫入檔案並重新編譯方案；約 10–30 秒';
  }
  const saveButton = document.querySelector<HTMLButtonElement>('[data-action="save"]');
  if (saveButton) {
    saveButton.hidden = isThemeConfig(activeConfig) || (shared && binary);
    saveButton.disabled = deploying || binary;
    saveButton.textContent = shared ? '儲存（先複製到 /rime）' : '儲存（只寫檔）';
    saveButton.title = shared
      ? '把這個內建檔複製到 /rime 再寫入；之後以你的版本為準'
      : '只寫入檔案；不會重新編譯，也不會生效';
  }
  // new/upload/snippet only make sense for managed custom YAML；原始檔仍可刪除／還原。
  for (const action of ['new', 'upload']) {
    const button = document.querySelector<HTMLButtonElement>(`[data-action="${action}"]`);
    if (button) button.hidden = raw || shared;
  }
  const deleteButton = document.querySelector<HTMLButtonElement>('[data-action="delete"]');
  if (deleteButton) {
    deleteButton.hidden = shared;
    deleteButton.textContent = raw ? '刪除' : '還原';
    deleteButton.title = raw ? '刪除 /rime 裡的這個檔案' : '刪除自訂檔，回到內建設定';
  }
  const snippet = document.querySelector<HTMLSelectElement>('#snippet-select');
  if (snippet) snippet.style.display = raw || shared ? 'none' : '';
  const replace = document.querySelector<HTMLButtonElement>('[data-action="replace"]');
  if (replace) replace.hidden = isThemeConfig(activeConfig) || (!shared && !raw);
  const persist = document.querySelector<HTMLButtonElement>('[data-action="persist"]');
  if (persist) persist.hidden = !shared;
  const hint = document.querySelector<HTMLElement>('#deploy-hint');
  if (hint) {
    hint.textContent = isThemeConfig(activeConfig)
      ? 'Ctrl / Cmd + S 或按「套用外觀」立即生效；這個檔不需要部署。'
      : shared
        ? binary
          ? '二進位／過大檔案唯讀；可下載或上傳取代。'
          : 'Ctrl / Cmd + S 會先複製到 /rime 再儲存；Shift + Ctrl / Cmd + S 同時部署。'
        : raw
          ? 'Ctrl / Cmd + S 儲存原始檔；Shift + Ctrl / Cmd + S 儲存並部署。schema/dict 存檔後要部署才會生效。'
          : 'Ctrl / Cmd + S 儲存；Shift + Ctrl / Cmd + S 儲存並部署。部署約需 10–30 秒。';
  }
}

async function createConfigFile(): Promise<void> {
  const raw = await askPrompt(
    '新設定檔名稱（default.custom.yaml 或 <已安裝方案>.custom.yaml）',
    'New config file name (default.custom.yaml or <installed scheme>.custom.yaml)',
    `${settings.schema}.custom.yaml`,
  );
  if (!raw) return;
  let name = raw.trim();
  if (!name.endsWith('.custom.yaml')) name = `${name.replace(/\.[a-z0-9]+$/i, '')}.custom.yaml`;
  if (!/^[a-z0-9_.-]+\.custom\.yaml$/i.test(name)) {
    toast('檔名需以 .custom.yaml 結尾，且只能使用小寫英文、數字、底線、點與連字號', 'error');
    return;
  }
  const base = name.slice(0, -'.custom.yaml'.length);
  if (base !== 'default' && !isSchemaInstalled(base) && settings.schema !== base) {
    toast('只能建立 default.custom.yaml 或已安裝方案的 custom 檔；其他名稱 Rime 不一定會載入', 'error');
    return;
  }
  if (configFiles.some((file) => file.name === name && file.exists)) {
    await loadConfigFile(name);
    toast('這個設定檔已存在，已為你開啟');
    return;
  }
  try {
    await callEngine('configWrite', { name, content: configTemplate(name) });
    await refreshFileList();
    await loadFsTree();
    await loadConfigFile(name);
    toast(`已新增 /rime/${name}`);
  } catch (error) {
    toast(`新增失敗：${String(error)}`, 'error');
  }
}

async function loadConfigs(): Promise<void> {
  configLoading = true;
  configError = '';
  renderAdvanced();
  try {
    const engineFiles = await callEngine<ConfigFile[]>('configList');
    configFiles = [{ name: THEME_CONFIG, exists: true, size: 0 }, ...engineFiles];
    const current = configFiles.find((file) => (
      file.name === activeConfig && (file.exists || isThemeConfig(file.name))
    )) ?? configFiles[0];
    if (!isSharedConfig(activeConfig)) activeConfig = current?.name ?? THEME_CONFIG;
    fsReadResult = null;
    if (isThemeConfig(activeConfig)) {
      editorContent = candidateThemeToBrowserYaml(settings.candidateTheme);
    } else if (isSharedConfig(activeConfig)) {
      const read = await callEngine<FsRead>('fsRead', { path: activeConfig });
      fsReadResult = read;
      editorContent = typeof read.text === 'string' ? read.text : '';
    } else if (isRawConfig(activeConfig)) {
      const read = await callEngine<FsRead>('fsRead', { path: `/rime/${activeConfig}` });
      fsReadResult = read;
      editorContent = typeof read.text === 'string' ? read.text : '';
    } else {
      editorContent = await readConfigContent(activeConfig);
    }
    editorSaved = editorContent;
    editorDirty = false;
  } catch (error) {
    configError = `無法讀取設定檔：${String(error)}`;
  } finally {
    configLoading = false;
    renderAdvanced();
  }
}

async function loadConfigFile(name: string): Promise<void> {
  if (
    editorDirty &&
    !await askConfirm(
      '目前設定尚未儲存，確定要切換檔案嗎？',
      'The current file has unsaved changes. Switch files anyway?',
    )
  ) {
    return;
  }
  // 只有最後一次切檔可以寫入 editorContent／activeConfig。讀檔係 async：
  // 如果 A 讀緊嘅時候又切去 B，A 遲到嘅結果唔應該蓋返 B。
  const token = ++configLoadToken;
  try {
    let content: string;
    let read: FsRead | null = null;
    if (isThemeConfig(name)) {
      content = candidateThemeToBrowserYaml(settings.candidateTheme);
    } else if (isSharedConfig(name)) {
      read = await callEngine<FsRead>('fsRead', { path: name });
      content = typeof read.text === 'string' ? read.text : '';
    } else if (isRawConfig(name)) {
      read = await callEngine<FsRead>('fsRead', { path: `/rime/${name}` });
      content = typeof read.text === 'string' ? read.text : '';
    } else {
      content = await readConfigContent(name);
    }
    if (token !== configLoadToken) return;
    activeConfig = name;
    fsReadResult = read;
    editorContent = content;
    editorSaved = editorContent;
    editorDirty = false;
    const nameEl = document.querySelector<HTMLElement>('#editor-name');
    if (nameEl) nameEl.textContent = activeConfig;
    // 等新 view 建好先更新 meta／tree；mount 期間再切檔就由新一次 load 接手。
    await mountYamlEditor();
    if (token !== configLoadToken) return;
    updateTreeSelection();
    document.querySelector<HTMLElement>('#editor-error')?.setAttribute('hidden', '');
    updateEditorMeta();
  } catch (error) {
    if (token === configLoadToken) toast(`讀取失敗：${String(error)}`, 'error');
  }
}

async function downloadConfig(): Promise<void> {
  if (isSharedConfig(activeConfig) || isRawConfig(activeConfig)) {
    const path = isSharedConfig(activeConfig) ? activeConfig : `/rime/${activeConfig}`;
    try {
      const read = fsReadResult?.path === path ? fsReadResult : await callEngine<FsRead>('fsRead', { path });
      await downloadSharedFile(read, path);
    } catch (error) {
      toast(`下載失敗：${String(error)}`, 'error');
    }
    return;
  }
  // 下載 /rime 裡「完整」的檔案，而不是編輯器可能還沒存的草稿；
  // 使用者備份後才能原樣放回桌面版 Rime。
  let content = editorContent;
  if (!isThemeConfig(activeConfig)) {
    try {
      const command = isRawConfig(activeConfig) ? 'userFileRead' : 'configRead';
      const file = await callEngine<ConfigRead>(command, { name: activeConfig });
      if (file.exists && typeof file.content === 'string') content = file.content;
    } catch {
      // 引擎還沒起來時退回編輯器內容。
    }
  }
  // 桌面可攜性：瀏覽器引擎只有 t2hkf.json；下載給桌面時可選 t2hk.json。
  // 只改下載內容，瀏覽器內的部署仍是 t2hkf。
  if (!isRawConfig(activeConfig) && configKind(activeConfig) === 'schema') {
    content = openccForDesktopDownload(content, settings.hkOpencc);
  }
  const blob = new Blob([content], { type: 'text/yaml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = activeConfig;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function importConfig(): Promise<void> {
  const input = document.querySelector<HTMLInputElement>('#config-upload');
  const file = input?.files?.[0];
  if (!file) return;
  if (file.size > 512 * 1024) {
    toast('設定檔太大（上限 512 KB）', 'error');
    input.value = '';
    return;
  }
  // 和 loadConfigFile 一致：有未儲存草稿時，先用匯入檔覆蓋前要確認。
  if (
    editorDirty &&
    !await askConfirm(
      '目前設定尚未儲存，確定要用匯入的檔案覆蓋嗎？',
      'The current file has unsaved changes. Overwrite it with the imported file?',
    )
  ) {
    input.value = '';
    return;
  }
  const text = await file.text();
  editorContent = text;
  input.value = '';
  renderAdvanced();
  toast(`已載入 ${file.name}，尚未儲存`);
}

async function deleteConfig(): Promise<void> {
  if (isSharedConfig(activeConfig)) return;
  if (isRawConfig(activeConfig)) {
    const original = sharedSourceOf(activeConfig);
    if (
      !await askConfirm(
        original
          ? `刪除覆蓋檔 /rime/${activeConfig}？會回到內建版本：${original}`
          : `刪除 /rime/${activeConfig}？`,
        original
          ? `Delete the override /rime/${activeConfig}? The built-in file ${original} takes over again.`
          : `Delete /rime/${activeConfig}?`,
      )
    ) {
      return;
    }
    try {
      await callEngine('fsDelete', { path: `/rime/${activeConfig}` });
      editorContent = '';
      editorSaved = '';
      editorDirty = false;
      await refreshFileList();
      await loadFsTree();
      if (original) {
        await loadConfigFile(original);
        toast('已刪除覆蓋，回到內建版本；部署後完全還原');
      } else {
        renderAdvanced();
        toast('已刪除；部署後完全還原');
      }
    } catch (error) {
      toast(`刪除失敗：${String(error)}`, 'error');
    }
    return;
  }
  if (isThemeConfig(activeConfig)) {
    if (
      !await askConfirm(
        '把候選窗外觀還原成預設主題？',
        'Reset the candidate window look to the default theme?',
      )
    ) {
      return;
    }
    settings = await updateSettings({ candidateTheme: DEFAULT_CANDIDATE_THEME });
    editorContent = candidateThemeToBrowserYaml(settings.candidateTheme);
    editorSaved = editorContent;
    editorDirty = false;
    renderAdvanced();
    toast('已還原預設外觀');
    return;
  }
  if (
    !await askConfirm(
      `刪除 /rime/${activeConfig}？刪除後會回到內建設定。`,
      `Delete /rime/${activeConfig}? It will fall back to built-in settings.`,
    )
  ) {
    return;
  }
  try {
    await callEngine('configDelete', { name: activeConfig });
    editorContent = '';
    editorSaved = '';
    editorDirty = false;
    await refreshFileList();
    renderAdvanced();
    toast('已刪除自訂檔；部署後完全還原');
  } catch (error) {
    toast(`刪除失敗：${String(error)}`, 'error');
  }
}

async function refreshFileList(): Promise<void> {
  try {
    const engineFiles = await callEngine<ConfigFile[]>('configList');
    configFiles = [{ name: THEME_CONFIG, exists: true, size: 0 }, ...engineFiles];
  } catch {
    // Keep the previous list; the editor error path will surface on save.
  }
}

function showDeployLog(text: string): void {
  const log = document.querySelector<HTMLElement>('#deploy-log');
  if (!log) return;
  log.classList.add('is-visible');
  log.textContent = tr(text);
}

/** 表單管理的 schema 部署目標：每個已啟用且已安裝方案都要寫一次 schema YAML。 */
function managedDeployTargets(): string[] {
  return enabledInstalledSchemas();
}

/**
 * custom_phrase 是「全域一份 txt、每個方案各自掛 translator」。
 * 依 customPhraseScope 決定要鋪到目前方案，還是所有已啟用且已安裝的方案；
 * 不自作聰明把引擎 status 裡「沒安裝」的方案拉進來。
 */
function phraseDeployTargets(): string[] {
  if (settings.customPhraseScope === 'all') return enabledInstalledSchemas();
  return settings.schema ? [settings.schema] : [];
}

/** 和 rime-config 的判斷一致：至少一行不是空白、也不是註解。 */
function hasCustomPhrases(text: string): boolean {
  return text
    .split('\n')
    .map((line) => line.trim())
    .some((line) => line.length > 0 && !line.startsWith('#'));
}

function phraseDeployPlan(): { targets: string[]; prune: string[] } {
  const targets = phraseDeployTargets();
  const previous = settings.customPhraseSchemas;
  const prune = previous.filter((id) => !targets.includes(id) && /^[a-z0-9_]+$/.test(id));
  return { targets: targets.filter((id) => /^[a-z0-9_]+$/.test(id)), prune };
}

function diffLineStats(before: string, after: string): { added: number; removed: number } {
  const count = (text: string): Map<string, number> => {
    const map = new Map<string, number>();
    for (const line of text.split('\n')) map.set(line, (map.get(line) ?? 0) + 1);
    return map;
  };
  const oldLines = count(before);
  const newLines = count(after);
  let added = 0;
  let removed = 0;
  for (const [line, n] of newLines) {
    const had = oldLines.get(line) ?? 0;
    if (n > had) added += n - had;
  }
  for (const [line, n] of oldLines) {
    const now = newLines.get(line) ?? 0;
    if (n > now) removed += n - now;
  }
  return { added, removed };
}

async function confirmDeployChanges(
  files: { name: string; content: string }[],
  previous: { name: string; content: string }[],
  fastApply = false,
): Promise<boolean> {
  const changed = files
    .map((file) => {
      const before = previous.find((item) => item.name === file.name)?.content ?? '';
      return { name: file.name, ...diffLineStats(before, file.content) };
    })
    .filter((item) => item.added > 0 || item.removed > 0);
  if (changed.length === 0) return true;
  const lines = changed.map((item) => `· ${item.name}  +${item.added} / −${item.removed}`);
  const effect = fastApply
    ? '這次只需要重新載入 schema，不會重編字典（通常 1 秒內完成）。'
    : '若需要重新編譯，所有分頁輸入會暫停約 10–30 秒。';
  const effectEn = fastApply
    ? 'Only the schema config is reloaded; dictionaries are not recompiled (usually under a second).'
    : 'If recompilation is needed, typing pauses in all tabs for about 10–30 seconds.';
  return askConfirm(
    `套用會改寫 ${changed.length} 個檔案：\n\n${lines.join('\n')}\n\n` +
      `只會動表單管理的 key；其他內容原樣保留。${effect}套用前會自動存快照，失敗會嘗試自動復原。\n\n繼續？`,
    `Applying will rewrite ${changed.length} file${changed.length === 1 ? '' : 's'}:\n\n${lines.join('\n')}\n\n` +
      `Only form-managed keys are touched; everything else is preserved. ${effectEn} A snapshot is saved first, and the app tries to roll back on failure.\n\nContinue?`,
  );
}

/** 讀一次方案 YAML，找出 switches 裡 simplification／ascii_mode 的索引。 */
async function schemaSwitchIndexes(
  schemaId: string,
): Promise<{ simplification: number | null; asciiMode: number | null }> {
  const empty = { simplification: null, asciiMode: null };
  try {
    const result = await callEngine<{ content: string }>('schemaYaml', { schemaId });
    const doc = parseDocument(result.content);
    const switches = doc.getIn(['switches']);
    if (!isSeq(switches)) return empty;
    const indexOf = (name: string): number | null => {
      const index = switches.items.findIndex(
        (item) => isMap(item) && String(item.get('name')) === name,
      );
      return index >= 0 ? index : null;
    };
    return { simplification: indexOf('simplification'), asciiMode: indexOf('ascii_mode') };
  } catch {
    return empty;
  }
}

async function applyNativeSettings(): Promise<void> {
  await settingsQueue;
  if (deploying) {
    toast('已有部署正在進行，請稍候', 'error');
    return;
  }
  const releaseDeployLock = await acquireDeployLock();
  if (!releaseDeployLock) {
    toast('另一個設定頁正在部署，請稍候', 'error');
    return;
  }
  deploying = true;
  const needsDeploy = requiresFullDeploy();
  // 字形（含臺灣／香港 OpenCC）只改 deployed schema 的兩個 key，可以直接
  // 寫回 build/ 再 reload；不必讓 librime 重編 13 秒的字典。
  const hasPhrasesNow = hasCustomPhrases(settings.customPhraseText);
  const fastApply = canApplyConfigWithoutDeploy(
    currentNativeForm(),
    nativeBaseline,
    hasPhrasesNow,
    settings.customPhraseSchemas.length > 0,
  );
  let rollbackFiles: { name: string; content: string }[] | null = null;
  let deployAttempted = false;
  deployStartedAt = Date.now();
  if (!fastApply) tickDeployTimer();
  // 部署期間引擎會重新編譯；徽章不該還掛著「就緒」。
  setDeployStatus(
    fastApply
      ? '正在套用 schema 設定；這次只需要重新載入，不用重編字典…'
      : needsDeploy
      ? '正在部署：重新編譯方案與字典，所有分頁輸入會暫停約 10–30 秒…'
      : '正在寫入設定檔；這次不需要重新部署…',
    true,
    fastApply ? '套用中…' : '部署中…',
  );
  try {
    const settingsForMerge: RimeSettings = {
      ...settings,
      // 只把「已安裝」的方案寫進 schema_list；catalog 有但本機沒裝的不該被部署。
      enabledSchemas: enabledInstalledSchemas(),
    };
    const defaultFile = await callEngine<ConfigRead>('configRead', { name: 'default.custom.yaml' });
    const customSchemeIds = customSchemas.map((entry) => entry.id);
    const previous: { name: string; content: string }[] = [
      { name: 'default.custom.yaml', content: defaultFile.content || '' },
    ];
    const defaultContent = mergeManagedConfig(
      defaultFile.content || '',
      'default',
      settingsForMerge,
      undefined,
      undefined,
      undefined,
      customSchemeIds,
    );
    const managedTargets = managedDeployTargets();
    const phrasePlan = phraseDeployPlan();
    const hasPhrases = hasPhrasesNow;
    // schema YAML 的目標是「表單管理」與「短語托管」的聯集；managed 目標要套到
    // 所有已啟用方案，不能只在目前方案寫字形／拼音提示。
    // 排除 default：它是 default.custom.yaml，不能和 schema 檔同名重複部署。
    const schemaIds = [...new Set([...managedTargets, ...phrasePlan.targets, ...phrasePlan.prune])]
      .filter((id) => id !== 'default');
    const simplificationIndexes = new Map(
      await Promise.all(schemaIds.map(async (id) => [id, await schemaSwitchIndexes(id)] as const)),
    );
    const files = [
      { name: 'default.custom.yaml', content: defaultContent },
    ];
    for (const id of schemaIds) {
      const schemaFile = `${id}.custom.yaml`;
      const schemaRead = await callEngine<ConfigRead>('configRead', { name: schemaFile });
      previous.push({ name: schemaFile, content: schemaRead.content || '' });
      const prune = phrasePlan.prune.includes(id);
      // prune 的檔案必須關掉 short phrase，讓舊 translator 被清掉。
      const phraseEnabled = !prune && hasPhrases && phrasePlan.targets.includes(id);
      files.push({
        name: schemaFile,
        content: mergeManagedConfig(
          schemaRead.content || '',
          'schema',
          settingsForMerge,
          phraseEnabled,
          simplificationIndexes.get(id)?.simplification ?? null,
          id,
          customSchemeIds,
          simplificationIndexes.get(id)?.asciiMode ?? null,
        ),
      });
    }
    if (!(await confirmDeployChanges(files, previous, fastApply))) {
      setDeployStatus('已取消部署；檔案沒有變更。');
      return;
    }
    await saveDeploySnapshot(previous);
    rollbackFiles = previous;
    deployAttempted = true;
    if (fastApply) {
      // pageSize／schema_list／trad↔simp 可以只寫檔＋runtime setter；不要為它們
      // 重新編譯整個方案與字典。寫檔仍然保留桌面版可攜性。
      for (const file of files) {
        if (file.content.trim()) {
          await callEngine('configWrite', { name: file.name, content: file.content });
        } else {
          await callEngine('configDelete', { name: file.name }).catch(() => undefined);
        }
      }
      // 字形（臺灣／香港的 OpenCC）另外直接改 deployed schema：librime 的
      // set_ime 會重新讀 build/*.schema.yaml，所以不必重編字典就會生效。
      // 只在使用者真的換了字形時做，避免每次套用 pageSize 都重寫 schema。
      if (nativeBaseline && nativeBaseline.hanziforms !== settingsForMerge.hanziforms) {
        for (const id of schemaIds) {
          const simplificationIndex = simplificationIndexes.get(id)?.simplification ?? null;
          if (simplificationIndex === null) continue;
          const deployed = await callEngine<{ content: string }>('schemaYaml', { schemaId: id });
          const patched = applyHanziFormToDeployedSchema(
            deployed.content,
            settingsForMerge.hanziforms,
            simplificationIndex,
          );
          if (patched !== deployed.content) {
            await callEngine('applySchemaConfig', { schemaId: id, content: patched });
          }
        }
      }
      settings = await updateSettings({
        customPhraseSchemas: hasPhrases ? phrasePlan.targets : [],
      });
      nativeBaseline = currentNativeForm();
      nativeDirty = false;
      updateNativeDirtyBadge();
      setDeployStatus(
        `已套用設定（不需要重新部署） · ${formatElapsed(deployStartedAt)} · ${new Date().toLocaleTimeString()}`,
      );
      toast('已套用設定；這次不需要重新部署');
      if (settings.enabled) {
        await callEngine('setIME', { schema: settings.schema }).catch(() => undefined);
        for (const [name, value] of Object.entries(settings.options)) {
          await callEngine('setOption', { option: name, value }).catch(() => undefined);
        }
        // 字形以表單為準：同步／匯入的 options 可能還是舊值，別讓它把
        // 剛 reload 的 simplification switch 又關掉。
        await callEngine('setOption', {
          option: 'simplification',
          value: settings.hanziforms !== 'trad',
        }).catch(() => undefined);
        await callEngine('setPageSize', { size: settings.pageSize }).catch(() => undefined);
      }
      return;
    }
    setDeployStatus(`部署中：重新編譯 ${files.length} 個檔案（已等待 0:00）；所有分頁輸入會暫停…`, true);
    // 空內容的檔案已經用 configDelete 刪掉，不要再交給 deploy 寫回空檔。
    const deployFiles = files.filter((file) => file.content.trim());
    const result = await callEngine<DeployResult>('deploy', { files: deployFiles });
    setDeployStatus(
      `部署完成（耗時 ${formatElapsed(deployStartedAt)}）：${result.schemas.map((schema) => schema.name).join('、')} · ${new Date().toLocaleTimeString()}`,
    );
    // 部署成功才記錄「哪些方案由表單托管短語」；失敗時保留舊值，rollback 才有意義。
    settings = await updateSettings({
      customPhraseSchemas: hasPhrases ? phrasePlan.targets : [],
    });
    nativeBaseline = currentNativeForm();
    nativeDirty = false;
    updateNativeDirtyBadge();
    toast('部署完成；所有分頁可以繼續輸入');
    if (settings.enabled) {
      await callEngine('setIME', { schema: settings.schema }).catch(() => undefined);
      for (const [name, value] of Object.entries(settings.options)) {
        await callEngine('setOption', { option: name, value }).catch(() => undefined);
      }
      await callEngine('setPageSize', { size: settings.pageSize }).catch(() => undefined);
    }
  } catch (error) {
    let rolledBack = false;
    if (deployAttempted && rollbackFiles && rollbackFiles.length > 0) {
      try {
        for (const file of rollbackFiles) {
          if (file.content.trim()) {
            await callEngine('configWrite', { name: file.name, content: file.content });
          } else {
            await callEngine('configDelete', { name: file.name }).catch(() => undefined);
          }
        }
        // 空字串代表「這個檔原本不存在」；傳給 deploy 會被 worker 寫成空檔，
        // 所以回滾只部署真正有內容的檔案。
        const rollbackDeploy = rollbackFiles.filter((file) => file.content.trim());
        await callEngine('deploy', { files: rollbackDeploy }).catch(() => undefined);
        await refreshFileList();
        rolledBack = true;
      } catch {
        rolledBack = false;
      }
    }
    setDeployStatus(
      rolledBack
        ? `套用失敗，已自動復原到部署前：${String(error)}`
        : `套用失敗：${String(error)}`,
    );
    toast(rolledBack ? '套用失敗，已自動復原到部署前' : `套用失敗：${String(error)}`, 'error');
  } finally {
    releaseDeployLock();
    deploying = false;
    window.clearInterval(deployTimer);
    const applyButton = document.querySelector<HTMLButtonElement>('#apply-native');
    if (applyButton) {
      applyButton.disabled = false;
      applyButton.setAttribute('aria-busy', 'false');
      applyButton.textContent = tr(needsSlowDeploy() ? '套用並部署' : '套用設定');
    }
    const restore = document.querySelector<HTMLButtonElement>('#restore-deploy');
    if (restore) restore.hidden = !deploySnapshot;
  }
}

async function restoreDeploySnapshot(): Promise<void> {
  if (!deploySnapshot || deploying) return;
  const snapshot = deploySnapshot;
  const files = snapshot.files.filter((file) => /^[a-z0-9_]+\.custom\.yaml$/.test(file.name));
  if (files.length === 0) {
    toast('快照裡沒有可還原的 custom YAML', 'error');
    return;
  }
  const releaseDeployLock = await acquireDeployLock();
  if (!releaseDeployLock) {
    toast('另一個設定頁正在部署，請稍候', 'error');
    return;
  }
  deploying = true;
  deployStartedAt = Date.now();
  tickDeployTimer();
  setDeployStatus(
    `正在還原 ${new Date(snapshot.at).toLocaleString()} 的快照；所有分頁輸入會暫停…`,
    true,
  );
  try {
    const current: { name: string; content: string }[] = [];
    for (const file of files) {
      const existing = await callEngine<ConfigRead>('configRead', { name: file.name });
      current.push({ name: file.name, content: existing.content || '' });
    }
    await saveDeploySnapshot(current);
    for (const file of files) {
      if (file.content.trim()) {
        await callEngine('configWrite', { name: file.name, content: file.content });
      } else {
        await callEngine('configDelete', { name: file.name }).catch(() => undefined);
      }
    }
    // 空內容的檔案已經用 configDelete 刪掉，不要再交給 deploy 寫回空檔。
    const deployFiles = files.filter((file) => file.content.trim());
    const result = await callEngine<DeployResult>('deploy', { files: deployFiles });
    setDeployStatus(
      `已還原：${result.schemas.map((schema) => schema.name).join('、')} · ${formatElapsed(deployStartedAt)} · ${new Date().toLocaleTimeString()}`,
    );
    // 快照才是還原後的真實狀態：從快照的 custom YAML 回填表單值，不要把還原前
    // 的目前表單值硬套回 runtime。
    const restored: Partial<RimeSettings> = {};
    const defaultSnapshot = files.find((file) => file.name === 'default.custom.yaml');
    const schemaSnapshot = files.find((file) => file.name === `${settings.schema}.custom.yaml`);
    // 快照裡沒有目前方案就沒有 index；有檔案時才依方案定義找 switch。
    const indexes = schemaSnapshot ? await schemaSwitchIndexes(settings.schema) : null;
    if (defaultSnapshot) {
      const managed = readDefaultManaged(defaultSnapshot.content || '');
      if (managed.pageSize !== undefined) restored.pageSize = managed.pageSize;
      if (managed.digitSeparatorAscii !== undefined) restored.digitSeparatorAscii = managed.digitSeparatorAscii;
    }
    if (schemaSnapshot) {
      const managed = readSchemaManaged(
        schemaSnapshot.content || '',
        indexes?.simplification ?? null,
        indexes?.asciiMode ?? null,
      );
      if (managed.showSpellingHints !== undefined) restored.showSpellingHints = managed.showSpellingHints;
      if (managed.defaultAsciiMode !== undefined) restored.defaultAsciiMode = managed.defaultAsciiMode;
      if (managed.hanziforms !== undefined) {
        restored.hanziforms = managed.hanziforms;
        restored.options = { ...settings.options, simplification: managed.hanziforms !== 'trad' };
      }
    }
    if (Object.keys(restored).length > 0) {
      settings = await updateSettings(restored);
    }
    // 不論快照有沒有目前方案的檔案，都從實際寫回的檔案重算 baseline；沒同步時
    // nativeDirty 會是 true，畫面才不會假裝已套用。
    await refreshNativeBaseline();
    // 表單也跟著回填，避免畫面停留在還原前的值。
    const digitInput = document.querySelector<HTMLInputElement>('#digit-separator-ascii');
    if (digitInput) digitInput.checked = settings.digitSeparatorAscii;
    const hintsInput = document.querySelector<HTMLInputElement>('#spelling-hints');
    if (hintsInput) hintsInput.checked = settings.showSpellingHints;
    const asciiInput = document.querySelector<HTMLInputElement>('#default-ascii');
    if (asciiInput) asciiInput.checked = settings.defaultAsciiMode;
    const pageSizeValue = document.querySelector<HTMLOutputElement>('#page-size-value');
    if (pageSizeValue) pageSizeValue.textContent = String(settings.pageSize);
    syncOptionSegments();
    toast('已復原到上次部署前的設定');
    await refreshFileList();
    if (settings.enabled) {
      await callEngine('setIME', { schema: settings.schema }).catch(() => undefined);
      for (const [name, value] of Object.entries(settings.options)) {
        await callEngine('setOption', { option: name, value }).catch(() => undefined);
      }
      await callEngine('setPageSize', { size: settings.pageSize }).catch(() => undefined);
    }
    editorSaved = '';
  } catch (error) {
    setDeployStatus(`還原失敗：${String(error)}`);
    toast(`還原失敗：${String(error)}`, 'error');
  } finally {
    releaseDeployLock();
    deploying = false;
    window.clearInterval(deployTimer);
    const applyButton = document.querySelector<HTMLButtonElement>('#apply-native');
    if (applyButton) {
      applyButton.disabled = false;
      applyButton.setAttribute('aria-busy', 'false');
      applyButton.textContent = tr(needsSlowDeploy() ? '套用並部署' : '套用設定');
    }
  }
}


/**
 * 進階編輯器存檔：把 YAML 裡表單管理的 key 回寫 settings。
 *
 * 只有檔案真的寫了的值才回寫（沒寫的沿用表單）。這樣「在 YAML 改」與
 * 「在表單改」都是最後動作的人贏，不會互相默默覆蓋。
 *
 * 只有目前方案的 schema 檔才回寫字形／拼音提示：那些是全域表單值，改別的
 * 方案檔案不該順手把目前方案的表單翻掉。
 */
async function syncSettingsFromManagedYaml(
  content: string,
  kind: RimeConfigKind,
  base: string,
  indexes: { simplification: number | null; asciiMode: number | null } | null,
): Promise<void> {
  const patch: Partial<RimeSettings> = {};
  if (kind === 'default') {
    const managed = readDefaultManaged(content);
    if (managed.pageSize !== undefined) patch.pageSize = managed.pageSize;
    patch.digitSeparatorAscii = managed.digitSeparatorAscii;
    // 檔案有 schema_list 才回寫；未安裝的方案留給檔案，表單不假裝它存在。
    const listed = (managed.enabledSchemas ?? []).filter((id) => isSchemaInstalled(id));
    if (listed.length > 0) patch.enabledSchemas = listed;
  } else if (base === settings.schema) {
    const managed = readSchemaManaged(
      content,
      indexes?.simplification ?? null,
      indexes?.asciiMode ?? null,
    );
    if (managed.showSpellingHints !== undefined) patch.showSpellingHints = managed.showSpellingHints;
    if (managed.defaultAsciiMode !== undefined) patch.defaultAsciiMode = managed.defaultAsciiMode;
    if (managed.hkOpencc !== undefined) patch.hkOpencc = managed.hkOpencc;
    if (managed.hanziforms !== undefined) {
      patch.hanziforms = managed.hanziforms;
      patch.options = { ...settings.options, simplification: managed.hanziforms !== 'trad' };
    }
  }
  if (Object.keys(patch).length === 0) return;
  settings = await updateSettings(patch);
  paintNativeFormFromSettings();
}

/**
 * 編輯共享檔：先複製一份到 /rime 再寫入，之後 Rime 會用使用者的版本。
 *
 * 這是 Rime 官方的覆蓋方式（使用者目錄優先於共享目錄），重新載入不會消失，
 * 也不像「上傳／取代」只活到這個 session。要回到內建版本就按「還原」刪掉覆蓋。
 */
async function saveSharedAsUser(deploy: boolean): Promise<void> {
  if (deploying) return;
  if (fsReadResult?.text === undefined) {
    toast('二進位或過大的檔案不能在這裡儲存；請下載或上傳取代。', 'error');
    return;
  }
  const override = sharedOverridePath(activeConfig);
  if (!override) {
    toast('這個共享目錄不支援覆寫', 'error');
    return;
  }
  const error = validateRawFile(activeConfig, editorContent);
  if (error) {
    toast(error, 'error');
    const inline = document.querySelector<HTMLElement>('#editor-error');
    if (inline) {
      inline.textContent = error;
      inline.hidden = false;
    }
    return;
  }
  const exists = fsEntries.some((entry) => entry.path === override);
  if (!exists && !await askConfirm(
    `「${activeConfig}」是內建共享檔。\n\n儲存會先複製一份到 ${override}，之後 Rime 會用你的版本；按「還原」可刪掉覆蓋、回到內建版。要繼續嗎？`,
    `“${activeConfig}” is a built-in shared file.\n\nSaving copies it to ${override}; Rime will then use your copy. Use “Restore” to delete the override and go back to the built-in version. Continue?`,
  )) {
    return;
  }
  try {
    // fsPersist 決定 /rime 的覆蓋路徑（opencc 會放進 /rime/opencc），
    // 再用 fsWrite 寫入編輯器內容；fsWrite 會同步到 IndexedDB。
    const result = await callEngine<{ path: string }>('fsPersist', { path: activeConfig });
    await callEngine('fsWrite', { path: result.path, text: editorContent });
    activeConfig = result.path.slice('/rime/'.length);
    editorSaved = editorContent;
    editorDirty = false;
    const nameEl = document.querySelector<HTMLElement>('#editor-name');
    if (nameEl) nameEl.textContent = activeConfig;
    await refreshFileList();
    await loadFsTree();
    updateTreeSelection();
    updateEditorMeta();
    toast(`已存到 ${result.path}；之後以你的版本為準，按「還原」可刪掉覆蓋。`);
    if (deploy) {
      // 部署交給既有的原始檔流程：檔案已經寫入 /rime，直接部署即可。
      await saveRawConfig(true);
    }
  } catch (saveError) {
    const inline = document.querySelector<HTMLElement>('#editor-error');
    if (inline) {
      inline.textContent = `儲存失敗：${String(saveError)}`;
      inline.hidden = false;
    }
    toast(`儲存失敗：${String(saveError)}`, 'error');
  }
}

async function saveConfig(deploy: boolean): Promise<void> {
  if (deploying) return;
  if (isSharedConfig(activeConfig)) {
    await saveSharedAsUser(deploy);
    return;
  }
  if (isRawConfig(activeConfig)) {
    await saveRawConfig(deploy);
    return;
  }
  if (isThemeConfig(activeConfig)) {
    const parsed = parseBrowserThemeYaml(editorContent);
    if (parsed.error || !parsed.theme) {
      // 格式錯誤時不改 settings、不顯示「已套用」；把錯誤留在 toast 與部署紀錄。
      const message = parsed.error ?? '外觀檔格式不正確';
      toast(`套用外觀失敗：${message}`, 'error');
      showDeployLog(`套用外觀失敗：${message}`);
      const status = document.querySelector<HTMLElement>('#editor-status');
      if (status) status.innerHTML = `<span class="bad">${escapeHtml(message)}</span>`;
      return;
    }
    try {
      settings = await queueSettings({ candidateTheme: parsed.theme });
      editorSaved = editorContent;
      editorDirty = false;
      updateEditorMeta();
      toast('已套用外觀；候選窗立即生效');
    } catch (error) {
      toast(`套用外觀失敗：${String(error)}`, 'error');
    }
    return;
  }
  const validation = validateConfig(editorContent);
  if (validation.tone === 'bad') {
    toast('YAML 有語法錯誤，請先修正', 'error');
    return;
  }

  const releaseDeployLock = await acquireDeployLock();
  if (!releaseDeployLock) {
    toast('另一個設定頁正在部署，請稍候', 'error');
    return;
  }
  deploying = true;
  updateEditorMeta();
  showDeployLog(deploy ? '正在寫入設定並部署；所有分頁輸入會暫停 10–30 秒…' : '正在寫入設定檔…');
  // 部署回滾：舊內容與進度旗標要在 try 之外宣告，catch 才看得到。
  let rollback: ConfigRead | null = null;
  let writtenForRollback = false;
  let deploySucceeded = false;
  try {
    const kind = configKind(activeConfig);
    const base = activeConfig.replace(/\.custom\.yaml$/, '');
    const indexes = kind === 'schema' ? await schemaSwitchIndexes(base) : null;
    // 進階編輯器存檔時，YAML 是這次的真相：先把檔案裡的 managed key 回寫表單／
    // runtime，再 merge。沒回寫的話，表單會用舊值把使用者剛改的 page_size、
    // 拼音提示或字形蓋回去。
    await syncSettingsFromManagedYaml(editorContent, kind, base, indexes);
    const settingsForMerge: RimeSettings = { ...settings, enabledSchemas: enabledInstalledSchemas() };
    // 只有「短語範圍包含這個方案」才寫 custom_phrase；不能只看短語是否非空，
    // 否則儲存別的高速方案時會把 translator 掛進去。
    const phraseEnabled =
      kind === 'schema' && hasCustomPhrases(settings.customPhraseText) && phraseDeployTargets().includes(base);
    const content = mergeManagedConfig(
      editorContent,
      kind,
      settingsForMerge,
      phraseEnabled,
      indexes?.simplification ?? null,
      kind === 'schema' ? base : undefined,
      customSchemas.map((entry) => entry.id),
      indexes?.asciiMode ?? null,
      // 檔案已經寫的 managed key 不覆蓋；表單只補檔案沒寫的。
      { yamlWins: true },
    );
    // 部署失敗時要把寫檔回滾：先快取舊內容。檔案原本不存在就沒有
    // 可回滾的內容，退回單純報錯。
    rollback = deploy
      ? await callEngine<ConfigRead>('configRead', { name: activeConfig }).catch(() => null)
      : null;
    await callEngine('configWrite', { name: activeConfig, content });
    writtenForRollback = true;
    // 在進階編輯器存 schema 時也可能寫入 custom_phrase；記下這個方案由表單托管，
    // 之後清空短語才會把 translator 移除。phraseEnabled 為 false 時不要在這裡刪，
    // 交給 applyNativeSettings 依 customPhraseScope 統一處理。
    if (phraseEnabled) {
      settings = await updateSettings({
        customPhraseSchemas: [...new Set([...settings.customPhraseSchemas, base])],
      });
    }
    // 表單管理的 key 會補進檔案；把編輯器同步成「檔案真正長怎樣」，
    // 否則狀態列會繼續說「patch 是空的」，跟存檔結果矛盾。
    if (content !== editorContent) {
      editorContent = content;
      editorSaved = content;
      yamlView?.dispatch({ changes: { from: 0, to: yamlView.state.doc.length, insert: content } });
      const dirty = document.querySelector<HTMLElement>('#editor-dirty');
      if (dirty) dirty.style.display = 'none';
      editorDirty = false;
    }
    editorSaved = editorContent;
    document.querySelector<HTMLElement>('#editor-error')?.setAttribute('hidden', '');
    void loadFsTree();
    updateEditorMeta();
    // YAML 是這次的真相：重算 baseline，才不會還掛著「表單有未套用的變更」。
    await refreshNativeBaseline();

    if (deploy) {
      showDeployLog('部署中：重新編譯方案與字典，約需 10–30 秒…');
      const result = await callEngine<DeployResult>('deploy', {
        files: [{ name: activeConfig, content }],
      });
      deploySucceeded = true;
      showDeployLog(
        `部署完成（${result.status}）：${result.schemas.map((schema) => schema.name).join('、')}`,
      );
      toast('設定已部署');
      if (settings.enabled) {
        await callEngine('setIME', { schema: settings.schema }).catch(() => undefined);
        for (const [name, value] of Object.entries(settings.options)) {
          await callEngine('setOption', { option: name, value }).catch(() => undefined);
        }
        await callEngine('setPageSize', { size: settings.pageSize }).catch(() => undefined);
      }
      await refreshFileList();
      updateEditorMeta();
    } else {
      showDeployLog('已寫入 /rime。按「儲存並部署」才會套用。');
      toast('已儲存；部署後生效');
    }
  } catch (error) {
    // configWrite 已落地但部署失敗：回寫部署前的內容並還原 editorSaved，
    // 狀態列的 dirty 徽章會在 finally 的 updateEditorMeta 重新亮起，
    // 不會誤導「新內容已安全落地」（比照 applyNativeSettings 的復原模式）。
    if (deploy && writtenForRollback && !deploySucceeded && rollback?.exists) {
      await callEngine('configWrite', { name: activeConfig, content: rollback.content }).catch(
        () => undefined,
      );
      editorSaved = rollback.content;
      const inline = document.querySelector<HTMLElement>('#editor-error');
      if (inline) {
        inline.textContent = `部署失敗，已自動復原到部署前的檔案內容：${String(error)}`;
        inline.hidden = false;
      }
      showDeployLog(`部署失敗，已自動復原到部署前的檔案內容：${String(error)}`);
      toast('部署失敗，已自動復原到部署前的檔案內容', 'error');
    } else {
      const inline = document.querySelector<HTMLElement>('#editor-error');
      if (inline) {
        inline.textContent = `${deploy ? '部署' : '儲存'}失敗：${String(error)}`;
        inline.hidden = false;
      }
      showDeployLog(`操作失敗：${String(error)}`);
      toast(deploy ? '部署失敗，請看編輯器下方' : '儲存失敗，請看編輯器下方', 'error');
      try {
        const logs = await callEngine<string[]>('debugLogs');
        const relevant = logs.filter((line) => /error|failed|missing/i.test(line)).slice(-8);
        if (relevant.length) showDeployLog(`操作失敗：${String(error)}\n\n${relevant.join('\n')}`);
      } catch {
        // Logs are best-effort only.
      }
    }
  } finally {
    releaseDeployLock();
    deploying = false;
    updateEditorMeta();
  }
}

function validateRawFile(name: string, content: string): string | null {
  if (!content.trim()) return '檔案是空的；Rime 可能載入失敗。';
  if (name.endsWith('.dict.yaml')) {
    if (!/^---\s*$/m.test(content)) return '字典檔缺少 YAML 標頭（---）。';
    return null;
  }
  if (name.endsWith('.yaml') || name.endsWith('.yml')) {
    try {
      const doc = parseDocument(content);
      if (doc.errors.length) return `YAML 語法錯誤：${doc.errors[0]?.message ?? ''}`;
    } catch (error) {
      return `YAML 語法錯誤：${error instanceof Error ? error.message : String(error)}`;
    }
    return null;
  }
  if (name.endsWith('.json')) {
    try {
      JSON.parse(content);
    } catch (error) {
      return `JSON 語法錯誤：${error instanceof Error ? error.message : String(error)}`;
    }
  }
  return null;
}

/**
 * Save a raw /rime text file (schema, dict, lua, json, txt). Unlike custom
 * YAML these are not merged with form settings; deploy mirrors schema/OpenCC
 * edits to the shared directory and recompiles.
 */
async function saveRawConfig(deploy: boolean): Promise<void> {
  if (deploying) return;
  if (fsReadResult?.text === undefined) {
    toast('二進位或過大的檔案不能在這裡儲存；請下載或上傳取代。', 'error');
    return;
  }
  const error = validateRawFile(activeConfig, editorContent);
  if (error) {
    toast(error, 'error');
    const inline = document.querySelector<HTMLElement>('#editor-error');
    if (inline) {
      inline.textContent = error;
      inline.hidden = false;
    }
    return;
  }
  const releaseDeployLock = await acquireDeployLock();
  if (!releaseDeployLock) {
    toast('另一個設定頁正在部署，請稍候', 'error');
    return;
  }
  deploying = true;
  updateEditorMeta();
  showDeployLog(deploy ? '正在寫入原始檔並部署…' : '正在寫入原始檔…');
  try {
    await callEngine('fsWrite', { path: `/rime/${activeConfig}`, text: editorContent });
    editorSaved = editorContent;
    editorDirty = false;
    await refreshFileList();
    await loadFsTree();
    document.querySelector<HTMLElement>('#editor-error')?.setAttribute('hidden', '');
    updateEditorMeta();
    if (deploy) {
      showDeployLog('部署中：重新編譯方案與字典，約需 10–30 秒…');
      const result = await callEngine<DeployResult>('deploy');
      showDeployLog(
        `部署完成（${result.status}）：${result.schemas.map((schema) => schema.name).join('、')}`,
      );
      toast('檔案已儲存並部署');
      if (settings.enabled) {
        await callEngine('setIME', { schema: settings.schema }).catch(() => undefined);
        for (const [name, value] of Object.entries(settings.options)) {
          await callEngine('setOption', { option: name, value }).catch(() => undefined);
        }
        await callEngine('setPageSize', { size: settings.pageSize }).catch(() => undefined);
      }
      await refreshFileList();
      updateEditorMeta();
    } else {
      showDeployLog('已寫入 /rime。按「儲存並部署」才會套用。');
      toast('已儲存；部署後生效');
    }
  } catch (deployError) {
    const inline = document.querySelector<HTMLElement>('#editor-error');
    if (inline) {
      inline.textContent = `${deploy ? '部署' : '儲存'}失敗：${String(deployError)}`;
      inline.hidden = false;
    }
    showDeployLog(`操作失敗：${String(deployError)}`);
    toast(deploy ? '部署失敗，請看編輯器下方' : '儲存失敗，請看編輯器下方', 'error');
    try {
      const logs = await callEngine<string[]>('debugLogs');
      const relevant = logs.filter((line) => /error|failed|missing/i.test(line)).slice(-8);
      if (relevant.length) showDeployLog(`操作失敗：${String(deployError)}\n\n${relevant.join('\n')}`);
    } catch {
      // Logs are best-effort only.
    }
  } finally {
    releaseDeployLock();
    deploying = false;
    updateEditorMeta();
  }
}

type DiagState = 'pass' | 'warn' | 'fail' | 'info' | 'skip';
type DiagReason =
  | 'disabled'
  | 'excluded'
  | 'stale'
  | 'no-target'
  | 'restricted'
  | 'discarded'
  | 'no-candidates'
  | 'background';

type DiagActionKind =
  | 'rerun'
  | 'restart-engine'
  | 'reload-tab'
  | 'focus-tab'
  | 'enable-rime'
  | 'open-sites'
  | 'open-test-tab'
  | 'reload-extension'
  | 'copy-json';

interface DiagAction {
  kind: DiagActionKind;
  tabId?: number;
}

interface DiagCheck {
  /** Stable id: render ordering and the overview both use it. */
  id: string;
  label: string;
  state: DiagState;
  detail: string;
  reason?: DiagReason;
  action?: DiagAction;
  actionLabel?: string;
}

interface DiagTab {
  id: number;
  url: string;
  title: string;
  host: string;
  windowId?: number;
  index: number;
  active: boolean;
  discarded: boolean;
  lastAccessed: number;
}

interface DiagPageState {
  ok?: boolean;
  enabled?: boolean;
  attached?: boolean;
  blacklisted?: boolean;
  overlayMounted?: boolean;
  quickMenuHost?: boolean;
  asciiMode?: boolean;
  schema?: string;
  topFrame?: boolean;
  insertStrategy?: string;
  visibility?: string;
  focused?: boolean;
}

interface DiagSampleState {
  ok?: boolean;
  sample?: string;
  state?: number;
  candidates?: number;
  error?: string;
}

interface DiagKeyProbe {
  key: string;
  code: string;
  keyCode: number;
  composing: boolean;
  repeat: boolean;
  at: number;
}

interface DiagOverview {
  state: DiagState;
  title: string;
  detail: string;
  action?: DiagAction;
  actionLabel?: string;
}

let diagChecks: DiagCheck[] = [];
let diagRunning = false;
let diagCheckedAt: number | null = null;
let diagEnv: Array<{ label: string; value: string }> = [];
let diagTabs: DiagTab[] = [];
let diagTargetId: number | null = null;
let diagRunTotal = 7;
let diagLoadedSchemas: string[] = [];
let diagPackCount: number | null = null;
let diagStorageBytes: number | null = null;
let diagPageFacts: Array<{ label: string; value: string }> = [];
let diagKeyProbe: DiagKeyProbe | null = null;
let diagKeyCompositionSeen = false;

const DIAG_STATE_LABELS: Record<DiagState, string> = {
  pass: '通過',
  warn: '注意',
  fail: '失敗',
  info: '資訊',
  skip: '未測試',
};

function diagBadge(state: DiagState): string {
  return `<span class="diag-badge" data-state="${state}">${DIAG_STATE_LABELS[state]}</span>`;
}

function diagIcon(state: DiagState): string {
  const paths: Record<DiagState, string> = {
    pass: '<path d="m5 12 4.5 4.5L19 7"/>',
    warn: '<path d="M12 4 3.5 19h17L12 4Z"/><path d="M12 9v4.5M12 16.3h.01"/>',
    fail: '<path d="m6 6 12 12M18 6 6 18"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 7.5h.01"/>',
    skip: '<path d="M6 12h12"/>',
  };
  return `<svg viewBox="0 0 24 24" aria-hidden="true">${paths[state]}</svg>`;
}

function browserLabel(): string {
  const ua = navigator.userAgent;
  const major = (version: string): string => version.split('.')[0] ?? version;
  // Chromium 系的 UA 都包含 Chrome 字樣；先比對更具體的品牌，才不會把
  // Edge／Opera／Vivaldi 都報成 Chrome。
  const edge = /Edg(?:A|iOS)?\/([\d.]+)/.exec(ua);
  if (edge) return `Edge ${major(edge[1]!)}`;
  const opera = /(?:OPR|OPiOS)\/([\d.]+)/.exec(ua);
  if (opera) return `Opera ${major(opera[1]!)}`;
  const vivaldi = /Vivaldi\/([\d.]+)/.exec(ua);
  if (vivaldi) return `Vivaldi ${major(vivaldi[1]!)}`;
  const samsung = /SamsungBrowser\/([\d.]+)/.exec(ua);
  if (samsung) return `Samsung Internet ${major(samsung[1]!)}`;
  const firefox = /(?:Firefox|FxiOS)\/([\d.]+)/.exec(ua);
  if (firefox) return `Firefox ${major(firefox[1]!)}`;
  const chrome = /(?:Chrome|CriOS)\/([\d.]+)/.exec(ua);
  if (chrome) return `Chrome ${major(chrome[1]!)}`;
  return ua;
}

class DiagTimeoutError extends Error {}

/** Resolve with a value, or with a reason instead of losing the error message. */
async function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
): Promise<{ ok: true; value: T } | { ok: false; reason: 'timeout' | 'error'; error?: string }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const value = await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new DiagTimeoutError()), ms);
      }),
    ]);
    return { ok: true, value };
  } catch (error) {
    if (error instanceof DiagTimeoutError) return { ok: false, reason: 'timeout' };
    return { ok: false, reason: 'error', error: error instanceof Error ? error.message : String(error) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? '');
}

function isNoReceiverError(error: unknown): boolean {
  const message = errorText(error).toLowerCase();
  return (
    message.includes('receiving end does not exist') ||
    message.includes('could not establish connection') ||
    message.includes('message port closed') ||
    message.includes('no tab with id')
  );
}

function isRestrictedTab(url: string): boolean {
  return /chromewebstore\.google\.com|chrome\.google\.com\/webstore|\.pdf(?:$|[?#])/i.test(url);
}

function isLoginHost(host: string): boolean {
  return /(^|\.)(accounts\.google\.com|login\.microsoftonline\.com|login\.live\.com|signin\.aws\.amazon\.com)$/i.test(
    host,
  );
}

function shortText(value: string, max = 46): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function diagThemeLabel(): string {
  return settings.theme === 'auto' ? '跟隨系統' : settings.theme === 'light' ? '淺色' : '深色';
}

function diagLanguageLabel(): string {
  if (settings.language === 'auto') return '跟隨瀏覽器';
  if (settings.language === 'en') return 'English';
  return settings.language === 'zh-Hans' ? '簡體中文' : '繁體中文';
}

function diagSelectedTab(): DiagTab | null {
  return diagTabs.find((tab) => tab.id === diagTargetId) ?? null;
}

/** Send to the top frame only; a child frame answering would make the result misleading. */
function sendToDiagTab<T>(tabId: number, message: object): Promise<T> {
  const send = browser.tabs.sendMessage as unknown as (
    id: number,
    payload: object,
    options?: { frameId?: number },
  ) => Promise<T>;
  return send(tabId, message, { frameId: 0 });
}

async function collectDiagTabs(): Promise<DiagTab[]> {
  const tabs = await browser.tabs.query({});
  return tabs
    .filter((tab): tab is typeof tab & { id: number; url: string } => tab.id !== undefined && /^https?:/i.test(tab.url ?? ''))
    .map((tab) => ({
      id: tab.id,
      url: tab.url,
      title: tab.title?.trim() || tab.url,
      host: (() => {
        try {
          return new URL(tab.url).hostname;
        } catch {
          return tab.url;
        }
      })(),
      windowId: tab.windowId,
      index: tab.index,
      active: Boolean(tab.active),
      discarded: Boolean((tab as { discarded?: boolean }).discarded),
      lastAccessed: Number((tab as { lastAccessed?: number }).lastAccessed ?? 0),
    }))
    .sort(
      (left, right) =>
        Number(right.active) - Number(left.active) ||
        right.lastAccessed - left.lastAccessed ||
        right.index - left.index,
    );
}

function pickDiagTarget(tabs: DiagTab[]): DiagTab | null {
  const selected = diagTargetId === null ? undefined : tabs.find((tab) => tab.id === diagTargetId);
  if (selected) return selected;
  // The settings page itself is the active tab, so "most recent" is the best
  // proxy for the page the user was just on. Prefer a testable page over a
  // restricted one when both are equally recent.
  return tabs.find((tab) => !isRestrictedTab(tab.url)) ?? tabs[0] ?? null;
}

function refreshDiagEnv(): void {
  const chromeLike = (globalThis as { chrome?: { offscreen?: unknown } }).chrome;
  const target = diagSelectedTab();
  diagEnv = [
    { label: '瀏覽器', value: browserLabel() },
    { label: '擴充版本', value: `v${VERSION}` },
    {
      label: '引擎宿主',
      value: chromeLike?.offscreen ? 'offscreen 文件（Chromium）' : 'background 直接托管（Firefox 路徑）',
    },
    { label: '介面語言', value: diagLanguageLabel() },
    { label: '介面主題', value: diagThemeLabel() },
    { label: '目前方案', value: displaySchemaName(settings.schema) },
    {
      label: '已載入方案',
      value: diagLoadedSchemas.length ? diagLoadedSchemas.join('、') : '尚未取得',
    },
    { label: '已安裝方案包', value: diagPackCount === null ? '尚未讀取' : `${diagPackCount} 個` },
    {
      label: '本機儲存',
      value: diagStorageBytes === null ? '計算中…' : `${formatBytes(diagStorageBytes)}（IndexedDB）`,
    },
    {
      label: '測試分頁',
      value: target ? `${target.host} · ${shortText(target.title, 60)}` : '尚未選擇',
    },
    ...diagPageFacts,
    { label: '執行環境', value: navigator.platform || '—' },
    { label: '上次檢查', value: diagCheckedAt ? new Date(diagCheckedAt).toLocaleString() : '尚未檢查' },
  ];
}

function pushDiag(check: DiagCheck): void {
  diagChecks.push(check);
  if (page === 'diagnostics') renderDiagnostics();
}

function skipDiag(id: string, label: string, detail: string): DiagCheck {
  return { id, label, state: 'skip', detail };
}

function diagCounts(): Record<DiagState, number> {
  return diagChecks.reduce(
    (acc, check) => {
      acc[check.state] += 1;
      return acc;
    },
    { pass: 0, warn: 0, fail: 0, info: 0, skip: 0 } as Record<DiagState, number>,
  );
}

function diagOverview(): DiagOverview {
  if (diagRunning) {
    return {
      state: 'info',
      title: '檢查中…',
      detail: diagChecks.length
        ? `已完成 ${diagChecks.length}／${diagRunTotal} 項，正在確認下一層。`
        : '正在啟動引擎與讀取目前設定。',
    };
  }
  if (!diagChecks.length) {
    return {
      state: 'info',
      title: '準備檢查',
      detail: '進入診斷頁會自動跑一輪；也可以按「重新檢查」。通常幾秒，某一層逾時時最長約 16 秒。',
    };
  }

  const counts = diagCounts();
  const firstFail = diagChecks.find((check) => check.state === 'fail');
  const firstWarn = diagChecks.find((check) => check.state === 'warn');
  const keys = diagChecks.find((check) => check.id === 'keys');
  const target = diagChecks.find((check) => check.id === 'target');

  if (firstFail) {
    return {
      state: 'fail',
      title: `${counts.fail} 項需要處理`,
      detail: '先修最上面紅色的那一項；下面的檢查結果會說明下一步。',
      action: firstFail.action,
      actionLabel: firstFail.actionLabel,
    };
  }
  if (keys?.reason === 'disabled') {
    return {
      state: 'warn',
      title: '流雲目前關閉',
      detail: '開啟後才會攔截按鍵；按下面的按鈕即可啟用。',
      action: { kind: 'enable-rime' },
      actionLabel: '啟用流雲',
    };
  }
  if (target?.reason === 'no-target') {
    return {
      state: 'info',
      title: '還沒有可測試的網頁',
      detail: '開一個一般網站，或按下面的按鈕開啟測試頁，再回來檢查。',
      action: { kind: 'open-test-tab' },
      actionLabel: '開啟測試頁',
    };
  }
  if (keys?.reason === 'excluded') {
    return {
      state: 'info',
      title: '這個網站不攔按鍵',
      detail: '網域在排除名單，Rime 本身沒有故障；要在此站使用請調整排除名單。',
      action: { kind: 'open-sites' },
      actionLabel: '管理排除名單',
    };
  }
  if (firstWarn) {
    return {
      state: 'warn',
      title: `${counts.warn} 項需要注意`,
      detail: '基本輸入應該可用；下面標「注意」的項目有說明。',
      action: firstWarn.action,
      actionLabel: firstWarn.actionLabel,
    };
  }
  return {
    state: 'pass',
    title: '可以正常輸入',
    detail:
      counts.info > 0
        ? '引擎、測試分頁與按鍵監聽都正常；標「資訊」的項目只是補充。'
        : '引擎、測試分頁與按鍵監聽都正常。',
  };
}

function diagTargetOptions(): string {
  if (!diagTabs.length) return '<option value="">沒有可測試的網頁分頁</option>';
  return diagTabs
    .map(
      (tab) =>
        `<option value="${tab.id}"${tab.id === diagTargetId ? ' selected' : ''} data-no-i18n>${escapeHtml(
          `${tab.host} — ${shortText(tab.title, 34)}${tab.discarded ? '（休眠）' : ''}`,
        )}</option>`,
    )
    .join('');
}

function diagActionAttrs(action: DiagAction): string {
  return `data-diag-action="${action.kind}"${
    action.tabId === undefined ? '' : ` data-diag-tab="${action.tabId}"`
  }`;
}

function renderDiagStep(check: DiagCheck): string {
  const action =
    check.action && check.actionLabel
      ? `<button class="btn small" type="button" ${diagActionAttrs(check.action)} ${diagRunning ? 'disabled' : ''}>${escapeHtml(
          check.actionLabel,
        )}</button>`
      : '';
  return `<li class="diag-step" data-state="${check.state}">
    <span class="diag-step-mark" aria-hidden="true">${diagIcon(check.state)}</span>
    <div class="diag-step-copy">
      <div class="diag-step-head"><span class="diag-step-name">${escapeHtml(check.label)}</span>${diagBadge(
        check.state,
      )}</div>
      <p>${escapeHtml(check.detail)}</p>
    </div>
    ${action ? `<div class="diag-step-side">${action}</div>` : ''}
  </li>`;
}

function diagMetaLine(): string {
  const target = diagSelectedTab();
  const parts = [
    browserLabel(),
    `v${VERSION}`,
    diagCheckedAt ? new Date(diagCheckedAt).toLocaleTimeString() : '尚未檢查',
  ];
  if (target) parts.push(target.host);
  return parts
    .map((part, index) => `${index ? '<span class="diag-dot" aria-hidden="true">·</span>' : ''}<span>${escapeHtml(part)}</span>`)
    .join('');
}

function diagKeyVerdict(): { state: DiagState; main: string; sub: string; note: string } {
  if (!diagKeyProbe) {
    return {
      state: 'info',
      main: '點一下這裡，然後按 A、1 或 Shift',
      sub: '只會顯示按鍵資訊，不會送出、不會儲存。',
      note: diagKeyCompositionSeen
        ? '剛才偵測到系統輸入法組字；如果現在打不出字，請確認作業系統輸入法已切到 ABC／英文（美國）。'
        : '',
    };
  }
  const probe = diagKeyProbe;
  const main = `key ${probe.key || '—'} · code ${probe.code || '—'} · keyCode ${probe.keyCode}`;
  if (probe.composing || probe.keyCode === 229) {
    return {
      state: 'warn',
      main,
      sub: '這次按鍵被系統輸入法接手了（isComposing／keyCode 229）。',
      note: '請把作業系統輸入法切到 ABC／英文（美國），再按一次。Rime 收不到被系統輸入法吃掉的按鍵。',
    };
  }
  if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(probe.key)) {
    return {
      state: 'info',
      main,
      sub: '收到修飾鍵。',
      note: '請按 A、1 或空白鍵，確認字母鍵也會送進來。',
    };
  }
  return {
    state: 'pass',
    main,
    sub: '瀏覽器有把原始按鍵送進來，keydown 正常。',
    note: '這裡只測 keydown；真正的注入與候選窗要切到測試分頁打一個字。',
  };
}

function paintDiagKeyProbe(): void {
  const pad = document.querySelector<HTMLElement>('#diag-key-pad');
  const main = document.querySelector<HTMLElement>('#diag-key-main');
  const sub = document.querySelector<HTMLElement>('#diag-key-sub');
  const badge = document.querySelector<HTMLElement>('#diag-key-badge');
  const note = document.querySelector<HTMLElement>('#diag-key-note');
  if (!pad || !main || !sub || !badge || !note) return;
  const verdict = diagKeyVerdict();
  pad.dataset.state = verdict.state;
  main.textContent = verdict.main;
  sub.textContent = verdict.sub;
  badge.innerHTML = diagBadge(verdict.state);
  note.textContent = verdict.note;
  note.hidden = !verdict.note;
}

function renderDiagKeyCard(): string {
  return `<div class="card diag-key-card">
    <div class="card-head"><div><h2>按鍵快速檢查</h2><p>先切到 ABC／英文（美國），再點下面的框按幾個鍵。這裡只確認瀏覽器有沒有把按鍵送進來。</p></div></div>
    <div class="card-body">
      <div class="diag-key-pad" id="diag-key-pad" tabindex="0" role="group" aria-label="按鍵測試區" aria-describedby="diag-key-main diag-key-sub">
        <span class="diag-key-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.01M11 10h.01M15 10h.01M18 10h.01M7 14h.01M18 14h.01M10 14h4"/></svg></span>
        <span class="diag-key-copy"><span class="diag-key-main" id="diag-key-main">點一下這裡，然後按 A、1 或 Shift</span><span class="diag-key-sub" id="diag-key-sub">只會顯示按鍵資訊，不會送出、不會儲存。</span></span>
        <span class="diag-key-badge" id="diag-key-badge"></span>
      </div>
      <p class="diag-key-note" id="diag-key-note" hidden></p>
    </div>
  </div>`;
}

function renderDiagDetails(): string {
  return `<details class="card diag-details">
    <summary>
      <span class="diag-details-title">技術細節</span>
      <span class="diag-details-hint">瀏覽器、引擎、儲存與目前設定</span>
      <span class="diag-details-chevron" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg></span>
    </summary>
    <div class="about-grid">
      ${diagEnv.map((row) => `<div class="about-row"><span>${escapeHtml(row.label)}</span><span>${escapeHtml(row.value)}</span></div>`).join('')}
    </div>
    <div class="diag-details-actions">
      <button class="btn small" type="button" id="diag-restart" ${diagRunning ? 'disabled' : ''}>重新啟動引擎</button>
      <button class="btn small" type="button" id="diag-reload-extension" ${diagRunning ? 'disabled' : ''}>重新載入擴充功能</button>
      <button class="btn small ghost" type="button" id="diag-copy-json" ${diagChecks.length ? '' : 'disabled'}>複製 JSON</button>
    </div>
  </details>`;
}

function renderDiagHelp(): string {
  return `<div class="card diag-help">
    <div class="card-head"><div><h2>打不出字？先確認這三件事</h2><p>這三件事比任何一項檢查都常見。</p></div></div>
    <div class="card-body">
      <ol class="help-steps">
        <li>把作業系統的輸入法切成 ABC／英文（美國）。系統輸入法會先攔截按鍵，Rime 收不到。</li>
        <li>在網頁的輸入框按 <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd>，確認工具列圖示顯示「中」。</li>
        <li>還是不行，先看上面紅色的那一層；中斷的那一層通常有對應的處理按鈕。</li>
      </ol>
      <p class="action-note">若全部通過但還是打不出字，通常是網站把按鍵吃掉，或這個頁面沒有可插入的欄位（PDF、chrome://、畫布）。可以先在「網站」頁把該站加入排除名單，或換一個一般輸入框再試。</p>
    </div>
  </div>`;
}

function renderDiagnostics(): void {
  const content = el<HTMLDivElement>('#content');
  const overview = diagOverview();
  const target = diagSelectedTab();
  const progress = diagRunning ? Math.round((diagChecks.length / diagRunTotal) * 100) : 100;
  const rows = diagChecks.length
    ? diagChecks.map(renderDiagStep).join('')
    : `<li class="diag-step is-loading" data-state="info"><span class="diag-step-mark" aria-hidden="true">${diagIcon(
        'info',
      )}</span><div class="diag-step-copy"><div class="diag-step-head"><span class="diag-step-name">${
        diagRunning ? '正在檢查…' : '尚未檢查'
      }</span></div><p>${
        diagRunning ? '正在啟動引擎與讀取設定，結果會逐項出現。' : '正在準備檢查；結果會逐項出現。'
      }</p></div></li>`;
  const primaryAction =
    overview.action && overview.actionLabel
      ? `<button class="btn primary" type="button" ${diagActionAttrs(overview.action)} ${diagRunning ? 'disabled' : ''}>${escapeHtml(
          overview.actionLabel,
        )}</button>`
      : '';
  const runClass = overview.action ? 'btn' : 'btn primary';

  content.innerHTML = `<section class="page-section diag-page">
    <div class="diag-hero" data-state="${overview.state}">
      <span class="diag-hero-icon" aria-hidden="true">${diagIcon(overview.state)}</span>
      <div class="diag-hero-copy">
        <h2>${escapeHtml(overview.title)}</h2>
        <p>${escapeHtml(overview.detail)}</p>
        <div class="diag-hero-meta">${diagMetaLine()}</div>
      </div>
      <div class="diag-hero-actions">
        ${primaryAction}
        <button class="${runClass}" type="button" id="diag-run" ${diagRunning ? 'disabled' : ''}>${
          diagRunning ? '檢查中…' : '重新檢查'
        }</button>
        <button class="btn ghost" type="button" id="diag-copy" ${diagChecks.length ? '' : 'disabled'}>複製報告</button>
      </div>
    </div>
    ${
      diagRunning
        ? `<div class="diag-progress" role="progressbar" aria-label="檢查進度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}"><span style="width:${progress}%"></span></div>`
        : ''
    }

    <div class="card diag-path-card">
      <div class="card-head">
        <div><h2>檢查結果</h2><p>從引擎到按鍵逐層確認；中斷的那一層通常可以直接處理。</p></div>
        <div class="diag-target-control">
          <label for="diag-target">測試分頁</label>
          <select id="diag-target" ${diagRunning || !diagTabs.length ? 'disabled' : ''}>${diagTargetOptions()}</select>
          <button class="btn small" type="button" id="diag-reload-tab" ${
            target && !diagRunning ? '' : 'disabled'
          }>重新整理</button>
          <button class="btn small ghost" type="button" id="diag-focus-tab" ${
            target && !diagRunning ? '' : 'disabled'
          }>切到分頁</button>
        </div>
      </div>
      <ol class="diag-path">${rows}</ol>
    </div>

    ${renderDiagKeyCard()}
    ${renderDiagDetails()}
    ${renderDiagHelp()}
  </section>`;

  bindDiagEvents();
  if (!diagChecks.length && !diagRunning) void runDiagnostics();
}

function diagReportText(): string {
  const overview = diagOverview();
  const target = diagSelectedTab();
  const lines = [
    '# 流雲輸入法診斷報告',
    '',
    `- 時間：${new Date(diagCheckedAt ?? Date.now()).toLocaleString()}`,
    `- 擴充版本：v${VERSION}`,
    `- 瀏覽器：${navigator.userAgent}`,
    `- 執行環境：${navigator.platform || '—'}`,
    `- 測試分頁：${target ? `${target.host}（${target.url}）` : '無'}`,
    `- 整體判定：${overview.title}`,
    '',
    '## 檢查',
    ...diagChecks.map((check) => `- [${DIAG_STATE_LABELS[check.state]}] ${check.label}：${check.detail}`),
    '',
    '## 設定',
    `- 啟用：${settings.enabled ? '是' : '否'}`,
    `- 目前方案：${settings.schema}`,
    `- 啟用的方案：${settings.enabledSchemas.join('、') || '—'}`,
    `- 排除名單：${settings.blacklist.join('、') || '—'}`,
    `- 網站方案：${Object.keys(settings.siteSchemas).length} 條`,
    `- 跨裝置同步：${settings.syncSettings ? '開' : '關'}`,
  ];
  return lines.join('\n');
}

function diagPayload(): unknown {
  const target = diagSelectedTab();
  return {
    extension: VERSION,
    browser: navigator.userAgent,
    platform: navigator.platform,
    overall: diagOverview(),
    env: diagEnv,
    checks: diagChecks,
    target: target ? { id: target.id, url: target.url, title: target.title, discarded: target.discarded } : null,
    at: diagCheckedAt,
    settings: {
      enabled: settings.enabled,
      schema: settings.schema,
      enabledSchemas: settings.enabledSchemas,
      blacklist: settings.blacklist,
      siteSchemas: settings.siteSchemas,
      syncSettings: settings.syncSettings,
      language: settings.language,
      theme: settings.theme,
    },
  };
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Extension pages usually have clipboard access, but locked-down profiles
    // can refuse it; keep a synchronous fallback.
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.append(area);
      area.select();
      const copied = document.execCommand('copy');
      area.remove();
      return copied;
    } catch {
      return false;
    }
  }
}

async function copyDiagReport(): Promise<void> {
  if (!diagChecks.length) return;
  const copied = await copyText(diagReportText());
  toast(copied ? '診斷報告已複製' : '複製失敗，請手動選取', copied ? 'ok' : 'error');
}

async function waitForDiagTabReady(tabId: number, timeout = 8000): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      const tab = await browser.tabs.get(tabId);
      if (tab.status === 'complete') return;
    } catch {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

async function handleDiagAction(action: DiagAction): Promise<void> {
  try {
    await runDiagAction(action);
  } catch (error) {
    toast(`操作失敗：${errorText(error)}`, 'error');
  }
}

async function runDiagAction(action: DiagAction): Promise<void> {
  const target = action.tabId === undefined
    ? diagSelectedTab()
    : diagTabs.find((tab) => tab.id === action.tabId) ?? null;

  switch (action.kind) {
    case 'rerun':
      await runDiagnostics();
      return;
    case 'restart-engine':
      if (
        !await askConfirm(
          '重新啟動引擎會中斷所有分頁正在組的字，約需 2–5 秒。要繼續嗎？',
          'Restarting the engine interrupts composition in every tab and takes about 2–5 seconds. Continue?',
        )
      ) {
        return;
      }
      await reloadEngine();
      await runDiagnostics();
      return;
    case 'enable-rime':
      await queueSettings({ enabled: true });
      toast('已啟用流雲，正在重新檢查…');
      await new Promise((resolve) => setTimeout(resolve, 450));
      await runDiagnostics();
      return;
    case 'open-sites':
      window.location.hash = '#sites';
      return;
    case 'open-test-tab': {
      const tab = await browser.tabs.create({ url: 'https://example.com/', active: false });
      if (tab.id === undefined) return;
      diagTargetId = tab.id;
      toast('已開啟測試頁，正在重新檢查…');
      await waitForDiagTabReady(tab.id);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await runDiagnostics();
      return;
    }
    case 'reload-tab': {
      if (!target) return;
      try {
        await browser.tabs.reload(target.id);
        toast('已重新整理分頁，正在重新檢查…');
        await waitForDiagTabReady(target.id);
        await new Promise((resolve) => setTimeout(resolve, 500));
        await runDiagnostics();
      } catch (error) {
        toast(`重新整理失敗：${errorText(error)}`, 'error');
      }
      return;
    }
    case 'focus-tab': {
      if (!target) return;
      try {
        await browser.tabs.update(target.id, { active: true });
        if (target.windowId !== undefined) {
          await browser.windows.update(target.windowId, { focused: true }).catch(() => undefined);
        }
        toast('已切到分頁；打完字再回來看結果。');
      } catch (error) {
        toast(`切換分頁失敗：${errorText(error)}`, 'error');
      }
      return;
    }
    case 'reload-extension':
      if (
        !await askConfirm(
          '重新載入擴充功能會中斷所有分頁的輸入，分頁需要重新整理後才會恢復。要繼續嗎？',
          'Reloading the extension interrupts input in every tab; pages must be refreshed afterwards. Continue?',
        )
      ) {
        return;
      }
      toast('正在重新載入擴充功能…');
      window.setTimeout(() => {
        void browser.runtime.reload();
      }, 120);
      return;
    case 'copy-json': {
      const copied = await copyText(JSON.stringify(diagPayload(), null, 2));
      toast(copied ? '診斷結果已複製' : '複製失敗，請手動選取', copied ? 'ok' : 'error');
      return;
    }
  }
}

function onDiagKeyDown(event: KeyboardEvent): void {
  // Tab must keep moving focus. Modified keys belong to the settings page
  // (Ctrl+K, Ctrl+Z), so only inspect unmodified typing keys.
  if (event.key === 'Tab') return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  event.preventDefault();
  event.stopPropagation();
  diagKeyProbe = {
    key: event.key,
    code: event.code,
    keyCode: event.keyCode,
    composing: event.isComposing || event.keyCode === 229,
    repeat: event.repeat,
    at: Date.now(),
  };
  if (!diagKeyProbe.composing) diagKeyCompositionSeen = false;
  paintDiagKeyProbe();
}

function bindDiagEvents(): void {
  const content = el<HTMLDivElement>('#content');
  if (!content.dataset.diagBound) {
    content.dataset.diagBound = '1';
    content.addEventListener('click', (event) => {
      const button = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-diag-action]');
      if (!button) return;
      const kind = button.dataset.diagAction as DiagActionKind | undefined;
      if (!kind) return;
      const tabId = Number(button.dataset.diagTab);
      void handleDiagAction({
        kind,
        tabId: Number.isInteger(tabId) && tabId > 0 ? tabId : undefined,
      });
    });
    content.addEventListener('change', (event) => {
      const select = (event.target as Element | null)?.closest<HTMLSelectElement>('#diag-target');
      if (!select) return;
      const id = Number(select.value);
      diagTargetId = Number.isInteger(id) && id > 0 ? id : null;
      void runDiagnostics();
    });
    content.addEventListener(
      'keydown',
      (event) => {
        const pad = (event.target as Element | null)?.closest<HTMLElement>('#diag-key-pad');
        if (pad) onDiagKeyDown(event as KeyboardEvent);
      },
      true,
    );
    content.addEventListener(
      'compositionstart',
      (event) => {
        const pad = (event.target as Element | null)?.closest<HTMLElement>('#diag-key-pad');
        if (!pad) return;
        diagKeyCompositionSeen = true;
        paintDiagKeyProbe();
      },
      true,
    );
  }

  document.querySelector<HTMLButtonElement>('#diag-run')?.addEventListener('click', () => void runDiagnostics());
  document.querySelector<HTMLButtonElement>('#diag-copy')?.addEventListener('click', () => void copyDiagReport());
  document.querySelector<HTMLButtonElement>('#diag-reload-tab')?.addEventListener('click', () => {
    const target = diagSelectedTab();
    if (target) void handleDiagAction({ kind: 'reload-tab', tabId: target.id });
  });
  document.querySelector<HTMLButtonElement>('#diag-focus-tab')?.addEventListener('click', () => {
    const target = diagSelectedTab();
    if (target) void handleDiagAction({ kind: 'focus-tab', tabId: target.id });
  });
  document.querySelector<HTMLButtonElement>('#diag-restart')?.addEventListener('click', () =>
    void handleDiagAction({ kind: 'restart-engine' }),
  );
  document.querySelector<HTMLButtonElement>('#diag-reload-extension')?.addEventListener('click', () =>
    void handleDiagAction({ kind: 'reload-extension' }),
  );
  document.querySelector<HTMLButtonElement>('#diag-copy-json')?.addEventListener('click', () =>
    void handleDiagAction({ kind: 'copy-json' }),
  );

  paintDiagKeyProbe();
}

async function runDiagnostics(): Promise<void> {
  if (diagRunning) return;
  diagRunning = true;
  diagChecks = [];
  diagCheckedAt = null;
  diagLoadedSchemas = [];
  diagPackCount = null;
  diagStorageBytes = null;
  diagPageFacts = [];
  diagRunTotal = 7;
  refreshDiagEnv();
  if (page === 'diagnostics') renderDiagnostics();

  try {
    const settingsResult = await withTimeout(getSettings(), 2000);
    const liveSettings = settingsResult.ok ? settingsResult.value : settings;
    if (settingsResult.ok) settings = settingsResult.value;
    pushDiag({
      id: 'extension',
      label: '擴充功能',
      state: settingsResult.ok ? 'pass' : 'fail',
      detail: settingsResult.ok
        ? '設定可讀取（storage.local）。'
        : settingsResult.reason === 'timeout'
          ? '讀取 settings 逾時。'
          : `讀取 settings 失敗：${settingsResult.error ?? '未知錯誤'}`,
      ...(settingsResult.ok ? {} : { action: { kind: 'rerun' as const }, actionLabel: '重新檢查' }),
    });

    const statusResult = await withTimeout(callEngine<EngineStatus>('status'), 6000);
    if (statusResult.ok) {
      diagLoadedSchemas = statusResult.value.schemas ?? [];
      pushDiag({
        id: 'engine',
        label: '輸入引擎',
        state: statusResult.value.ready ? 'pass' : 'warn',
        detail: statusResult.value.ready
          ? `就緒，載入 ${diagLoadedSchemas.length} 個方案：${diagLoadedSchemas.join('、')}`
          : '引擎已回覆但仍在準備字典。',
        ...(statusResult.value.ready
          ? {}
          : { action: { kind: 'restart-engine' as const }, actionLabel: '重新啟動引擎' }),
      });
    } else {
      pushDiag({
        id: 'engine',
        label: '輸入引擎',
        state: 'fail',
        detail:
          statusResult.reason === 'timeout'
            ? '6 秒內沒有回應；可能 worker 沒起來或正在部署。'
            : `引擎回報錯誤：${statusResult.error ?? '未知錯誤'}`,
        action: { kind: 'restart-engine' },
        actionLabel: '重新啟動引擎',
      });
    }
    refreshDiagEnv();

    let tabsError = '';
    try {
      diagTabs = await collectDiagTabs();
    } catch (error) {
      diagTabs = [];
      tabsError = errorText(error);
    }
    const target = pickDiagTarget(diagTabs);
    diagTargetId = target?.id ?? null;
    refreshDiagEnv();

    if (tabsError) {
      pushDiag({
        id: 'target',
        label: '測試分頁',
        state: 'fail',
        detail: `無法列出分頁：${tabsError}`,
        action: { kind: 'rerun' },
        actionLabel: '重新檢查',
      });
      pushDiag(skipDiag('injection', '網頁注入', '無法取得分頁，先跳過。'));
      pushDiag(skipDiag('keys', '按鍵攔截', '沒有測試分頁，先跳過。'));
      pushDiag(skipDiag('typing', '實際組字', '沒有測試分頁，先跳過。'));
    } else if (!target) {
      pushDiag({
        id: 'target',
        label: '測試分頁',
        state: 'warn',
        reason: 'no-target',
        detail: '目前沒有一般網頁分頁可以測試。開一個網站，或按下面的按鈕開啟測試頁。',
        action: { kind: 'open-test-tab' },
        actionLabel: '開啟測試頁',
      });
      pushDiag(skipDiag('injection', '網頁注入', '需要一個網頁分頁才能測試。'));
      pushDiag(skipDiag('keys', '按鍵攔截', '需要一個網頁分頁才能測試。'));
      pushDiag(skipDiag('typing', '實際組字', '需要一個網頁分頁才能測試。'));
    } else if (isRestrictedTab(target.url)) {
      pushDiag({
        id: 'target',
        label: '測試分頁',
        state: 'warn',
        reason: 'restricted',
        detail: `${target.host} 是 PDF 檢視器或 Chrome 線上應用程式商店，瀏覽器不會注入 content script。請換一個一般網頁。`,
        action: { kind: 'open-test-tab' },
        actionLabel: '開啟測試頁',
      });
      pushDiag(skipDiag('injection', '網頁注入', '這個頁面本來就不會注入，先跳過。'));
      pushDiag(skipDiag('keys', '按鍵攔截', '這個頁面不會注入，先跳過。'));
      pushDiag(skipDiag('typing', '實際組字', '這個頁面不會注入，先跳過。'));
    } else if (target.discarded) {
      pushDiag({
        id: 'target',
        label: '測試分頁',
        state: 'warn',
        reason: 'discarded',
        detail: `${target.host} 已被瀏覽器休眠，content script 不在執行。重新整理即可喚醒。`,
        action: { kind: 'reload-tab', tabId: target.id },
        actionLabel: '重新整理分頁',
      });
      pushDiag(skipDiag('injection', '網頁注入', '分頁已休眠，先重新整理。'));
      pushDiag(skipDiag('keys', '按鍵攔截', '分頁已休眠，先重新整理。'));
      pushDiag(skipDiag('typing', '實際組字', '分頁已休眠，先重新整理。'));
    } else {
      const login = isLoginHost(target.host);
      pushDiag({
        id: 'target',
        label: '測試分頁',
        state: login ? 'warn' : 'info',
        detail: login
          ? `${target.host} 是登入／SSO 頁；通過只代表這個登入框可用，登入後請在目標網站再測。`
          : `${target.host} · ${shortText(target.title, 60)}`,
      });

      const response = await withTimeout(
        sendToDiagTab<DiagPageState>(target.id, { target: 'rime-content', type: 'diagnose' }),
        2500,
      );

      if (!response.ok) {
        const noReceiver = response.reason === 'error' && isNoReceiverError(response.error);
        pushDiag({
          id: 'injection',
          label: '網頁注入',
          state: 'fail',
          reason: noReceiver ? 'stale' : undefined,
          detail:
            response.reason === 'timeout'
              ? '2.5 秒內沒有回應；分頁可能凍結、正在載入，或已被瀏覽器休眠。'
              : noReceiver
                ? '這個分頁沒有 content script 回應。最常見是剛重新載入擴充功能，或頁面還沒載入完成；重新整理分頁即可恢復。若仍失敗，請換一個一般網頁。'
                : `無法連線到 content script：${response.error ?? '未知錯誤'}`,
          action: { kind: 'reload-tab', tabId: target.id },
          actionLabel: '重新整理分頁',
        });
        pushDiag(skipDiag('keys', '按鍵攔截', '注入失敗，按鍵檢查先跳過。'));
        pushDiag(skipDiag('typing', '實際組字', '注入失敗，先修好這一層。'));
      } else {
        const pageState = response.value;
        diagPageFacts = [
          {
            label: '頁面狀態',
            value: `${pageState.visibility === 'hidden' ? '背景分頁' : pageState.visibility === 'visible' ? '前景分頁' : '未知'}${
              pageState.focused ? '、有焦點' : ''
            }`,
          },
          { label: '候選窗', value: pageState.overlayMounted ? '已建立' : '尚未用到' },
          { label: '快速選單', value: pageState.quickMenuHost ? '已建立' : '未建立' },
          {
            label: '最近上屏方式',
            value: pageState.insertStrategy && pageState.insertStrategy !== 'none' ? pageState.insertStrategy : '尚未上屏',
          },
        ];
        refreshDiagEnv();
        pushDiag({
          id: 'injection',
          label: '網頁注入',
          state: pageState.attached === false && pageState.enabled === false ? 'info' : 'pass',
          detail:
            pageState.attached === false && pageState.enabled === false
              ? 'content script 已載入；Rime 目前關閉，所以按鍵沒有接管。'
              : `content script 已載入${pageState.topFrame === false ? '（回應來自 iframe）' : '（top frame）'}。`,
        });

        const schemaName = displaySchemaName(pageState.schema ?? liveSettings.schema);
        if (pageState.enabled === false) {
          pushDiag({
            id: 'keys',
            label: '按鍵攔截',
            state: 'warn',
            reason: 'disabled',
            detail: 'Rime 目前關閉，所以不會攔截按鍵。開啟後才能測試中文輸入。',
            action: { kind: 'enable-rime' },
            actionLabel: '啟用流雲',
          });
          pushDiag(skipDiag('typing', '實際組字', 'Rime 關閉時不測試組字。'));
        } else if (pageState.blacklisted) {
          pushDiag({
            id: 'keys',
            label: '按鍵攔截',
            state: 'info',
            reason: 'excluded',
            detail: `${target.host} 在排除名單，這個網站刻意不攔截按鍵。`,
            action: { kind: 'open-sites' },
            actionLabel: '管理排除名單',
          });
          pushDiag(skipDiag('typing', '實際組字', '排除名單中的網站不測試組字。'));
        } else if (!pageState.attached) {
          pushDiag({
            id: 'keys',
            label: '按鍵攔截',
            state: 'fail',
            detail: 'content script 有回應，但沒有掛上按鍵監聽。通常是剛改設定或腳本還沒同步；重新整理分頁即可。',
            action: { kind: 'reload-tab', tabId: target.id },
            actionLabel: '重新整理分頁',
          });
          pushDiag(skipDiag('typing', '實際組字', '按鍵沒有接管，暫時不能測組字。'));
        } else {
          pushDiag({
            id: 'keys',
            label: '按鍵攔截',
            state: 'pass',
            detail: `已掛上 keydown／keyup；方案 ${schemaName}，目前${
              pageState.asciiMode ? '英文' : '中文'
            }模式。${pageState.visibility === 'hidden' ? '分頁在背景，切回前景再試打。' : ''}`,
            action: { kind: 'focus-tab', tabId: target.id },
            actionLabel: '切到分頁試打',
          });

          const sample = await withTimeout(
            sendToDiagTab<DiagSampleState>(target.id, { target: 'rime-content', type: 'diagnose-type' }),
            6000,
          );
          if (!sample.ok) {
            pushDiag({
              id: 'typing',
              label: '實際組字',
              state: 'fail',
              detail:
                sample.reason === 'timeout'
                  ? '送出樣本碼後 6 秒沒有回應；引擎可能正在部署或 worker 卡住。'
                  : `樣本碼送不進引擎：${sample.error ?? '未知錯誤'}`,
              action: { kind: 'restart-engine' },
              actionLabel: '重新啟動引擎',
            });
          } else if (!sample.value.ok) {
            pushDiag({
              id: 'typing',
              label: '實際組字',
              state: 'fail',
              detail: `樣本碼送不進引擎：${sample.value.error ?? '未知錯誤'}`,
              action: { kind: 'restart-engine' },
              actionLabel: '重新啟動引擎',
            });
          } else if (sample.value.state === 1 && (sample.value.candidates ?? 0) > 0) {
            pushDiag({
              id: 'typing',
              label: '實際組字',
              state: 'pass',
              detail: `送出「${sample.value.sample ?? '—'}」後有 ${sample.value.candidates} 個候選，方案與字典正常。`,
            });
          } else {
            pushDiag({
              id: 'typing',
              label: '實際組字',
              state: 'info',
              reason: 'no-candidates',
              detail: `送出「${sample.value.sample ?? '—'}」後沒有候選；可能這個樣本碼不屬於「${schemaName}」，不代表故障。請切到分頁打一個字確認。`,
              action: { kind: 'focus-tab', tabId: target.id },
              actionLabel: '切到分頁試打',
            });
          }
        }
      }
    }

    try {
      const packs = await listInstalledMeta();
      diagPackCount = packs.length;
    } catch {
      diagPackCount = null;
    }
    try {
      const estimate = await navigator.storage.estimate();
      diagStorageBytes = estimate.usage ?? 0;
    } catch {
      diagStorageBytes = null;
    }
    refreshDiagEnv();
    pushDiag({
      id: 'data',
      label: '本機方案資料',
      state: diagPackCount === null ? 'warn' : 'info',
      detail:
        diagPackCount === null
          ? '讀取 IndexedDB 方案資料失敗。'
          : `${diagPackCount ? `${diagPackCount} 個方案包` : '目前只有內建資料'}${
              diagStorageBytes === null ? '' : ` · 已用 ${formatBytes(diagStorageBytes)}`
            }。`,
      ...(diagPackCount === null ? { action: { kind: 'rerun' as const }, actionLabel: '重新檢查' } : {}),
    });
  } catch (error) {
    pushDiag({
      id: 'internal',
      label: '檢查流程',
      state: 'fail',
      detail: `檢查中斷：${errorText(error)}`,
      action: { kind: 'rerun' },
      actionLabel: '重新檢查',
    });
  } finally {
    diagRunning = false;
    diagCheckedAt = Date.now();
    refreshDiagEnv();
    // The user may have switched pages while the checks were running.
    if (page === 'diagnostics') {
      renderDiagnostics();
      const summary = diagOverview();
      announce(`${tr(summary.title)}。${tr(summary.detail)}`);
    }
  }
}

function renderAbout(): void {
  const content = el<HTMLDivElement>('#content');
  const installed = installedCatalog(false);
  const installedLabels = installed.map((schema) => schema.label).join('、');
  const downloadableCount = SCHEMA_CATALOG.filter((schema) => !schema.builtin && schema.kind !== 'aux').length
    - installed.filter((schema) => !schema.builtin && schema.kind !== 'aux').length;
  const builtinPackCount = SCHEMA_PACKS.filter((pack) => pack.builtin).length;
  const downloadablePackCount = SCHEMA_PACKS.filter((pack) => !pack.builtin).length;
  const totalHashes = Object.keys(SCHEMA_FILE_HASHES).length;
  const builtinFileCount = SCHEMA_PACKS
    .filter((pack) => pack.builtin)
    .reduce((sum, pack) => sum + pack.files.length, 0);
  const remoteFileCount = totalHashes - builtinFileCount;
  const chromeLike = (globalThis as { chrome?: { offscreen?: unknown } }).chrome;
  const engineHostText = chromeLike?.offscreen
    ? 'Chromium：擴充功能的 offscreen 文件'
    : 'Firefox：background 直接托管（沒有 offscreen API）';
  const networkText = '輸入時全在本機；連線只發生在安裝／更新方案庫（jsDelivr）、檢查更新（npm registry）、自訂方案（GitHub／jsDelivr）、下載 .cin 碼表，或你開啟跨裝置同步時';
  content.innerHTML = `<section class="page-section">
    <div class="card">
      <div class="about-hero">
        <img src="/icon/128.png" width="52" height="52" alt="" />
        <div>
          <h2>流雲輸入法 <span style="color: var(--muted); font-size: 12px; font-weight: 500">v${VERSION}</span></h2>
          <p>在瀏覽器裡直接用 Rime 打字。你打的字不會上傳；只有安裝／更新方案、檢查更新或開啟同步時才連線。</p>
        </div>
      </div>
      <div class="about-grid">
        <div class="about-row"><span>引擎</span><span>librime · WebAssembly</span></div>
        <div class="about-row"><span>上游引擎</span><span id="about-engine">LibreService/my_rime</span></div>
        <div class="about-row"><span>內建系列</span><span>朙月拼音、地球拼音、注音、速成、倉頡、五筆、簡體拼音與雙拼；朙月全拼同時是速成、倉頡等方案的地基。</span></div>
        <div class="about-row"><span>輸入方案</span><span>${escapeHtml(installedLabels)}（另有 ${downloadableCount} 個可下載） <a class="text-link" href="#schemas">前往</a></span></div>
        <div class="about-row"><span>方案目錄</span><span>${downloadablePackCount} 個可下載系列 ＋ ${builtinPackCount} 個內建系列 · 共 ${SCHEMA_CATALOG.length} 個方案 · 可另裝自訂 Plum／GitHub 方案（網路下載的 Lua 會略過；本機 zip 保留）</span></div>
        <div class="about-row"><span>執行位置</span><span>${engineHostText}</span></div>
        <div class="about-row"><span>使用者詞典</span><span>IndexedDB /rime（方案資料另存於 rime-schema-store）</span></div>
        <div class="about-row"><span>本機儲存</span><span id="about-storage">計算中…</span></div>
        <div class="about-row"><span>網路傳輸</span><span>${networkText}</span></div>
        <div class="about-row"><span>介面主題</span><span>跟隨系統／淺色／深色；設定頁、popup、快速選單共用</span></div>
        <div class="about-row"><span>候選窗主題</span><span>${CANDIDATE_PRESETS.length} 組 preset；可改顏色、字型、圓角、行距、陰影，可與桌面版 Rime 互相匯出／匯入</span></div>
        <div class="about-row"><span>網站輸入方案</span><span>可為單一網域指定輸入方案（含子網域）；排除名單優先。切換分頁時引擎會跟著換</span></div>
        <div class="about-row"><span>方案校驗</span><span>下載檔以 SHA-256 指紋驗證（${remoteFileCount} 個下載檔＋${builtinFileCount} 個內建檔，共 ${totalHashes} 筆）；沒有內建指紋時採 TOFU：第一次記住，之後同一 URL（自訂方案為同一方案＋檔名）必須一致</span></div>
        <div class="about-row"><span>診斷</span><span>內建診斷頁會檢查引擎、content script、按鍵攔截 <a class="text-link" href="#diagnostics">開啟</a></span></div>
        <div class="about-row"><span>可及性</span><span>鍵盤可操作、可見焦點、螢幕閱讀器播報、支援 reduced motion</span></div>
        <div class="about-row"><span>權限與側邊欄</span><span><details class="about-details"><summary>storage、contextMenus、alarms、所有網站；Chromium 另有 offscreen、sidePanel，Firefox 另有 sidebar_action</summary><ul>
          <li><code>storage</code>：存設定與同步（本機／瀏覽器帳號）</li>
          <li><code>alarms</code>：跨裝置同步推送失敗後，兩分鐘的一次性重試</li>
          <li><code>offscreen</code>：在 Chromium 的背景文件托管 librime WASM</li>
          <li><code>contextMenus</code>：工具列右鍵的「切換中／英、快速選單、排除此網站」</li>
          <li><code>sidePanel</code>：在 Chromium 顯示「輸入輔助」側邊欄（虛擬鍵盤／符號／方案切換）</li>
          <li><code>sidebar_action</code>：在 Firefox 顯示同一組「輸入輔助」側邊欄</li>
          <li><code>&lt;all_urls&gt;</code>：在網頁輸入框掛按鍵監聽；只讀取輸入框內容用於插入與定位，不讀取其他頁面內容、不上傳</li>
        </ul></details></span></div>
      </div>
      <div class="about-links">
        <a href="https://github.com/LibreService/my_rime" target="_blank" rel="noreferrer">my_rime 引擎</a>
        <a href="https://rime.im/docs/" target="_blank" rel="noreferrer">Rime 設定文件</a>
        <a href="/licenses/AGPL-3.0.txt" target="_blank" rel="noreferrer">授權全文</a>
        <a href="/welcome.html">重新開啟引導</a>
      </div>
      <p class="legal">本擴充不是 Rime 官方產品。引擎來自 LibreService/my_rime（AGPL-3.0-or-later），輸入方案來自 Rime 專案與 @rime-contrib，個別方案授權不同。擴充本身以 AGPL-3.0-or-later 釋出。</p>
    </div>

    <div class="card">
      <div class="card-head">
        <div><h2>打不出字？</h2><p>先確認這三件事，再跑診斷。</p></div>
        <a class="btn small" href="#diagnostics">開啟診斷</a>
      </div>
      <div class="card-body">
        <ol class="help-steps">
          <li>把<strong>作業系統</strong>的輸入法切成${englishImeLabel()}。系統輸入法會先攔截按鍵。</li>
          <li>在網頁的輸入框按 <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>Space</kbd> 開啟，並請確認工具列圖示顯示「中」。</li>
          <li>還是不行，按「開啟診斷」；它會分辨是引擎、content script 還是按鍵攔截壞掉。</li>
        </ol>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h2>資料存在哪裡</h2><p>全部在本機；只有你開啟同步、安裝／更新方案，或按「檢查更新」時才會連線。</p></div>
      <div class="card-body">
        <div class="about-grid">
          <div class="about-row"><span>擴充設定</span><span><code>storage.local</code>：啟用、目前方案、主題、網站名單、每站方案、短語</span></div>
          <div class="about-row"><span>方案檔案</span><span>IndexedDB <code>rime-schema-store</code>：已下載方案、自訂來源、TOFU 指紋</span></div>
          <div class="about-row"><span>Rime 使用者資料</span><span>IndexedDB <code>/rime</code>：custom YAML、<code>custom_phrase.txt</code>、<code>*.userdb</code></span></div>
          <div class="about-row"><span>瀏覽器帳號</span><span>${settings.syncSettings ? '已開啟：只有設定副本，不含詞典與短語全文' : '未開啟'}</span></div>
          <div class="about-row"><span>備份檔案</span><span>你按「匯出」時下載的 JSON／YAML；存在下載資料夾，不在擴充內</span></div>
        </div>
        <p class="action-note">要清掉某一類：方案到「輸入方案」移除；詞典到「進階」清除；雲端副本到「進階 → 跨裝置同步」；設定可用瀏覽器清除擴充資料。清除前建議先到「進階 → 備份與還原」匯出。</p>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h2>已知限制</h2></div>
      <div class="card-body">
        <div class="setting-row" style="padding-top: 0">
          <div class="setting-copy"><span class="label">瀏覽器介面</span><p>無法在網址列、chrome:// 頁面、PDF 檢視器或 Chrome 線上應用程式商店中輸入。</p></div>
        </div>
        <div class="setting-row">
          <div class="setting-copy"><span class="label">畫布編輯器</span><p>Figma 的畫布文字工具沒有可插入的原生欄位，需要排除。Google Docs、Word 網頁版、vscode.dev、Monaco、CodeMirror、CodeSandbox 已支援。</p></div>
        </div>
        <div class="setting-row">
          <div class="setting-copy"><span class="label">系統輸入法</span><p>使用前請把作業系統輸入法切到${englishImeLabel()}，否則系統會先攔截按鍵。</p></div>
        </div>
        <div class="setting-row">
          <div class="setting-copy"><span class="label">自訂方案</span><p>從原始碼部署的方案需在瀏覽器內重新編譯；安裝時下載方案與詞典，部署約 10–60 秒。若方案依賴本目錄沒有的檔案，部署可能失敗並在進階頁留下 Rime log。</p></div>
        </div>
      </div>
    </div>
  </section>`;

  // public/engine 由 engine:fetch 產生、不進版控；WXT 型別在 install 時已產生，
  // PublicPath 不會列出引擎裡的檔案，所以由擴充根目錄組 URL。
  void fetch(`${browser.runtime.getURL('/')}engine/schema-manifest.json`)
    .then((response) => (response.ok ? response.json() : null))
    .then((manifest: { engine?: { version?: string } } | null) => {
      const label = document.querySelector<HTMLElement>('#about-engine');
      if (label && manifest?.engine?.version) label.textContent = `LibreService/my_rime ${manifest.engine.version}`;
    })
    .catch(() => undefined);

  void navigator.storage
    .estimate()
    .then(({ usage }) => {
      const label = document.querySelector<HTMLElement>('#about-storage');
      if (label) label.textContent = `${formatBytes(usage ?? 0)}（IndexedDB）`;
    })
    .catch(() => {
      const label = document.querySelector<HTMLElement>('#about-storage');
      if (label) label.textContent = 'IndexedDB（本機）';
    });
}

async function applyEngineForSettings(): Promise<void> {
  await callEngine('setIME', { schema: settings.schema });
  await callEngine('setPageSize', { size: settings.pageSize });
  // Runtime options are per-schema: re-apply the persisted ones after a schema
  // switch so the candidate window matches the settings page.
  for (const [option, value] of Object.entries(settings.options)) {
    if (!supportsRimeOption(settings.schema, option as RimeRuntimeOption)) continue;
    await callEngine('setOption', { option, value }).catch(() => undefined);
  }
}

function bindNav(): void {
  document.querySelectorAll<HTMLButtonElement>('.nav-item').forEach((button) => {
    button.addEventListener('click', async () => {
      const next = button.dataset.page as PageId | undefined;
      if (!next || next === page) return;
      if (
        page === 'advanced' &&
        editorDirty &&
        !await askConfirm('設定尚未儲存，確定要離開嗎？', 'Settings are not saved yet. Leave anyway?')
      ) {
        return;
      }
      page = next;
      window.location.hash = next;
      render();
      if (page === 'advanced' && configFiles.length === 0 && !configLoading) void loadConfigs();
    });
  });
  window.addEventListener('hashchange', () => {
    const next = window.location.hash.slice(1) as PageId;
    if (!(next in PAGES) || next === page) return;
    // 比照 nav 按鈕的草稿守衛：hashchange 也要同一套確認，否則直接
    // 改網址列就能繞過。取消時用 replaceState 靜默推回原頁（不觸發 hashchange、
    // 不多生一筆歷史）。
    void (async () => {
      if (
        page === 'advanced' &&
        editorDirty &&
        !await askConfirm('設定尚未儲存，確定要離開嗎？', 'Settings are not saved yet. Leave anyway?')
      ) {
        history.replaceState(null, '', `#${page}`);
        return;
      }
      page = next;
      render();
      if (page === 'advanced' && configFiles.length === 0 && !configLoading) void loadConfigs();
    })();
  });
}


type SearchEntry = { page: PageId; label: string; hint: string; match: string; labelEn: string; hintEn: string };

const SETTINGS_INDEX: SearchEntry[] = [
  { page: 'general', label: '啟用流雲', hint: '總開關', match: '啟用流雲', labelEn: 'Enable Liuyun', hintEn: 'Master switch' },
  { page: 'diagnostics', label: '重新啟動引擎', hint: '引擎卡住、部署後沒反應', match: '重新啟動引擎', labelEn: 'Restart engine', hintEn: 'Stuck engine, no response after deploy' },
  { page: 'general', label: '目前方案', hint: '切換、管理輸入方案', match: '目前方案 輸入方案 切換 管理', labelEn: 'Current scheme', hintEn: 'Switch, manage input schemes' },
  { page: 'general', label: '字形對應（傳統／臺灣／香港／簡體）', hint: 'OpenCC', match: '字形對應', labelEn: 'Hanzi mapping (Traditional/Taiwan/Hong Kong/Simplified)', hintEn: 'OpenCC' },
  { page: 'general', label: '標點（中文／英文）', hint: 'ascii_punct', match: '標點', labelEn: 'Punctuation (Chinese/English)', hintEn: 'ascii_punct' },
  { page: 'general', label: '字寬（半角／全角）', hint: 'full_shape', match: '字寬', labelEn: 'Width (half/full)', hintEn: 'full_shape' },
  { page: 'general', label: '表情建議', hint: 'emoji_suggestion', match: '表情建議', labelEn: 'Emoji suggestions', hintEn: 'emoji_suggestion' },
  { page: 'general', label: '擴展字集', hint: '罕用字', match: '擴展字集', labelEn: 'Extended charset', hintEn: 'Rare characters' },
  { page: 'general', label: '每頁候選字數', hint: '1–10', match: '每頁候選字數', labelEn: 'Candidates per page', hintEn: '1–10' },
  { page: 'general', label: '方案選單快捷鍵', hint: 'Ctrl+` / F4', match: '方案選單快捷鍵', labelEn: 'Scheme-menu shortcut', hintEn: 'Ctrl+` / F4' },
  { page: 'general', label: '候選翻頁鍵', hint: 'PageUp/Down、−／＝', match: '候選翻頁鍵', labelEn: 'Page keys', hintEn: 'PageUp/Down, −/=' },
  { page: 'general', label: '重設學習詞典', hint: '清除詞頻', match: '重設學習詞典', labelEn: 'Reset learned dictionary', hintEn: 'Clear word frequency' },
  { page: 'general', label: '介面語言', hint: '繁體／簡體／英文', match: '介面語言', labelEn: 'Interface language', hintEn: 'Traditional/Simplified/English' },
  { page: 'general', label: '套用並部署', hint: '寫入 custom YAML、10–30 秒', match: '套用並部署', labelEn: 'Apply & deploy', hintEn: 'Writes custom YAML, 10–30 s' },
  { page: 'appearance', label: '介面主題', hint: '跟隨系統／淺色／深色', match: '介面主題', labelEn: 'UI theme', hintEn: 'System/light/dark' },
  { page: 'appearance', label: '候選窗主題', hint: 'preset、自訂顏色', match: '候選窗', labelEn: 'Candidate theme', hintEn: 'Presets, custom colors' },
  { page: 'appearance', label: '候選窗字體', hint: 'font-family', match: '候選窗字體 字型', labelEn: 'Candidate font', hintEn: 'font-family' },
  { page: 'appearance', label: '候選窗字級', hint: '12–18px', match: '候選窗字級', labelEn: 'Candidate font size', hintEn: '12–18px' },
  { page: 'appearance', label: '圓角／行距／陰影', hint: '外觀', match: '圓角', labelEn: 'Radius / line spacing / shadow', hintEn: 'Appearance' },
  { page: 'appearance', label: '候選排列', hint: '橫向／直向', match: '候選排列', labelEn: 'Candidate layout', hintEn: 'Horizontal/vertical' },
  { page: 'appearance', label: '顯示候選註解', hint: '拼音、詞頻', match: '顯示候選註解', labelEn: 'Show candidate comments', hintEn: 'Pinyin, frequency' },
  { page: 'appearance', label: '匯出外觀檔', hint: 'YAML', match: '匯出外觀', labelEn: 'Export theme file', hintEn: 'YAML' },
  { page: 'sites', label: '在這些網站停用流雲', hint: '排除名單', match: '在這些網站停用', labelEn: 'Disable Rime on these sites', hintEn: 'Exclusion list' },
  { page: 'sites', label: '網站指定方案', hint: '每個網站不同方案', match: '網站指定方案', labelEn: 'Site schemes', hintEn: 'Different scheme per site' },
  { page: 'sites', label: '程式碼模式', hint: 'IDE、Tab、快捷鍵', match: '程式碼模式', labelEn: 'Code mode', hintEn: 'IDE, Tab, shortcuts' },
  { page: 'sites', label: '加入目前分頁', hint: '排除網站', match: '加入目前分頁', labelEn: 'Add current tab', hintEn: 'Excluded sites' },
  { page: 'schemas', label: '安裝方案', hint: '下載、移除', match: '可安裝', labelEn: 'Install schemes', hintEn: 'Download, remove' },
  { page: 'schemas', label: '自訂方案', hint: 'GitHub / Plum', match: '自訂方案', labelEn: 'Custom schemes', hintEn: 'GitHub / Plum' },
  { page: 'schemas', label: '檢查更新', hint: 'npm registry', match: '檢查更新', labelEn: 'Check for updates', hintEn: 'npm registry' },
  { page: 'schemas', label: '類型篩選', hint: '音碼／形碼／方言', match: '音碼', labelEn: 'Filter by type', hintEn: 'Phonetic/shape/dialect' },
  { page: 'advanced', label: 'Rime 設定檔', hint: 'custom YAML', match: 'Rime 設定檔', labelEn: 'Rime config file', hintEn: 'custom YAML' },
  { page: 'advanced', label: '自訂短語', hint: 'custom_phrase.txt', match: '自訂短語', labelEn: 'Custom phrases', hintEn: 'custom_phrase.txt' },
  { page: 'advanced', label: '備份與還原', hint: '自訂短語、YAML、學習詞典', match: '備份與還原', labelEn: 'Backup & restore', hintEn: 'Phrases, YAML, learned dictionary' },
  { page: 'advanced', label: '跨裝置同步', hint: 'storage.sync', match: '跨裝置同步', labelEn: 'Cross-device sync', hintEn: 'storage.sync' },
  { page: 'advanced', label: '清除雲端副本', hint: '同步', match: '清除雲端副本', labelEn: 'Clear cloud copy', hintEn: 'Sync' },
  { page: 'diagnostics', label: '診斷', hint: '打不出字、引擎', match: '重新檢查 自動檢查', labelEn: 'Diagnostics', hintEn: 'Nothing types, engine' },
  { page: 'about', label: '資料存在哪裡', hint: '隱私', match: '資料存在哪裡', labelEn: 'Where data lives', hintEn: 'Privacy' },
  { page: 'about', label: '已知限制', hint: '支援範圍', match: '已知限制', labelEn: 'Known limitations', hintEn: 'Support scope' },
];

let searchOpen = false;
let searchActive = 0;
let searchResults: SearchEntry[] = [];

function openSearch(): void {
  const overlay = document.querySelector<HTMLElement>('#search-overlay');
  const input = document.querySelector<HTMLInputElement>('#search-input');
  if (!overlay || !input) return;
  searchOpen = true;
  overlay.hidden = false;
  input.value = '';
  input.focus();
  renderSearchResults('');
}

function closeSearch(): void {
  const overlay = document.querySelector<HTMLElement>('#search-overlay');
  if (!overlay) return;
  searchOpen = false;
  overlay.hidden = true;
  document.querySelector<HTMLButtonElement>('#settings-search')?.focus();
}

function renderSearchResults(query: string): void {
  const box = document.querySelector<HTMLElement>('#search-results');
  if (!box) return;
  const language = resolveLanguage(settings.language);
  const q = query.trim().toLowerCase();
  searchResults = SETTINGS_INDEX.filter((entry) => {
    if (!q) return true;
    // 中英文都要能搜到：中文 label／hint、英文 labelEn／hintEn、match 都納入。
    return `${entry.label} ${entry.hint} ${entry.match} ${entry.labelEn} ${entry.hintEn}`
      .toLowerCase()
      .includes(q);
  }).slice(0, 20);
  searchActive = 0;
  if (searchResults.length === 0) {
    box.innerHTML = `<p class="search-empty">${
      language === 'en' ? 'No matching settings.' : '找不到相符的設定（No matching settings）。'
    }</p>`;
    return;
  }
  const localize = (zh: string, en: string): string => {
    if (language === 'en') return en;
    if (language === 'zh-Hans') return translateText(zh, 'zh-Hans');
    return zh;
  };
  box.innerHTML = searchResults
    .map((entry, index) => {
      const label = localize(entry.label, entry.labelEn);
      const hint = localize(entry.hint, entry.hintEn);
      return `<button type="button" role="option" aria-selected="${index === searchActive}" class="search-result${index === searchActive ? ' is-active' : ''}" data-search-index="${index}"><span>${escapeHtml(label)}</span><small>${escapeHtml(PAGES[entry.page].title)} · ${escapeHtml(hint)}</small></button>`;
    })
    .join('');
  // 頁面標題（例如「一般」）仍由 translateDom 依目前語言補上。
  translateDom(box, language);
  box.querySelectorAll<HTMLButtonElement>('[data-search-index]').forEach((button) => {
    button.addEventListener('click', () => goToSearchResult(Number(button.dataset.searchIndex)));
    button.addEventListener('mousemove', () => {
      searchActive = Number(button.dataset.searchIndex);
      updateSearchActive();
    });
  });
}

function updateSearchActive(): void {
  const box = document.querySelector<HTMLElement>('#search-results');
  if (!box) return;
  box.querySelectorAll<HTMLElement>('[data-search-index]').forEach((item) => {
    const active = Number(item.dataset.searchIndex) === searchActive;
    item.classList.toggle('is-active', active);
    item.setAttribute('aria-selected', String(active));
    if (active) item.scrollIntoView({ block: 'nearest' });
  });
}

function goToSearchResult(index: number): void {
  const entry = searchResults[index];
  if (!entry) return;
  closeSearch();
  if (page !== entry.page) {
    page = entry.page;
    window.location.hash = entry.page;
    render();
  }
  window.setTimeout(() => {
    const candidates = [...document.querySelectorAll<HTMLElement>('.setting-row, .card, .color-field, .library-card, .lang-switch')];
    const target = candidates
      .filter((element) => {
        const haystack = `${element.textContent ?? ''} ${element.getAttribute('aria-label') ?? ''} ${element.getAttribute('title') ?? ''}`;
        return haystack.includes(entry.match);
      })
      .sort((a, b) => (a.textContent?.length ?? 0) - (b.textContent?.length ?? 0))[0];
    if (!target) return;
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target.classList.add('is-highlight');
    window.setTimeout(() => target.classList.remove('is-highlight'), 1800);
  }, 120);
}

function bindSettingsSearch(): void {
  document.querySelector('#settings-search')?.addEventListener('click', openSearch);
  const overlay = document.querySelector<HTMLElement>('#search-overlay');
  overlay?.addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closeSearch();
  });
  // 搜尋面板宣告 aria-modal，就要把 Tab 留在面板內；否則焦點會跑到後面的頁面。
  overlay?.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || !searchOpen) return;
    const focusable = [...overlay.querySelectorAll<HTMLElement>(
      'input, button, [href], select, textarea, [tabindex]:not([tabindex="-1"])',
    )].filter((node) => !node.hasAttribute('disabled') && !node.hidden);
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  const input = document.querySelector<HTMLInputElement>('#search-input');
  input?.addEventListener('input', () => renderSearchResults(input.value));
  input?.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeSearch();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (searchResults.length === 0) return;
      searchActive = (searchActive + (event.key === 'ArrowDown' ? 1 : -1) + searchResults.length) % searchResults.length;
      updateSearchActive();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      goToSearchResult(searchActive);
    }
  });
  window.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      if (searchOpen) closeSearch();
      else openSearch();
      return;
    }
    if (event.key === 'Escape' && searchOpen) closeSearch();
  });
}

function watchSettingsStorage(): void {
  let timer = 0;
  browser.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    // 背景同步失敗／成功會寫入或清掉 syncLastError；只更新那一行提示。
    if (changes.syncLastError && page === 'advanced') void paintSyncError();
    if (!changes.settings) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      void (async () => {
        const next = await getSettings().catch(() => null);
        if (!next) return;
        // 自己的寫入也會觸發 onChanged；getSettings() 的物件快取讓我們可以先比
        // 物件身分（同一個物件＝這段期間沒變），真的不同才做整份字串比較。
        if (next === settings) return;
        if (JSON.stringify(next) === JSON.stringify(settings)) return;
        settings = next;
        applyUiTheme();
        if (page === 'advanced' && editorDirty) {
          // 進階頁有草稿時不能重繪，否則編輯器內容會被蓋掉。
          toast('設定已在其他分頁更新；這一頁有未儲存的 YAML 草稿，先不重繪。');
          return;
        }
        render();
      })();
    }, 200);
  });
}

/**
 * init 任一步 reject 的最後防線：getSettings／loadSchemaState 這類
 * await 一旦 reject，整頁會停在空白。這裡把錯誤渲染成頁面層級的橫幅
 * （沿用進階頁讀取失敗的卡片樣式）＋整頁重載的重試鈕。init 內部已經
 * 逐段 catch 的部分（如 loadConfigs）不會走到這裡，不會被重複包。
 */
function renderInitFailure(error: unknown): void {
  console.warn('[rime] settings page init failed', error);
  const content = el<HTMLDivElement>('#content');
  content.innerHTML = `<section class="page-section"><div class="card"><div class="card-body"><p class="empty-note">${escapeHtml(
    localized(`設定頁初始化失敗：${String(error)}`),
  )}</p><button class="btn" type="button" id="init-retry">重試</button></div></div></section>`;
  document
    .querySelector<HTMLButtonElement>('#init-retry')
    ?.addEventListener('click', () => window.location.reload());
}

async function init(): Promise<void> {
  settings = await getSettings();
  paintVersion();
  applyUiTheme();
  watchSystemTheme();
  watchI18n(document.body, () => resolveLanguage(settings.language));
  watchSettingsStorage();
  await loadSchemaState();
  await loadDeploySnapshot();
  await refreshNativeBaseline();
  const hash = window.location.hash.slice(1) as PageId;
  if (hash in PAGES) page = hash;
  bindNav();
  bindSettingsSearch();
  const langSwitch = document.querySelector<HTMLElement>('#language');
  if (langSwitch) {
    langSwitch.addEventListener('click', (event) => {
      const button = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-setting="language"]');
      if (!button || !langSwitch.contains(button)) return;
      const value = button.dataset.settingValue;
      if (value !== 'auto' && value !== 'zh-Hant' && value !== 'zh-Hans' && value !== 'en') return;
      if (value === settings.language) return;
      void queueSettings({ language: value }).then(() => render());
    });
  }
  document.querySelector('#settings-undo')?.addEventListener('click', () => void stepHistory(-1));
  document.querySelector('#settings-redo')?.addEventListener('click', () => void stepHistory(1));
  paintHistoryButtons();
  render();
  if (page === 'advanced') void loadConfigs();

  window.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement | null;
    const typing = target && (target.matches('input, textarea, select') || target.isContentEditable || target.closest('.cm-editor'));
    if (!typing && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault();
      void stepHistory(event.shiftKey ? 1 : -1);
      return;
    }
    if (page !== 'advanced') return;
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 's') return;
    event.preventDefault();
    if (!configLoading && !deploying) void saveConfig(event.shiftKey);
  });
  window.addEventListener('beforeunload', (event) => {
    if (page === 'advanced' && editorDirty) {
      event.preventDefault();
      event.returnValue = '';
    }
  });

}

void init().catch((error) => renderInitFailure(error));
