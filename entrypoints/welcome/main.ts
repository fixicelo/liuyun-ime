import { browser } from 'wxt/browser';
import { callEngine } from '../../src/lib/engine-client';
import {
  CANDIDATE_PRESETS,
  normalizeCandidateTheme,
  paletteCssVars,
  resolvePalette,
  resolveUiMode,
  type CandidatePreset,
} from '../../src/lib/candidate-theme';
import {
  createCandidateWindow,
  renderCandidateWindow,
  type CandidateWindowRefs,
} from '../../src/lib/candidate-window';
import {
  CONTROL_PANEL_CSS,
  createControlPanel,
  type ControlPanel,
  type PanelState,
} from '../../src/lib/control-panel';
import {
  SCHEMA_CATALOG,
  SCHEMA_PACKS,
  formatBytes,
  packFileUrl,
  packSchemas,
  resolvePackInstall,
  schemaMeta,
  schemaPack,
  tagRank,
  type SchemaMeta,
  type SchemaPack,
} from '../../src/lib/schema-catalog';
import { listInstalledMeta, saveInstalled, type StoredSchemaFile } from '../../src/lib/schema-store';
import { verifySchemaFile } from '../../src/lib/integrity';
import { resolveLanguage, translateDom, translateText } from '../../src/lib/i18n';
import { toSimplified } from '../../src/lib/i18n-zh-hans';
import { shortcutKeyLabels } from '../../src/lib/shortcut-display';
import { siblingStoreUrl } from '../../src/lib/sibling-links';
import {
  getSettings,
  schemaLabel as catalogSchemaLabel,
  updateSettings,
  type RimeSettings,
} from '../../src/lib/settings';
import './style.css';

type Language = 'zh-Hant' | 'zh-Hans' | 'en';
// 首次安裝的線性引導：home（選輸入方案）→ style（候選窗外觀，可略過）→
// guide（step by step 教人開 popup／控制面板）→ 開始打字或安裝後 done。
type Phase = 'home' | 'style' | 'guide' | 'done';

interface RimeResult {
  state?: number;
  committed?: string;
  head?: string;
  body?: string;
  tail?: string;
  page?: number;
  isLastPage?: boolean;
  highlighted?: number;
  selectLabels?: string[];
  candidates?: { text: string; comment?: string }[];
}

const content = document.querySelector<HTMLElement>('#welcome-content')!;
const later = document.querySelector<HTMLButtonElement>('#welcome-later')!;
const languageSwitch = document.querySelector<HTMLElement>('#welcome-language')!;

const MAX_WINDOW_SCHEMES = SCHEMA_CATALOG.length;

/** 下載檔案（fetch → arrayBuffer）整段共用同一個逾時，body 卡住也會失敗。 */
async function fetchAssetWithTimeout(
  url: string,
  ms = 30000,
): Promise<{ response: Response; data: ArrayBuffer }> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, ms);
  try {
    const response = await fetch(url, { cache: 'force-cache', signal: controller.signal });
    const data = await response.arrayBuffer();
    return { response, data };
  } catch (error) {
    if (timedOut) throw new Error(`請求逾時（${Math.round(ms / 1000)} 秒）`);
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

const PRESET_EN: Record<CandidatePreset, string> = {
  follow: 'Follow UI',
  luna: 'Luna',
  ink: 'Ink',
  paper: 'Paper',
  celadon: 'Celadon',
  indigo: 'Indigo',
  contrast: 'High contrast',
};

const TAG_LABEL: Record<string, { zh: string; en: string }> = {
  音碼: { zh: '音碼', en: 'Phonetic' },
  形碼: { zh: '形碼', en: 'Shape-based' },
  雙拼: { zh: '雙拼', en: 'Double pinyin' },
  並擊: { zh: '並擊', en: 'Chorded' },
  古音: { zh: '古音', en: 'Middle Chinese' },
  音標: { zh: '音標', en: 'Phonetic notation' },
  方言: { zh: '方言', en: 'Dialects' },
  其他: { zh: '其他', en: 'Other' },
};

let phase: Phase = 'home';
let selected = new Set<string>();
let primary = '';
let detail = 'luna_pinyin';
let query = '';
let settings: RimeSettings | null = null;
let activeSchema = '';
let language: Language = 'zh-Hant';
/** 瀏覽器實際指派的開關快捷鍵；空字串＝被衝突丟掉或這個瀏覽器沒有 commands API。 */
let toggleShortcut = '';
let installing = false;
/** 正在執行「直接開始打字」等離場動作，避免連點重複寫入。 */
let busy = false;
let installTotal = 0;
let installDone = 0;
let progressLabel = '';
let error = '';
let installedSignature = '';
const installedPacks = new Set<string>();
let previewRefs: CandidateWindowRefs | null = null;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let pendingPatch: Partial<RimeSettings> = {};

const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

function systemIme(): string {
  if (isMac) return 'ABC';
  return tr('英文（美國）', 'English (US)');
}

const TOGGLE_COMMAND = 'toggle-rime';

/** 快捷鍵 → <kbd> 標籤；role=img 讓讀屏讀完整鍵名。 */
function shortcutKeysHtml(shortcut: string): string {
  const html = shortcutKeyLabels(shortcut, isMac)
    .map((label) => `<kbd>${escapeHtml(label)}</kbd>`)
    .join(isMac ? '' : '<span class="key-plus" aria-hidden="true">+</span>');
  return `<span class="shortcut-keys" role="img" aria-label="${escapeHtml(shortcut)}">${html}</span>`;
}

/**
 * manifest 的 suggested_key 只是建議：Chrome 遇到衝突會默默丟掉。要顯示就
 * 顯示瀏覽器實際指派的鍵（chinese-find onboarding 的做法），沒有就整句不寫。
 */
async function readToggleShortcut(): Promise<string> {
  try {
    const commands = (await browser.commands?.getAll?.()) ?? [];
    return commands.find((command) => command.name === TOGGLE_COMMAND)?.shortcut?.trim() ?? '';
  } catch {
    // 沒有 commands API（或不允許查）的環境：不顯示快捷鍵。
    return '';
  }
}

function tr(zh: string, en: string): string {
  if (language === 'en') return en;
  if (language === 'zh-Hans') return toSimplified(zh);
  return zh;
}

/** 資料字串（方案名、標籤）只在簡體介面轉換；英文／繁體保持原樣。 */
function zh(text: string): string {
  return language === 'zh-Hans' ? toSimplified(text) : text;
}

/** 方案名等字典字串按介面語言轉換：en 查翻譯、zh-Hans 簡化、zh-Hant 原樣。 */
function schemaLabel(id: string): string {
  return translateText(catalogSchemaLabel(id), language);
}

/** 英文用逗號分隔清單，繁／簡保持頓號。 */
function listSep(): string {
  return language === 'en' ? ', ' : '、';
}

/**
 * 動態句子：先依介面語言轉換樣板（zh-Hant／zh-Hans／en），再代入 `{name}`
 * 這類插值。插值本身不經過 toSimplified，方案名等專有名詞因此在簡體介面
 * 保持原樣；插值一律由呼叫端先 escapeHtml。
 */
function tf(zhHant: string, en: string, vars: Record<string, string | number>): string {
  return tr(zhHant, en).replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : match,
  );
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char] ?? char);
}

function packTag(packId: string): string {
  const schemas = packSchemas(packId);
  const primarySchema = schemas.find((schema) => schema.kind === 'primary') ?? schemas[0];
  return primarySchema?.tag || '其他';
}

function packPrimarySchema(packId: string): string {
  const schemas = packSchemas(packId);
  return (schemas.find((schema) => schema.kind === 'primary') ?? schemas[0])?.id ?? '';
}

function selectedPacks(): SchemaPack[] {
  return SCHEMA_PACKS.filter((pack) => selected.has(pack.id));
}

/** 下載計畫：把依賴去重，回傳實際要下載的 pack（不含內建）。 */
function installPlanPacks(): SchemaPack[] {
  const ordered = new Map<string, SchemaPack>();
  for (const packId of selected) {
    for (const pack of resolvePackInstall(packId)?.packs ?? []) ordered.set(pack.id, pack);
  }
  return [...ordered.values()];
}

function pendingInstallPacks(): SchemaPack[] {
  return installPlanPacks().filter((pack) => !installedPacks.has(pack.id));
}

function selectedDownloadSize(): number {
  return pendingInstallPacks().reduce((total, pack) => total + pack.size, 0);
}

function signature(): string {
  return `${[...selected].sort().join('|')}::${primary}`;
}

function pickLanguage(loaded: RimeSettings | null): Language {
  // 引導頁預設用繁體中文，新安裝的 'auto' 不像其他介面一樣跟隨瀏覽器語言。
  // 使用者在右上角明確選過語言（存入 settings.language）之後才跟隨該選擇。
  if (!loaded || loaded.language === 'auto') return 'zh-Hant';
  return resolveLanguage(loaded.language);
}

function primaryLabel(): string {
  return primary ? schemaLabel(primary) : tr('尚未選擇', 'Not selected');
}

function kindLabel(schema: SchemaMeta): string {
  if (schema.kind === 'primary') return tr('主要', 'Primary');
  if (schema.kind === 'variant') return tr('變體', 'Variant');
  return tr('輔助', 'Auxiliary');
}

