import { browser } from 'wxt/browser';
import { classifyEngineSender, engineCommandAllowed } from '../src/lib/engine-allowlist';
import { callEngine, ensureEngineHost } from '../src/lib/engine-client';
import { handleEngineRequest, type EngineResponder } from '../src/lib/engine-host';
import { coveringDomain, getSettings, schemaLabel, updateSettings } from '../src/lib/settings';
import type { RimeSettings } from '../src/lib/settings-normalize';
import { registerUninstallSurvey } from '../src/lib/uninstall-survey';
import {
  SYNC_KEY,
  THEMES_SYNC_PREFIX,
  applyRemoteSignature,
  clearSyncError,
  localStamp,
  mergeRemoteSettings,
  pushSettings,
  readRemote,
  recordSyncError,
  shouldPushLocal,
  stampLocal,
} from '../src/lib/sync';


// Firefox 用 browserAction；MV3 Chromium 用 action。兩者方法形狀相同。
const badgeApi = (browser as unknown as {
  action?: BadgeApi;
  browserAction?: BadgeApi;
}).action ?? (browser as unknown as { browserAction?: BadgeApi }).browserAction;

/** MV3 用 `action`，Firefox MV2 用 `browserAction`；其餘 API 形狀相同。 */
interface BadgeApi {
  setBadgeText: (details: { tabId: number; text: string }) => Promise<void>;
  setBadgeBackgroundColor: (details: { tabId: number; color: string }) => Promise<void>;
  setTitle: (details: { tabId: number; title: string }) => Promise<void>;
}

const badge: BadgeApi | undefined = badgeApi;

// Firefox MV2 沒有 offscreen document，background page 自己就是引擎宿主。
// 用能力偵測而不是 build flag：tmp add-on 之類的情況下 flag 折疊很難除錯。
const chromeLike = globalThis as unknown as {
  chrome?: { offscreen?: unknown };
  browser?: { offscreen?: unknown };
};
const hasOffscreen = Boolean(chromeLike.chrome?.offscreen ?? chromeLike.browser?.offscreen);

// 引擎指令的 per-context 白名單：分類與放行邏輯在
// src/lib/engine-allowlist.ts（測試在 tests/unit/engine-allowlist.test.mjs）。

/**
 * 工具列 action badge 是唯一的狀態指示：頁面右下角不再放浮動徽章。
 *
 * 四種狀態：
 *   中／EN  正常（中文藍、英文灰）
 *   !       引擎錯誤（紅）
 *   （空）  停用、此網站排除、或這一頁沒有 content script
 * 方案名稱放不進 4 個字元，改放 tooltip。
 */
type TabStatus = {
  enabled?: boolean;
  blocked?: boolean;
  asciiMode?: boolean;
  schema?: string;
  engine?: 'loading' | 'ready' | 'error';
};

const MODE_BADGE: Record<'zh' | 'en', { text: string; color: string }> = {
  zh: { text: '中', color: '#1f6feb' },
  en: { text: 'EN', color: '#5f6b7a' },
};

async function paintBadge(tabId: number, status: TabStatus | null): Promise<void> {
  if (!badge) return;
  const clear = async (title: string) => {
    await badge.setBadgeText({ tabId, text: '' });
    await badge.setTitle({ tabId, title });
  };
  if (!status) return clear('流雲輸入法：這一頁不支援打字');
  if (status.enabled === false) return clear('流雲輸入法：已停用（點圖示或 Ctrl+Shift+Space 開啟）');
  if (status.blocked) return clear('流雲輸入法：此網站已排除，不攔截按鍵');
  if (status.engine === 'error') {
    await badge.setBadgeText({ tabId, text: '!' });
    await badge.setBadgeBackgroundColor({ tabId, color: '#b42318' });
    await badge.setTitle({ tabId, title: '流雲輸入法：引擎發生錯誤，開啟設定 → 診斷' });
    return;
  }
  const mode = MODE_BADGE[status.asciiMode ? 'en' : 'zh'];
  const label = status.schema ? schemaLabel(status.schema) : 'Rime';
  await badge.setBadgeText({ tabId, text: mode.text });
  await badge.setBadgeBackgroundColor({ tabId, color: mode.color });
  await badge.setTitle({
    tabId,
    title: `流雲輸入法 · ${label}（${status.asciiMode ? '英文' : '中文'}模式）`,
  });
}

