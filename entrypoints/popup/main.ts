import { browser } from 'wxt/browser';
import { callEngine } from '../../src/lib/engine-client';
import {
  CONTROL_PANEL_CSS,
  createControlPanel,
  type PanelState,
  type PanelStatus,
} from '../../src/lib/control-panel';
import { resolveUiMode } from '../../src/lib/candidate-theme';
import { resolveLanguage, translateText } from '../../src/lib/i18n';
import { resolvePopupContext, type PopupContextKind } from '../../src/lib/popup-context';
import { schemaMeta } from '../../src/lib/schema-catalog';
import {
  coveringSite,
  coveringDomains,
  getSettings,
  schemaLabel,
  updateSettings,
  type RimeSettings,
  type RimeTheme,
} from '../../src/lib/settings';

// 面板的樣式與 quick menu 共用同一份字串；quick menu 注入 shadow root，
// popup 直接掛在文件裡，避免兩份 CSS 走鐘。
const panelStyle = document.createElement('style');
panelStyle.textContent = CONTROL_PANEL_CSS;
document.head.append(panelStyle);

const panelHost = document.querySelector<HTMLDivElement>('#panel')!;

let activeTabId: number | undefined;
let settings: RimeSettings;
let tabMode: 'zh' | 'en' | null = null;
let tabSchema: string | null = null;
let status: PanelStatus = { state: 'loading', label: '檢查中…' };
let activeUrl: string | undefined;
/** popup 現在代表哪一種頁面；chrome:// 的網址不可見時是 'unknown'。 */
let contextKind: PopupContextKind = 'unknown';
/** content script 有沒有真的回話；沒回話就不能說「Rime 在此網站運作中」。 */
let tabLink: 'unknown' | 'live' | 'missing' = 'unknown';
let statusAction: 'remove' | 'disable' | 'clear-schema' | null = null;

/** 介面語言：popup 的動態文案直接依它選字，不要留給 translateDom 猜。 */
function tr(zh: string, en: string): string {
  return resolveLanguage(settings?.language) === 'en' ? en : zh;
}

/** 方案名稱：自訂方案用 storage 的名稱，其餘用 catalog，英文介面再翻一次。 */
function schemaName(id: string): string {
  const label = customLabels.get(id) ?? schemaLabel(id);
  return translateText(label, resolveLanguage(settings?.language));
}