function downloadSizeForPack(packId: string): number {
  return resolvePackInstall(packId)?.size ?? 0;
}

function dependencyLabels(pack: SchemaPack): string[] {
  return pack.dependencies
    .map((id) => packPrimarySchema(id))
    .filter((id): id is string => Boolean(id))
    .map((id) => schemaLabel(id));
}

/* ------------------------------------------------------------------ */
/* markup                                                              */
/* ------------------------------------------------------------------ */


/** 英文別名：id 本身已涵蓋 pinyin／bopomofo／quick／cangjie／wubi，
 *  這裡補上 id 看不出來的常用叫法（例如注音的「zhuyin」）。 */
const SCHEMA_SEARCH_ALIASES: Record<string, string> = {
  bopomofo: 'zhuyin',
  bopomofo_express: 'zhuyin',
  scj6: 'quick cangjie',
  stroke: 'wubi stroke',
  jyut6ping3: 'cantonese',
  jyut6ping3_ipa: 'cantonese',
  pinyin_simp: 'simplified jianpin',
};

function schemeRow(schema: SchemaMeta): string {
  const isPrimary = primary === schema.id;
  const rawSearch = [
    schema.label,
    translateText(schema.label, 'en'),
    schema.id,
    schema.hint,
    translateText(schema.hint, 'en'),
    schema.tag,
    schema.description,
    translateText(schema.description, 'en'),
    schemaLabel(packPrimarySchema(schema.packId)),
    SCHEMA_SEARCH_ALIASES[schema.id] ?? '',
  ]
    .join(' ')
    .toLowerCase();
  // 簡繁折疊：把搜尋字串的同義簡體也存進來，令「简体」「简化」都找得到
  // 「袖珍簡化字拼音」等方案；原本的繁體字串也保留，兩邊都搜得到。
  const search = `${rawSearch} ${toSimplified(rawSearch)}`;
  return `<li>
    <button type="button" class="schema-row${isPrimary ? ' is-primary' : ''}" data-pick-schema="${schema.id}" data-pack="${schema.packId}" data-search="${escapeHtml(search)}">
      <span class="schema-name">${escapeHtml(schemaLabel(schema.id))}</span>
      ${schema.kind === 'primary' ? '' : `<span class="schema-kind">${kindLabel(schema)}</span>`}
    </button>
  </li>`;
}

function seriesCard(pack: SchemaPack): string {
  const schemas = packSchemas(pack.id);
  if (schemas.length === 0) return '';
  const cover = schemas.find((schema) => schema.kind === 'primary') ?? schemas[0]!;
  const isSelected = selected.has(pack.id);
  const isDetail = schemaMeta(detail)?.packId === pack.id;
  const isPrimaryPack = schemaMeta(primary)?.packId === pack.id;
  const open = isSelected || isDetail;
  const size = pack.builtin ? tr('內建', 'Built-in') : formatBytes(downloadSizeForPack(pack.id));
  return `<section class="series${isSelected ? ' is-selected' : ''}${isDetail ? ' is-detail' : ''}${open ? ' is-open' : ''}" data-series="${pack.id}">
    <div class="series-head">
      <label class="check">
        <input type="checkbox" data-toggle-pack="${pack.id}" aria-label="${escapeHtml(`${tr('安裝', 'Install')} ${schemaLabel(cover.id)}`)}" ${isSelected ? 'checked' : ''} ${installing ? 'disabled' : ''} />
        <span class="check-box" aria-hidden="true"></span>
      </label>
      <button class="series-title" type="button" data-detail-pack="${pack.id}" ${installing ? 'disabled' : ''}>
        <span class="series-name">${escapeHtml(schemaLabel(cover.id))}</span>
        ${pack.id === 'luna-pinyin' ? `<span class="series-alias">${tr('漢語拼音', 'Hanyu Pinyin')}</span>` : ''}
        ${isPrimaryPack ? `<em class="chip chip-primary">${tr('主要', 'Primary')}</em>` : ''}
        <span class="series-meta">${schemas.length === 1 ? tr('1 個方案', '1 scheme') : `${schemas.length} ${tr('個方案', 'schemes')}`} · ${size}</span>
        <span class="series-caret" aria-hidden="true">›</span>
      </button>
    </div>
    <ul class="schema-rows" role="list">${schemas.map(schemeRow).join('')}</ul>
  </section>`;
}

function listHtml(): string {
  const ordered = SCHEMA_PACKS
    .map((pack, index) => ({ pack, index, tag: packTag(pack.id) }))
    .sort((a, b) => tagRank(a.tag) - tagRank(b.tag) || a.index - b.index);
  let html = '';
  let openGroup = '';
  for (const { pack, tag } of ordered) {
    if (tag !== openGroup) {
      if (openGroup) html += '</section>';
      const label = TAG_LABEL[tag] ?? TAG_LABEL['其他']!;
      html += `<section class="list-group" data-group="${escapeHtml(tag)}"><h3 class="list-group-title">${escapeHtml(tr(label.zh, label.en))}</h3>`;
      openGroup = tag;
    }
    html += seriesCard(pack);
  }
  if (openGroup) html += '</section>';
  return html;
}

function detailHtml(): string {
  const schema = detail ? schemaMeta(detail) : undefined;
  if (!schema) {
    return `<aside class="detail" aria-label="${tr('方案說明', 'Scheme details')}"><p class="detail-empty">${tr('點一個方案看內容。', 'Select a scheme to see its details.')}</p></aside>`;
  }
  const pack = schemaPack(schema.packId);
  if (!pack) return '';
  const schemas = packSchemas(pack.id);
  const deps = dependencyLabels(pack);
  const isPrimary = primary === schema.id;
  const hint = !isPrimary && selected.has(pack.id)
    ? (schema.kind === 'aux'
      ? tr('輔助方案不能設為主要。', 'An auxiliary scheme cannot be primary.')
      : tr('按「設為主要」切換。', 'Use “Set primary” to switch.'))
    : '';
  const tag = TAG_LABEL[schema.tag];
  const tagText = tag ? tr(tag.zh, tag.en) : zh(schema.tag || kindLabel(schema));
  return `<aside class="detail" aria-label="${tr('方案預覽', 'Scheme preview')}">
    <span class="detail-caption">${tr('預覽', 'PREVIEW')}</span>
    <div class="detail-head">
      <span class="detail-tag">${escapeHtml(tagText)}</span>
      ${!isPrimary && selected.has(pack.id) && schema.kind !== 'aux' ? `<button class="detail-primary" type="button" data-set-primary="${schema.id}">${tr('設為主要', 'Set primary')}</button>` : ''}
    </div>
    <h2>${escapeHtml(schemaLabel(schema.id))}</h2>
    <p>${escapeHtml(translateText(schema.description || schema.hint || '', language))}</p>
    <dl>
      <div><dt>${tr('內含', 'Includes')}</dt><dd>${schemas.map((item) => escapeHtml(schemaLabel(item.id))).join(listSep())}</dd></div>
      ${deps.length ? `<div><dt>${tr('相依', 'Requires')}</dt><dd>${deps.map(escapeHtml).join(listSep())}</dd></div>` : ''}
      <div><dt>${tr('版本', 'Version')}</dt><dd>${escapeHtml(pack.version)}</dd></div>
    </dl>
    ${schema.warnings.length ? `<p class="detail-warning">${schema.warnings.map((warning) => escapeHtml(translateText(warning, language))).join(' ')}</p>` : ''}
    ${hint ? `<p class="detail-hint">${hint}</p>` : ''}
  </aside>`;
}

/** 第一步摘要顯示下載量；介面風格頁的安裝按鈕已帶同樣數字，不重複。 */
function selectionStatus(includeSize = true): string {
  if (selected.size === 0) {
    return tf('沿用目前方案：{name} · 免下載', 'Keeping current scheme: {name} · no download', {
      name: escapeHtml(schemaLabel(settings?.schema || 'luna_pinyin')),
    });
  }
  const summary = tf(
    '已選 <strong>{count}</strong> 個方案 · 主要：<strong>{name}</strong>',
    'Selected <strong>{count}</strong> scheme{plural} · Primary: <strong>{name}</strong>',
    {
      count: selected.size,
      name: escapeHtml(primaryLabel()),
      plural: selected.size === 1 ? '' : 's',
    },
  );
  if (!includeSize) return summary;
  const bytes = selectedDownloadSize();
  return `${summary} · ${bytes ? tr(`需下載 ${formatBytes(bytes)}`, `Download ${formatBytes(bytes)}`) : tr('免下載', 'No download')}`;
}

function countText(): string {
  return tr(`${MAX_WINDOW_SCHEMES} 個方案`, `${MAX_WINDOW_SCHEMES} schemes`);
}

function installLabel(): string {
  if (selected.size === 0) return tr('請先選方案', 'Choose a scheme first');
  if (installedSignature && installedSignature === signature()) return tr('開始打字', 'Start typing');
  const packs = pendingInstallPacks();
  const bytes = packs.reduce((total, pack) => total + pack.size, 0);
  if (packs.length === 0) {
    return tf('啟用{name}並開始', 'Enable {name} and start', {
      name: escapeHtml(primaryLabel()),
    });
  }
  if (packs.length === 1) {
    return tf('安裝{name}（{size}）並開始', 'Install {name} ({size}) and start', {
      name: escapeHtml(schemaLabel(packPrimarySchema(packs[0]!.id))),
      size: formatBytes(bytes),
    });
  }
  return tf('安裝 {count} 個方案（{size}）並開始', 'Install {count} schemes ({size}) and start', {
    count: packs.length,
    size: formatBytes(bytes),
  });
}

