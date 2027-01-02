/**
 * IndexedDB persistence for schemas installed by the user.
 * Shared by the options page and the offscreen document (same extension origin).
 */
export interface StoredSchemaFile {
  name: string;
  data: ArrayBuffer;
}

export interface StoredSchema {
  /** Pack id（也是記錄的主鍵）。 */
  id: string;
  name: string;
  version: string;
  files: StoredSchemaFile[];
  installedAt: number;
  /** Every schema id provided by this pack. */
  schemaIds: string[];
}

/** 不含字典內容的 pack 索引：啟動時讀這個就夠，不必把幾十 MB 的 .bin 拉進記憶體。 */
export interface StoredSchemaMeta {
  id: string;
  name: string;
  version: string;
  /** Every schema id provided by this pack. */
  schemaIds: string[];
  /** 檔名清單；載入時才用完整記錄取內容。 */
  fileNames: string[];
  installedAt: number;
  /** 這個 pack 佔用的位元組數。 */
  bytes: number;
}

export interface StoredCustomSource {
  /** Primary schema id of the source group; used as the record key. */
  id: string;
  files: StoredSchemaFile[];
  schemas: { id: string; name: string }[];
  installedAt: number;
  /** TOFU fingerprint of the downloaded files (sha256 of name:hash lines). */
  fingerprint?: string;
}

const DB_NAME = 'rime-schema-store';
// 首個釋出版本；尚無已發佈的舊版，因此直接從 schema v1 開始。
const DB_VERSION = 1;
const STORE = 'schemas';
const META_STORE = 'schemaMeta';
const CUSTOM_STORE = 'customSources';
const HASH_STORE = 'hashes';

function toMeta(schema: StoredSchema): StoredSchemaMeta {
  return {
    id: schema.id,
    name: schema.name,
    version: schema.version,
    schemaIds: schema.schemaIds,
    fileNames: schema.files.map((file) => file.name),
    installedAt: schema.installedAt,
    bytes: schema.files.reduce((sum, file) => sum + (file.data?.byteLength ?? 0), 0),
  };
}

/**
 * 共用一條連線。
 *
 * 每個 API 共用連線，避免啟動時列出方案、讀用量報表反覆 open → 操作 → close()
 * 的 version 檢查成本；遇到別的 context 要升級（onversionchange）才關掉並清快取。
 */
let dbPromise: Promise<IDBDatabase> | null = null;

/**
 * 開啟失敗要不要「刪掉重來」。
 *
 * - `reopen`：疑似資料庫損壞或版本倒退，刪除重建有機會救回來。
 *   - `InvalidStateError`／`UnknownError`／`DataError`／`InternalError`：
 *     Chromium／Firefox 回報過的損壞包裝（例：profile 的 IndexedDB 分檔壞掉）。
 *   - `VersionError`：儲存的版本比要求的還新（使用者降級擴充），
 *     只能刪掉重來 —— 會失去已安裝的方案記錄，但卡死更糟。
 * - `fail`：配額、權限（隱私模式）這類刪了也不會好的原因，原樣回報。
 */
export type OpenDbRecovery = 'reopen' | 'fail';

export function classifyOpenDbError(error: unknown): OpenDbRecovery {
  const name = (error as { name?: string } | null)?.name ?? '';
  if (
    name === 'InvalidStateError' ||
    name === 'UnknownError' ||
    name === 'DataError' ||
    name === 'InternalError' ||
    name === 'VersionError'
  ) {
    return 'reopen';
  }
  return 'fail';
}

/** 開啟一次；不處理重試，重試邏輯在 `openDb`。 */
function openDbAttempt(): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    let settled = false;
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(META_STORE)) db.createObjectStore(META_STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(CUSTOM_STORE)) db.createObjectStore(CUSTOM_STORE, { keyPath: 'id' });
      if (!db.objectStoreNames.contains(HASH_STORE)) db.createObjectStore(HASH_STORE);
    };
    request.onsuccess = () => {
      const db = request.result;
      if (settled) {
        // onblocked 已經拒絕過：這條遲到的連線沒有主人，直接關掉別洩漏。
        db.close();
        return;
      }
      settled = true;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      db.onclose = () => {
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      settled = true;
      reject(request.error ?? new Error('無法開啟方案資料庫'));
    };
    request.onblocked = () => {
      // 另一個 context 仍握著資料庫連線（onversionchange 會請它關，見上）。
      // 與其讓引擎開機永遠懸掛，不如明確失敗：使用者關掉卡住的擴充頁面即可恢復。
      if (settled) return;
      settled = true;
      reject(new Error('方案資料庫正被其他流雲輸入法分頁佔用（版本升級中），請關閉其他擴充頁面後再試'));
    };
  });
}

