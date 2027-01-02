# 第三方元件與授權

本專案程式碼以 **AGPL-3.0-or-later** 釋出，全文見根目錄 [`LICENSE`](LICENSE)。
這個擴充功能也包含下列第三方元件；散布時請一併保留本文件、`NOTICE` 與 `licenses/` 下的授權全文。

## 引擎與共用資料

| 元件 | 版本／來源 | 授權 | 說明 |
| --- | --- | --- | --- |
| librime WebAssembly 包裝 | `@libreservice/my-rime@0.10.9`（[LibreService/my_rime](https://github.com/LibreService/my_rime)） | AGPL-3.0-or-later | `engine/rime.js`、`engine/rime.wasm`、`engine/worker.js` |
| Rime prelude | [rime/rime-prelude](https://github.com/rime/rime-prelude) | LGPL-3.0 | `default.yaml`、`key_bindings.yaml`、`punctuation.yaml`、`symbols.yaml` 等 |
| Essay | [rime/rime-essay](https://github.com/rime/rime-essay) | LGPL-3.0 | `essay.txt`，詞頻與造句模型的共用資料 |
| 朙月拼音預設 | [rime/rime-luna-pinyin](https://github.com/rime/rime-luna-pinyin) | LGPL-3.0 | 內建方案與 `pinyin.yaml` |
| 方案原始碼 | rime-luna-pinyin、rime-terra-pinyin、rime-quick、rime-stroke、rime-cangjie | 各自上游授權 | 「儲存並部署」重新編譯時使用的 `source/*.dict.yaml` |
| Emoji picker | [emoji-picker-element](https://github.com/nolanlawson/emoji-picker-element) 1.30.2 | Apache-2.0 | 側邊欄「表情」鍵盤；skin tone、分類與搜尋 |
| Emoji 資料 | [emoji-picker-element-data](https://github.com/nolanlawson/emoji-picker-element-data) 1.9.0（資料源自 [emojibase](https://emojibase.dev/)） | Apache-2.0；資料 MIT | `public/emoji-data.json`，離線載入，不連 CDN |
| 簡繁單字表 | [opencc-js](https://github.com/nk2028/opencc-js) 1.4.2 的 `STCharacters` | MIT AND Apache-2.0 | `src/lib/s2t.ts`，查碼時把簡體查詢逐字轉成繁體；只做單字映射 |

## 執行期套件（隨擴充打包）

以下套件由建置工具打包進擴充功能；版本與 `package.json`／`pnpm-lock.yaml` 一致。

| 元件 | 版本／來源 | 授權 | 說明 |
| --- | --- | --- | --- |
| CodeMirror | `codemirror@6.0.2`、`@codemirror/lang-yaml@6.1.4`、`@codemirror/state@6.7.6`、`@codemirror/theme-one-dark@6.1.3`（[codemirror/dev](https://github.com/codemirror/dev)） | MIT | 進階設定內的 Rime YAML 編輯器 |
| YAML | [`yaml@2.9.1`](https://github.com/eemeli/yaml) | ISC | 解析候選窗主題與方案設定 |
| micro-plum | [`@libreservice/micro-plum@0.2.3`](https://github.com/LibreService/micro_plum) | LGPL-3.0-or-later | 解析 Plum 配方與自訂方案來源 |
| js-yaml | [`js-yaml@4.3.3`](https://github.com/nodeca/js-yaml) | MIT | micro-plum 的執行期依賴 |
| luaparse | [`luaparse@0.3.1`](https://github.com/fstirlitz/luaparse) | MIT | micro-plum 的執行期依賴 |

> `js-yaml` 維持在 4.x：`@libreservice/micro-plum@0.2.3` 的 peer dependency 是 `^4.1.0`，
> 在該套件支援 5.x 前不要單獨升到 major 版本。

## 方案庫（部分隨擴充內建，其餘按需下載）

下表版本與 `src/lib/schema-packs.ts` 一致。`luna-pinyin`、`terra-pinyin`、`double-pinyin`、
`wubi`、`pinyin-simp`、`cangjie`、`quick`、`bopomofo` 八個方案包隨擴充內建，由
`scripts/prepare-engine.mjs` 解出並釘選 SHA-256；其餘方案包在安裝時按需下載，每個檔案下載後
都以 SHA-256 驗證。授權文字以各 npm 套件與上游 repository 為準。

| 方案包 | 版本 | 授權 | 方案 id |
| --- | --- | --- | --- |
| `@rime-contrib/luna-pinyin` | 0.1.1 | LGPL-3.0-only | luna_pinyin、luna_pinyin_fluency、luna_quanpin |
| `@rime-contrib/terra-pinyin` | 0.1.1 | LGPL-3.0-only | terra_pinyin |
| `@rime-contrib/double-pinyin` | 0.1.1 | GPL-3.0-only | double_pinyin、double_pinyin_abc、double_pinyin_flypy、double_pinyin_mspy、double_pinyin_pyjj |
| `@rime-contrib/wubi` | 0.1.2 | LGPL-3.0-only | wubi86、wubi_pinyin、wubi_trad |
| `@rime-contrib/pinyin-simp` | 0.1.1 | Apache-2.0 | pinyin_simp |
| `@rime-contrib/cangjie` | 0.1.3 | LGPL-3.0-only | cangjie5、cangjie5_express |
| `@rime-contrib/quick` | 0.1.1 | LGPL-3.0-only | quick5 |
| `@rime-contrib/scj` | 0.1.1 | GPL-3.0-only | scj6 |
| `@rime-contrib/array` | 0.1.2 | GPL-3.0-only | array30、array30_wsymbols、array30_query |
| `@rime-contrib/stroke` | 0.1.3 | LGPL-3.0-only | stroke |
| `@rime-contrib/bopomofo` | 0.1.1 | LGPL-3.0-only | bopomofo、bopomofo_express |
| `@rime-contrib/combo-pinyin` | 0.1.1 | GPL-3.0-only | combo_pinyin、combo_pinyin_10、combo_pinyin_8、combo_pinyin_9 |
| `@rime-contrib/middle-chinese` | 0.1.1 | GPL-3.0-only | zyenpheng、sampheng |
| `@rime-contrib/ipa` | 0.1.1 | LGPL-3.0-only | ipa_xsampa、ipa_yunlong |
| `@rime-contrib/wugniu` | 0.1.1 | GPL-3.0-only | wugniu_lopha、wugniu |
| `@rime-contrib/soutzoe` | 0.1.1 | GPL-3.0-only | soutzoe |
| `@rime-contrib/stenotype` | 0.1.1 | GPL-3.0-only | stenotype |
| `@rime-contrib/cantonese` | 0.1.5 | CC-BY-4.0 | jyut6ping3、jyut6ping3_ipa |
| [CanCLID/rime-loengfan](https://github.com/CanCLID/rime-loengfan) | `987ac95` | CC-BY-4.0 | loengfan.schema.yaml、loengfan.dict.yaml（`cantonese` 包的兩分反查詞典） |
| [rime/rime-array](https://github.com/rime/rime-array) | `65cada6` | GPL-3.0-only | array30_main.dict.yaml、array30_query.schema.yaml、array30_query.dict.yaml、array30_wsymbols.schema.yaml、array30_wsymbols.dict.yaml（補齊 `array` 包的查詢與符號子方案） |
| [rime/rime-cantonese](https://github.com/rime/rime-cantonese) | `72d3589`（2026.12.25） | CC-BY-4.0 | symbols_cantonese.yaml（補齊 `cantonese` 包的粵語標點與符號） |

粵語拼音方案（`cantonese`）以 CC-BY-4.0 釋出；散布或改作時請保留
[rime/rime-cantonese](https://github.com/rime/rime-cantonese) 的署名。`loengfan`
兩分詞典取自 [CanCLID/rime-loengfan](https://github.com/CanCLID/rime-loengfan)
（CC-BY-4.0）；粵語標點與符號取自官方 [rime/rime-cantonese](https://github.com/rime/rime-cantonese)
的 2026.12.25 版本，由 `cantonese` 方案包一併下載。行列 30 的查詢、符號子方案
及主詞典來源取自官方 [rime/rime-array](https://github.com/rime/rime-array)
（GPL-3.0-only），由 `array` 方案包一併下載。

## 授權全文

擴充功能建置後，`licenses/` 目錄會包含：

- `AGPL-3.0.txt`
- `LGPL-3.0.txt`
- `GPL-3.0.txt`
- `Apache-2.0.txt`
- `MIT.txt`（Codemirror、js-yaml、luaparse、opencc-js 等 MIT 元件）
- `ISC.txt`（yaml）
- `CC-BY-4.0.txt`

原始碼 repository 的對應位置是 [`public/licenses/`](public/licenses/)。

## 重新產生引擎與 notices

```bash
pnpm engine:fetch --force
```

`scripts/prepare-engine.mjs` 會重新產生 `public/engine/THIRD_PARTY_NOTICES.txt`；
方案庫清單異動時，請同步更新本文件與 `src/lib/schema-packs.ts` 的 `license` 欄位。