async function refreshBadge(tabId: number): Promise<void> {
  try {
    const settings = await getSettings();
    if (!settings.enabled) {
      await badge?.setBadgeText({ tabId, text: '' });
      await badge?.setTitle({ tabId, title: '流雲輸入法：已停用' });
      return;
    }
    try {
      const status = (await browser.tabs.sendMessage(tabId, {
        target: 'rime-content',
        type: 'get-state',
      })) as TabStatus | null;
      await paintBadge(tabId, status ?? null);
    } catch {
      // 沒有 content script 的分頁（chrome://、PDF、商店頁）就別假裝有狀態。
      await paintBadge(tabId, null);
    }
  } catch {
    // 分頁可能已經關閉。
  }
}

async function activeTab(): Promise<{ id?: number; url?: string } | null> {
  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  return tabs[0] ?? null;
}

/** 右鍵選單：把最常用的三個動作放到工具列圖示上。 */
function createContextMenus(): void {
  const menus = (browser as unknown as {
    contextMenus?: { create: (props: Record<string, unknown>) => void; removeAll: () => Promise<void> };
  }).contextMenus;
  if (!menus) return;
  void menus.removeAll().catch(() => undefined);

  // Chrome 123+ 才認得 "action"；Firefox MV2 是 "browser_action"；更舊的 Chromium
  // 只認 "page"。逐一退版，避免整個選單建立失敗。
  const contextsList: string[][] = [
    ['action'],
    ['browser_action'],
    ['page'],
  ];
  const add = (props: Record<string, unknown>): void => {
    for (const contexts of contextsList) {
      try {
        menus.create({ ...props, contexts });
        return;
      } catch {
        // 換下一種 context 類型
      }
    }
  };

  add({ id: 'rime-toggle-mode', title: '切換中／英文' });
  add({ id: 'rime-quick-menu', title: '開啟快速選單' });
  add({ id: 'rime-site-exclude', title: '排除／恢復此網站' });
  add({ id: 'sep', type: 'separator' });
  add({ id: 'rime-options', title: 'Rime 設定…' });
}

async function toggleSiteExclusion(): Promise<void> {
  const tab = await activeTab();
  if (!tab?.url) return;
  let hostname = '';
  try {
    hostname = new URL(tab.url).hostname;
  } catch {
    return;
  }
  if (!hostname) return;
  const settings = await getSettings();
  const entry = coveringDomain(hostname, Object.fromEntries(settings.blacklist.map((domain) => [domain, true])));
  const next = entry
    ? settings.blacklist.filter((domain) => domain !== entry.domain)
    : [...settings.blacklist, hostname];
  await updateSettings({ blacklist: next });
  if (tab.id !== undefined) void refreshBadge(tab.id);
}

async function refreshActiveBadge(): Promise<void> {
  const active = await activeTab();
  if (active?.id !== undefined) await refreshBadge(active.id);
}

/**
 * 第一次安裝時把預設值寫進 storage（enabled:true、luna_pinyin、onboarded:false）。
 *
 * 這裡刻意先讀 storage：`onInstalled` 也會在「更新」時觸發，而使用者可能
 * 手動關著（`enabled:false`）；若無條件寫 enabled:true，會把那些人的設定
 * 默默打開。只有完全沒有 settings 的新 profile 才寫入；既有使用者一律交給
 * normalize（它會保留明確存下的 false）。
 */
async function seedFirstRunSettings(): Promise<void> {
  try {
    const stored = (await browser.storage.local.get('settings')) as { settings?: unknown };
    if (stored.settings && typeof stored.settings === 'object') return;
    await updateSettings({});
  } catch (error) {
    // 寫入失敗不能擋住歡迎頁：getSettings 仍會以 DEFAULT_SETTINGS 回應。
    console.warn('[rime] first-run settings seed failed', error);
  }
}

