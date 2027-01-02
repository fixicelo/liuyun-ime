/**
 * 注音 Shift+A–E 選字回歸（BUG-2／BUG-3）＋非組字全形標點（BUG-4）
 * ＋快速選單重疊／切換選項保留組字（BUG-5）。
 *
 * 這個 suite 會從 CDN 下載注音 + terra-pinyin 方案檔（約 9.5 MB），所以是 heavy。
 * 執行：node tests/e2e/zhuyin-select.mjs
 * 建議在 run-all.mjs 註冊為：{ name: 'zhuyin-select', file: 'zhuyin-select.mjs', tier: 'heavy', timeoutMs: 420000 }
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
  startStaticServer,
  typeText,
  waitFor,
  waitForCdp,
  waitForPageTarget,
  withCleanup,
} from './lib/harness.mjs';

const PAGE_PORT = Number(process.env.RIME_E2E_PAGE_PORT ?? 8841);
const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9391);
const cleanup = withCleanup();

const site = `<!doctype html><meta charset="utf-8"><title>rime e2e zhuyin-select</title>
<body style="font:16px system-ui;padding:20px">
<h3>rime e2e zhuyin-select</h3>
<input id="i" style="width:400px;font-size:20px;padding:8px" autofocus>
</body>`;

const server = startStaticServer({ port: PAGE_PORT, html: site });
await server.ready;

const chrome = launchChrome({
  cdpPort: CDP_PORT,
  profile: profileFor('zhuyin-select'),
  url: server.url,
});
cleanup(() => {
  chrome.kill();
  server.close();
});

/* ------------------------------------------------------------------ *
 * key helpers：跟真實鍵盤事件一致（Shift+A 的 key 是大寫 'A'、modifiers=8）
 * ------------------------------------------------------------------ */
const NAMED = {
  space: { key: ' ', code: 'Space', vk: 32, text: ' ' },
  escape: { key: 'Escape', code: 'Escape', vk: 27 },
  f4: { key: 'F4', code: 'F4', vk: 115 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  pagedown: { key: 'PageDown', code: 'PageDown', vk: 34 },
};

async function sendKey(cdp, spec) {
  const modifiers = spec.modifiers ?? 0;
  const payload = {
    key: spec.key,
    code: spec.code,
    modifiers,
    windowsVirtualKeyCode: spec.vk,
    nativeVirtualKeyCode: spec.vk,
    ...(spec.text ? { text: spec.text, unmodifiedText: spec.text } : {}),
  };
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...payload });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...payload });
  await sleep(60);
}

const pressNamed = (cdp, name) => sendKey(cdp, NAMED[name]);
const pressShiftLetter = (cdp, letter) =>
  sendKey(cdp, { key: letter, code: `Key${letter}`, vk: letter.charCodeAt(0), modifiers: 8, text: letter });
const pressDigit = (cdp, digit) =>
  sendKey(cdp, { key: digit, code: `Digit${digit}`, vk: digit.charCodeAt(0), text: digit });

/* ------------------------------------------------------------------ *
 * 狀態讀取：overlay（shadow DOM）、快速選單、input 值
 * ------------------------------------------------------------------ */
function readState(cdp) {
  return cdp.eval(`(() => {
    const host = document.querySelector('#rime-ime-overlay');
    const root = host?.shadowRoot;
    const panel = root?.querySelector('.panel');
    const menu = document.querySelector('#rime-quick-menu');
    const menuOpen = !!menu && menu.isConnected && (menu.matches(':popover-open') || menu.style.display === 'block');
    const hint = root?.querySelector('.bar .hint');
    const selected = root?.querySelector('.candidate[data-selected="true"] .label');
    return {
      value: document.querySelector('#i')?.value ?? '',
      open: panel?.dataset.open === 'true',
      preedit: root?.querySelector('.preedit')?.textContent ?? '',
      labels: [...(root?.querySelectorAll('.candidate .label') ?? [])].map((n) => n.textContent),
      texts: [...(root?.querySelectorAll('.candidate .text') ?? [])].map((n) => n.textContent),
      selectedLabel: selected?.textContent ?? '',
      hint: hint?.textContent ?? '',
      hintHidden: hint ? hint.hidden : null,
      menuOpen,
      menuRows: menu?.shadowRoot ? [...menu.shadowRoot.querySelectorAll('.menu-row')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim()) : [],
    };
  })()`);
}

