/**
 * 引擎層的回歸測試：
 *
 * 1. 依賴清單記的是 schema id（`pinyin_simp`），IndexedDB／worker 的鍵卻是
 *    pack id（`pinyin-simp`）；搞混會讓五筆、注音、粵拼的 setIME 直接失敗。
 * 2. 只有連線還沒就緒的錯誤值得重試；`ok: false` 的引擎回覆再重試只會讓
 *    每個按鍵多等好幾秒。
 * 3. worker 崩潰（`onerror`）之後，`loadedPacks`／`ready` 必須跟著清掉：新
 *    worker 的 MEMFS 是空的，留著舊紀錄會讓 setIME 跳過重裝，worker 端只會
 *    回 `schema data not loaded`。
 *
 * `engine-host.ts` 用 Vite 的無副檔名 import 與 `wxt/browser`，所以在 node 下
 * 要先註冊 resolve hook、塞一個最小 `chrome`（`@wxt-dev/browser` 在第一次
 * import 時就抓 `globalThis.chrome`），再動態 import。worker 與 IndexedDB 都
 * 用假的取代：這裡要驗的是宿主的狀態機，不是 librime。
 *
 * 需要 Node >= 22.15（`module.registerHooks`）。
 *
 * 執行：node --experimental-strip-types --test tests/unit/engine.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

/**
 * engine-host 只從 schema-store 拿「已安裝方案的紀錄」；測試不需要真的
 * IndexedDB，換成讀 `globalThis.__engineTestStore` 的假模組。
 */
const SCHEMA_STORE_STUB =
  'data:text/javascript,' +
  encodeURIComponent(`
const state = () => globalThis.__engineTestStore;
export async function getInstalled(id) {
  return state().installed.get(id);
}
export async function listInstalledMeta() {
  // 開機流程一定要走到這裡，測試用它來數 engineReady() 有沒有重跑。
  state().metaReads += 1;
  return [];
}
export async function getCustomSource() {
  return undefined;
}
export async function removeCustomSource() {}
`);

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === './schema-store') {
      return { url: SCHEMA_STORE_STUB, shortCircuit: true, format: 'module' };
    }
    // `./schema-catalog` 這種 Vite 風格的 import 在 node 下要補上 .ts。
    if (/^\.{1,2}\//.test(specifier) && !/\.[cm]?[jt]s$/.test(specifier)) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // 不是 TypeScript 檔就照原本的方式解析。
      }
    }
    return nextResolve(specifier, context);
  },
});

globalThis.chrome = {
  runtime: {
    getURL: (path) => `http://test${path.startsWith('/') ? '' : '/'}${path}`,
    // callEngine 的重試語義測試會替換 globalThis.__engineTestSendMessage。
    sendMessage: (message) => (globalThis.__engineTestSendMessage ?? (() => Promise.resolve(undefined)))(message),
  },
};

const PACK = {
  id: 'stroke',
  name: '五筆畫',
  version: '1',
  files: [{ name: 'stroke.dict.yaml', data: new Uint8Array([1, 2, 3]).buffer }],
  installedAt: 1,
  schemaIds: ['stroke'],
};

globalThis.__engineTestStore = {
  installed: new Map([[PACK.id, PACK]]),
  metaReads: 0,
};

class FakeWorker {
  static instances = [];
  /** 關掉才能模擬「指令還在等回覆時 worker 就崩潰」。 */
  static autoReply = true;

  constructor(url) {
    this.url = String(url);
    this.messages = [];
    this.terminated = false;
    this.onmessage = null;
    this.onerror = null;
    FakeWorker.instances.push(this);
  }

  postMessage(message) {
    this.messages.push(message);
    // 宿主在 postMessage 之前就登記好 responder，所以可以同步回覆。
    if (FakeWorker.autoReply) {
      this.onmessage?.({ data: { type: 'result', id: message.id, result: {} } });
    }
  }

  terminate() {
    this.terminated = true;
  }

  /** 觸發真的 worker 腳本失敗時會收到的 error 事件。 */
  crash(message = 'boom') {
    this.onerror?.({ message });
  }
}

globalThis.Worker = FakeWorker;

const { callEngine, isTransientEngineError } = await import('../../src/lib/engine-client.ts');
const {
  PACK_BY_ID,
  SCHEMA_CATALOG,
  packIdForSchemaId,
  schemaMeta,
} = await import('../../src/lib/schema-catalog.ts');
const host = await import('../../src/lib/engine-host.ts');

