# 隱私政策（Privacy Policy）

**適用產品：** 流雲輸入法（Liuyun）Chrome / Edge / Firefox 擴充功能
**生效日期：** 2026-12-10
**最後更新：** 2027-01-02

## 一句話

**你打的字、候選字與使用者詞典都只留在你的瀏覽器裡。** 這個擴充功能沒有帳號、沒有分析、
沒有追蹤，也沒有開發者伺服器；只有在「你主動安裝或更新輸入方案」與「你主動開啟設定同步」，
以及「你主動填寫移除後的問卷」時，才會有下列明確的網路連線。

## 1. 我們不收集什麼

我們**不會**收集、上傳、出售或分享：

- 按鍵、組字中的拼音／注音／碼表字串、候選字、選字結果或上屏文字；
- 你在哪些網站輸入過什麼、瀏覽紀錄、剪貼簿內容、密碼或表單資料；
- 裝置指紋、廣告 ID、使用行為分析或當機遙測。

這個擴充功能沒有內建任何分析 SDK、廣告 SDK 或遠端設定服務。

## 2. 留在本機的資料

下列資料存放於瀏覽器的 `storage.local` 或 IndexedDB，只有這個擴充功能能讀取：

| 資料 | 用途 | 位置 |
| --- | --- | --- |
| 設定（啟用狀態、目前方案、已啟用方案、每頁候選數、介面語言、主題、字級、快捷鍵…） | 記住你的偏好 | `storage.local` 的 `settings` |
| 網站規則（每站方案、排除名單、程式碼模式） | 在指定網站套用不同行為 | `settings.siteSchemas`、`settings.blacklist`、`settings.codeModeSites` |
| 自訂方案紀錄與 `.cin` 匯入中繼資料 | 重新載入後仍認得你安裝的方案 | `storage.local` 的 `customSchemas` |
| 方案資料（`@rime-contrib` 的 `.schema.yaml`、`.bin`、字典） | 離線打字與部署 | IndexedDB |
| 使用者詞典（`*.userdb`） | 學習你選過的字詞 | IndexedDB 中的 `/rime` 虛擬檔案系統 |
| 自訂短語（`settings.customPhraseText`、`settings.customPhraseSchemas`，上限 20,000 字） | 套用你的短語 | `storage.local` 的 `settings`；部署時另寫入 `/rime/custom_phrase.txt` |
| 最近部署快照與同步狀態（已部署檔案的名稱與內容、部署鎖、上次同步時間與錯誤訊息） | 加速重新部署、顯示同步狀態 | `storage.local` |
| 候選窗主題與備份 | 外觀與手動備份 | `storage.local`／使用者下載的 JSON |
| 診斷結果 | 在「關於 → 打不出字？」顯示問題 | 頁面記憶體；只有你按「複製」才會離開瀏覽器 |

移除擴充功能會一併刪除上述本機資料；你也可以在設定頁手動清除：在「輸入方案」移除方案、
在「進階」清除詞典、在「進階 → 跨裝置同步」按「清除雲端副本」刪除同步副本，
或使用瀏覽器清除擴充資料。

## 3. 唯一會連線的情況

### 3.1 安裝／更新輸入方案（你主動觸發）

- **方案庫**：未隨擴充內建的方案包，才會從 jsDelivr CDN 下載 `@rime-contrib/*` 的方案檔。
  主機：`cdn.jsdelivr.net`。
- **檢查更新**：查詢 npm registry 上方案的 `dist-tags.latest`。
  主機：`registry.npmjs.org`。
- **自訂方案**：向 GitHub API 與 jsDelivr 取得你指定 repository 的檔案清單與內容。
  主機：`api.github.com`、`data.jsdelivr.com`、`cdn.jsdelivr.net`，以及你貼上的自訂 URL。

這些請求只包含方案名稱、版本、repository 路徑或你貼上的 URL；**不包含**按鍵、候選、詞庫或瀏覽紀錄。
方案庫下載的檔案會以程式內建的 SHA-256 指紋驗證；不在指紋清單中的檔案則採 TOFU（首次下載時記住指紋）。
自訂方案沒有內建指紋，安裝前會明確提醒，改為在首次下載時以 SHA-256 記下指紋（TOFU），
之後同一檔案內容改變時會提示。

