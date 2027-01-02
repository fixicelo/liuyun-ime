/**
 * 設定同步的純資料層：payload 形狀、合併、回聲防護、主題分塊與大小檢查。
 *
 * 這裡刻意不 import `wxt/browser` 或 `./settings` 的執行期程式碼（只用
 * `import type`），所以 `node --experimental-strip-types --test` 可以直接載入
 * 測試，不需要瀏覽器 API 的替身。
 *
 * 為什麼要拆 payload：
 * - `storage.sync` 單一項目上限 8 KB、總量 100 KB（Chrome 與 Firefox 相近）。
 *   把全部主題塞進同一個項目會超過 8 KB 而令整批 `set()` 失敗；所以設定與
 *   主題分開，主題再依數量與大小分塊，寫入前先檢查上限並回報錯誤。
 * - 短語全文（`customPhraseText`／`customPhraseSchemas`）不該跨裝置覆蓋：它
 *   是這台電腦的 `custom_phrase.txt`，拉遠端時必須保留本機值。
 */

import type { RimeSettings, SavedTheme } from './settings';

/** 主設定 payload 的 key。 */
export const SYNC_KEY = 'rime-settings-sync';
/** 主題分塊的 key 前綴：`rime-themes-sync-0`、`rime-themes-sync-1`… */
export const THEMES_SYNC_PREFIX = 'rime-themes-sync-';
/** 主題分塊的目錄（chunk 數量與時間戳），也讓「主題全部刪光」能表達成 0 塊。 */
export const THEMES_SYNC_META_KEY = 'rime-themes-sync-meta';
export const LOCAL_STAMP_KEY = 'settingsUpdatedAt';
/** 同步最後一次失敗的原因（options 可以讀這個 key 顯示）。 */
export const SYNC_ERROR_KEY = 'syncLastError';

/** 單一 storage.sync 項目的安全上限；官方是 8192 bytes，留一點 JSON 誤差。 */
export const SYNC_ITEM_MAX_BYTES = 7000;
/** 總量上限；官方 100 KB，留給其他擴充功能與瀏覽器自己的空間。 */
export const SYNC_TOTAL_MAX_BYTES = 95000;
/** 單一主題分塊的安全上限（外層還有 key 與 JSON 包裝）。 */
export const THEMES_CHUNK_MAX_BYTES = 6000;
/** 一個分塊最多放幾個主題；實際仍受 byte 上限約束。 */
export const THEMES_PER_CHUNK = 8;
/** 與 settings.normalizeSavedThemes 一致的上限。 */
export const MAX_SAVED_THEMES = 40;
/**
 * 主題分塊目錄最多幾塊：40 個主題、每塊 8 個 → 5 塊。
 * 目錄的 `count` 來自 `storage.sync`（不可信），一律夾到這個上限，避免
 * 壞資料（例如 1e9）讓 `Array.from({ length: count })` 配置出巨大的陣列。
 */
export const MAX_THEME_CHUNKS = Math.ceil(MAX_SAVED_THEMES / THEMES_PER_CHUNK);

/** 主 payload 只放「換裝置也想要一樣」且放得下的欄位。
 * 短語與 `savedThemes` 都不在這裡：短語保留本機，主題另外分塊。
 */
export type SyncableSettings = Omit<
  RimeSettings,
  'customPhraseText' | 'customPhraseSchemas' | 'savedThemes'
>;

/**
 * Payload 格式版本。`v` 固定放在主 payload 最上層；之後改形狀（欄位語意、
 * 分塊方式）必須先升這個號，讀端只接受與這個值完全相同的資料。
 */
export const SYNC_PAYLOAD_VERSION = 1;

/** 推上去的形狀。 */
export interface SyncPayload {
  /** 格式版本（`SYNC_PAYLOAD_VERSION`）。 */
  v: number;
  settings: SyncableSettings;
  updatedAt: number;
}

