/**
 * 介面翻譯（src/lib/i18n.ts）與簡體字典（src/lib/i18n-zh-hans.ts）的回歸測試。
 *
 * Node 沒有 DOM，這裡用最小型的 fake Text/Element/MutationObserver 驗證：
 * - translateDom 能在 en 與 zh-Hant 之間來回，且動態更新後仍記得原文。
 * - data-no-i18n／編輯器容器內的使用者文字不會被改寫。
 * - 簡體字典只收真正的 UI 字串，沒有把整段原始碼當 key。
 *
 * 執行：node --experimental-strip-types --test tests/unit/i18n.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

/* ------------------------------------------------------------------ *
 * 最小 DOM
 * ------------------------------------------------------------------ */

function matchesSimple(element, raw) {
  const selector = raw.trim();
  if (selector.startsWith('.')) {
    return String(element.getAttribute('class') ?? '')
      .split(/\s+/)
      .includes(selector.slice(1));
  }
  if (selector.startsWith('[')) {
    const match = /^\[([^\]=]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (!match) return false;
    const [, name, value] = match;
    if (value === undefined) return element.getAttribute(name) !== null;
    return element.getAttribute(name) === value;
  }
  return element.tagName?.toLowerCase() === selector.toLowerCase();
}

function matchesSelector(element, selector) {
  return selector.split(',').some((part) => part.trim() && matchesSimple(element, part));
}

class FakeText {
  constructor(value) {
    this.nodeType = 3;
    this.nodeValue = value;
    this.parentElement = null;
  }
}

class FakeElement {
  constructor(tag = 'div', attrs = {}) {
    this.nodeType = 1;
    this.tagName = tag.toUpperCase();
    this.attrs = new Map(Object.entries(attrs));
    this.children = [];
    this.parentElement = null;
    this.ownerDocument = null;
  }

  get childNodes() {
    return this.children;
  }

  get nodeValue() {
    return null;
  }

  append(...nodes) {
    for (const node of nodes) {
      node.parentElement = this;
      node.ownerDocument = this.ownerDocument;
      this.children.push(node);
    }
    return this;
  }

  getAttribute(name) {
    return this.attrs.has(name) ? this.attrs.get(name) : null;
  }

  setAttribute(name, value) {
    this.attrs.set(name, String(value));
  }

  matches(selector) {
    return matchesSelector(this, selector);
  }

  closest(selector) {
    let node = this;
    while (node) {
      if (node.nodeType === 1 && node.matches(selector)) return node;
      node = node.parentElement;
    }
    return null;
  }

  querySelectorAll(selector) {
    const found = [];
    const visit = (node) => {
      for (const child of node.children ?? []) {
        if (child.nodeType !== 1) continue;
        if (child.matches(selector)) found.push(child);
        visit(child);
      }
    };
    visit(this);
    return found;
  }
}

function collectTextNodes(node, out = []) {
  if (node.nodeType === 3) out.push(node);
  else for (const child of node.children ?? node.childNodes ?? []) collectTextNodes(child, out);
  return out;
}

class FakeDocument {
  constructor() {
    this.ownerDocument = this;
    this.body = new FakeElement('body');
  }

  createTreeWalker(root) {
    const nodes = collectTextNodes(root);
    let index = -1;
    let current = null;
    return {
      get currentNode() {
        return current;
      },
      nextNode() {
        index += 1;
        if (index >= nodes.length) return false;
        current = nodes[index];
        return true;
      },
    };
  }
}

function element(tag, attrs, ...children) {
  return new FakeElement(tag, attrs).append(...children);
}

function text(value) {
  return new FakeText(value);
}

class FakeMutationObserver {
  static current = null;

  constructor(callback) {
    this.callback = callback;
    this.target = null;
    FakeMutationObserver.current = this;
  }

  observe(target) {
    this.target = target;
  }

  disconnect() {
    this.target = null;
  }

  emit(records) {
    this.callback(records);
  }
}

class FakeNode {}

FakeNode.TEXT_NODE = 3;
FakeNode.ELEMENT_NODE = 1;

globalThis.Node = FakeNode;
globalThis.Element = FakeElement;
globalThis.NodeFilter = { SHOW_TEXT: 4 };
globalThis.MutationObserver = FakeMutationObserver;

const { translateDom, translateText, translateTextNode, watchI18n } = await import('../../src/lib/i18n.ts');
const { ZH_HANS_CHARS, ZH_HANS_PHRASES, toSimplified } = await import('../../src/lib/i18n-zh-hans.ts');

function prepare(root) {
  const doc = new FakeDocument();
  const visit = (node) => {
    node.ownerDocument = doc;
    for (const child of node.children ?? []) visit(child);
  };
  visit(root);
  return root;
}

/* ------------------------------------------------------------------ *
 * translateDom / watchI18n
 * ------------------------------------------------------------------ */

test('translateDom 在 en 與 zh-Hant 間來回，並還原原文', () => {
  const label = text('設定');
  const hint = element('span', { title: '搜尋方案…' }, text('設定'));
  const root = prepare(element('div', {}, label, hint));

  translateDom(root, 'en');
  assert.equal(label.nodeValue, 'Settings');
  assert.equal(hint.children[0].nodeValue, 'Settings');
  assert.equal(hint.getAttribute('title'), 'Search schemes…');

  translateDom(root, 'zh-Hant');
  assert.equal(label.nodeValue, '設定');
  assert.equal(hint.children[0].nodeValue, '設定');
  assert.equal(hint.getAttribute('title'), '搜尋方案…');
});

test('文字節點被頁面更新後會記錄新的原文，切回繁體仍能還原', () => {
  const node = text('設定');
  const root = prepare(element('div', {}, node));

  translateDom(root, 'en');
  assert.equal(node.nodeValue, 'Settings');

  // 頁面把它換成另一段介面文案（不是我們寫入的翻譯）。
  node.nodeValue = '部署';
  translateDom(root, 'en');
  assert.equal(node.nodeValue, 'Deploy');

  translateDom(root, 'zh-Hant');
  assert.equal(node.nodeValue, '部署');
});

test('切回繁體時不會覆蓋頁面剛更新、還沒被翻譯的新原文', () => {
  const node = text('設定');
  const input = element('input', { title: '設定' });
  const root = prepare(element('div', {}, node, input));

  translateDom(root, 'en');
  assert.equal(node.nodeValue, 'Settings');
  assert.equal(input.getAttribute('title'), 'Settings');

  // 語言切換前，頁面先把這兩個位置換成新的中文原文。
  node.nodeValue = '部署';
  input.setAttribute('title', '部署');
  translateDom(root, 'zh-Hant');
  assert.equal(node.nodeValue, '部署');
  assert.equal(input.getAttribute('title'), '部署');
});

test('動態更新屬性時會重新翻譯，而不是蓋回舊的翻譯', () => {
  const input = element('input', { title: '我的主題' });
  const root = prepare(element('div', {}, input));
  watchI18n(root, () => 'en');
  const observer = FakeMutationObserver.current;

  translateDom(root, 'en');
  assert.equal(input.getAttribute('title'), 'My themes');

  input.setAttribute('title', '部署');
  observer.emit([{ type: 'attributes', target: input, addedNodes: [] }]);
  assert.equal(input.getAttribute('title'), 'Deploy');
});

test('watchI18n 的 characterData／addedNodes 走同一條原文路徑，不會二次翻譯', () => {
  let language = 'en';
  const node = text('設定');
  const root = prepare(element('div', {}, node));
  watchI18n(root, () => language);
  const observer = FakeMutationObserver.current;
  assert.ok(observer);

  // 第一次看到就翻，並記住原文。
  translateTextNode(node, language);
  assert.equal(node.nodeValue, 'Settings');

  // 模擬自己的寫入又觸發 mutation：不能把 Settings 當原文再翻一次。
  observer.emit([{ type: 'characterData', target: node, addedNodes: [] }]);
  assert.equal(node.nodeValue, 'Settings');

  // 動態新增的文字節點也要翻。
  const added = text('部署');
  root.append(added);
  observer.emit([{ type: 'childList', target: root, addedNodes: [added] }]);
  assert.equal(added.nodeValue, 'Deploy');

  // 切回繁體（由 translateDom 還原）後，watcher 在 zh-Hant 不改任何東西。
  language = 'zh-Hant';
  translateDom(root, 'zh-Hant');
  assert.equal(node.nodeValue, '設定');
  assert.equal(added.nodeValue, '部署');
  const late = text('設定');
  root.append(late);
  observer.emit([{ type: 'childList', target: root, addedNodes: [late] }]);
  assert.equal(late.nodeValue, '設定');
});

test('data-no-i18n 子樹內的使用者文字與屬性不被翻譯', () => {
  const userText = text('我的主題');
  const userInput = element('input', { placeholder: '我的主題' });
  const userArea = element('div', { 'data-no-i18n': '', class: 'themes' }, userText, userInput);
  const uiText = text('我的主題');
  const uiInput = element('input', { placeholder: '我的主題' });
  const root = prepare(element('div', {}, userArea, uiText, uiInput));

  translateDom(root, 'en');
  assert.equal(userText.nodeValue, '我的主題', '使用者內容不該被翻');
  assert.equal(userInput.getAttribute('placeholder'), '我的主題');
  assert.equal(uiText.nodeValue, 'My themes');
  assert.equal(uiInput.getAttribute('placeholder'), 'My themes');

  // 後加入的子節點也靠 closest 擋住。
  const later = text('自訂主題名稱');
  userArea.append(element('p', {}, later));
  translateDom(root, 'en');
  assert.equal(later.nodeValue, '自訂主題名稱');

  translateDom(root, 'zh-Hant');
  assert.equal(uiText.nodeValue, '我的主題');
  assert.equal(userText.nodeValue, '我的主題');
});

test('編輯器內容跳過；方案卡徽章會翻譯（使用者名稱另由 data-no-i18n 保護）', () => {
  const editorText = text('自訂 YAML');
  const tileText = text('自訂方案');
  const root = prepare(
    element(
      'div',
      {},
      element('div', { class: 'cm-editor' }, editorText),
      element('span', { class: 'schema-tile' }, tileText),
    ),
  );
  translateDom(root, 'en');
  assert.equal(editorText.nodeValue, '自訂 YAML');
  assert.equal(tileText.nodeValue, 'Custom schemes');
});

/* ------------------------------------------------------------------ *
 * translateText：整句對照 + 已知模板，不做局部替換
 * ------------------------------------------------------------------ */

test('已知的動態模板才翻譯，沒有半套的中英夾雜', () => {
  // 明確的模板：完整匹配才換。
  assert.equal(translateText('3 個方案', 'en'), '3 schemes');
  assert.equal(translateText('1 個方案', 'en'), '1 scheme');
  assert.equal(translateText('2 個方案包', 'en'), '2 packs');
  assert.equal(translateText('第 2 頁', 'en'), 'Page 2');
  assert.equal(translateText('已自訂 2 色', 'en'), '2 custom colors');
  assert.equal(translateText('已自訂 1 色', 'en'), '1 custom color');

  // 只是「有內建／安裝這些字」的句子：要嘛整句命中，要嘛原樣保留，
  // 不能變成「built-in資料；5 個可直接使用」。
  assert.equal(translateText('內建資料；5 個可直接使用', 'en'), 'Built-in data; 5 ready to use');
  const untouched = '安裝完成後內建資料會更新';
  assert.equal(translateText(untouched, 'en'), untouched);
  assert.doesNotMatch(translateText(untouched, 'en'), /built-in|Install|Showing|Selected/);
});

test('方案名對照仍保留（朙月拼音 → Luna Pinyin）', () => {
  assert.equal(translateText('朙月拼音', 'en'), 'Luna Pinyin');
  assert.equal(translateText('啟用 朙月拼音', 'en'), 'Enable Luna Pinyin');
  assert.equal(translateText('安裝 朙月拼音·語句流', 'en'), 'Install Luna Pinyin · Sentence mode');
});

test('options 的 toast／錯誤文案有英文對照', () => {
  assert.equal(translateText('儲存失敗', 'en'), 'Save failed');
  assert.equal(translateText('儲存失敗：Error: boom', 'en'), 'Save failed: Error: boom');
  assert.equal(translateText('套用外觀失敗：YAML 壞了', 'en'), 'Apply look failed: YAML 壞了');
  assert.equal(translateText('上次同步失敗（12:30）：offline', 'en'), 'Last sync failed (12:30): offline');
  assert.equal(translateText('已移除「我的主題」', 'en'), 'Removed “我的主題”');
  assert.equal(translateText('所有已啟用方案', 'en'), 'All enabled schemes');
  assert.equal(translateText('編輯淺色或深色顏色', 'en'), 'Edit light or dark colors');
  assert.equal(translateText('清除', 'en'), 'Clear');
  assert.equal(translateText('套用外觀', 'en'), 'Apply look');
  assert.equal(translateText('已儲存', 'en'), 'Saved');
  assert.equal(translateText('已套用外觀；候選窗立即生效', 'en'), 'Look applied; the candidate window updates immediately');
  assert.equal(translateText('選擇 .zip 檔', 'en'), 'Choose a .zip file');
  assert.equal(translateText('正在匯入 .cin，請稍候再匯入方案包。', 'en'), 'Importing .cin; wait before importing a scheme bundle.');
  assert.equal(
    translateText(
      '17 個可下載系列 ＋ 1 個內建系列 · 共 35 個方案 · 可另裝自訂 Plum／GitHub 方案（網路下載的 Lua 會略過；本機 zip 保留）',
      'en',
    ),
    '17 downloadable series + 1 built-in series · 35 schemes · custom Plum/GitHub schemes can be added (downloaded Lua is skipped; local zip Lua is kept)',
  );
  assert.equal(translateText('檔案太大（3 MB，上限 64 MB）。', 'en'), 'File is too large (3 MB; 64 MB max).');
  assert.equal(translateText('讀取「my.zip」…', 'en'), 'Reading “my.zip”…');
  assert.equal(translateText('匯入失敗：boom', 'en'), 'Import failed: boom');
  assert.equal(
    translateText('已安裝「朙月拼音」並加入快速選單；按「切換」選用。（已略過 2 個 Lua 腳本）Rime 設定檔可在進階頁檢視。', 'en'),
    'Installed “Luna Pinyin” and added it to the quick menu; press “Switch” to use it. (Skipped 2 Lua scripts.) Rime config is under Advanced.',
  );
  assert.equal(
    translateText('已安裝「朙月拼音」並加入快速選單；按「切換」選用（已略過 1 個 Lua 腳本）', 'en'),
    'Installed “朙月拼音” and added it to the quick menu; press “Switch” to use it (Skipped 1 Lua script.)',
  );
});

/* ------------------------------------------------------------------ *
 * 字典品質
 * ------------------------------------------------------------------ */

test('簡體字典只含 UI 字串，沒有整段原始碼', () => {
  const keys = Object.keys(ZH_HANS_PHRASES);
  assert.ok(keys.length > 500, `字典太小：${keys.length}`);
  assert.ok(keys.length < 2000, `字典異常大：${keys.length}`);

  const codeToken = /=>|\b(?:function|const|let|var|return|import|export|class|interface)\b|\bthis\.|<\/[a-z]/;
  // 從模板 HTML 切出來的屬性／標籤殘片（`" aria-label="…`、`">來源指紋`）。
  const markupFragment = /(?:^|\s)[\w-]+\s*=\s*(?:"|')|^[>"']|[>"']$/;
  for (const key of keys) {
    // 最長的合法句子是整段說明（目前 127 字）；超過就是整段程式碼或文件。
    assert.ok(key.length < 150, `key 太長（${key.length}）：${key.slice(0, 60)}…`);
    assert.ok(!codeToken.test(key), `key 像程式碼：${key.slice(0, 80)}…`);
    assert.ok(!markupFragment.test(key), `key 是 HTML／屬性片段：${JSON.stringify(key.slice(0, 80))}`);
    if (key.includes('\n')) {
      assert.ok(key.length <= 200, `含換行的 key 超過 200 字：${key.slice(0, 60)}…`);
    }
  }

  const stats = fs.statSync(new URL('../../src/lib/i18n-zh-hans.ts', import.meta.url));
  // 這裡只防止整段原始碼被當成 UI 文案塞進字典；文案本身會隨功能成長。
  // 1.0.0 時 1809 條約 126 KB；上限留給後續功能，但仍遠低於「整段原始碼」的量級。
  assert.ok(stats.size < 160 * 1024, `i18n-zh-hans.ts 仍太大：${(stats.size / 1024).toFixed(1)} KB`);
});

test('簡體字典是最新的（node scripts/gen-zh-hans.mjs 跑過）', () => {
  const result = spawnSync(process.execPath, ['scripts/gen-zh-hans.mjs', '--check'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  assert.equal(
    result.status,
    0,
    `scripts/gen-zh-hans.mjs --check 失敗；請執行 node scripts/gen-zh-hans.mjs\n${result.stdout ?? ''}${result.stderr ?? ''}`,
  );
});

test('toSimplified 對一般句子仍能轉換', () => {
  assert.equal(toSimplified('設定'), '设置');
  assert.equal(toSimplified('繁體中文'), '繁体中文');
  // 沒有整句命中時會退回逐字替換，至少不能留下繁體字。
  const converted = toSimplified('開始使用流雲輸入法');
  assert.equal(converted, '开始使用流云输入法');
  assert.match(ZH_HANS_CHARS['設'], /设/);
});
