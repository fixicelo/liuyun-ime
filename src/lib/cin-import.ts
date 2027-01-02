/**
 * Import traditional `.cin` input tables (OpenVanilla / Windows IME format)
 * and turn them into a Rime schema + dictionary that the WASM engine can
 * compile in the browser.
 *
 * A `.cin` file is line based:
 *
 *   %ename Qcode
 *   %cname 快碼
 *   %selkey !@#$%^&*()
 *   %keyname begin
 *   a 人
 *   %keyname end
 *   %chardef begin
 *   sss §
 *   h7 巷
 *   %chardef end
 *
 * Candidate order is the line order (CIN has no weights), so the converter
 * assigns descending weights inside each code. Codes are allowed to contain
 * digits and punctuation; the generated schema includes those characters in
 * `speller/alphabet`. When digits are part of the codes, Rime's normal
 * `1`–`0` candidate selection cannot be used, so the schema also declares
 * `!@#$%^&*()` as alternative select keys and remaps Shift+1…Shift+0 to
 * those symbols.
 */

import { cinFrequencyRank } from './cin-frequency.ts';

export interface CinEntry {
  code: string;
  text: string;
}

export interface CinTable {
  /** UTF-8 / Big5 / GB18030, as detected by `decodeCinFile`. */
  encoding: string;
  /** Original file name (used for the schema id fallback). */
  fileName: string;
  /** `%ename`, e.g. `Qcode`. */
  ename: string;
  /** `%cname`, e.g. `快碼`. */
  cname: string;
  /** `%selkey`, normally `1234567890` or `!@#$%^&*()`. */
  selkey: string;
  /** `%endkey`; parsed for diagnostics, not used by Rime. */
  endkey: string;
  /** `%keyname` mapping (key → root name). */
  keymap: Record<string, string>;
  entries: CinEntry[];
  /** Longest code length in the table. */
  maxCodeLength: number;
  /** Every character used by any code, sorted. */
  alphabet: string;
  warnings: string[];
}

export interface CinImportOptions {
  /** Override the generated id (mostly for tests). Must match `[a-z0-9_]+`. */
  schemaId?: string;
  /** Candidate page size; Rime's default is 5. */
  pageSize?: number;
  /** Where the table came from; written into the schema description. */
  source?: string;
  /** Let table_translator combine entries into sentence candidates. */
  sentence?: boolean;
  /** Reorder same-code entries by the 1994 character frequency list. */
  frequency?: boolean;
}

export interface CinRimeFile {
  name: string;
  data: ArrayBuffer;
}

export interface CinImportResult {
  schemaId: string;
  name: string;
  files: CinRimeFile[];
  sentence: boolean;
  frequency: boolean;
  entryCount: number;
  maxCodeLength: number;
  alphabet: string;
  encoding: string;
  fileName: string;
  warnings: string[];
  /** Decoded UTF-8 source; stored as /rime/<id>.cin for later re-generation. */
  sourceText: string;
  /** Generated YAML, exposed for diagnostics/tests. */
  schemaYaml: string;
  dictYaml: string;
}

const MAX_CODE_LENGTH = 24;
const MAX_ALPHABET = 96;
const DEFAULT_SELKEY = '1234567890';
const SHIFT_SELKEY = '!@#$%^&*()';

/** `TextDecoder` has Big5/GB18030 in Chromium and Firefox. */
const FALLBACK_ENCODINGS: { encoding: string; label: string }[] = [
  { encoding: 'big5', label: 'Big5' },
  { encoding: 'gb18030', label: 'GB18030' },
];