const readOrDie = async (cdp) => JSON.parse(JSON.stringify(await readState(cdp)));

async function clearInput(cdp) {
  await cdp.eval(`(() => { const el = document.querySelector('#i'); el.value = ''; el.focus(); return el.value; })()`);
  await sleep(120);
}

async function waitOverlay(cdp, predicate, what, timeout = 20000) {
  return waitFor(
    async () => {
      const state = await readOrDie(cdp);
      return predicate(state) ? state : null;
    },
    { timeout, what },
  );
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

/* ------------------------------------------------------------------ *
 * 啟動 + 種注音 pack（bopomofo 依賴 terra-pinyin）
 * ------------------------------------------------------------------ */
const seedFunction = `async (pack) => {
  const files = [];
  for (const name of pack.files) {
    const url = 'https://cdn.jsdelivr.net/npm/@rime-contrib/' + pack.id + '@' + pack.version + '/' + name;
    const response = await fetch(url);
    if (!response.ok) throw new Error(name + ': HTTP ' + response.status);
    files.push({ name, data: await response.arrayBuffer() });
  }
  await new Promise((resolve, reject) => {
    const request = indexedDB.open('rime-schema-store', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('schemas')) db.createObjectStore('schemas', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('schemaMeta')) db.createObjectStore('schemaMeta', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('customSources')) db.createObjectStore('customSources', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('hashes')) db.createObjectStore('hashes');
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(['schemas', 'schemaMeta'], 'readwrite');
      const now = Date.now();
      const meta = { id: pack.id, name: pack.name, version: pack.version, schemaIds: pack.schemaIds, fileNames: files.map((f) => f.name), installedAt: now };
      tx.objectStore('schemas').put({ ...meta, files });
      tx.objectStore('schemaMeta').put(meta);
      tx.oncomplete = () => { db.close(); resolve(files.map((f) => f.name)); };
      tx.onerror = () => reject(tx.error);
    };
  });
  return files.length;
}`;

try {
  const pageTarget = await waitForPageTarget(CDP_PORT, server.url);
  log('page target found');
  const cdp = new CDP(pageTarget.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');

  const id = extensionIdFor();
  const opts = await openExtensionPage(CDP_PORT, id, 'options.html');
  log('options ready');
  await patchSettings(opts, { enabled: true });

  const seed = (pack) => opts.eval(`(${seedFunction})(${JSON.stringify(pack)})`, 180000);
  log('seeding terra-pinyin…');
  const terra = await seed({
    id: 'terra-pinyin',
    name: '地球拼音',
    version: '0.1.1',
    schemaIds: ['terra_pinyin'],
    files: ['terra_pinyin.prism.bin', 'terra_pinyin.reverse.bin', 'terra_pinyin.schema.yaml', 'terra_pinyin.table.bin'],
  });
  log('seeded terra-pinyin files:', terra);
  log('seeding bopomofo…');
  const bopomofo = await seed({
    id: 'bopomofo',
    name: '注音',
    version: '0.1.1',
    schemaIds: ['bopomofo', 'bopomofo_express'],
    files: ['bopomofo.prism.bin', 'bopomofo.schema.yaml', 'bopomofo_express.prism.bin', 'bopomofo_express.schema.yaml'],
  });
  log('seeded bopomofo files:', bopomofo);

  await patchSettings(opts, {
    enabled: true,
    language: 'zh-Hant',
    schema: 'bopomofo',
    enabledSchemas: ['luna_pinyin', 'bopomofo'],
    hanziforms: 'tw',
  });
  await sleep(800);
  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(3000);
  await cdp.eval(`document.querySelector('#i').focus()`);

  /* ---------------------------------------------------------------- *
   * 1. BUG-3：注音 A–E 標籤要有 Shift 提示
   * ---------------------------------------------------------------- */
  await typeText(cdp, 'su3', { waitMs: 500 });
  let state = await waitOverlay(
    cdp,
    (s) => s.open && s.preedit.includes('ㄋㄧˇ') && s.texts.length > 0,
    '注音 su3 候選',
  );
  log('zhuyin overlay:', JSON.stringify({ preedit: state.preedit, labels: state.labels, texts: state.texts, hint: state.hint }));
  assert(state.labels.join(',') === 'A,B,C,D,E', `注音候選標籤應為 A–E，實際 ${JSON.stringify(state.labels)}`);
  assert(
    /^Shift \+ A–E (選字|选字|to select)$/.test(state.hint),
    `注音候選窗應提示 Shift + A–E 選字，實際 ${JSON.stringify(state.hint)}`,
  );
  assert(state.hintHidden === false, 'Shift 提示被 hidden 了');

  /* ---------------------------------------------------------------- *
   * 2. BUG-2：Shift+A 選字後，下一個字不可重複
   * ---------------------------------------------------------------- */
  const firstText = state.texts[0];
  assert(firstText === '你', `su3 第一候選應為「你」，實際 ${JSON.stringify(firstText)}`);
  await pressShiftLetter(cdp, 'A');
  state = await waitOverlay(cdp, (s) => s.value === firstText && !s.open, 'Shift+A 上屏「你」並收窗');
  assert(state.preedit === 'ㄋㄧˇ' || state.preedit === '', `Shift+A 後 preedit 不應為 ${JSON.stringify(state.preedit)}`);
  log('after Shift+A value:', JSON.stringify(state.value));

  await typeText(cdp, 'su3', { waitMs: 500 });
  state = await waitOverlay(cdp, (s) => s.open && s.texts.length > 0, 'Shift+A 後再打 su3');
  log('second su3 overlay:', JSON.stringify({ preedit: state.preedit, labels: state.labels, texts: state.texts }));
  assert(state.preedit === 'ㄋㄧˇ', `Shift+A 後再打 su3，preedit 應只有「ㄋㄧˇ」，實際 ${JSON.stringify(state.preedit)}`);
  assert(!state.preedit.includes('你'), 'Shift+A 後再打 su3，preedit 重複帶了已上屏的「你」');
  assert(state.texts[0] === '你', `重打 su3 第一候選應為「你」，實際 ${JSON.stringify(state.texts[0])}`);
  await pressNamed(cdp, 'space');
  state = await waitOverlay(cdp, (s) => s.value === firstText + firstText && !s.open, 'space 上屏「你你」');
  log('after second commit:', JSON.stringify(state.value));

  /* ---------------------------------------------------------------- *
   * 3. Shift+B–E 全部都要選到當時候選窗顯示的那一項
   * ---------------------------------------------------------------- */
  for (const letter of ['B', 'C', 'D', 'E']) {
    await clearInput(cdp);
    await typeText(cdp, 'su3', { waitMs: 400 });
    state = await waitOverlay(cdp, (s) => s.open && s.labels.length > 0, `Shift+${letter} 前 su3`);
    const index = state.labels.indexOf(letter);
    assert(index >= 0, `su3 候選窗沒有標籤 ${letter}：${JSON.stringify(state.labels)}`);
    const expected = state.texts[index];
    await pressShiftLetter(cdp, letter);
    state = await waitOverlay(cdp, (s) => s.value === expected && !s.open, `Shift+${letter} 上屏 ${expected}`);
    log(`Shift+${letter} →`, JSON.stringify(expected));
  }
  await clearInput(cdp);

  /* ---------------------------------------------------------------- *
   * 3b. 滑鼠點候選（selectCandidate 路徑）一樣要即時上屏，不可留在 head
   * ---------------------------------------------------------------- */
  await typeText(cdp, 'su3', { waitMs: 400 });
  state = await waitOverlay(cdp, (s) => s.open && s.texts.length >= 2, '點候選前 su3');
  const clickPick = state.texts[1];
  // 候選列是 mousedown 委派（唔搶 focus），所以唔係用 .click()。
  await cdp.eval(`(() => {
    const button = document.querySelector('#rime-ime-overlay').shadowRoot.querySelectorAll('.candidate')[1];
    button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
    return button.dataset.index;
  })()`);
  state = await waitOverlay(cdp, (s) => s.value === clickPick && !s.open, `點候選上屏 ${clickPick}`);
  log('click candidate →', JSON.stringify(state.value));
  await typeText(cdp, 'su3', { waitMs: 400 });
  state = await waitOverlay(cdp, (s) => s.open && s.texts.length > 0, '點候選後再打 su3');
  assert(state.preedit === 'ㄋㄧˇ', `點候選後再打 su3，preedit 應只有「ㄋㄧˇ」，實際 ${JSON.stringify(state.preedit)}`);
  await pressNamed(cdp, 'escape');
  await waitFor(async () => !(await readState(cdp)).open, { timeout: 5000, what: '點候選測試後 Escape 收窗' });
  await clearInput(cdp);

  /* ---------------------------------------------------------------- *
   * 4. ArrowDown + space 仍正常，不會重複；PageDown 第 2 頁仍是 A–E
   * ---------------------------------------------------------------- */
  await typeText(cdp, 'su3', { waitMs: 400 });
  state = await waitOverlay(cdp, (s) => s.open && s.texts.length >= 2, 'ArrowDown 前 su3');
  await pressNamed(cdp, 'arrowdown');
  state = await waitOverlay(cdp, (s) => s.selectedLabel === state.labels[1], 'ArrowDown 移到第 2 候選');
  const picked = state.texts[state.labels.indexOf(state.selectedLabel)];
  await pressNamed(cdp, 'space');
  state = await waitOverlay(cdp, (s) => s.value === picked && !s.open, `ArrowDown+space 上屏 ${picked}`);
  log('ArrowDown+space →', JSON.stringify(state.value));
  await clearInput(cdp);

  await typeText(cdp, 'su3', { waitMs: 400 });
  state = await waitOverlay(cdp, (s) => s.open && s.texts.length >= 2, 'PageDown 前 su3');
  await pressNamed(cdp, 'pagedown');
  state = await waitOverlay(
    cdp,
    (s) => s.open && (s.labels[0] === 'F' || s.preedit.includes('ㄋㄧˇ')),
    'PageDown 第 2 頁',
  );
  log('page 2 labels:', JSON.stringify(state.labels), JSON.stringify(state.texts));
  assert(state.labels.every((label) => /^[A-Z]$/.test(label)), `第 2 頁標籤應仍為大寫字母：${JSON.stringify(state.labels)}`);
  assert(state.hint.includes('Shift +'), `第 2 頁仍應有 Shift 提示：${JSON.stringify(state.hint)}`);
  await pressNamed(cdp, 'escape');
  await waitFor(async () => !(await readState(cdp)).open, { timeout: 5000, what: 'Escape 收窗' });

  /* ---------------------------------------------------------------- *
   * 5. BUG-5a：快速選單打開時候選窗收起；Esc 後組字與候選要返嚟
   * ---------------------------------------------------------------- */
  await clearInput(cdp);
  await typeText(cdp, 'su3', { waitMs: 400 });
  state = await waitOverlay(cdp, (s) => s.open && s.texts.length > 0, '快速選單前 su3');
  const pendingText = state.texts[0];
  await pressNamed(cdp, 'f4');
  state = await waitFor(
    async () => {
      const s = await readOrDie(cdp);
      return s.menuOpen && !s.open ? s : null;
    },
    { timeout: 5000, what: 'F4 開快速選單並收起候選窗' },
  );
  assert(state.value === '', `開快速選單不應清掉輸入，value=${JSON.stringify(state.value)}`);
  assert(state.menuRows.some((row) => row.includes('注音')), `快速選單應有注音選項：${JSON.stringify(state.menuRows)}`);
  log('quick menu open, overlay hidden; value empty');

  await pressNamed(cdp, 'escape');
  state = await waitOverlay(cdp, (s) => !s.menuOpen && s.open && s.texts.length > 0, 'Esc 後候選窗返嚟');
  assert(state.value === '', `Esc 收選單後不應清掉輸入，value=${JSON.stringify(state.value)}`);
  assert(state.preedit === 'ㄋㄧˇ', `Esc 後 preedit 應保留「ㄋㄧˇ」，實際 ${JSON.stringify(state.preedit)}`);
  assert(state.labels.join(',') === 'A,B,C,D,E', `Esc 後標籤應返嚟 A–E：${JSON.stringify(state.labels)}`);
  assert(state.hint.includes('Shift +'), `Esc 後 Shift 提示應返嚟：${JSON.stringify(state.hint)}`);
  await pressNamed(cdp, 'space');
  state = await waitOverlay(cdp, (s) => s.value === pendingText && !s.open, '選單後 space 上屏');
  log('after menu Esc + space:', JSON.stringify(state.value));

  /* ---------------------------------------------------------------- *
   * 5b. BUG-4：非組字時注音方案打 `,` `.` 出全形標點，不是 ㄝ／ㄡ
   * ---------------------------------------------------------------- */
  await clearInput(cdp);
  await typeText(cdp, 'su3', { waitMs: 400 });
  state = await waitOverlay(cdp, (s) => s.open && s.texts.length > 0, '標點測試前 su3');
  await pressNamed(cdp, 'space');
  state = await waitOverlay(cdp, (s) => s.value === state.texts[0] && !s.open, '標點測試前上屏');
  const beforePunctuation = state.value;
  await sendKey(cdp, { key: ',', code: 'Comma', vk: 188 });
  await sendKey(cdp, { key: '.', code: 'Period', vk: 190 });
  state = await waitFor(
    async () => {
      const s = await readOrDie(cdp);
      return s.value === `${beforePunctuation}，。` && !s.open ? s : null;
    },
    { timeout: 3000, what: '注音非組字 , . 出全形標點' },
  );
  log('bopomofo punctuation →', JSON.stringify(state.value));

  /* ---------------------------------------------------------------- *
   * 6. BUG-5b：luna_pinyin 組字中切簡→繁不清空，候選窗亦要返嚟
   * ---------------------------------------------------------------- */
  await clearInput(cdp);
  await patchSettings(opts, { schema: 'luna_pinyin' });
  await sleep(900);
  await cdp.eval(`document.querySelector('#i').focus()`);
  await clearInput(cdp);
  await typeText(cdp, 'ti', { waitMs: 400 });
  state = await waitOverlay(cdp, (s) => s.open && s.preedit === 'ti' && s.texts.length > 0, 'luna_pinyin ti 候選');
  log('luna overlay:', JSON.stringify({ labels: state.labels, texts: state.texts, hint: state.hint, hidden: state.hintHidden }));
  assert(state.labels.join(',') === '1,2,3,4,5', `luna_pinyin 標籤應為 1–5：${JSON.stringify(state.labels)}`);
  assert(state.hint === '' && state.hintHidden === true, `luna_pinyin 不應有 Shift 提示：${JSON.stringify(state.hint)}`);

  await pressNamed(cdp, 'f4');
  state = await waitFor(
    async () => {
      const s = await readOrDie(cdp);
      return s.menuOpen && !s.open ? s : null;
    },
    { timeout: 5000, what: 'luna F4 開快速選單並收起候選窗' },
  );
  const rowIndex = state.menuRows.findIndex((row) => row.includes('簡 → 繁'));
  assert(rowIndex >= 0, `快速選單應有「簡 → 繁」列：${JSON.stringify(state.menuRows)}`);
  await cdp.eval(`(() => {
    const rows = [...document.querySelector('#rime-quick-menu').shadowRoot.querySelectorAll('.menu-row')];
    rows[${rowIndex}].click();
    return rows.length;
  })()`);
  state = await waitFor(
    async () => {
      const s = await readOrDie(cdp);
      return !s.menuOpen && s.open && s.preedit === 'ti' && s.texts.length > 0 ? s : null;
    },
    { timeout: 5000, what: '切簡→繁後候選窗返嚟（組字保留）' },
  );
  assert(state.value === '', `組字中切簡→繁不應清空輸入，value=${JSON.stringify(state.value)}`);
  log('after 簡→繁 toggle: preedit kept, overlay restored');
  const committed = state.texts[0];
  await pressNamed(cdp, 'space');
  state = await waitOverlay(cdp, (s) => s.value === committed && !s.open, '切選項後 space 上屏');
  log('after toggle + space:', JSON.stringify(state.value));

  /* ---------------------------------------------------------------- *
   * 7. luna_pinyin 數字選字仍正常
   * ---------------------------------------------------------------- */
  await clearInput(cdp);
  await typeText(cdp, 'nihao', { waitMs: 400 });
  state = await waitOverlay(cdp, (s) => s.open && s.texts.length >= 2, 'luna_pinyin nihao 候選');
  log('nihao candidates:', JSON.stringify(state.texts));
  const second = state.texts[1];
  await pressDigit(cdp, '2');
  state = await waitOverlay(cdp, (s) => s.value === second && !s.open, `luna_pinyin 數字 2 上屏 ${second}`);
  log('luna numeric 2 →', JSON.stringify(state.value));

  log('ALL CHECKS PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED:', error && error.stack ? error.stack : String(error));
  process.exit(1);
}