/** 引導最後一步的主要動作：內建方案可直接開始，選了下載方案才是「安裝並開始」。 */
function startLabel(): string {
  return tr('開始打字', 'Start typing');
}

function selectionNeedsDownload(): boolean {
  return pendingInstallPacks().length > 0;
}

/** 目前選的方案是不是「已經啟用中的同一個」；是就不用再寫設定。 */
function selectionIsActive(): boolean {
  if (!settings?.enabled || !primary) return false;
  if (primary !== settings.schema) return false;
  return (settings.enabledSchemas ?? []).includes(primary);
}

function primaryActionLabel(): string {
  if (selectionNeedsDownload()) return installLabel();
  if (!selected.size || !primary) return startLabel();
  if (selectionIsActive()) return startLabel();
  return tf('啟用{name}並開始打字', 'Enable {name} and start typing', {
    name: escapeHtml(primaryLabel()),
  });
}

/** 沒選方案時沿用已啟用的方案；只有安裝進行中才停用 CTA。 */
function actionDisabled(): boolean {
  return installing;
}

/** 引導最後一步的 CTA：需要下載才安裝，否則直接開始。 */
function primaryAction(): void {
  if (actionDisabled()) return;
  if (selectionNeedsDownload()) {
    void beginInstall();
    return;
  }
  void startTyping();
}

const QUICK_PICKS: Record<string, { pack: string; alias: string }[]> = {
  'zh-tw': [
    { pack: 'bopomofo', alias: '注音（ㄅㄆㄇ）' },
    { pack: 'luna-pinyin', alias: '漢語拼音' },
    { pack: 'quick', alias: '速成' },
    { pack: 'cantonese', alias: '粵語拼音' },
  ],
  'zh-hk': [
    { pack: 'quick', alias: '速成' },
    { pack: 'cantonese', alias: '粵語拼音' },
    { pack: 'luna-pinyin', alias: '漢語拼音' },
    { pack: 'bopomofo', alias: '注音（ㄅㄆㄇ）' },
  ],
  'zh-cn': [
    { pack: 'luna-pinyin', alias: '漢語拼音' },
    { pack: 'double-pinyin', alias: '雙拼' },
    { pack: 'wubi', alias: '五筆' },
    { pack: 'bopomofo', alias: '注音（ㄅㄆㄇ）' },
  ],
};

function quickPicks(): { pack: string; alias: string }[] {
  const lang = (navigator.language || '').toLowerCase();
  const key = lang.startsWith('zh-hk')
    ? 'zh-hk'
    : lang.startsWith('zh-cn') || lang.startsWith('zh-hans') || lang === 'zh'
      ? 'zh-cn'
      : 'zh-tw';
  return QUICK_PICKS[key] ?? QUICK_PICKS['zh-tw']!;
}

function quickPickChips(): string {
  return quickPicks()
    .map(({ pack, alias }) => {
      const schemaId = packPrimarySchema(pack);
      const meta = schemaId ? schemaMeta(schemaId) : undefined;
      if (!meta) return '';
      const active = selected.has(pack);
      const showLabel = !alias.includes(meta.label);
      return `<button type="button" class="quick-pick${active ? ' is-active' : ''}" data-quick-pack="${escapeHtml(pack)}" aria-pressed="${active}" title="${escapeHtml(tr('可多選；再按一次取消', 'Multi-select; click again to remove'))}"><strong>${escapeHtml(translateText(alias, language))}</strong>${showLabel ? `<span>${escapeHtml(schemaLabel(meta.id))}</span>` : ''}</button>`;
    })
    .join('');
}

/**
 * 第一屏：預設安裝後朙月拼音已經可用，這裡只說明「現在就能打字」。
 * 主要動作是「下一步」到候選窗外觀（可選），再下一步到 popup 教學頁。
 */
function readyCard(): string {
  const enabled = settings?.enabled !== false;
  const name = schemaLabel(settings?.schema || 'luna_pinyin');
  const heading = enabled
    ? tf('{name}已啟用', '{name} is enabled', { name: escapeHtml(name) })
    : tr('流雲目前停用', 'Liuyun is turned off');
  const body = enabled
    ? tr('可以直接在任何網頁打字。', 'You can type on any web page right now.')
    : tf(
      '完成引導時會重新啟用「{name}」。',
      'Finishing the guide turns {name} back on.',
      { name: escapeHtml(name) },
    );
  const systemHint = isMac
    ? tr('系統輸入法請切到 ABC／英文。', 'Switch the system input source to ABC / English first.')
    : tr('系統輸入法請切到英文（美國）。', 'Switch the system input source to English (US) first.');
  const shortcutHint = toggleShortcut
    ? tf('按 {keys} 可開關流雲。', 'Press {keys} to switch Liuyun on or off.', {
      keys: shortcutKeysHtml(toggleShortcut),
    })
    : '';
  // popup 是「中／英、方案、字形、標點、字寬」的捷徑入口；第一次使用的
  // 畫面要明確告訴使用者它存在。
  const toolbarHint = tr(
    '工具列圖示（在擴充功能選單裡）可開啟控制面板：中／英、輸入方案、字形、標點、字寬。',
    'The Liuyun icon in your toolbar (or extensions menu) opens the control panel: Chinese / English, input scheme, script, punctuation, and width.',
  );
  return `<section class="card hero${enabled ? '' : ' is-off'}" aria-labelledby="welcome-title">
      <div class="hero-body">
        <div class="hero-head">
          <span class="hero-mark" aria-hidden="true">${enabled ? '✓' : '–'}</span>
          <div class="hero-copy">
            <h1 id="welcome-title">${heading}</h1>
            <p class="hero-lead">${body}</p>
          </div>
        </div>
        <ul class="ready-facts" role="list">
          <li>${systemHint}</li>
          ${shortcutHint ? `<li><span>${shortcutHint}</span></li>` : ''}
          <li><span>${toolbarHint}</span></li>
        </ul>
        ${language === 'en' ? `<label class="hero-mode">
          <input type="checkbox" id="welcome-default-ascii"${settings?.defaultAsciiMode ? ' checked' : ''} />
          <span>
            <strong>${tr('預設用英文模式打字', 'Start pages in English mode')}</strong>
            <small>${tr('每次開啟頁面先用英文；按 Shift 可切回中文。之後可在設定更改。', 'Every page starts in English mode. Press Shift to switch to Chinese. You can change this later in Settings.')}</small>
          </span>
        </label>` : ''}
        <p class="hero-privacy">${tr('你打的字不會上傳；只有安裝或更新方案時才連線。', 'What you type is never uploaded; it connects only when installing or updating schemes.')}</p>
        <div class="hero-actions">
          <button class="btn primary" type="button" id="welcome-next-hero" data-wizard-next>${tr('下一步', 'Next')}</button>
          <button class="btn" type="button" id="welcome-choose">${tr('換輸入方案', 'Choose a scheme')}</button>
        </div>
      </div>
    </section>`;
}

/**
 * 「工具列圖示 → 控制面板」圖解。第一次用的人未必知道網址列右邊的拼圖圖示
 * 在哪，也不知道 popup 裡有中／英、字形、標點這些常駐設定；所以用一張
 * 跨平台通用的瀏覽器工具列示意圖，再放上真正的控制面板（同一個元件、同一份 CSS）。
 */
