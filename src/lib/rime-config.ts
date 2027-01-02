/**
 * Owns the boundary between the extension's form settings and the user's Rime
 * custom YAML.
 *
 * Form settings are canonical for the keys below, but they are always written
 * back into the user's custom YAML so the files stay portable to desktop Rime.
 * Rime's `patch` format uses slash-separated keys (`menu/page_size`) as well as
 * nested maps; both forms are removed before editing/generating managed keys.
 */
import { Document, isMap, isScalar, isSeq, parseDocument } from 'yaml';
import type { YAMLMap } from 'yaml';
import type { RimeSettings } from './settings';
// Node 的 --experimental-strip-types 不會補副檔名，而單元測試直接載入這個檔案，
// 所以這裡連同 .ts 一起寫（tsconfig 已開 allowImportingTsExtensions）。
// schema-catalog 不 import 本檔，沒有循環依賴。
import { schemaMeta } from './schema-catalog.ts';

export type RimeConfigKind = 'default' | 'schema';

type Path = [string, ...string[]];

// schema_list 不在這裡：它不再是「整份替換」，而是逐一合併（見 mergeSchemaList）。
const DEFAULT_FLAT_KEYS = [
  'menu/page_size',
  'punctuator/digit_separators',
  'punctuator/digit_separator_action',
];

const DEFAULT_NESTED: Path[] = [
  ['patch', 'menu', 'page_size'],
  ['patch', 'punctuator', 'digit_separators'],
  ['patch', 'punctuator', 'digit_separator_action'],
];

const SCHEMA_FLAT_KEYS = [
  'translator/spelling_hints',
  'translator/always_show_comments',
];

const SCHEMA_NESTED: Path[] = [
  ['patch', 'translator', 'spelling_hints'],
  ['patch', 'translator', 'always_show_comments'],
];

function flatKeysFor(kind: RimeConfigKind): string[] {
  return kind === 'default' ? DEFAULT_FLAT_KEYS : SCHEMA_FLAT_KEYS;
}

function nestedPathsFor(kind: RimeConfigKind): Path[] {
  return kind === 'default' ? DEFAULT_NESTED : SCHEMA_NESTED;
}

function parse(content: string): ReturnType<typeof parseDocument> {
  const doc = parseDocument(content || '');
  if (doc.errors.length) {
    throw new Error(doc.errors[0]?.message ?? 'YAML 語法錯誤');
  }
  return doc;
}

function ensurePatch(doc: ReturnType<typeof parseDocument>): void {
  if (isMap(doc.get('patch'))) return;
  // 空檔案（schema 的 custom 檔不存在）時 doc.contents 是 null；
  // 直接 set 會拋 "Expected a YAML collection as document contents"。
  if (!isMap(doc.contents)) doc.contents = doc.createNode({});
  else doc.delete('patch');
  doc.set('patch', doc.createNode({}));
}

function deleteIf(doc: ReturnType<typeof parseDocument>, path: Path): void {
  if (doc.hasIn(path)) doc.deleteIn(path);
}

function pruneEmpty(doc: ReturnType<typeof parseDocument>, path: Path): void {
  const value = doc.getIn(path);
  if (isMap(value) && value.items.length === 0) deleteIf(doc, path);
}

/**
 * 移除表單「完全擁有」的 key。
 *
 * 只處理 merge 與 strip 都確定由表單重寫的欄位：schema_list、custom_phrase 與
 * simplifier/opencc_config 都不在其中。editor 的存檔流程會把 strip 後的內容當成
 * merge base，若在這裡先剝掉它們，存檔時就看不到使用者手寫的 custom_phrase／
 * s2t 設定，等於把資料刪掉。
 */
