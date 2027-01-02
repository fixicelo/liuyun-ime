/**
 * Ctrl+` 原生方案選單：
 *   - 真的列出目前方案、中／西、標點、繁／簡、字寬與其他方案；
 *   - 滑鼠點最後一個方案要真的切換（不能只是看起來有選單）；
 *   - 切完之後 popup 顯示同一個方案與選項。
 * 執行：node tests/e2e/quick-menu.mjs
 */
import {
  CDP,
  cdpFetch,
  extensionIdFor,
  launchChrome,
  log,
  openExtensionPage,
  patchSettings,
  profileFor,
  startStaticServer,
  waitFor,
  waitForPageTarget,
  withCleanup,
} from './lib/harness.mjs';

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9370);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9371);
const cleanup = withCleanup();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const server = startStaticServer({
  port: PAGE_PORT,
  html: '<!doctype html><meta charset="utf-8"><body style="padding:30px"><input id=i style="width:360px;font-size:20px"></body>',
});
await server.ready;

const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('quick-menu'), url: server.url });
cleanup(() => {
  chrome.kill();
  server.close();
});

async function menuSnapshot(cdp) {
  return cdp.eval(`(() => {
    const host = document.getElementById('rime-quick-menu');
    const root = host?.shadowRoot;
    const wrap = root?.querySelector('.wrap');
    return {
      open: Boolean(wrap?.classList.contains('is-open')),
      rows: [...(root?.querySelectorAll('.menu-row') ?? [])].map((row) => ({
        text: row.textContent,
        height: Math.round(row.getBoundingClientRect().height),
      })),
      foot: root?.querySelector('.menu-foot')?.textContent ?? '',
    };
  })()`);
}

async function openMenu(cdp) {
  await cdp.send('Page.bringToFront');
  await cdp.eval(`document.getElementById('i').focus()`);
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key: '`',
    code: 'Backquote',
    modifiers: 2,
    windowsVirtualKeyCode: 192,
    nativeVirtualKeyCode: 192,
  });
  await cdp.send('Input.dispatchKeyEvent', {
    type: 'keyUp',
    key: '`',
    code: 'Backquote',
    modifiers: 2,
    windowsVirtualKeyCode: 192,
    nativeVirtualKeyCode: 192,
  });
  await waitFor(
    async () => (await menuSnapshot(cdp)).open,
    { timeout: 5000, what: 'Ctrl+` 方案選單開啟' },
  );
}

async function clickRow(cdp, needle) {
  const info = await cdp.eval(`(() => {
    const root = document.getElementById('rime-quick-menu').shadowRoot;
    const row = [...root.querySelectorAll('.menu-row')].find((item) => item.textContent.includes(${JSON.stringify(needle)}));
    if (!row) return null;
    row.scrollIntoView({ block: 'center' });
    const rect = row.getBoundingClientRect();
    return { text: row.textContent, rect: rect.toJSON() };
  })()`);
  if (!info) throw new Error('找不到選單列：' + needle);
  const x = info.rect.x + info.rect.width / 2;
  const y = info.rect.y + info.rect.height / 2;
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  await waitFor(
    async () => !(await cdp.eval(`Boolean(document.getElementById('rime-quick-menu')?.shadowRoot?.querySelector('.wrap.is-open'))`)),
    { timeout: 3000, what: '選單點擊後關閉' },
  );
  return info.text;
}