function guideCard(footer = ''): string {
  const icon = browser.runtime.getURL('/icon/icon.svg');
  const puzzleSvg = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.5 11H19V7a2 2 0 0 0-2-2h-4V3.5a2.5 2.5 0 0 0-5 0V5H4a2 2 0 0 0-2 2v4h1.5a2.5 2.5 0 0 0 0 5H2v4a2 2 0 0 0 2 2h4v-1.5a2.5 2.5 0 0 1 5 0V22h4a2 2 0 0 0 2-2v-4h1.5a2.5 2.5 0 0 0 0-5Z" /></svg>';
  const pinSvg = '<svg viewBox="0 0 24 24" aria-hidden="true"><g transform="rotate(45 12 12)"><path d="M12 17v5" /><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z" /></g></svg>';
  const navSvg = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 6.5 9 12l5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg>'
    + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9.5 6.5 15 12l-5.5 5.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg>'
    + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.5 12a7.5 7.5 0 1 1-2.3-5.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" /><path d="M19.6 4.4V10h-5.6" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg>';
  const lockSvg = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-9a2 2 0 0 0-2-2h-1V6a5 5 0 0 0-5-5Zm-3 8V6a3 3 0 1 1 6 0v3H9Z" /></svg>';
  const starSvg = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m12 3.7 2.6 5.3 5.9.9-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.9z" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" /></svg>';
  const dotsSvg = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="1.6" fill="currentColor" /><circle cx="12" cy="12" r="1.6" fill="currentColor" /><circle cx="12" cy="19" r="1.6" fill="currentColor" /></svg>';

  return `<section class="card tour" id="welcome-tour" aria-labelledby="welcome-tour-title">
    <div class="card-head">
      <div>
        <h2 id="welcome-tour-title">${tr('工具列上的流雲圖示，就是控制面板', 'The Liuyun icon in your toolbar is the control panel')}</h2>
        <p>${tr(
          '中／英、輸入方案、字形、標點、字寬——不用打開設定頁，按一下就能換。',
          'Chinese / English, input scheme, script, punctuation and width — no settings page needed.',
        )}</p>
      </div>
    </div>
    <div class="card-body tour-body">
      <div class="tour-grid">
        <div class="tour-story">
          <div class="tour-chrome">
            <div class="tour-tabs" aria-hidden="true">
              <span class="tour-tab"><img src="${icon}" alt="" width="13" height="13" />${tr('流雲輸入法', 'Liuyun')}</span>
            </div>
            <div class="tour-bar">
              <span class="tour-nav" aria-hidden="true">${navSvg}</span>
              <span class="tour-address" aria-hidden="true">${lockSvg}<span>example.com</span></span>
              <span class="tour-tool" aria-hidden="true">${starSvg}</span>
              <span class="tour-tool tour-puzzle is-target" aria-hidden="true">${puzzleSvg}<b class="tour-cue">1</b></span>
              <span class="tour-tool tour-rime" aria-hidden="true"><img src="${icon}" alt="" width="17" height="17" /><b class="tour-cue">3</b></span>
              <span class="tour-sep" aria-hidden="true"></span>
              <a class="tour-tool tour-sibling" href="${siblingStoreUrl('chinese-find', navigator.userAgent)}" target="_blank" rel="noopener noreferrer"
                aria-label="${tr('作者的另一個擴充功能：繁簡易搜（開新分頁到商店）', 'Another extension by the author: Chinese-Find (opens the store in a new tab)')}"
                title="${tr('作者的另一個擴充功能：繁簡易搜', 'Another extension by the author: Chinese-Find')}">
                <img src="${browser.runtime.getURL('/third-party/chinese-find.png')}" alt="" width="17" height="17" />
              </a>
              <a class="tour-tool tour-sibling" href="${siblingStoreUrl('pinyin-annotator', navigator.userAgent)}" target="_blank" rel="noopener noreferrer"
                aria-label="${tr('作者的另一個擴充功能：拼音標註工具（開新分頁到商店）', 'Another extension by the author: Pinyin Annotator (opens the store in a new tab)')}"
                title="${tr('作者的另一個擴充功能：拼音標註工具', 'Another extension by the author: Pinyin Annotator')}">
                <img src="${browser.runtime.getURL('/third-party/pinyin-annotator.png')}" alt="" width="17" height="17" />
              </a>
              <span class="tour-tool" aria-hidden="true">${dotsSvg}</span>
            </div>
            <div class="tour-menu" aria-hidden="true">
              <div class="tour-menu-title">${tr('擴充功能', 'Extensions')}</div>
              <div class="tour-menu-row">
                <img src="${icon}" alt="" width="20" height="20" />
                <span class="tour-menu-name">${tr('流雲輸入法', 'Liuyun')}</span>
                <span class="tour-pin is-target">${pinSvg}<b class="tour-cue">2</b></span>
              </div>
            </div>
          </div>
          <ol class="tour-steps">
            <li><span class="tour-step-num">1</span><span>${tr(
              '按網址列右邊的<strong>拼圖圖示</strong>，打開擴充功能選單。',
              'Click the <strong>puzzle-piece icon</strong> at the right end of the address bar to open the extensions menu.',
            )}</span></li>
            <li><span class="tour-step-num">2</span><span>${tr(
              '在選單裡找到「流雲輸入法」，按右邊的<strong>圖釘</strong>釘到工具列。',
              'Find “Liuyun” in the menu and click the <strong>pin</strong> to keep its icon on the toolbar.',
            )}</span></li>
            <li><span class="tour-step-num">3</span><span>${tr(
              '之後按工具列上的<strong>流雲圖示</strong>，打開的就是控制面板。',
              'From then on, click the <strong>Liuyun icon</strong> in the toolbar to open the control panel.',
            )}</span></li>
          </ol>
          <p class="tour-more">${tr(
            '「更多設定 →」還有候選窗外觀、網站規則、快捷鍵與輸入方案管理。',
            '“More settings →” also leads to the candidate window look, site rules, key bindings and scheme management.',
          )}</p>
          <div class="tour-promo">
            <span class="tour-promo-label">${tr('作者的其他擴充功能', 'More extensions by the author')}</span>
            <div class="tour-promo-links">
              <a class="tour-promo-link" href="${siblingStoreUrl('chinese-find', navigator.userAgent)}" target="_blank" rel="noopener noreferrer">
                <img src="${browser.runtime.getURL('/third-party/chinese-find.png')}" alt="" width="28" height="28" />
                <span>
                  <strong>${tr('繁簡易搜', 'Chinese-Find')}</strong>
                  <small>${tr('輸入一次，繁體、簡體、異體都找得到。', 'Type once; find Traditional, Simplified and variant forms.')}</small>
                </span>
              </a>
              <a class="tour-promo-link" href="${siblingStoreUrl('pinyin-annotator', navigator.userAgent)}" target="_blank" rel="noopener noreferrer">
                <img src="${browser.runtime.getURL('/third-party/pinyin-annotator.png')}" alt="" width="28" height="28" />
                <span>
                  <strong>${tr('拼音標註工具', 'Pinyin Annotator')}</strong>
                  <small>${tr('在網頁漢字上標註拼音或注音。', 'Add Hanyu Pinyin or Zhuyin readings to web pages.')}</small>
                </span>
              </a>
            </div>
          </div>
        </div>
        <div class="tour-panel">
          <span class="tour-panel-label">${tr('控制面板（預覽）', 'CONTROL PANEL (PREVIEW)')}</span>
          <div id="welcome-panel-preview" class="tour-panel-frame" aria-hidden="true" inert></div>
          <p class="tour-panel-note">${tr(
            '按工具列上的流雲圖示，彈出的就是這個 popup；「更多設定 →」會到設定頁。',
            'This is the popup you get from the toolbar icon; “More settings →” opens the settings page.',
          )}</p>
        </div>
      </div>
      ${footer}
    </div>
  </section>`;
}

function schemesView(): string {
  return `${readyCard()}
    <section class="card" id="welcome-picker" aria-labelledby="welcome-schemes-title">
      <div class="card-head">
        <div>
          <h2 id="welcome-schemes-title">${tr('換輸入方案', 'Choose an input scheme')}</h2>
          <p>${tr('常用方案多數已內建，免下載即可使用；其他方案可按需要下載。', 'Most popular schemes are built in and need no download; others can be downloaded as needed.')}</p>
        </div>
      </div>
      <div class="card-body">
        <div class="quick-picks" role="group" aria-label="${tr('常用方案（可多選）', 'Common schemes (multi-select)')}">
          <span class="quick-label">${tr('常用', 'Common')}</span>
          ${quickPickChips()}
          <span class="quick-hint">${tr('可多選', 'multi-select')}</span>
        </div>
        <div class="search-row">
          <div class="search-box">
            <input id="welcome-search" type="search" autocomplete="off" spellcheck="false"
              placeholder="${tr('搜尋方案…', 'Search schemes…')}"
              aria-label="${tr('搜尋輸入方案', 'Search input schemes')}" value="${escapeHtml(query)}" />
          </div>
          <span class="welcome-count" id="welcome-count">${countText()}</span>
        </div>
        <div class="picker">
          <div class="picker-list">
            <div class="listbox" id="welcome-series" role="group" aria-label="${tr('選擇要安裝的輸入方案', 'Choose input schemes to install')}">
              ${listHtml()}
            </div>
            <p class="welcome-empty" id="welcome-empty" hidden>${tr('找不到符合的方案，換個關鍵字試試。', 'No matching scheme. Try another keyword.')}</p>
          </div>
          ${detailHtml()}
        </div>
        ${errorBlock()}
        <footer class="page-foot">
          <p class="foot-status" id="welcome-status-foot">${selectionStatus()}</p>
          <div class="foot-actions">
            <button class="btn primary next-btn" type="button" id="welcome-next" data-wizard-next>${tr('下一步', 'Next')}</button>
          </div>
        </footer>
      </div>
    </section>`;
}