/** 讀回來的形狀；欄位級別由 normalize 再驗一次。 */
export interface RemoteSyncPayload {
  settings: Partial<RimeSettings>;
  updatedAt: number;
}

/** 還原時對主 payload `v` 欄位的判定。 */
export type SyncPayloadVersionCheck =
  | { kind: 'ok' }
  /** `v` 缺失或不認得：整包拒收，不要猜格式。 */
  | { kind: 'unsupported'; v: unknown };

/**
 * 純函式：判斷主 payload 的格式版本。
 *
 * 為什麼 `v` 不是放到 `settings` 裡：還原時最外層先擋，才不會把看不懂的
 * 版本整份 merge 進本機設定；`settings.normalize` 逐欄位重建的防線仍在，
 * 這裡只是格式閘門（欄位級 sanitize 已由 normalize 層兜底）。
 */
export function checkSyncPayloadVersion(raw: unknown): SyncPayloadVersionCheck {
  const v = (raw as { v?: unknown } | null)?.v;
  if (v === SYNC_PAYLOAD_VERSION) return { kind: 'ok' };
  return { kind: 'unsupported', v };
}

export interface SyncLastError {
  at: number;
  message: string;
}

export interface ThemeSyncPlan {
  /** 每個分塊的主題（照原順序）。 */
  chunks: SavedTheme[][];
  /** 要寫入 storage.sync 的 key → 值。 */
  entries: Record<string, SavedTheme[]>;
  /** 所有分塊值的 JSON bytes 總和。 */
  bytes: number;
  /** 分塊數量（0 代表主題全部刪光）。 */
  count: number;
}

/** 大小超過 `storage.sync` 上限時丟出的可辨識錯誤（不是靜默失敗）。 */
export class SyncPayloadTooLargeError extends Error {
  readonly label: string;
  readonly bytes: number;
  readonly limit: number;

  constructor(label: string, bytes: number, limit: number) {
    super(`同步資料「${label}」共 ${bytes} bytes，超過上限 ${limit} bytes`);
    this.name = 'SyncPayloadTooLargeError';
    this.label = label;
    this.bytes = bytes;
    this.limit = limit;
  }
}

const encoder = new TextEncoder();

/** 序列化後的實際 bytes（storage.sync 的配額就是算這個）。 */
export function byteLength(value: unknown): number {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return encoder.encode(text ?? '').length;
}

/** 量一個 storage.sync 項目；超過上限就丟錯，回傳實際 bytes。 */
export function assertSyncItemSize(
  value: unknown,
  label: string,
  limit: number = SYNC_ITEM_MAX_BYTES,
): number {
  const bytes = byteLength(value);
  if (bytes > limit) throw new SyncPayloadTooLargeError(label, bytes, limit);
  return bytes;
}

/** 真正送出的設定：用 destructuring 省略短語與主題，不是塞空字串。 */
export function syncableSettings(
  settings: RimeSettings | Partial<RimeSettings>,
): SyncableSettings {
  const {
    customPhraseText: _customPhraseText,
    customPhraseSchemas: _customPhraseSchemas,
    savedThemes: _savedThemes,
    ...rest
  } = settings;
  return rest as SyncableSettings;
}

/**
 * 把遠端設定套到本機：遠端有的欄位優先，但短語與主題永遠留本機
 * （主題由 readRemote 從分塊讀出後另行覆寫）。
 */
export function mergeRemoteSettings(
  local: RimeSettings,
  remote: Partial<RimeSettings> | null | undefined,
): RimeSettings {
  const incoming = remote ?? {};
  const merged: RimeSettings = {
    ...local,
    ...incoming,
    customPhraseText: local.customPhraseText,
    customPhraseSchemas: local.customPhraseSchemas,
    savedThemes: local.savedThemes,
  };
  return merged;
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) sorted[key] = canonical(record[key]);
    return sorted;
  }
  return value;
}