/** 刪除整個資料庫（僅供損壞復原）。被別的 context 卡住時不無限等待。 */
function deleteDatabase(): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('刪除方案資料庫失敗'));
    request.onblocked = () => {
      // 有別的 context 沒關連線：照樣往下走，讓重試的 open 用真錯誤說話。
      console.warn('[rime] 刪除方案資料庫被其他擴充頁面卡住，直接嘗試重新開啟');
      resolve();
    };
  });
}

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  const attempt = openDbAttempt().catch(async (error: unknown) => {
    if (classifyOpenDbError(error) !== 'reopen') throw error;
    // 疑似損壞：一次性刪除重建（onupgradeneeded 會把缺的 store 補回來）。
    // 已安裝的方案會遺失，但引擎會靠 ensurePackLoaded 重裝，比永遠開不了好。
    console.warn('[rime] 方案資料庫疑似損壞，刪除重建一次：', error);
    await deleteDatabase();
    return openDbAttempt();
  });
  dbPromise = attempt;
  // 失敗後清快取，下次呼叫才會真的重試而不是拿到同一個 rejected promise。
  attempt.catch(() => {
    dbPromise = null;
  });
  return attempt;
}

/**
 * 測試專用：清掉模組層的連線快取（倣 engine-host 的 resetEngineStateForTest）。
 * 單元測試 fake 掉 indexedDB 時，讓每個 case 從「沒有連線」的狀態開始。
 */
export function resetSchemaStoreForTest(): void {
  dbPromise = null;
}

export async function listInstalled(): Promise<StoredSchema[]> {
  const db = await openDb();
  return await new Promise<StoredSchema[]>((resolve, reject) => {
    const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll();
    request.onsuccess = () => resolve((request.result as StoredSchema[]).sort((a, b) => a.installedAt - b.installedAt));
    request.onerror = () => reject(request.error ?? new Error('讀取方案失敗'));
  });
}

export async function listInstalledMeta(): Promise<StoredSchemaMeta[]> {
  const db = await openDb();
  const metas = await new Promise<StoredSchemaMeta[]>((resolve, reject) => {
    const request = db.transaction(META_STORE, 'readonly').objectStore(META_STORE).getAll();
    request.onsuccess = () => resolve(request.result as StoredSchemaMeta[]);
    request.onerror = () => reject(request.error ?? new Error('讀取方案清單失敗'));
  });
  return metas.sort((a, b) => a.installedAt - b.installedAt);
}

export async function getInstalled(id: string): Promise<StoredSchema | undefined> {
  const db = await openDb();
  return await new Promise<StoredSchema | undefined>((resolve, reject) => {
    const request = db.transaction(STORE, 'readonly').objectStore(STORE).get(id);
    request.onsuccess = () => resolve(request.result as StoredSchema | undefined);
    request.onerror = () => reject(request.error ?? new Error('讀取方案失敗'));
  });
}

/**
 * IndexedDB 滿了（例如裝了全部 18 個 pack）時，瀏覽器丟的是 QuotaExceededError；
 * 直接把它丟給使用者只會看到一串英文，所以在這裡換成可行動的說明。
 */
function describeStoreError(error: unknown): Error {
  const name = (error as { name?: string } | null)?.name ?? '';
  if (name === 'QuotaExceededError' || /quota/i.test(String((error as { message?: string })?.message ?? ''))) {
    return new Error('瀏覽器儲存空間不足：請到「進階 → 方案資料用量」清掉沒在用的方案，再重新安裝。');
  }
  return error instanceof Error ? error : new Error(String(error));
}

export async function saveInstalled(schema: StoredSchema): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE, META_STORE], 'readwrite');
    tx.objectStore(STORE).put(schema);
    tx.objectStore(META_STORE).put(toMeta(schema));
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(describeStoreError(tx.error ?? new Error('儲存方案失敗')));
  });
}

export async function removeInstalled(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE, META_STORE], 'readwrite');
    tx.objectStore(STORE).delete(id);
    tx.objectStore(META_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('移除方案失敗'));
  });
}