function decodeStrict(bytes: Uint8Array, encoding: string): string | null {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

function looksLikeCin(text: string): boolean {
  return text.includes('%chardef') || text.includes('%keyname');
}

export function decodeCinFile(bytes: Uint8Array): { text: string; encoding: string } {
  const utf8 = decodeStrict(bytes, 'utf-8');
  if (utf8 !== null && looksLikeCin(utf8)) {
    return { text: utf8.replace(/^\uFEFF/, ''), encoding: 'UTF-8' };
  }
  for (const candidate of FALLBACK_ENCODINGS) {
    const text = decodeStrict(bytes, candidate.encoding);
    if (text !== null && looksLikeCin(text)) {
      return { text: text.replace(/^\uFEFF/, ''), encoding: candidate.label };
    }
  }
  // Let the caller show a useful parse error instead of throwing on decode.
  const lenient = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
  return { text: lenient, encoding: utf8 === null ? '未知（以 UTF-8 讀取）' : 'UTF-8' };
}

function headerValue(line: string): string {
  const match = /^%\S+\s+(.*)$/.exec(line);
  return (match?.[1] ?? '').trim();
}

function headerName(line: string): string {
  return /^%(\S+)/.exec(line)?.[1]?.toLowerCase() ?? '';
}

/**
 * `%ename` may be a localized list: `Cangjie:en;正體倉頡:zh;`.
 * Prefer the English tag for the schema id, and drop the tag itself.
 */
function localizedName(value: string): string {
  const parts = value.split(';').map((part) => part.trim()).filter(Boolean);
  const english = parts.find((part) => /:en$/i.test(part));
  const chosen = english ?? parts[0] ?? value;
  return chosen.replace(/:\w+$/, '').trim();
}

/**
 * Parse a decoded `.cin` file. Tolerant by design: old tables disagree about
 * headers, comments and encoding details.
 */
export function parseCin(text: string, fileName = 'table.cin'): CinTable {
  const warnings: string[] = [];
  const keymap: Record<string, string> = {};
  const raw: CinEntry[] = [];
  let ename = '';
  let cname = '';
  let selkey = DEFAULT_SELKEY;
  let endkey = '';
  let mode: 'keyname' | 'chardef' | null = null;
  let sawChardef = false;
  let skippedEmpty = 0;
  let extraColumns = 0;
  let upperCooked = 0;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    // Old tables use `%chardef  begin` (two spaces) or tabs; normalize for
    // directive matching only, not for entry data.
    const directive = line.replace(/\s+/g, ' ').toLowerCase();

    if (mode === 'keyname') {
      if (directive === '%keyname end') {
        mode = null;
        continue;
      }
      const parts = line.split(/\s+/);
      const key = parts[0];
      if (key && !key.startsWith('%')) keymap[key] = parts.slice(1).join(' ');
      continue;
    }

    if (mode === 'chardef') {
      if (directive === '%chardef end') {
        mode = null;
        continue;
      }
      if (line.startsWith('%')) continue;
      const parts = line.split(/\s+/);
      if (parts.length < 2) {
        skippedEmpty += 1;
        continue;
      }
      const codePart = parts[0] ?? '';
      if (!codePart) {
        skippedEmpty += 1;
        continue;
      }
      // Old tables sometimes append a third column for notes. Treat it as a
      // comment when it starts with `#`; otherwise the extra tokens are part
      // of a phrase.
      let tokens = parts.slice(1);
      const commentAt = tokens.findIndex((token) => token.startsWith('#'));
      if (commentAt > 0) {
        tokens = tokens.slice(0, commentAt);
        extraColumns += 1;
      }
      const entryText = tokens.join('');
      if (!entryText) {
        skippedEmpty += 1;
        continue;
      }
      let code = codePart;
      if (/[A-Z]/.test(code)) {
        code = code.toLowerCase();
        upperCooked += 1;
      }
      raw.push({ code, text: entryText });
      continue;
    }

    if (directive === '%keyname begin') {
      mode = 'keyname';
      continue;
    }
    if (directive === '%chardef begin') {
      mode = 'chardef';
      sawChardef = true;
      continue;
    }
    if (!line.startsWith('%')) continue;

    const name = headerName(line);
    const value = headerValue(line);
    if (name === 'ename') ename = localizedName(value);
    else if (name === 'cname') cname = localizedName(value);
    else if (name === 'selkey') selkey = value || DEFAULT_SELKEY;
    else if (name === 'endkey') endkey = value;
    // %gen_inp, %encoding, %version, %wildcard, %flag, %space_style, %single…
    // are either informational or only meaningful to the original IME.
  }

  if (!sawChardef) {
    throw new Error('找不到 %chardef 區段；這可能不是 .cin 碼表。');
  }

  const seen = new Set<string>();
  const entries: CinEntry[] = [];
  let duplicates = 0;
  for (const entry of raw) {
    const key = `${entry.code}\u0000${entry.text}`;
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    entries.push(entry);
  }
  if (entries.length === 0) throw new Error('碼表沒有任何條目（%chardef 是空的）。');

  if (upperCooked > 0) warnings.push(`${upperCooked} 條大寫編碼已轉成小寫，才打得出。`);
  if (duplicates > 0) warnings.push(`略過 ${duplicates} 條重複的「編碼＋字詞」。`);
  if (skippedEmpty > 0) warnings.push(`略過 ${skippedEmpty} 行缺少編碼或字詞的內容。`);
  if (extraColumns > 0) warnings.push(`${extraColumns} 條的第三欄註解已忽略。`);

  let maxCodeLength = 0;
  const alphabet = new Set<string>();
  for (const entry of entries) {
    maxCodeLength = Math.max(maxCodeLength, [...entry.code].length);
    for (const char of entry.code) alphabet.add(char);
  }
  if (maxCodeLength > MAX_CODE_LENGTH) {
    warnings.push(`最長編碼 ${maxCodeLength} 碼，比一般碼表長很多；請確認原檔格式。`);
  }
  if (alphabet.size > MAX_ALPHABET) {
    warnings.push(`編碼用到 ${alphabet.size} 個不同字元，超出一般鍵盤範圍；部分字元可能打不出來。`);
  }

  return {
    encoding: 'UTF-8',
    fileName,
    ename,
    cname,
    selkey,
    endkey,
    keymap,
    entries,
    maxCodeLength,
    alphabet: [...alphabet].sort().join(''),
    warnings,
  };
}

