/**
 * `custom_phrase.txt` 的純解析／序列化。
 *
 * Rime 的 custom_phrase 是一行一條、以 TAB 分隔的純文字：
 *
 *     詞<TAB>碼
 *     # 註解
 *
 * 第三個欄位之後（例如權重）Rime 會原樣使用，這裡也保留，不在 UI 編輯。
 * 這個模組刻意不碰 DOM／瀏覽器 API：options 的視覺化列表與原始 textarea
 * 都只透過這裡的函式同步，單元測試才能直接餵字串驗證 round-trip。
 *
 * 幾個重要規則：
 * - 註解（`#` 開頭）與空行永遠原樣保留，不因為列表編輯被吃掉。
 * - 格式錯誤的行也原樣保留，只回報行號；呼叫端可以切回原始模式修。
 * - 未經編輯的行以 `raw` 原樣序列化，所以 CRLF 正規化後也能精確 round-trip。
 */

export type PhraseLineKind = 'blank' | 'comment' | 'phrase' | 'invalid';

export interface PhraseLine {
  /** 正規化文字中的行號（從 1 開始）。 */
  line: number;
  /** 原始行內容（不含換行）；註解、空行、錯誤行都靠它 round-trip。 */
  raw: string;
  kind: PhraseLineKind;
  /** 詞（kind === 'phrase' 時有值，已 trim）。 */
  term?: string;
  /** 碼（kind === 'phrase' 時有值，已 trim）。 */
  code?: string;
  /** 碼之後的欄位（通常是權重），保持原始字串。 */
  extra?: string[];
  /** 格式錯誤訊息（kind === 'invalid' 時有值）。 */
  error?: string;
}

export interface PhraseEntry {
  /** 在 `PhraseDocument.lines` 的索引（0 開始）。 */
  lineIndex: number;
  /** 原始行號（1 開始），供編輯／刪除定位。 */
  line: number;
  term: string;
  code: string;
  extra: string[];
}

export interface PhraseParseError {
  line: number;
  message: string;
}

export interface PhraseDocument {
  /** 換行已正規化為 LF 的文字。 */
  text: string;
  lines: PhraseLine[];
  entries: PhraseEntry[];
  errors: PhraseParseError[];
  /** 有效短語筆數（不含註解、空行、錯誤行）。 */
  count: number;
  /** 沒有任何格式錯誤。 */
  ok: boolean;
  /** 第一條錯誤訊息。 */
  error?: string;
}

export type PhraseEdit =
  | { ok: true; text: string; document: PhraseDocument }
  | { ok: false; error: string; document: PhraseDocument };

export function normalizePhraseText(source: string): string {
  return source.replace(/\r\n?/g, '\n');
}

export function phraseFormatError(line: number): string {
  return `第 ${line} 行格式應為「詞<TAB>碼」`;
}

/**
 * 解析整份 custom_phrase.txt。
 *
 * 分類順序：先 trim，空行、`#` 註解跳過，
 * 其餘以 TAB 切開；少於兩欄或詞／碼空白就是錯誤行。錯誤行不中斷解析，
 * 後面的有效短語照樣列出（錯誤訊息仍取第一條）。
 */
export function parsePhraseDocument(source: string): PhraseDocument {
  const text = normalizePhraseText(source);
  const lines: PhraseLine[] = [];
  const entries: PhraseEntry[] = [];
  const errors: PhraseParseError[] = [];

  for (const [index, raw] of text.split('\n').entries()) {
    const line = index + 1;
    const trimmed = raw.trim();
    if (!trimmed) {
      lines.push({ line, raw, kind: 'blank' });
      continue;
    }
    if (trimmed.startsWith('#')) {
      lines.push({ line, raw, kind: 'comment' });
      continue;
    }
    const parts = trimmed.split('\t');
    const term = (parts[0] ?? '').trim();
    const code = (parts[1] ?? '').trim();
    if (parts.length < 2 || !term || !code) {
      const message = phraseFormatError(line);
      lines.push({ line, raw, kind: 'invalid', error: message });
      errors.push({ line, message });
      continue;
    }
    const extra = parts.slice(2);
    lines.push({ line, raw, kind: 'phrase', term, code, extra });
    entries.push({ lineIndex: index, line, term, code, extra });
  }

  const first = errors[0];
  return {
    text,
    lines,
    entries,
    errors,
    count: entries.length,
    ok: errors.length === 0,
    ...(first ? { error: first.message } : {}),
  };
}

