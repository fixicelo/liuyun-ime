/**
 * 進階 YAML 編輯器「切檔／新增檔」回歸測試（BUG-1）。
 *
 * loadConfigFile 先改 editorContent，再 async mount 新 CodeMirror view；
 * 同一 tick 尾的 updateEditorMeta() 必須避免由「仲未拆嘅舊 view」倒讀文件內容，
 * 將上一個檔嘅文字倒灌返 editorContent，於是：
 *   - 切去 user.yaml／新增 default.custom.yaml 之後，畫面仲係 theme.yaml 內容；
 *   - editorDirty 被計成 true（● 未儲存），即使冇改過任何嘢；
 *   - 之後儲存就有機會寫錯內容去錯檔。
 *
 * 呢條 test 用真 Chrome + 真引擎，依次驗：
 *   1. 第一次入進階頁：theme.yaml 內容、狀態列路徑、唔 dirty；
 *   2. theme.yaml → user.yaml → luna_pinyin.custom.yaml → theme.yaml 來回切；
 *   3. 「新增」default.custom.yaml：係新檔模板（唔係上一個檔），標題／狀態／選中樹節點正確；
 *   4. 編輯 → dirty 出現 → 儲存 → dirty 消失；引擎入面只有 default.custom.yaml 改咗，
 *      user.yaml／luna_pinyin.custom.yaml 原封不動；
 *   5. 儲存後再切返 theme.yaml、再切返 default.custom.yaml，內容正確；
 *   6. 同一檔 reload（再 click 同一樹節點）唔會變 dirty 或食舊內容；
 *   7. 快速連環切檔（讀檔 overlap）最後顯示嘅檔名同內容一致；
 *   8. 有真草稿時切檔會問確認：取消保留草稿；確定先真正捨棄草稿。
 *   9. mount 失敗（CodeMirror chunk 被 block）：唔會倒灌舊內容或假 dirty，
 *      狀態列仍然正確；reload 之後恢復返 default.custom.yaml，再切 theme.yaml、
 *      user.yaml 正常。
 *
 * 注意：呢條 test 唔用 openExtensionPage（佢會 auto-confirm 所有 dialog），
 * 因為「新增」要自己入 default.custom.yaml 檔名。所以下面自己開 target，
 * 唔裝 AUTO_CONFIRM_SCRIPT，dialog 由測試自己控制。
 *
 * 執行：RIME_E2E_CDP_PORT=9921 RIME_E2E_PAGE_PORT=9922 node tests/e2e/editor-switch.mjs
 * （需先 pnpm build；預設 CDP port 9921，避開 run-all 嘅 9450 起 suite port）
 */
import assert from 'node:assert/strict';
import {
  CDP,
  cdpFetch,
  extensionIdFor,
  launchChrome,
  log,
  patchSettings,
  profileFor,
  sleep,
  waitFor,
  waitForCdp,
  withCleanup,
} from './lib/harness.mjs';

const CDP_PORT = Number(process.env.RIME_E2E_CDP_PORT ?? 9921);
const ID = extensionIdFor();
const cleanup = withCleanup();
const chrome = launchChrome({ cdpPort: CDP_PORT, profile: profileFor('editor-switch'), url: 'about:blank' });
cleanup(() => chrome.kill());

const THEME_MARKER = '流雲輸入法（瀏覽器擴充）候選窗外觀';
const THEME_TREE = 'theme.yaml';
const USER_YAML = '# editor-switch: user.yaml\npatch:\n  menu/page_size: 7\n';
const LUNA_YAML = '# editor-switch: luna_pinyin.custom.yaml\npatch:\n  menu/page_size: 7\n';
const DEFAULT_MARKER = '# editor-switch: default.custom.yaml';
const EDITED_DEFAULT = `${DEFAULT_MARKER}\npatch:\n  menu/page_size: 7\n`;
const DRAFT_DEFAULT = `${EDITED_DEFAULT}# editor-switch: unsaved draft\n`;
// macOS 用 Meta+A，Linux／Windows 用 Ctrl+A 全選。
const SELECT_ALL_MODIFIERS = process.platform === 'darwin' ? 4 : 2;

