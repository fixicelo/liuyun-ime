/**
 * 共用的 e2e 工具：啟動 Chrome、連 CDP、開擴充功能頁、打字、讀候選窗。
 *
 * 這些測試是「真瀏覽器 + 真 WASM 引擎」，不是 mock；所以需要先 `pnpm build`。
 * 路徑與瀏覽器都可以用環境變數覆寫：
 *   RIME_EXT     擴充功能目錄（預設 .output/chrome-mv3）
 *   RIME_CHROME  Chrome 執行檔（預設自動找 Playwright 快取與 /Applications）
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const EXT = process.env.RIME_EXT
  ? path.resolve(process.env.RIME_EXT)
  : path.join(repoRoot, '.output', 'chrome-mv3');

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const log = (...args) => console.log('[e2e]', ...args);

function executableIfFile(candidate) {
  try {
    return fs.statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function newestPlaywrightChrome() {
  const cacheRoots = [];
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) cacheRoots.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
  const home = os.homedir();
  if (process.platform === 'darwin') {
    cacheRoots.push(path.join(home, 'Library', 'Caches', 'ms-playwright'));
  } else if (process.platform === 'win32') {
    cacheRoots.push(path.join(home, 'AppData', 'Local', 'ms-playwright'));
  } else {
    cacheRoots.push(path.join(process.env.XDG_CACHE_HOME || path.join(home, '.cache'), 'ms-playwright'));
  }
  const entries = [];
  for (const cacheRoot of new Set(cacheRoots)) {
    try {
      for (const name of fs.readdirSync(cacheRoot)) {
        if (/^chromium-\d+$/.test(name)) entries.push({ cacheRoot, name });
      }
    } catch {
      // 這個平台的 Playwright 快取不存在，繼續找下一個。
    }
  }
  entries.sort((a, b) => Number(b.name.split('-')[1]) - Number(a.name.split('-')[1]));
  for (const { cacheRoot, name } of entries) {
    const base = path.join(cacheRoot, name);
    const roots = [
      path.join(base, 'chrome-mac-arm64'),
      path.join(base, 'chrome-mac-x64'),
      path.join(base, 'chrome-linux'),
      path.join(base, 'chrome-linux64'),
    ];
    for (const root of roots) {
      const candidates = [
        path.join(root, 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing'),
        path.join(root, 'chrome'),
        path.join(root, 'chrome.exe'),
      ];
      for (const candidate of candidates) if (executableIfFile(candidate)) return candidate;
    }
  }
  return null;
}

/** 找出可用的 Chrome／Chromium；找不到就給出可行動的錯誤訊息。 */
export function findChrome() {
  if (process.env.RIME_CHROME) {
    if (!executableIfFile(process.env.RIME_CHROME)) {
      throw new Error(`RIME_CHROME 指到的檔案不存在：${process.env.RIME_CHROME}`);
    }
    return process.env.RIME_CHROME;
  }
  // 先找 Playwright 的 Chrome for Testing：Chrome 穩定版已移除 `--load-extension`，
  // 用它跑會「擴充功能沒載入」而測試全部 timeout。
  const playwright = newestPlaywrightChrome();
  if (playwright) return playwright;
  const candidates = [
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
  ];
  for (const candidate of candidates) if (executableIfFile(candidate)) return candidate;
  throw new Error(
    '找不到 Chrome／Chromium。請安裝 Google Chrome，或設定 RIME_CHROME=/path/to/chrome，' +
      '或 `pnpm exec playwright install chromium`。',
  );
}

/** 每個測試用獨立的 profile，避免互相污染與殘留鎖檔。 */
export function profileFor(name) {
  const dir = path.join(os.tmpdir(), `rime-e2e-${name}-${process.pid}`);
  fs.rmSync(dir, { recursive: true, force: true });
  return dir;
}

/** 擴充功能的 ID 由載入路徑的 SHA-256 推導（Chrome 的未打包擴充功能規則）。 */
export function extensionIdFor(extensionPath = EXT) {
  const hex = createHash('sha256').update(extensionPath).digest('hex').slice(0, 32);
  return [...hex].map((char) => String.fromCharCode(97 + parseInt(char, 16))).join('');
}