export default defineBackground(() => {
  // 移除時開問卷（Chrome / Edge / Firefox）。只開一個分頁，不會自動送出資料。
  registerUninstallSurvey(browser.runtime.setUninstallURL?.bind(browser.runtime));

  browser.runtime.onInstalled.addListener((details) => {
    if (details.reason !== 'install') return;
    // 先寫入預設值再開歡迎頁，讓歡迎頁與內容腳本看到同一份 storage。
    void (async () => {
      await seedFirstRunSettings();
      await browser.tabs
        .create({ url: browser.runtime.getURL('/welcome.html') })
        .catch(() => undefined);
    })();
  });

  browser.runtime.onInstalled.addListener(() => createContextMenus());
  browser.runtime.onStartup?.addListener(() => createContextMenus());
  createContextMenus();

  const menusApi = (browser as unknown as {
    contextMenus?: { onClicked: { addListener: (callback: (info: { menuItemId: string }) => void) => void } };
  }).contextMenus;
  menusApi?.onClicked.addListener((info) => {
    switch (info.menuItemId) {
      case 'rime-toggle-mode':
        void activeTab().then((tab) => {
          if (tab?.id === undefined) return;
          void browser.tabs
            .sendMessage(tab.id, { target: 'rime-content', type: 'toggle-ascii' })
            .then(() => refreshBadge(tab.id as number))
            .catch(() => undefined);
        });
        break;
      case 'rime-quick-menu':
        void activeTab().then((tab) => {
          if (tab?.id === undefined) return;
          void browser.tabs
            .sendMessage(tab.id, { target: 'rime-content', type: 'open-quick-menu' })
            .catch(() => undefined);
        });
        break;
      case 'rime-site-exclude':
        void toggleSiteExclusion();
        break;
      case 'rime-options':
        void browser.runtime.openOptionsPage();
        break;
      default:
        break;
    }
  });

  browser.commands?.onCommand.addListener((command) => {
    if (command !== 'toggle-rime') return;
    void toggleRimeEnabled();
  });

  // content script 的備援快捷鍵（commands API 不可用時）也會呼叫同一個函式；
  // 兩邊同時觸發時，400ms 內只算一次，避免一個按鍵把中英切兩次。
  let lastToggleAt = 0;
  const toggleRimeEnabled = async (): Promise<void> => {
    const now = Date.now();
    if (now - lastToggleAt < 400) return;
    lastToggleAt = now;
    const settings = await getSettings();
    await updateSettings({ enabled: !settings.enabled });
    await refreshActiveBadge();
  };

  browser.tabs.onActivated.addListener(({ tabId }) => {
    void refreshBadge(tabId);
  });

  browser.tabs.onUpdated.addListener((tabId, info) => {
    if (info.status === 'complete' || typeof info.url === 'string') void refreshBadge(tabId);
  });

  // 推送重試 alarm。alarms 用能力偵測（與 contextMenus 同一套防護），
  // 沒有這個 API 的環境 schedulePushRetry 自己會跳過。
  const alarmsApi = (browser as unknown as {
    alarms?: {
      onAlarm: { addListener: (callback: (alarm: { name: string }) => void) => void };
    };
  }).alarms;
  alarmsApi?.onAlarm.addListener((alarm) => {
    if (alarm.name !== PUSH_RETRY_ALARM) return;
    void (async () => {
      try {
        const settings = await getSettings();
        // 重試時可能已經又改過或關掉同步；內容沒變就別推（回聲防護同樣適用）。
        if (!settings.syncSettings) return;
        if (!shouldPushLocal(settings, lastRemoteSignature, lastRemoteThemeSignature)) return;
        await enqueuePush(settings);
        await clearSyncError();
      } catch (error) {
        await recordSyncError(error).catch(() => undefined);
        // 重試也失敗（仍離線、quota 還沒恢復）就再排下一次；否則 alarm 只用一次，
        // 之後再也沒有東西會重試。schedulePushRetry 會先 clear 再 create。
        schedulePushRetry();
      }
    })();
  });

  // 設定改動（啟用、方案、主題、黑名單）可能影響 badge。啟用是全域的，
  // 所以每個已開啟的分頁都要重畫；分頁數量不多，直接全部掃一遍。
  //
  // 但要先去抖：拖字級滑桿這類操作每格都會寫一次 settings，逐次對所有分頁
  // 送 tabs.sendMessage（每個分頁的 content script 還要再 get-state 一次）
  // 會變成訊息風暴。250ms 內只掃最後一次。
  let badgeRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.settings) return;
    if (badgeRefreshTimer !== null) clearTimeout(badgeRefreshTimer);
    badgeRefreshTimer = setTimeout(() => {
      badgeRefreshTimer = null;
      void browser.tabs.query({}).then((tabs) => {
        for (const tab of tabs) {
          if (tab.id !== undefined) void refreshBadge(tab.id);
        }
      });
    }, 250);
  });

  browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const request = message as {
      target?: string;
      type?: string;
      cmd?: string;
      args?: Record<string, unknown>;
      ascii?: unknown;
    };

    // Firefox：background page 就是引擎宿主（沒有 offscreen document）。
    // 入站 target:'offscreen' 一樣要過 per-context 白名單：頁面裡的內容腳本
    // 偽造這個 target 就能直達引擎宿主，跟 target:'background' 一樣要擋。
    if (!hasOffscreen && request?.target === 'offscreen') {
      const context = classifyEngineSender(sender?.url);
      const cmd = typeof request.cmd === 'string' ? request.cmd : String(request.cmd);
      if (typeof request.cmd !== 'string' || !engineCommandAllowed(context, cmd)) {
        sendResponse({
          ok: false,
          error: `引擎指令「${cmd}」被拒：不允許從 ${context} context 呼叫（sender: ${sender?.url ?? '未知來源'}）`,
        });
        return true;
      }
      return handleEngineRequest({ ...request, target: 'offscreen' }, sendResponse as EngineResponder);
    }

    if (request?.target === 'background' && (request.type === 'status' || request.type === 'mode')) {
      const tabId = sender.tab?.id;
      if (tabId !== undefined) {
        void paintBadge(tabId, request as unknown as TabStatus).catch(() => undefined);
      }
      sendResponse({ ok: true });
      return true;
    }

    if (request?.target === 'background' && request.type === 'update-settings') {
      // 內容腳本沒有擴充原點可用 Web Locks，改由 background 這個單一寫者處理
      // settings 的 read-modify-write；normalize 會丟掉未知欄位。
      const patch = (message as { patch?: unknown }).patch;
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        sendResponse({ ok: false, error: 'invalid settings patch' });
        return true;
      }
      void updateSettings(patch as Partial<RimeSettings>).then(
        (settings) => sendResponse({ ok: true, settings }),
        (error) => sendResponse({ ok: false, error: String(error) }),
      );
      return true;
    }

    if (request?.target === 'background' && request.type === 'open-quick-menu') {
      const tab = sender.tab;
      if (tab?.id !== undefined) {
        void browser.tabs
          .sendMessage(tab.id, { target: 'rime-content', type: 'open-quick-menu' })
          .catch(() => undefined);
      }
      sendResponse({ ok: true });
      return true;
    }

    if (request?.target === 'background' && request.type === 'toggle-enabled') {
      void toggleRimeEnabled();
      sendResponse({ ok: true });
      return true;
    }

    if (request?.target === 'background' && request.type === 'open-options') {
      const page = typeof (message as { page?: unknown }).page === 'string'
        ? (message as { page: string }).page
        : 'general';
      void browser.tabs.create({ url: browser.runtime.getURL(`/options.html#${page}`) });
      sendResponse({ ok: true });
      return true;
    }
    if (!request || request.target !== 'background' || request.type !== 'rime' || !request.cmd) {
      return;
    }

    // Chromium：轉交 offscreen 宿主；Firefox：background 自己就是引擎宿主，
    // 再送一則 target:'offscreen' 的訊息不會有人接，因此直接交給
    // handleEngineRequest。兩條路都先過 per-context 白名單。
    const senderContext = classifyEngineSender(sender?.url);
    if (!engineCommandAllowed(senderContext, String(request.cmd))) {
      sendResponse({
        ok: false,
        error: `引擎指令「${String(request.cmd)}」被拒：不允許從 ${senderContext} context 呼叫（sender: ${sender?.url ?? '未知來源'}）`,
      });
      return true;
    }

    if (!hasOffscreen) {
      return handleEngineRequest({ ...request, target: 'offscreen' }, sendResponse as EngineResponder);
    }

    void (async () => {
      try {
        await ensureEngineHost();
        const result = await callEngine(request.cmd as string, request.args ?? {});
        sendResponse({ ok: true, result });
      } catch (error) {
        sendResponse({ ok: false, error: String(error) });
      }
    })();
    return true;
  });

  void refreshActiveBadge();
  void startSettingsSync();
});

