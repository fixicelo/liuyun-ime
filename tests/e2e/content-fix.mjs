/**
 * content script 修正的整合測試（hoisted iframe 版）：
 *
 *   1. 同源 iframe 的候選窗要提升到 top document，而且座標要加上 frameOffset
 *      （iframe 故意放在比子 frame 高度還低的位置，visibleFrameRect() 仍要正確判斷可見）；
 *   2. 行內預編輯也要掛在 top document；候選窗自己的 .preedit 必須真的 display:none
 *      （只驗 hidden 屬性抓不到「.preedit{display:flex} 蓋掉 [hidden]」的重複預編輯）；
 *   3. Ctrl+` 的快速選單必須建在 top document、和 anchor 同一個座標系，不能把選單
 *      建在 0x0 的隱形 iframe 裡（否則 visible=true 之後所有按鍵都被吃掉）；
 *   4. 候選窗翻頁鍵只翻一頁（mousedown + click 不可各觸發一次）。
 *
 * 執行：node tests/e2e/content-fix.mjs（需要先 pnpm build）
 */
import {
  CDP,
  extensionIdFor,
  launchChrome,
  log,
  openExtensionPage,
  patchSettings,
  profileFor,
  waitFor,
  waitForPageTarget,
  withCleanup,
} from './lib/harness.mjs';
import http from 'node:http';

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9392);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9393);
const cleanup = withCleanup();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const server = http.createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  if (request.url === '/inner') {
    response.end('<!doctype html><meta charset="utf-8"><input id=i style="width:280px;font-size:20px">');
    return;
  }
  // top:220px 比子 frame 的 120px 高：舊的 visibleFrameRect() 用子 frame 的
  // innerHeight 判斷可見性，會把這個 iframe 判成不可見，frameOffset 就不會套用。
  response.end(
    '<!doctype html><meta charset="utf-8"><body style="margin:0;min-height:900px">' +
      '<input id=top style="position:absolute;left:20px;top:20px;width:200px">' +
      '<iframe src="/inner" style="position:absolute;left:60px;top:220px;width:320px;height:120px;border:2px solid #333"></iframe>',
  );
});
await new Promise((resolve) => server.listen(PAGE_PORT, '127.0.0.1', resolve));
const pageUrl = `http://127.0.0.1:${PAGE_PORT}/`;
cleanup(() => server.close());

const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('content-fix'), url: pageUrl });
cleanup(() => chrome.kill());