function removeManaged(doc: ReturnType<typeof parseDocument>, kind: RimeConfigKind): void {
  for (const key of flatKeysFor(kind)) {
    deleteIf(doc, ['patch', key]);
  }
  for (const path of nestedPathsFor(kind)) {
    deleteIf(doc, path);
  }
  if (kind === 'default') {
    pruneEmpty(doc, ['patch', 'menu']);
    pruneEmpty(doc, ['patch', 'punctuator']);
  } else {
    pruneEmpty(doc, ['patch', 'translator']);
  }
}

/** 表單會寫入的 OpenCC 設定；切回繁／簡時只清掉這幾個。 */
const MANAGED_OPENCC = new Set(['t2tw.json', 't2hk.json', 't2hkf.json']);

/** 有內容才掛 translator；全部空白時把 patch 清掉，回到原生行為。 */
function hasCustomPhrases(text: string): boolean {
  return text
    .split('\n')
    .map((line) => line.trim())
    .some((line) => line.length > 0 && !line.startsWith('#'));
}

/** 只移除我們自己加的那一個 translator，保留使用者自己 append 的內容。 */
function removeCustomPhraseTranslator(doc: ReturnType<typeof parseDocument>): void {
  const translators = doc.getIn(['patch', 'engine/translators/+']);
  if (!isSeq(translators)) return;
  const kept = translators.items
    .map((item) => String(item))
    .filter((item) => item !== 'table_translator@custom_phrase');
  if (kept.length) doc.setIn(['patch', 'engine/translators/+'], kept);
  else deleteIf(doc, ['patch', 'engine/translators/+']);
  pruneEmpty(doc, ['patch', 'engine']);
}

/** 我們會寫的 custom_phrase 設定；只補缺、只刪「長得跟我們寫的一樣」的值。 */
const CUSTOM_PHRASE_DEFAULTS: Record<string, string | boolean | number> = {
  'custom_phrase/dictionary': '',
  'custom_phrase/user_dict': 'custom_phrase',
  'custom_phrase/db_class': 'stabledb',
  'custom_phrase/enable_completion': false,
  'custom_phrase/enable_sentence': false,
  'custom_phrase/initial_quality': 1,
};

/**
 * 寫入表單管理的 custom_phrase patch。
 *
 * `managed` 代表「這個方案真的由我們的短語表單托管」（customPhraseSchemas 有它）。
 * 只有 managed 時才會清掉我們自己寫的預設值與 translator；否則使用者照官方文件
 * 在方案裡手寫的 custom_phrase（dictionary/user_dict/stabledb…）必須原樣保留。
 */
function writeCustomPhrasePatch(
  doc: ReturnType<typeof parseDocument>,
  text: string,
  managed: boolean,
): void {
  if (!hasCustomPhrases(text)) {
    // 不是我們管的方案：完全不要碰 custom_phrase。
    if (!managed) return;
    for (const [key, ours] of Object.entries(CUSTOM_PHRASE_DEFAULTS)) {
      const current = doc.getIn(['patch', key]);
      // 方案作者自己設定的值（跟我們不同）不要動。
      if (current === undefined || String(current) !== String(ours)) continue;
      deleteIf(doc, ['patch', key]);
    }
    removeCustomPhraseTranslator(doc);
    pruneEmpty(doc, ['patch', 'custom_phrase']);
    return;
  }
  const translators = doc.getIn(['patch', 'engine/translators/+']);
  const list = isSeq(translators) ? translators.items.map((item) => String(item)) : [];
  if (!list.includes('table_translator@custom_phrase')) {
    doc.setIn(['patch', 'engine/translators/+'], list.concat('table_translator@custom_phrase'));
  }
  for (const [key, value] of Object.entries(CUSTOM_PHRASE_DEFAULTS)) {
    // 已經存在就尊重原值（可能是方案作者或使用者自己的設定）。
    if (doc.getIn(['patch', key]) === undefined) doc.setIn(['patch', key], value);
  }
}

/**
 * Remove form-managed keys before the YAML is shown in the advanced editor.
 *
 * custom_phrase、simplifier/opencc_config 與 schema_list 刻意留在編輯器：存檔時
 * 編輯器內容就是 merge base，剝掉它們會讓使用者的原生 custom_phrase／s2t 設定
 * 在存檔時被刪掉。
 */
