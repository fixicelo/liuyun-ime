/**
 * 「整份 /rime」檔案包的純格式／安全檢查。
 *
 * 這個模組刻意不碰 DOM、WASM 或 chrome API：options 頁用它驗證使用者選的
 * JSON，worker 也獨立做一次路徑檢查（worker 是 classic JS，不能 import 這裡）。
 * 兩邊的規則要一致：
 *
 *   { version: 1, exportedAt, files: [{ path, data(base64) }] }
 *
 * - path 一定是相對 /rime 的路徑，不得是絕對路徑、不得含 `..`／`.` 段。
 * - build/（部署產物）、sync/（Rime 同步副本）與下載方案的二進位不進檔案包。
 * - `*.userdb` 會留下：它也是 /rime 的使用者資料，但匯入只會覆寫同名檔案，
 *   不會刪掉任何沒列在包裡的詞典。
 * - 匯入時 `.lua` 預設套 lua-policy 剝除（匯入的是別人機器上的 /rime，等同
 *   網路來源）；被剝除的清單放在回傳結果的 strippedLua 供 UI 揭露。匯出
 *   仍會帶 `.lua`（自己的機器、自己決定），round-trip 只在匯入端收緊。
 */
import { applyLuaPolicy } from './lua-policy.ts';

export const RIME_BUNDLE_VERSION = 1;

/** 檔案數上限；正常 /rime 遠低於這個數字，主要防止惡意／壞掉的包。 */
export const RIME_BUNDLE_MAX_FILES = 4000;

/** 解碼後的總大小上限。base64 會膨脹約 1.37 倍，訊息通道也要留餘裕。 */
export const RIME_BUNDLE_MAX_TOTAL_BYTES = 32 * 1024 * 1024;

/** 單一檔案上限；超過這個大小的檔案請走「備份與還原」或進階頁。 */
export const RIME_BUNDLE_MAX_FILE_BYTES = 16 * 1024 * 1024;

/** 路徑長度上限（以 UTF-16 code unit 計，和 JS 字串一致）。 */
export const RIME_BUNDLE_MAX_PATH_LENGTH = 512;

/** 匯入前先擋掉明顯過大的 JSON，避免把幾百 MB 的檔案讀進記憶體。 */
export const RIME_BUNDLE_MAX_JSON_BYTES = 64 * 1024 * 1024;

export interface RimeBundleFile {
  path: string;
  data: string;
}

export interface RimeBundle {
  version: number;
  exportedAt: string;
  files: RimeBundleFile[];
}

export type RimeBundleErrorCode =
  | 'invalid-bundle'
  | 'unsupported-version'
  | 'invalid-files'
  | 'empty-bundle'
  | 'too-many-files'
  | 'invalid-file'
  | 'invalid-path'
  | 'excluded-path'
  | 'duplicate-path'
  | 'invalid-base64'
  | 'file-too-large'
  | 'bundle-too-large';

export interface RimeBundleIssue {
  code: RimeBundleErrorCode;
  /** 出問題的檔案路徑（若適用）。 */
  path?: string;
  /** 觸發上限的數字（檔案數或 bytes）。 */
  limit?: number;
  /** 路徑為什麼不合法；純英文，讓 UI 自己決定要不要顯示。 */
  reason?: string;
  /** 檔案包宣告的版本（若適用）。 */
  version?: number;
}

export type RimeBundlePathResult =
  | { ok: true; path: string }
  | { ok: false; reason: string };

export type RimeBundleValidationResult =
  | {
      ok: true;
      bundle: RimeBundle;
      files: RimeBundleFile[];
      totalBytes: number;
      /** 匯入時依 lua-policy 剝除的 `.lua` 路徑；空陣列表示沒有。 */
      strippedLua: string[];
    }
  | { ok: false; error: RimeBundleIssue };