/** 開 options 頁；唔裝 auto-confirm（我哋要自己操控「新增」dialog 打檔名）。 */
async function openOptions(hash) {
  await waitForCdp(CDP_PORT);
  const target = await cdpFetch(
    CDP_PORT,
    `/json/new?chrome-extension://${ID}/options.html#${hash}`,
    { method: 'PUT' },
  );
  const cdp = new CDP(target.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable').catch(() => undefined);
  await waitFor(
    async () =>
      await cdp.eval(
        `typeof chrome !== 'undefined' && !!chrome.storage && location.protocol === 'chrome-extension:' && document.readyState !== 'loading'`,
      ),
    { timeout: 30000, what: '擴充功能頁就緒' },
  );
  return cdp;
}

let page = await openOptions('general');

/** 直接問 offscreen 引擎（用真引擎指令，唔經 UI）。 */
function engine(cmd, args = {}) {
  return page.eval(`(async () => {
    const response = await chrome.runtime.sendMessage({
      target: 'offscreen',
      cmd: ${JSON.stringify(cmd)},
      args: ${JSON.stringify(args)},
    });
    if (!response) throw new Error('engine: no response');
    if (!response.ok) throw new Error(response.error || 'engine error');
    return response.result;
  })()`);
}

const READ_EDITOR = `(() => {
  const lines = [...document.querySelectorAll('#yaml-editor .cm-content .cm-line')].map((line) => line.textContent);
  const dirty = document.querySelector('#editor-dirty');
  return {
    hasView: Boolean(document.querySelector('#yaml-editor .cm-editor')),
    name: (document.querySelector('#editor-name')?.textContent || '').trim(),
    text: lines.join('\\n'),
    dirtyVisible: Boolean(dirty && getComputedStyle(dirty).display !== 'none'),
    status: document.querySelector('#editor-status')?.innerText || '',
    toast: (document.querySelector('#toast')?.textContent || '').trim(),
    selected: [...document.querySelectorAll('#fs-tree [data-fs-path].is-active')].map((node) => node.dataset.fsPath),
  };
})()`;

const readEditor = () => page.eval(READ_EDITOR);

async function waitEditor(predicate, what, timeout = 20000) {
  return waitFor(
    async () => {
      const state = await readEditor();
      return predicate(state) ? state : null;
    },
    { timeout, what },
  );
}

async function clickTree(path) {
  const selector = `#fs-tree [data-fs-path="${path}"]`;
  const clicked = await page.eval(`(() => {
    const node = document.querySelector(${JSON.stringify(selector)});
    if (!node) return false;
    node.click();
    return true;
  })()`);
  assert.equal(clicked, true, `搵唔到檔案樹節點 ${path}`);
}

function describe(state) {
  return JSON.stringify({ ...state, text: state.text.slice(0, 160) });
}

try {
  // ── 準備：穩定 settings，唔 onboard，繁中，luna_pinyin ─────────────────────
  await patchSettings(page, {
    enabled: true,
    onboarded: true,
    language: 'zh-Hant',
    schema: 'luna_pinyin',
    enabledSchemas: ['luna_pinyin'],
    theme: 'light',
    pageSize: 5,
    candidateTheme: { preset: 'follow', fontFamily: '', radius: 8, spacing: 2, shadow: true, overrides: {} },
  });
  await page.send('Page.reload', { ignoreCache: true });
  await waitFor(
    async () => await page.eval(`document.readyState === 'complete' && Boolean(document.querySelector('#enabled'))`),
    { timeout: 30000, what: 'options 頁 reload 完成' },
  );

  // ── 1. 第一次入進階頁 ─────────────────────────────────────────────────────
  await page.eval(`location.hash = '#advanced'`);
  const initial = await waitEditor(
    (state) =>
      state.hasView && state.name === THEME_TREE && state.text.includes(THEME_MARKER),
    'theme.yaml 初次載入',
    30000,
  );
  log('initial:', describe(initial));
  assert.equal(initial.dirtyVisible, false, '初次載入 theme.yaml 唔應該 dirty');
  assert.ok(
    initial.status.includes('瀏覽器外觀'),
    `狀態列應該顯示 theme.yaml 係瀏覽器外觀：${JSON.stringify(initial.status)}`,
  );
  assert.deepEqual(initial.selected, [THEME_TREE], '檔案樹應該選中 theme.yaml');
  const themeText = initial.text;

  // ── 準備其他檔案：真引擎寫入 /rime ────────────────────────────────────────
  await engine('fsWrite', { path: '/rime/user.yaml', text: USER_YAML });
  await engine('configWrite', { name: 'luna_pinyin.custom.yaml', content: LUNA_YAML });
  const refreshed = await page.eval(`(() => { document.querySelector('#fs-refresh')?.click(); return true; })()`);
  assert.equal(refreshed, true);
  await waitFor(
    async () =>
      await page.eval(
        `Boolean(document.querySelector('#fs-tree [data-fs-path="/rime/user.yaml"]')) && Boolean(document.querySelector('#fs-tree [data-fs-path="/rime/luna_pinyin.custom.yaml"]'))`,
      ),
    { timeout: 20000, what: '檔案樹重新整理後見到 user.yaml 同 luna_pinyin.custom.yaml' },
  );

  // ── 2. 一般切檔：theme.yaml → user.yaml → luna custom → theme.yaml ──────
  await clickTree('/rime/user.yaml');
  const userState = await waitEditor(
    (state) => state.name === 'user.yaml' && state.hasView && state.text.includes('editor-switch: user.yaml'),
    '切去 user.yaml 後顯示 user.yaml 內容',
  );
  log('user.yaml:', describe(userState));
  assert.equal(userState.text, USER_YAML, 'user.yaml 內容要同檔案一致（唔係上一個 theme.yaml）');
  assert.equal(userState.dirtyVisible, false, '切去 user.yaml 後唔應該 ● 未儲存');
  assert.ok(!userState.status.includes('草稿'), '狀態列唔應該有草稿註記');
  assert.ok(userState.status.includes('/rime/user.yaml'), `狀態列路徑錯：${JSON.stringify(userState.status)}`);
  assert.deepEqual(userState.selected, ['/rime/user.yaml'], '檔案樹要選中 user.yaml');

  await clickTree('/rime/luna_pinyin.custom.yaml');
  const lunaState = await waitEditor(
    (state) => state.name === 'luna_pinyin.custom.yaml' && state.hasView && state.text.includes('editor-switch: luna_pinyin.custom.yaml'),
    '切去 luna_pinyin.custom.yaml 後顯示自己內容',
  );
  log('luna:', describe(lunaState));
  assert.equal(lunaState.text, LUNA_YAML, 'luna_pinyin.custom.yaml 內容錯');
  assert.equal(lunaState.dirtyVisible, false, '切去 luna custom 後唔應該 dirty');
  assert.ok(lunaState.status.includes('/rime/luna_pinyin.custom.yaml'));
  assert.deepEqual(lunaState.selected, ['/rime/luna_pinyin.custom.yaml']);

  await clickTree(THEME_TREE);
  const themeAgain = await waitEditor(
    (state) => state.name === THEME_TREE && state.hasView && state.text.includes(THEME_MARKER),
    '切返 theme.yaml',
  );
  log('theme again:', describe(themeAgain));
  assert.equal(themeAgain.text, themeText, '切返 theme.yaml 之後內容應該同最初一樣');
  assert.equal(themeAgain.dirtyVisible, false, '切返 theme.yaml 唔應該 dirty');
  assert.ok(themeAgain.status.includes('瀏覽器外觀'));
  assert.deepEqual(themeAgain.selected, [THEME_TREE]);

  // ── 3. 新增 default.custom.yaml ───────────────────────────────────────────
  await page.eval(`document.querySelector('[data-action="new"]')?.click()`);
  await waitFor(
    async () => await page.eval(`Boolean(document.querySelector('#ask-dialog[open] .ask-dialog-input'))`),
    { timeout: 10000, what: '新增檔案 dialog 出現' },
  );
  const named = await page.eval(`(() => {
    const input = document.querySelector('#ask-dialog[open] .ask-dialog-input');
    if (!input) return false;
    input.value = 'default.custom.yaml';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  assert.equal(named, true, '搵唔到新增檔名 input');
  await page.eval(`document.querySelector('#ask-dialog[open] [data-ask-confirm]')?.click()`);

  const created = await waitEditor(
    (state) =>
      state.name === 'default.custom.yaml' &&
      state.hasView &&
      state.text.includes('個人設定') &&
      !state.text.includes(THEME_MARKER),
    '新增 default.custom.yaml 後顯示新檔模板（唔係上一個 theme.yaml）',
    30000,
  );
  log('created default.custom.yaml:', describe(created));
  assert.ok(!created.text.includes(THEME_MARKER), '新增 default.custom.yaml 後唔應該見到 theme.yaml 內容');
  assert.ok(created.text.includes('patch:'), 'default.custom.yaml 模板應該有 patch:');
  assert.equal(created.dirtyVisible, false, '新增 default.custom.yaml 後唔應該 ● 未儲存');
  assert.ok(
    created.status.includes('/rime/default.custom.yaml'),
    `狀態列應該指去 /rime/default.custom.yaml：${JSON.stringify(created.status)}`,
  );
  assert.deepEqual(created.selected, ['/rime/default.custom.yaml'], '檔案樹要選中 default.custom.yaml');

  // ── 4. 編輯 → dirty → 儲存 → 只寫 default.custom.yaml ─────────────────────
  await page.eval(`(() => { document.querySelector('#yaml-editor .cm-content')?.focus(); return true; })()`);
  // 全選，再用輸入事件取代成新內容。
  for (const type of ['keyDown', 'keyUp']) {
    await page.send('Input.dispatchKeyEvent', {
      type,
      key: 'a',
      code: 'KeyA',
      windowsVirtualKeyCode: 65,
      modifiers: SELECT_ALL_MODIFIERS,
    });
  }
  await page.send('Input.insertText', { text: EDITED_DEFAULT });

  const dirtyState = await waitEditor((state) => state.dirtyVisible, '編輯後出現 ● 未儲存');
  log('after edit:', describe(dirtyState));
  assert.equal(dirtyState.text, EDITED_DEFAULT, '編輯後 editor 內容要係新輸入嗰份');
  assert.equal(dirtyState.name, 'default.custom.yaml');
  assert.ok(dirtyState.status.includes('草稿，尚未儲存'), `狀態列應該顯示草稿：${JSON.stringify(dirtyState.status)}`);

  await page.eval(`document.querySelector('[data-action="save"]')?.click()`);
  const savedState = await waitEditor(
    (state) => !state.dirtyVisible && state.status.includes('default.custom.yaml'),
    '儲存後 ● 未儲存 消失（只寫 default.custom.yaml）',
    30000,
  );
  log('saved:', describe(savedState));
  const savedRead = await waitFor(
    async () => {
      const read = await engine('configRead', { name: 'default.custom.yaml' });
      return read?.exists && read.content.includes(DEFAULT_MARKER) ? read : null;
    },
    { timeout: 20000, what: 'default.custom.yaml 真係寫入 /rime' },
  );
  assert.ok(savedRead.content.includes('menu/page_size: 7'), 'default.custom.yaml 要保留啱啱改嘅 menu/page_size');
  log('saved content:', savedRead.content);

  // 其他檔案唔應該被今次儲存掂到。
  const untouchedUser = await engine('fsRead', { path: '/rime/user.yaml' });
  assert.equal(untouchedUser.text, USER_YAML, '儲存 default.custom.yaml 唔應該改到 user.yaml');
  const untouchedLuna = await engine('configRead', { name: 'luna_pinyin.custom.yaml' });
  assert.equal(untouchedLuna.content, LUNA_YAML, '儲存 default.custom.yaml 唔應該改到 luna_pinyin.custom.yaml');
  const defaultSavedText = savedState.text;

  // ── 5. 儲存後再切返 theme → 再切返 default ───────────────────────────────
  await clickTree(THEME_TREE);
  const themeAfterSave = await waitEditor(
    (state) => state.name === THEME_TREE && state.hasView && state.text.includes(THEME_MARKER),
    '儲存後切返 theme.yaml',
  );
  assert.equal(themeAfterSave.text, themeText, 'theme.yaml 內容唔應該被 default.custom.yaml 儲存影響');
  assert.equal(themeAfterSave.dirtyVisible, false);

  await clickTree('/rime/default.custom.yaml');
  const defaultAgain = await waitEditor(
    (state) => state.name === 'default.custom.yaml' && state.hasView && state.text.includes(DEFAULT_MARKER),
    '再切返已儲存嘅 default.custom.yaml',
  );
  log('default again:', describe(defaultAgain));
  assert.equal(defaultAgain.text, defaultSavedText, '再切返 default.custom.yaml 要見到已儲存內容');
  assert.equal(defaultAgain.dirtyVisible, false, '再切返已儲存檔唔應該 dirty');

  // ── 6. 同一檔 reload ──────────────────────────────────────────────────────
  await clickTree('/rime/default.custom.yaml');
  await sleep(500);
  const sameFile = await readEditor();
  log('same-file reload:', describe(sameFile));
  assert.equal(sameFile.name, 'default.custom.yaml');
  assert.equal(sameFile.text, defaultSavedText, '同一檔重載後內容唔應該變');
  assert.equal(sameFile.dirtyVisible, false, '同一檔重載後唔應該 dirty');
  assert.ok(sameFile.status.includes('/rime/default.custom.yaml'));

  // ── 7. 快速連環切檔（async 讀檔 overlap）───────────────────────────────────
  await clickTree(THEME_TREE);
  await waitEditor((state) => state.name === THEME_TREE && state.text.includes(THEME_MARKER), '快速切檔前返 theme.yaml');
  await page.eval(`(() => {
    const click = (path) => document.querySelector('#fs-tree [data-fs-path="' + path + '"]')?.click();
    click('theme.yaml');
    click('/rime/luna_pinyin.custom.yaml');
    click('/rime/user.yaml');
    return true;
  })()`);
  const rapid = await waitEditor(
    (state) => state.name === 'user.yaml' && state.hasView && state.text.includes('editor-switch: user.yaml'),
    '連環切檔後最後停留喺 user.yaml',
  );
  assert.equal(rapid.text, USER_YAML, '連環切檔後檔名同內容要一致');
  assert.equal(rapid.dirtyVisible, false);
  await sleep(400);
  const rapidSettled = await readEditor();
  log('rapid settled:', describe(rapidSettled));
  assert.equal(rapidSettled.name, 'user.yaml', '遲到嘅讀檔結果唔應該蓋返最後選中嘅檔');
  assert.equal(rapidSettled.text, USER_YAML);
  assert.equal(rapidSettled.dirtyVisible, false);
  assert.deepEqual(rapidSettled.selected, ['/rime/user.yaml']);

  // ── 8. 真草稿切檔：取消保留；確定先捨棄 ───────────────────────────────────
  await clickTree('/rime/default.custom.yaml');
  await waitEditor(
    (state) => state.name === 'default.custom.yaml' && state.text === defaultSavedText,
    '去 default.custom.yaml 準備草稿',
  );
  await page.eval(`(() => { document.querySelector('#yaml-editor .cm-content')?.focus(); return true; })()`);
  for (const type of ['keyDown', 'keyUp']) {
    await page.send('Input.dispatchKeyEvent', {
      type,
      key: 'a',
      code: 'KeyA',
      windowsVirtualKeyCode: 65,
      modifiers: SELECT_ALL_MODIFIERS,
    });
  }
  await page.send('Input.insertText', { text: DRAFT_DEFAULT });
  await waitEditor((state) => state.dirtyVisible && state.text === DRAFT_DEFAULT, '準備好未儲存草稿');

  await clickTree(THEME_TREE);
  await waitFor(
    async () => await page.eval(`Boolean(document.querySelector('#ask-dialog[open] [data-ask-cancel]'))`),
    { timeout: 10000, what: '有草稿切檔要出確認 dialog' },
  );
  const dialogText = await page.eval(`document.querySelector('#ask-dialog[open]')?.innerText || ''`);
  log('dirty dialog:', JSON.stringify(dialogText));
  assert.ok(dialogText.includes('尚未儲存'), '確認 dialog 要講明係未儲存草稿');
  await page.eval(`document.querySelector('#ask-dialog[open] [data-ask-cancel]')?.click()`);
  await sleep(300);
  const cancelled = await readEditor();
  log('dirty cancel:', describe(cancelled));
  assert.equal(cancelled.name, 'default.custom.yaml', '取消切檔要留喺原本檔');
  assert.equal(cancelled.text, DRAFT_DEFAULT, '取消切檔要保留草稿');
  assert.equal(cancelled.dirtyVisible, true, '取消切檔後草稿仍然係 dirty');

  await clickTree(THEME_TREE);
  await waitFor(
    async () => await page.eval(`Boolean(document.querySelector('#ask-dialog[open] [data-ask-confirm]'))`),
    { timeout: 10000, what: '第二次切檔確認 dialog' },
  );
  await page.eval(`document.querySelector('#ask-dialog[open] [data-ask-confirm]')?.click()`);
  const discarded = await waitEditor(
    (state) => state.name === THEME_TREE && state.hasView && state.text.includes(THEME_MARKER),
    '確定切檔後真係去 theme.yaml',
  );
  assert.equal(discarded.dirtyVisible, false, '捨棄草稿切去新檔後唔應該仲 dirty');
  assert.equal(discarded.text, themeText);

  await clickTree('/rime/default.custom.yaml');
  const afterDiscard = await waitEditor(
    (state) => state.name === 'default.custom.yaml' && state.hasView && state.text.includes(DEFAULT_MARKER),
    '草稿捨棄後再開 default.custom.yaml',
  );
  assert.equal(afterDiscard.text, defaultSavedText, '捨棄嘅草稿唔應該被儲存');
  assert.equal(afterDiscard.dirtyVisible, false);

  // ── 9. mount 失敗（CodeMirror 載入失敗）：唔可以假 dirty／殘留舊內容 ─────────
  // reload 後 activeConfig 由 default.custom.yaml（而家已存在）開始，唔係 theme.yaml。
  await page.send('Network.enable');
  await page.send('Network.setBlockedURLs', { urls: ['*dist-*.js'] });
  await page.send('Page.reload', { ignoreCache: true });
  const failedMount = await waitEditor(
    (state) =>
      state.name === 'default.custom.yaml' &&
      !state.hasView &&
      state.status.includes('/rime/default.custom.yaml') &&
      state.toast.includes('YAML 編輯器載入失敗'),
    '封鎖 CodeMirror chunk：mount 失敗但 meta／status 仍然正確',
    30000,
  );
  log('mount failure:', describe(failedMount));
  assert.equal(failedMount.dirtyVisible, false, 'mount 失敗唔應該被舊 view 內容倒灌成 dirty');
  assert.equal(failedMount.text, '', 'mount 失敗時唔應該殘留上一個檔嘅文字');
  assert.equal(failedMount.selected[0], '/rime/default.custom.yaml', 'mount 失敗時仍然要選中 default.custom.yaml');

  await page.send('Network.setBlockedURLs', { urls: [] });
  await page.send('Page.reload', { ignoreCache: true });
  const recovered = await waitEditor(
    (state) =>
      state.hasView &&
      state.name === 'default.custom.yaml' &&
      state.text === defaultSavedText &&
      state.status.includes('/rime/default.custom.yaml'),
    '解除封鎖並 reload 後編輯器恢復',
    30000,
  );
  assert.equal(recovered.text, defaultSavedText, 'reload 恢復後 default.custom.yaml 內容要一致');
  assert.equal(recovered.dirtyVisible, false);

  await clickTree(THEME_TREE);
  const themeAfterFailure = await waitEditor(
    (state) => state.hasView && state.name === THEME_TREE && state.text === themeText,
    'mount 失敗 reload 之後再切 theme.yaml',
  );
  assert.equal(themeAfterFailure.dirtyVisible, false);

  await clickTree('/rime/user.yaml');
  const afterRecovery = await waitEditor(
    (state) => state.hasView && state.name === 'user.yaml' && state.text === USER_YAML,
    'mount 失敗 reload 之後再切 user.yaml',
  );
  assert.equal(afterRecovery.dirtyVisible, false);

  log('EDITOR SWITCH E2E PASSED');
  process.exit(0);
} catch (error) {
  log('FAILED', error.stack || String(error));
  try {
    log('final state:', describe(await readEditor()));
    log(
      'final page:',
      JSON.stringify(
        await page.eval(
          `({ href: location.href, readyState: document.readyState, title: document.title, hasApp: Boolean(document.querySelector('.app')), body: (document.body?.innerText || '').slice(0, 240) })`,
        ),
      ),
    );
  } catch {}
  process.exit(1);
}