/** 把宿主拉回「沒有 worker」的乾淨狀態，順便讓開機流程的錯誤不吵測試輸出。 */
function freshHost(t) {
  const original = { error: console.error, warn: console.warn };
  console.error = () => {};
  console.warn = () => {};
  t.after(() => {
    console.error = original.error;
    console.warn = original.warn;
  });
  host.resetEngineStateForTest();
  FakeWorker.instances.length = 0;
  FakeWorker.autoReply = true;
}

/** 走真正的宿主入口（`target: 'offscreen'`），回傳 `respond` 的結果。 */
function request(cmd, args = {}) {
  return new Promise((resolve) => {
    const accepted = host.handleEngineRequest({ target: 'offscreen', cmd, args }, resolve);
    assert.equal(accepted, true);
  });
}

function lastWorker() {
  return FakeWorker.instances.at(-1);
}

/** mock timers 只攔 setTimeout；用真的 setImmediate 排乾 microtask。 */
function settleMicrotasks() {
  return new Promise((resolve) => setImmediate(resolve));
}

/**
 * 推進 mock clock，但每秒之間排乾 microtask：重試迴圈的「逾時 → catch →
 * delay → 下一輪」鏈要靠 microtask 才會排上下一個計時器，一次 tick 到底
 * 會讓它停在第一個逾時。
 */
async function driveMockClock(t, ms) {
  for (let remaining = ms; remaining > 0; remaining -= 1_000) {
    t.mock.timers.tick(Math.min(1_000, remaining));
    await settleMicrotasks();
  }
}

