import { defineConfig } from 'wxt';

const ICONS = {
  16: 'icon/16.png',
  32: 'icon/32.png',
  48: 'icon/48.png',
  128: 'icon/128.png',
};

export default defineConfig({
  manifest: ({ browser }) => {
    const isFirefox = browser === 'firefox';
    return {
      name: '流雲輸入法',
      description: '在 Chrome、Edge 與 Firefox 裡用 Rime 打中文。內建朙月、地球、注音、速成、倉頡、五筆、簡體拼音與雙拼等常用方案；按鍵與詞庫只留在本機，免費開源。',
      version: '1.0.0',
      // Firefox 沒有 offscreen document，引擎改由 persistent background page 持有，
      // 所以不需要（也不應該要）offscreen 權限。Firefox 也沒有 sidePanel，
      // 但有 sidebar_action：popup 會開原生側邊欄，失敗才退回小視窗
      // （見 entrypoints/popup/main.ts）。
      // alarms：background 的同步推送失敗後排一次性重試（見 entrypoints/background.ts）。
      // 注意：Chrome 更新時 manifest 新增權限會讓使用者多看到一次權限確認，
      // Firefox 的 alarms 則不屬於會跳出警告的權限。
      permissions: isFirefox
        ? ['storage', '<all_urls>', 'contextMenus', 'alarms']
        : ['storage', 'offscreen', 'contextMenus', 'sidePanel', 'alarms'],
      ...(isFirefox
        ? {}
        : {
            host_permissions: ['<all_urls>'],
            // sidePanel.open() 是 Chrome 116 才有的 API。
            minimum_chrome_version: '116',
            // entrypoints/sidepanel 也會讓 WXT 自動補這兩個欄位；這裡明寫，
            // 讓 manifest 即使換了 WXT 版本也還留著固定模式的入口。
            side_panel: { default_path: 'sidepanel.html' },
          }),
      content_security_policy: isFirefox
        ? "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"
        : {
            extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
          },
      ...(isFirefox
        ? {
            browser_specific_settings: {
              gecko: {
                id: 'liuyun-ime@fixicelo.ext',
                strict_min_version: '142.0',
                // AMO 現在要求宣告資料收集；這個擴充完全本機執行，不上傳任何東西。
                data_collection_permissions: { required: ['none'] },
              },
            },
          }
        : {}),
      icons: ICONS,
      action: {
        default_title: '流雲輸入法',
        default_icon: ICONS,
      },
      commands: {
        'toggle-rime': {
          suggested_key: { default: 'Ctrl+Shift+Space' },
          description: '切換流雲輸入法',
        },
      },
      options_ui: {
        page: 'options.html',
        open_in_tab: true,
      },
    };
  },
  zip: {
    // AMO 的原始碼 zip 只該有我們自己的程式碼，不重複打包本機產物與上架資料。
    excludeSources: ['public/engine/**', 'docs/**', 'store/**'],
  },
  hooks: {
    // Chrome MV3 要在 about:blank / srcdoc iframe 注入 content script（Google Docs、
    // Word online 都把輸入區放在這種 iframe），得靠 match_origin_as_fallback。
    'build:manifestGenerated': (_wxt, manifest) => {
      for (const script of manifest.content_scripts ?? []) {
        (script as { match_origin_as_fallback?: boolean }).match_origin_as_fallback = true;
      }
    },
  },
});
