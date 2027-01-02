/**
 * 設定的純正規化邏輯（不碰 `wxt/browser`）。
 *
 * `settings.ts` 負責讀寫 storage，這裡只做「把不可信的 stored 值變成合法
 * RimeSettings」。抽出來是為了讓 `node --experimental-strip-types --test`
 * 可以直接載入，不必模擬瀏覽器 API。
 *
 * 自訂方案（Plum／GitHub 安裝的 schema）不在靜態 catalog 裡，因此 normalize
 * 需要呼叫端一併傳入 `customSchemes` 的 id 清單；否則自訂 id 會被當成垃圾
 * 濾掉，`schema` 也會被重置回朙月拼音。
 */
import {
  DEFAULT_CANDIDATE_THEME,
  normalizeCandidateTheme,
  type CandidateTheme,
} from './candidate-theme.ts';
import { CODE_EDITOR_HOSTS } from './code-mode.ts';
import { defaultOptionsForSchema, schemaMeta, schemaSwitches } from './schema-catalog.ts';
import { splitSiteRule } from './site-rules.ts';

export type RimeTheme = 'auto' | 'light' | 'dark';
export type CandidateLayout = 'horizontal' | 'vertical';
export type MenuHotkey = 'both' | 'ctrl-backquote' | 'f4' | 'off';
/** 候選翻頁鍵；Rime 預設是 PageUp/PageDown，其他是常見的替代綁定。 */
export type PageKeys = 'pageupdown' | 'minus_equal' | 'comma_period' | 'left_right';

/**
 * 字形。跟隨 Rime 原生：`simplification` 開關 + `simplifier/opencc_config`。
 * 傳統＝關閉簡化；簡體＝t2s（方案預設）；臺灣＝t2tw；香港＝t2hk。
 */
export type HanziForms = 'trad' | 'simp' | 'tw' | 'hk';

export interface SavedTheme {
  id: string;
  name: string;
  theme: CandidateTheme;
  updatedAt: number;
}

export interface RimeSettings {
  enabled: boolean;
  schema: string;
  /** 已勾選啟用的方案；只有這些會出現在 popup／快速選單。 */
  enabledSchemas: string[];
  pageSize: number;
  theme: RimeTheme;
  fontSize: number;
  showComments: boolean;
  /** 非拼音方案在組字區後面顯示按鍵與碼數（例：· ab（2 碼））。 */
  showCodeHints: boolean;
  /** 把組字字串畫在游標旁（不寫入輸入框），候選窗只留候選字。 */
  inlinePreedit: boolean;
  candidateLayout: CandidateLayout;
  blacklist: string[];
  options: Record<string, boolean>;
  menuHotkey: MenuHotkey;
  /** 候選翻頁鍵（Rime 預設 PageUp/PageDown）。 */
  pageKeys: PageKeys;
  /** 字形（繁／簡／臺灣／香港），實際靠 simplification + opencc_config 實作。 */
  hanziforms: HanziForms;
  /** 香港字形要寫哪個 OpenCC 檔：瀏覽器內建 t2hkf；部分桌面只有 t2hk。 */
  hkOpencc: 't2hkf' | 't2hk';
  /** 每次頁面載入時先以英文模式開始；使用者仍可按 Shift 切回中文。 */
  defaultAsciiMode: boolean;
  digitSeparatorAscii: boolean;
  showSpellingHints: boolean;
  /** 候選窗外觀；與介面主題分開，可匯出／匯入 Rime 的 style 設定。 */
  candidateTheme: CandidateTheme;
  /** 使用者自己存下來的主題（另存目前）。 */
  savedThemes: SavedTheme[];
  /** 每個網站指定的方案；沒有列出的網域跟隨 `schema`。 */
  siteSchemas: Record<string, string>;
  /** 程式碼模式：這些網域不攔 Tab、選單快捷鍵與翻頁鍵，標點直接通過。 */
  codeModeSites: string[];
  /** `custom_phrase.txt` 的內容（每行「詞<TAB>碼」）；空字串代表沒有自訂短語。 */
  customPhraseText: string;
  /** 短語 patch 要套到哪些方案：當前方案（原生做法）或全部可選方案。 */
  customPhraseScope: 'current' | 'all';
  /** 我們實際寫過 patch 的方案，切換範圍時用來清掉舊的。 */
  customPhraseSchemas: string[];
  /** 用瀏覽器帳號的 storage.sync 同步設定（不含詞典與短語全文）。 */
  syncSettings: boolean;
  /** 編輯器不接受直接插入時，改用合成 paste 事件（Google Docs／canvas 類）。 */
  /** 第一次使用時是否已選過慣用輸入方案（顯示引導卡）。 */
  onboarded: boolean;
  /** 介面語言；auto 跟隨瀏覽器。 */
  language: 'auto' | 'zh-Hant' | 'zh-Hans' | 'en';
}