function styleView(): string {
  const theme = settings?.candidateTheme;
  return `<section class="card">
      <div class="card-head">
        <div>
          <h2 id="welcome-style-title">${tr('候選窗外觀（可選）', 'Candidate window look (optional)')}</h2>
          <p>${tr('不影響打字，之後也能改。', 'Does not affect typing; you can change it later.')}</p>
        </div>
      </div>
      <div class="card-body">
        <div class="style-picker">
          <div class="style-left">
            <div class="theme-list" role="group" aria-label="${tr('候選窗配色', 'Candidate window palettes')}">
              ${CANDIDATE_PRESETS.map((preset) => {
                const light = preset.palette.light;
                const label = language === 'en' ? PRESET_EN[preset.id] : zh(preset.label);
                return `<button type="button" class="theme-option" data-preset="${preset.id}" aria-pressed="${theme?.preset === preset.id}" title="${escapeHtml(preset.hint)}">
                  <span class="theme-swatch" style="--sw-back:${light.back};--sw-hi:${light.hilitedBack}" aria-hidden="true"></span>
                  <span>${escapeHtml(label)}</span>
                </button>`;
              }).join('')}
            </div>
            <fieldset class="font-box">
              <legend>${tr('候選字', 'Candidate text')}</legend>
              <div class="font-row layout-row">
                <span class="layout-label">${tr('排列', 'Layout')}</span>
                <div class="layout-choice" role="group" aria-label="${tr('候選排列', 'Candidate layout')}">
                  <button type="button" data-layout-value="horizontal" aria-pressed="${settings?.candidateLayout !== 'vertical'}">${tr('橫向', 'Horizontal')}</button>
                  <button type="button" data-layout-value="vertical" aria-pressed="${settings?.candidateLayout === 'vertical'}">${tr('直向', 'Vertical')}</button>
                </div>
                <span></span>
              </div>
              <div class="font-row">
                <label for="welcome-font-size">${tr('字級', 'Size')}</label>
                <input id="welcome-font-size" type="range" min="12" max="18" step="1" value="${settings?.fontSize ?? 14}" />
                <output id="welcome-font-size-value">${settings?.fontSize ?? 14}px</output>
              </div>
              <div class="font-row">
                <label for="welcome-font-family">${tr('字型', 'Family')}</label>
                <input id="welcome-font-family" type="text" list="welcome-font-options" value="${escapeHtml(theme?.fontFamily ?? '')}"
                  placeholder="${tr('留空＝跟隨介面', 'Empty = follow UI')}" spellcheck="false" />
                <datalist id="welcome-font-options">
                  <option value="system-ui, -apple-system, 'PingFang TC', sans-serif"></option>
                  <option value="'Noto Sans TC', 'Microsoft JhengHei', sans-serif"></option>
                  <option value="'Songti TC', 'Noto Serif TC', serif"></option>
                  <option value="ui-monospace, 'SFMono-Regular', Menlo, monospace"></option>
                </datalist>
              </div>
            </fieldset>
          </div>
          <div class="style-right">
            <span class="preview-caption">${tr('候選窗預覽', 'CANDIDATE WINDOW')}</span>
            <div id="welcome-preview-host"></div>
            <p class="preview-note">${tr('真正的候選窗；調整會即時套用。', 'The real candidate window; changes apply live.')}</p>
          </div>
        </div>
        ${errorBlock()}
        <footer class="page-foot">
          <p class="foot-status">${selectionStatus(false)}</p>
          <div class="foot-actions">
            <button class="btn ghost" type="button" id="welcome-back">${tr('返回', 'Back')}</button>
            <button class="btn primary next-btn" type="button" id="welcome-next" data-wizard-next>${tr('下一步', 'Next')}</button>
          </div>
        </footer>
      </div>
    </section>`;
}

/** 最後一步：step by step 教人把流雲釘到工具列並打開 popup；按鈕才真正開始。 */
function guideView(): string {
  const footer = `<footer class="page-foot">
    <p class="foot-status">${selectionStatus(false)}</p>
    <div class="foot-actions">
      <button class="btn ghost" type="button" id="welcome-back">${tr('返回', 'Back')}</button>
      <button class="btn primary next-btn" type="button" id="welcome-finish"${actionDisabled() ? ' disabled' : ''}>${primaryActionLabel()}</button>
    </div>
  </footer>`;
  return guideCard(footer);
}

function progressView(): string {
  const percent = installTotal > 0 ? Math.min(100, Math.round((installDone / installTotal) * 100)) : 0;
  return `<section class="card"><div class="progress-card" role="status" aria-live="polite">
    <h1>${tr('正在安裝…', 'Installing…')}</h1>
    <p>${escapeHtml(primaryLabel())}${installTotal > 0 ? ` · ${tr('共', 'total')} ${formatBytes(installTotal)}` : ''}</p>
    <div class="progress-track"><span style="width:${percent}%"></span></div>
    <p class="progress-label"><span>${escapeHtml(progressLabel)}</span><span>${percent}%</span></p>
    <p class="progress-hint">${tr('安裝完成前請不要關閉這個分頁。', 'Keep this tab open until installation finishes.')}</p>
  </div></section>`;
}

function doneView(): string {
  const name = schemaLabel(activeSchema);
  return `<section class="card"><div class="done-card">
    <div class="done-head">
      <div class="done-mark" aria-hidden="true">✓</div>
      <div>
        <h1 id="welcome-title">${tr('可以開始了', 'You are ready')}</h1>
        <p>${tf('「{name}」已安裝並啟用。', '“{name}” is installed and enabled.', {
          name: escapeHtml(schemaLabel(activeSchema)),
        })}</p>
      </div>
    </div>
    <dl class="done-summary">
      <div><dt>${tr('主要方案', 'Primary scheme')}</dt><dd>${escapeHtml(name)}</dd></div>
      <div><dt>${tr('系統輸入法', 'System input source')}</dt><dd>${escapeHtml(systemIme())}</dd></div>
    </dl>
    <p class="done-note">${tr('網址列、chrome:// 與 PDF 檢視器不支援。', 'The address bar, chrome://, and the PDF viewer are not supported.')}</p>
    <footer class="page-foot">
      <p class="foot-status">${tr('之後可在工具列的控制面板或設定頁調整。', 'You can change this later in the toolbar panel or settings.')}</p>
      <div class="foot-actions">
        <button class="btn ghost" type="button" id="welcome-settings" title="${escapeHtml(tr('開啟設定頁；輸入法尚未啟用時，會先啟用目前方案再前往。', 'Opens the settings page; if the IME is not enabled yet, the current scheme is enabled first.'))}">${tr('開啟設定（會一併啟用輸入法）', 'Open settings (also enables the IME)')}</button>
        <button class="btn primary" type="button" id="welcome-close" title="${escapeHtml(tr('關閉這個引導分頁；瀏覽器不允許關閉時，會改開設定頁。', 'Closes this guide tab; if the browser blocks it, the settings page opens instead.'))}">${tr('完成', 'Done')}</button>
      </div>
    </footer>
  </div></section>`;
}

function errorBlock(): string {
  if (!error) return '';
  const reload = error.includes('另一個仍開著')
    ? ` <button class="text-link" type="button" id="welcome-reload">${tr('重新載入擴充', 'Reload extension')}</button>`
    : '';
  return `<p class="welcome-error" role="alert">${escapeHtml(error)}${reload}</p>`;
}

/* ------------------------------------------------------------------ */
/* render + wiring                                                     */
/* ------------------------------------------------------------------ */

/** 介面主題跟隨 settings.theme；auto 交由 resolveUiMode 跟隨系統。 */
function applyUiTheme(): void {
  document.documentElement.dataset.theme = resolveUiMode(settings?.theme ?? 'auto');
}

function render(): void {
  document.documentElement.lang = language;
  document.title = tr('流雲輸入法', 'Liuyun');
  const languageLabel = tr('介面語言', 'Interface language');
  languageSwitch.setAttribute('aria-label', languageLabel);
  languageSwitch.title = languageLabel;
  languageSwitch.querySelectorAll<HTMLButtonElement>('[data-language]').forEach((button) => {
    const active = button.dataset.language === language;
    button.classList.toggle('is-active', active);
    button.setAttribute('aria-pressed', String(active));
  });
  applyUiTheme();
  later.hidden = phase === 'done';
  later.disabled = installing;
  later.textContent = tr('關閉', 'Close');
  later.title = tr(
    '關閉這個引導分頁；瀏覽器不允許關閉時，會改開設定頁。設定不會被改動。',
    'Close this guide tab; if the browser blocks it, the settings page opens instead. Settings are left unchanged.',
  );

  if (installing) {
    content.innerHTML = progressView();
  } else if (phase === 'home') {
    content.innerHTML = schemesView();
  } else if (phase === 'style') {
    content.innerHTML = styleView();
  } else if (phase === 'guide') {
    content.innerHTML = guideView();
  } else {
    content.innerHTML = doneView();
  }

  wire();
  if (phase === 'home' && !installing) {
    applyFilter();
    scrollSelectedIntoView();
  }
  if (phase === 'style' && !installing) mountPreview();
  if (phase === 'guide' && !installing) mountPanelPreview();
  // 品牌、語言選單等靜態文案不在 tr() 內，整頁按介面語言翻譯。
  translateDom(document.body, language);
}