export function stripManagedConfig(content: string, kind: RimeConfigKind): string {
  let doc: ReturnType<typeof parseDocument>;
  try {
    doc = parse(content);
  } catch {
    // Keep invalid YAML visible so the editor can report the syntax error.
    return content;
  }
  removeManaged(doc, kind);
  return doc.toString();
}

/**
 * 合併 patch/schema_list：表單只決定「我們知道的方案」的去留。
 *
 * 已啟用的方案依 settings.enabledSchemas 的順序排在最前面；未知的手寫條目
 * （不在 catalog、也不在 app 的 customSchemas）接在後面、原樣保留；已知但未
 * 啟用的方案（含 app 安裝的自訂方案）移除。同一 id 只留一次，避免反覆部署後
 * 清單越長越亂。
 */
function mergeSchemaList(
  doc: ReturnType<typeof parseDocument>,
  enabledSchemas: string[],
  customSchemeIds?: Iterable<string>,
): void {
  const enabled = enabledSchemas.filter((id): id is string => typeof id === 'string' && /^[a-z0-9_]+$/.test(id));
  if (!enabled.length) return;
  const enabledSet = new Set(enabled);
  // app 安裝的自訂方案不在靜態 catalog，但一樣是「我們知道的方案」：
  // 取消勾選／卸載後要跟 catalog 方案一樣從 schema_list 移除。
  const managedCustom = new Set<string>();
  for (const id of customSchemeIds ?? []) {
    if (typeof id === 'string' && /^[a-z0-9_]+$/.test(id)) managedCustom.add(id);
  }
  const existingById = new Map<string, unknown>();
  const extras: unknown[] = [];
  const existing = doc.getIn(['patch', 'schema_list']);
  if (isSeq(existing)) {
    for (const item of existing.items) {
      const id = isMap(item) ? String(item.get('schema') ?? '') : '';
      // 非 {schema: id} 的條目看不懂，原樣留到最後（不要因為看不懂就刪掉）。
      if (!id) {
        extras.push(item);
        continue;
      }
      if (!existingById.has(id)) existingById.set(id, item);
    }
  }
  const entries: unknown[] = enabled.map((id) => existingById.get(id) ?? { schema: id });
  for (const [id, item] of existingById) {
    if (enabledSet.has(id)) continue;
    // 已知方案（catalog 或 app 安裝的自訂方案）未勾選就移除；
    // 真正未知的手寫條目才保留。
    if (schemaMeta(id) || managedCustom.has(id)) continue;
    entries.push(item);
  }
  entries.push(...extras);
  doc.setIn(['patch', 'schema_list'], entries);
}

export interface ManagedMergeOptions {
  /**
   * 進階頁直接改 YAML 後存檔時使用：檔案裡已經寫了的 managed key 以檔案為準，
   * 表單只補「檔案沒寫」的 key。
   *
   * 不傳時仍是表單覆寫檔案（一般頁／原生設定卡的「套用並部署」）。這樣兩個
   * 入口就是「最後按下的那個算數」，不會出現表單把使用者在 YAML 的修改默默蓋掉。
   */
  yamlWins?: boolean;
}