const panel = createControlPanel({
  onMode: (ascii) => {
    void (async () => {
      const ok = await setTabAscii(ascii);
      if (!ok) {
        status = {
          state: 'error',
          label: tr('這個頁面無法切換模式', 'This page cannot switch modes'),
        };
        render();
        return;
      }
      tabMode = ascii ? 'en' : 'zh';
      status = {
        state: 'ready',
        label: ascii ? tr('英文直輸', 'English passthrough') : tr('可以打中文', 'Ready to type Chinese'),
      };
      render();
    })();
  },
  onSchema: (id) => {
    void (async () => {
      if (id === settings.schema) return;
      const host = tabHostname();
      const override = host ? coveringSite(host, tabPath(), settings.siteSchemas) : null;
      if (override) {
        const message = tr(
          `切換到「${schemaName(id)}」會清除 ${override.rule} 的網站指定方案。繼續？`,
          `Switching to “${schemaName(id)}” will clear the site scheme for ${override.rule}. Continue?`,
        );
        if (!window.confirm(message)) return;
        const siteSchemas = { ...settings.siteSchemas };
        delete siteSchemas[override.rule];
        settings = await updateSettings({ schema: id, siteSchemas });
      } else {
        settings = await updateSettings({ schema: id });
      }
      tabSchema = id;
      status = { state: 'loading', label: tr('切換方案…', 'Switching scheme…') };
      render();
      try {
        await callEngine('setIME', { schema: id });
        await callEngine('setOption', { option: 'ascii_mode', value: false }).catch(() => undefined);
        status = {
          state: 'ready',
          label: tr('可以打中文', 'Ready to type Chinese'),
        };
      } catch (error) {
        status = {
          state: 'error',
          label: tr(`切換失敗：${String(error)}`, `Switch failed: ${String(error)}`),
        };
      }
      render();
    })();
  },
  onOption: (name, value) => {
    void (async () => {
      const options = { ...settings.options, [name]: value };
      settings = await updateSettings({
        options,
        // 面板只有繁／簡兩顆；選了就把字形變體拉回 trad/simp，
        // 否則「臺灣」的 t2tw patch 會讓「繁體」看起來像沒作用。
        ...(name === 'simplification'
        ? {
            hanziforms: value
              ? (settings.hanziforms === 'tw' || settings.hanziforms === 'hk'
                  ? settings.hanziforms
                  : ('simp' as const))
              : ('trad' as const),
          }
        : {}),
      });
      render();
      try {
        await callEngine('setOption', { option: name, value });
      } catch {
        // 引擎可能還沒醒；下次輸入時 content script 會同步。
      }
    })();
  },
  onPageSize: (size) => {
    void (async () => {
      settings = await updateSettings({ pageSize: size });
      render();
      try {
        await callEngine('setPageSize', { size });
      } catch {
        // 同上。
      }
    })();
  },
  onEnable: (enabled) => {
    void (async () => {
      settings = await updateSettings({ enabled });
      status = enabled
        ? { state: 'loading', label: tr('正在準備輸入法…', 'Getting the IME ready…') }
        : { state: 'off', label: tr('目前已停用', 'Currently disabled') };
      render();
      if (enabled) await refreshStatus();
      else render();
    })();
  },
  onStatusAction: () => {
    void (async () => {
      if (!activeUrl) return;
      let host = '';
      try {
        host = new URL(activeUrl).hostname;
      } catch {
        return;
      }
      if (statusAction === 'disable') {
        settings = await updateSettings({ blacklist: [...new Set([...settings.blacklist, host])] });
        render();
        await refreshStatus();
        return;
      }
      if (statusAction === 'clear-schema') {
        const coveredSchema = host ? coveringSite(host, tabPath(), settings.siteSchemas) : null;
        if (coveredSchema) {
          const siteSchemas = { ...settings.siteSchemas };
          delete siteSchemas[coveredSchema.rule];
          settings = await updateSettings({ siteSchemas });
          render();
          await refreshStatus();
        }
        return;
      }
      const covered = coveringDomains(host, settings.blacklist);
      if (!covered.length) return;
      const left = settings.blacklist.filter((item) => !covered.includes(item));
      settings = await updateSettings({ blacklist: left });
      render();
      await refreshStatus();
    })();
  },
  // 「更多設定」一律開新分頁：在 popup 裡導覽會把 popup 自己換掉、然後關閉。
  onFooter: () => {
    void browser.tabs.create({ url: browser.runtime.getURL('/options.html#general') });
    window.close();
  },
  // 「輸入輔助…」優先開固定側邊欄：Chromium 用 Side Panel，Firefox 用原生
  // sidebar_action；兩者都失敗才退回 sidepanel.html 小視窗／分頁。
  // 浮動面板仍留在快速選單（Ctrl+`）第 8 列，兩者是分開的入口。
  onAssist: () => {
    void (async () => {
      const ok = await openInputAssist();
      if (ok) {
        window.close();
        return;
      }
      status = {
        state: 'warn',
        label: tr('無法開啟側邊欄輸入輔助', 'Could not open input assist'),
        detail: tr(
          '請改用快速選單（Ctrl + ` / F4）開啟浮動面板。',
          'Open the floating panel from the quick menu (Ctrl + ` / F4) instead.',
        ),
      };
      render();
    })();
  },
  // 方案清單底部的入口：方案庫在設定頁，popup 只負責把分頁開好。
  onAddSchema: () => {
    void browser.tabs.create({ url: browser.runtime.getURL('/options.html#schemas') });
    window.close();
  },
});

panelHost.append(panel.root);

function applyTheme(theme: RimeTheme): void {
  document.documentElement.dataset.theme = resolveUiMode(theme);
}

