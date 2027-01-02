/**
 * Google Docs 專用插入路徑（beforeinput）的真實 iframe 回歸測試：
 *
 * Google Docs 把編輯區放在 about:blank 的 iframe 裡（role=textbox、
 * aria-label="Document content"），只接受瀏覽器派送的 beforeinput 事件，
 * execCommand 一律被清掉。這個 fixture 用同樣的 DOM 形狀重現：
 *   - about:blank iframe 內是一個 contenteditable role=textbox；
 *   - beforeinput listener 是唯一會把字寫進去的地方；
 *   - document.execCommand() 固定是 no-op（回傳 false，不改 DOM）。
 *
 * 這個輸入框不接受 execCommand／Range 路徑，否則字被吃掉或跑錯位置。
 * insertText() 必須走 insertViaBeforeInputEvent()，而 changed() 快照驗證通過才回報成功。
 *
 * 執行：node tests/e2e/docs-beforeinput.mjs（需先 pnpm build）
 */
import {
  CDP,
  extensionIdFor,
  launchChrome,
  log,
  openExtensionPage,
  patchSettings,
  profileFor,
  sleep,
  waitFor,
  waitForPageTarget,
  withCleanup,
} from './lib/harness.mjs';
import http from 'node:http';

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 9420);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9421);
const cleanup = withCleanup();

const pageHtml = `<!doctype html><meta charset="utf-8"><title>Google Docs beforeinput fixture</title>
<body style="margin:0;font:16px system-ui">
<p style="padding:8px">Google Docs-like iframe fixture</p>
<iframe id="docs-frame" src="about:blank" style="position:absolute;left:20px;top:60px;width:640px;height:240px;border:2px solid #888"></iframe>
<script>
window.__docsReady = false;
const frame = document.getElementById('docs-frame');
function setupDocs() {
  const d = frame.contentDocument;
  if (!d) return;
  d.body.style.margin = '0';
  const box = d.createElement('div');
  box.id = 'docs-editor';
  box.setAttribute('role', 'textbox');
  box.setAttribute('aria-label', 'Document content');
  box.setAttribute('contenteditable', 'true');
  box.style.cssText = 'min-height:200px;font-size:20px;outline:none;padding:8px';
  d.body.appendChild(box);
  const state = { via: '', beforeInputs: [], execCommands: 0 };
  d.defaultView.__docsState = state;
  box.addEventListener('beforeinput', (event) => {
    state.beforeInputs.push({ inputType: event.inputType, data: event.data, isTrusted: event.isTrusted });
    if (event.inputType !== 'insertText' || !event.data) return;
    event.preventDefault();
    const selection = d.getSelection();
    let node = selection && selection.anchorNode;
    if (!node || !box.contains(node)) {
      box.appendChild(d.createTextNode(''));
      node = box.lastChild;
    }
    if (node.nodeType === 3) {
      const offset = selection ? selection.anchorOffset : node.length;
      node.insertData(offset, event.data);
      const range = d.createRange();
      range.setStart(node, offset + event.data.length);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);
    } else {
      node.textContent += event.data;
    }
    state.via = 'beforeinput';
  });
  // Google Docs ignores execCommand: pretend it "succeeds" without changing the DOM.
  d.execCommand = () => { state.execCommands += 1; return true; };
  window.__docsReady = true;
  return true;
}
if (!setupDocs()) frame.addEventListener('load', setupDocs);
</script>`;

const server = http.createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
  response.end(pageHtml);
});
await new Promise((resolve) => server.listen(PAGE_PORT, '127.0.0.1', resolve));
cleanup(() => server.close());

const pageUrl = `http://127.0.0.1:${PAGE_PORT}/`;
const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('docs-beforeinput'), url: pageUrl });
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
  await cdp.send('Page.bringToFront');
  await sleep(2800);

  await waitFor(
    async () =>
      await cdp.eval(`(() => {
        const f = document.getElementById('docs-frame');
        const d = f && f.contentDocument;
        return window.__docsReady === true && !!d && !!d.getElementById('docs-editor')
          && d.documentElement.dataset.rimeIme === 'ready'
          && document.documentElement.dataset.rimeIme === 'ready';
      })()`),
    { timeout: 20000, what: 'about:blank iframe 與 content script 就緒' },
  );

  const ready = await cdp.eval(`(() => {
    const d = document.getElementById('docs-frame').contentDocument;
    const box = d.getElementById('docs-editor');
    box.focus();
    const selection = d.getSelection();
    const range = d.createRange();
    range.selectNodeContents(box);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    return {
      url: d.location.href,
      focused: d.activeElement === box,
      role: box.getAttribute('role'),
      label: box.getAttribute('aria-label'),
    };
  })()`);
  log('docs fixture focused', JSON.stringify(ready));
  if (ready.url !== 'about:blank') throw new Error('fixture 不是在 about:blank：' + ready.url);
  if (!ready.focused) throw new Error('docs 編輯區沒有取得焦點：' + JSON.stringify(ready));

  const key = async (keyValue, code) => {
    const result = await cdp.eval(`(() => {
      const d = document.getElementById('docs-frame').contentDocument;
      const box = d.getElementById('docs-editor');
      const event = new d.defaultView.KeyboardEvent('keydown', {
        key: ${JSON.stringify(keyValue)},
        code: ${JSON.stringify(code)},
        bubbles: true,
        cancelable: true,
      });
      box.dispatchEvent(event);
      return { prevented: event.defaultPrevented };
    })()`);
    await sleep(250);
    return result;
  };

  await key('n', 'KeyN');
  await key('i', 'KeyI');
  await sleep(900);

  const composing = await cdp.eval(`(() => ({
    preedit: document.getElementById('rime-inline-preedit')?.textContent ?? '',
    panel: document.getElementById('rime-ime-overlay')?.shadowRoot?.querySelector('.panel')?.dataset.open ?? '',
    childOverlay: !!document.getElementById('docs-frame')?.contentDocument?.getElementById('rime-ime-overlay'),
    via: document.getElementById('docs-frame').contentDocument.defaultView.__docsState.via,
  }))()`);
  log('docs composing', JSON.stringify(composing));
  if (!composing.preedit.includes('ni')) throw new Error('沒有組出 ni：' + JSON.stringify(composing));
  if (composing.panel !== 'true') throw new Error('候選窗沒有打開：' + JSON.stringify(composing));
  if (composing.via) throw new Error('還沒選字就插入了：' + JSON.stringify(composing));

  // 選第一個候選（空白鍵）。
  await key(' ', 'Space');
  await sleep(1200);

  const result = await cdp.eval(`(() => {
    const d = document.getElementById('docs-frame').contentDocument;
    const box = d.getElementById('docs-editor');
    const state = d.defaultView.__docsState;
    return {
      text: box.textContent,
      via: state.via,
      beforeInputs: state.beforeInputs,
      execCommands: state.execCommands,
      panel: document.getElementById('rime-ime-overlay')?.shadowRoot?.querySelector('.panel')?.dataset.open ?? '',
    };
  })()`);
  log('docs after commit', JSON.stringify(result).slice(0, 600));
  if (!result.text.includes('你')) throw new Error('上屏的字沒有進入 Docs 編輯區：' + JSON.stringify(result));
  if (result.via !== 'beforeinput') {
    throw new Error('Google Docs 沒有走 beforeinput 專用路徑（via=' + result.via + '）');
  }
  if (!result.beforeInputs.some((event) => event.inputType === 'insertText')) {
    throw new Error('沒有收到 insertText 的 beforeinput 事件：' + JSON.stringify(result));
  }

  log('DOCS BEFOREINPUT E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  process.exit(1);
}