function slugify(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);
}

function shortHash(value: string): string {
  let hash = 2166136261;
  for (const char of value) {
    hash ^= char.codePointAt(0) ?? 0;
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).slice(-4).padStart(4, '0');
}

/** Always prefix with `cin_` so an imported table can never shadow a catalog scheme. */
export function cinSchemaId(table: CinTable, override?: string): string {
  if (override) {
    if (!/^[a-z0-9_]+$/.test(override)) throw new Error(`方案 id 只能用小寫英數字與底線：${override}`);
    return override;
  }
  const stem = table.fileName.replace(/\.[^.]*$/, '');
  const base = slugify(table.ename) || slugify(stem) || `table_${shortHash(table.fileName)}`;
  return `cin_${base || shortHash(table.fileName)}`;
}

function quote(value: string): string {
  return JSON.stringify(value);
}

/**
 * Pick selection keys that do not collide with the table's alphabet.
 * Digits are the normal choice; when the table itself uses digits, fall back
 * to Shift+1…0 (the convention used by QCode and many `.cin` tables).
 */
function selectKeysFor(alphabet: string): string {
  if (!/[0-9]/.test(alphabet)) return '';
  const shift = [...SHIFT_SELKEY].some((char) => alphabet.includes(char));
  return shift ? '' : SHIFT_SELKEY;
}

function buildSchemaYaml(
  table: CinTable,
  schemaId: string,
  name: string,
  description: string,
  pageSize: number,
  sentence: boolean,
): string {
  const lines: string[] = [];
  const alternativeSelectKeys = selectKeysFor(table.alphabet);
  if (/[0-9]/.test(table.alphabet) && !alternativeSelectKeys) {
    table.warnings.push('編碼用到數字，但 Shift+1…0 也被編碼佔用；候選只能用空白／方向鍵選。');
  }
  lines.push('---');
  lines.push('schema:');
  lines.push(`  schema_id: ${schemaId}`);
  lines.push(`  name: ${quote(name)}`);
  lines.push('  version: "0.1"');
  lines.push('  author: "cin-tables / 使用者匯入"');
  lines.push(`  description: ${quote(description)}`);
  lines.push('  dependencies: []');
  lines.push('switches:');
  lines.push('  - name: ascii_mode');
  lines.push('    reset: 0');
  lines.push('  - name: full_shape');
  lines.push('    reset: 0');
  lines.push('  - name: ascii_punct');
  lines.push('    reset: 0');
  lines.push('  - name: simplification');
  lines.push('    reset: 0');
  lines.push('engine:');
  lines.push('  processors:');
  for (const processor of [
    'ascii_composer',
    'recognizer',
    'key_binder',
    'speller',
    'punctuator',
    'selector',
    'navigator',
    'express_editor',
  ]) {
    lines.push(`    - ${processor}`);
  }
  lines.push('  segmentors:');
  for (const segmentor of ['ascii_segmentor', 'matcher', 'abc_segmentor', 'punct_segmentor', 'fallback_segmentor']) {
    lines.push(`    - ${segmentor}`);
  }
  lines.push('  translators:');
  lines.push('    - punct_translator');
  lines.push('    - table_translator');
  lines.push('  filters:');
  lines.push('    - simplifier');
  lines.push('    - uniquifier');
  lines.push('speller:');
  lines.push(`  alphabet: ${quote(table.alphabet)}`);
  lines.push('  delimiter: " "');
  lines.push(`  max_code_length: ${table.maxCodeLength}`);
  lines.push('translator:');
  lines.push(`  dictionary: ${schemaId}`);
  // CIN 沒有詞頻：候選順序照原表，選過的會由使用者詞典慢慢學習。
  lines.push('  enable_user_dict: true');
  lines.push('  enable_completion: true');
  lines.push('  enable_encoder: false');
  // 打開可把多個碼表條目組成句子（連打），但候選會以組合句優先；
  // 對快碼這類 1–3 碼的碼表會改變第一個候選，預設關閉。
  lines.push(`  enable_sentence: ${sentence ? 'true' : 'false'}`);
  lines.push('  strict_spelling: false');
  lines.push('menu:');
  lines.push(`  page_size: ${pageSize}`);
  if (alternativeSelectKeys) {
    lines.push(`  alternative_select_keys: ${quote(alternativeSelectKeys)}`);
    lines.push('key_binder:');
    lines.push('  bindings:');
    for (let index = 1; index <= 10; index += 1) {
      const symbol = alternativeSelectKeys[index - 1];
      if (!symbol) continue;
      lines.push(
        `    - { when: has_menu, accept: "Shift+${index % 10}", send: ${quote(symbol)} }`,
      );
    }
  }
  lines.push('simplifier:');
  lines.push('  opencc_config: t2s.json');
  lines.push('  option_name: simplification');
  lines.push('  tips: all');
  lines.push('');
  return lines.join('\n');
}

