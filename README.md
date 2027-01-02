# 流雲輸入法

**Liuyun** — 流雲輸入法把中州韻（[Rime](https://rime.im/)）帶進瀏覽器。擴充功能以 WebAssembly 執行 librime 引擎，按鍵、候選字與詞典都在本機處理，日常打字不需要連網。

> 本專案是非官方 Rime 移植版，與 Rime 計畫沒有隸屬或背書關係。

![流雲輸入法候選窗](web/assets/typing-wide.png)

## 功能

- 在 Chrome、Edge 及 Firefox 的網頁輸入框使用 Rime，支援 `<input>`、`<textarea>`、`contenteditable` 及部分 `EditContext` 編輯器。
- 內建朙月拼音、地球拼音、注音、速成、倉頡、五筆、簡體拼音與雙拼等常用方案，安裝後即可使用；還可按需要加裝行列、粵語拼音等多種輸入方法。
- 進階用戶可安裝自訂的 Rime 方案（例如透過 Plum 配方或 GitHub 取得的方案），或匯入 `.cin` 碼表。
- 浮動候選窗跟隨輸入游標，支援數字選字、方向鍵換候選、翻頁、空白鍵上屏及滑鼠點選。
- 提供候選窗外觀、介面主題、介面語言、網站排除名單及逐網站指定方案。
- 進階設定包括 Rime YAML 編輯器、自訂短語、Rime 設定匯入及備份／還原。
- 側邊欄提供鍵盤、數字鍵、符號、表情及查碼等輸入輔助。
- 可選擇透過瀏覽器帳號同步設定及已儲存的候選窗主題。

## 系統需求

- Chrome 或 Edge 116 以上
- Firefox 142 以上（桌面版）
- 使用時請把系統輸入法切換至英文（ABC／ENG），否則按鍵會先被作業系統攔截

## 安裝

商店版（Chrome Web Store、Microsoft Edge 附加元件、Firefox Add-ons）正準備送審，通過後補上連結；也可先從 [GitHub Releases](https://github.com/fixicelo/liuyun-ime/releases/latest) 下載。

## 使用

安裝後，預設啟用內建的朙月拼音；其他常用方案也無需下載，可在設定頁直接啟用。到任何網頁的文字框輸入 `nihao`，按空白鍵或數字鍵選字即可。

| 操作 | 預設按鍵 |
| --- | --- |
| 切換中／英文 | `Shift` |
| 開啟方案選單 | `Ctrl` + `` ` `` 或 `F4` |
| 開啟／關閉擴充功能 | `Ctrl` + `Shift` + `Space` |
| 選字 | 數字鍵或方向鍵 |
| 上屏 | `Space` |
| 取消組字 | `Esc` |

工具列上的圖示會顯示目前是中文（`中`）或英文模式。點擊工具列圖示可開啟控制面板；設定頁可以調整外觀、輸入方案、快捷鍵、網站規則及介面語言。

## 已知限制

- 瀏覽器網址列、瀏覽器內建頁面、PDF 檔不能用。
- 目前所有分頁共用同一套輸入設定；從工具列切換後，其他分頁也會跟著換。

## 隱私與同步

按鍵、候選字及使用者詞典只在本機瀏覽器中處理，沒有分析或追蹤。擴充功能只在以下情況連網：

- 你主動安裝或更新方案、下載自訂方案時；
- 你主動填寫移除問卷並提交時；
- 你開啟設定同步時，由瀏覽器提供的 `storage.sync` 負責傳輸。

設定同步預設關閉。開啟後會同步：

- 介面及輸入設定，包括介面語言、候選窗主題、輸入方案設定、網站規則及各項開關；
- 你自行儲存的候選窗主題。

**不會同步**使用者詞典、自訂短語內容、已下載或自訂的輸入方案檔案，以及備份檔案。同步衝突以最後修改為準。完整說明見 [PRIVACY.md](PRIVACY.md)。

## 開發

需要 Node.js 22 以上及 pnpm。

```bash
pnpm install
pnpm engine:fetch
pnpm build
```

然後在 `chrome://extensions` 選擇 `.output/chrome-mv3` 載入。Firefox 請執行 `pnpm build:firefox`，再從 `about:debugging` 載入 `.output/firefox-mv2/manifest.json`。

常用指令：

| 指令 | 用途 |
| --- | --- |
| `pnpm dev` | 開發模式（Chrome） |
| `pnpm build:firefox` | 建置 Firefox（MV2）版本 |
| `pnpm zip` / `pnpm zip:firefox` | 產生 Chrome／Firefox 發布壓縮檔 |
| `pnpm test:unit` | 單元測試 |
| `pnpm test:engine` | 在 Node 執行引擎測試 |
| `pnpm test:fast` / `pnpm test:heavy` | 快速／慢速瀏覽器 e2e 測試 |
| `pnpm compile` | TypeScript 型別檢查 |
| `pnpm version:check` | 檢查版本是否一致 |
| `pnpm metadata:check` | 檢查簡短說明在 `package.json` 與 WXT manifest 是否一致；本機有 `store/listing.md` 時一併核對商店文案 |

較少用的維護工具放在 `scripts/`，檔案開頭有執行方式。

```text
entrypoints/  擴充功能各入口：background、content script、options、popup、sidepanel
src/          引擎橋接、設定、i18n、網站規則及共用邏輯
public/       引擎、內建字典及授權文字
tests/        單元、引擎及瀏覽器 e2e 測試
scripts/      建置、引擎下載及方案資料工具
```

## 更多文件

- [隱私政策](PRIVACY.md)
- [第三方元件授權](THIRD_PARTY_LICENSES.md)

## 授權

本專案以 [AGPL-3.0-or-later](LICENSE) 授權。引擎 [LibreService/my_rime](https://github.com/LibreService/my_rime) 及各輸入方案的授權與署名見 [NOTICE](NOTICE) 及 [第三方元件授權](THIRD_PARTY_LICENSES.md)。
