/**
 * 候選窗要能蓋住網頁自己的 top layer。
 *
 * 重現的站（hantang.github.io/rime-docs 站內搜尋）用 shadow root 裡的
 * `<dialog>.showModal()`：dialog 會進 top layer，任何 z-index 都壓不過它；
 * 而且 modal dialog 會讓子樹以外的節點 inert，候選窗畫得出來也點不到。
 *
 * 這裡用一個等價的本機頁面驗證：
 *   1. 候選窗宿主被搬進 dialog 子樹，並用 popover 進 top layer；
 *   2. 候選窗確實畫在 dialog 內容之上（hit-test 命中宿主）；
 *   3. 點候選字真的能把字送進 dialog 裡的輸入框（沒被 inert 擋掉）；
 *   4. 順便檢查行內預編輯也有一樣的待遇。
 *
 * 執行：node tests/e2e/top-layer.mjs
 */
import {
  CDP,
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

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9365);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9366);
const cleanup = withCleanup();

/** 頁面刻意長得像出事的那個站：dialog 在 open shadow root 裡、有 backdrop、沒有 transform。 */
const HTML = `<!doctype html><html><body style="margin:0;font:16px system-ui;position:relative">
<h1 style="margin:20px">top layer test</h1>
<button id="outside" style="margin:20px">outside</button>
<div id="holder" style="position:fixed;height:100%;top:0;z-index:4"></div>
<script>
const sr = document.getElementById('holder').attachShadow({ mode: 'open' });
sr.innerHTML = [
  '<style>',
  '.backdrop{position:fixed;inset:0;background:#0006;pointer-events:auto}',
  '.srch{position:fixed;top:12%;left:20%;width:460px;padding:20px;border:2px solid #444;',
  '      border-radius:10px;background:#fff;overflow:auto;z-index:1}',
  '.srch[open]{display:block}',
  '</style>',
  '<div class="backdrop"></div>',
  '<dialog class="srch"><p>Search</p>',
  '<input id="q" placeholder="search here" style="width:100%;padding:8px;font:16px system-ui">',
  '</dialog>',
].join('');
window.shadow = sr;
window.openSearch = () => {
  const dialog = sr.querySelector('dialog');
  dialog.showModal();
  sr.getElementById('q').focus();
  return dialog.matches(':modal');
};
window.closeSearch = () => sr.querySelector('dialog').close();
/** 在 container 定義域內找宿主（候選窗會依 top layer 被搬進 shadow root 裡）。 */
window.findHost = (id, root = document) => {
  const direct = root.getElementById ? root.getElementById(id) : null;
  if (direct) return direct;
  for (const element of root.querySelectorAll('*')) {
    if (element.shadowRoot) {
      const found = window.findHost(id, element.shadowRoot);
      if (found) return found;
    }
  }
  return null;
};
</script></body></html>`;

const server = startStaticServer({ port: PAGE_PORT, html: HTML });
await server.ready;

const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('top-layer'), url: server.url });
cleanup(() => {
  chrome.kill();
  server.close();
});