function orderByFrequency(entries: CinEntry[]): CinEntry[] {
  const groups = new Map<string, CinEntry[]>();
  for (const entry of entries) {
    const group = groups.get(entry.code);
    if (group) group.push(entry);
    else groups.set(entry.code, [entry]);
  }
  const ordered: CinEntry[] = [];
  for (const group of groups.values()) {
    const sorted = group
      .map((entry, index) => ({ entry, index, rank: cinFrequencyRank(entry.text) }))
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .map((item) => item.entry);
    ordered.push(...sorted);
  }
  return ordered;
}

function buildDictYaml(
  table: CinTable,
  schemaId: string,
  name: string,
  description: string,
  frequency: boolean,
): string {
  const counts = new Map<string, number>();
  const lines: string[] = [
    `# ${name} — generated from ${table.fileName}`,
    `# ${description}`,
    `# cin-frequency: ${frequency ? 'on' : 'off'}`,
    '---',
    `name: ${schemaId}`,
    'version: "0.1"',
    'sort: by_weight',
    'use_preset_vocabulary: false',
    'columns:',
    '  - text',
    '  - code',
    '  - weight',
    '...',
  ];
  const entries = frequency ? orderByFrequency(table.entries) : table.entries;
  for (const entry of entries) {
    const rank = counts.get(entry.code) ?? 0;
    counts.set(entry.code, rank + 1);
    const weight = Math.max(1, 100000 - rank);
    lines.push(`${entry.text}\t${entry.code}\t${weight}`);
  }
  lines.push('');
  return lines.join('\n');
}

function encode(text: string): ArrayBuffer {
  const bytes = new TextEncoder().encode(text);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/** Build the Rime schema/dictionary pair from a parsed table. */
export function buildCinRime(table: CinTable, options: CinImportOptions = {}): CinImportResult {
  const schemaId = cinSchemaId(table, options.schemaId);
  const name = table.cname || table.ename || table.fileName.replace(/\.[^.]*$/, '') || schemaId;
  const pageSize = Math.min(10, Math.max(1, Math.trunc(options.pageSize ?? 5)));
  const sentence = options.sentence === true;
  const frequency = options.frequency === true;
  const source = options.source || table.fileName;
  const order = frequency ? '同碼候選依 1994 字頻排序' : '候選順序依原表';
  const description = `由 ${source} 轉換的 ${name} 碼表：${table.entries.length} 條、最長 ${table.maxCodeLength} 碼；${order}。`;
  const schemaYaml = buildSchemaYaml(table, schemaId, name, description, pageSize, sentence);
  const dictYaml = buildDictYaml(table, schemaId, name, description, frequency);
  return {
    schemaId,
    name,
    sentence,
    frequency,
    files: [
      { name: `${schemaId}.schema.yaml`, data: encode(schemaYaml) },
      { name: `${schemaId}.dict.yaml`, data: encode(dictYaml) },
    ],
    entryCount: table.entries.length,
    maxCodeLength: table.maxCodeLength,
    alphabet: table.alphabet,
    encoding: table.encoding,
    fileName: table.fileName,
    warnings: table.warnings,
    sourceText: '',
    schemaYaml,
    dictYaml,
  };
}

/**
 * One-shot import: decode bytes, parse the table and produce Rime files.
 * `sourceLabel` is only used in the generated description/comment.
 */
export function cinToRimeFiles(
  bytes: Uint8Array | ArrayBuffer,
  fileName: string,
  sourceLabel = fileName,
  options: CinImportOptions = {},
): CinImportResult {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const decoded = decodeCinFile(view);
  const table = parseCin(decoded.text, fileName);
  table.encoding = decoded.encoding;
  const result = buildCinRime(table, { ...options, source: options.source || sourceLabel });
  result.sourceText = decoded.text;
  return result;
}

export const CIN_SHIFT_SELECT_KEYS = SHIFT_SELKEY;
