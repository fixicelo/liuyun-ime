/**
 * 產生商店用素材：
 *   store/assets/screenshot-1-welcome.png   1280×800
 *   store/assets/screenshot-2-typing.png    1280×800
 *   store/assets/screenshot-3-schemes.png   1280×800
 *   store/assets/screenshot-4-settings.png  1280×800
 *   store/assets/promo-440x280.png          440×280
 *   store/assets/icon-128.png               128×128
 *
 * 前置：`pnpm build`（需要 .output/chrome-mv3）。執行：`node scripts/capture-store-assets.mjs`
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CDP,
  extensionIdFor,
  launchChrome,
  log,
  openExtensionPage,
  patchSettings,
  profileFor,
  sleep,
  typeText,
  waitFor,
  waitForPageTarget,
} from '../tests/e2e/lib/harness.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'store', 'assets');
const PORT = Number(process.env.RIME_ASSET_PORT ?? 9550);
const CDP_PORT = Number(process.env.RIME_ASSET_CDP_PORT ?? 9551);
fs.mkdirSync(OUT, { recursive: true });

const html = (body, style = '') => `<!doctype html><meta charset="utf-8"><style>
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, "SF Pro Text", "Noto Sans TC", system-ui, sans-serif; }
  ${style}
</style><body>${body}</body>`;

const typingPage = html(
  `<main class="wrap">
    <div class="eyebrow">流雲輸入法</div>
    <h1>在網頁裡，直接打中文。</h1>
    <p class="lede">librime WebAssembly 引擎，字典與按鍵都在本機處理。</p>
    <div class="hint">試試看：輸入 <code>nihao</code> 再按空白</div>
    <label class="field">
      <span>搜尋</span>
      <input id="q" autofocus placeholder="在這裡輸入…" value="">
    </label>
  </main>`,
  `:root { color-scheme: light; }
   body { min-height: 100vh; background: radial-gradient(1200px 600px at 15% -10%, #e8efff 0%, transparent 55%), #f7f8fb; color: #1c2333; }
   .wrap { max-width: 920px; margin: 0 auto; padding: 110px 40px; }
   .eyebrow { font-size: 13px; letter-spacing: .16em; text-transform: uppercase; color: #4b5bdc; font-weight: 650; }
   h1 { margin: 18px 0 10px; font-size: 54px; line-height: 1.08; letter-spacing: -.03em; }
   .lede { margin: 0 0 44px; font-size: 19px; color: #5a6478; }
   .field { display: block; background: #fff; border: 1px solid #dfe3ee; border-radius: 14px; padding: 14px 18px; box-shadow: 0 18px 50px rgba(28,35,51,.08); }
   .field span { display: block; font-size: 12px; font-weight: 650; color: #79839a; letter-spacing: .08em; }
   .field input { width: 100%; border: 0; outline: 0; padding: 8px 0 2px; font-size: 26px; color: #1c2333; background: transparent; }
   .hint { margin: 0 0 12px; color: #79839a; font-size: 14px; }
   code { background: #eef1f8; border-radius: 6px; padding: 2px 6px; }`,
);

const promo = html(
  `<main>
    <div class="brand"><span class="mark">中</span><span>流雲輸入法</span></div>
    <h1>在瀏覽器裡<br>打中文。</h1>
    <p>librime WebAssembly · 27 MB · 本機處理</p>
    <div class="cands"><b>1</b> 你 <b>2</b> 擬 <b>3</b> 泥 <b>4</b> 逆</div>
  </main>`,
  `:root { color-scheme: dark; }
   body { width: 440px; height: 280px; overflow: hidden; background: radial-gradient(520px 300px at 105% -10%, #4757ff 0%, transparent 60%), #111527; color: #fff; }
   main { padding: 26px 28px; }
   .brand { display: flex; align-items: center; gap: 10px; font-size: 15px; font-weight: 650; color: #cdd5ff; }
   .mark { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 9px; background: #fff; color: #2b36c9; font-weight: 800; }
   h1 { margin: 18px 0 8px; font-size: 42px; line-height: 1.02; letter-spacing: -.04em; }
   p { margin: 0; font-size: 13px; color: #aeb8dd; }
   .cands { margin-top: 20px; display: flex; gap: 8px; align-items: center; font-size: 17px; color: #eef1ff; }
   .cands b { display: inline-grid; place-items: center; width: 22px; height: 22px; border-radius: 6px; background: #ffffff18; font-size: 11px; color: #aeb8dd; margin-right: -3px; }`,
);

const server = http.createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(request.url === '/promo' ? promo : typingPage);
});
await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));

const TYPING_URL = `http://127.0.0.1:${PORT}/`;
const chrome = launchChrome({
  cdpPort: CDP_PORT,
  profile: profileFor('store-assets'),
  url: TYPING_URL,
});

async function viewport(cdp, width, height, colorScheme = 'light') {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await cdp.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-color-scheme', value: colorScheme }],
  });
  await sleep(250);
}

async function shot(cdp, name) {
  await sleep(500);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  const file = path.join(OUT, name);
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  log('wrote', path.relative(ROOT, file));
}

try {
  const id = extensionIdFor();

  // 1. 歡迎頁（第一次使用）
  const welcome = await openExtensionPage(CDP_PORT, id, 'welcome.html');
  await patchSettings(welcome, { language: 'zh-Hant', onboarded: false });
  await viewport(welcome, 1280, 800);
  await welcome.send('Page.reload', { ignoreCache: true });
  await sleep(1200);
  await shot(welcome, 'screenshot-1-welcome.png');

  // 之後的頁面用一個已完成的設定，避免引導卡蓋住內容。
  await patchSettings(welcome, {
    enabled: true,
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin', 'luna_pinyin_fluency', 'luna_quanpin'],
    onboarded: true,
    language: 'zh-Hant',
  });

  // 2. 網頁輸入 + 候選窗
  const typingTarget = await waitForPageTarget(CDP_PORT, TYPING_URL);
  const typing = new CDP(typingTarget.webSocketDebuggerUrl);
  await typing.ready;
  await typing.send('Runtime.enable');
  await typing.send('Page.enable');
  await viewport(typing, 1280, 800);
  await typing.send('Page.reload', { ignoreCache: true });
  await waitFor(
    () => typing.eval('document.documentElement.dataset.rimeIme === "ready"'),
    { timeout: 20000, what: 'content script 就緒' },
  );
  await typing.eval('document.querySelector("#q").focus(); "ok"');
  await typeText(typing, 'nihao', { waitMs: 500 });
  await shot(typing, 'screenshot-2-typing.png');

  // 3. 輸入方案頁
  const schemas = await openExtensionPage(CDP_PORT, id, 'options.html');
  await viewport(schemas, 1280, 800);
  await waitFor(
    () => schemas.eval('!!document.querySelector("[data-page=schemas]")'),
    { timeout: 20000, what: '設定頁導覽' },
  );
  await schemas.eval('document.querySelector("[data-page=schemas]").click(); "ok"');
  await waitFor(
    () => schemas.eval('!!document.querySelector(".scheme-page")'),
    { timeout: 20000, what: '輸入方案頁' },
  );
  await sleep(700);
  await shot(schemas, 'screenshot-3-schemes.png');

  // 4. 一般設定
  const general = await openExtensionPage(CDP_PORT, id, 'options.html');
  await viewport(general, 1280, 800);
  await waitFor(
    () => general.eval('!!document.querySelector("[data-setting=enabled]")'),
    { timeout: 20000, what: '一般設定頁' },
  );
  await sleep(700);
  await shot(general, 'screenshot-4-settings.png');

  // 5. 推廣圖
  const promoUrl = `http://127.0.0.1:${PORT}/promo`;
  const promoResponse = await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?${encodeURIComponent(promoUrl)}`, {
    method: 'PUT',
  });
  const promoTarget = await promoResponse.json();
  const promoPage2 = new CDP(promoTarget.webSocketDebuggerUrl);
  await promoPage2.ready;
  await promoPage2.send('Runtime.enable');
  await promoPage2.send('Page.enable');
  await viewport(promoPage2, 440, 280);
  await sleep(500);
  await shot(promoPage2, 'promo-440x280.png');

  // 6. 128×128 圖示（用現成的 128 PNG 複製，避免重繪失真）
  fs.copyFileSync(path.join(ROOT, 'public', 'icon', '128.png'), path.join(OUT, 'icon-128.png'));
  log('wrote store/assets/icon-128.png');
} finally {
  chrome.kill();
  server.close();
}