export interface RimeBundleValidateOptions {
  maxFiles?: number;
  maxTotalBytes?: number;
  maxFileBytes?: number;
  /** 匯入是否保留 `.lua`；預設不保留（與自訂方案的 lua 政策一致）。 */
  keepLua?: boolean;
}

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
/** MEMFS 在瀏覽器內，但仍擋掉跨平台容易出問題的字元。 */
const FORBIDDEN_PATH_RE = /[<>:"|?*]/;

/**
 * 驗證單一路徑並回傳「相對 /rime」的正規化結果。
 *
 * 只做字串層級的正規化；不呼叫 path.resolve，因為瀏覽器 bundle 不該為了
 * 一個檔案包引入 Node 的 path。
 */
export function validateRimeBundlePath(raw: unknown): RimeBundlePathResult {
  if (typeof raw !== 'string') return { ok: false, reason: 'path must be a string' };
  const path = raw;
  if (!path) return { ok: false, reason: 'path is empty' };
  if (path !== path.trim()) return { ok: false, reason: 'path has leading or trailing whitespace' };
  if (path.length > RIME_BUNDLE_MAX_PATH_LENGTH) {
    return { ok: false, reason: `path is longer than ${RIME_BUNDLE_MAX_PATH_LENGTH} characters` };
  }
  if (path.includes('\\')) return { ok: false, reason: 'path must use "/" separators' };
  if (path.startsWith('/')) return { ok: false, reason: 'path must be relative to /rime' };
  if (/^[A-Za-z]:/.test(path)) return { ok: false, reason: 'absolute Windows path is not allowed' };
  if (CONTROL_RE.test(path)) return { ok: false, reason: 'path contains a control character' };
  if (FORBIDDEN_PATH_RE.test(path)) {
    return { ok: false, reason: 'path contains a character that is not allowed in a file name' };
  }
  const parts = path.split('/');
  for (const part of parts) {
    if (!part) return { ok: false, reason: 'path contains an empty segment' };
    if (part === '.' || part === '..') return { ok: false, reason: 'path contains a "." or ".." segment' };
  }
  return { ok: true, path };
}

/** 方便呼叫端只要路徑或 null（測試／worker 對照用）。 */
export function normalizeRimeBundlePath(raw: unknown): string | null {
  const result = validateRimeBundlePath(raw);
  return result.ok ? result.path : null;
}

/**
 * 檔案包不帶走的東西。
 *
 * - `build/`：librime 部署後可重建的 .bin／prism／reverse 等產物。
 * - `sync/`：Rime 的同步副本，不是設定來源。
 * - `*.bin`／`*.gram`／`*.ocd2`：下載方案或 OpenCC 的二進位；桌面版可重新
 *   產生，也不適合放在 base64 JSON 裡。
 *
 * `*.userdb` 不在排除清單：它是使用者資料，整份 /rime 應能帶走；匯入時
 * 只覆寫同名檔案，不會清掉包裡沒有的詞典。
 */
export function isRimeBundleExcludedPath(rawPath: string): boolean {
  const path = String(rawPath || '').replace(/^\/+/, '');
  if (!path) return false;
  const first = path.split('/')[0] ?? '';
  if (first === 'build' || first === 'sync') return true;
  if (path === '.DS_Store') return true;
  return /\.(?:bin|gram|ocd2)$/i.test(path);
}

/**
 * 依 base64 長度估算解碼後 bytes，不真的解碼。
 * 格式不合法（長度不是 4 的倍數、含空白、padding 不在尾端）回傳 null。
 */
export function estimateBase64Bytes(data: unknown): number | null {
  if (typeof data !== 'string') return null;
  if (data.length === 0) return 0;
  if (data.length % 4 !== 0) return null;
  if (!BASE64_RE.test(data)) return null;
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return (data.length / 4) * 3 - padding;
}

/** 把 worker 讀到的檔案組成檔案包；順序保持不變，方便測試與 diff。 */
export function buildRimeBundle(
  files: readonly RimeBundleFile[],
  exportedAt: string = new Date().toISOString(),
): RimeBundle {
  return {
    version: RIME_BUNDLE_VERSION,
    exportedAt,
    files: files.map((file) => ({ path: file.path, data: file.data })),
  };
}

/** 下載用 JSON；只做序列化，不驗證（worker 產生的包本来就該是合法的）。 */
export function serializeRimeBundle(bundle: RimeBundle): string {
  return JSON.stringify(bundle, null, 2);
}

/**
 * 驗證一個從 JSON 解析出來的物件。
 *
 * 所有錯誤都先驗證再回傳，呼叫端在看到 `ok: true` 之前不應該寫任何檔案。
 */
export function validateRimeBundle(
  input: unknown,
  options: RimeBundleValidateOptions = {},
): RimeBundleValidationResult {
  const maxFiles = options.maxFiles ?? RIME_BUNDLE_MAX_FILES;
  const maxTotalBytes = options.maxTotalBytes ?? RIME_BUNDLE_MAX_TOTAL_BYTES;
  const maxFileBytes = options.maxFileBytes ?? RIME_BUNDLE_MAX_FILE_BYTES;

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: { code: 'invalid-bundle' } };
  }
  const record = input as Record<string, unknown>;
  if (record.version !== RIME_BUNDLE_VERSION) {
    return {
      ok: false,
      error: {
        code: 'unsupported-version',
        version: typeof record.version === 'number' ? record.version : undefined,
      },
    };
  }
  if (!Array.isArray(record.files)) {
    return { ok: false, error: { code: 'invalid-files' } };
  }
  if (record.files.length === 0) {
    return { ok: false, error: { code: 'empty-bundle' } };
  }
  if (record.files.length > maxFiles) {
    return { ok: false, error: { code: 'too-many-files', limit: maxFiles } };
  }

  const seen = new Set<string>();
  const files: RimeBundleFile[] = [];
  let totalBytes = 0;

  for (const rawFile of record.files) {
    if (!rawFile || typeof rawFile !== 'object' || Array.isArray(rawFile)) {
      return { ok: false, error: { code: 'invalid-file' } };
    }
    const file = rawFile as Record<string, unknown>;
    const path = validateRimeBundlePath(file.path);
    if (!path.ok) {
      return {
        ok: false,
        error: {
          code: 'invalid-path',
          path: typeof file.path === 'string' ? file.path : undefined,
          reason: path.reason,
        },
      };
    }
    if (isRimeBundleExcludedPath(path.path)) {
      return { ok: false, error: { code: 'excluded-path', path: path.path } };
    }
    if (seen.has(path.path)) {
      return { ok: false, error: { code: 'duplicate-path', path: path.path } };
    }
    if (typeof file.data !== 'string') {
      return { ok: false, error: { code: 'invalid-file', path: path.path } };
    }
    const bytes = estimateBase64Bytes(file.data);
    if (bytes === null) {
      return { ok: false, error: { code: 'invalid-base64', path: path.path } };
    }
    if (bytes > maxFileBytes) {
      return {
        ok: false,
        error: { code: 'file-too-large', path: path.path, limit: maxFileBytes },
      };
    }
    totalBytes += bytes;
    if (totalBytes > maxTotalBytes) {
      return { ok: false, error: { code: 'bundle-too-large', limit: maxTotalBytes } };
    }
    seen.add(path.path);
    files.push({ path: path.path, data: file.data });
  }

  // Lua 政策：`.lua` 是程式碼不是資料，匯入預設剝除（呼叫端可用 keepLua
  // 明確 opt-in）。規則直接重用 applyLuaPolicy，與自訂方案走同一套。
  const lua = applyLuaPolicy(
    files.map((file) => ({ file: file.path, payload: file })),
    { keepLua: options.keepLua === true },
  );
  const keptFiles = lua.kept.map((entry) => entry.payload);
  if (keptFiles.length === 0) {
    return { ok: false, error: { code: 'empty-bundle' } };
  }
  const keptBytes = keptFiles.reduce((sum, file) => sum + (estimateBase64Bytes(file.data) ?? 0), 0);

  return {
    ok: true,
    bundle: {
      version: RIME_BUNDLE_VERSION,
      exportedAt: typeof record.exportedAt === 'string' ? record.exportedAt : '',
      files: keptFiles,
    },
    files: keptFiles,
    totalBytes: keptBytes,
    strippedLua: lua.strippedLua,
  };
}