function wire(): void {
  content.querySelectorAll<HTMLButtonElement>('#welcome-reload').forEach((button) => {
    button.addEventListener('click', () => browser.runtime.reload());
  });

  if (phase === 'home' && !installing) {
    const search = content.querySelector<HTMLInputElement>('#welcome-search');
    search?.addEventListener('input', () => {
      query = search.value;
      applyFilter();
    });
    content.querySelector<HTMLInputElement>('#welcome-default-ascii')?.addEventListener('change', (event) => {
      persist({ defaultAsciiMode: (event.currentTarget as HTMLInputElement).checked });
    });
    content.querySelectorAll<HTMLInputElement>('[data-toggle-pack]').forEach((input) => {
      input.addEventListener('change', () => togglePack(input.dataset.togglePack ?? '', input.checked));
    });
    content.querySelectorAll<HTMLButtonElement>('[data-pick-schema]').forEach((button) => {
      button.addEventListener('click', () => {
        const schemaId = button.dataset.pickSchema;
        if (!schemaId) return;
        pickSchema(schemaId);
      });
    });
    content.querySelectorAll<HTMLButtonElement>('[data-detail-pack]').forEach((button) => {
      button.addEventListener('click', () => {
        const packId = button.dataset.detailPack;
        if (!packId) return;
        selectPack(packId);
      });
    });
    content.querySelectorAll<HTMLButtonElement>('[data-quick-pack]').forEach((button) => {
      button.addEventListener('click', () => {
        const packId = button.dataset.quickPack;
        if (!packId) return;
        // 常用 chips 是可加可減的多選：已選就取消（若它是主要，fallback 到
        // 其他已選），未選就加入並設為主要；不會清掉其他已選方案。
        const added = toggleQuickPack(packId);
        if (added) {
          requestAnimationFrame(() => {
            content.querySelector<HTMLElement>(`[data-series="${packId}"]`)?.scrollIntoView({ block: 'nearest' });
          });
        }
      });
    });
    content.querySelectorAll<HTMLButtonElement>('[data-set-primary]').forEach((button) => {
      button.addEventListener('click', () => {
        const schemaId = button.dataset.setPrimary;
        if (schemaId) setPrimary(schemaId);
      });
    });
    // 首屏的兩個「下一步」（狀態卡與頁尾）都前往候選窗外觀（可選）。
    content.querySelectorAll<HTMLElement>('[data-wizard-next]').forEach((button) => {
      button.addEventListener('click', () => {
        phase = 'style';
        render();
      });
    });
    content.querySelector('#welcome-choose')?.addEventListener('click', () => {
      content.querySelector<HTMLElement>('#welcome-picker')?.scrollIntoView({ block: 'start' });
      content.querySelector<HTMLInputElement>('#welcome-search')?.focus();
    });
  }

  if (phase === 'style' && !installing) {
    content.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((button) => {
      button.addEventListener('click', () => {
        if (!settings) return;
        const preset = button.dataset.preset as CandidatePreset | undefined;
        if (!preset) return;
        const next = normalizeCandidateTheme({ ...settings.candidateTheme, preset, overrides: {} });
        content.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((item) => {
          item.setAttribute('aria-pressed', String(item === button));
        });
        persist({ candidateTheme: next });
      });
    });
    content.querySelectorAll<HTMLButtonElement>('[data-layout-value]').forEach((button) => {
      button.addEventListener('click', () => {
        const value = button.dataset.layoutValue === 'vertical' ? 'vertical' : 'horizontal';
        if (!settings || settings.candidateLayout === value) return;
        content.querySelectorAll<HTMLButtonElement>('[data-layout-value]').forEach((item) => {
          item.setAttribute('aria-pressed', String(item === button));
        });
        persist({ candidateLayout: value });
      });
    });
    const size = content.querySelector<HTMLInputElement>('#welcome-font-size');
    const sizeValue = content.querySelector<HTMLOutputElement>('#welcome-font-size-value');
    size?.addEventListener('input', () => {
      const value = Math.min(18, Math.max(12, Number(size.value) || 14));
      if (sizeValue) sizeValue.textContent = `${value}px`;
      persist({ fontSize: value });
    });
    const family = content.querySelector<HTMLInputElement>('#welcome-font-family');
    family?.addEventListener('input', () => {
      if (!settings) return;
      persist({ candidateTheme: { ...settings.candidateTheme, fontFamily: family.value } });
    });
    content.querySelector('#welcome-back')?.addEventListener('click', () => {
      phase = 'home';
      render();
    });
    content.querySelector('#welcome-next')?.addEventListener('click', () => {
      phase = 'guide';
      render();
    });
  }

  if (phase === 'guide' && !installing) {
    content.querySelector('#welcome-back')?.addEventListener('click', () => {
      phase = 'style';
      render();
    });
    content.querySelector('#welcome-finish')?.addEventListener('click', () => primaryAction());
  }

  if (phase === 'done') {
    content.querySelector('#welcome-settings')?.addEventListener('click', () => void leaveToSettings());
    const closeButton = content.querySelector<HTMLButtonElement>('#welcome-close');
    closeButton?.addEventListener('click', () => {
      closeButton.disabled = true;
      void closeTabOrLeaveToSettings().finally(() => {
        // 分頁成功關閉時這裡不會再被看見；fallback 導向設定頁時同理。
        closeButton.disabled = false;
      });
    });
  }
}

/* ------------------------------------------------------------------ */
/* selection                                                           */
/* ------------------------------------------------------------------ */

/** 點方案列：只選這一個，並把它設為主要。這是最常用的路徑，一次點擊完成。 */
function selectPack(packId: string): void {
  const schemaId = packPrimarySchema(packId);
  if (!schemaId) return;
  selected = new Set([packId]);
  primary = schemaId;
  detail = schemaId;
  render();
}

/**
 * 「常用」chip 的多選切換：已選就取消，未選就加入並設為主要。
 * 回傳 true 代表這次是「加入」，呼叫端可據此把清單捲到該方案。
 */
function toggleQuickPack(packId: string): boolean {
  const schemaId = packPrimarySchema(packId);
  if (!schemaId) return false;
  if (selected.has(packId)) {
    selected.delete(packId);
    // 取消的是主要方案時，改由其他已選方案接手；全部取消就沿用手上
    // 已啟用的方案（selectionStatus 會提示）。
    if (schemaMeta(primary)?.packId === packId) {
      const fallbackPack = [...selected][0];
      primary = fallbackPack ? packPrimarySchema(fallbackPack) : '';
      detail = primary || settings?.schema || 'luna_pinyin';
    }
    render();
    return false;
  }
  selected.add(packId);
  primary = schemaId;
  detail = schemaId;
  render();
  return true;
}

/** 多選時，把右側正在看的方案設為主要；平常點方案列就已經是主要，不需要這一步。 */
function setPrimary(schemaId: string): void {
  const schema = schemaMeta(schemaId);
  if (!schema || schema.kind === 'aux') return;
  selected.add(schema.packId);
  primary = schemaId;
  detail = schemaId;
  render();
}

/** 勾選框：在已選的主要方案之外，再多裝幾個。 */
function togglePack(packId: string, checked: boolean): void {
  if (!packId) return;
  if (checked) {
    selected.add(packId);
    if (!primary || !schemaMeta(primary)) {
      primary = packPrimarySchema(packId);
      detail = primary;
    } else {
      detail = packPrimarySchema(packId) || detail;
    }
  } else {
    selected.delete(packId);
    if (schemaMeta(primary)?.packId === packId) {
      const next = [...selected][0];
      primary = next ? packPrimarySchema(next) : '';
      detail = primary || detail;
    }
    if (detail && schemaMeta(detail)?.packId === packId) {
      detail = primary || packPrimarySchema([...selected][0] ?? '') || 'luna_pinyin';
    }
  }
  render();
}

/** 點某個方案（含變體）：只選它所屬的方案；非輔助方案會直接成為主要。 */
function pickSchema(schemaId: string): void {
  const schema = schemaMeta(schemaId);
  if (!schema) return;
  selected = new Set([schema.packId]);
  detail = schemaId;
  primary = schema.kind === 'aux' ? packPrimarySchema(schema.packId) : schemaId;
  render();
}

/* ------------------------------------------------------------------ */
/* search                                                              */
/* ------------------------------------------------------------------ */

function applyFilter(): void {
  const needle = query.trim().toLowerCase();
  // 輸入簡體時也要命中仍用繁體顯示的方案名／說明。
  const foldedNeedle = toSimplified(needle);
  const count = content.querySelector<HTMLElement>('#welcome-count');
  const empty = content.querySelector<HTMLElement>('#welcome-empty');
  const list = content.querySelector<HTMLElement>('#welcome-series');
  let shown = 0;
  content.querySelectorAll<HTMLElement>('.series').forEach((series) => {
    let rowShown = 0;
    series.querySelectorAll<HTMLElement>('.schema-row').forEach((row) => {
      const haystack = row.dataset.search ?? '';
      const hit = !needle || haystack.includes(needle) || haystack.includes(foldedNeedle);
      const item = row.closest('li');
      if (item) item.hidden = !hit;
      if (hit) rowShown += 1;
    });
    series.hidden = rowShown === 0;
    if (needle) {
      series.classList.add('is-open');
    } else {
      const open = series.classList.contains('is-selected') || series.classList.contains('is-detail');
      series.classList.toggle('is-open', open);
    }
    shown += rowShown;
  });
  content.querySelectorAll<HTMLElement>('.list-group').forEach((group) => {
    group.hidden = ![...group.querySelectorAll<HTMLElement>('.series')].some((series) => !series.hidden);
  });
  if (count) {
    if (needle) {
      count.textContent = tr(`顯示 ${shown}／${MAX_WINDOW_SCHEMES} 個方案`, `Showing ${shown} of ${MAX_WINDOW_SCHEMES} schemes`);
    } else {
      count.textContent = countText();
    }
  }
  if (empty) empty.hidden = shown > 0;
  if (list) list.hidden = shown === 0;
}

