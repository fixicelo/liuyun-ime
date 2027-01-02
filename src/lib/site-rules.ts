/**
 * 網站層級的規則比對（純函式，沒有瀏覽器 API）。
 *
 * 規則是 `網域` 或 `網域/路徑`，兩種寫法都支援子網域：
 * - `example.com`       → example.com 與所有子網域
 * - `*.example.com`     → 只比子網域（不含 example.com 本身）
 * - `example.com/docs`  → 該網域下的 /docs 前綴
 * - `example.com/wiki/*` → 路徑可用 `*` 跨段落
 *
 * 優先序：路徑越長越優先，其次是完全相符的網域 > `*.` 萬用網域 > 一般網域，
 * 最後才用網域長度決勝。所以 `example.com/docs` 會蓋過 `example.com`，
 * 而 `a.example.com` 會蓋過 `*.example.com`。
 */

export interface SiteRule {
  host: string;
  path: string;
}

export interface CoveringSite<T> extends SiteRule {
  rule: string;
  value: T;
}

/** 把 `example.com/docs` 拆成網域與路徑；沒有斜線就是整個網域。 */
export function splitSiteRule(rule: string): SiteRule {
  const value = rule
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/^\/+/, '');
  const slash = value.indexOf('/');
  const host = (slash < 0 ? value : value.slice(0, slash))
    .toLowerCase()
    .replace(/^[.]+|[.]+$/g, '')
    .replace(/:\d+$/, '');
  const path = slash < 0 ? '' : value.slice(slash);
  return { host, path };
}

/** 路徑規則：`/docs` 是貼齊段落邊界的前綴，`*` 可跨路徑段落（例：`/wiki/*`）。 */
export function pathMatches(pathname: string, pattern: string): boolean {
  if (!pattern) return true;
  const parts = pattern.split('*');
  // 單段前綴要貼齊段落邊界：`/docs` 只涵蓋 `/docs` 與 `/docs/...`，
  // 不能吃掉 `/docsfoo` 這種同前綴但不同段落的路徑。
  if (parts.length === 1) {
    const boundary = pattern.endsWith('/') ? pattern : `${pattern}/`;
    return pathname === pattern || pathname.startsWith(boundary);
  }
  let index = 0;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i] ?? '';
    if (!part) continue;
    const found = pathname.indexOf(part, i === 0 ? 0 : index);
    if (found < 0) return false;
    // 第一個片段必須貼齊開頭，否則 /blog/docs 也會命中 /docs。
    if (i === 0 && found !== 0) return false;
    index = found + part.length;
  }
  return true;
}

export function isWildcardHost(host: string): boolean {
  return host.startsWith('*.');
}

/**
 * 找出涵蓋這個 hostname＋pathname 的網站規則；沒有符合的就回 `null`。
 */
export function coveringSite<T>(
  hostname: string,
  pathname: string,
  map: Record<string, T>,
): CoveringSite<T> | null {
  const host = hostname.toLowerCase();
  const path = pathname || '/';
  let best: { rule: string; parts: SiteRule; value: T; score: number } | null = null;
  for (const [rule, value] of Object.entries(map)) {
    const parts = splitSiteRule(rule);
    if (!parts.host) continue;
    const wildcard = isWildcardHost(parts.host);
    const base = wildcard ? parts.host.slice(2) : parts.host;
    if (!base) continue;
    const exact = host === parts.host;
    const matches = wildcard ? host.endsWith(`.${base}`) : exact || host.endsWith(`.${parts.host}`);
    if (!matches) continue;
    if (!pathMatches(path, parts.path)) continue;
    const specificity = exact ? 2 : wildcard ? 1 : 0;
    const score = parts.path.length * 10000 + specificity * 1000 + base.length;
    if (!best || score > best.score) best = { rule, parts, value, score };
  }
  return best ? { rule: best.rule, host: best.parts.host, path: best.parts.path, value: best.value } : null;
}