/** Merge the form-managed keys into a YAML file before writing/deploying it. */
export function mergeManagedConfig(
  content: string,
  kind: RimeConfigKind,
  settings: RimeSettings,
  phraseEnabled: boolean = hasCustomPhrases(settings.customPhraseText),
  /** schema 的 switches 裡 `simplification` 的索引（0-based）；沒有就跳過。 */
  simplificationIndex?: number | null,
  /** 要 merge 的方案 id；用來判斷 custom_phrase 是否由表單托管。 */
  schemaId?: string,
  /** app 安裝的自訂方案 id；未啟用時要像 catalog 方案一樣從 schema_list 移除。 */
  customSchemeIds?: Iterable<string>,
  /** schema 的 switches 裡 `ascii_mode` 的索引（0-based）；沒有就跳過。 */
  asciiModeIndex?: number | null,
  options: ManagedMergeOptions = {},
): string {
  const yamlWins = options.yamlWins === true;
  const doc = parse(content);
  ensurePatch(doc);
  // 使用者可能自己寫了 simplifier/opencc_config（例如 s2t、s2hk）。表單只擁有
  // 「臺灣／香港」這兩個值；切回傳統時若檔案裡是別人的設定，要原樣保留。
  const existingOpencc =
    kind === 'schema' ? doc.getIn(['patch', 'simplifier/opencc_config']) : undefined;
  const hasKey = (key: string): boolean => doc.hasIn(['patch', key]);
  // custom_phrase 的 key 交給 writeCustomPhrasePatch 處理：它只補缺、只刪與我們預設
  // 相同的值，不會在使用者一按儲存時就把自訂的 initial_quality／enable_sentence 重設。
  // yamlWins 時完全不刪：編輯器內容就是使用者要的檔案。
  if (!yamlWins) removeManaged(doc, kind);

  if (kind === 'default') {
    // page_size 跟其他 Rime 設定一樣寫進 YAML（單一來源＝檔案），
    // runtime 的 setPageSize() 只負責部署後即時套用，不再另外存一份真相。
    // schema_list 只合併「已知方案」的增減，未知／手寫方案保留（見 mergeSchemaList）。
    // 空的名單代表表單還沒決定（或使用者清空），保留原檔不動。
    const enabledSchemas = Array.isArray(settings.enabledSchemas) ? settings.enabledSchemas : [];
    // yamlWins 且檔案已有 schema_list：以檔案為準（使用者可能手動排序／加方案）。
    if (!(yamlWins && isSeq(doc.getIn(['patch', 'schema_list'])))) {
      mergeSchemaList(doc, enabledSchemas, customSchemeIds);
    }
    // 範圍外的數字（非 1–10 整數）不該原樣寫回：Rime 會忽略它，表單也無法表示。
    // 這種情況仍由表單值修正，其他地方一律尊重檔案。
    const size = Number(doc.getIn(['patch', 'menu/page_size']));
    const sizeValid = Number.isInteger(size) && size >= 1 && size <= 10;
    if (!(yamlWins && sizeValid)) doc.setIn(['patch', 'menu/page_size'], settings.pageSize);
    // `digit_separator_action: commit` 才是「數字後直接上屏」；沒有這個 key
    // 時 Rime 會把 `.`／`:` 當成選字鍵（原生預設）。
    const actionPresent = hasKey('punctuator/digit_separator_action');
    if (!(yamlWins && actionPresent) && settings.digitSeparatorAscii) {
      doc.setIn(['patch', 'punctuator/digit_separators'], ',.:');
      doc.setIn(['patch', 'punctuator/digit_separator_action'], 'commit');
    }
  } else {
    if (!(yamlWins && hasKey('translator/spelling_hints'))) {
      doc.setIn(['patch', 'translator/spelling_hints'], settings.showSpellingHints ? 8 : 0);
      doc.setIn(['patch', 'translator/always_show_comments'], settings.showSpellingHints);
    }
    // 字形：臺灣／香港用官方 OpenCC 設定覆寫，其餘沿用方案預設（t2s）或關閉簡化。
    // 只有方案真的宣告 `simplification` 才動字形；像 wubi_trad 用的是
    // `zh_trad`＋s2t，硬寫 t2tw 會把「簡入繁出」弄壞。
    if (typeof simplificationIndex === 'number' && simplificationIndex >= 0) {
      const resetKey = `switches/@${simplificationIndex}/reset`;
      // 檔案自己寫了 reset 或 opencc_config 就整組照檔案，不再混入表單值。
      const fileOwnsHanzi = yamlWins && (hasKey(resetKey) || hasKey('simplifier/opencc_config'));
      if (!fileOwnsHanzi) {
        // 桌面版要同時有 switches 的 reset 與 opencc_config 才會重現字形：
        // 只寫 t2tw/t2hkf 但 simplification 仍是 off，等於沒轉換。
        doc.setIn(['patch', resetKey], settings.hanziforms === 'trad' ? 0 : 1);
        const opencc =
          settings.hanziforms === 'tw' ? 't2tw.json' : settings.hanziforms === 'hk' ? 't2hkf.json' : '';
        if (opencc) {
          doc.setIn(['patch', 'simplifier/opencc_config'], opencc);
        } else {
          // 切回繁／簡時只清掉表單自己寫的「臺灣／香港」值；使用者手寫的 s2t/t2s 保留。
          const value = existingOpencc === undefined || existingOpencc === null ? '' : String(existingOpencc);
          if (MANAGED_OPENCC.has(value)) deleteIf(doc, ['patch', 'simplifier/opencc_config']);
        }
      }
    }
    // 沒有 simplification 開關的方案（例如 wubi_trad 的 s2t）完全不動 opencc。
    // 預設英文：重置 ascii_mode switch，桌面版重新部署後也會從英文開始。
    // 索引與 simplification 相同時（不該發生）以字形為準，避免互相覆寫。
    if (
      typeof asciiModeIndex === 'number' &&
      asciiModeIndex >= 0 &&
      asciiModeIndex !== simplificationIndex
    ) {
      const resetKey = `switches/@${asciiModeIndex}/reset`;
      if (!(yamlWins && hasKey(resetKey))) {
        doc.setIn(['patch', resetKey], settings.defaultAsciiMode ? 1 : 0);
      }
    }
    // 只有 customPhraseSchemas 真的列了這個方案，才代表 custom_phrase 由表單托管；
    // 否則（使用者照官方文件自己寫的）一律不碰。
    const managed = Boolean(
      schemaId &&
        Array.isArray(settings.customPhraseSchemas) &&
        settings.customPhraseSchemas.includes(schemaId),
    );
    // yamlWins 時不「收回」表單寫過的 translator（managed=false 只補缺、不刪）。
    writeCustomPhrasePatch(
      doc,
      phraseEnabled ? settings.customPhraseText : '',
      yamlWins ? false : managed,
    );
  }

  return doc.toString();
}

