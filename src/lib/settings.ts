import { browser } from 'wxt/browser';
import { matchesHost } from './code-mode';
import { schemaMeta } from './schema-catalog';
import { coveringSite } from './site-rules';
import { customSchemeIdSet, normalize, type RimeSettings } from './settings-normalize';

// 純函式、型別與預設值住在 ./settings-normalize.ts（沒有 wxt/browser 依賴，
// 可直接在 node 下單元測試）；這個檔案只負責 storage 存取，並把原本的
// export 名稱原樣再匯出，呼叫端的 import 不需要改。
export type {
  CandidateLayout,
  HanziForms,
  MenuHotkey,
  PageKeys,
  RimeSettings,
  RimeTheme,
  SavedTheme,
} from './settings-normalize';
export {
  DEFAULT_BLACKLIST,
  DEFAULT_RIME_OPTIONS,
  DEFAULT_SETTINGS,
  customSchemeIdSet,
  dedupeBlacklist,
  normalize,
  normalizeSiteSchemas,
} from './settings-normalize';

/** 找出涵蓋這個 hostname 的規則（越長越優先，子網域會蓋過父網域）。 */
export function coveringDomain<T>(hostname: string, map: Record<string, T>): { domain: string; value: T } | null {
  const host = hostname.toLowerCase();
  let best: { domain: string; value: T } | null = null;
  for (const [domain, value] of Object.entries(map)) {
    const normalized = domain.toLowerCase();
    if (host === normalized || host.endsWith(`.${normalized}`)) {
      if (!best || normalized.length > best.domain.length) best = { domain: normalized, value };
    }
  }
  return best;
}

// 網站規則的比對邏輯在 ./site-rules.ts（純函式，可單獨測試），這裡只轉出。
export { coveringSite, pathMatches, splitSiteRule } from './site-rules';

/** 這個網站實際要用的方案 id。 */
export function schemaForHostname(hostname: string, settings: RimeSettings, pathname = '/'): string {
  return coveringSite(hostname, pathname, settings.siteSchemas)?.value ?? settings.schema;
}

interface StoredSettings {
  settings?: Partial<RimeSettings>;
  customSchemas?: unknown;
}

/**
 * 最近一次讀到的設定。
 *
 * getSettings() 是最熱的呼叫（每個分頁的 storage 變更、pageshow、工具列
 * badge 更新都各要一次），每次重讀 storage 再整份 normalize 很浪費。這裡
 * 快取上一次的結果：storage 變更（settings／customSchemas）或 updateSettings
 * 寫入後立刻失效。
 */
let settingsCache: RimeSettings | null = null;

function invalidateSettingsCache(): void {
  settingsCache = null;
}

/**
 * 新安裝（從未存過設定）的預設跟隨瀏覽器語言。用 navigator.language 跟
 * resolveLanguage() 的「auto」一致；已 seed 過的設定唔會再靠呢個值。
 */
function browserLocale(): string | undefined {
  return typeof navigator !== 'undefined' ? navigator.language : undefined;
}

// 單元測試在 node 下載入這個模組時沒有 browser.storage，不能讓它在 import
// 階段就爆掉；少了監聽只影響跨 context 的失效，updateSettings 仍會自己更新快取。
try {
  browser.storage?.onChanged?.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.settings || changes.customSchemas) invalidateSettingsCache();
  });
} catch {
  // 沒有 storage API 的環境（node 測試）就只靠 updateSettings 更新快取。
}

/**
 * 一次讀 `settings` 與 `customSchemas`。
 *
 * 自訂方案（Plum／GitHub 安裝）不在靜態 schema catalog 裡，只有
 * `customSchemas` 能證明它們存在；不一起讀的話 normalize 會把自訂 id 當成
 * 垃圾濾掉，`schema` 也會被重置回朙月拼音。
 */
async function readStoredSettings(): Promise<{ settings: RimeSettings; customSchemeIds: Set<string> }> {
  const stored = (await browser.storage.local.get(['settings', 'customSchemas'])) as StoredSettings;
  let customSchemeIds = new Set<string>();
  try {
    customSchemeIds = customSchemeIdSet(stored.customSchemas);
  } catch {
    // 格式壞掉的自訂方案紀錄只讓 customIds 變空，不能讓整個設定讀取失敗。
    customSchemeIds = new Set<string>();
  }
  return { settings: normalize(stored.settings, customSchemeIds, browserLocale()), customSchemeIds };
}

export async function getSettings(): Promise<RimeSettings> {
  // 回傳的是共用物件：呼叫端一律組新物件再寫回（updateSettings），不要就地改。
  if (settingsCache) return settingsCache;
  const { settings } = await readStoredSettings();
  settingsCache = settings;
  return settings;
}