### 3.2 設定同步（預設關閉，你主動開啟）

若你在設定頁開啟「跨裝置同步設定」，擴充功能會透過瀏覽器帳號的 `storage.sync` 同步：

- 介面與輸入設定（**包含你自行加入的網站規則網域／網址**，例如排除名單、逐網站方案與程式碼模式網域；不含自訂短語全文、不含使用者詞典）；
- 你儲存的候選窗主題。

同步資料由 Chrome／Edge／Firefox 的帳號服務傳輸與儲存，**不經過開發者伺服器**；開發者無法讀取。
同步內容受該瀏覽器廠商的隱私政策約束。你可以隨時關閉同步，並用「清除雲端副本」刪除遠端副本。

### 3.3 診斷（只在你操作時）

診斷頁會在本機執行檢查，結果只顯示在頁面上。你按「複製報告」或「複製 JSON」時，報告會進入剪貼簿，
可能包含目前分頁的網址與標題、瀏覽器版本與平台、方案與設定摘要（含網站規則與排除名單的網域、
主題、介面語言）、檢查結果與失敗細節；
是否貼給別人或貼到 issue，完全由你決定。擴充功能不會自動上傳診斷報告。

### 3.4 移除後的問卷（你主動填寫才會送出）

移除擴充功能後，Chrome／Edge／Firefox 會依 `runtime.setUninstallURL` 開啟一份
Google 問卷：<https://docs.google.com/forms/d/e/1FAIpQLSc1Mazg8TfAFYAnW2bilh1m5dRG1T5O1iAXSjGXLcIRA7734w/viewform>。

- **只有你按「提交」才會送出回答**；不填寫並提交就不會傳送任何回答，擴充功能不會自動上傳。
  不過開啟 Google 表單頁面時，瀏覽器仍會向 `docs.google.com` 發出請求（Google 會收到你的 IP、
  瀏覽器資訊等一般網頁請求資料）。
- 問卷由 Google Forms 託管（`docs.google.com`），你自願填寫的答案（例如移除原因與意見）
  會傳送給開發者，用來改進流雲輸入法。請不要在自由作答欄填寫你打過的字、網址或其他私人資料。
- Google 也會依其隱私權政策處理表單資料。你可以不填任何選填題，或直接關閉該分頁。

## 4. 權限說明

| 權限 | 為什麼需要 |
| --- | --- |
| `storage` | 儲存設定、網站規則與備份中繼資料 |
| `offscreen`（Chromium） | 在 offscreen document 托管單一 WASM 引擎，避免每個分頁各跑一份 |
| `contextMenus` | 工具列圖示右鍵選單（切中英、快速選單、排除網站） |
| `sidePanel`（Chromium） | 固定顯示「輸入輔助」側邊欄（虛擬鍵盤／符號／方案切換）；不開側邊欄時不執行 |
| `sidebar_action`（Firefox） | 同一組「輸入輔助」側邊欄的 Firefox 原生版本 |
| `alarms` | 跨裝置同步推送失敗後兩分鐘的一次性重試 |
| `<all_urls>`／content script | 在使用者造訪的網頁輸入框攔截按鍵並顯示候選窗；只讀取你正在輸入的欄位內容、選取範圍與頁面網址（用於網站規則），不讀取與輸入無關的頁面內容 |
| `all_frames` | 讓 iframe 內的輸入框也能使用（候選窗會提升到 top frame 繪製） |
| 鍵盤事件 | 在組字時攔截按鍵，避免網站快捷鍵與輸入法衝突；非組字時盡量放行 |

擴充功能不會在 `chrome://`、擴充功能商店、PDF viewer 或瀏覽器網址欄執行。

## 5. 資料保留與刪除

- 本機資料保留到你移除擴充功能或在設定頁清除為止。
- 備份 JSON 由你主動下載，存放位置由你決定；請注意雲端硬碟同步可能備份這個檔案。
- 同步副本保留到你按「清除雲端副本」，或由瀏覽器帳號服務刪除；關閉同步不會自動刪除副本。
- 診斷報告不會被保存；關閉頁面即消失。

## 6. 兒童與敏感資料

本擴充功能不是為兒童設計，也不會主動收集任何年齡、健康、金融或位置資料。
請勿在未經同意的情況下用它處理他人的敏感資訊。