/** 從既有的 custom YAML 讀回表單管的值（給「匯入原生 Rime 設定」用）。 */
export function readDefaultManaged(content: string): {
  pageSize?: number;
  digitSeparatorAscii?: boolean;
  enabledSchemas?: string[];
} {
  const doc = parse(content);
  const patch = doc.get('patch');
  const result: { pageSize?: number; digitSeparatorAscii?: boolean; enabledSchemas?: string[] } = {};
  const schemaList = isMap(patch) ? patch.get('schema_list') : undefined;
  if (isSeq(schemaList)) {
    const ids = schemaList.items
      .map((item) => (isMap(item) ? String(item.get('schema') ?? '') : ''))
      .filter((id) => /^[a-z0-9_]+$/.test(id));
    if (ids.length > 0) result.enabledSchemas = ids;
  }
  const get = (key: string): unknown => (isMap(patch) ? patch.get(key) : undefined);
  const size = Number(get('menu/page_size'));
  if (Number.isFinite(size) && size >= 1 && size <= 10) result.pageSize = Math.round(size);
  const action = get('punctuator/digit_separator_action');
  // 只有 action=commit 才是直出；單純新增 digit_separators 只是多認得逗號，
  // 仍然是選字，不該把 UI 開關打勾。
  result.digitSeparatorAscii = String(action ?? '') === 'commit';
  return result;
}