let settingsWriteQueue: Promise<unknown> = Promise.resolve();

/** 跨 realm（options 頁 ↔ background ↔ sidepanel）的設定寫入鎖。
 *  storage.local 沒有 compare-and-swap；單靠模組內的 queue 只能序列化同一
 *  個 realm。Web Locks 以「文件原點」為範圍，擴充頁面／service worker 都是
 *  chrome-extension:／moz-extension:，Chromium 與 Firefox 都支援。鎖住整個
 *  「讀回 → 合併 → 寫入」區段後，這些 context 同時改設定也不會互相蓋掉。
 *  沒有 Web Locks 的環境（node 單元測試）退回原本的單 realm queue。 */
const SETTINGS_LOCK = 'liuyun:settings-write';

async function withSettingsLock<T>(task: () => Promise<T>): Promise<T> {
  const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
  if (!locks?.request) return task();
  return locks.request(SETTINGS_LOCK, task);
}

/** 內容腳本執行在「網站的 origin」上：navigator.locks 會鎖到頁面自己的鎖，
 *  跟擴充頁面的鎖不是同一把。因此內容腳本一律把設定寫入轉給 background；
 *  background 是擴充原點，與 options／sidepanel 共用同一把 Web Lock。 */
function isExtensionOrigin(): boolean {
  return typeof location !== 'undefined' && /^(?:chrome|moz|ms-browser)-extension:$/.test(location.protocol);
}

async function sendSettingsPatch(patch: Partial<RimeSettings>): Promise<RimeSettings | null> {
  let response: { ok?: boolean; settings?: RimeSettings; error?: string } | undefined;
  try {
    response = (await browser.runtime.sendMessage({
      target: 'background',
      type: 'update-settings',
      patch,
    })) as typeof response;
  } catch {
    // background 尚未啟動或測試 stub 沒有這個 handler；退回直接寫入，功能不受阻。
    return null;
  }
  if (response?.ok && response.settings) {
    settingsCache = response.settings;
    return response.settings;
  }
  if (response === undefined || response === null) {
    // 沒有接收者（例如測試 stub 不實作 runtime.sendMessage）才走 fallback。
    return null;
  }
  // handler 有回應但失敗（storage 錯誤等）：不能假裝是「沒有 handler」而
  // 改在頁面原點直接寫 —— 那條路不和擴充頁面的 Web Lock 序列化，還會掩蓋錯誤。
  throw new Error(response.error ? `設定寫入失敗：${response.error}` : '設定寫入失敗');
}

/**
 * 序列化寫入。多個控制項同時改設定時（例如連續按字級），若各自
 * read-modify-write，後寫的會蓋掉先寫的。
 *
 * 內容腳本 → background（單一寫者）；background／options／sidepanel 用
 * Web Locks 鎖住跨 realm 的臨界區。同一個 realm 內再排 settingsWriteQueue。
 */
export function updateSettings(patch: Partial<RimeSettings>): Promise<RimeSettings> {
  if (typeof location !== 'undefined' && !isExtensionOrigin()) {
    return sendSettingsPatch(patch).then((written) => written ?? updateSettingsDirect(patch));
  }
  return updateSettingsDirect(patch);
}

function updateSettingsDirect(patch: Partial<RimeSettings>): Promise<RimeSettings> {
  const run = settingsWriteQueue.then(() => withSettingsLock(async () => {
    // 跟 getSettings 走同一次讀取（settings + customSchemas）：重新 normalize
    // 時要帶著目前的自訂方案 id，否則剛安裝好的方案會在寫入前被濾掉。
    const { settings: current, customSchemeIds } = await readStoredSettings();
    const next = normalize({ ...current, ...patch }, customSchemeIds, browserLocale());
    await browser.storage.local.set({ settings: next });
    // 寫入的值就是最新的；直接補上快取，不必等 storage.onChanged 繞一圈。
    settingsCache = next;
    return next;
  }));
  settingsWriteQueue = run.catch(() => undefined);
  return run;
}

export { CODE_EDITOR_HOSTS, isCodeModeHost } from './code-mode';

export function isBlacklisted(hostname: string, blacklist: string[]): boolean {
  return matchesHost(hostname, blacklist);
}

/** 回傳「會讓這個 hostname 被排除」的清單項目（含父網域）。 */
export function coveringDomains(hostname: string, list: string[]): string[] {
  const host = hostname.toLowerCase().replace(/^\.+/, '').replace(/:\d+$/, '');
  if (!host) return [];
  return list
    .map((item) => String(item).toLowerCase().replace(/^\.+/, '').replace(/:\d+$/, ''))
    .filter((item) => item && (host === item || host.endsWith('.' + item)));
}

export function schemaLabel(id: string): string {
  return schemaMeta(id)?.label ?? id;
}
