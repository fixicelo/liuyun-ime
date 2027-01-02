/**
 * popup 要拿哪一個分頁當「目前頁面」。
 *
 * Chrome 對擴充功能沒有權限的網址（chrome://newtab、PDF 檢視器、商店頁）
 * 不會回傳 `tab.url`；這時 `url === undefined` 只代表「看不到網址」，
 * 不代表 popup 自己被當成一般分頁開啟。兩者混在一起會令 popup 退而求其次
 * 抓「這個視窗第一個 http 分頁」，在 new tab 上顯示另一個分頁的網站。
 * 這裡把三種情況分開：
 *
 *   page       看得到 http(s) 網址，直接用它。
 *   extension  popup.html 被當一般分頁打開（開發／截圖，由
 *              chrome.tabs.getCurrent() 判定）；找最近用過的網頁分頁來預覽，
 *              找不到就維持空白。
 *   unknown    網址不可見或不是 http(s)（chrome://、file://…）。不要借別的
 *              分頁，讓 popup 顯示「這個頁面不能輸入」。
 */

export interface PopupTabLike {
  id?: number;
  url?: string;
  /** Chrome 的 tabs.Tab 有這個欄位；沒有時當成 0。 */
  lastAccessed?: number;
}

export type PopupContextKind = 'page' | 'extension' | 'unknown';

export interface PopupContext {
  tabId?: number;
  url?: string;
  kind: PopupContextKind;
}

const WEB_URL = /^https?:/i;

export function isWebUrl(url: string | undefined): boolean {
  return typeof url === 'string' && WEB_URL.test(url);
}

export function resolvePopupContext(
  active: PopupTabLike | null | undefined,
  allTabs: readonly PopupTabLike[],
  openedAsTab: boolean,
): PopupContext {
  const url = active?.url;

  if (isWebUrl(url)) {
    return { tabId: active?.id, url, kind: 'page' };
  }

  // popup.html 被當一般分頁打開時（開發／截圖），借最近用過的網頁分頁預覽。
  // action popup 不會有「自己這個 tab」，所以 new tab 的 undefined url
  // 不會走到這裡。
  if (openedAsTab) {
    const recent = allTabs
      .filter((tab) => tab.id !== active?.id && isWebUrl(tab.url))
      .reduce<PopupTabLike | null>(
        (best, tab) => (!best || (tab.lastAccessed ?? 0) > (best.lastAccessed ?? 0) ? tab : best),
        null,
      );
    if (recent) return { tabId: recent.id, url: recent.url, kind: 'page' };
    return { tabId: active?.id, url, kind: 'extension' };
  }

  return { tabId: active?.id, url, kind: 'unknown' };
}