function render(): void {
  applyTheme(settings.theme);
  const language = resolveLanguage(settings.language);
  document.documentElement.lang = language;
  document.title = language === 'en' ? 'Liuyun' : translateText('流雲輸入法', language);
  const state: PanelState = {
    asciiMode: tabMode === 'en',
    currentSchema: tabSchema ?? settings.schema,
    schemas: schemaIds(),
    options: { ...settings.options, simplification: settings.hanziforms !== 'trad' },
    pageSize: settings.pageSize,
    supports: schemaMeta(tabSchema ?? settings.schema)?.switches ?? [
      'ascii_punct',
      'full_shape',
      'simplification',
    ],
    enabled: settings.enabled,
    schemaLabels: Object.fromEntries(customLabels),
    version: `v${browser.runtime.getManifest().version}`,
    status: currentStatus(),
    language: settings.language,
  };
  panel.update(state, resolveUiMode(settings.theme));
}

function schemaIds(): string[] {
  // 跟 Ctrl+` 原生選單用同一個來源與順序，兩邊才不會一個多一個少。
  const current = tabSchema ?? settings.schema;
  const ids = settings.enabledSchemas.filter((id) => schemaMeta(id)?.kind !== 'aux');
  if (!ids.includes(current)) ids.unshift(current);
  return [...new Set(ids)];
}

async function loadCustomLabels(): Promise<void> {
  try {
    const custom = await browser.storage.local.get('customSchemas');
    if (Array.isArray(custom.customSchemas)) {
      for (const entry of custom.customSchemas as Array<{ id?: unknown; name?: unknown }>) {
        if (typeof entry?.id === 'string' && typeof entry?.name === 'string') {
          customLabels.set(entry.id, entry.name);
        }
      }
    }
  } catch {
    // 忽略格式壞掉的自訂方案紀錄。
  }
}

const customLabels = new Map<string, string>();

interface SidePanelApi {
  open: (options: { windowId?: number; tabId?: number }) => Promise<void>;
}

interface SidebarActionApi {
  open: () => Promise<void>;
}

/**
 * Chrome 的 sidePanel API 不在 WXT 的 `browser` polyfill 保證裡，所以直接看
 * globalThis.chrome，避免型別與執行時對不上。
 */
function sidePanelApi(): SidePanelApi | null {
  const api = (globalThis as { chrome?: { sidePanel?: SidePanelApi } }).chrome?.sidePanel;
  return api && typeof api.open === 'function' ? api : null;
}

/** Firefox 沒有 sidePanel，但有等價的原生側邊欄 API。 */
function sidebarActionApi(): SidebarActionApi | null {
  const api = (browser as unknown as { sidebarAction?: SidebarActionApi }).sidebarAction;
  return api && typeof api.open === 'function' ? api : null;
}

/** 沒有原生側邊欄 API 的瀏覽器：開一個小視窗（失敗才退成一般分頁）。 */
async function openSidePanelFallback(): Promise<boolean> {
  const base = browser.runtime.getURL('/sidepanel.html');
  // 小視窗裡 tabs.query({currentWindow:true}) 沒有一般分頁，帶上目前分頁
  // 讓 side panel 一開始就知道要操作哪一個 tab。
  const url = activeTabId === undefined ? base : `${base}#tab=${activeTabId}`;
  try {
    await browser.windows.create({ url, type: 'popup', width: 420, height: 680 });
    return true;
  } catch {
    // 有些瀏覽器不支援 popup window（或 enterprise 政策擋掉）。
  }
  try {
    await browser.tabs.create({ url });
    return true;
  } catch {
    return false;
  }
}

/**
 * 「輸入輔助…」：Chrome 用 sidePanel.open()、Firefox 用 sidebarAction.open()
 * 開固定側邊欄；兩者都失敗或瀏覽器沒有 API 時，才走 sidepanel.html 小視窗。
 * 兩個 open() 都需要使用者手勢，所以要從 popup 的 click handler 直接呼叫。
 */
