/**
 * 歡迎頁的 cross-promo：兩個姊妹擴充功能的商店連結。
 *
 * 商店因瀏覽器而異（Chrome、Edge、Firefox 各一個獨立上架頁），所以依
 * userAgent 挑選，而不是寫死一個連結。純函式，方便單元測試覆蓋。
 */

export type StoreKey = 'chrome' | 'edge' | 'firefox';
export type SiblingId = 'chinese-find' | 'pinyin-annotator';

export const SIBLING_STORES: Record<SiblingId, Record<StoreKey, string>> = {
  'chinese-find': {
    chrome: 'https://chromewebstore.google.com/detail/chinese-find/ggdpaigngdljdilmcbdeeffahjpmgema',
    edge: 'https://microsoftedge.microsoft.com/addons/detail/peebdkhlndmpmhdlgalnkcmkklipockf',
    firefox: 'https://addons.mozilla.org/addon/chinese-find/',
  },
  'pinyin-annotator': {
    chrome: 'https://chromewebstore.google.com/detail/pinyin-annotator/ajacnabcdcbcdoijcakhgglokndlnpak',
    edge: 'https://microsoftedge.microsoft.com/addons/detail/pinyin-annotator/gigdgpgkjekfbafagikeghoflcachldl',
    firefox: 'https://addons.mozilla.org/en-US/firefox/addon/pinyin-annotator/',
  },
};

/** 商店連結的來源標記，方便店主知道是歡迎頁帶來的。 */
const SIBLING_UTM = 'utm_source=rime-browser&utm_medium=welcome';

export function storeForUserAgent(ua: string): StoreKey {
  if (/(?:Firefox|FxiOS)\//.test(ua)) return 'firefox';
  if (/Edg(?:A|iOS)?\//.test(ua)) return 'edge';
  return 'chrome';
}

export function siblingStoreUrl(id: SiblingId, ua: string): string {
  const base = SIBLING_STORES[id][storeForUserAgent(ua)];
  return `${base}${base.includes('?') ? '&' : '?'}${SIBLING_UTM}`;
}