try {
  const pageTarget = await waitForPageTarget(CDP_PORT, server.url);
  const cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');

  const options = await openExtensionPage(CDP_PORT, extensionIdFor(), 'options.html');
  await patchSettings(options, {
    enabled: true,
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin'],
    onboarded: true,
    inlinePreedit: true,
  });

  await cdp.send('Page.reload', { ignoreCache: true });
  await new Promise((resolve) => setTimeout(resolve, 3500));
  await cdp.send('Page.bringToFront');
  await new Promise((resolve) => setTimeout(resolve, 300));

  // 用真正的 CDP 鍵盤事件（不是 dispatchEvent），這樣事件才會從 dialog 輸入框
  // 經過 shadow root 冒泡到 window，content script 的 capture 監聽也才拿得到游標座標。
  const key = async (keyValue, code) => {
    const keyCode = keyValue.toUpperCase().charCodeAt(0);
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: keyValue,
      code,
      text: keyValue,
      unmodifiedText: keyValue,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: keyValue,
      code,
      windowsVirtualKeyCode: keyCode,
      nativeVirtualKeyCode: keyCode,
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
  };
  const typeWord = async (word) => {
    for (const char of word) await key(char, `Key${char.toUpperCase()}`);
    await new Promise((resolve) => setTimeout(resolve, 700));
  };

  if (!(await cdp.eval('window.openSearch()'))) throw new Error('搜尋 dialog 沒有以 modal 開啟');

  await typeWord('nihao');

  const state = await cdp.eval(`(() => {
    const host = window.findHost('rime-ime-overlay');
    if (!host) return { overlay: false };
    const panel = host.shadowRoot.querySelector('.panel');
    const rect = panel.getBoundingClientRect();
    const cx = Math.round(rect.left + rect.width / 2);
    const cy = Math.round(rect.top + rect.height / 2);
    const dialog = window.shadow.querySelector('dialog');
    const hit = window.shadow.elementFromPoint(cx, cy);
    const preedit = window.findHost('rime-inline-preedit');
    return {
      overlay: true,
      open: panel.dataset.open,
      popover: host.matches(':popover-open'),
      insideDialog: dialog.contains(host),
      parentTag: host.parentElement?.tagName ?? '',
      // 宿主在 dialog 子樹裡時 shadowRoot.elementFromPoint 命中自己 = 畫在 dialog 內容之上。
      hitIsHost: hit === host,
      preeditInsideDialog: !!preedit && dialog.contains(preedit),
      preeditVisible: preedit?.dataset.visible ?? '',
      candidates: host.shadowRoot.querySelectorAll('.candidate').length,
    };
  })()`);

  log('state', JSON.stringify(state));
  if (!state.overlay) throw new Error('候選窗根本沒掛載');
  if (state.open !== 'true' || state.candidates === 0) throw new Error('候選窗沒有顯示候選字');
  if (!state.insideDialog || state.parentTag !== 'DIALOG') {
    throw new Error(`候選窗沒有搬進 modal dialog 子樹，會被 inert 擋掉：${JSON.stringify(state)}`);
  }
  if (!state.popover) throw new Error('候選窗沒有進 top layer（popover 沒開）');
  if (!state.hitIsHost) throw new Error('候選窗被 dialog 內容蓋住，hit-test 沒命中');
  if (!state.preeditInsideDialog || state.preeditVisible !== 'true') {
    throw new Error(`行內預編輯沒有跟著進 top layer：${JSON.stringify(state)}`);
  }

  // 點第一個候選字：dialog 是 modal，若候選窗不在它的子樹裡，這個 mousedown 會被吞掉。
  const point = JSON.parse(
    await cdp.eval(`(() => {
      const host = window.findHost('rime-ime-overlay');
      const button = host.shadowRoot.querySelector('.candidate');
      const rect = button.getBoundingClientRect();
      return JSON.stringify({ x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) });
    })()`),
  );
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await new Promise((resolve) => setTimeout(resolve, 900));

  const after = await cdp.eval(`(() => ({
    value: window.shadow.getElementById('q').value,
    dialogOpen: window.shadow.querySelector('dialog').open,
  }))()`);
  log('after click', JSON.stringify(after));
  if (!after.value.includes('你')) throw new Error('點候選字沒有把字送進 dialog 的輸入框：' + JSON.stringify(after));
  if (!after.dialogOpen) throw new Error('點候選字把搜尋 dialog 關掉了');

  // Ctrl+` 方案選單也必須在 top layer（dialog 子樹）裡，而且關閉後按鍵要回到輸入框。
  // 這裡沒有 iframe，但 quick menu 的宿主是「浮層所在的 document」；在 hoisted 的
  // 0x0 iframe（Google Docs）情境，它一定要和候選窗一樣掛在 top document，
  // 否則選單會建在看不見的 frame、卻仍然吃掉所有按鍵（見 content-fix.mjs 的 iframe 版）。
  const pressCtrlBackquote = async () => {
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
  };
  const pressEscape = async () => {
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 27,
    });
    await cdp.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 27,
    });
  };

  await cdp.eval(`window.shadow.getElementById('q').focus()`);
  await pressCtrlBackquote();
  await waitFor(
    async () => await cdp.eval(`Boolean(window.findHost('rime-quick-menu')?.shadowRoot?.querySelector('.wrap.is-open'))`),
    { timeout: 5000, what: 'Ctrl+` 方案選單開啟' },
  );

  const menu = await cdp.eval(`(() => {
    const host = window.findHost('rime-quick-menu');
    const wrap = host?.shadowRoot?.querySelector('.wrap');
    const rect = wrap?.getBoundingClientRect();
    const input = window.shadow.getElementById('q');
    const inputRect = input.getBoundingClientRect();
    const dialog = window.shadow.querySelector('dialog');
    return {
      host: !!host,
      insideDialog: !!host && dialog.contains(host),
      popover: !!host && host.matches(':popover-open'),
      display: host ? getComputedStyle(host).display : '',
      open: Boolean(wrap?.classList.contains('is-open')),
      rect: rect ? { left: Math.round(rect.left), top: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) } : null,
      inputRect: { left: Math.round(inputRect.left), top: Math.round(inputRect.top), bottom: Math.round(inputRect.bottom) },
      viewport: { width: innerWidth, height: innerHeight },
      value: input.value,
    };
  })()`);
  log('quick menu in top layer', JSON.stringify(menu));
  if (!menu.host || !menu.open) throw new Error('Ctrl+` 沒有開啟方案選單');
  if (!menu.insideDialog || !menu.popover) {
    throw new Error('方案選單沒有和候選窗一樣進 top layer（dialog 子樹／popover）：' + JSON.stringify(menu));
  }
  if (menu.display === 'none' || !menu.rect || menu.rect.width <= 0 || menu.rect.height <= 0) {
    throw new Error('方案選單存在但看不到：' + JSON.stringify(menu));
  }
  if (menu.rect.left + menu.rect.width > menu.viewport.width + 1 || menu.rect.top + menu.rect.height > menu.viewport.height + 1) {
    throw new Error('方案選單被視窗裁掉（座標系不一致？）：' + JSON.stringify(menu));
  }
  // 選單可能在輸入框下方，也可能因為視窗底部空間不足而翻到上方；
  // 兩種都算是貼著輸入框，只要水平接近、垂直方向有相接即可。
  const below = menu.rect.top >= menu.inputRect.bottom - 8 && menu.rect.top <= menu.inputRect.bottom + 40;
  const above =
    menu.rect.top + menu.rect.height <= menu.inputRect.top + 8 &&
    menu.rect.top + menu.rect.height >= menu.inputRect.top - 40;
  if (Math.abs(menu.rect.left - menu.inputRect.left) > 40 || (!below && !above)) {
    throw new Error('方案選單沒有貼著輸入框（anchor 座標換算錯了？）：' + JSON.stringify(menu));
  }

  // 選單開著時按鍵不能漏進輸入框，也不能被「看不見的選單」吃掉之後無法關閉。
  await key('x', 'KeyX');
  const whileOpen = await cdp.eval(`(() => ({
    value: window.shadow.getElementById('q').value,
    open: Boolean(window.findHost('rime-quick-menu')?.shadowRoot?.querySelector('.wrap.is-open')),
  }))()`);
  if (whileOpen.value !== menu.value) throw new Error('選單開著時按鍵漏進輸入框：' + JSON.stringify(whileOpen));
  if (!whileOpen.open) throw new Error('一般按鍵讓選單意外關閉：' + JSON.stringify(whileOpen));

  await pressEscape();
  await waitFor(
    async () => !(await cdp.eval(`Boolean(window.findHost('rime-quick-menu')?.shadowRoot?.querySelector('.wrap.is-open'))`)),
    { timeout: 3000, what: 'Esc 關閉方案選單' },
  );
  const closed = await cdp.eval(`(() => {
    const host = window.findHost('rime-quick-menu');
    return {
      display: host ? getComputedStyle(host).display : '',
      popover: !!host && host.matches(':popover-open'),
      dialogOpen: window.shadow.querySelector('dialog').open,
    };
  })()`);
  log('quick menu closed', JSON.stringify(closed));
  if (closed.display !== 'none' || closed.popover) {
    throw new Error('方案選單關閉後狀態失步（仍顯示／仍在 top layer）：' + JSON.stringify(closed));
  }
  if (!closed.dialogOpen) throw new Error('Esc 關閉選單時把搜尋 dialog 也關掉了');

  // Esc 之後按鍵要回到 Rime（而不是被已關閉但仍吃按鍵的選單吞掉）。
  await key('x', 'KeyX');
  await new Promise((resolve) => setTimeout(resolve, 800));
  const afterMenu = await cdp.eval(`(() => {
    const inlineHost = window.findHost('rime-inline-preedit');
    const overlayHost = window.findHost('rime-ime-overlay');
    return {
      inline: inlineHost?.textContent ?? '',
      panel: overlayHost?.shadowRoot?.querySelector('.panel')?.dataset.open ?? '',
    };
  })()`);
  log('after quick menu', JSON.stringify(afterMenu));
  if (!afterMenu.inline.includes('x') || afterMenu.panel !== 'true') {
    throw new Error('關閉方案選單後按鍵沒有回到輸入法：' + JSON.stringify(afterMenu));
  }
  await pressEscape();

  log('TOP LAYER E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