/**
 * 內容簽章：排序 key 後再 JSON.stringify，避免 `{...local, ...remote}` 與
 * normalize 造成的 key 順序差異被誤判成「內容不同」而產生回聲。
 */
export function syncSignature(settings: RimeSettings | Partial<RimeSettings>): string {
  return JSON.stringify(canonical(syncableSettings(settings)));
}

/**
 * 主題另外算簽章：`savedThemes` 不在 syncableSettings 裡，如果只比設定簽章，
 * 「只改了主題」會被誤判成沒變而永遠不推送。
 */
export function themeSignature(themes: SavedTheme[] | undefined): string {
  return JSON.stringify(canonical(themes ?? []));
}

/** 剛從遠端套用完的簽章；用來在 onChanged 判斷這次寫入是不是回聲。 */
export interface RemoteSignature {
  settings: string;
  themes: string;
}

/**
 * 用「實際寫入本機的值」算回聲簽章。
 *
 * `updateSettings` 會再跑一次 normalize（例如把本機沒安裝的自訂方案、
 * 指向它的站點規則濾掉），所以套用後的內容可能與 `mergeRemoteSettings`
 * 的結果不同。簽章一定要用 `applied` 算；用 merged 算的話，onChanged
 * 會看到「內容不同」而把被修剪過的版本推回遠端，形成回聲。
 */
export function applyRemoteSignature(
  applied: RimeSettings | Partial<RimeSettings>,
): RemoteSignature {
  return {
    settings: syncSignature(syncableSettings(applied)),
    themes: themeSignature(applied.savedThemes),
  };
}

/**
 * 本機 settings 變更時要不要推上去。
 *
 * - 本機關閉同步：不推。
 * - 設定內容與剛拉下來的遠端完全相同、主題也沒變：不推（否則 pull →
 *   updateSettings → onChanged → push，對方再 pull，時間戳永遠更新）。
 */
export function shouldPushLocal(
  next: RimeSettings | Partial<RimeSettings>,
  lastRemoteSignature: string | null | undefined,
  lastRemoteThemeSignature?: string | null,
): boolean {
  if (next.syncSettings !== true) return false;
  if (!lastRemoteSignature) return true;
  if (syncSignature(next) !== lastRemoteSignature) return true;
  if (lastRemoteThemeSignature == null) return false;
  return themeSignature(next.savedThemes) !== lastRemoteThemeSignature;
}

/** 分塊 key：`rime-themes-sync-0`、`rime-themes-sync-1`… */
export function themeChunkKey(index: number): string {
  return `${THEMES_SYNC_PREFIX}${index}`;
}

/**
 * 把目錄裡的 `count` 夾到 `0..MAX_THEME_CHUNKS`。
 * 負數、小數、NaN、字串一律視為 0；超過上限（例如壞資料 1e9）夾到上限。
 */
export function clampThemeChunkCount(value: unknown): number {
  const count = Number(value);
  if (!Number.isInteger(count) || count < 0) return 0;
  return Math.min(count, MAX_THEME_CHUNKS);
}

/**
 * 依「每塊幾個」與「每塊 bytes」雙重上限切主題。
 * 單一主題本身就超過上限時丟錯——這種資料不管怎麼切都存不進 sync。
 */