/** 把行模型接回文字；不重新格式化任何一行，註解與錯誤行因此能原樣保留。 */
export function serializePhraseLines(lines: readonly PhraseLine[]): string {
  return lines.map((line) => line.raw).join('\n');
}

export function serializePhraseDocument(document: PhraseDocument): string {
  return serializePhraseLines(document.lines);
}

/**
 * 驗證表單輸入。回傳 null 代表可寫入；錯誤訊息給 UI 直接顯示。
 *
 * 詞不能以 `#` 開頭（存檔後會被 Rime 當成註解），詞與碼都不能有 TAB／換行
 * （會破壞一行一條的格式）。碼必填：custom_phrase 靠碼對應輸入。
 */
export function validatePhraseFields(termInput: string, codeInput: string): string | null {
  const term = termInput.trim();
  const code = codeInput.trim();
  if (!term) return '詞不能空白';
  if (!code) return '碼不能空白';
  if (/[\t\r\n]/.test(term)) return '詞不能包含 TAB 或換行';
  if (/[\t\r\n]/.test(code)) return '碼不能包含 TAB 或換行';
  if (term.startsWith('#')) return '詞不能以 # 開頭，會被當成註解';
  return null;
}

/** 把新短語接到文件尾端；既有每一行（含註解、空行、錯誤行）都不動。 */
export function appendPhrase(source: string, termInput: string, codeInput: string): PhraseEdit {
  const document = parsePhraseDocument(source);
  const invalid = validatePhraseFields(termInput, codeInput);
  if (invalid) return { ok: false, error: invalid, document };
  const line = `${termInput.trim()}\t${codeInput.trim()}`;
  const base = document.text;
  const text = !base
    ? line
    : base.endsWith('\n')
      ? `${base}${line}`
      : `${base}\n${line}`;
  return { ok: true, text, document: parsePhraseDocument(text) };
}

/** 改寫指定行（1 開始）的詞與碼；註解、空行、其他欄位都不動。 */
export function updatePhrase(
  source: string,
  lineNumber: number,
  termInput: string,
  codeInput: string,
): PhraseEdit {
  const document = parsePhraseDocument(source);
  const invalid = validatePhraseFields(termInput, codeInput);
  if (invalid) return { ok: false, error: invalid, document };

  const index = document.lines.findIndex((line) => line.line === lineNumber);
  const target = index >= 0 ? document.lines[index] : undefined;
  if (!target || target.kind !== 'phrase') {
    return { ok: false, error: '找不到要編輯的短語行', document };
  }

  const raw = [termInput.trim(), codeInput.trim(), ...(target.extra ?? [])].join('\t');
  const lines = document.lines.map((line, at) => (at === index ? { ...line, raw } : line));
  const text = serializePhraseLines(lines);
  return { ok: true, text, document: parsePhraseDocument(text) };
}

/** 刪掉指定行（1 開始）；只接受有效的短語行，避免誤刪註解或錯誤行。 */
export function deletePhrase(source: string, lineNumber: number): PhraseEdit {
  const document = parsePhraseDocument(source);
  const index = document.lines.findIndex((line) => line.line === lineNumber);
  const target = index >= 0 ? document.lines[index] : undefined;
  if (!target || target.kind !== 'phrase') {
    return { ok: false, error: '找不到要刪除的短語行', document };
  }
  const text = serializePhraseLines(document.lines.filter((_, at) => at !== index));
  return { ok: true, text, document: parsePhraseDocument(text) };
}

/**
 * 同一個詞出現多次的次數表（給列表標「重複」）。
 * Rime 會把同詞的多條一起載入，不是錯誤，但值得提醒使用者。
 */
export function duplicateTermCounts(entries: readonly PhraseEntry[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.term, (counts.get(entry.term) ?? 0) + 1);
  }
  return counts;
}