try {
  const pageTarget = await waitForPageTarget(CDP_PORT, pageUrl);
  const cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  const options = await openExtensionPage(CDP_PORT, extensionIdFor(), 'options.html#general');
  await patchSettings(options, {
    enabled: true,
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin'],
    onboarded: true,
    inlinePreedit: true,
    menuHotkey: 'both',
    language: 'zh-Hant',
  });

  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(3500);
  await cdp.send('Page.bringToFront');
  await sleep(300);

  // 在子 frame 的輸入框上送真正的 keydown（從 top page 取 contentDocument 再 dispatch，
  // 和 iframe-same-origin 測試相同做法）。
  const key = async (keyValue, code, extra = {}) => {
    const result = await cdp.eval(`(() => {
      const doc = document.querySelector('iframe')?.contentDocument;
      const input = doc?.getElementById('i');
      if (!input) throw new Error('iframe 內沒有輸入框：' + (doc?.readyState ?? 'no-doc'));
      const event = new doc.defaultView.KeyboardEvent('keydown', {
        key: ${JSON.stringify(keyValue)},
        code: ${JSON.stringify(code)},
        bubbles: true,
        cancelable: true,
        ...${JSON.stringify(extra)},
      });
      input.dispatchEvent(event);
      return { prevented: event.defaultPrevented, value: input.value };
    })()`);
    await sleep(250);
    return result;
  };

  const focusInner = async () =>
    cdp.eval(`(() => {
      const doc = document.querySelector('iframe')?.contentDocument;
      const input = doc?.getElementById('i');
      if (!input) return { focused: false, ready: doc?.readyState ?? '' };
      input.focus();
      return { focused: doc.activeElement === input, ready: doc.readyState };
    })()`);

  await waitFor(async () => (await focusInner()).focused, { timeout: 15000, what: 'iframe 輸入框就緒' });

  await key('n', 'KeyN');
  await key('i', 'KeyI');
  await sleep(800);

  const hoisted = await cdp.eval(`(() => {
    const host = document.getElementById('rime-ime-overlay');
    const panel = host?.shadowRoot?.querySelector('.panel');
    const preedit = host?.shadowRoot?.querySelector('.preedit');
    const inline = document.getElementById('rime-inline-preedit');
    const frame = document.querySelector('iframe');
    const innerDoc = frame?.contentDocument;
    const rect = panel?.getBoundingClientRect();
    const frameRect = frame?.getBoundingClientRect();
    return {
      topOverlay: !!host,
      childOverlay: !!innerDoc?.getElementById('rime-ime-overlay'),
      open: panel?.dataset.open ?? '',
      panelRect: rect ? { left: Math.round(rect.left), top: Math.round(rect.top) } : null,
      frameRect: frameRect ? { left: Math.round(frameRect.left), top: Math.round(frameRect.top) } : null,
      inlineText: inline?.textContent ?? '',
      inlineVisible: inline?.dataset.visible ?? '',
      inlineDisplay: inline ? getComputedStyle(inline).display : '',
      childInline: !!innerDoc?.getElementById('rime-inline-preedit'),
      preeditHidden: preedit?.hidden,
      preeditDisplay: preedit ? getComputedStyle(preedit).display : '',
    };
  })()`);
  log('hoisted overlay', JSON.stringify(hoisted));

  if (!hoisted.topOverlay) throw new Error('候選窗沒有提升到 top document');
  if (hoisted.childOverlay) throw new Error('候選窗仍留在 iframe 內（hoisted 失敗）');
  if (hoisted.open !== 'true' || !hoisted.panelRect) throw new Error('候選窗沒有顯示：' + JSON.stringify(hoisted));
  if (!hoisted.frameRect || Math.abs(hoisted.panelRect.top - hoisted.frameRect.top) > 60) {
    throw new Error('候選窗座標沒有加上 frameOffset（跑到父頁左上角？）：' + JSON.stringify(hoisted));
  }
  if (hoisted.inlineText !== 'ni' || hoisted.inlineVisible !== 'true') {
    throw new Error('行內預編輯沒有顯示在 top document：' + JSON.stringify(hoisted));
  }
  if (hoisted.childInline) throw new Error('行內預編輯仍留在 iframe 內：' + JSON.stringify(hoisted));
  if (hoisted.preeditHidden !== true || hoisted.preeditDisplay !== 'none') {
    throw new Error('行內預編輯開啟時，候選窗的 .preedit 仍然顯示（[hidden] 被 display:flex 蓋掉）：' + JSON.stringify(hoisted));
  }

  // ---- 翻頁鍵只能翻一次 ----
  await key('Escape', 'Escape');
  await sleep(500);
  await focusInner();
  for (const char of 'shi') await key(char, `Key${char.toUpperCase()}`);
  await sleep(900);

  const pageState = () =>
    cdp.eval(`(() => {
      const root = document.getElementById('rime-ime-overlay')?.shadowRoot;
      const page = root?.querySelector('.page')?.textContent ?? '';
      const buttons = [...(root?.querySelectorAll('.bar button') ?? [])];
      const next = buttons[buttons.length - 1];
      return {
        page,
        nextDisabled: next ? Boolean(next.disabled) : null,
        open: root?.querySelector('.panel')?.dataset.open ?? '',
        candidates: root?.querySelectorAll('.candidate').length ?? 0,
      };
    })()`);

  const before = await pageState();
  log('page before', JSON.stringify(before));
  if (before.open !== 'true') throw new Error('打 shi 沒有顯示候選窗：' + JSON.stringify(before));
  if (before.nextDisabled) throw new Error('候選字只有一頁，無法驗證翻頁次數：' + JSON.stringify(before));
  const pageNumber = (text) => Number((text.match(/(\d+)/) ?? ['0', '0'])[1]);
  const beforePage = pageNumber(before.page);
  if (!beforePage) throw new Error('讀不到候選窗頁碼：' + JSON.stringify(before));

  // 一次點擊會依序送出 mousedown → click；兩者都呼叫 onPage 的話會翻兩頁。
  await cdp.eval(`(() => {
    const root = document.getElementById('rime-ime-overlay').shadowRoot;
    const buttons = [...root.querySelectorAll('.bar button')];
    const next = buttons[buttons.length - 1];
    const options = { bubbles: true, cancelable: true };
    next.dispatchEvent(new MouseEvent('mousedown', options));
    next.dispatchEvent(new MouseEvent('click', options));
    return true;
  })()`);
  await sleep(900);

  const afterPageState = await pageState();
  log('page after one click', JSON.stringify(afterPageState));
  const afterPage = pageNumber(afterPageState.page);
  if (afterPage !== beforePage + 1) {
    throw new Error(`按一次「下一頁」翻了 ${afterPage - beforePage} 頁（應該只有 1 頁）：` + JSON.stringify({ before, afterPageState }));
  }

  // ---- 快速選單必須在 top document ----
  await key('Escape', 'Escape');
  await sleep(500);
  await focusInner();

  const hotkey = await key('`', 'Backquote', { ctrlKey: true });
  if (!hotkey.prevented) throw new Error('Ctrl+` 沒有被輸入法接手');
  await waitFor(
    async () => await cdp.eval(`Boolean(document.getElementById('rime-quick-menu')?.shadowRoot?.querySelector('.wrap.is-open'))`),
    { timeout: 5000, what: 'Ctrl+` 方案選單開啟' },
  );

  const menu = await cdp.eval(`(() => {
    const host = document.getElementById('rime-quick-menu');
    const wrap = host?.shadowRoot?.querySelector('.wrap');
    const rect = wrap?.getBoundingClientRect();
    const frame = document.querySelector('iframe');
    const frameRect = frame.getBoundingClientRect();
    return {
      topHost: !!host,
      childHost: !!frame.contentDocument?.getElementById('rime-quick-menu'),
      open: Boolean(wrap?.classList.contains('is-open')),
      popover: !!host && host.matches(':popover-open'),
      display: host ? getComputedStyle(host).display : '',
      rect: rect ? { left: Math.round(rect.left), top: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) } : null,
      frameRect: { left: Math.round(frameRect.left), top: Math.round(frameRect.top) },
      viewport: { width: innerWidth, height: innerHeight },
      value: frame.contentDocument.getElementById('i').value,
    };
  })()`);
  log('hoisted quick menu', JSON.stringify(menu));

  if (!menu.topHost) throw new Error('快速選單沒有建在 top document');
  if (menu.childHost) throw new Error('快速選單建在看不見的 iframe document 裡');
  if (!menu.open) throw new Error('快速選單沒有開啟');
  if (!menu.popover) throw new Error('快速選單沒有進 top layer（popover 沒開）');
  if (menu.display === 'none' || !menu.rect || menu.rect.width <= 0 || menu.rect.height <= 0) {
    throw new Error('快速選單存在但看不到：' + JSON.stringify(menu));
  }
  if (menu.rect.left < 0 || menu.rect.top < 0 || menu.rect.left + menu.rect.width > menu.viewport.width + 1 || menu.rect.top + menu.rect.height > menu.viewport.height + 1) {
    throw new Error('快速選單超出視窗（anchor 與 host 不在同一個座標系？）：' + JSON.stringify(menu));
  }
  // 選單可能在 iframe 下方，也可能因視窗底部空間不足而翻到 iframe 上方；
  // 兩種都算貼著 iframe 內的游標，只要水平接近、垂直有相接即可。
  const menuBelowFrame = menu.rect.top >= menu.frameRect.top - 8;
  const menuAboveFrame =
    menu.rect.top + menu.rect.height <= menu.frameRect.top + 40 &&
    menu.rect.top + menu.rect.height >= menu.frameRect.top - 40;
  if (Math.abs(menu.rect.left - menu.frameRect.left) > 60 || (!menuBelowFrame && !menuAboveFrame)) {
    throw new Error('快速選單沒有貼著 iframe 內的游標（anchor 沒加 frameOffset？）：' + JSON.stringify(menu));
  }

  // 選單可見時按鍵要被它吃掉（不輸入），而且不能因此卡住。
  await key('x', 'KeyX');
  const whileOpen = await cdp.eval(`(() => {
    const frame = document.querySelector('iframe');
    const wrap = document.getElementById('rime-quick-menu')?.shadowRoot?.querySelector('.wrap');
    return {
      value: frame.contentDocument.getElementById('i').value,
      open: Boolean(wrap?.classList.contains('is-open')),
    };
  })()`);
  log('keys while menu open', JSON.stringify(whileOpen));
  if (whileOpen.value !== '') throw new Error('快速選單開著時按鍵漏進輸入框：' + JSON.stringify(whileOpen));
  if (!whileOpen.open) throw new Error('一般按鍵讓快速選單意外關閉：' + JSON.stringify(whileOpen));

  // Esc 關閉；之後按鍵要回到輸入法，不能被「看不見但 visible=true」的選單吃掉。
  await key('Escape', 'Escape');
  await sleep(400);
  const closed = await cdp.eval(`(() => {
    const host = document.getElementById('rime-quick-menu');
    return {
      open: Boolean(host?.shadowRoot?.querySelector('.wrap.is-open')),
      popover: !!host && host.matches(':popover-open'),
      display: host ? getComputedStyle(host).display : '',
    };
  })()`);
  log('menu closed', JSON.stringify(closed));
  if (closed.open || closed.popover || closed.display !== 'none') {
    throw new Error('快速選單關閉後狀態失步：' + JSON.stringify(closed));
  }

  await key('x', 'KeyX');
  await sleep(800);
  const afterMenu = await cdp.eval(`(() => ({
    inline: document.getElementById('rime-inline-preedit')?.textContent ?? '',
    panel: document.getElementById('rime-ime-overlay')?.shadowRoot?.querySelector('.panel')?.dataset.open ?? '',
    value: document.querySelector('iframe').contentDocument.getElementById('i').value,
  }))()`);
  log('keys after menu closed', JSON.stringify(afterMenu));
  if (!afterMenu.inline.includes('x') || afterMenu.panel !== 'true') {
    throw new Error('關閉快速選單後按鍵沒有回到輸入法（仍被看不見的選單吃掉）：' + JSON.stringify(afterMenu));
  }
  if (afterMenu.value !== '') throw new Error('組字中不該直接把字塞進輸入框：' + JSON.stringify(afterMenu));

  await key('Escape', 'Escape');
  await sleep(500);

  // ---- commit 回來時 target 已失焦：要丟棄，不能把焦點搶回舊欄位 ----
  await focusInner();
  await key('n', 'KeyN');
  await key('i', 'KeyI');
  await sleep(700);
  // 同一輪同步動作：按空白（會排入 Rime 的 commit 請求）後立刻把焦點移到 top 頁的另一個
  // 輸入框。request 是非同步排隊的，commit 一定在 focusout 之後才回來。
  await cdp.eval(`(() => {
    const doc = document.querySelector('iframe').contentDocument;
    const input = doc.getElementById('i');
    const event = new doc.defaultView.KeyboardEvent('keydown', {
      key: ' ',
      code: 'Space',
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(event);
    document.getElementById('top').focus();
    return {
      prevented: event.defaultPrevented,
      topFocused: document.activeElement === document.getElementById('top'),
    };
  })()`);
  await sleep(1000);
  const race = await cdp.eval(`(() => {
    const doc = document.querySelector('iframe').contentDocument;
    const inner = doc.getElementById('i');
    return {
      innerValue: inner.value,
      topFocused: document.activeElement === document.getElementById('top'),
      panel: document.getElementById('rime-ime-overlay')?.shadowRoot?.querySelector('.panel')?.dataset.open ?? '',
    };
  })()`);
  log('commit race', JSON.stringify(race));
  if (race.innerValue !== '') {
    throw new Error('焦點已移到別的欄位，commit 仍被插回舊輸入框：' + JSON.stringify(race));
  }
  if (!race.topFocused) {
    throw new Error('commit 把焦點從新欄位搶回舊欄位：' + JSON.stringify(race));
  }
  if (race.panel === 'true') throw new Error('失焦後候選窗仍開著：' + JSON.stringify(race));

  log('CONTENT FIX E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