/** 點了下方的方案後，清單不要跳回頂端；把選中的那一列帶進視野。 */
function scrollSelectedIntoView(): void {
  const list = content.querySelector<HTMLElement>('#welcome-series');
  const chosen = content.querySelector<HTMLElement>('.series.is-selected:not([hidden])');
  if (!list || !chosen) return;
  const listRect = list.getBoundingClientRect();
  const rowRect = chosen.getBoundingClientRect();
  if (rowRect.top < listRect.top) {
    list.scrollTop -= listRect.top - rowRect.top + 12;
  } else if (rowRect.bottom > listRect.bottom) {
    list.scrollTop += rowRect.bottom - listRect.bottom + 12;
  }
}

/* ------------------------------------------------------------------ */
/* candidate previews                                                  */
/* ------------------------------------------------------------------ */

function paintPreview(): void {
  if (!previewRefs || !settings) return;
  const theme = settings.candidateTheme;
  const palette = resolvePalette(theme, resolveUiMode(settings.theme));
  for (const [name, value] of Object.entries(paletteCssVars(palette))) {
    previewRefs.panel.style.setProperty(name, value);
  }
  previewRefs.panel.style.setProperty('--cw-radius', `${theme.radius}px`);
  previewRefs.panel.style.setProperty('--cw-spacing', `${theme.spacing}px`);
  renderCandidateWindow(previewRefs, {
    head: '',
    body: 'ni hao',
    tail: '',
    page: 0,
    isLastPage: false,
    highlighted: 0,
    selectLabels: ['1', '2', '3', '4', '5'],
    candidates: [
      { text: '你好', comment: 'ni hao' },
      { text: '你', comment: 'ni' },
      { text: '擬', comment: 'ni' },
      { text: '泥', comment: 'ni' },
      { text: '逆', comment: 'ni' },
    ],
    language,
    schemaName: schemaLabel(primary || settings.schema),
  }, {
    layout: settings.candidateLayout,
    showComments: settings.showComments,
    fontSize: settings.fontSize,
    fontFamily: theme.fontFamily,
  });
  previewRefs.panel.dataset.open = 'true';
  previewRefs.bar.hidden = false;
}

function mountPreview(): void {
  const host = content.querySelector<HTMLElement>('#welcome-preview-host');
  if (!host) return;
  const shadow = host.attachShadow({ mode: 'open' });
  const override = document.createElement('style');
  override.textContent = ':host { all: initial; } .panel { position: static !important; display: block !important; width: fit-content; max-width: 100%; }';
  previewRefs = createCandidateWindow(shadow);
  shadow.append(override);
  paintPreview();
}

/* ------------------------------------------------------------------ */
/* toolbar control-panel preview                                      */
/* ------------------------------------------------------------------ */

/** 導覽用的 popup 預覽：同一個 createControlPanel、同一份 CSS，按鈕全部 no-op。 */
function mountPanelPreview(): void {
  const host = content.querySelector<HTMLElement>('#welcome-panel-preview');
  if (!host) return;
  if (!document.getElementById('welcome-panel-css')) {
    const style = document.createElement('style');
    style.id = 'welcome-panel-css';
    style.textContent = CONTROL_PANEL_CSS;
    document.head.append(style);
  }
  const panel: ControlPanel = createControlPanel({
    onMode: () => undefined,
    onSchema: () => undefined,
    onOption: () => undefined,
    onPageSize: () => undefined,
    onFooter: () => undefined,
    onEnable: () => undefined,
    onAssist: () => undefined,
    onAddSchema: () => undefined,
    onStatusAction: () => undefined,
  });
  host.replaceChildren(panel.root);
  panel.update(panelPreviewState(), resolveUiMode(settings?.theme ?? 'auto'));
}

function panelPreviewState(): PanelState {
  const current = settings?.schema || 'luna_pinyin';
  const ids = (settings?.enabledSchemas ?? [current]).filter((id) => schemaMeta(id)?.kind !== 'aux');
  if (!ids.includes(current)) ids.unshift(current);
  return {
    asciiMode: false,
    currentSchema: current,
    schemas: [...new Set(ids)],
    // 跟 popup 一樣把字形換成 simplification 選項，控制面板的常用選項才會齊。
    options: { ...(settings?.options ?? {}), simplification: settings?.hanziforms !== 'trad' },
    pageSize: settings?.pageSize ?? 7,
    supports: schemaMeta(current)?.switches ?? ['ascii_punct', 'full_shape', 'simplification'],
    enabled: true,
    status: { state: 'ready', label: tr('可以打中文', 'Ready to type Chinese') },
    version: `v${browser.runtime.getManifest().version}`,
    language,
  };
}

/* ------------------------------------------------------------------ */
/* settings persistence                                                */
/* ------------------------------------------------------------------ */

function persist(patch: Partial<RimeSettings>): void {
  if (!settings) return;
  settings = { ...settings, ...patch };
  pendingPatch = { ...pendingPatch, ...patch };
  paintPreview();
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const payload = pendingPatch;
    pendingPatch = {};
    void updateSettings(payload).catch((reason) => {
      // 寫入失敗時畫面上的調整其實沒存進去：payload 放回待寫佇列（期間
      // 又有新調整的話以新值為準），並重繪讓 errorBlock 顯示失敗，
      // 之後的 persist／flushSettings 才有機會重試。
      pendingPatch = { ...payload, ...pendingPatch };
      error = tr(`儲存設定失敗：${String(reason)}`, `Failed to save settings: ${String(reason)}`);
      render();
    });
  }, 160);
}

async function flushSettings(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = undefined;
  const payload = pendingPatch;
  pendingPatch = {};
  if (Object.keys(payload).length === 0) return;
  try {
    await updateSettings(payload);
  } catch (reason) {
    // 與 persist 的 debounce 寫入同一套規則：失敗不能靜默——payload 放回
    // 待寫佇列供重試、重繪顯示錯誤，再丟回給呼叫端決定是否繼續離場。
    pendingPatch = { ...payload, ...pendingPatch };
    error = tr(`儲存設定失敗：${String(reason)}`, `Failed to save settings: ${String(reason)}`);
    render();
    throw reason;
  }
}

/* ------------------------------------------------------------------ */
/* install                                                             */
/* ------------------------------------------------------------------ */

async function activatePrimary(): Promise<void> {
  const current = await getSettings();
  const primaryIds = selectedPacks()
    .map((pack) => packPrimarySchema(pack.id))
    .filter((id): id is string => Boolean(id));
  // 合併而不是取代：朙月拼音預設就是啟用的，第一次改裝其他方案時不能把它
  // 從 enabledSchemas 踢掉，否則使用者失去原本可直接打的方案。
  const enabled = [...new Set([primary, ...(current.enabledSchemas ?? []), ...primaryIds])]
    .filter((id): id is string => Boolean(id));
  await updateSettings({ onboarded: true, enabled: true, schema: primary, enabledSchemas: enabled });
  await callEngine('setIME', { schema: primary }).catch(() => undefined);
  activeSchema = primary;
}

/**
 * 「開始打字」：引導最後一步的出口。不下載時只要把目前選到的方案寫進設定
 * （跟已啟用方案相同時就只標記 onboarded），然後沿用既有的
 * closeTabOrLeave 邏輯關掉引導分頁。
 */
async function startTyping(): Promise<void> {
  if (installing || busy) return;
  busy = true;
  try {
    await flushSettings();
    const current = settings ?? (await getSettings());
    const wanted = primary || current.schema || 'luna_pinyin';
    const patch: Partial<RimeSettings> = { onboarded: true };
    // 使用者已明確停用（enabled:false）時，只有按下「開始」才重新啟用；
    // 載入歡迎頁本身不會自動打開。
    if (!current.enabled) patch.enabled = true;
    if (selected.size > 0 && (wanted !== current.schema || !(current.enabledSchemas ?? []).includes(wanted))) {
      const primaryIds = selectedPacks()
        .map((pack) => packPrimarySchema(pack.id))
        .filter((id): id is string => Boolean(id));
      patch.schema = wanted;
      patch.enabledSchemas = [...new Set([wanted, ...(current.enabledSchemas ?? []), ...primaryIds])];
    }
    const next = await updateSettings(patch);
    settings = next;
    activeSchema = next.schema;
    await callEngine('setIME', { schema: next.schema }).catch(() => undefined);
  } catch (reason) {
    error = tr(`無法開始打字：${String(reason)}`, `Could not start typing: ${String(reason)}`);
    render();
    return;
  } finally {
    busy = false;
  }
  await closeTabOrLeaveToSettings();
}

