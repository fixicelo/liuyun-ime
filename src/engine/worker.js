/* eslint-disable no-undef */
/**
 * Classic Web Worker that owns one librime instance.
 *
 * Loaded by the offscreen document. All UI contexts talk to it through the
 * offscreen document; this file only understands JSON messages.
 *
 * Message in:  { id, cmd, args }
 * Message out: { type: 'result', id, result } | { type: 'error', id, error }
 */
'use strict';

const BASE = new URL('./', self.location.href).href;
const MANIFEST_URL = BASE + 'schema-manifest.json';
const RIME_USER = '/rime';
const RIME_SHARED = '/usr/share/rime-data';
const RIME_BUILD = RIME_SHARED + '/build';

const loadedSchemas = new Set();
const installedSchemas = new Map();
let manifest = null;
let initPromise = null;
let booted = false;
let sessionSchema = '';
let pageSize = 5;
/** Cache of `menu/alternative_select_keys` per schema, for candidate labels. */
const selectLabelsCache = new Map();
let deployWaiter = null;
const rimeLogs = [];

// Only user-writable Rime YAML files. Everything else lives in the read-only
// shared directory and is shipped with the extension.
const CONFIG_FILE_RE = /^(default|[a-z0-9_]+)\.custom\.yaml$/;

// api.cpp reports deployment progress through this Emscripten callback.
globalThis._deployStatus = (status, schemas) => {
  if (!deployWaiter) return;
  const waiter = deployWaiter;
  if (status === 'start') {
    // api.cpp 部署開始時會先回報一次 'start'。引擎層的訊息模型只有單一回覆
    // （callEngine 不帶進度頻道），部署只等待 success／failure，因此忽略。
    return;
  }
  deployWaiter = null;
  if (waiter.timer) clearTimeout(waiter.timer);
  if (status === 'success') {
    waiter.resolve({ status, schemas: parseSchemas(schemas) });
  } else {
    waiter.reject(new Error(`Rime deploy failed: ${status}`));
  }
};