export const DEFAULT_RIME_OPTIONS: Record<string, boolean> = {
  ascii_punct: false,
  full_shape: false,
  simplification: false,
  extended_charset: false,
  // Emoji 建議會混進前幾個候選（「nihao」第 2 個就係 emoji），新安裝預設關。
  // 已存下的 true 會在 normalizeOptions 原樣保留；快速選單仍可逐次開關。
  emoji_suggestion: false,
};

/**
 * 新安裝（從未存過）的環境預設：跟隨瀏覽器介面語言。
 *
 * - `zh-CN`／`zh-SG`／`zh-Hans` → 簡體字形 `simp`
 * - `zh-TW` → 臺灣字形 `tw`；`zh-HK`／`zh-MO` → 香港字形 `hk`
 * - 其他 → 傳統字形 `trad`
 *
 * 只影響從未存過的值；明確存下的 language／hanziforms 永遠優先。
 * 不跟 locale 自動開啟 `defaultAsciiMode`：跟 Windows／macOS／Rime 一樣預設中文模式
 * （英文用家要打中文唔應該一開就冇反應）。英文介面的 welcome 首屏有一個可選
 * checkbox（#welcome-default-ascii）俾用家自己揀開始用英文模式，唔係靜靜跟 locale。
 */
export function localeHanziForms(locale?: string | null): HanziForms {
  const tag = String(locale ?? '').toLowerCase().replace(/_/g, '-');
  const parts = tag.split('-').filter(Boolean);
  let hanziforms: HanziForms = 'trad';
  if (parts[0] === 'zh') {
    if (parts.includes('tw')) hanziforms = 'tw';
    else if (parts.includes('hk') || parts.includes('mo')) hanziforms = 'hk';
    else if (parts.includes('hans') || parts.includes('cn') || parts.includes('sg') || parts.includes('my')) {
      hanziforms = 'simp';
    }
  }
  return hanziforms;
}

/**
 * 預設不排除任何網站：這個擴充只在「可編輯元素」上接手按鍵，畫布類網站
 * （Figma、Excalidraw）本身沒有 DOM 輸入框時根本不會被攔截，不需要先封鎖。
 * 真的遇到衝突（例如某站的快捷鍵被吃掉），使用者再自行加入排除名單。
 */
export const DEFAULT_BLACKLIST: string[] = [];

/**
 * 移除被父網域涵蓋的重複項目（`www.figma.com` 已包含在 `figma.com` 的子網域
 * 比對裡），同時去重、去空白。名單順序保留第一個出現的位置。
 *
 * 子網域涵蓋判斷本身是 O(n²)（每個項目都要比對目前的清單）；名單通常很短，
 * 但匯入或貼上幾百筆時仍會變慢，所以先用 Set 去掉完全相同的重複項，剩下的
 * 才進涵蓋判斷。語意不變：不會截斷使用者的名單。
 */
export function dedupeBlacklist(domains: string[]): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of domains) {
    const domain = String(item).trim().toLowerCase().replace(/^\.+/, '').replace(/:\d+$/, '');
    if (!domain || seen.has(domain)) continue;
    seen.add(domain);
    cleaned.push(domain);
  }
  const kept: string[] = [];
  for (const domain of cleaned) {
    const covered = kept.some((parent) => domain === parent || domain.endsWith(`.${parent}`));
    if (covered) continue;
    // 新網域可能是已存在項目的父網域：移除被它涵蓋的子網域。
    for (let index = kept.length - 1; index >= 0; index -= 1) {
      if (kept[index]?.endsWith(`.${domain}`)) kept.splice(index, 1);
    }
    kept.push(domain);
  }
  return kept;
}

