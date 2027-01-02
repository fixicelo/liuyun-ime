import { browser } from 'wxt/browser';

// ===== 引擎指令的 per-context 白名單 =====
// 管理指令會動到引擎檔案系統，因此依 sender 分類放行；不能信任訊息內容，
// 只能信任瀏覽器填的 sender.url，避免被 XSS 打穿的頁面安裝方案或寫檔。
// （從 entrypoints/background.ts 抽到 lib：跟 popup-context.ts 同樣的
// 可測試化模式，單元測試見 tests/unit/engine-allowlist.test.mjs。）

/** 入站引擎訊息的 sender 分類。 */
export type EngineSenderContext =
  | 'options'
  | 'welcome'
  | 'extension'
  | 'sidepanel'
  | 'background'
  | 'content'
  | 'unknown';

/**
 * 分類 sender。sender.url 是瀏覽器填的（頁面偽造不了）：
 * - 擴充頁 → 依路徑細分 options／welcome／background（service worker）／其他
 *   （popup、sidepanel、offscreen）。
 * - 非擴充 URL → 內容腳本（頁面 URL）。
 * - 沒有 URL → 未知，全部拒絕。
 *
 * `background.js` 是 MV3 service worker 的腳本 URL（manifest 的
 * `background.service_worker`）；擴充「頁面」不可能掛在這個路徑上，
 * 所以用它辨識中繼。Chromium 上背景層轉發內容腳本的指令時，offscreen
 * 宿主收到的 sender 就是這個 URL。
 */
export function classifyEngineSender(senderUrl: string | undefined): EngineSenderContext {
  if (typeof senderUrl !== 'string' || senderUrl === '') return 'unknown';
  const base = browser.runtime.getURL('').replace(/\/?$/, '/');
  if (!senderUrl.startsWith(base)) return 'content';
  const path = senderUrl.slice(base.length).replace(/^\/+/, '').split('#')[0]?.split('?')[0] ?? '';
  if (path === 'options.html') return 'options';
  if (path === 'welcome.html') return 'welcome';
  if (path === 'background.js') return 'background';
  // sidepanel 有自己的最小放行清單（查碼需要讀引擎內的字典）；
  // popup／offscreen 等其他擴充頁仍是 'extension'。
  if (path === 'sidepanel.html') return 'sidepanel';
  return 'extension';
}

/**
 * 輸入類：打字時實際會用到的指令。內容腳本（頁面 URL）只能送這些，
 * popup／sidepanel 也只需要這些。
 */
export const INPUT_ENGINE_COMMANDS = new Set([
  'process',
  'selectCandidate',
  'changePage',
  'setIME',
  'setOption',
  'setOptions',
  'setPageSize',
  'status',
  'schemaList',
]);

/**
 * 管理類：會動到安裝內容／使用者資料檔的指令，只有 options 頁（管理 UI）能送。
 *
 * welcome 頁在輸入類之外只額外放行 installStoredSchema（下載方案包）與 deploy
 * （裝完立即編譯字典）；options 頁可送全部管理類與讀取／診斷類指令。
 * 新增引擎指令時要回來更新清單；不在清單上的一律拒絕（deny by default）。
 */
export const ADMIN_ENGINE_COMMANDS = new Set([
  'deploy',
  'installPack',
  'installCustomScheme',
  'customSchemeConflicts',
  'installStoredSchema',
  'uninstallSchema',
  'applySchemaConfig',
  'configWrite',
  'configDelete',
  'configList',
  'userFileWrite',
  'clearUserDict',
  'reload',
  'userDataImport',
  'userDataExport',
  'importAllFiles',
  'exportAllFiles',
  'fsWrite',
  'fsDelete',
  'fsPersist',
  'schemaYaml',
]);

/**
 * 讀取／診斷類：只讀不寫，但會回傳檔案內容與內部日誌，同樣只開給
 * options 頁（與 background 中繼）。configRead 是「套用／部署」流程的第一步
 * （先讀舊檔才能合併與回滾），fsRead／fsList 餘檔案樹編輯器。
 */
export const OPTIONS_ENGINE_COMMANDS = new Set([
  'configRead',
  'fsList',
  'fsRead',
  'userFileRead',
  'userDataStats',
  'debugLogs',
]);

/**
 * 沒有 runtime 呼叫端的指令（deny by default 的最後一層）：只有引擎宿主內部
 * 以 callEngineWorker 直達（不經過 background 路由），或尚未接線。呼叫端
 * 清單見 tests/unit/engine-allowlist.test.mjs；新指令要嘛進上面三個集合，
 * 要嘛證明它屬於這裡。
 */
export const UNROUTED_ENGINE_COMMANDS = new Set([
  'init',
  'registerPack',
  'installCustomSource',
  'seedSources',
  'seedPrelude',
  'sync',
  'reset',
  'debugList',
  'logs',
]);

/** 這個 context 能不能送這個引擎指令。 */
export function engineCommandAllowed(context: EngineSenderContext, cmd: string): boolean {
  if (context === 'options' || context === 'background') {
    // options 是管理 UI；background 是已經在路由層分類過原 sender 的中繼
    // （entrypoints/background.ts），它自己發的指令也屬受信來源。
    return (
      INPUT_ENGINE_COMMANDS.has(cmd) ||
      ADMIN_ENGINE_COMMANDS.has(cmd) ||
      OPTIONS_ENGINE_COMMANDS.has(cmd)
    );
  }
  if (context === 'welcome') {
    // 首次安裝：寫入 pack 之後要立即 deploy，所安裝字典（例如 loengfan）先會
    // 被編譯；否則安裝完直接打字會冇候選。
    return INPUT_ENGINE_COMMANDS.has(cmd) || cmd === 'installStoredSchema' || cmd === 'deploy';
  }
  if (context === 'sidepanel') {
    // 查碼側欄只多一個唯讀需求：讀自訂 .cin 方案的 <id>.dict.yaml。
    // 不放行 configRead／fsList／任何寫入或管理指令。
    return INPUT_ENGINE_COMMANDS.has(cmd) || cmd === 'fsRead';
  }
  if (context === 'extension' || context === 'content') {
    return INPUT_ENGINE_COMMANDS.has(cmd);
  }
  return false;
}
