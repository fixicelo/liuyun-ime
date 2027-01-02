/**
 * 程式碼模式：在編輯器網站把 Tab、翻頁鍵、標點交還給頁面。
 *
 * 這裡刻意不 import 其他模組，讓單元測試可以直接用 node --experimental-strip-types 載入。
 */

/** 這些主機預設就是編輯器；Tab／快捷鍵／翻頁鍵應優先給編輯器。 */
export const CODE_EDITOR_HOSTS = [
  'vscode.dev',
  'github.dev',
  'stackblitz.com',
  'codesandbox.io',
  'replit.com',
  'gitpod.io',
  'codepen.io',
  'jsfiddle.net',
];

/** 與 settings.isBlacklisted 相同的比對：子網域也算、忽略前導點與 port。 */
export function matchesHost(hostname: string, list: string[]): boolean {
  const host = hostname.toLowerCase();
  return list.some((entry) => {
    const value = entry.toLowerCase().replace(/^\.+/, '').replace(/:\d+$/, '');
    return Boolean(value) && (host === value || host.endsWith(`.${value}`));
  });
}

export function isCodeModeHost(hostname: string, settings: { codeModeSites: string[] }): boolean {
  return matchesHost(hostname, settings.codeModeSites);
}