/**
 * 剛套用完的遠端內容簽章。本機 settings 變更時拿它比對，內容一樣就不 stamp、
 * 不 push —— 這是防止「pull → updateSettings → onChanged → push → 對方 pull」
 * 無限回聲的關鍵。
 */
let lastRemoteSignature: string | null = null;
/** 剛套用完的遠端主題簽章；主題不在設定簽章裡，要另外比對才不會漏推。 */
let lastRemoteThemeSignature: string | null = null;
/**
 * 正在把遠端設定寫進本機。`storage.onChanged` 可能在 `updateSettings`
 * resolve 前就送達；這段期間的 settings 變更一律視為遠端套用的回聲，
 * 不 push。簽章只能等 `updateSettings` 回傳實際寫入值後才算得準。
 */
let applyingRemote = false;
/** 本機目前是否開啟同步（從上次讀到的 settings 而來）。 */
let localSyncEnabled = false;
/** 序列化 pull，避免兩次 storage.sync 變動同時套用、互相蓋掉。 */
let syncQueue: Promise<void> = Promise.resolve();

/**
 * 設定同步：本機 settings 一改就推上去；遠端變動且比本機新才拉下來。
 * 用 background 統一處理，避免 options/content 各自實作造成重複推送。
 */
async function startSettingsSync(): Promise<void> {
  // 先讀本機設定：本機沒開同步就完全不拉，避免「在別台關掉同步」之後，
  // 遠端的設定仍把本機的開關打開並覆寫設定。
  const initial = await getSettings().catch(() => null);
  localSyncEnabled = initial?.syncSettings === true;
  if (localSyncEnabled) await enqueuePull();

  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !('settings' in changes)) return;
    const next = changes.settings?.newValue as Awaited<ReturnType<typeof getSettings>> | undefined;
    if (!next) return;
    // 遠端套用中的寫入不是本機修改：不要 push，也不要動本地同步開關。
    // applyingRemote 的視窗涵蓋 updateSettings 前後的整段非同步期：onChanged
    // 可能在 updateSettings resolve 前送達（storage 事件先到），先記簽章再
    // 放開旗標才不會把遠端內容當成本機修改推回去（回聲）。落在這個 ms 級
    // 視窗內的「真本機修改」會被漏推一次，但推送送的是整份設定快照，下一次
    // 本機修改或推送重試（PUSH_RETRY_ALARM）自然會把它帶上去，不會永久遺失。
    if (applyingRemote) return;

    if (!next.syncSettings) {
      // 使用者手動關閉：只停止推送，不刪雲端資料；遠端也不能把它改回開啟。
      localSyncEnabled = false;
      lastRemoteSignature = null;
      lastRemoteThemeSignature = null;
      return;
    }

    const justEnabled = !localSyncEnabled;
    localSyncEnabled = true;
    if (justEnabled) {
      // 剛開啟同步（例如新電腦）：先看遠端有沒有比本機新；有就套用，
      // 沒有就等下一個本機修改再推，避免一開啟就覆寫別台較新的設定。
      void enqueuePull();
      return;
    }

    if (!shouldPushLocal(next, lastRemoteSignature, lastRemoteThemeSignature)) return;
    // 失敗不再只 console：記錄之餘排一次性 alarm 重試，
    // 離線／瞬時 quota 造成的失敗在幾分鐘內自己修復。
    void enqueuePush(next)
      .then(() => clearSyncError())
      .catch((error) => {
        void recordSyncError(error).catch(() => undefined);
        schedulePushRetry();
      });
  });

  // WebExtensions 沒有 per-area 的 `storage.sync.onChanged`：變更事件只有
  // 全域 `storage.onChanged`（以 area 參數區分）。遠端變更必須經由全域事件
  // 並檢查 area === 'sync' 才會觸發 pull。
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return;
    // 主題分塊與目錄是逐項傳播的；只聽主 key 會漏掉「分塊比目錄晚到」的
    // 情況，所以任何 sync key 變動都排一次 pull（pullIfNewer 自己會比時間戳）。
    const keys = Object.keys(changes);
    if (keys.some((key) => key === SYNC_KEY || key.startsWith(THEMES_SYNC_PREFIX))) {
      void enqueuePull();
    }
  });
}