/** 宿主的第一次請求會先等 `engineReady()`，worker 是幾個 microtask 之後才建的。 */
async function waitForWorker() {
  for (let attempt = 0; attempt < 10 && FakeWorker.instances.length === 0; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return lastWorker();
}

test('依賴用的 schema id 會換成實際儲存的 pack id', () => {
  assert.equal(packIdForSchemaId('pinyin_simp'), 'pinyin-simp');
  assert.equal(packIdForSchemaId('terra_pinyin'), 'terra-pinyin');
  assert.equal(packIdForSchemaId('cangjie5'), 'cangjie');
  assert.equal(packIdForSchemaId('wubi86'), 'wubi');
  assert.equal(packIdForSchemaId('luna_pinyin'), 'luna-pinyin');
});

test('未知 id 或已是 pack id 的字串原樣回傳', () => {
  assert.equal(packIdForSchemaId('my_custom_schema'), 'my_custom_schema');
  // 已經是 pack id 的字串不是 catalog 裡的 schema，原樣通過。
  assert.equal(packIdForSchemaId('pinyin-simp'), 'pinyin-simp');
  assert.equal(packIdForSchemaId(''), '');
});

test('catalog 裡的每個依賴都能對應到已定義的 pack', () => {
  for (const schema of SCHEMA_CATALOG) {
    for (const dependency of schema.dependencies) {
      const meta = schemaMeta(dependency);
      assert.ok(meta, `${schema.id} 依賴未知方案 ${dependency}`);
      assert.ok(PACK_BY_ID.has(meta.packId), `${schema.id} → ${dependency} → ${meta.packId}`);
    }
  }
});

test('引擎回覆的 deterministic 錯誤不重試', () => {
  assert.equal(isTransientEngineError(new Error('方案資料尚未安裝：pinyin_simp')), false);
  assert.equal(isTransientEngineError(new Error('deploy failed')), false);
  assert.equal(isTransientEngineError(new Error('YAML 解析失敗：luna_pinyin.schema.yaml')), false);
  assert.equal(isTransientEngineError(new Error('引擎錯誤')), false);
  // 慢指令（deploy／安裝）用盡自己的寬限時間就別再重試，否則又要等幾分鐘。
  assert.equal(isTransientEngineError(new Error('引擎指令逾時（deploy 超過 240 秒）')), false);
  assert.equal(isTransientEngineError(undefined), false);
  assert.equal(isTransientEngineError(null), false);
  assert.equal(isTransientEngineError(''), false);
});

test('offscreen／message channel 還沒就緒的錯誤會重試', () => {
  assert.equal(isTransientEngineError(new Error('引擎沒有回應')), true);
  assert.equal(isTransientEngineError(new Error('Receiving end does not exist')), true);
  assert.equal(
    isTransientEngineError(new Error('Could not establish connection. Receiving end does not exist.')),
    true,
  );
  assert.equal(
    isTransientEngineError(new Error('The message port closed before a response was received.')),
    true,
  );
  assert.equal(isTransientEngineError(new Error('network timeout')), true);
  assert.equal(isTransientEngineError('引擎沒有回應'), true);
  // callEngine 自己產生的單次呼叫 timeout 也該被視為 transient。
  assert.equal(isTransientEngineError(new Error('引擎沒有回應（status 超過 9 秒）')), true);
});

test('worker 崩潰會清掉 loadedPacks，重建後 setIME 會重新安裝字典', async (t) => {
  freshHost(t);
  const first = await request('setIME', { schema: 'stroke' });
  assert.equal(first.ok, true, String(first.error));
  const crashed = lastWorker();
  assert.deepEqual(
    crashed.messages.map((message) => message.cmd),
    ['installPack', 'setIME'],
    '第一次 setIME 應該先把字典送進 worker',
  );
  assert.deepEqual(host.engineStateForTest().loadedPacks, ['stroke']);

  crashed.crash('boom');

  assert.equal(crashed.terminated, true);
  const state = host.engineStateForTest();
  assert.equal(state.hasWorker, false, '崩潰的 worker 不可以留在 module state 裡');
  assert.deepEqual(state.loadedPacks, [], '新 worker 的 MEMFS 是空的，紀錄必須清掉');
  assert.deepEqual(state.loadingPacks, [], '重建後不可以留下已 reject 的 in-flight 載入');
  assert.equal(state.ready, false, 'ready 必須清掉，下一次請求才會重新 register／install');

  const second = await request('setIME', { schema: 'stroke' });
  assert.equal(second.ok, true, String(second.error));
  const rebuilt = lastWorker();
  assert.notEqual(rebuilt, crashed);
  assert.deepEqual(
    rebuilt.messages.map((message) => message.cmd),
    ['installPack', 'setIME'],
    '崩潰後 setIME 必須重新送字典，不能只發 setIME 讓 worker 回 schema data not loaded',
  );
  assert.deepEqual(
    rebuilt.messages[0].args.files.map((file) => file.name),
    ['stroke.dict.yaml'],
  );
});

test('字典還在傳送時崩潰：載入被拒絕、重建後 setIME 可以重試成功', async (t) => {
  freshHost(t);
  FakeWorker.autoReply = false;
  const interrupted = request('setIME', { schema: 'stroke' });
  const crashed = await waitForWorker();
  assert.equal(crashed.messages.at(-1).cmd, 'installPack', '字典還在傳送中');

  crashed.crash('boom');

  const response = await interrupted;
  assert.equal(response.ok, false);
  assert.match(String(response.error), /boom/);
  const state = host.engineStateForTest();
  assert.equal(state.hasWorker, false);
  assert.deepEqual(state.loadingPacks, [], '失敗的 in-flight 載入不可以留在 loadingPacks');

  FakeWorker.autoReply = true;
  const retried = await request('setIME', { schema: 'stroke' });
  assert.equal(retried.ok, true, String(retried.error));
  assert.deepEqual(
    lastWorker().messages.map((message) => message.cmd),
    ['installPack', 'setIME'],
    '重建後 setIME 要重裝字典，而不是沿用失敗的進度',
  );
});

test('worker 崩潰會拒絕所有等待中的指令', async (t) => {
  freshHost(t);
  FakeWorker.autoReply = false;
  const waiting = request('status');
  const worker = await waitForWorker();
  assert.equal(worker.messages.at(-1).cmd, 'status');

  worker.crash('boom');

  const response = await waiting;
  assert.equal(response.ok, false);
  assert.match(String(response.error), /boom/);
  assert.equal(host.engineStateForTest().hasWorker, false);
});

test('崩潰會把 ready 設回 null，下一個請求重跑開機流程', async (t) => {
  freshHost(t);
  globalThis.__engineTestStore.metaReads = 0;

  const before = await request('ping');
  assert.equal(before.ok, true, String(before.error));
  assert.equal(host.engineStateForTest().ready, true);
  const readsAfterBoot = globalThis.__engineTestStore.metaReads;
  assert.ok(readsAfterBoot >= 1);

  lastWorker().crash('boom');
  assert.equal(host.engineStateForTest().ready, false);

  const after = await request('ping');
  assert.equal(after.ok, true, String(after.error));
  assert.equal(host.engineStateForTest().ready, true);
  assert.equal(
    globalThis.__engineTestStore.metaReads,
    readsAfterBoot + 1,
    'ready 被清掉之後，下一個請求要重新跑 register／install 的準備流程',
  );
});

test('短指令 timeout 會重建 worker，慢指令進行中則不誤殺', async (t) => {
  freshHost(t);
  FakeWorker.autoReply = false;
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // 慢指令（deploy）還在複製字典時，20 秒的短指令逾時不可以把 worker 殺掉。
  const slow = host.callEngineWorker('deploy').catch(() => 'slow-timeout');
  const shortDuringSlow = host.callEngineWorker('status').catch((error) => error);
  t.mock.timers.tick(20_000);
  assert.match(String(await shortDuringSlow), /timeout/);
  assert.equal(host.engineStateForTest().hasWorker, true, 'deploy 還在做，不可以殺 worker');

  // 慢指令自己逾時（600 秒，大方案部署的餘裕）也只是拒絕，不重建。
  t.mock.timers.tick(580_000);
  assert.equal(await slow, 'slow-timeout');
  assert.equal(host.engineStateForTest().hasWorker, true);

  // 沒有慢指令在跑時，短指令卡住 20 秒代表 worker 真的掛了 → 重建。
  const stuck = host.callEngineWorker('status').catch((error) => error);
  t.mock.timers.tick(20_000);
  assert.match(String(await stuck), /timeout/);
  assert.equal(host.engineStateForTest().hasWorker, false);
  assert.equal(lastWorker().terminated, true);
});

test('非冪等指令（process）逾時不重送', async (t) => {
  const sent = [];
  globalThis.__engineTestSendMessage = (message) => {
    sent.push(message);
    // 已送達但宿主永遠不回：呼叫端的 withTimeout 會先贏。
    return new Promise(() => {});
  };
  t.after(() => {
    globalThis.__engineTestSendMessage = undefined;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });

  // 先掛好 handler，否則 mock clock 一推進，未處理的 rejection 會炸掉測試。
  const outcome = callEngine('process', { keys: 'a' }).catch((thrown) => thrown);
  // callEngine 要過一個 microtask 才會建立 withTimeout 的計時器，先讓一拍。
  await settleMicrotasks();
  await driveMockClock(t, 9_000); // 第一次逾時
  await driveMockClock(t, 60_000); // 若被誤判成 transient，這裡就會重送
  const error = await outcome;
  assert.equal(sent.length, 1, '指令可能已經生效，逾時絕不可以重送');
  assert.equal(sent[0].cmd, 'process');
  assert.match(String(error), /引擎沒有回應/);
});

test('非冪等指令訊息沒送達時仍然重試', async (t) => {
  const sent = [];
  globalThis.__engineTestSendMessage = (message) => {
    sent.push(message);
    return Promise.reject(new Error('Could not establish connection. Receiving end does not exist.'));
  };
  t.after(() => {
    globalThis.__engineTestSendMessage = undefined;
  });

  const error = await callEngine('selectCandidate', { index: 2 }).catch((thrown) => thrown);
  assert.equal(sent.length, 4, '訊息根本沒送達，重試是安全的');
  assert.match(String(error), /Receiving end does not exist/);
});

test('冪等指令（status）逾時照舊重試', async (t) => {
  const sent = [];
  globalThis.__engineTestSendMessage = (message) => {
    sent.push(message);
    return new Promise(() => {});
  };
  t.after(() => {
    globalThis.__engineTestSendMessage = undefined;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const outcome = callEngine('status').catch((thrown) => thrown);
  await settleMicrotasks();
  // 4 次嘗試 + 重試之間的 delay(160/320/480)，全部推完。
  await driveMockClock(t, 40_000);
  const error = await outcome;
  assert.equal(sent.length, 4, 'status 的逾時維持本來的重試行為');
  assert.match(String(error), /引擎沒有回應（status/);
});

test('applySchemaConfig 是慢指令，20 秒逾時不重建 worker', async (t) => {
  freshHost(t);
  FakeWorker.autoReply = false;
  t.mock.timers.enable({ apis: ['setTimeout'] });

  const outcome = host.callEngineWorker('applySchemaConfig').catch((thrown) => thrown);
  assert.equal(lastWorker().messages.at(-1).cmd, 'applySchemaConfig');
  await settleMicrotasks();
  await driveMockClock(t, 20_000);
  assert.equal(
    host.engineStateForTest().hasWorker,
    true,
    'applySchemaConfig 會 syncfs＋set_ime，不可以套 20 秒短逾時',
  );
  await driveMockClock(t, 580_000);
  assert.match(String(await outcome), /timeout/);
  assert.equal(host.engineStateForTest().hasWorker, true, '慢指令逾時只拒絕，不重建 worker');
});

test('offscreen 開機不讀 browser.storage（Chrome 只提供 runtime API）', async (t) => {
  freshHost(t);
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.map(String).join(' '));
  try {
    const response = await request('status');
    assert.equal(response.ok, true, String(response.error));
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(
    warnings.some((text) => text.includes('settings unreadable')),
    false,
    'offscreen 沒有 browser.storage，開機流程不應嘗試讀設定',
  );
});