export class CDP {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.next = 1;
    this.pending = new Map();
    this.events = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
    this.ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      } else if (message.method) {
        this.events.push(message);
      }
    };
  }

  send(method, params = {}) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression, timeout = 60000) {
    const result = await Promise.race([
      this.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`eval timeout ${timeout}ms`)), timeout)),
    ]);
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || JSON.stringify(result.exceptionDetails));
    }
    return result.result?.value;
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

export async function cdpFetch(cdpPort, pathname, options) {
  const response = await fetch(`http://127.0.0.1:${cdpPort}${pathname}`, options);
  return response.json();
}

export async function waitFor(callback, { timeout = 30000, interval = 120, what = 'condition' } = {}) {
  const started = Date.now();
  let lastError;
  while (Date.now() - started < timeout) {
    try {
      const value = await callback();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`等待 ${what} 逾時（${timeout}ms）${lastError ? `：${lastError.message}` : ''}`);
}

/** 啟動 Chrome；回傳的物件有 kill()，測試結束務必呼叫。 */
export function launchChrome({ cdpPort, profile, url, headless = true, extraArgs = [] }) {
  const args = [
    ...(headless ? ['--headless=new'] : []),
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--remote-allow-origins=*',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=DisableLoadExtensionCommandLineSwitch',
    `--disable-extensions-except=${EXT}`,
    `--load-extension=${EXT}`,
    '--allow-insecure-localhost',
    url,
    ...extraArgs,
  ];
  const child = spawn(findChrome(), args, { stdio: ['ignore', 'ignore', 'ignore'] });
  return {
    child,
    kill() {
      try {
        child.kill('SIGKILL');
      } catch {}
    },
  };
}

/** 等 Chrome 的 CDP 端點起來（新 profile 啟動要幾百毫秒）。 */
export async function waitForCdp(cdpPort, timeout = 60000) {
  return waitFor(
    async () => {
      try {
        await cdpFetch(cdpPort, '/json/version');
        return true;
      } catch {
        return false;
      }
    },
    { timeout, what: `CDP ${cdpPort} 就緒` },
  );
}

/** 等候選窗的頁碼／狀態列真的更新（overlay 文字出現時狀態列可能還空著）。 */
export async function waitForCandidateLabels(cdp, { timeout = 20000 } = {}) {
  return waitFor(
    async () =>
      await cdp.eval(`(() => {
        const root = document.getElementById('rime-ime-overlay')?.shadowRoot;
        if (!root) return null;
        const page = root.querySelector('.page')?.textContent ?? '';
        const status = root.querySelector('.sr-status')?.textContent ?? '';
        const brand = root.querySelector('.brand')?.textContent ?? '';
        return page && status ? { page, status, brand } : null;
      })()`),
    { timeout, what: '候選窗狀態列更新' },
  );
}

/** 等 content script 掛好（entrypoints/content.ts 在 start() 後會標記）。 */
export async function waitForIme(cdp, timeout = 15000) {
  return waitFor(() => cdp.eval(`document.documentElement.dataset.rimeIme === 'ready'`), {
    timeout,
    what: 'content script 就緒',
  });
}

export async function waitForPageTarget(cdpPort, urlPrefix, timeout = 60000) {
  return waitFor(
    async () => {
      const targets = await cdpFetch(cdpPort, '/json/list');
      return targets.find((target) => target.type === 'page' && (target.url || '').startsWith(urlPrefix));
    },
    { timeout, what: `頁面 ${urlPrefix}` },
  );
}

/**
 * 自動按下頁內確認框。
 *
 * 設定頁的確認已由 window.confirm 改成同一個 <dialog>；e2e 測的是「控制項有沒有
 * 寫進 storage」，不是確認框本身，所以在頁面載入時裝一個 observer 直接按確定。
 */
const AUTO_CONFIRM_SCRIPT = `(() => {
  if (window.__dshAutoConfirm) return;
  window.__dshAutoConfirm = true;
  const tick = () => {
    const dialog = document.querySelector('#ask-dialog[open]');
    if (!dialog) return;
    const confirm = dialog.querySelector('[data-ask-confirm]');
    if (confirm) confirm.click();
  };
  const start = () => {
    new MutationObserver(tick).observe(document.documentElement, { childList: true, subtree: true });
    tick();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})();`;

/** 開一個擴充功能頁（options/welcome/…）並等到它在擴充功能 origin 下可用。 */
export async function openExtensionPage(cdpPort, id, pathname) {
  await waitForCdp(cdpPort);
  const target = await cdpFetch(cdpPort, `/json/new?chrome-extension://${id}/${pathname}`, { method: 'PUT' });
  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable').catch(() => undefined);
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: AUTO_CONFIRM_SCRIPT }).catch(() => undefined);
  await cdp.eval(AUTO_CONFIRM_SCRIPT).catch(() => undefined);
  await waitFor(
    async () =>
      await cdp.eval(
        'typeof chrome !== "undefined" && !!chrome.storage && location.protocol === "chrome-extension:"',
      ),
    { timeout: 30000, what: '擴充功能頁就緒' },
  );
  return cdp;
}