function parseSchemas(raw) {
  if (!raw) return [];
  try {
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

self.onmessage = (event) => {
  const message = event.data || {};
  if (message.type === 'ping') {
    self.postMessage({ type: 'pong', id: message.id });
    return;
  }
  const { id, cmd, args } = message;
  if (id === undefined) return;
  handle(cmd, args).then(
    (result) => self.postMessage({ type: 'result', id, result }),
    (error) => self.postMessage({
      type: 'error',
      id,
      error: describeError(error),
    }),
  );
};

function describeError(error) {
  if (error instanceof Error) return error.stack || `${error.name}: ${error.message}`;
  if (error && typeof error === 'object') {
    try {
      return JSON.stringify(error, Object.getOwnPropertyNames(error));
    } catch {
      return Object.prototype.toString.call(error);
    }
  }
  return String(error);
}

async function handle(cmd, args = {}) {
  await boot();
  switch (cmd) {
    case 'status':
      return {
        ready: true,
        schema: sessionSchema,
        pageSize,
        schemas: schemaNames(),
      };
    case 'init':
      return { schema: sessionSchema, schemas: schemaNames() };
    case 'schemaList':
      return schemaList();
    case 'installPack':
      invalidateDeployCache();
      return installPack(args);
    case 'registerPack':
      return registerPack(args);
    case 'installCustomSource':
      invalidateDeployCache();
      return installCustomSource(args);
    case 'customSchemeConflicts':
      return customSchemeConflicts(args);
    case 'uninstallSchema':
      invalidateDeployCache();
      return uninstallCustomSource(args).catch(() => uninstallSchema(args));
    case 'setIME': {
      const schema = String(args.schema || '');
      if (!schemaInfo(schema)) throw new Error(`unknown schema: ${schema}`);
      if (sessionSchema === schema) return { schema };
      await ensureSchema(schema);
      Module.ccall('set_ime', 'null', ['string'], [schema]);
      sessionSchema = schema;
      return { schema };
    }
    case 'reload':
      if (!sessionSchema) throw new Error('no active schema');
      Module.ccall('set_ime', 'null', ['string'], [sessionSchema]);
      return { schema: sessionSchema };
    /**
     * config-only 套用：把已經合併好的 deployed schema 寫回 build/，需要時
     * 立刻重開 session。字形（OpenCC）只影響 schema 設定，用這條就不用
     * 重編字典；speller／dict 的變更仍然要走 deploy。
     */
    case 'applySchemaConfig': {
      const id = String(args.schemaId || '');
      if (!/^[a-z0-9_]+$/.test(id)) throw new Error(`invalid schema id: ${id}`);
      const content = String(args.content || '');
      if (!content.trim()) throw new Error('empty schema config');
      ensureDir(RIME_BUILD);
      const bytes = digestEncoder.encode(content);
      Module.FS.writeFile(`${RIME_BUILD}/${id}.schema.yaml`, bytes);
      // 同步寫進使用者 build/：它存在 IDBFS，worker 重啟後才不會退回舊字形；
      // 而且 deploy 過的使用者，librime 會優先讀這個目錄。
      ensureDir(`${RIME_USER}/build`);
      Module.FS.writeFile(`${RIME_USER}/build/${id}.schema.yaml`, bytes);
      await syncfs(false);
      selectLabelsCache.delete(id);
      let reloaded = false;
      if (sessionSchema === id) {
        Module.ccall('set_ime', 'null', ['string'], [id]);
        reloaded = true;
      }
      return { schema: id, reloaded };
    }
    case 'process':
      return processInput(String(args.input || ''));
    case 'selectCandidate': {
      const raw = Module.ccall('select_candidate_on_current_page', 'string', ['number'], [Number(args.index)]);
      if (!raw) return null;
      let result = null;
      try {
        result = JSON.parse(raw);
      } catch {
        // 引擎回覆不是合法 JSON 時視同無選字（與 changePage 的既有處理一致），
        // 不讓單一按鍵變成整個命令的錯誤回覆。
        return null;
      }
      result = settleConfirmedHead(result);
      if (result && result.state === 0) {
        scheduleUserSyncfs();
      }
      return result;
    }
    case 'changePage': {
      const text = Module.ccall('change_page', 'string', ['number'], [args.backward ? 1 : 0]);
      if (!text) return null;
      let result = null;
      try {
        result = JSON.parse(text);
      } catch {
        return null;
      }
      // 翻頁後仍然用同一個 schema 的選字鍵（注音 A–J），不要把候選標籤退回 1–5。
      const labels = selectLabelsFor(sessionSchema);
      if (labels && result) result.selectLabels = labels;
      return result;
    }
    case 'setOption':
      Module.ccall('set_option', 'null', ['string', 'number'], [String(args.option), args.value ? 1 : 0]);
      return { ok: true };
    // 一次套用多個選項：建立 session 時要補回使用者的中／英、標點、簡繁等
    // 設定，逐個送會多出 N 次跨 context 往返，第一個按鍵要等好幾輪。
    case 'setOptions': {
      const entries = Array.isArray(args.options) ? args.options : [];
      let count = 0;
      for (const entry of entries) {
        if (!entry || typeof entry.option !== 'string' || !entry.option) continue;
        Module.ccall('set_option', 'null', ['string', 'number'], [String(entry.option), entry.value ? 1 : 0]);
        count += 1;
      }
      return { ok: true, count };
    }
    case 'setPageSize':
      pageSize = Number(args.size) || 5;
      Module.ccall('set_page_size', 'null', ['number'], [pageSize]);
      return { pageSize };
    case 'configList':
      return listConfigs();
    case 'fsList':
      return listFs(args.path);
    case 'fsRead':
      return readFs(args.path);
    case 'fsWrite':
      return writeFs(args);
    case 'fsDelete':
      return deleteFs(args.path);
    case 'fsPersist':
      return persistFs(args.path);
    case 'debugLogs':
      return rimeLogs.slice(-120);
    case 'debugList': {
      const path = String(args.path || '');
      if (!/^\/(rime|usr)(\/|$)/.test(path)) throw new Error('path not allowed');
      return Module.FS.readdir(path).filter((name) => name !== '.' && name !== '..').map((name) => {
        const child = `${path}/${name}`;
        const stat = Module.FS.stat(child);
        return { name, dir: Module.FS.isDir(stat.mode), size: stat.size };
      });
    }
    case 'configRead': {
      const name = configName(args.name);
      const path = `${RIME_USER}/${name}`;
      const info = Module.FS.analyzePath(path);
      if (!info.exists) return { name, exists: false, content: '' };
      return {
        name,
        exists: true,
        content: Module.FS.readFile(path, { encoding: 'utf8' }),
      };
    }
    case 'schemaYaml': {
      const id = String(args.schemaId || '');
      if (!/^[a-z0-9_]+$/.test(id)) throw new Error('invalid schema id');
      const name = `${id}.schema.yaml`;
      // 使用者目錄的 build/ 是上次 deploy 的產物，優先於隨擴充功能附的版本；
      // 不先讀它，快速套用就會拿舊的 shared 版本當 base，把部署過的設定蓋掉。
      for (const path of [`${RIME_USER}/build/${name}`, `${RIME_BUILD}/${name}`, `${RIME_SHARED}/${name}`]) {
        const info = Module.FS.analyzePath(path);
        if (!info.exists) continue;
        return { name, content: Module.FS.readFile(path, { encoding: 'utf8' }) };
      }
      throw new Error(`找不到 ${name}`);
    }
    case 'configWrite': {
      const name = configName(args.name);
      ensureDir(RIME_USER);
      Module.FS.writeFile(`${RIME_USER}/${name}`, new TextEncoder().encode(String(args.content ?? '')));
      await syncfs(false);
      return { name, ok: true };
    }
    case 'userFileRead': {
      const name = userFileName(args.name);
      const path = `${RIME_USER}/${name}`;
      const info = Module.FS.analyzePath(path);
      if (!info.exists) return { name, exists: false, content: '' };
      return { name, exists: true, content: Module.FS.readFile(path, { encoding: 'utf8' }) };
    }
    case 'userFileWrite': {
      const name = userFileName(args.name);
      const target = `${RIME_USER}/${name}`;
      ensureDirRecursive(target.slice(0, target.lastIndexOf('/')));
      Module.FS.writeFile(target, new TextEncoder().encode(String(args.content ?? '')));
      await syncfs(false);
      // .lua 會被 librime-lua 真的執行。進階編輯器是知情的 power-user
      // 介面，維持放行但在回覆附警示欄位，讓 UI 有機會揭露（UI 尚未接線）。
      return {
        name,
        ok: true,
        luaWarning: /\.lua$/i.test(name)
          ? '此檔會由 librime-lua 在引擎內執行，請只保存信任來源的腳本'
          : undefined,
      };
    }
    case 'userDataExport':
      return exportUserData();
    case 'userDataImport':
      return importUserData(args.files);
    case 'userDataStats':
      return userDataStats();
    // 「整份 /rime」：和 userData* 不同，這裡帶走 /rime 下所有使用者檔案
    // （含原始 .cin／schema／dict／lua／json、opencc、registry 與 *.userdb），
    // 只排除可重建的 build/、sync/ 與下載方案二進位。
    case 'exportAllFiles':
      return exportAllFiles();
    case 'importAllFiles':
      return importAllFiles(args.files);
    case 'configDelete': {
      const name = configName(args.name);
      const path = `${RIME_USER}/${name}`;
      if (Module.FS.analyzePath(path).exists) Module.FS.unlink(path);
      await syncfs(false);
      return { name, ok: true };
    }
    case 'deploy':
      return deployConfig(args.files, Boolean(args.force));
    case 'logs':
      return { logs: rimeLogs.slice(-80) };
    case 'seedSources':
      return seedSources(args.names);
    case 'seedPrelude':
      return seedPrelude();
    case 'sync':
      await syncfs(false);
      return { ok: true };
    case 'clearUserDict': {
      // 只清使用者詞典（*.userdb），保留 custom_phrase.txt 與 custom YAML。
      const removed = [];
      const walk = (rel) => {
        const dir = rel ? `${RIME_USER}/${rel}` : RIME_USER;
        let entries = [];
        try {
          entries = Module.FS.readdir(dir);
        } catch {
          return;
        }
        for (const entry of entries) {
          if (entry === '.' || entry === '..') continue;
          const childRel = rel ? `${rel}/${entry}` : entry;
          const full = `${RIME_USER}/${childRel}`;
          let stat;
          try {
            stat = Module.FS.stat(full);
          } catch {
            continue;
          }
          if (Module.FS.isDir(stat.mode)) {
            if (entry.endsWith('.userdb')) {
              clearDir(full);
              removed.push(childRel);
            } else {
              walk(childRel);
            }
          }
        }
      };
      walk('');
      await syncfs(false);
      sessionSchema = '';
      return { removed };
    }
    case 'reset': {
      try {
        Module.ccall('reset', 'null', []);
      } catch {
        // Not deployed yet; clearing the user dir is still useful.
      }
      await clearDir(RIME_USER);
      await syncfs(false);
      sessionSchema = '';
      invalidateDeployCache();
      return { ok: true };
    }
    default:
      throw new Error(`unknown command: ${cmd}`);
  }
}

/**
 * 使用者目錄裡允許讀寫的純文字檔（相對於 /rime）。
 * custom_phrase.txt 由短語卡專用；*.custom.yaml 走 configWrite，
 * 其餘 schema/dict/txt/lua/json 可在進階頁直接編輯。
 */
function userFileName(raw) {
  const name = safeRelativePath(raw);
  if (name === 'custom_phrase.txt') return name;
  if (!isRawUserFile(name)) throw new Error(`user file not allowed: ${name}`);
  return name;
}

const USER_DATA_EXPORT_LIMIT = 40 * 1024 * 1024; // 40 MB：足夠帶走詞典，又不會讓訊息爆炸

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(text) {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** 只帶走「使用者資料」：custom YAML、短語、userdb；不含可重建的 build 產物。 */
function isUserDataPath(relative) {
  if (relative.includes('/../') || relative.startsWith('..')) return false;
  const base = relative.split('/').pop() ?? '';
  if (CONFIG_FILE_RE.test(base)) return true;
  if (base === 'custom_phrase.txt') return true;
  if (relative.includes('.userdb/')) return true;
  return false;
}

function walkUserData(dir, prefix, out) {
  if (!Module.FS.analyzePath(dir).exists) return;
  for (const entry of Module.FS.readdir(dir)) {
    if (entry === '.' || entry === '..') continue;
    const full = `${dir}/${entry}`;
    const relative = prefix ? `${prefix}/${entry}` : entry;
    let stat;
    try {
      stat = Module.FS.stat(full);
    } catch {
      // 匯出期間 librime 可能同時刪掉 userdb 的暫存檔；跳過消失的項目。
      continue;
    }
    if (Module.FS.isDir(stat.mode)) {
      walkUserData(full, relative, out);
      continue;
    }
    if (!isUserDataPath(relative)) continue;
    out.push({ path: relative, bytes: Module.FS.readFile(full) });
  }
}

function userDataStats() {
  const files = [];
  walkUserData(RIME_USER, '', files);
  return {
    count: files.length,
    size: files.reduce((sum, file) => sum + file.bytes.length, 0),
  };
}

function exportUserData() {
  const files = [];
  walkUserData(RIME_USER, '', files);
  const total = files.reduce((sum, file) => sum + file.bytes.length, 0);
  if (total > USER_DATA_EXPORT_LIMIT) {
    throw new Error(`使用者資料 ${(total / 1024 / 1024).toFixed(1)} MB 超過上限，請先清除詞典或使用進階頁備份`);
  }
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    count: files.length,
    files: files.map((file) => ({ path: file.path, data: bytesToBase64(file.bytes) })),
  };
}

async function importUserData(files) {
  if (!Array.isArray(files)) throw new Error('invalid user data');
  let written = 0;
  for (const file of files) {
    const relative = String(file?.path ?? '');
    if (!isUserDataPath(relative)) continue;
    const target = `${RIME_USER}/${relative}`;
    ensureDirRecursive(target.slice(0, target.lastIndexOf('/')));
    Module.FS.writeFile(target, base64ToBytes(String(file.data ?? '')));
    written += 1;
  }
  await syncfs(false);
  loadedSchemas.clear();
  sessionSchema = '';
  return { written };
}

/* ------------------------------------------------------------------ *
 * 整份 /rime 檔案包（exportAllFiles / importAllFiles）
 *
 * 格式：{ version: 1, exportedAt, files: [{ path, data(base64) }] }
 * path 一律相對於 /rime。與 userData* 的差別：
 * - userData* 只收 custom YAML、custom_phrase.txt、*.userdb；
 * - 這裡收 /rime 下所有使用者檔案，排除 build/、sync/ 與 *.bin 等二進位。
 * 匯入只寫檔、不刪檔，build/ 與 *.userdb 不會被「清掉」。
 * ------------------------------------------------------------------ */

const ALL_FILES_EXPORT_LIMIT = 32 * 1024 * 1024;
const ALL_FILES_IMPORT_LIMIT = 32 * 1024 * 1024;
const ALL_FILES_MAX_FILE_BYTES = 16 * 1024 * 1024;
const ALL_FILES_MAX_FILES = 4000;
const ALL_FILES_MAX_PATH_LENGTH = 512;
const ALL_FILES_SKIP_DIRS = new Set(['build', 'sync']);
const ALL_FILES_BINARY_RE = /\.(?:bin|gram|ocd2)$/i;
const ALL_FILES_BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** 和 src/lib/rime-bundle.ts 的 isRimeBundleExcludedPath 保持同一套規則。 */
function isBundleExcludedPath(relative) {
  const path = String(relative || '').replace(/^\/+/, '');
  if (!path) return false;
  const first = path.split('/')[0] || '';
  if (ALL_FILES_SKIP_DIRS.has(first)) return true;
  if (path === '.DS_Store') return true;
  return ALL_FILES_BINARY_RE.test(path);
}

/** 匯入路徑的安全檢查；和 options 端的純函式一致，worker 也自己再驗一次。 */
function bundleRelativePath(raw) {
  if (typeof raw !== 'string') throw new Error('invalid bundle path');
  const path = raw;
  if (!path) throw new Error('bundle path is empty');
  if (path !== path.trim()) throw new Error(`bundle path has surrounding whitespace: ${path}`);
  if (path.length > ALL_FILES_MAX_PATH_LENGTH) throw new Error(`bundle path too long: ${path}`);
  if (path.includes('\\')) throw new Error(`bundle path must use "/" separators: ${path}`);
  if (path.startsWith('/')) throw new Error(`bundle path must be relative to /rime: ${path}`);
  if (/^[A-Za-z]:/.test(path)) throw new Error(`bundle path must not be absolute: ${path}`);
  if (/[\u0000-\u001f\u007f]/.test(path)) throw new Error(`bundle path has a control character: ${path}`);
  if (/[<>:"|?*]/.test(path)) throw new Error(`bundle path has a forbidden character: ${path}`);
  for (const part of path.split('/')) {
    if (!part) throw new Error(`bundle path has an empty segment: ${path}`);
    if (part === '.' || part === '..') throw new Error(`bundle path has a "." or ".." segment: ${path}`);
  }
  if (isBundleExcludedPath(path)) throw new Error(`bundle path is excluded from /rime bundles: ${path}`);
  return path;
}

function bundleBase64ToBytes(text) {
  if (typeof text !== 'string') throw new Error('bundle file data must be base64');
  if (text.length === 0) return new Uint8Array(0);
  // 先用 base64 長度擋掉超大字串，避免對惡意資料配置巨大 buffer。
  if (text.length > Math.ceil(ALL_FILES_MAX_FILE_BYTES / 3) * 4) {
    throw new Error('bundle file too large');
  }
  if (text.length % 4 !== 0 || !ALL_FILES_BASE64_RE.test(text)) {
    throw new Error('bundle file data is not valid base64');
  }
  return base64ToBytes(text);
}

/** 收集 /rime 下的檔案中繼資料；不在這裡讀內容，先確認大小上限。 */
function walkAllFiles(dir, prefix, out) {
  if (!Module.FS.analyzePath(dir).exists) return;
  let names = [];
  try {
    names = Module.FS.readdir(dir).sort();
  } catch {
    return;
  }
  for (const name of names) {
    if (name === '.' || name === '..') continue;
    const full = `${dir}/${name}`;
    const relative = prefix ? `${prefix}/${name}` : name;
    if (!prefix && ALL_FILES_SKIP_DIRS.has(name)) continue;
    let stat;
    try {
      stat = Module.FS.stat(full);
    } catch {
      continue;
    }
    if (Module.FS.isDir(stat.mode)) {
      walkAllFiles(full, relative, out);
      continue;
    }
    if (isBundleExcludedPath(relative)) continue;
    if (out.length >= ALL_FILES_MAX_FILES) {
      throw new Error(`/rime 檔案數超過檔案包上限 ${ALL_FILES_MAX_FILES}`);
    }
    out.push({ path: relative, size: Number(stat.size || 0) });
  }
}

async function exportAllFiles() {
  // 先 flush 一次，讓剛 commit 的 *.userdb 內容也在 MEMFS 裡；syncfs 失敗
  // 不該讓整個匯出停擺（檔案本身還在 MEMFS，仍可讀）。
  try {
    await syncfs(false);
  } catch (error) {
    console.warn('[rime] sync before bundle export failed', error);
  }
  const entries = [];
  walkAllFiles(RIME_USER, '', entries);
  if (entries.length > ALL_FILES_MAX_FILES) {
    throw new Error(`/rime 有 ${entries.length} 個檔案，超過檔案包上限 ${ALL_FILES_MAX_FILES}`);
  }
  let totalBytes = 0;
  for (const entry of entries) {
    if (entry.size > ALL_FILES_MAX_FILE_BYTES) {
      throw new Error(`${entry.path} 有 ${(entry.size / 1024 / 1024).toFixed(1)} MB，超過單檔上限；請改用「備份與還原」或先清除詞典`);
    }
    totalBytes += entry.size;
    if (totalBytes > ALL_FILES_EXPORT_LIMIT) {
      throw new Error(`/rime 檔案超過 ${(ALL_FILES_EXPORT_LIMIT / 1024 / 1024).toFixed(0)} MB，請先清除詞典或使用「備份與還原」`);
    }
  }
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    count: entries.length,
    totalBytes,
    files: entries.map((entry) => ({
      path: entry.path,
      data: bytesToBase64(Module.FS.readFile(`${RIME_USER}/${entry.path}`)),
    })),
  };
}

async function importAllFiles(files) {
  if (!Array.isArray(files)) throw new Error('invalid rime bundle: files must be an array');
  if (files.length === 0) throw new Error('rime bundle has no files');
  if (files.length > ALL_FILES_MAX_FILES) {
    throw new Error(`rime bundle has too many files (max ${ALL_FILES_MAX_FILES})`);
  }
  // 先全部驗證再寫檔：任何一個路徑／base64 壞掉都不會留下半套匯入。
  const planned = [];
  const seen = new Set();
  let totalBytes = 0;
  for (const file of files) {
    const relative = bundleRelativePath(file && file.path);
    if (seen.has(relative)) throw new Error(`duplicate bundle path: ${relative}`);
    const bytes = bundleBase64ToBytes(file && file.data);
    if (bytes.length > ALL_FILES_MAX_FILE_BYTES) {
      throw new Error(`bundle file too large: ${relative}`);
    }
    totalBytes += bytes.length;
    if (totalBytes > ALL_FILES_IMPORT_LIMIT) {
      throw new Error(`rime bundle is larger than ${ALL_FILES_IMPORT_LIMIT} bytes`);
    }
    seen.add(relative);
    planned.push({ relative, bytes });
  }
  for (const { relative, bytes } of planned) {
    const target = `${RIME_USER}/${relative}`;
    ensureDirRecursive(target.slice(0, target.lastIndexOf('/')));
    Module.FS.writeFile(target, bytes);
  }
  await syncfs(false);
  loadedSchemas.clear();
  selectLabelsCache.clear();
  invalidateDeployCache();
  // 檔案包可能帶著 custom-scheme-registry.json 與自訂方案檔；不重讀 registry
  // 的話，這次 session 會看不到剛匯入的自訂方案，deploy 也不會把它列進去。
  try {
    restoreCustomSchemas();
  } catch (error) {
    console.warn('[rime] could not restore custom schemes after bundle import', error);
  }
  // 重新開一次 session，讓目前方案讀到剛寫入的設定；匯入的 schema YAML
  // 仍要 deploy 才會編譯，所以 UI 會在確認後自動部署一次。
  const previousSchema = sessionSchema;
  sessionSchema = '';
  if (previousSchema) {
    try {
      Module.ccall('set_ime', 'null', ['string'], [previousSchema]);
      sessionSchema = previousSchema;
    } catch (error) {
      console.warn('[rime] could not reload session after bundle import', error);
    }
  }
  return { written: planned.length, totalBytes };
}


function configName(value) {
  const name = String(value || '');
  if (!CONFIG_FILE_RE.test(name)) throw new Error(`invalid config file: ${name}`);
  return name;
}

function schemaNames() {
  return [...Object.keys(manifest.schemas), ...installedSchemas.keys()];
}

function schemaInfo(id) {
  return manifest.schemas[id] || installedSchemas.get(id) || null;
}

/**
 * 一個 pack 可以帶多個 `.schema.yaml`（例如朙月拼音系列同時有 luna_pinyin、
 * luna_pinyin_fluency、luna_quanpin）。manifest 只列 pack 層級，這裡把每個
 * schema 檔名也註冊成獨立方案，`setIME` 才切得過去。
 */
function registerSchemaAliases() {
  const aliases = {};
  for (const info of Object.values(manifest.schemas)) {
    for (const file of info.files ?? []) {
      if (!file.name.endsWith('.schema.yaml')) continue;
      const id = file.name.slice(0, -'.schema.yaml'.length);
      if (!manifest.schemas[id]) aliases[id] = info;
    }
  }
  manifest.schemas = { ...manifest.schemas, ...aliases };
}

function schemaList() {
  return [
    ...Object.entries(manifest.schemas).map(([id, info]) => ({
      id,
      name: info.name,
      builtin: true,
    })),
    ...[...installedSchemas.values()].map((info) => ({
      id: info.id,
      name: info.name,
      builtin: false,
    })),
  ];
}

/** Write a pack's files once and register every schema id it provides. */
async function installPack(args) {
  const packId = String(args.packId || '');
  if (!/^[a-z0-9-]+$/.test(packId)) throw new Error(`invalid pack id: ${packId}`);
  if (!Array.isArray(args.files) || args.files.length === 0) throw new Error('no pack files');
  const schemas = Array.isArray(args.schemas) ? args.schemas : [];
  if (schemas.length === 0) throw new Error('no pack schemas');
  const files = writeSchemaFiles(args.files);
  for (const entry of schemas) {
    const id = String(entry && entry.id || '');
    const name = String(entry && entry.name || id);
    if (!/^[a-z0-9_]+$/.test(id)) throw new Error(`invalid schema id: ${id}`);
    installedSchemas.set(id, { id, name, files, builtin: false, packId });
    loadedSchemas.add(id);
    Module.ccall('set_schema_name', 'null', ['string', 'string'], [id, name]);
  }
  return { packId, schemas: schemas.map((entry) => entry.id), files: files.map((file) => file.name) };
}

/**
 * Register an installed pack without loading its dictionaries.
 * The host calls this at boot so schema_list/deploy know about packed schemas;
 * binaries are written only when a schema is actually selected.
 */
async function registerPack(args) {
  const packId = String(args.packId || '');
  if (!/^[a-z0-9-]+$/.test(packId)) throw new Error(`invalid pack id: ${packId}`);
  if (!Array.isArray(args.files) || args.files.length === 0) throw new Error('no pack files');
  const schemas = Array.isArray(args.schemas) ? args.schemas : [];
  if (schemas.length === 0) throw new Error('no pack schemas');
  const files = args.files.map((file) => {
    const name = String(file || '');
    if (!/^[a-z0-9_.-]+$/i.test(name)) throw new Error(`invalid schema file: ${name}`);
    return { name };
  });
  for (const entry of schemas) {
    const id = String(entry && entry.id || '');
    const name = String(entry && entry.name || id);
    if (!/^[a-z0-9_]+$/.test(id)) throw new Error(`invalid schema id: ${id}`);
    if (loadedSchemas.has(id)) continue;
    installedSchemas.set(id, { id, name, files, builtin: false, packId, pending: true });
    Module.ccall('set_schema_name', 'null', ['string', 'string'], [id, name]);
  }
  return { packId, schemas: schemas.map((entry) => entry.id) };
}

const CUSTOM_REGISTRY_FILE = `${RIME_USER}/custom-scheme-registry.json`;
function readCustomRegistry() {
  try {
    const path = CUSTOM_REGISTRY_FILE;
    if (!Module.FS.analyzePath(path).exists) return [];
    const text = new TextDecoder().decode(Module.FS.readFile(path));
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    console.warn('[rime] custom scheme registry unreadable', error);
    return [];
  }
}

function writeCustomRegistry(entries) {
  ensureDir(RIME_USER);
  Module.FS.writeFile(CUSTOM_REGISTRY_FILE, new TextEncoder().encode(JSON.stringify(entries)));
}

function ensureDirRecursive(path) {
  const parts = path.split('/').filter(Boolean);
  let current = path.startsWith('/') ? '' : '.';
  for (const part of parts) {
    current += '/' + part;
    try {
      if (!Module.FS.analyzePath(current).exists) Module.FS.mkdir(current);
    } catch (error) {
      if (!String(error && error.message).toLowerCase().includes('already')) throw error;
    }
  }
}

function safeRelativePath(raw) {
  const name = String(raw || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (!name || name.includes('\0') || /^[a-zA-Z]:/.test(name)) {
    throw new Error(`invalid file path: ${raw}`);
  }
  // 只擋真正會跳出目標目錄的路徑；空格、中文等正常檔名原樣保留。
  if (name.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    throw new Error(`invalid file path: ${raw}`);
  }
  return name;
}

/**
 * 自訂方案安裝預檢：路徑與重複項全部通過才回傳寫入計畫（絕不部分寫入）。
 *
 * 匯入的檔案要原樣保留；與既有檔案（/rime 或共享目錄）同名的情況由 UI 在
 * 呼叫前先跳出「現有內容／新內容」對照讓使用者確認，這裡就照計畫覆蓋。
 */
function planCustomInstall(groups) {
  const planned = [];
  const seenPaths = new Set();
  for (const group of groups) {
    const files = Array.isArray(group && group.files) ? group.files : [];
    const schemas = Array.isArray(group && group.schemas) ? group.schemas : [];
    if (files.length === 0) continue;
    if (schemas.length === 0) throw new Error('no schema id in custom group');
    const ids = [];
    for (const entry of schemas) {
      const id = String(entry && entry.id || '');
      const name = String(entry && entry.name || id);
      if (!/^[a-z0-9_]+$/.test(id)) throw new Error(`invalid schema id: ${id}`);
      if (manifest.schemas[id]) throw new Error(`自訂方案 id 與內建方案衝突：${id}`);
      // 同 id 的既有方案（套件或自訂）允許被新檔案取代；覆蓋已由使用者確認。
      ids.push({ id, name });
    }
    const plannedFiles = [];
    const mirror = [];
    for (const file of files) {
      const relative = safeRelativePath(file && file.name);
      const raw = file && file.data;
      if (!(raw instanceof ArrayBuffer)) throw new Error(`missing data for ${relative}`);
      if (seenPaths.has(relative)) throw new Error(`duplicate file in custom source: ${relative}`);
      seenPaths.add(relative);
      const bytes = new Uint8Array(raw);
      plannedFiles.push({ relative, bytes });
      // 方案自己的 <id>.schema.yaml 與 opencc/ 檔要鏡射到共享目錄（librime
      // 讀的是共享目錄）；同名既有檔照樣覆蓋（使用者已確認）。
      if (relative.endsWith('.schema.yaml') && ids.some(({ id }) => relative === `${id}.schema.yaml`)) {
        mirror.push({ relative, bytes });
        continue;
      }
      if (relative.startsWith('opencc/')) {
        mirror.push({ relative, bytes });
      }
    }
    planned.push({ ids, files: plannedFiles, mirror });
  }
  if (planned.length === 0) throw new Error('no schema id in custom group');
  return planned;
}

const CONFLICT_PREVIEW_CHARS = 2400;

/** 一個既有檔案的預覽（前 2400 字，或標明是二進位／已截斷）。 */
function conflictPreview(path) {
  const info = Module.FS.analyzePath(path);
  const bytes = Module.FS.readFile(path);
  const size = bytes.length;
  const head = bytes.subarray(0, 16000);
  let binary = false;
  for (let i = 0; i < head.length; i += 1) {
    if (head[i] === 0) {
      binary = true;
      break;
    }
  }
  if (binary) return { path, size, binary: true, truncated: false };
  let text = new TextDecoder().decode(head);
  const truncated = size > head.length || text.length > CONFLICT_PREVIEW_CHARS;
  text = text.slice(0, CONFLICT_PREVIEW_CHARS);
  return { path, size, binary: false, text, truncated };
}

/**
 * 匯入前檢查：這批檔案會不會蓋掉 /rime 或共享目錄裡已有的同路徑檔案。
 * 回傳每個衝突檔的既有內容預覽（供 UI 與新內容並排顯示）。
 */
function customSchemeConflicts(args) {
  const names = Array.isArray(args && args.names) ? args.names : [];
  const conflicts = [];
  for (const raw of names) {
    let relative;
    try {
      relative = safeRelativePath(raw);
    } catch {
      continue;
    }
    const existing = [];
    for (const [dir, source] of [[RIME_USER, 'user'], [RIME_SHARED, 'shared']]) {
      const path = `${dir}/${relative}`;
      const info = Module.FS.analyzePath(path);
      if (!info.exists || !info.object || Module.FS.isDir(info.object.mode)) continue;
      try {
        existing.push({ source, ...conflictPreview(path) });
      } catch (error) {
        console.warn('[rime] could not preview conflict', path, error);
      }
    }
    if (existing.length > 0) conflicts.push({ name: relative, existing });
  }
  return { conflicts };
}

/** Install a scheme from source through micro-plum (custom/Plum recipes). */
async function installCustomSource(args) {
  const groups = Array.isArray(args.groups) ? args.groups : [];
  if (groups.length === 0) throw new Error('no source files');
  ensureDir(RIME_USER);
  ensureDir(RIME_SHARED);
  // 先完整預檢（保留檔名／內建 id／opencc 碰撞／重複路徑），違規整包
  // 拒絕，絕不部分寫入。
  const planned = planCustomInstall(groups);
  const entries = readCustomRegistry();
  const installed = [];
  for (const group of planned) {
    const stored = [];
    for (const file of group.files) {
      const target = `${RIME_USER}/${file.relative}`;
      ensureDirRecursive(target.slice(0, target.lastIndexOf('/')));
      Module.FS.writeFile(target, file.bytes);
      stored.push(file.relative);
    }
    for (const file of group.mirror) {
      const sharedTarget = `${RIME_SHARED}/${file.relative}`;
      ensureDirRecursive(sharedTarget.slice(0, sharedTarget.lastIndexOf('/')));
      Module.FS.writeFile(sharedTarget, file.bytes);
    }
    for (const { id, name } of group.ids) {
      installedSchemas.set(id, { id, name, files: [], builtin: false, custom: true });
      loadedSchemas.add(id);
      Module.ccall('set_schema_name', 'null', ['string', 'string'], [id, name]);
      const existing = entries.findIndex((item) => item && item.id === id);
      const record = { id, name, files: stored, installedAt: Date.now() };
      if (existing >= 0) entries[existing] = record;
      else entries.push(record);
      installed.push({ id, name });
    }
  }
  if (installed.length === 0) throw new Error('no schema id in custom group');
  await syncfs(false);
  writeCustomRegistry(entries);
  await syncfs(false);
  const deployed = await deployConfig();
  return { schemas: installed, status: deployed && deployed.status, files: installed.length };
}

async function uninstallCustomSource(args) {
  const id = String(args.id || '');
  const entries = readCustomRegistry();
  const record = entries.find((item) => item && item.id === id);
  if (!record) throw new Error(`custom schema is not installed: ${id}`);
  // The card can create <id>.custom.yaml and the source <id>.cin after import;
  // they may not be in the registry yet, so always clean them up too.
  const files = new Set([...(record.files || []), `${id}.custom.yaml`, `${id}.cin`]);
  for (const relative of files) {
    const path = `${RIME_USER}/${relative}`;
    try {
      if (Module.FS.analyzePath(path).exists) Module.FS.unlink(path);
    } catch (error) {
      console.warn('[rime] could not remove custom file', path, error);
    }
  }
  // 共享目錄只移除這個方案自己的 schema；匯入時覆蓋過的 prelude／opencc 等
  // 共享檔不動（下一次 deploy 的 seedPrelude 會把內建內容重新寫回去）。
  const sharedSchema = `${RIME_SHARED}/${id}.schema.yaml`;
  try {
    if (Module.FS.analyzePath(sharedSchema).exists) Module.FS.unlink(sharedSchema);
  } catch (error) {
    console.warn('[rime] could not remove custom schema', sharedSchema, error);
  }
  installedSchemas.delete(id);
  loadedSchemas.delete(id);
  writeCustomRegistry(entries.filter((item) => item && item.id !== id));
  await syncfs(false);
  return { id };
}

/** Re-register schemas compiled from custom sources after a reload. */
function restoreCustomSchemas() {
  const entries = readCustomRegistry();
  ensureDir(RIME_SHARED);
  for (const record of entries) {
    if (!record || !/^[a-z0-9_]+$/.test(String(record.id || ''))) continue;
    const id = String(record.id);
    const name = String(record.name || id);
    installedSchemas.set(id, { id, name, files: [], builtin: false, custom: true });
    loadedSchemas.add(id);
    Module.ccall('set_schema_name', 'null', ['string', 'string'], [id, name]);
    // The shared data directory is a fresh MEMFS on every load: mirror the
    // persisted schema YAML (and opencc configs) back so redeploys keep working.
    for (const relative of record.files || []) {
      if (!relative.endsWith('.schema.yaml') && !String(relative).startsWith('opencc/')) continue;
      const source = `${RIME_USER}/${relative}`;
      const target = `${RIME_SHARED}/${relative}`;
      try {
        if (!Module.FS.analyzePath(source).exists) continue;
        ensureDirRecursive(target.slice(0, target.lastIndexOf('/')));
        Module.FS.writeFile(target, Module.FS.readFile(source));
      } catch (error) {
        console.warn('[rime] could not mirror custom file', relative, error);
      }
    }
  }
  return entries.length;
}

function writeSchemaFiles(input) {
  ensureDir(RIME_BUILD);
  ensureDir(RIME_SHARED);
  const files = [];
  for (const file of input) {
    const fileName = String((file && file.name) || '');
    if (!/^[a-z0-9_.-]+$/i.test(fileName)) throw new Error(`invalid schema file: ${fileName}`);
    const raw = file && file.data;
    if (!(raw instanceof ArrayBuffer)) throw new Error(`missing data for ${fileName}`);
    const bytes = new Uint8Array(raw);
    Module.FS.writeFile(`${RIME_BUILD}/${fileName}`, bytes);
    // 方案來源檔（.dict.yaml、symbols_*.yaml 等）要留在 librime 會掃的
    // shared 目錄，部署時才會被編譯並載入。
    if (fileName.endsWith('.yaml')) {
      Module.FS.writeFile(`${RIME_SHARED}/${fileName}`, bytes);
    }
    files.push({ name: fileName, data: bytes.slice().buffer });
  }
  return files;
}

async function uninstallSchema(args) {
  const id = String(args.id || '');
  const info = installedSchemas.get(id);
  if (!info) throw new Error(`schema is not installed: ${id}`);
  for (const file of info.files) {
    for (const base of [RIME_BUILD, RIME_SHARED]) {
      const path = `${base}/${file.name}`;
      try {
        if (Module.FS.analyzePath(path).exists) Module.FS.unlink(path);
      } catch {
        // Best effort: a stale file is harmless.
      }
    }
  }
  installedSchemas.delete(id);
  loadedSchemas.delete(id);
  if (sessionSchema === id) sessionSchema = '';
  return { id, ok: true };
}

const RAW_TEXT_FILE_RE = /\.(?:yaml|yml|txt|lua|json|cin)$/i;
const RAW_SKIP_DIRS = new Set(['build', 'userdb', 'node_modules']);

/** Files under /rime that are useful to edit by hand (not generated bins). */
function isRawUserFile(name) {
  if (!RAW_TEXT_FILE_RE.test(name)) return false;
  if (name.endsWith('.custom.yaml') || name === 'custom_phrase.txt') return false;
  if (BUNDLED_SOURCES.includes(name)) return false;
  if (name.split('/').some((part) => part === 'build' || part.endsWith('.userdb'))) return false;
  return true;
}

function listRawUserFiles() {
  const out = [];
  if (!Module.FS.analyzePath(RIME_USER).exists) return out;
  const walk = (dir, prefix, depth) => {
    if (depth > 3) return;
    for (const entry of Module.FS.readdir(dir)) {
      if (entry === '.' || entry === '..') continue;
      const full = `${dir}/${entry}`;
      const rel = prefix ? `${prefix}/${entry}` : entry;
      let stat;
      try {
        stat = Module.FS.stat(full);
      } catch {
        continue;
      }
      if (Module.FS.isDir(stat.mode)) {
        if (!RAW_SKIP_DIRS.has(entry)) walk(full, rel, depth + 1);
      } else if (isRawUserFile(rel)) {
        out.push({ name: rel, exists: true, size: stat.size, raw: true });
      }
    }
  };
  walk(RIME_USER, '', 0);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function listConfigs() {
  const names = new Set(['default.custom.yaml']);
  for (const id of schemaNames()) names.add(`${id}.custom.yaml`);
  if (Module.FS.analyzePath(RIME_USER).exists) {
    for (const entry of Module.FS.readdir(RIME_USER)) {
      if (CONFIG_FILE_RE.test(entry)) names.add(entry);
    }
  }
  const files = [...names].map((name) => {
    const path = `${RIME_USER}/${name}`;
    const info = Module.FS.analyzePath(path);
    return {
      name,
      exists: info.exists,
      size: info.exists && info.object ? Number(info.object.contents?.length || 0) : 0,
    };
  });
  return [...files, ...listRawUserFiles()];
}


const FS_ALLOWED_RE = /^\/(?:rime|usr\/share\/(?:rime-data|opencc))(?:\/|$)/;
const FS_TEXT_RE = /\.(?:yaml|yml|txt|lua|json|cin|log|md|toml|ini|conf)$/i;
const FS_READ_TEXT_LIMIT = 2 * 1024 * 1024;
const FS_READ_BINARY_LIMIT = 8 * 1024 * 1024;
const FS_MAX_ENTRIES = 5000;

/** Validate a path under /rime or the read-only shared data dirs. */
function fsPath(raw) {
  const path = String(raw || '').replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '');
  if (!path || path.includes('..') || path.includes('\0')) throw new Error(`invalid fs path: ${raw}`);
  if (!FS_ALLOWED_RE.test(path)) throw new Error(`fs path not allowed: ${raw}`);
  return path;
}

function isFsText(path) {
  return FS_TEXT_RE.test(path);
}

/** Flat list; the UI turns it into a tree. */
function listFs(rawPath) {
  const root = fsPath(rawPath);
  const info = Module.FS.analyzePath(root);
  if (!info.exists) return [];
  const out = [];
  const walk = (dir, depth) => {
    if (depth > 8 || out.length >= FS_MAX_ENTRIES) return;
    let names;
    try {
      names = Module.FS.readdir(dir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name === '.' || name === '..') continue;
      const path = `${dir}/${name}`;
      let stat;
      try {
        stat = Module.FS.stat(path);
      } catch {
        continue;
      }
      const dirEntry = Module.FS.isDir(stat.mode);
      out.push({
        path,
        name,
        dir: dirEntry,
        size: dirEntry ? 0 : stat.size,
        writable: path.startsWith(`${RIME_USER}/`),
        text: dirEntry ? false : isFsText(path),
      });
      if (dirEntry) walk(path, depth + 1);
      if (out.length >= FS_MAX_ENTRIES) return;
    }
  };
  walk(root, 0);
  return out;
}

function readFs(rawPath) {
  const path = fsPath(rawPath);
  const info = Module.FS.analyzePath(path);
  if (!info.exists) throw new Error(`file not found: ${path}`);
  if (Module.FS.isDir(info.object.mode)) throw new Error(`is a directory: ${path}`);
  const size = Number(info.object.contents?.length || 0);
  const binary = !isFsText(path);
  if (!binary && size <= FS_READ_TEXT_LIMIT) {
    return { path, size, binary: false, text: Module.FS.readFile(path, { encoding: 'utf8' }) };
  }
  if (size > FS_READ_BINARY_LIMIT) {
    return { path, size, binary, tooLarge: true };
  }
  return { path, size, binary, base64: bytesToBase64(Module.FS.readFile(path)) };
}

async function writeFs(args) {
  const path = fsPath(args.path);
  const info = Module.FS.analyzePath(path);
  if (info.exists && Module.FS.isDir(info.object.mode)) throw new Error(`is a directory: ${path}`);
  const bytes = typeof args.base64 === 'string'
    ? base64ToBytes(args.base64)
    : new TextEncoder().encode(String(args.text ?? ''));
  const slash = path.lastIndexOf('/');
  if (slash <= 0) throw new Error(`invalid file path: ${path}`);
  ensureDirRecursive(path.slice(0, slash));
  Module.FS.writeFile(path, bytes);
  if (path.startsWith(RIME_USER)) await syncfs(false);
  return { path, size: bytes.length };
}

/** Delete a file under /rime (used by「還原」on a shared-file override). */
async function deleteFs(rawPath) {
  const path = fsPath(rawPath);
  if (!path.startsWith(`${RIME_USER}/`)) throw new Error('只能刪除 /rime 裡的檔案');
  const info = Module.FS.analyzePath(path);
  if (!info.exists) return { path, removed: false };
  if (Module.FS.isDir(info.object.mode)) throw new Error('不能刪除目錄');
  Module.FS.unlink(path);
  await syncfs(false);
  return { path, removed: true };
}

/** Copy a shared file into /rime so it survives reload. */
async function persistFs(rawPath) {
  const source = fsPath(rawPath);
  if (!source.startsWith('/usr/share/')) throw new Error('只有共享資料可以複製到 /rime');
  let relative;
  if (source.startsWith('/usr/share/rime-data/build/')) {
    relative = source.slice('/usr/share/rime-data/build/'.length);
  } else if (source.startsWith('/usr/share/rime-data/')) {
    relative = source.slice('/usr/share/rime-data/'.length);
  } else if (source.startsWith('/usr/share/opencc/')) {
    relative = `opencc/${source.slice('/usr/share/opencc/'.length)}`;
  } else {
    throw new Error('不支援這個共享目錄');
  }
  if (!relative) throw new Error('不能複製目錄');
  const info = Module.FS.analyzePath(source);
  if (!info.exists) throw new Error(`file not found: ${source}`);
  if (Module.FS.isDir(info.object.mode)) throw new Error('不能複製目錄');
  const dest = `${RIME_USER}/${relative}`;
  const bytes = Module.FS.readFile(source);
  ensureDirRecursive(dest.slice(0, dest.lastIndexOf('/')));
  Module.FS.writeFile(dest, bytes);
  await syncfs(false);
  return { path: dest, size: bytes.length };
}

async function seedPrelude() {
  const names = ['default.yaml', 'key_bindings.yaml', 'punctuation.yaml', 'symbols.yaml', 'pinyin.yaml', 'essay.txt'];
  ensureDir(RIME_SHARED);
  ensureDir(RIME_USER);
  // 使用者匯入（或改過）的 /rime/<name> 優先於內建 prelude：有就用它，沒有
  // 才 fetch 內建檔案。不然自訂方案裡的 default.yaml、symbols.yaml 等即使
  // 匯入成功也會在每次部署時被這裡蓋回內建內容。
  for (const name of names) {
    const userPath = `${RIME_USER}/${name}`;
    let bytes;
    if (Module.FS.analyzePath(userPath).exists) {
      bytes = Module.FS.readFile(userPath);
    } else {
      const response = await fetch(`${BASE}prelude/${name}`);
      if (!response.ok) throw new Error(`prelude: HTTP ${response.status} ${name}`);
      bytes = new Uint8Array(await response.arrayBuffer());
      // pinyin.yaml 是 __patch 的 config 來源；有些 librime 版本只從使用者
      // 目錄載入 config，因此也放一份到 /rime。
      if (name === 'pinyin.yaml') Module.FS.writeFile(userPath, bytes);
    }
    Module.FS.writeFile(`${RIME_SHARED}/${name}`, bytes);
  }

  // The upstream default.yaml lists every Rime schema (bopomofo, cangjie5,
  // quick5, terra_pinyin, stroke, ...). We only ship the schemas in the
  // manifest plus whatever the user installed, so rewrite schema_list to
  // match. Otherwise librime's maintenance loops over missing schemas and
  // fails the deploy.
  const list = schemaNames()
    .filter((id) => schemaInfo(id))
    .map((id) => `  - schema: ${id}`)
    .join('\n');
  let text = new TextDecoder().decode(Module.FS.readFile(`${RIME_SHARED}/default.yaml`));
  // 匯入的 default.yaml 可能和官方不同：schema_list 底下可能夾著註解行、
  // 空行（霧凇拼音就是如此），所以逐行找；把這一段（到下一個頂層 key 為止）
  // 換成目前實際存在的方案。不能用只認連續「- 項目」的正則，否則會誤判
  // 「schema_list not found」而使匯入部署失敗。
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^schema_list:[ \t]*(?:#.*)?$/.test(line));
  if (start < 0) {
    // 使用者的 default.yaml 只寫了其他設定、沒有 schema_list：在檔尾補一段，
    // 不要因為缺這個 key 就讓整個部署失敗。
    text = `${text.endsWith('\n') || text === '' ? text : `${text}\n`}schema_list:\n${list}\n`;
  } else {
    let end = start + 1;
    while (end < lines.length && (/^[ \t]/.test(lines[end]) || lines[end].trim() === '')) end += 1;
    let stop = end;
    while (stop > start + 1 && lines[stop - 1].trim() === '') stop -= 1;
    lines.splice(start, stop - start, 'schema_list:', ...list.split('\n'));
    text = lines.join('\n');
  }
  Module.FS.writeFile(`${RIME_SHARED}/default.yaml`, new TextEncoder().encode(text));
  // librime 實際讀的是 /rime/default.yaml（使用者目錄）那份。使用者自己帶的
  // default.yaml 有 schema_list 就照它的清單（原樣不改，霧凇拼音就是這樣）；
  // 只有原本就缺 schema_list、我們在檔尾補了一段時，才把補好的內容寫回去，
  // 否則部署會失敗。
  if (start < 0 && Module.FS.analyzePath(`${RIME_USER}/default.yaml`).exists) {
    Module.FS.writeFile(`${RIME_USER}/default.yaml`, new TextEncoder().encode(text));
  }
  return { names, schemas: schemaNames() };
}

const BUNDLED_SOURCES = ['luna_pinyin.dict.yaml', 'terra_pinyin.dict.yaml', 'quick5.dict.yaml', 'quick5.supplement.dict.yaml', 'cangjie5.dict.yaml', 'cangjie5.base.dict.yaml', 'stroke.dict.yaml'];

// 內建來源檔對應哪個方案：cangjie5.base.dict.yaml → cangjie5。
function sourceOwner(name) {
  return name.replace(/\.dict\.yaml$/, '').split('.')[0];
}

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// 只清掉與內建來源內容完全相同的殘留檔；使用者改過或自行上傳的同名檔案要保留。
async function removeStaleBundledSource(name, path) {
  if (!Module.FS.analyzePath(path).exists) return 'absent';
  const response = await fetch(`${BASE}source/${name}`);
  if (!response.ok) return 'unknown';
  const bundled = new Uint8Array(await response.arrayBuffer());
  if (!bytesEqual(Module.FS.readFile(path), bundled)) return 'modified';
  Module.FS.unlink(path);
  return 'removed';
}

async function seedSources(names) {
  const list = Array.isArray(names) ? names : BUNDLED_SOURCES;
  ensureDir(RIME_USER);
  const skipped = [];
  for (const name of list) {
    const owner = sourceOwner(name);
    const installed = installedSchemas.get(owner);
    const builtinPack = !installed && Boolean(manifest.schemas[owner]);
    // 下載 pack 只帶預編譯 .bin，沒有完整字典來源。若把內建的部分來源（例如
    // cangjie5.dict.yaml 匯入 cangjie5.stem）塞進 /rime，librime 部署時會試著
    // 重編而失敗；清掉殘留、改用 pack 的 .table.bin。
    // 內建 pack 也一樣：terra／quick／cangjie 已有預編譯 table，若照舊把
    // source/ 的原始 dict 種進 /rime，Rime 會優先重編，cangjie5 甚至會缺
    // cangjie5.stem 而部署失敗。朙月原始 dict 仍要保留，供語句流／全拼等
    // 沒有預編譯 table 的變體與 prism 使用。
    const skipBuiltinSource = builtinPack && owner !== 'luna_pinyin';
    if ((installed && installed.packId) || skipBuiltinSource) {
      const state = await removeStaleBundledSource(name, `${RIME_USER}/${name}`);
      skipped.push(state === 'modified' ? `${name} (kept user file)` : name);
      continue;
    }
    const response = await fetch(`${BASE}source/${name}`);
    if (!response.ok) throw new Error(`source dict: HTTP ${response.status} ${name}`);
    Module.FS.writeFile(`${RIME_USER}/${name}`, new Uint8Array(await response.arrayBuffer()));
  }
  await syncfs(false);
  return { names: list, skipped };
}

async function copySchemaYamls() {
  for (const id of schemaNames()) {
    const info = schemaInfo(id);
    if (!info) continue;
    if (installedSchemas.has(id)) {
      for (const file of info.files) {
        if (file.name.endsWith('.yaml') && file.data) {
          Module.FS.writeFile(`${RIME_SHARED}/${file.name}`, new Uint8Array(file.data));
        }
      }
      continue;
    }
    for (const file of info.files) {
      if (!file.name.endsWith('.schema.yaml')) continue;
      const response = await fetch(`${BASE}ime/${file.target}/${file.name}`);
      if (!response.ok) continue;
      Module.FS.writeFile(`${RIME_SHARED}/${file.name}`, new Uint8Array(await response.arrayBuffer()));
    }
  }
}

/**
 * Raw schema/OpenCC edits live in /rime; librime reads the flattened shared
 * copy, so mirror them before every deploy. Otherwise editing a generated
 * .cin schema in Advanced would silently do nothing.
 */
function mirrorUserSources() {
  if (!Module.FS.analyzePath(RIME_USER).exists) return;
  ensureDir(RIME_SHARED);
  for (const name of Module.FS.readdir(RIME_USER)) {
    if (!name.endsWith('.schema.yaml')) continue;
    const source = `${RIME_USER}/${name}`;
    try {
      Module.FS.writeFile(`${RIME_SHARED}/${name}`, Module.FS.readFile(source));
    } catch (error) {
      console.warn('[rime] could not mirror schema', name, error);
    }
  }
  const opencc = `${RIME_USER}/opencc`;
  if (!Module.FS.analyzePath(opencc).exists) return;
  const copyDir = (from, rel) => {
    for (const entry of Module.FS.readdir(from)) {
      if (entry === '.' || entry === '..') continue;
      const full = `${from}/${entry}`;
      const targetRel = `${rel}/${entry}`;
      const stat = Module.FS.stat(full);
      if (Module.FS.isDir(stat.mode)) {
        copyDir(full, targetRel);
      } else {
        ensureDirRecursive(`${RIME_SHARED}/${rel}`);
        Module.FS.writeFile(`${RIME_SHARED}/${targetRel}`, Module.FS.readFile(full));
      }
    }
  };
  copyDir(opencc, 'opencc');
}

/**
 * 上一次成功 deploy 的輸入指紋與結果。
 *
 * 只存在這個 worker 的記憶體：build/ 在 MEMFS，worker 一換就要重新部署，
 * 把指紋寫進 IDBFS 反而會在重啟後誤判「已經部署過」。同一條 worker 內，
 * 重複按套用（輸入完全沒變）可以直接回上一次的結果，省下 7–13 秒。
 */
let lastDeployDigest = '';
let lastDeployResult = null;
const digestEncoder = new TextEncoder();

function invalidateDeployCache() {
  lastDeployDigest = '';
  lastDeployResult = null;
}

/** FNV-1a；只用來比對輸入有沒有變，不需要密碼學強度。 */
function hashBytes(hash, bytes) {
  for (let i = 0; i < bytes.length; i += 1) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash;
}

function hashText(hash, text) {
  return hashBytes(hash, digestEncoder.encode(text));
}

function hashUserTree(hash, dir) {
  let names = [];
  try {
    names = Module.FS.readdir(dir).sort();
  } catch {
    return hash;
  }
  for (const name of names) {
    if (name === '.' || name === '..') continue;
    // librime 部署時自己產生的中繼資料，不是 deploy 的輸入。
    if (dir === RIME_USER && (name === 'installation.yaml' || name === 'user.yaml')) continue;
    const path = `${dir}/${name}`;
    let stat;
    try {
      stat = Module.FS.stat(path);
    } catch {
      continue;
    }
    if (Module.FS.isDir(stat.mode)) {
      // 使用者詞典與部署產物不是 deploy 的輸入；其他目錄（opencc、自訂方案）要算。
      if (name.endsWith('.userdb') || name === 'build' || name === 'sync') continue;
      hash = hashUserTree(hash, path);
      continue;
    }
    hash = hashText(hash, `${path}\0`);
    try {
      hash = hashBytes(hash, Module.FS.readFile(path));
    } catch {
      hash = hashText(hash, '?');
    }
  }
  return hash;
}

/**
 * 影響 deploy 結果的輸入：引擎版本、方案註冊狀態、/rime 裡的非詞典檔案。
 * 種子檔（source/prelude）每次都會用相同內容覆寫，所以一定要用內容而不是 mtime。
 */
function deployDigest() {
  let hash = 2166136261;
  hash = hashText(hash, String((manifest && manifest.engine && manifest.engine.version) || ''));
  for (const id of schemaNames().sort()) {
    const info = schemaInfo(id);
    hash = hashText(hash, `${id}\0${(info && info.packId) || 'builtin'}\0`);
  }
  for (const [id, info] of [...installedSchemas.entries()].sort()) {
    hash = hashText(
      hash,
      `${id}\0${info.packId || ''}\0${info.pending ? 1 : 0}\0${(info.files || []).join(',')}\0`,
    );
  }
  hash = hashUserTree(hash, RIME_USER);
  return hash.toString(16);
}

async function deployConfig(files, force = false) {
  // 部署前強制落盤一次——debounce 中的使用者詞典寫入若拖到部署中途才
  // 寫回，會和部署的批次寫入交錯。
  if (userSyncTimer) {
    clearTimeout(userSyncTimer);
    userSyncTimer = null;
  }
  await flushUserSyncfs();
  await seedSources();
  await seedPrelude();
  await copySchemaYamls();
  mirrorUserSources();
  if (Array.isArray(files)) {
    for (const file of files) {
      // 呼叫端可能傳檔名（檔案已用 configWrite 寫好，只要一起編譯）
      // 或傳 { name, content }（一次寫入再編譯）。兩種都接受。
      const name = configName(typeof file === 'string' ? file : file && file.name);
      if (typeof file === 'string') continue;
      ensureDir(RIME_USER);
      Module.FS.writeFile(`${RIME_USER}/${name}`, new TextEncoder().encode(String(file.content ?? '')));
    }
    await syncfs(false);
  }
  const digest = deployDigest();
  if (!force && lastDeployDigest === digest && lastDeployResult) {
    return { ...lastDeployResult, skipped: true };
  }
  if (deployWaiter) throw new Error('Rime deployment already running');
  const result = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (deployWaiter && deployWaiter.timer === timer) {
        deployWaiter = null;
        reject(new Error('Rime deploy timed out after 600s'));
      }
    }, 600000);
    deployWaiter = { resolve, reject, timer };
  });
  try {
    Module.ccall('deploy', 'null', []);
  } catch (error) {
    if (deployWaiter) clearTimeout(deployWaiter.timer);
    deployWaiter = null;
    // 部署失敗一律作廢快取，否則下一次同指紋會回假的成功結果。
    invalidateDeployCache();
    throw error;
  }
  let deployed;
  try {
    deployed = await result;
  } catch (error) {
    const tail = rimeLogs.slice(-40).join('\n');
    // 失敗路徑（含逾時）同樣作廢快取；build/ 可能已是半套狀態。
    invalidateDeployCache();
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n--- rime log ---\n${tail}`);
  }
  // deploy() creates a fresh session but does not select a schema.
  // 部署會重開 session；把「部署結束當下」的 sessionSchema 用與
  // setIME 相同的內部選徑選回來，部署後的第一個按鍵才不會打到沒有 session
  // 的引擎。這裡刻意在 await result 之後才取值：部署期間若有新的 setIME
  // 進來，以使用者的最新選擇為準（部署前的快照不代表部署後想要的方案）。
  const previousSchema = sessionSchema;
  sessionSchema = '';
  loadedSchemas.clear();
  selectLabelsCache.clear();
  if (previousSchema && schemaInfo(previousSchema)) {
    try {
      await ensureSchema(previousSchema);
      // ensureSchema 的 await 期間可能又排進新的訊息：若已有較新的 setIME
      // 自己完成選徑（sessionSchema 不再是空字串），或方案已被解除安裝，
      // 就不要拿部署結束時的快照蓋掉現狀。
      if (!sessionSchema && schemaInfo(previousSchema)) {
        Module.ccall('set_ime', 'null', ['string'], [previousSchema]);
        sessionSchema = previousSchema;
      }
    } catch (error) {
      // 方案資料在這次部署後壞了（例如字典編譯失敗）就停在未選方案，
      // 讓下一個 setIME 重新選。
      console.warn('[rime] could not restore session schema after deploy', error);
    }
  }
  lastDeployDigest = digest;
  lastDeployResult = { status: deployed.status, schemas: deployed.schemas };
  return deployed;
}

/**
 * Rime's lib API does not expose the active select keys, so read the deployed
 * schema YAML. Tables that use digits as codes (QCode, array30, jyutping…)
 * declare `alternative_select_keys`; the candidate window should label those
 * keys instead of 1–9.
 */
function selectLabelsFor(schema) {
  if (!schema) return undefined;
  if (selectLabelsCache.has(schema)) return selectLabelsCache.get(schema);
  let labels;
  for (const dir of [RIME_BUILD, RIME_SHARED]) {
    const path = `${dir}/${schema}.schema.yaml`;
    if (!Module.FS.analyzePath(path).exists) continue;
    const yaml = Module.FS.readFile(path, { encoding: 'utf8' });
    const match = /^\s*alternative_select_keys:\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\s#]+))\s*(?:#.*)?$/m.exec(yaml);
    if (match) {
      const quoted = match[1] !== undefined;
      const raw = match[1] ?? match[2] ?? match[3] ?? '';
      labels = [...(quoted ? raw.replace(/\\(["\\])/g, '$1') : raw)];
    }
    break;
  }
  selectLabelsCache.set(schema, labels);
  return labels;
}

/**
 * 注音（bopomofo／bopomofo_express）用 `menu/alternative_select_keys: ABCDEFGHIJ`
 * 時，按 Shift+A–E 選字（或用滑鼠點候選）不會直接 commit：librime 會把選到的字
 * 放進 `head`、`body` 清空、候選清單變空，但仍停在 state 1。要等下一次 commit
 * 鍵（`{Return}`）才真正 commit。
 *
 * 若把這個 state 當成普通組字，候選窗只剩 head 做 preedit、沒有候選，下一個音
 * 節又會接在 head 後面（su3 → Shift+A → preedit「你」→ su3 →「你 ㄋㄧˇ」→
 * Return →「你你」）。所以在 worker 這一層把 librime 自己的完成動作補上：對
 * 「只有待 commit 的 head」回 `{Return}`，把拿到的最終結果交給 UI。
 *
 * 只在 head 有字、body 為空、沒有任何候選的 state 1 才觸發；正常組字（有候選）
 * 與 luna_pinyin 的按鍵狀態不會經過這條路。
 */
function settleConfirmedHead(result) {
  if (!result || result.state !== 1) return result;
  if (!result.head || result.body || result.tail) return result;
  if (Array.isArray(result.candidates) && result.candidates.length > 0) return result;
  let confirmed = null;
  try {
    confirmed = JSON.parse(Module.ccall('process', 'string', ['string'], ['{Return}']));
  } catch {
    return result;
  }
  if (!confirmed || typeof confirmed !== 'object') return result;
  return confirmed;
}

function processInput(input) {
  const raw = Module.ccall('process', 'string', ['string'], [input]);
  let result = null;
  try {
    result = JSON.parse(raw);
  } catch {
    // 引擎回覆不是合法 JSON 時視同無輸入（與 changePage 的既有處理一致），
    // 不讓單一按鍵變成整個命令的錯誤回覆。
    return null;
  }
  result = settleConfirmedHead(result);
  const labels = selectLabelsFor(sessionSchema);
  if (labels && result) result.selectLabels = labels;
  // Persist user dictionary changes after a commit. Do not block the UI.
  if (result && result.state === 0) {
    scheduleUserSyncfs();
  }
  return result;
}

async function boot() {
  if (booted) return;
  if (!initPromise) {
    initPromise = doBoot().catch((error) => {
      initPromise = null;
      booted = false;
      throw error;
    });
  }
  await initPromise;
  booted = true;
}

async function doBoot() {
  const response = await fetch(MANIFEST_URL);
  if (!response.ok) throw new Error(`schema manifest: HTTP ${response.status}`);
  manifest = await response.json();

  await loadRime();
  ensureDir(RIME_USER);
  try {
    Module.FS.mount(IDBFS, {}, RIME_USER);
  } catch (error) {
    // "already mounted" is fine after a hot reload of the offscreen page.
    if (!String(error && error.message).toLowerCase().includes('already')) throw error;
  }
  await syncfs(true);

  const bundledSchemaIds = Object.keys(manifest.schemas);
  registerSchemaAliases();
  Module.ccall('init', 'null', []);
  for (const [id, info] of Object.entries(manifest.schemas)) {
    Module.ccall('set_schema_name', 'null', ['string', 'string'], [id, info.name]);
  }
  // Custom schemes are compiled into the persisted user directory, so only the
  // schema registry needs to be restored here.
  const customCount = restoreCustomSchemas();
  if (customCount) console.log(`[rime] restored ${customCount} custom scheme(s)`);
  // Load every bundled schema's prebuilt binaries before the first deploy.
  // They are all listed in default.yaml's schema_list, and librime's
  // maintenance tries to compile/load each listed schema. Leaving a bundled
  // schema out of build/ makes deploy look for its raw .dict.yaml sources
  // (which the packages do not ship) and fail. Loading is mostly one shared
  // set of files: aliases (double_pinyin_abc, wubi_pinyin, ...) live in the
  // same pack and reuse the same binaries.
  for (const id of bundledSchemaIds) await ensureSchema(id);
  Module.ccall('set_page_size', 'null', ['number'], [pageSize]);
  await syncfs(false);
}

function loadRime() {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('rime.js did not initialize within 30s')), 30000);
    self.Module = {
      print: () => {},
      printErr: (text) => {
        rimeLogs.push(String(text));
        if (rimeLogs.length > 200) rimeLogs.splice(0, rimeLogs.length - 200);
        console.warn('[rime]', text);
      },
      locateFile: (path) => BASE + path,
      onRuntimeInitialized: () => {
        clearTimeout(timer);
        resolve();
      },
    };
    try {
      importScripts(BASE + 'rime.js');
    } catch (error) {
      clearTimeout(timer);
      reject(error);
    }
  });
}

function ensureDir(path) {
  try {
    Module.FS.mkdirTree(path);
  } catch (error) {
    const message = String(error && error.message).toLowerCase();
    if (!message.includes('file exists')) throw error;
  }
}

function syncfs(populate) {
  return new Promise((resolve, reject) => {
    try {
      Module.FS.syncfs(populate, (error) => (error ? reject(error) : resolve()));
    } catch (error) {
      reject(error);
    }
  });
}

/**
 * 使用者詞典寫入後的落盤：等輸入停下來（尾沿 300ms）再 syncfs，
 * 不再每個按鍵一次；已經在跑的那次會先被等完（單飛），兩個 syncfs
 * 絕不疊在一起。
 */
let userSyncTimer = null;
let userSyncInFlight = null;

function scheduleUserSyncfs() {
  if (userSyncTimer) clearTimeout(userSyncTimer);
  userSyncTimer = setTimeout(() => {
    userSyncTimer = null;
    flushUserSyncfs().catch((error) => console.warn('[rime] user dict sync failed', error));
  }, 300);
}

/** 立刻落盤；部署等大動作前用，等待中的 debounce 也會一併壓進去。 */
async function flushUserSyncfs() {
  while (userSyncInFlight) {
    const current = userSyncInFlight;
    await current.catch(() => {});
  }
  const task = syncfs(false);
  userSyncInFlight = task;
  try {
    await task;
  } finally {
    if (userSyncInFlight === task) userSyncInFlight = null;
  }
}

async function ensureSchema(id) {
  if (loadedSchemas.has(id)) return;
  const info = schemaInfo(id);
  if (!info) throw new Error(`unknown schema: ${id}`);
  if (installedSchemas.has(id)) {
    const info = installedSchemas.get(id);
    if (info.pending && !loadedSchemas.has(id)) {
      // Only metadata was registered; the host must send the files first.
      throw new Error(`schema data not loaded: ${id}`);
    }
    loadedSchemas.add(id);
    return;
  }
  ensureDir(RIME_BUILD);
  for (const file of info.files) {
    // librime looks for prebuilt binaries directly under build/, not in
    // per-package subdirectories. Basenames are unique across the packs.
    const path = `${RIME_BUILD}/${file.name}`;
    if (Module.FS.analyzePath(path).exists) continue;
    const url = `${BASE}ime/${file.target}/${file.name}`;
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`schema asset: HTTP ${response.status} ${url}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      Module.FS.writeFile(path, bytes);
      // Deployment scans *.schema.yaml in the shared data root, while the
      // prebuilt binaries live under build/. Keep a copy in both places.
      if (file.name.endsWith('.schema.yaml')) {
        const sharedPath = `${RIME_SHARED}/${file.name}`;
        if (!Module.FS.analyzePath(sharedPath).exists) Module.FS.writeFile(sharedPath, bytes);
      }
    } catch (error) {
      throw new Error(`failed to install ${id} ${file.target}/${file.name}: ${describeError(error)}`);
    }
  }
  loadedSchemas.add(id);
}

async function clearDir(path) {
  let entries = [];
  try {
    entries = Module.FS.readdir(path);
  } catch {
    return;
  }
  for (const name of entries) {
    if (name === '.' || name === '..') continue;
    const child = `${path}/${name}`;
    try {
      const info = Module.FS.stat(child);
      if (Module.FS.isDir(info.mode)) {
        await clearDir(child);
        Module.FS.rmdir(child);
      } else {
        Module.FS.unlink(child);
      }
    } catch (error) {
      console.warn('[rime] could not remove', child, error);
    }
  }
}