export async function saveCustomSource(source: StoredCustomSource): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction(CUSTOM_STORE, 'readwrite').objectStore(CUSTOM_STORE).put(source);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(describeStoreError(request.error ?? new Error('儲存自訂方案失敗')));
  });
}

export async function getCustomSource(id: string): Promise<StoredCustomSource | undefined> {
  const db = await openDb();
  return await new Promise<StoredCustomSource | undefined>((resolve, reject) => {
    const request = db.transaction(CUSTOM_STORE, 'readonly').objectStore(CUSTOM_STORE).get(id);
    request.onsuccess = () => resolve(request.result as StoredCustomSource | undefined);
    request.onerror = () => reject(request.error ?? new Error('讀取自訂方案失敗'));
  });
}

export async function removeCustomSource(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction(CUSTOM_STORE, 'readwrite').objectStore(CUSTOM_STORE).delete(id);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error('移除自訂方案失敗'));
  });
}


export async function getStoredHash(url: string): Promise<string | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HASH_STORE, 'readonly');
    const request = tx.objectStore(HASH_STORE).get(url);
    request.onsuccess = () => resolve(typeof request.result === 'string' ? request.result : null);
    request.onerror = () => reject(request.error);
  });
}

export async function saveStoredHash(url: string, hash: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(HASH_STORE, 'readwrite');
    tx.objectStore(HASH_STORE).put(hash, url);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * 刪掉某個 URL 的 TOFU 指紋（「重新信任」用）。沒記過也照樣 resolve，
 * 之後的下載會走 first-use 重新記住。
 */
export async function clearStoredHash(url: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(HASH_STORE, 'readwrite');
    tx.objectStore(HASH_STORE).delete(url);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('清除指紋失敗'));
  });
}

export interface PackUsage {
  id: string;
  name: string;
  version: string;
  bytes: number;
  fileCount: number;
  schemaIds: string[];
  kind: 'pack' | 'custom';
}

export interface StorageReport {
  packs: PackUsage[];
  custom: PackUsage[];
  /** 全部方案資料（pack + 自訂方案）加總。 */
  totalBytes: number;
  /** 瀏覽器回報的整個 extension 儲存用量與配額；不支援時為 undefined。 */
  usage?: number;
  quota?: number;
}

function estimateBytes(files: { data?: ArrayBuffer }[] | undefined): number {
  return (files ?? []).reduce((sum, file) => sum + (file.data?.byteLength ?? 0), 0);
}

/** 方案資料（IndexedDB）的用量報表。 */
export async function storageReport(): Promise<StorageReport> {
  const db = await openDb();
  const metas = await new Promise<StoredSchemaMeta[]>((resolve, reject) => {
    const tx = db.transaction(META_STORE, 'readonly');
    const request = tx.objectStore(META_STORE).getAll();
    request.onsuccess = () => resolve((request.result ?? []) as StoredSchemaMeta[]);
    request.onerror = () => reject(request.error);
  });

  const packs: PackUsage[] = metas.map((meta) => ({
    id: meta.id,
    name: meta.name,
    version: meta.version,
    bytes: meta.bytes,
    fileCount: meta.fileNames.length,
    schemaIds: meta.schemaIds,
    kind: 'pack',
  }));

  const customRecords = await new Promise<StoredCustomSource[]>((resolve, reject) => {
    const tx = db.transaction(CUSTOM_STORE, 'readonly');
    const request = tx.objectStore(CUSTOM_STORE).getAll();
    request.onsuccess = () => resolve((request.result ?? []) as StoredCustomSource[]);
    request.onerror = () => reject(request.error);
  });
  const custom: PackUsage[] = customRecords.map((record) => ({
    id: record.id,
    name: record.schemas[0]?.name ?? record.id,
    version: '',
    bytes: estimateBytes(record.files),
    fileCount: record.files.length,
    schemaIds: record.schemas.map((schema) => schema.id),
    kind: 'custom' as const,
  }));

  packs.sort((a, b) => b.bytes - a.bytes);
  custom.sort((a, b) => b.bytes - a.bytes);

  const report: StorageReport = {
    packs,
    custom,
    totalBytes: [...packs, ...custom].reduce((sum, item) => sum + item.bytes, 0),
  };

  try {
    const estimate = await navigator.storage?.estimate?.();
    if (estimate) {
      report.usage = estimate.usage;
      report.quota = estimate.quota;
    }
  } catch {
    // 某些瀏覽器（或無痕模式）不提供 estimate；用量報表仍然可用。
  }
  return report;
}