/**
 * 從 schema 的 custom YAML 讀回表單管的值。
 *
 * `simplificationIndex` 是該方案 `switches` 裡 `simplification` 的索引。
 * 只有明確指出索引時才讀對應的 `switches/@N/reset`；否則不掃任何 switch，
 * 避免把 luna 的 `full_shape`（@1/reset: 1）誤判成簡體。
 */
export function readSchemaManaged(
  content: string,
  simplificationIndex?: number | null,
  /** schema 的 switches 裡 `ascii_mode` 的索引；只有明確給定時才讀 reset。 */
  asciiModeIndex?: number | null,
): {
  showSpellingHints?: boolean;
  hanziforms?: 'trad' | 'simp' | 'tw' | 'hk';
  hkOpencc?: 't2hkf' | 't2hk';
  defaultAsciiMode?: boolean;
} {
  const doc = parse(content);
  const patch = doc.get('patch');
  if (!isMap(patch)) return {};
  const result: {
    showSpellingHints?: boolean;
    hanziforms?: 'trad' | 'simp' | 'tw' | 'hk';
    hkOpencc?: 't2hkf' | 't2hk';
    defaultAsciiMode?: boolean;
  } = {};
  const value = patch.get('translator/spelling_hints');
  const hints = Number(value);
  if (value !== undefined && value !== null && Number.isFinite(hints)) {
    result.showSpellingHints = hints > 0;
  }
  // 只有呼叫端明確指出 ascii_mode 的索引時才讀；0／1 以外的值不猜。
  if (typeof asciiModeIndex === 'number' && asciiModeIndex >= 0) {
    const raw = patch.get(`switches/@${asciiModeIndex}/reset`);
    if (raw !== undefined && raw !== null) {
      const parsedReset = Number(raw);
      if (parsedReset === 1) result.defaultAsciiMode = true;
      else if (parsedReset === 0) result.defaultAsciiMode = false;
    }
  }
  const opencc = String(patch.get('simplifier/opencc_config') ?? '').trim();
  // t2tw/t2hk 是明確的臺灣／香港字形，優先於 switches 與 t2s。
  if (/t2tw/i.test(opencc)) {
    result.hanziforms = 'tw';
    return result;
  }
  if (/t2hk/i.test(opencc)) {
    result.hanziforms = 'hk';
    result.hkOpencc = /t2hkf/i.test(opencc) ? 't2hkf' : 't2hk';
    return result;
  }
  // 只讀呼叫端指出的那個 simplification 開關。多個 switch 時不能任一個 1 就當
  // 簡化：luna 的 @1 是 full_shape，會把繁體誤判成簡體。
  let reset: number | undefined;
  let hasResetKey = false;
  if (typeof simplificationIndex === 'number' && simplificationIndex >= 0) {
    const raw = patch.get(`switches/@${simplificationIndex}/reset`);
    if (raw !== undefined && raw !== null) {
      hasResetKey = true;
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) reset = parsed;
    }
  }
  if (reset === 1) {
    result.hanziforms = 'simp';
  } else if (reset === 0) {
    // 明確關閉簡化：即使檔案同時寫了 t2s，也要以 trad 為準。
    result.hanziforms = 'trad';
  } else if (!hasResetKey && /^t2s(\.json)?$/i.test(opencc)) {
    // 沒有明確 reset 時才用 opencc_config 回填（簡體方案的預設是 t2s）。
    result.hanziforms = 'simp';
  }
  return result;
}

/** 下載給桌面版時，把瀏覽器內建的 t2hkf 改成部分桌面才有的 t2hk。 */
export function openccForDesktopDownload(content: string, hkOpencc: RimeSettings['hkOpencc']): string {
  return hkOpencc === 't2hk' ? content.replaceAll('t2hkf.json', 't2hk.json') : content;
}