async function beginInstall(): Promise<void> {
  if (installing || selected.size === 0) return;
  if (!primary) primary = packPrimarySchema([...selected][0] ?? 'luna-pinyin');
  error = '';
  // 安裝失敗時回到使用者按下按鈕的那一屏（首屏或外觀頁），不要一律丟到外觀頁。
  const origin: Phase = phase;

  if (installedSignature && installedSignature === signature()) {
    installing = true;
    render();
    try {
      await flushSettings();
      await activatePrimary();
      installedSignature = signature();
      installing = false;
      phase = 'done';
      render();
    } catch (reason) {
      installing = false;
      error = tr(`切換方案失敗：${String(reason)}`, `Failed to switch scheme: ${String(reason)}`);
      render();
    }
    return;
  }

  const packs = pendingInstallPacks();
  installTotal = packs.reduce((total, pack) => total + pack.size, 0);
  installDone = 0;
  progressLabel = tr('準備中…', 'Preparing…');
  installing = true;
  render();

  try {
    await flushSettings();
    let totalFiles = 0;
    for (const pack of packs) totalFiles += pack.files.length;
    let doneFiles = 0;

    for (const pack of packs) {
      const files: StoredSchemaFile[] = [];
      for (const file of pack.files) {
        progressLabel = tr(
          `下載 ${file.name}（${doneFiles + 1}／${totalFiles}）`,
          `Downloading ${file.name} (${doneFiles + 1}/${totalFiles})`,
        );
        render();
        const url = packFileUrl(pack, file);
        const { response, data } = await fetchAssetWithTimeout(url);
        if (!response.ok) throw new Error(`${file.name}: HTTP ${response.status}`);
        const integrity = await verifySchemaFile(url, data);
        if (!integrity.ok) throw new Error(tr(`${file.name} 校驗失敗`, `${file.name} failed integrity check`));
        files.push({ name: file.name, data });
        doneFiles += 1;
        installDone += file.size;
      }
      progressLabel = tf('部署 {name}…', 'Deploying {name}…', {
        name: schemaLabel(packPrimarySchema(pack.id)),
      });
      render();
      await saveInstalled({
        id: pack.id,
        name: pack.id,
        version: pack.version,
        files,
        schemaIds: pack.schemaIds,
        installedAt: Date.now(),
      });
      await callEngine('installStoredSchema', { id: pack.id });
      installedPacks.add(pack.id);
    }

    if (packs.length > 0) {
      // 安裝只是把檔案寫進引擎；新字典（例如 loengfan）要等部署才會編譯。
      // 不做這步，按完「安裝並開始」打粵拼會沒有候選。
      progressLabel = tr('編譯字典…', 'Compiling dictionaries…');
      render();
      await callEngine('deploy', {});
    }

    await activatePrimary();
    installedSignature = signature();
    installing = false;
    phase = 'done';
    render();
  } catch (reason) {
    installing = false;
    const message = String(reason);
    error = message.includes('VersionError')
      ? tr(
        '安裝失敗：另一個流雲設定分頁正在使用方案資料庫。請關閉其他流雲設定分頁，或按下面的按鈕重新載入擴充。',
        'Install failed: another Liuyun settings tab is using the schema database. Close other Liuyun settings tabs, or reload the extension below.',
      )
      : tr(`安裝失敗：${message}`, `Install failed: ${message}`);
    phase = origin;
    render();
  }
}

/* ------------------------------------------------------------------ */
/* exits                                                               */
/* ------------------------------------------------------------------ */

/** 引導頁離場後要去的地方：關不掉分頁時的 fallback，以及「開啟設定」。 */
function settingsUrl(): string {
  return browser.runtime.getURL('/options.html#general');
}

/** 共用的 fallback：把引導分頁本身導向設定頁，不依賴 window.close。 */
function goToSettings(): void {
  location.href = settingsUrl();
}

/**
 * Chrome 只允許「由腳本 window.open 開啟」的分頁被腳本關閉：
 * 由 background 的 tabs.create 或設定頁 target="_blank" 開出來的引導分頁沒有
 * 這個 opener 關聯，window.close() 會被直接忽略（主控台只留一行警告），
 * 於是「開始打字」按了完全沒反應。改用 tabs.getCurrent() 取得自己的 tab id
 * 再 tabs.remove()；只有拿不到 id 或移除被拒時才回傳 false 走 fallback。
 */
async function closeCurrentTab(): Promise<boolean> {
  try {
    const current = await browser.tabs.getCurrent();
    if (typeof current?.id !== 'number') return false;
    await browser.tabs.remove(current.id);
    return true;
  } catch {
    // 分頁正在關閉、瀏覽器沒有 tabs API，或移除被拒絕 → 交給呼叫端 fallback。
    return false;
  }
}

/**
 * 「直接開始打字」／「完成」共用：能關就關，關不掉就把這個分頁導向設定頁，
 * 至少讓點擊有結果。
 */
async function closeTabOrLeaveToSettings(): Promise<void> {
  if (await closeCurrentTab()) return;
  goToSettings();
}

/**
 * 標題列的「關閉」：只關掉引導分頁，不改任何設定。先把外觀頁 debounce 中
 * 還沒寫入的調整 flush 掉，避免「調了卻沒存」。
 */
async function closeGuide(): Promise<void> {
  if (installing) return;
  try {
    await flushSettings();
  } catch {
    // flushSettings 已顯示「儲存設定失敗」；這裡不離場，讓使用者看得到
    // 沒存成功，可以調整後再試一次（重試會把 pendingPatch 重新寫入）。
    return;
  }
  await closeTabOrLeaveToSettings();
}

async function leaveToSettings(): Promise<void> {
  if (installing) return;
  // 畫面上的調整是 debounce 寫入的；先 flush，否則這裡的 updateSettings
  // 會蓋掉還在 pending 的調整，離場後就默默消失。
  try {
    await flushSettings();
  } catch {
    return; // flushSettings 已顯示錯誤；留在這一頁讓使用者重試
  }
  try {
    const current = await getSettings();
    const schema = current.schema || primary || 'luna_pinyin';
    const enabled = current.enabled && Boolean(current.schema);
    if (!enabled) {
      await updateSettings({
        onboarded: true,
        enabled: true,
        schema,
        enabledSchemas: [...new Set([...(current.enabledSchemas ?? []), schema])],
      });
      await callEngine('setIME', { schema }).catch(() => undefined);
    } else {
      await updateSettings({ onboarded: true });
    }
  } catch (reason) {
    // 失敗不離場（同 closeGuide 先例）：顯示錯誤讓使用者看得到沒存成功，
    // 可以重試；呼叫端的 void 也不必再包一層。
    error = tr(`儲存設定失敗：${String(reason)}`, `Failed to save settings: ${String(reason)}`);
    render();
    return;
  }
  // 與「完成」共用同一套離場方式：先開好設定頁，再嘗試關掉引導分頁；
  // 關不掉時把引導分頁本身導向設定頁，並收回剛剛多開的那一個，
  // 使用者最後只會看到一個設定頁，不會留下沒反應的引導頁。
  const created = await browser.tabs.create({ url: settingsUrl() }).catch(() => undefined);
  if (!(await closeCurrentTab())) {
    if (typeof created?.id === 'number') {
      await browser.tabs.remove(created.id).catch(() => undefined);
    }
    goToSettings();
  }
}

later.addEventListener('click', () => void closeGuide());
languageSwitch.addEventListener('click', (event) => {
  const button = (event.target as Element | null)?.closest<HTMLButtonElement>('[data-language]');
  if (!button || !languageSwitch.contains(button)) return;
  const next = button.dataset.language;
  if (next !== 'zh-Hant' && next !== 'zh-Hans' && next !== 'en') return;
  if (next === language) return;
  language = next;
  if (settings) settings = { ...settings, language: next };
  void updateSettings({ language: next }).catch((reason) => {
    error = tr(`儲存語言失敗：${String(reason)}`, `Failed to save language: ${String(reason)}`);
    render();
  });
  render();
});

// 設定頁（另一個分頁）改了介面語言時，已開啟的歡迎分頁要即時跟着換語言。
// 自己剛剛改的語言已先寫進 settings，這裡看到相同值就略過，不會重複 render。
browser.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  window.setTimeout(() => {
    void getSettings().then((loaded) => {
      if (loaded.language === settings?.language) return;
      settings = loaded;
      language = pickLanguage(loaded);
      if (!installing) render();
    });
  }, 0);
});

// 跟隨系統時，作業系統換主題要立刻反映；明確指定 light／dark 則不主動改。
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (settings?.theme !== 'auto') return;
  applyUiTheme();
  if (phase === 'style' && !installing) paintPreview();
});

void Promise.all([getSettings(), listInstalledMeta().catch(() => []), readToggleShortcut()])
  .then(([loaded, installed, shortcut]) => {
    settings = loaded;
    toggleShortcut = shortcut;
    language = pickLanguage(loaded);
    activeSchema = loaded.schema || 'luna_pinyin';
    for (const meta of installed) installedPacks.add(meta.id);
    // 一律從目前已啟用的方案帶入勾選狀態。全新安裝的預設是朙月拼音
    // （enabledSchemas: ['luna_pinyin']），所以首屏直接是「已可用」，
    // 不再依瀏覽器語言推薦下載方案、也不預選任何要下載的東西。
    for (const id of loaded.enabledSchemas ?? []) {
      const meta = schemaMeta(id);
      if (meta) selected.add(meta.packId);
    }
    const currentSchema = schemaMeta(loaded.schema);
    if (currentSchema && currentSchema.kind !== 'aux') {
      primary = currentSchema.id;
      selected.add(currentSchema.packId);
    }
    if (!primary) {
      primary = packPrimarySchema([...selected][0] ?? 'luna-pinyin') || 'luna_pinyin';
      if (selected.size === 0) selected.add('luna-pinyin');
    }
    detail = primary;
    render();
  })
  .catch((reason) => {
    console.warn('[welcome] settings load failed', reason);
    render();
  });
