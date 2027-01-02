import { browser } from 'wxt/browser';
import type { RimeSettings, SavedTheme } from './settings';
import {
  LOCAL_STAMP_KEY,
  MAX_THEME_CHUNKS,
  SYNC_ERROR_KEY,
  SYNC_ITEM_MAX_BYTES,
  SYNC_KEY,
  SYNC_PAYLOAD_VERSION,
  SYNC_TOTAL_MAX_BYTES,
  THEMES_SYNC_META_KEY,
  THEMES_SYNC_PREFIX,
  SyncPayloadTooLargeError,
  assertSyncItemSize,
  byteLength,
  checkSyncPayloadVersion,
  clampThemeChunkCount,
  mergeThemeChunks,
  planRemoteThemes,
  planThemeChunks,
  syncableSettings,
  themeChunkKey,
  type RemoteSyncPayload,
  type SyncLastError,
  type SyncPayload,
} from './sync-payload';

/**
 * 設定跨裝置同步。
 *
 * 評估過的後端：
 * - `storage.sync`：唯一不用另外要權限、不用放伺服器、Chrome/Firefox 都有的選項；
 *   單項 8 KB、總量 100 KB，只夠放設定，放不下詞典（userdb 動輒數 MB）。
 * - WebDAV／自架：需要使用者填主機與帳密，憑證保存與 CORS 都是額外風險。
 * - 檔案匯出／匯入：已經有了，適合手動備份，不適合「換一台電腦就自動接上」。
 *
 * 所以：設定（不含使用者詞典、不含 custom_phrase 全文）走 storage.sync；
 * 詞典與短語仍用備份 JSON，兩者互補。衝突策略是 last-write-wins，以
 * `updatedAt` 為準；同一台裝置只在「遠端比本機新」時才套用，避免互相覆寫。
 *
 * Payload 格式（v1）：
 *   `rime-settings-sync`      { v: 1, settings: SyncableSettings, updatedAt }
 *     - settings 不含 customPhraseText、customPhraseSchemas、savedThemes
 *     - 還原時 `v` 必須與 SYNC_PAYLOAD_VERSION 完全相同，否則拒收（見 readRemote）
 *   `rime-themes-sync-meta`   { count, updatedAt }
 *   `rime-themes-sync-<n>`    SavedTheme[]（每塊最多 8 個且 ≤ 6 KB）
 */

export {
  LOCAL_STAMP_KEY,
  MAX_SAVED_THEMES,
  MAX_THEME_CHUNKS,
  SYNC_ERROR_KEY,
  SYNC_ITEM_MAX_BYTES,
  SYNC_KEY,
  SYNC_PAYLOAD_VERSION,
  SYNC_TOTAL_MAX_BYTES,
  THEMES_SYNC_META_KEY,
  THEMES_SYNC_PREFIX,
  SyncPayloadTooLargeError,
  applyRemoteSignature,
  assertSyncItemSize,
  byteLength,
  checkSyncPayloadVersion,
  chunkThemes,
  clampThemeChunkCount,
  mergeRemoteSettings,
  mergeThemeChunks,
  planRemoteThemes,
  planThemeChunks,
  shouldPushLocal,
  syncSignature,
  syncableSettings,
  themeChunkKey,
  themeSignature,
  type RemoteSignature,
  type RemoteSyncPayload,
  type RemoteThemePlan,
  type SyncableSettings,
  type SyncLastError,
  type SyncPayload,
  type ThemeSyncPlan,
} from './sync-payload';

export async function localStamp(): Promise<number> {
  const stored = (await browser.storage.local.get(LOCAL_STAMP_KEY)) as Record<string, unknown>;
  const value = Number(stored[LOCAL_STAMP_KEY]);
  return Number.isFinite(value) ? value : 0;
}

export async function stampLocal(updatedAt: number = Date.now()): Promise<void> {
  await browser.storage.local.set({ [LOCAL_STAMP_KEY]: updatedAt });
}

/**
 * 目錄數量來自 `storage.sync`，可能是壞資料。一律夾到 `MAX_THEME_CHUNKS`，
 * 並把「被夾掉」記進 syncLastError，避免 1e9 這種值讓陣列配置爆掉。
 */
async function recordThemeCountClamped(rawCount: number, count: number): Promise<void> {
  await recordSyncError(
    new Error(`主題分塊目錄數量 ${rawCount} 超過上限 ${MAX_THEME_CHUNKS}，只讀前 ${count} 塊`),
  ).catch(() => undefined);
}

async function readThemeChunkCount(): Promise<number> {
  const stored = (await browser.storage.sync.get(THEMES_SYNC_META_KEY)) as Record<string, unknown>;
  const meta = stored[THEMES_SYNC_META_KEY];
  if (!meta || typeof meta !== 'object') return 0;
  const rawCount = Number((meta as { count?: unknown }).count);
  if (!Number.isInteger(rawCount) || rawCount < 0) return 0;
  const count = clampThemeChunkCount(rawCount);
  if (count !== rawCount) await recordThemeCountClamped(rawCount, count);
  return count;
}

/**
 * 讀遠端主題：從分塊 key 合併；沒有有效目錄時回傳 undefined（呼叫端保留
 * 本機主題）。
 */