/**
 * 把字形設定直接寫進「已部署」的 schema（`build/<id>.schema.yaml`）。
 *
 * 這條路徑給 config-only 套用使用：字形只影響 simplification switch 的 reset
 * 與 `simplifier/opencc_config`，改完呼叫 `set_ime` 就會重新載入，不必讓
 * librime 重新編譯字典。切回繁／簡時只會清掉表單自己寫的臺灣／香港值，
 * 使用者手寫的 s2t／t2s 原樣保留。
 *
 * `simplificationIndex` 是 deployed schema 的 `switches` 裡該開關的索引；
 * 沒有這個開關（例如 wubi_trad）就完全不動，跟 custom YAML 的規則一致。
 */
export function applyHanziFormToDeployedSchema(
  content: string,
  hanziforms: RimeSettings['hanziforms'],
  simplificationIndex: number | null,
): string {
  const doc = parse(content);
  if (!isMap(doc.contents)) return content;

  if (typeof simplificationIndex === 'number' && simplificationIndex >= 0) {
    const switches = doc.get('switches');
    if (isSeq(switches) && simplificationIndex < switches.items.length) {
      doc.setIn(['switches', simplificationIndex, 'reset'], hanziforms === 'trad' ? 0 : 1);
    }
  }

  if (hanziforms === 'tw' || hanziforms === 'hk') {
    doc.setIn(['simplifier', 'opencc_config'], hanziforms === 'tw' ? 't2tw.json' : 't2hkf.json');
  } else {
    const current = doc.getIn(['simplifier', 'opencc_config']);
    if (current !== undefined && current !== null && MANAGED_OPENCC.has(String(current))) {
      doc.deleteIn(['simplifier', 'opencc_config']);
      const simplifier = doc.get('simplifier');
      if (isMap(simplifier) && simplifier.items.length === 0) doc.delete('simplifier');
    }
  }

  return doc.toString();
}

export function managedConfigSummary(settings: RimeSettings): string {
  const digit = settings.digitSeparatorAscii ? '直出' : '選字';
  const hints = settings.showSpellingHints ? '開' : '關';
  return `每頁 ${settings.pageSize} 個候選・數字後標點${digit}・拼音提示${hints}`;
}

/**
 * 編輯器「插入片段」的落點計算：把 key_binder／punctuator 片段插進
 * `patch` 節點。這裡不再用 regex 找 `patch:` 行——YAML 有 block／flow 兩種寫法，
 * flow-style（`patch: {}`）的行不匹配 `^patch:\s*$`，舊邏輯會在檔尾再補一個
 * `patch:`，造成重複 key。parseDocument 兩種寫法都看得到，順便能擋下語法錯誤
 * 與既有重複 key 的檔案，不會在壞檔上加工。
 */
export interface PatchInsertResult {
  /** 插入後的全文；ok=false 時為原稿。 */
  content: string;
  /** 建議游標位置（片段最後一行結尾）；ok=false 時為 0。 */
  caret: number;
  ok: boolean;
  /** 失敗原因，呼叫端拿去顯示。 */
  reason?: string;
}

/** 找出 `from` 所在行的行尾（不含換行字元）。 */
function endOfLine(source: string, from: number): number {
  const index = source.indexOf('\n', from);
  return index < 0 ? source.length : index;
}

/** 把多行字串的每行前面加兩格縮排，接在 `patch:` 之下。 */
function indentTwoSpaces(text: string): string {
  return text
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => `  ${line}`)
    .join('\n');
}

/**
 * 計算把 `snippet` 插進 `source` 的 patch 節點後的全文。
 * 成功時片段一定是 patch 的子節點（縮排兩格、排在既有子節點之前），
 * patch 只會有一個 key；失敗時原稿原封不動。
 */