## 7. 政策變更

若連線主機、同步行為或資料種類有實質變更，我們會更新本文件與版本日期，並在 release notes 說明。
重大變更會在擴充功能更新說明中標示。

## 8. 聯絡方式

- 問題與隱私相關請求：<https://github.com/fixicelo/liuyun-ime/issues>
- 原始碼：<https://github.com/fixicelo/liuyun-ime>

---

# Privacy Policy (English)

**Product:** Liuyun Input Method Chrome / Edge / Firefox extension
**Effective date:** 2026-12-10
**Last updated:** 2027-01-02

## In a nutshell

**Everything you type, the candidates, and your user dictionary stay in your browser.** This
extension has no account, no analytics, no tracking, and no developer-operated server. The only
network connections are the specific ones listed below, and they happen only when you explicitly
install or update an input scheme, explicitly enable settings sync, or explicitly fill in the
post-uninstall survey.

## 1. What we do not collect

We **do not** collect, upload, sell, or share:

- keystrokes, the pinyin / zhuyin / code-table strings being composed, candidates, selection
  results, or committed text;
- what you type on which websites, your browsing history, clipboard contents, passwords, or form
  data;
- device fingerprints, advertising IDs, usage analytics, or crash telemetry.

The extension does not bundle any analytics SDK, advertising SDK, or remote configuration service.

## 2. Data kept locally

The following data is stored in the browser's `storage.local` or IndexedDB and can be read only by
this extension:

| Data | Purpose | Location |
| --- | --- | --- |
| Settings (enabled state, current scheme, enabled schemes, candidates per page, interface language, theme, font size, shortcuts, …) | Remember your preferences | `settings` in `storage.local` |
| Site rules (per-site scheme, exclusion list, code mode) | Apply different behavior on specified websites | `settings.siteSchemas`, `settings.blacklist`, `settings.codeModeSites` |
| Custom scheme records and `.cin` import metadata | Recognize your installed schemes after a reload | `customSchemas` in `storage.local` |
| Scheme data (`@rime-contrib` `.schema.yaml`, `.bin`, dictionaries) | Offline typing and deployment | IndexedDB |
| User dictionary (`*.userdb`) | Learn the words you have selected | The `/rime` virtual file system in IndexedDB |
| Custom phrases (`settings.customPhraseText`, `settings.customPhraseSchemas`, 20,000-character limit) | Apply your phrases | `settings` in `storage.local`; on deployment also written to `/rime/custom_phrase.txt` |
| Most recent deployment snapshot and sync status (names and contents of deployed files, deployment lock, last sync time and error message) | Speed up redeployment and show sync status | `storage.local` |
| Candidate window themes and backups | Appearance and manual backup | `storage.local` / JSON files you download |
| Diagnostic results | Show problems under "About → Can't type?" | Page memory; leaves the browser only when you press "Copy" |

Uninstalling the extension deletes the local data listed above. You can also clear data manually on
the settings page: remove schemes in "Input schemes", clear dictionaries in "Advanced", press
"Clear cloud copy" under "Advanced → Cross-device sync" to delete the synced copy, or clear the
extension's data in your browser.

## 3. The only situations where it connects

### 3.1 Installing / updating input schemes (triggered by you)

- **Scheme repository**: only scheme packs not bundled with the extension are downloaded from
  the jsDelivr CDN (`@rime-contrib/*` scheme files).
  Host: `cdn.jsdelivr.net`.
- **Check for updates**: query the scheme's `dist-tags.latest` on the npm registry.
  Host: `registry.npmjs.org`.
- **Custom schemes**: fetch the file list and contents of the repository you specify from the
  GitHub API and jsDelivr.
  Hosts: `api.github.com`, `data.jsdelivr.com`, `cdn.jsdelivr.net`, and any custom URL you paste.

These requests contain only the scheme name, version, repository path, or the URL you pasted; they
**do not** contain keystrokes, candidates, dictionaries, or browsing history.
Files downloaded for the scheme library are verified against built-in SHA-256 fingerprints; files
not in that list use TOFU (trust on first use), with their fingerprints remembered on first download.
Custom schemes have no built-in fingerprints and show an explicit warning before installation;
instead their SHA-256 fingerprints are remembered on first download (TOFU), and you are warned if
the content of the same file changes later.

