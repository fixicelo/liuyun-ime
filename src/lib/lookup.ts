/**
 * 「字→碼」查碼用的純資料層。
 *
 * sidebar 只讀 repo 內 bundled 的 Rime 原始字典（`public/engine/source/`）；
 * 從方案包下載的 `*.table.bin` 是編譯過的二進位、沒有原始碼表，所以那些方案
 * 會回空清單，由 UI 誠實顯示「此方案沒有可查的原始碼表」。
 *
 * 這裡不碰 DOM、fetch 或 storage，方便用 node:test 直接驗證解析規則。
 */

/** 方案 id → 原始字典檔名。順序就是 UI 顯示多個碼的順序。 */
const SCHEMA_DICT_FILES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  // 朙月拼音、朙月拼音·語句流、朙月拼音·全拼共用同一份字典。
  luna_pinyin: ['luna_pinyin.dict.yaml'],
  luna_pinyin_fluency: ['luna_pinyin.dict.yaml'],
  luna_quanpin: ['luna_pinyin.dict.yaml'],

  terra_pinyin: ['terra_pinyin.dict.yaml'],
  stroke: ['stroke.dict.yaml'],

  // cangjie5.dict.yaml 本身只有 import 與詞彙規則，單字在 base 裡。
  cangjie5: ['cangjie5.dict.yaml', 'cangjie5.base.dict.yaml'],
  // 倉頡速成（express）沿用同一組倉頡碼表。
  cangjie5_express: ['cangjie5.dict.yaml', 'cangjie5.base.dict.yaml'],

  // 速成：quick5.dict.yaml 匯入 base 與增補字表，實際上沒有自己的碼。
  quick5: ['quick5.dict.yaml', 'quick5.supplement.dict.yaml', 'cangjie5.base.dict.yaml'],
});

/** 這個方案有哪些可查的原始字典；未知／只有 .bin 的方案回空陣列。 */
export function dictFilesForSchema(schemaId: string): string[] {
  const files = SCHEMA_DICT_FILES[schemaId];
  return files ? [...files] : [];
}

/** 支援查碼的方案 id；UI 可用來判斷「已啟用但不能查」的方案。 */
export function lookupSchemaIds(): string[] {
  return Object.keys(SCHEMA_DICT_FILES);
}

/**
 * 解析 Rime 字典。
 *
 * - 先跳過 YAML header：第一個 `...` 之前全部不看（`---`、`name:`、`columns:`…）。
 * - 只收 `<term>\t<code>`；第三欄以後（weight、stem…）忽略。
 * - 空白行、`#` 註解、`---` / `...` 與沒有 TAB 的 YAML 行都跳過。
 * - 同一個詞可以有多個碼；重複的碼去重、保留原始順序。
 * - 詞或碼是空字串的行不計入（例如 `詞\t`、`\t碼`）。
 */
export function parseRimeDict(text: string): Map<string, string[]> {
  const entries = new Map<string, string[]>();
  if (!text) return entries;

  const lines = text.split(/\r?\n/);
  const headerEnd = lines.findIndex((line) => line.trim() === '...');
  const body = headerEnd === -1 ? lines : lines.slice(headerEnd + 1);

  for (const line of body) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed === '---' || trimmed === '...') continue;
    // YAML header／metadata 不用 TAB 分隔；真正的字典條目一定有 TAB。
    if (!line.includes('\t')) continue;

    const fields = line.split('\t');
    const term = (fields[0] ?? '').trim();
    const code = (fields[1] ?? '').trim();
    if (!term || !code || term.startsWith('#') || code.startsWith('#')) continue;

    const existing = entries.get(term);
    if (!existing) {
      entries.set(term, [code]);
      continue;
    }
    if (!existing.includes(code)) existing.push(code);
  }

  return entries;
}

/**
 * 速成的碼是「倉頡首碼 + 尾碼」，但原始 cangjie5.base 存的是完整倉頡碼。
 * 查碼時在這裡推導，讓 quick5 顯示 `of` 而不是 `onf`。
 */
function quickCode(code: string): string {
  return code
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => (part.length <= 2 ? part : `${part[0]}${part[part.length - 1]}`))
    .join(' ');
}

const CODE_TRANSFORMS: Readonly<Record<string, (code: string) => string>> = {
  quick5: quickCode,
  // 倉頡五代·快打模式同樣取首尾碼。
  cangjie5_express: quickCode,
};

/** 同一個方案可能由多份字典組成（例如 cangjie5 主檔 + base）。 */
export interface LookupDictionary {
  schema: string;
  /** 已解析的字典，依顯示順序排列。 */
  entries: ReadonlyArray<ReadonlyMap<string, string[]>>;
}

export interface LookupGroup {
  schema: string;
  /** 多個碼，已去重並保留字典順序。 */
  codes: string[];
  /** 詞不在字典裡，碼是逐字組合出來的。 */
  composed?: boolean;
}

/**
 * 查詢詞在每個方案裡的碼。
 *
 * 查詢會 trim；空查詢直接回空陣列。精確比對詞，不做前綴或模糊搜尋。
 * 只有真的查到碼的方案才會出現在結果裡（UI 另外處理「查無此字」）。
 */
export function lookupCodes(
  query: string,
  dicts: Iterable<LookupDictionary>,
): LookupGroup[] {
  const term = query.trim();
  if (!term) return [];

  const groups: LookupGroup[] = [];
  for (const dict of dicts) {
    const codes = codesForTerm(dict, term);
    if (codes.length > 0) {
      groups.push({ schema: dict.schema, codes });
      continue;
    }

    // 詞典通常只收單字（朙月拼音就是），查「你好」時要逐字取碼再組合。
    // 這是「逐字組合」，不是詞典真的收錄了這個詞，UI 會標示。
    if ([...term].length > 1) {
      const parts: string[] = [];
      let complete = true;
      for (const char of term) {
        const charCodes = codesForTerm(dict, char);
        if (charCodes.length === 0) {
          complete = false;
          break;
        }
        parts.push(charCodes[0]!);
      }
      if (complete) groups.push({ schema: dict.schema, codes: [parts.join(' ')], composed: true });
    }
  }
  return groups;
}

/** 單一方案裡，某個詞（或單字）的所有碼；套用速成首尾碼轉換。 */
function codesForTerm(dict: LookupDictionary, term: string): string[] {
  const codes: string[] = [];
  const transform = CODE_TRANSFORMS[dict.schema];
  for (const entries of dict.entries) {
    const found = entries.get(term);
    if (!found) continue;
    for (const code of found) {
      const normalized = transform ? transform(code) : code;
      if (normalized && !codes.includes(normalized)) codes.push(normalized);
    }
  }
  return codes;
}
