// 引擎宿主白名單回歸測試。
//
// engine-allowlist.ts 是 runtime 消息進入引擎宿主前的唯一關卡：分類 sender、
// 按內容腳本最小權限放行。這裡固定兩件事：
//   1. 分類與矩陣行為（含 deny-by-default）；
//   2. worker 的 switch 面與白名單的覆蓋不變量——新增 worker 指令時，
//      必須明確歸類（INPUT / ADMIN / 或掛進 UNROUTED），否則這裡會紅。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

// engine-allowlist.ts 依賴 `wxt/browser`（@wxt-dev/browser 在 import 當下
// 就讀 globalThis.chrome），模式同 tests/unit/engine.test.mjs。
globalThis.chrome = {
  runtime: {
    getURL: (p) => `chrome-extension://test${p.startsWith('/') ? '' : '/'}${p}`,
  },
};

const {
  classifyEngineSender,
  engineCommandAllowed,
  INPUT_ENGINE_COMMANDS,
  ADMIN_ENGINE_COMMANDS,
  OPTIONS_ENGINE_COMMANDS,
  UNROUTED_ENGINE_COMMANDS,
} = await import('../../src/lib/engine-allowlist.ts');

const here = path.dirname(fileURLToPath(import.meta.url));

// --- 1. sender 分類矩陣 ------------------------------------------------

test('classifyEngineSender：擴充頁面各歸其位，content 與未知一律不信任', () => {
  const url = (page) => `chrome-extension://test/${page}`;
  // 簽名吃的是 sender.url 字串（呼叫端已先取出欄位）。
  assert.equal(classifyEngineSender(url('options.html')), 'options');
  assert.equal(classifyEngineSender(url('welcome.html')), 'welcome');
  assert.equal(classifyEngineSender(url('popup.html')), 'extension');
  assert.equal(classifyEngineSender(url('sidepanel.html')), 'sidepanel');
  assert.equal(classifyEngineSender(url('offscreen.html')), 'extension');
  // MV3 service worker：路徑固定 background.js，頁面環境偽造不了這個 sender。
  assert.equal(classifyEngineSender(url('background.js')), 'background');
  // 查詢參數與雜湊不影響 worker 判定。
  assert.equal(classifyEngineSender(`${url('background.js')}?x=1#h`), 'background');
  // 內容腳本的 sender.url 是「頁面」的 URL，不是擴充腳本路徑。
  assert.equal(classifyEngineSender('https://example.com/x.html'), 'content');
  assert.equal(classifyEngineSender('about:blank'), 'content');
  // 擴充路徑上的其他檔案一律 extension（INPUT 限權），不因是腳本檔而升級。
  assert.equal(classifyEngineSender(url('content-scripts/content.js')), 'extension');
  // 沒有 URL、空字串、非字串 → unknown。
  assert.equal(classifyEngineSender(''), 'unknown');
  assert.equal(classifyEngineSender(null), 'unknown');
  assert.equal(classifyEngineSender(42), 'unknown');
  assert.equal(classifyEngineSender(undefined), 'unknown');
});

// --- 2. 指令 × 上下文矩陣 ----------------------------------------------

test('engineCommandAllowed：deny-by-default，unknown 上下文全拒', () => {
  assert.equal(engineCommandAllowed('unknown', 'status'), false);
  assert.equal(engineCommandAllowed('unknown', 'deploy'), false);
  assert.equal(engineCommandAllowed('unknown', '__proto__'), false);
  assert.equal(engineCommandAllowed('unknown', 'constructor'), false);
  assert.equal(engineCommandAllowed(undefined, 'status'), false);
  // 指令缺字串型別也不放行。
  assert.equal(engineCommandAllowed('options', undefined), false);
  assert.equal(engineCommandAllowed('options', { bad: true }), false);
});

test('engineCommandAllowed：content 只有 INPUT，ADMIN 一律拒', () => {
  for (const cmd of INPUT_ENGINE_COMMANDS) {
    assert.equal(engineCommandAllowed('content', cmd), true, `content 應可 ${cmd}`);
  }
  for (const cmd of ADMIN_ENGINE_COMMANDS) {
    assert.equal(engineCommandAllowed('content', cmd), false, `content 不得 ${cmd}`);
  }
  assert.equal(engineCommandAllowed('content', 'installStoredSchema'), false);
});

test('engineCommandAllowed：content／extension 也拿不到讀取／診斷類', () => {
  // configRead 會回傳整份設定檔內容，fsRead 能讀引擎沙盒裡的任何檔案：
  // 這些只屬於 options 管理頁，popup／內容腳本都不該碰到。
  for (const cmd of OPTIONS_ENGINE_COMMANDS) {
    assert.equal(engineCommandAllowed('content', cmd), false, `content 不得 ${cmd}`);
    assert.equal(engineCommandAllowed('extension', cmd), false, `extension 不得 ${cmd}`);
    assert.equal(engineCommandAllowed('welcome', cmd), false, `welcome 不得 ${cmd}`);
    assert.equal(engineCommandAllowed('unknown', cmd), false, `unknown 不得 ${cmd}`);
  }
});