export function chunkThemes(
  themes: SavedTheme[],
  options: { perChunk?: number; maxBytes?: number } = {},
): SavedTheme[][] {
  const perChunk = Math.max(1, Math.floor(options.perChunk ?? THEMES_PER_CHUNK));
  const maxBytes = options.maxBytes ?? THEMES_CHUNK_MAX_BYTES;
  const chunks: SavedTheme[][] = [];
  let current: SavedTheme[] = [];

  for (const theme of themes) {
    const themeBytes = byteLength(theme);
    if (themeBytes > maxBytes) {
      throw new SyncPayloadTooLargeError(`主題「${theme.name || theme.id}」`, themeBytes, maxBytes);
    }
    const candidate = [...current, theme];
    if (current.length > 0 && (candidate.length > perChunk || byteLength(candidate) > maxBytes)) {
      chunks.push(current);
      current = [theme];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** 算好要寫入的分塊與大小，讓 push 能在寫入前先驗證總量。 */
export function planThemeChunks(
  themes: SavedTheme[],
  options: { perChunk?: number; maxBytes?: number } = {},
): ThemeSyncPlan {
  const chunks = chunkThemes(themes, options);
  const entries: Record<string, SavedTheme[]> = {};
  let bytes = 0;
  chunks.forEach((chunk, index) => {
    entries[themeChunkKey(index)] = chunk;
    bytes += byteLength(chunk);
  });
  return { chunks, entries, bytes, count: chunks.length };
}

function validTheme(raw: unknown): SavedTheme | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Partial<SavedTheme>;
  if (typeof item.id !== 'string' || !item.id) return null;
  if (typeof item.name !== 'string' || !item.name.trim()) return null;
  if (!item.theme || typeof item.theme !== 'object') return null;
  return {
    id: item.id,
    name: item.name,
    theme: item.theme,
    updatedAt: Number.isFinite(item.updatedAt) ? Number(item.updatedAt) : 0,
  };
}

/**
 * 把分塊合併回主題清單。只認 `rime-themes-sync-<n>`，依 n 排序（不能照
 * 字串排序，否則 `-10` 會排在 `-2` 前面），重複 id 取第一個。
 * `count` 有給時忽略超出目錄的殘留分塊（主題變少後舊 key 還沒刪掉）。
 */
export function mergeThemeChunks(
  entries: Record<string, unknown>,
  count?: number,
): SavedTheme[] {
  const indices: number[] = [];
  for (const key of Object.keys(entries)) {
    if (!key.startsWith(THEMES_SYNC_PREFIX)) continue;
    const raw = key.slice(THEMES_SYNC_PREFIX.length);
    if (!/^\d+$/.test(raw)) continue;
    const index = Number(raw);
    if (!Number.isInteger(index) || index < 0) continue;
    if (count !== undefined && index >= count) continue;
    indices.push(index);
  }
  indices.sort((a, b) => a - b);

  const seen = new Set<string>();
  const out: SavedTheme[] = [];
  for (const index of indices) {
    const value = entries[themeChunkKey(index)];
    if (!Array.isArray(value)) continue;
    for (const raw of value) {
      const theme = validTheme(raw);
      if (!theme || seen.has(theme.id)) continue;
      seen.add(theme.id);
      out.push(theme);
      if (out.length >= MAX_SAVED_THEMES) return out;
    }
  }
  return out;
}

/**
 * 遠端主題目錄的判讀結果：
 * - `chunks`：目錄存在，讀取 count 指定的分塊。
 * - `none`：目錄不存在或損壞，呼叫端保留本機主題。
 */
export type RemoteThemePlan =
  | {
      kind: 'chunks';
      count: number;
      /** 原始目錄數量是否超過上限（呼叫端可記錄 syncLastError）。 */
      clamped: boolean;
      rawCount: number;
    }
  | { kind: 'none' };

/**
 * 判讀遠端主題目錄（純函式，storage 讀取留給 sync.ts）。
 * 目錄數量必須是非負整數；超出上限會夾住並標記，損壞時回 `none` 保留本機，
 * 不可以當成 count=0 而清空主題。
 */
export function planRemoteThemes(meta: unknown): RemoteThemePlan {
  if (!meta || typeof meta !== 'object') return { kind: 'none' };

  const record = meta as { count?: unknown; updatedAt?: unknown };
  const rawCount = Number(record.count);
  if (!Number.isInteger(rawCount) || rawCount < 0) return { kind: 'none' };

  return {
    kind: 'chunks',
    count: clampThemeChunkCount(rawCount),
    clamped: rawCount > MAX_THEME_CHUNKS,
    rawCount,
  };
}