async function openInputAssist(): Promise<boolean> {
  const panel = sidePanelApi();
  if (panel) {
    try {
      const current = await browser.windows.getCurrent();
      const windowId = typeof current?.id === 'number' ? current.id : undefined;
      await (windowId === undefined ? panel.open({}) : panel.open({ windowId }));
      return true;
    } catch {
      // 沒有手勢、政策停用或瀏覽器未提供／拒絕此 API：往下用視窗 fallback。
    }
  }
  const sidebar = sidebarActionApi();
  if (sidebar) {
    try {
      await sidebar.open();
      return true;
    } catch {
      // 沒有使用者手勢或瀏覽器拒絕：往下用視窗 fallback。
    }
  }
  return openSidePanelFallback();
}

async function setTabAscii(ascii: boolean): Promise<boolean> {
  if (activeTabId === undefined) return false;
  try {
    const response = (await browser.tabs.sendMessage(activeTabId, {
      target: 'rime-content',
      type: 'set-ascii',
      value: ascii,
    })) as { ok?: boolean } | undefined;
    return response?.ok !== false;
  } catch {
    return false;
  }
}

async function queryTabState(): Promise<{
  enabled: boolean;
  blocked: boolean;
  asciiMode: boolean;
  schema?: string;
} | null> {
  if (activeTabId === undefined) return null;
  try {
    const response = (await browser.tabs.sendMessage(activeTabId, {
      target: 'rime-content',
      type: 'get-state',
    })) as { enabled?: boolean; blocked?: boolean; asciiMode?: boolean; schema?: string } | null;
    if (!response) return null;
    return {
      enabled: Boolean(response.enabled),
      blocked: Boolean(response.blocked),
      asciiMode: Boolean(response.asciiMode),
      schema: typeof response.schema === 'string' ? response.schema : undefined,
    };
  } catch {
    return null;
  }
}

function tabPath(): string {
  if (!activeUrl) return '/';
  try {
    return new URL(activeUrl).pathname || '/';
  } catch {
    return '/';
  }
}

function tabHostname(): string | null {
  if (!activeUrl) return null;
  try {
    const url = new URL(activeUrl);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.hostname : null;
  } catch {
    return null;
  }
}

/**
 * 狀態卡是 popup 的第一句話：這一頁到底能不能打字。
 *
 * 狀態、原因與可以做的動作都在同一張卡：這一頁能不能打字、為什麼，
 * 動作由 statusAction 記住，按鈕本身由面板負責畫。
 */
function currentStatus(): PanelStatus {
  statusAction = null;
  if (!settings.enabled) {
    return {
      state: 'off',
      label: tr('擴充功能目前停用', 'Extension is currently disabled'),
      detail: tr('打開右上角的開關即可使用。', 'Turn on the switch at the top right to use it.'),
    };
  }
  // content script 沒回話時，status 已經說明原因；這裡不能再宣稱「運作中」，
  // 否則會出現「這個頁面不能輸入」和「在此網站運作中」同時出現的矛盾。
  if (tabLink !== 'live') return status;
  const host = tabHostname();
  if (!host) return status;

  const covered = coveringDomains(host, settings.blacklist);
  if (covered.length) {
    statusAction = 'remove';
    return {
      state: 'warn',
      label: tr('此網站已排除', 'Excluded on this site'),
      detail: tr(
        `${host} 在排除名單中，Rime 不會攔截這裡的按鍵。`,
        `${host} is on the exclusion list; Rime will not intercept keys here.`,
      ),
      actionLabel: tr('取消排除這個網域', 'Stop excluding this domain'),
    };
  }

  const override = coveringSite(host, tabPath(), settings.siteSchemas);
  if (override) {
    statusAction = 'clear-schema';
    return {
      state: 'info',
      label: tr(`此網站使用${schemaName(override.value)}`, `This site uses ${schemaName(override.value)}`),
      detail: tr(
        `方案跟著網站走（規則：${override.rule}）。切換方案會清除這個網站的覆寫。`,
        `The scheme follows this site (rule: ${override.rule}). Switching schemes clears this site override.`,
      ),
      actionLabel: tr('改回跟隨全域方案', 'Use the global scheme again'),
    };
  }

  statusAction = 'disable';
  return {
    ...status,
    actionLabel: tr('在此網站停用流雲', 'Disable Liuyun on this site'),
  };
}