// 回歸：sidepanel 查碼要讀自訂 .cin 的字典（fsRead）；只放這一個唯讀指令。
test('engineCommandAllowed：sidepanel 是 INPUT + fsRead，其他讀取／管理等一律拒', () => {
  for (const cmd of INPUT_ENGINE_COMMANDS) {
    assert.equal(engineCommandAllowed('sidepanel', cmd), true, `sidepanel 應可 ${cmd}`);
  }
  assert.equal(engineCommandAllowed('sidepanel', 'fsRead'), true);
  for (const cmd of OPTIONS_ENGINE_COMMANDS) {
    if (cmd === 'fsRead') continue;
    assert.equal(engineCommandAllowed('sidepanel', cmd), false, `sidepanel 不得 ${cmd}`);
  }
  for (const cmd of ADMIN_ENGINE_COMMANDS) {
    assert.equal(engineCommandAllowed('sidepanel', cmd), false, `sidepanel 不得 ${cmd}`);
  }
});

test('engineCommandAllowed：popup／其他擴充頁同為 extension，僅 INPUT', () => {
  for (const cmd of INPUT_ENGINE_COMMANDS) {
    assert.equal(engineCommandAllowed('extension', cmd), true);
  }
  for (const cmd of ADMIN_ENGINE_COMMANDS) {
    assert.equal(engineCommandAllowed('extension', cmd), false);
  }
});

test('engineCommandAllowed：welcome 額外放行 installStoredSchema 與 deploy（首次安裝流程）', () => {
  for (const cmd of INPUT_ENGINE_COMMANDS) {
    assert.equal(engineCommandAllowed('welcome', cmd), true);
  }
  assert.equal(engineCommandAllowed('welcome', 'installStoredSchema'), true);
  assert.equal(engineCommandAllowed('welcome', 'deploy'), true);
  for (const cmd of ADMIN_ENGINE_COMMANDS) {
    if (cmd === 'installStoredSchema' || cmd === 'deploy') continue;
    assert.equal(engineCommandAllowed('welcome', cmd), false);
  }
});

test('engineCommandAllowed：options 與 background 放行 INPUT∪ADMIN∪OPTIONS', () => {
  const allowed = new Set([
    ...INPUT_ENGINE_COMMANDS,
    ...ADMIN_ENGINE_COMMANDS,
    ...OPTIONS_ENGINE_COMMANDS,
  ]);
  for (const ctx of ['options', 'background']) {
    for (const cmd of allowed) {
      assert.equal(engineCommandAllowed(ctx, cmd), true, `${ctx} 應可 ${cmd}`);
    }
    assert.equal(engineCommandAllowed(ctx, 'nonsense'), false);
  }
});

// --- 3. worker 面覆蓋不變量 ---------------------------------------------

// UNROUTED 由 src/lib/engine-allowlist.ts 導出並在這裡固定內容：engine-host
// 直達（callEngineWorker 的 postMessage）或沒有任何 runtime 呼叫端的指令。
// 曾有過 configRead／fsRead 被誤放這裡、導致「套用」被整條擋掉的回歸
// （e2e hanzi-fast），所以這裡逐項寫死，搬家要同步改。
test('UNROUTED_ENGINE_COMMANDS：內容固定，讀取類不得混入', () => {
  assert.deepEqual(
    [...UNROUTED_ENGINE_COMMANDS].sort(),
    [
      'debugList', 'init', 'installCustomSource', 'logs', 'registerPack',
      'reset', 'seedPrelude', 'seedSources', 'sync',
    ],
  );
  for (const cmd of UNROUTED_ENGINE_COMMANDS) {
    assert.equal(INPUT_ENGINE_COMMANDS.has(cmd), false, `${cmd} 不應在 INPUT`);
    assert.equal(ADMIN_ENGINE_COMMANDS.has(cmd), false, `${cmd} 不應在 ADMIN`);
    assert.equal(OPTIONS_ENGINE_COMMANDS.has(cmd), false, `${cmd} 不應在 OPTIONS`);
  }
});

test('worker switch 面：每個 case 都被白名單或 UNROUTED 明確覆蓋', () => {
  const workerSrc = fs.readFileSync(
    path.resolve(here, '../../src/engine/worker.js'), 'utf8');
  const cases = [...workerSrc.matchAll(/case '([A-Za-z]+)'/g)].map((m) => m[1]);
  assert.ok(cases.length >= 30, `worker case 數異常：${cases.length}`);

  const input = new Set(INPUT_ENGINE_COMMANDS);
  const admin = new Set(ADMIN_ENGINE_COMMANDS);
  const optionsReads = new Set(OPTIONS_ENGINE_COMMANDS);
  const unrouted = new Set(UNROUTED_ENGINE_COMMANDS);

  // 兩清單互斥，installCustomScheme/installStoredSchema 在宿主層攔截，
  // 不會抵達 worker。
  for (const cmd of input) {
    assert.equal(admin.has(cmd), false, `${cmd} 不應同屬 INPUT 與 ADMIN`);
    assert.equal(optionsReads.has(cmd), false, `${cmd} 不應同屬 INPUT 與 OPTIONS`);
    assert.equal(unrouted.has(cmd), false, `${cmd} 不應同屬 INPUT 與 UNROUTED`);
  }
  for (const cmd of admin) {
    assert.equal(optionsReads.has(cmd), false, `${cmd} 不應同屬 ADMIN 與 OPTIONS`);
    assert.equal(unrouted.has(cmd), false, `${cmd} 不應同屬 ADMIN 與 UNROUTED`);
  }
  for (const cmd of optionsReads) {
    assert.equal(unrouted.has(cmd), false, `${cmd} 不應同屬 OPTIONS 與 UNROUTED`);
  }

  for (const cmd of cases) {
    assert.ok(
      input.has(cmd) || admin.has(cmd) || optionsReads.has(cmd) || unrouted.has(cmd),
      `worker 有 case '${cmd}' 但白名單沒有歸類——新增指令請明確分到 INPUT/ADMIN/OPTIONS/UNROUTED`,
    );
  }
});
