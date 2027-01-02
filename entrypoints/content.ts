import { getSettings } from '../src/lib/settings';
import { RimeIme } from '../src/content/ime';

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  runAt: 'document_start',
  // about:blank iframe 裡有些編輯器（含部分 web editor）會用到；MV3 不支援這個 key，
  // 所以只在 Firefox 建置時打開。
  matchAboutBlank: import.meta.env.BROWSER === 'firefox',
  main() {
    void getSettings()
      .then((settings) => {
        new RimeIme(settings).start();
        // e2e 用來等 content script 真的掛好 listener，避免用固定 sleep 猜時間。
        document.documentElement.dataset.rimeIme = 'ready';
      })
      .catch((error) => {
        // 內容腳本掛掉時不要靜默：保留一則警告，方便使用者回報。
        console.warn('[rime] content script failed', error);
      });
  },
});
