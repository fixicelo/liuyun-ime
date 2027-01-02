/**
 * Rime prelude `symbols.yaml` 的解析與搜尋。
 *
 * 這個檔案是純函式，不碰 DOM 也不依賴瀏覽器：content script 用 fetch 取得
 * `engine/prelude/symbols.yaml`（沒有 web_accessible_resources 時由呼叫端
 * 提供內嵌備援），單元測試則直接讀 repo 裡的原檔。
 *
 * 檔案格式是 Rime 的 patch YAML：
 *
 *   patch:
 *     symbols:
 *   #符號、電腦
 *       '/fh': [ ©, ®, … ]
 *
 * 類別 key 前面的註解就是中文標籤。這裡刻意不引入整套 YAML parser（內容
 * script 會多背好幾百 KB），只解析 `symbols:` 底下的單行 inline array；
 * 遇到不認得的行就跳過，不讓一個怪符號害整個面板空白。
 */

export interface SymbolCategory {
  /** Rime 的類別 key，例如 `/fh`。 */
  key: string;
  /** 註解提供的中文標籤；沒有標籤時退回 key。 */
  label: string;
  symbols: string[];
}

/** 把 flow sequence 的內容拆成 scalar；支援單／雙引號與 `''` 脫逸。 */
function splitFlowItems(raw: string): string[] {
  const items: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;

  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    if (quote) {
      if (quote === '"' && char === '\\' && index + 1 < raw.length) {
        current += raw[index + 1] ?? '';
        index += 1;
        continue;
      }
      if (char === quote) {
        if (quote === "'" && raw[index + 1] === "'") {
          current += "'";
          index += 1;
          continue;
        }
        quote = null;
        continue;
      }
      current += char;
      continue;
    }

    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === ',') {
      const value = current.trim();
      if (value) items.push(value);
      current = '';
      continue;
    }
    // 行內註解：flow array 裡只有空白後接 # 才開始註解。
    if (char === '#' && (current === '' || /\s$/.test(current))) break;
    current += char;
  }

  const last = current.trim();
  if (last) items.push(last);
  return items;
}

/** 解析 symbols: 區段；找不到或格式壞掉時回傳空陣列。 */
export function parseSymbolCategories(yaml: string): SymbolCategory[] {
  const lines = yaml.split(/\r?\n/);
  let start = -1;
  let baseIndent = 0;

  for (let index = 0; index < lines.length; index += 1) {
    const match = /^(\s*)symbols:\s*(?:#.*)?$/.exec(lines[index] ?? '');
    if (!match) continue;
    start = index + 1;
    baseIndent = match[1]?.length ?? 0;
    break;
  }
  if (start < 0) return [];

  const categories: SymbolCategory[] = [];
  let label = '';

  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const trimmed = line.trim();
    if (!trimmed) continue;

    if (trimmed.startsWith('#')) {
      label = trimmed.slice(1).trim();
      continue;
    }

    const indent = line.match(/^\s*/)?.[0].length ?? 0;
    // symbols: 之後的第一個同層／更外層 key 代表區段結束。
    if (indent <= baseIndent) break;

    const match = /^\s*(?:'([^']*)'|"([^"]*)"|([^:\s][^:]*?))\s*:\s*\[(.*)\]\s*(?:#.*)?$/.exec(line);
    if (!match) continue;
    const key = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    const symbols = splitFlowItems(match[4] ?? '');
    if (!key || symbols.length === 0) continue;
    categories.push({ key, label: label || key, symbols });
  }

  return categories;
}

/**
 * 搜尋類別：query 比對中文標籤、類別 key（含去掉 `/`）或任何符號本身。
 * 空 query 回傳全部；回傳的物件是拷貝，呼叫端可以放心改。
 */
export function filterSymbolCategories(
  categories: readonly SymbolCategory[],
  query: string,
): SymbolCategory[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return categories.map((category) => ({ ...category, symbols: [...category.symbols] }));

  const result: SymbolCategory[] = [];
  for (const category of categories) {
    const label = category.label.toLocaleLowerCase();
    const rawKey = category.key.toLocaleLowerCase();
    const bareKey = rawKey.replace(/^\//, '');
    if (label.includes(needle) || rawKey.includes(needle) || bareKey === needle) {
      result.push({ ...category, symbols: [...category.symbols] });
      continue;
    }
    const symbols = category.symbols.filter((symbol) => symbol.toLocaleLowerCase().includes(needle));
    if (symbols.length > 0) result.push({ ...category, symbols });
  }
  return result;
}

/** 給 UI 顯示的「N 個符號」。 */
export function symbolCount(categories: readonly SymbolCategory[]): number {
  return categories.reduce((total, category) => total + category.symbols.length, 0);
}