async function readRemoteThemes(): Promise<SavedTheme[] | undefined> {
  const stored = (await browser.storage.sync.get(THEMES_SYNC_META_KEY)) as Record<string, unknown>;
  const plan = planRemoteThemes(stored[THEMES_SYNC_META_KEY]);
  if (plan.kind === 'none') return undefined;

  if (plan.clamped) await recordThemeCountClamped(plan.rawCount, plan.count);
  // count === 0 是「遠端把主題刪光了」，要回空陣列而不是 undefined，
  // 否則本機主題會一直被保留，刪不掉。
  if (plan.count === 0) return [];
  const keys = Array.from({ length: plan.count }, (_, index) => themeChunkKey(index));
  const chunks = (await browser.storage.sync.get(keys)) as Record<string, unknown>;
  // storage.sync 是逐項傳播的：目錄可能比某些分塊先到。缺塊時不要用
  // 半套清單覆寫本機，等分塊到齊（sync.onChanged 會再觸發一次 pull）。
  const complete = keys.every((key) => Array.isArray(chunks[key]));
  if (!complete) return undefined;
  return mergeThemeChunks(chunks, plan.count);
}

export async function pushSettings(settings: RimeSettings, updatedAt: number): Promise<void> {
  if (!settings.syncSettings) return;

  const payload: SyncPayload = {
    v: SYNC_PAYLOAD_VERSION,
    settings: syncableSettings(settings),
    updatedAt,
  };
  // 送出前先量：超過 7000 bytes 就丟 SyncPayloadTooLargeError，由 background
  // 寫進 storage.local.syncLastError，而不是讓 storage.sync 靜默失敗。
  const settingsBytes = assertSyncItemSize(payload, SYNC_KEY, SYNC_ITEM_MAX_BYTES);
  const plan = planThemeChunks(settings.savedThemes);
  const meta = { count: plan.count, updatedAt };
  const total = settingsBytes + plan.bytes + byteLength(meta);
  if (total > SYNC_TOTAL_MAX_BYTES) {
    throw new SyncPayloadTooLargeError('sync 總量', total, SYNC_TOTAL_MAX_BYTES);
  }

  // 目錄數量不可信：再夾一次上限，避免壞資料讓下面的 stale key 陣列爆掉。
  const previousCount = clampThemeChunkCount(await readThemeChunkCount());
  await browser.storage.sync.set({
    [SYNC_KEY]: payload,
    [THEMES_SYNC_META_KEY]: meta,
    ...plan.entries,
  });

  // 主題變少時清掉多出來的分塊，避免下次合併把舊主題撿回來。
  if (previousCount > plan.count) {
    const stale = Array.from(
      { length: previousCount - plan.count },
      (_, offset) => themeChunkKey(plan.count + offset),
    );
    await browser.storage.sync.remove(stale);
  }
}

export async function readRemote(): Promise<RemoteSyncPayload | null> {
  const stored = (await browser.storage.sync.get(SYNC_KEY)) as Record<string, unknown>;
  const raw = stored[SYNC_KEY];
  if (!raw || typeof raw !== 'object') return null;

  // 格式版本閘門：欄位級的清理由 settings.normalize 逐欄位兜底（不明欄位
  // 會被丟棄、型別錯誤退回預設），這裡只擋「整份形狀看不懂」的版本。
  const version = checkSyncPayloadVersion(raw);
  if (version.kind === 'unsupported') {
    // 認不得的格式硬 merge 只會產出垃圾設定；寫進 syncLastError 讓 options
    // 顯示錯誤，而不是默默同步失敗。
    await recordSyncError(
      new Error(`同步資料格式版本 ${String(version.v)} 不被支援（本機支援 v${SYNC_PAYLOAD_VERSION}），已拒收`),
    ).catch(() => undefined);
    return null;
  }

  const payload = raw as Partial<SyncPayload>;
  if (typeof payload.updatedAt !== 'number' || !payload.settings) return null;

  const settings: Partial<RimeSettings> = { ...payload.settings };
  const themes = await readRemoteThemes();
  if (themes !== undefined) settings.savedThemes = themes;
  else delete settings.savedThemes;

  return { settings, updatedAt: payload.updatedAt };
}

export async function clearRemote(): Promise<void> {
  // 主 payload、主題目錄與所有分塊一起清；使用者按「清除雲端副本」後不該
  // 留下半套主題。
  const stored = (await browser.storage.sync.get(null)) as Record<string, unknown>;
  const keys = Object.keys(stored).filter(
    (key) => key === SYNC_KEY || key.startsWith(THEMES_SYNC_PREFIX),
  );
  if (keys.length > 0) await browser.storage.sync.remove(keys);
}

/** 記下最後一次同步失敗，讓 options 能顯示（不再 `.catch(() => undefined)` 全吞）。 */
export async function recordSyncError(error: unknown): Promise<void> {
  const message = error instanceof Error ? error.message : String(error);
  const value: SyncLastError = { at: Date.now(), message: message.slice(0, 300) };
  await browser.storage.local.set({ [SYNC_ERROR_KEY]: value });
}

/** 成功推送／拉取後清掉上次的錯誤。 */
export async function clearSyncError(): Promise<void> {
  const stored = (await browser.storage.local.get(SYNC_ERROR_KEY)) as Record<string, unknown>;
  if (SYNC_ERROR_KEY in stored) await browser.storage.local.remove(SYNC_ERROR_KEY);
}