/**
 * 全新安裝的預設值：朙月拼音是預先編譯的內建方案（public/engine/ime/
 * luna-pinyin/luna_pinyin.table.bin），不需要下載或部署就能打，所以預設直接
 * 啟用。welcome.html 仍然會開，但只是可選導覽，不再擋住輸入。
 *
 * 注意：`enabled` 只在 storage 沒有有效布林值時才採用 true；使用者明確存下
 * `enabled:false` 後，任何 normalize 或更新都必須維持停用。
 */
export const DEFAULT_SETTINGS: RimeSettings = {
  enabled: true,
  schema: 'luna_pinyin',
  enabledSchemas: ['luna_pinyin'],
  pageSize: 5,
  theme: 'auto',
  fontSize: 14,
  showComments: true,
  showCodeHints: false,
  inlinePreedit: false,
  candidateLayout: 'horizontal',
  blacklist: DEFAULT_BLACKLIST,
  options: { ...DEFAULT_RIME_OPTIONS },
  menuHotkey: 'both',
  pageKeys: 'pageupdown',
  hanziforms: 'trad',
  hkOpencc: 't2hkf',
  defaultAsciiMode: false,
  digitSeparatorAscii: false,
  showSpellingHints: true,
  candidateTheme: DEFAULT_CANDIDATE_THEME,
  savedThemes: [],
  siteSchemas: {},
  codeModeSites: [...CODE_EDITOR_HOSTS],
  customPhraseText: '',
  customPhraseScope: 'current',
  customPhraseSchemas: [],
  syncSettings: false,
  onboarded: false,
  // 缺少有效值時跟隨瀏覽器語言（zh-CN → 簡體、zh-HK → 繁體、en → English）。
  language: 'auto',
};

const SCHEMA_ID_RE = /^[a-z0-9_]+$/;

/**
 * 從 `storage.local.customSchemas` 取出可用的方案 id。
 *
 * 這個值可能被手動改壞；只接受 `{ id: string, name: string }`，
 * 其餘一律忽略（不丟錯），讓設定讀取不會因為一筆壞資料而整體失敗。
 */
export function customSchemeIdSet(value: unknown): Set<string> {
  const ids = new Set<string>();
  if (!Array.isArray(value)) return ids;
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as { id?: unknown; name?: unknown };
    if (typeof record.id !== 'string' || typeof record.name !== 'string') continue;
    if (!SCHEMA_ID_RE.test(record.id)) continue;
    ids.add(record.id);
  }
  return ids;
}

/** 方案 id 是否可用：靜態 catalog 內建，或安裝過的自訂方案。 */
function isKnownSchemaId(id: string, customIds: Set<string>): boolean {
  return SCHEMA_ID_RE.test(id) && (Boolean(schemaMeta(id)) || customIds.has(id));
}

function normalizeOptions(schema: string, value: unknown): Record<string, boolean> {
  const supported = new Set<string>(schemaSwitches(schema));
  const defaults: Record<string, boolean> = defaultOptionsForSchema(schema);
  const input = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  return Object.fromEntries(
    Object.entries(DEFAULT_RIME_OPTIONS).map(([key, fallback]) => [
      key,
      supported.has(key) && typeof input[key] === 'boolean' ? Boolean(input[key]) : (defaults[key] ?? fallback),
    ]),
  );
}

function normalizeSavedThemes(value: unknown): SavedTheme[] {
  if (!Array.isArray(value)) return [];
  const out: SavedTheme[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as Partial<SavedTheme>;
    const id = typeof item.id === 'string' ? item.id.slice(0, 40) : '';
    const name = typeof item.name === 'string' ? item.name.trim().slice(0, 40) : '';
    if (!id || !/^[a-z0-9-]+$/.test(id) || seen.has(id) || !name) continue;
    seen.add(id);
    out.push({
      id,
      name,
      theme: normalizeCandidateTheme(item.theme),
      updatedAt: Number.isFinite(item.updatedAt) ? Number(item.updatedAt) : 0,
    });
    if (out.length >= 40) break;
  }
  return out;
}