### 3.2 Settings sync (off by default; enabled by you)

If you turn on "Cross-device settings sync" on the settings page, the extension syncs through your browser
account's `storage.sync`:

- interface and input settings (**including site-rule domains / URLs you added yourself**, such as
  the exclusion list, per-site schemes, and code-mode domains; this does not include the full text
  of custom phrases or the user dictionary);
- candidate window themes you have saved.

Synced data is transmitted and stored by Chrome / Edge / Firefox's account services and **does not
pass through developer servers**; the developer cannot read it. Synced content is subject to the
browser vendor's privacy policy. You can turn sync off at any time and delete the remote copy with
"Clear cloud copy".

### 3.3 Diagnostics (only when you act)

The diagnostics page runs checks locally and displays the results only on the page. When you press
"Copy report" or "Copy JSON", the report goes to your clipboard and may include the current tab's
URL and title, browser version and platform, scheme and settings summary (including site-rule and
exclusion-list domains, theme, and interface language), and check results with failure details. Whether you paste it
elsewhere or into an issue is entirely up to you. The extension does not automatically upload
diagnostic reports.

### 3.4 Post-uninstall survey (sent only if you fill it in and submit)

After you uninstall the extension, Chrome / Edge / Firefox opens a Google survey via
`runtime.setUninstallURL`:
<https://docs.google.com/forms/d/e/1FAIpQLSc1Mazg8TfAFYAnW2bilh1m5dRG1T5O1iAXSjGXLcIRA7734w/viewform>.

- **Answers are sent only when you press "Submit"**; if you do not fill it in and submit, no answers
  are sent, and the extension does not upload anything automatically. Opening the Google Form page
  still makes a request to `docs.google.com` (Google receives your IP address, browser information,
  and other data included in an ordinary web request).
- The survey is hosted by Google Forms (`docs.google.com`). Answers you voluntarily provide (for
  example, reasons for uninstalling and your feedback) are sent to the developer to improve Liuyun
  Input Method. Please do not enter text you have typed, URLs, or other private information in
  free-text fields.
- Google also processes form data under its privacy policy. You may leave any optional question
  blank, or simply close the tab.

## 4. Permissions

| Permission | Why it is needed |
| --- | --- |
| `storage` | Store settings, site rules, and backup metadata |
| `offscreen` (Chromium) | Host a single WASM engine in an offscreen document instead of one per tab |
| `contextMenus` | Toolbar icon right-click menu (toggle Chinese / English, quick menu, exclude site) |
| `sidePanel` (Chromium) | Pin the "Input Assist" sidebar (virtual keyboard / symbols / scheme switching); not used unless the sidebar is open |
| `sidebar_action` (Firefox) | The Firefox-native version of the same "Input Assist" sidebar |
| `alarms` | A one-time retry two minutes after a cross-device sync push fails |
| `<all_urls>` / content script | Intercept keystrokes in input fields on websites you visit and show the candidate window; reads only the content of the field you are typing in, the selection, and the page URL (for site rules); does not read page content unrelated to input |
| `all_frames` | Let input fields inside iframes work too (the candidate window is rendered in the top frame) |
| Keyboard events | Intercept keys during composition to avoid conflicts between site shortcuts and the input method; otherwise let them through as much as possible |

The extension does not run on `chrome://` pages, the extension store, the PDF viewer, or the
browser address bar.

## 5. Data retention and deletion

- Local data is retained until you uninstall the extension or clear it on the settings page.
- Backup JSON is downloaded only by you and stored wherever you choose; note that cloud drive sync
  may back up this file.
- Synced copies are retained until you press "Clear cloud copy" or until the browser account
  service deletes them; turning off sync does not automatically delete the copy.
- Diagnostic reports are not retained; they disappear when you close the page.

## 6. Children and sensitive data

This extension is not designed for children, and it does not actively collect any age, health,
financial, or location data. Do not use it to process other people's sensitive information without
their consent.

## 7. Policy changes

If there are material changes to connection hosts, sync behavior, or types of data, we will update
this document and its version dates and describe the changes in the release notes. Material changes
will be marked in the extension's update notes.

## 8. Contact

- Questions and privacy requests: <https://github.com/fixicelo/liuyun-ime/issues>
- Source code: <https://github.com/fixicelo/liuyun-ime>