function enqueuePull(): Promise<void> {
  const run = syncQueue.then(async () => {
    try {
      if (await pullIfNewer()) await clearSyncError();
    } catch (error) {
      await recordSyncError(error).catch(() => undefined);
    }
  });
  syncQueue = run;
  return run;
}

/**
 * 推送本機設定（與 pull 共用同一條佇列，避免兩次推送亂序）。
 *
 * 時間戳保證比本機上次的戳記大 1：拉過遠端（或兩台時鐘有偏差）之後
 * `Date.now()` 可能比上次戳記小，會讓別台一直忽略這次修改。
 *
 * 只有 `pushSettings` 成功後才寫入戳記：失敗（例如 payload 過大）時若先
 * 前進戳記，之後較新的遠端變更會被 `remote.updatedAt <= stamp` 跳過，
 * 本機就再也拉不到。回聲防護靠簽章與 `applyingRemote`，不靠時間戳。
 */
function enqueuePush(settings: Awaited<ReturnType<typeof getSettings>>): Promise<void> {
  const run = syncQueue.then(async () => {
    const previous = await localStamp();
    const stamp = Math.max(Date.now(), previous + 1);
    await pushSettings(settings, stamp);
    // 成功才前進本機戳記。
    await stampLocal(stamp);
    // 簽章用剛推上去的內容：使用者把值改回上一個版本時才會再推一次。
    const signature = applyRemoteSignature(settings);
    lastRemoteSignature = signature.settings;
    lastRemoteThemeSignature = signature.themes;
  });
  // 佇列本身不能變成 rejected，否則後續的 pull/push 會被跳過。
  syncQueue = run.catch(() => undefined);
  return run;
}