async function refreshStatus(): Promise<void> {
  if (!settings.enabled) {
    tabLink = 'unknown';
    status = { state: 'off', label: tr('擴充功能目前停用', 'Extension is currently disabled') };
    render();
    return;
  }
  const tab = await queryTabState();
  if (!tab) {
    tabLink = 'missing';
    tabMode = null;
    tabSchema = null;
    if (contextKind === 'page') {
      // 看得到網址、卻沒有 content script：多半是剛更新／重新載入擴充功能。
      status = {
        state: 'error',
        label: tr('這一頁還沒連上 Rime', 'Rime isn’t connected to this page'),
        detail: tr('重新整理頁面即可', 'Reload the page to connect'),
      };
    } else if (contextKind === 'extension') {
      status = { state: 'off', label: tr('這個頁面不能輸入', 'Typing is unavailable here') };
    } else {
      status = {
        state: 'off',
        label: tr('這個頁面不能輸入', 'Typing is unavailable here'),
        detail: tr(
          'chrome://、PDF 檢視器與商店頁沒有可注入的欄位',
          'chrome:// pages, the PDF viewer and the store have no injectable fields',
        ),
      };
    }
    render();
    return;
  }
  tabLink = 'live';
  tabMode = tab.asciiMode ? 'en' : 'zh';
  tabSchema = tab.schema ?? settings.schema;
  if (tab.blocked) {
    // 狀態列跟排除提示說同一件事，但這裡先講「不會攔截」，避免看起來仍在運作。
    status = { state: 'off', label: tr('此網站已排除', 'Excluded on this site') };
    render();
    return;
  }
  status = { state: 'loading', label: tr('正在準備輸入法…', 'Getting the IME ready…') };
  render();
  try {
    const engine = await callEngine<{ ready: boolean; schema: string }>('status');
    status = engine.ready
      ? tabMode === 'en'
        ? { state: 'ready', label: tr('英文直輸', 'English passthrough') }
        : { state: 'ready', label: tr('可以打中文', 'Ready to type Chinese') }
      : {
          state: 'loading',
          label: tr('正在準備輸入法…', 'Getting the IME ready…'),
        };
  } catch (error) {
    status = {
      state: 'error',
      label: tr('引擎發生錯誤', 'Engine error'),
      detail: String(error),
    };
  }
  render();
}

async function init(): Promise<void> {
  settings = await getSettings();
  applyTheme(settings.theme);
  status = { state: 'loading', label: tr('檢查中…', 'Checking…') };

  const tabs = await browser.tabs.query({ active: true, currentWindow: true });
  const active = tabs[0] ?? null;
  // action popup 不是一個 tab；只有 popup.html 被當一般分頁打開時，
  // chrome.tabs.getCurrent() 才會回傳東西。用這個區分「真的 popup」與
  // 「開發／截圖用的預覽分頁」，而不是猜 active tab 的網址。
  let openedAsTab = false;
  try {
    openedAsTab = Boolean(await browser.tabs.getCurrent());
  } catch {
    // 少數瀏覽器沒有 getCurrent；維持 action popup 的判斷。
  }
  // chrome://newtab 的網址是不可見的（url === undefined），不能拿別的分頁
  // 來補，否則會顯示一個使用者根本不在的網站。
  const context = resolvePopupContext(
    active,
    await browser.tabs.query({ currentWindow: true }),
    openedAsTab,
  );
  activeTabId = context.tabId;
  activeUrl = context.url;
  contextKind = context.kind;

  render();
  await loadCustomLabels();
  render();
  await refreshStatus();
}

if (typeof window.matchMedia === 'function') {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    // init() 完成前 settings 還是 undefined：這裡略過一次，
    // init() 自己會 render() 出正確的主題。
    if (settings?.theme === 'auto') render();
  });
}

browser.storage.onChanged.addListener((_changes, area) => {
  if (area !== 'local') return;
  void getSettings().then(async (next) => {
    settings = next;
    await loadCustomLabels().catch(() => undefined);
    const tab = await queryTabState();
    if (tab) {
      tabMode = tab.asciiMode ? 'en' : 'zh';
      tabSchema = tab.schema ?? next.schema;
    }
    render();
  });
});

void init();