export function insertUnderPatch(source: string, snippet: string): PatchInsertResult {
  // 片段可能自帶 patch 層的縮排（SNIPPETS 就是先縮好兩格），也可能從零開始：
  // 先取各行最小縮排當基準退掉，再統一加回兩格，巢狀的相對深度才不會被壓平。
  const rawLines = snippet
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);
  if (!rawLines.length) return { content: source, caret: 0, ok: false, reason: '片段是空的' };
  const baseIndent = Math.min(...rawLines.map((line) => line.length - line.trimStart().length));
  const body = rawLines.map((line) => `  ${line.slice(baseIndent)}`).join('\n');

  // 空檔案（或只剩註解）：直接長出 patch 根節點。
  if (!source.trim()) return { content: `patch:\n${body}\n`, caret: 7 + body.length, ok: true };

  // 編輯中的文件可能殘缺：語法錯誤或既有重複 key 都不在這裡加工。
  const doc = parseDocument(source);
  if (doc.errors.length) {
    return {
      content: source,
      caret: 0,
      ok: false,
      reason: `YAML 有語法錯誤：${doc.errors[0]?.message ?? ''}`,
    };
  }

  const root = doc.contents;
  if (root && !isMap(root)) {
    return { content: source, caret: 0, ok: false, reason: '根節點不是 mapping，無法插入 patch' };
  }

  const patchPair = isMap(root) ? root.items.find((item) => String(item.key) === 'patch') : undefined;
  if (!patchPair) {
    // 沒有 patch 節點：檔尾隔一行補上。`'\npatch:\n'` 佔 8 個字元。
    const separator = source.endsWith('\n') ? '' : '\n';
    return {
      content: `${source}${separator}\npatch:\n${body}\n`,
      caret: source.length + separator.length + 8 + body.length,
      ok: true,
    };
  }

  const keyRange = patchPair.key.range;
  const keyEnd = keyRange && keyRange.length > 1 ? keyRange[1] : 0;
  const value = patchPair.value;

  // bare `patch:`（值是空 scalar，range 長度 0）：片段接在 `patch:` 那行後面。
  // `patch: null` 這類有 range 的 scalar 會落到下面被拒絕，不當成空節點。
  const barePatch =
    isScalar(value) && value.value === null && !!value.range && value.range[0] === value.range[1];
  if (barePatch) {
    const lineEnd = endOfLine(source, keyEnd);
    return {
      content: `${source.slice(0, lineEnd)}\n${body}${source.slice(lineEnd)}`,
      caret: lineEnd + 1 + body.length,
      ok: true,
    };
  }

  if (!isMap(value)) {
    return {
      content: source,
      caret: 0,
      ok: false,
      reason: isSeq(value) ? 'patch 的值是清單，不是 mapping' : 'patch 的值不是 mapping',
    };
  }

  // block map：片段插成第一個子節點，既有子節點下推一行。
  if (!value.flow) {
    const lineEnd = endOfLine(source, keyEnd);
    return {
      content: `${source.slice(0, lineEnd)}\n${body}${source.slice(lineEnd)}`,
      caret: lineEnd + 1 + body.length,
      ok: true,
    };
  }

  // flow map（`patch: {}`／`patch: { x: 1 }`）：整組換成 block 寫法，既有子節點
  // 由 yaml 重新序列化（巢狀的 flow 容器維持 flow），片段排在最前。
  const range = value.range;
  if (!range || range.length < 2) {
    return { content: source, caret: 0, ok: false, reason: 'patch 節點的範圍無法定位' };
  }
  const valueStart = range[0];
  const valueEnd = range[1];
  const lineEnd = endOfLine(source, valueEnd);
  let children = '';
  if (value.items.length > 0) {
    // yaml 2.x 的 Collection.clone() 宣告回傳抽象 Collection，但 map 的
    // clone 執行期就是 YAMLMap（合法的 Document.contents）。
    const converted = value.clone() as YAMLMap;
    converted.flow = false;
    const childDoc = new Document();
    childDoc.contents = converted;
    children = `\n${indentTwoSpaces(childDoc.toString().trimEnd())}`;
  }
  return {
    content: `${source.slice(0, valueStart)}${source.slice(valueEnd, lineEnd)}\n${body}${children}${source.slice(lineEnd)}`,
    caret: valueStart + (lineEnd - valueEnd) + 1 + body.length,
    ok: true,
  };
}