/** 推送失敗的一次性重試 alarm（見下方 schedulePushRetry）。 */
const PUSH_RETRY_ALARM = 'rime-sync-push-retry';
/** 重試間隔：太短會在離線時連續失敗，太長使用者感知不到修復。 */
const PUSH_RETRY_MINUTES = 2;

/**
 * 推送失敗後排一次性重試。刻意不做退避上限：alarm 只排一次，之後的任一
 * 本機 settings 變更本來就會再排 push；重複失敗會由 syncLastError 呈現。
 */
function schedulePushRetry(): void {
  const alarms = (browser as unknown as {
    alarms?: {
      create: (name: string, info: { delayInMinutes: number }) => Promise<unknown>;
      clear: (name: string) => Promise<boolean>;
    };
  }).alarms;
  if (!alarms?.create) {
    // 沒有 alarms API 的環境：維持單次失敗，錯誤照樣記錄。
    return;
  }
  void alarms.clear(PUSH_RETRY_ALARM).catch(() => undefined);
  void alarms.create(PUSH_RETRY_ALARM, { delayInMinutes: PUSH_RETRY_MINUTES }).catch(() => undefined);
}

async function pullIfNewer(): Promise<boolean> {
  // 本機設定一定要在 readRemote() 「之後」才讀，否則網路往返期間的本地修改
  // （使用者正好在 options 改東西）會被較早快照的 merge 蓋掉。跨 realm 沒有
  // CAS，只能縮小競態視窗：剩下的是「getSettings → updateSettings 之間」的
  // 個位數 ms（見 settings.ts updateSettings 的說明）。
  const [remote, stamp] = await Promise.all([readRemote(), localStamp()]);
  const settings = await getSettings();
  // 本機關閉同步就不拉：遠端的 syncSettings=true 不能把使用者刻意關掉的
  // 開關又打開。要從遠端接上，使用者在設定頁開啟後才會 pull（見上方）。
  if (!settings.syncSettings) return false;
  if (!remote) return false;
  if (remote.updatedAt <= stamp) return false;
  // 遠端沒有開同步（例如在別台關掉了）就不要覆寫本機設定。
  if (remote.settings.syncSettings === false) return false;

  // 短語永遠保留本機；遠端沒有主題目錄或分塊時也保留本機主題。
  const merged = mergeRemoteSettings(settings, remote.settings);
  applyingRemote = true;
  try {
    const applied = await updateSettings(merged);
    // 簽章一定要用「實際寫入的值」：normalize 會把本機沒安裝的自訂方案、
    // 指向它的站點規則、無效主題濾掉，用 merged 算會讓 onChanged 把被修剪
    // 的版本當成本機修改推回遠端（回聲）。
    // 先記簽章再放開旗標：onChanged 可能在 updateSettings resolve 前後送達。
    const signature = applyRemoteSignature(applied);
    lastRemoteSignature = signature.settings;
    lastRemoteThemeSignature = signature.themes;
    // 只有成功寫入本機後才前進戳記；失敗時才不會跳過之後較新的遠端變更。
    await stampLocal(remote.updatedAt);
  } finally {
    applyingRemote = false;
  }
  return true;
}