/**
 * 網站 → 方案。`customSchemeIds` 是安裝過的自訂方案；沒有它就只認靜態 catalog
 * 裡的 id（用來單獨測試或呼叫端還沒讀 customSchemas 時）。
 */
export function normalizeSiteSchemas(
  value: unknown,
  customSchemeIds?: Iterable<string>,
): Record<string, string> {
  if (!value || typeof value !== 'object') return {};
  const customIds = new Set<string>();
  for (const id of customSchemeIds ?? []) {
    if (typeof id === 'string' && SCHEMA_ID_RE.test(id)) customIds.add(id);
  }
  const result: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const { host, path } = splitSiteRule(String(key));
    const id = typeof raw === 'string' ? raw : '';
    // `*.example.com` 只比子網域；驗證時拿掉前綴，其餘規則不變。
    const base = host.startsWith('*.') ? host.slice(2) : host;
    if (!base || !/^[a-z0-9.-]+$/.test(base)) continue;
    if (base.startsWith('.') || base.endsWith('.') || base.includes('..')) continue;
    if (path && !/^\/[^\s]*$/.test(path)) continue;
    if (!isKnownSchemaId(id, customIds)) continue;
    result[`${host}${path}`] = id;
  }
  return result;
}

/**
 * 把不可信的 stored 值正規化成完整的 RimeSettings。
 *
 * `customSchemeIds` 預設為空集合：自訂方案的 id 會在這時被視為無效並濾掉，
 * 但函式本身不會因此丟錯。
 */