try {
  await waitForPageTarget(CDP_PORT, server.url);
  const pageTarget = await waitForPageTarget(CDP_PORT, server.url);
  const cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  const id = extensionIdFor();
  const options = await openExtensionPage(CDP_PORT, id, 'options.html#general');
  await patchSettings(options, {
    enabled: true,
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin', 'luna_pinyin_fluency'],
    onboarded: true,
    language: 'zh-Hant',
  });

  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(3000);
  await openMenu(cdp);
  const menu = await menuSnapshot(cdp);
  log('menu', JSON.stringify(menu));
  if (!menu.open) throw new Error('Ctrl+` 沒有開啟選單');
  // 表情建議新安裝預設關，所以快速選單顯示的是「開返」的 💀 → 😄。
  for (const needle of ['朙月拼音', '中文 → 西文', '。， → ·，', '繁 → 簡', '💀 → 😄', '半角 → 全角', '朙月拼音·語句流']) {
    if (!menu.rows.some((row) => row.text.includes(needle))) {
      throw new Error(`選單缺少「${needle}」：` + JSON.stringify(menu));
    }
  }
  if (menu.foot) throw new Error('原生方案選單不該有底部字樣：' + menu.foot);
  if (menu.rows.some((row) => row.height < 20)) throw new Error('選單列被壓扁：' + JSON.stringify(menu.rows));

  // 選單開著時，普通打字不能漏進頁面
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'x', code: 'KeyX', text: 'x', windowsVirtualKeyCode: 88, nativeVirtualKeyCode: 88 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'x', code: 'KeyX', windowsVirtualKeyCode: 88, nativeVirtualKeyCode: 88 });
  await sleep(150);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', text: ' ', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, nativeVirtualKeyCode: 32 });
  await sleep(150);
  const leakedTyping = await cdp.eval(`document.getElementById('i').value`);
  if (leakedTyping) throw new Error('選單開啟時普通打字漏進輸入框：' + JSON.stringify(leakedTyping));
  const stillOpen = await cdp.eval(`Boolean(document.getElementById('rime-quick-menu')?.shadowRoot?.querySelector('.wrap.is-open'))`);
  if (!stillOpen) throw new Error('普通打字讓選單意外關閉');

  // 使用者要的：直接按數字選。第 7 項是另一個方案。
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: '7', code: 'Digit7', text: '7', windowsVirtualKeyCode: 55, nativeVirtualKeyCode: 55 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: '7', code: 'Digit7', windowsVirtualKeyCode: 55, nativeVirtualKeyCode: 55 });
  await waitFor(
    async () => !(await cdp.eval(`Boolean(document.getElementById('rime-quick-menu')?.shadowRoot?.querySelector('.wrap.is-open'))`)),
    { timeout: 3000, what: '數字鍵選取後關閉' },
  );
  log('selected schema with number key 7');
  const leaked = await cdp.eval(`document.getElementById('i').value`);
  if (leaked) throw new Error('數字鍵被輸入到頁面輸入框：' + JSON.stringify(leaked));
  // updateSettings 是 async（Web Locks 會把「讀回→合併→寫入」串起來）；選單
  // 關閉和設定落地不在同一個 tick，要等儲存值真的改完再斷言。
  const afterSchema = await waitFor(
    async () => {
      const state = await options.eval(`(async () => {
        const stored = (await chrome.storage.local.get('settings')).settings;
        return { schema: stored.schema, enabledSchemas: stored.enabledSchemas };
      })()`);
      return state.schema === 'luna_pinyin_fluency' ? state : null;
    },
    { timeout: 3000, what: '方案切換寫入設定' },
  );
  log('settings after schema click', JSON.stringify(afterSchema));

  await openMenu(cdp);
  const second = await menuSnapshot(cdp);
  log('menu after schema switch', JSON.stringify(second));
  if (!second.rows[0]?.text.includes('朙月拼音·語句流')) {
    throw new Error('重新開啟選單後，目前方案沒有同步：' + JSON.stringify(second.rows[0]));
  }

  const optionText = await clickRow(cdp, '。， → ·，');
  log('clicked option', optionText);
  const afterOption = await waitFor(
    async () => {
      const state = await options.eval(`(async () => {
        const stored = (await chrome.storage.local.get('settings')).settings;
        return { options: stored.options };
      })()`);
      return state.options?.ascii_punct === true ? state : null;
    },
    { timeout: 3000, what: '標點選項寫回設定' },
  );

  await openMenu(cdp);
  const emojiText = await clickRow(cdp, '💀 → 😄');
  log('clicked emoji', emojiText);
  const afterEmoji = await waitFor(
    async () => {
      const state = await options.eval(`(async () => {
        const stored = (await chrome.storage.local.get('settings')).settings;
        return { options: stored.options };
      })()`);
      // 新安裝 emoji 建議預設關；按一次快速選單的「😄 → 💀」要變成開。
      return state.options?.emoji_suggestion === true ? state : null;
    },
    { timeout: 3000, what: '表情建議選項寫回設定' },
  );

  // 中／西模式也要同步：從原生選單切到西文後，popup 要顯示 English
  await openMenu(cdp);
  const modeText = await clickRow(cdp, '中文 → 西文');
  log('clicked mode', modeText);

  // popup 要看得到同一個方案、選項與模式
  const popup = await openExtensionPage(CDP_PORT, id, 'popup.html');
  await waitFor(
    async () => await popup.eval(`!!document.querySelector('.cp-schema')`),
    { timeout: 10000, what: 'popup 方案清單' },
  );
  await popup.send('Page.bringToFront');
  await sleep(600);
  const popupState = await popup.eval(`(() => {
    const current = document.querySelector('.cp-schema[aria-checked="true"] .name')?.textContent ?? '';
    const punctuation = [...document.querySelectorAll('.cp-opt-row')]
      .find((row) => row.textContent.includes('標點'))
      ?.querySelector('.cp-modes button.on')?.textContent ?? '';
    const mode = [...document.querySelectorAll('.cp-modes')][0]?.querySelector('button.on')?.textContent ?? '';
    const emoji = [...document.querySelectorAll('.cp-opt-row')]
      .find((row) => row.textContent.includes('表情'))
      ?.querySelector('.cp-modes button.on')?.textContent ?? '';
    return { current, punctuation, mode, emoji, schemas: [...document.querySelectorAll('.cp-schema .name')].map((n) => n.textContent) };
  })()`);
  log('popup state', JSON.stringify(popupState));
  if (!popupState.current.includes('語句流')) {
    throw new Error('popup 的目前方案與快速選單不同步：' + JSON.stringify(popupState));
  }
  if (!popupState.punctuation.includes('英文標點')) {
    throw new Error('popup 的標點選項與快速選單不同步：' + JSON.stringify(popupState));
  }
  if (!popupState.mode.includes('英文')) {
    throw new Error('popup 的中／西模式與快速選單不同步：' + JSON.stringify(popupState));
  }
  if (!popupState.emoji.includes('開')) {
    throw new Error('popup 的表情建議與快速選單不同步：' + JSON.stringify(popupState));
  }

  popup.close();
  log('QUICK MENU E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