/** 寫入 settings（合併既有值），讓每個測試從已知狀態開始。 */
export async function patchSettings(page, patch) {
  return page.eval(`(async () => {
    const current = (await chrome.storage.local.get('settings')).settings || {};
    await chrome.storage.local.set({ settings: { ...current, ...${JSON.stringify(patch)} } });
    return 'ok';
  })()`);
}

export function startStaticServer({ host = '127.0.0.1', port, html }) {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end(html);
  });
  const ready = new Promise((resolve) => server.listen(port, host, resolve));
  return {
    ready,
    url: `http://${host}:${port}/`,
    close() {
      try {
        server.close();
      } catch {}
    },
  };
}

const KEY_CODES = { Escape: 27, ' ': 32, '`': 192 };

/** 送一次 keydown/keyup；`text` 有值才會被輸入內容當成字元。 */
export async function pressKey(cdp, key, { code, text, vk } = {}) {
  const keyCode = vk ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : KEY_CODES[key] ?? 0);
  const keyValue = code ?? (key.length === 1 ? `Key${key.toUpperCase()}` : key);
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code: keyValue,
    ...(text ? { text, unmodifiedText: text } : {}),
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key,
    code: keyValue,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  });
}

/**
 * 冷啟動暖機：第一個按鍵可能撞上引擎建立 session 而被吃掉。
 * 先打一個 x 再 Escape（不會留下內容），後續的 typeText 就穩定。
 */
export async function warmUpIme(cdp, { inputSelector = '#i' } = {}) {
  await cdp.eval(`(() => { const el = document.querySelector(${JSON.stringify(inputSelector)}); if (el) { el.value = ''; el.focus(); } })()`);
  await pressKey(cdp, 'x', { text: 'x' });
  await sleep(400);
  await pressKey(cdp, 'Escape');
  await sleep(150);
  await cdp.eval(`(() => { const el = document.querySelector(${JSON.stringify(inputSelector)}); if (el) { el.value = ''; el.focus(); } })()`);
}

export async function typeText(cdp, text, { waitMs = 300, perKeyMs = 50 } = {}) {
  for (const char of text) {
    await pressKey(cdp, char, { text: char });
    await sleep(perKeyMs);
  }
  await sleep(waitMs);
}

export async function pressEscape(cdp) {
  await pressKey(cdp, 'Escape');
}

/** 讀候選窗（或 iframe relay 的 top overlay）文字。 */
export async function overlayText(cdp, hostId = 'rime-ime-overlay') {
  return cdp.eval(
    `(() => { const host = document.getElementById(${JSON.stringify(hostId)}); return host && host.shadowRoot ? host.shadowRoot.textContent : ''; })()`,
  );
}

export async function waitForOverlay(cdp, pattern, { timeout = 20000, hostId } = {}) {
  const started = Date.now();
  let last = '';
  while (Date.now() - started < timeout) {
    last = await overlayText(cdp, hostId).catch(() => '');
    if (last && (!pattern || pattern.test(last))) return last;
    await sleep(120);
  }
  return last;
}

/** 註冊一個保證會跑的清理函式（測試失敗時也不會留 Chrome 在背景）。 */
export function withCleanup() {
  const cleanups = [];
  const run = () => {
    while (cleanups.length) {
      try {
        cleanups.pop()();
      } catch {}
    }
  };
  process.on('exit', run);
  process.on('SIGINT', () => {
    run();
    process.exit(130);
  });
  return (fn) => cleanups.push(fn);
}