export function normalize(
  value: Partial<RimeSettings> | undefined,
  customSchemeIds?: Iterable<string>,
  locale?: string | null,
): RimeSettings {
  const customIds = new Set<string>();
  for (const id of customSchemeIds ?? []) {
    if (typeof id === 'string' && SCHEMA_ID_RE.test(id)) customIds.add(id);
  }

  const rawSchema = String(value?.schema ?? '');
  let schema = SCHEMA_ID_RE.test(rawSchema) ? rawSchema : DEFAULT_SETTINGS.schema;
  const rawEnabled = Array.isArray(value?.enabledSchemas) ? value.enabledSchemas : [];
  const enabledSchemas = [...new Set(
    rawEnabled.filter((id): id is string => typeof id === 'string' && isKnownSchemaId(id, customIds)),
  )];
  if (!enabledSchemas.length) {
    // 缺少 enabledSchemas 時，以「目前方案」當作唯一啟用項，不要擅自
    // 改成朙月拼音；schema 本身無效才退回預設值。
    if (!isKnownSchemaId(schema, customIds)) schema = DEFAULT_SETTINGS.schema;
    enabledSchemas.push(schema);
  } else if (!isKnownSchemaId(schema, customIds)) {
    // 完全無效的 schema 才 fallback 到第一個啟用項。
    schema = enabledSchemas[0]!;
  } else if (!enabledSchemas.includes(schema)) {
    if (schemaMeta(schema)) {
      // 內建方案但不在啟用清單：切到第一個啟用項（停用目前方案時就是靠
      // 這個 fallback，順便清掉剛被取消勾選的 id）。
      schema = enabledSchemas[0]!;
    } else {
      // 有效自訂方案：catalog 永遠查不到它，不能因此把它重置成朙月拼音。
      enabledSchemas.unshift(schema);
    }
  }
  const pageSize = Number(value?.pageSize);
  const fontSize = Number(value?.fontSize);
  const theme = value?.theme === 'light' || value?.theme === 'dark' ? value.theme : 'auto';
  const candidateLayout = value?.candidateLayout === 'vertical' ? 'vertical' : 'horizontal';
  const menuHotkey: MenuHotkey =
    value?.menuHotkey === 'f4' || value?.menuHotkey === 'ctrl-backquote' || value?.menuHotkey === 'off'
      ? value.menuHotkey
      : 'both';
  const pageKeys: PageKeys =
    value?.pageKeys === 'minus_equal' ||
    value?.pageKeys === 'comma_period' ||
    value?.pageKeys === 'left_right'
      ? value.pageKeys
      : 'pageupdown';
  const rawHanzi = value?.hanziforms;
  // 缺少有效 hanziforms 時跟隨介面語言或瀏覽器 locale；若明確選過中文介面，
  // 字形沿用該語言的直覺預設。
  let localeHanzi = localeHanziForms(locale);
  if (value?.language === 'zh-Hans') localeHanzi = 'simp';
  else if (value?.language === 'zh-Hant') localeHanzi = 'trad';
  const hanziforms: HanziForms =
    rawHanzi === 'simp' || rawHanzi === 'trad' || rawHanzi === 'tw' || rawHanzi === 'hk'
      ? rawHanzi
      : localeHanzi;
  const options = normalizeOptions(schema, value?.options);
  if ('simplification' in options) options.simplification = hanziforms !== 'trad';
  const blacklist = Array.isArray(value?.blacklist)
    ? dedupeBlacklist(value.blacklist.map((item) => String(item)))
    : [...DEFAULT_SETTINGS.blacklist];
  return {
    // 只有沒有有效值時才用預設（true）。明確存下的 false 是使用者的選擇，
    // normalize 不能把它蓋回啟用。
    enabled: typeof value?.enabled === 'boolean' ? value.enabled : DEFAULT_SETTINGS.enabled,
    schema,
    enabledSchemas,
    pageSize: Number.isFinite(pageSize) && pageSize >= 1 && pageSize <= 10 ? pageSize : DEFAULT_SETTINGS.pageSize,
    theme,
    fontSize: Number.isFinite(fontSize) && fontSize >= 12 && fontSize <= 18 ? fontSize : DEFAULT_SETTINGS.fontSize,
    showComments: value?.showComments !== false,
    showCodeHints: value?.showCodeHints === true,
    inlinePreedit: value?.inlinePreedit === true,
    candidateLayout,
    hanziforms,
    hkOpencc: value?.hkOpencc === 't2hk' ? 't2hk' : 't2hkf',
    defaultAsciiMode: value?.defaultAsciiMode === true,
    options,
    blacklist,
    menuHotkey,
    pageKeys,
    digitSeparatorAscii:
      typeof value?.digitSeparatorAscii === 'boolean'
        ? value.digitSeparatorAscii
        : DEFAULT_SETTINGS.digitSeparatorAscii,
    showSpellingHints: value?.showSpellingHints !== false,
    candidateTheme: normalizeCandidateTheme(value?.candidateTheme),
    savedThemes: normalizeSavedThemes(value?.savedThemes),
    siteSchemas: normalizeSiteSchemas(value?.siteSchemas, customIds),
    codeModeSites: Array.isArray(value?.codeModeSites)
      ? dedupeBlacklist(value.codeModeSites.map((item) => String(item)))
      : [...DEFAULT_SETTINGS.codeModeSites],
    customPhraseText: typeof value?.customPhraseText === 'string' ? value.customPhraseText.slice(0, 20000) : '',
    customPhraseScope: value?.customPhraseScope === 'all' ? 'all' : 'current',
    customPhraseSchemas: Array.isArray(value?.customPhraseSchemas)
      ? value.customPhraseSchemas.filter((id): id is string => typeof id === 'string' && /^[a-z0-9_]+$/.test(id))
      : [],
    syncSettings: value?.syncSettings === true,
    onboarded: value?.onboarded === true,
    // 沒有有效值時跟隨瀏覽器；有效的 auto／zh-Hant／zh-Hans／en 一律保留。
    language:
      value?.language === 'auto' ||
      value?.language === 'en' ||
      value?.language === 'zh-Hant' ||
      value?.language === 'zh-Hans'
        ? value.language
        : DEFAULT_SETTINGS.language,
  };
}
