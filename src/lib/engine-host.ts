import { browser } from 'wxt/browser';
import { packIdForSchemaId, packSchemas, schemaMeta } from './schema-catalog';
import {
  getCustomSource,
  getInstalled,
  listInstalledMeta,
  removeCustomSource,
  type StoredSchema,
  type StoredSchemaMeta,
} from './schema-store';

/**
 * 一份 Rime worker 的宿主邏輯，兩個平台共用：
 *
 * - Chromium：跑在 offscreen document（`entrypoints/offscreen/main.ts`）。
 * - Firefox：Firefox 沒有 `chrome.offscreen`，改成在 persistent background
 *   page 裡直接持有 worker（`entrypoints/background.ts`）。
 *
 * 兩邊都只透過 `target: 'offscreen'` 的 runtime 訊息對外，呼叫端（popup、
 * options、content script）不需要知道自己跑在哪個平台。
 */

interface EngineMessage {
  id: number;
  cmd: string;
  args?: Record<string, unknown>;
}

interface EngineReply {
  type: 'result' | 'error';
  id: number;
  result?: unknown;
  error?: string;
}

export type EngineResponder = (response: {
  ok: boolean;
  result?: unknown;
  error?: string;
}) => void;

/**
 * A hung worker must not leave a page waiting forever. Ordinary commands answer
 * quickly; `deploy` and the install commands copy whole dictionaries into the
 * MEMFS, so they keep a much larger budget.
 */
const WORKER_TIMEOUT_MS = 20_000;
// 霧凇拼音 zip（71 個檔、約 50 MB 來源）在 Chrome 部署要 175 秒上下，180 秒
// 會常常差一點就逾時。給慢指令 10 分鐘，大方案才不會被誤判為當掉。
const WORKER_SLOW_TIMEOUT_MS = 600_000;
const WORKER_SLOW_COMMANDS = new Set([
  'deploy',
  'installPack',
  'installCustomSource',
  // 寫回方案 YAML：worker 端會先 syncfs 再 set_ime，與部署同一個量級，
  // 不能套 20 秒的短逾時（否則會重建 worker 打斷正在進行的部署）。
  'applySchemaConfig',
  'userDataImport',
  'userDataExport',
  // 整份 /rime 檔案包可能包含數十 MB 的 base64；和 userData* 一樣不能套 20 秒。
  'exportAllFiles',
  'importAllFiles',
]);

let worker: Worker | null = null;
let sequence = 0;
const pending = new Map<number, EngineResponder>();
/** Slow (dictionary-copying) commands still in flight; see the timeout handler. */
let slowInFlight = 0;
/** Bumped whenever the worker is thrown away, so stale continuations can tell. */
let workerGeneration = 0;

/** Packs whose dictionaries are currently written into the live worker MEMFS. */
const loadedPacks = new Set<string>();
/** In-flight lazy loads, so two tabs selecting the same schema share one load. */
const loadingPacks = new Map<string, Promise<void>>();
/** The boot-time register/install pass; only valid while `worker` is alive. */
let ready: Promise<void> | null = null;

/** Reject every outstanding request; a dead worker can never answer them. */
function failPending(error: string): void {
  const responders = [...pending.values()];
  pending.clear();
  for (const respond of responders) respond({ ok: false, error });
}

/**
 * Forget everything that described the current worker.
 *
 * The dictionaries live in the worker's MEMFS, so a replacement worker starts
 * empty. Keeping `loadedPacks` would make `ensurePackLoaded` /
 * `ensureAllInstalledPacks` believe the dictionaries are still there and skip
 * re-installing them (every non-builtin setIME then fails with
 * `schema data not loaded`). Keeping `ready` would reuse the boot pass that
 * registered the old worker. Both must go with the worker.
 */
function resetWorkerState(): void {
  try {
    worker?.terminate();
  } catch {
    // terminate() can throw if the worker already died; nothing left to do.
  }
  worker = null;
  workerGeneration += 1;
  loadedPacks.clear();
  loadingPacks.clear();
  ready = null;
}

function ensureWorker(): Worker {
  if (worker) return worker;
  let created: Worker;
  try {
    created = new Worker(new URL('engine/worker.js', browser.runtime.getURL('/')));
  } catch (error) {
    // 無法建立 worker 時，把真正的原因留在錯誤字串裡，
    // 診斷頁才不會只看到 timeout。
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`無法建立 Rime worker（typeof Worker=${typeof Worker}）：${reason}`);
  }
  created.onmessage = (event: MessageEvent<EngineReply>) => {
    const message = event.data;
    if (!message || (message.type !== 'result' && message.type !== 'error')) return;
    const respond = pending.get(message.id);
    if (!respond) return;
    pending.delete(message.id);
    if (message.type === 'error') {
      respond({ ok: false, error: message.error || 'Rime worker error' });
    } else {
      respond({ ok: true, result: message.result });
    }
  };
  created.onerror = (event) => {
    console.error('[rime] worker error', event.message);
    // A worker error is not a recoverable command failure: this worker (and its
    // MEMFS) is gone. Drop it *and* the bookkeeping tied to it, so the next
    // request builds a fresh worker and installs the packs from IndexedDB again.
    if (worker === created) {
      resetWorkerState();
    } else {
      // A worker we already replaced: only clean up the corpse.
      try {
        created.terminate();
      } catch {
        // terminate() can throw if the worker already died; nothing left to do.
      }
    }
    // Nothing will answer in-flight requests any more.
    failPending(event.message || 'Rime worker crashed');
  };
  worker = created;
  return created;
}

export function callEngineWorker(
  cmd: string,
  args: Record<string, unknown> = {},
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const slow = WORKER_SLOW_COMMANDS.has(cmd);
    const timeoutMs = slow ? WORKER_SLOW_TIMEOUT_MS : WORKER_TIMEOUT_MS;
    if (slow) slowInFlight += 1;
    let settled = false;
    const settle = (): void => {
      if (settled) return;
      settled = true;
      if (slow) slowInFlight = Math.max(0, slowInFlight - 1);
    };
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      settle();
      const message = `Rime worker timeout（${cmd} 超過 ${Math.round(timeoutMs / 1000)} 秒）`;
      // A short command that never answers means the worker itself is stuck and
      // every later command would wait in the same dead queue. Rebuild it — but
      // never while a dictionary copy is in flight, or a slow (yet healthy)
      // deploy would be killed by an unrelated 20 s timeout. Plain timeouts
      // still just reject, as before.
      if (!slow && slowInFlight === 0) {
        resetWorkerState();
        failPending(`${message}，worker 已重建`);
      }
      reject(new Error(message));
    }, timeoutMs);
    pending.set(id, (response) => {
      settle();
      clearTimeout(timer);
      if (response.ok) resolve(response.result);
      else reject(new Error(response.error || 'Rime worker error'));
    });
    try {
      ensureWorker().postMessage({ id, cmd, args } satisfies EngineMessage);
    } catch (error) {
      settle();
      clearTimeout(timer);
      pending.delete(id);
      reject(error);
    }
  });
}

/**
 * 把 IndexedDB 裡的方案檔重新安裝到 worker 的 MEMFS。二進位檔不放在 IDBFS
 * （使用者資料可以單獨重設），所以這裡是瀏覽器儲存與 librime 之間的交接點。
 *
 * 啟動時只登記 pack 的 metadata（見 `registerInstalledMeta`）；字典只在真的
 * 切到該方案、讀取 schema YAML 或部署時才從 IndexedDB 取出。
 */
function packSchemaEntries(stored: StoredSchema): { id: string; name: string }[] {
  return stored.schemaIds.map((id) => ({ id, name: schemaMeta(id)?.label ?? id }));
}

export async function installStored(stored: StoredSchema): Promise<void> {
  const generation = workerGeneration;
  const files = stored.files.map((file) => ({ name: file.name, data: file.data }));
  await callEngineWorker('installPack', {
    packId: stored.id,
    files,
    schemas: packSchemaEntries(stored),
  });
  // If the worker was rebuilt while this install was running, the files landed
  // in the dead worker's MEMFS; remembering the pack would make the next
  // ensurePackLoaded skip the re-install on the fresh worker.
  if (generation === workerGeneration) loadedPacks.add(stored.id);
}

/** Register names/file lists only — no `data`, so nothing large crosses postMessage. */
async function registerInstalledMeta(): Promise<StoredSchemaMeta[]> {
  let metas: StoredSchemaMeta[] = [];
  try {
    metas = await listInstalledMeta();
  } catch (error) {
    console.warn('[rime] schema index unreadable', error);
    return [];
  }
  for (const entry of metas) {
    const schemas = packSchemas(entry.id).map((meta) => ({ id: meta.id, name: meta.label }));
    if (schemas.length === 0) continue;
    try {
      await callEngineWorker('registerPack', {
        packId: entry.id,
        schemas,
        files: entry.fileNames,
      });
    } catch (error) {
      console.warn(`[rime] could not register pack ${entry.id}`, error);
    }
  }
  return metas;
}

async function ensurePackLoaded(
  packId: string,
  metas: StoredSchemaMeta[] | undefined,
): Promise<void> {
  if (loadedPacks.has(packId)) return;
  const inflight = loadingPacks.get(packId);
  if (inflight) {
    await inflight;
    return;
  }
  const task = (async () => {
    const entry = metas?.find((item) => item.id === packId);
    const stored = await getInstalled(packId);
    if (!stored) throw new Error(`方案資料尚未安裝：${entry?.name ?? packId}`);
    await installStored(stored);
  })();
  loadingPacks.set(packId, task);
  try {
    await task;
  } finally {
    // A rebuild clears `loadingPacks`; only drop the entry when it is still this
    // task, or a load started after the rebuild would lose its slot and be
    // started twice.
    if (loadingPacks.get(packId) === task) loadingPacks.delete(packId);
  }
}

async function ensureSchemaReady(
  schemaId: string,
  metas?: StoredSchemaMeta[],
  seen = new Set<string>(),
): Promise<void> {
  if (!schemaId || seen.has(schemaId)) return;
  seen.add(schemaId);
  const meta = schemaMeta(schemaId);
  if (!meta || meta.builtin) return;
  await ensurePackLoaded(meta.packId, metas);
  // Reverse-lookup dictionaries (e.g. wubi86 → pinyin_simp) live in other
  // packs; librime loads them by schema name when the session starts.
  // Note: `meta.dependencies` holds *schema* ids, while packs are stored under
  // pack ids (`pinyin_simp` → `pinyin-simp`), so map before loading.
  for (const dependency of meta.dependencies) {
    if (seen.has(dependency)) continue;
    seen.add(dependency);
    const dependencyMeta = schemaMeta(dependency);
    // Builtin dependencies ship with the extension; there is no IndexedDB record.
    if (dependencyMeta?.builtin) continue;
    const packId = packIdForSchemaId(dependency);
    await ensurePackLoaded(packId, metas);
    for (const nested of packSchemas(packId)) {
      for (const nestedId of nested.dependencies) {
        if (seen.has(nestedId)) continue;
        await ensureSchemaReady(nestedId, metas, seen);
      }
    }
  }
}

/** Deploy re-reads every schema's files, so all installed packs must be present. */
async function ensureAllInstalledPacks(): Promise<void> {
  const metas = await listInstalledMeta().catch(() => []);
  for (const entry of metas) {
    if (loadedPacks.has(entry.id)) continue;
    const stored = await getInstalled(entry.id);
    if (!stored) continue;
    await installStored(stored);
  }
}

async function prepareInstalledSchemas(): Promise<void> {
  await registerInstalledMeta();
  // 不要在這裡讀 getSettings()：Chromium 的 offscreen document 只獲准使用
  // runtime API，browser.storage 會是 undefined（會噴 settings unreadable）。
  // 目前方案的字典由呼叫端 setIME 帶來的 schema，交給 ensureSchemaReady 載入。
}

// 訊息會等這個 promise，讓頁面可以在宿主剛啟動時就立刻切換方案。
// 它綁在建立它的那個 worker 上；resetWorkerState() 會清掉，讓下一個請求重跑。
function engineReady(): Promise<void> {
  ready ??= prepareInstalledSchemas().catch((error) => {
    console.warn('[rime] schema preparation failed', error);
  });
  return ready;
}

/**
 * 唯讀的 worker 狀態快照，只給單元測試用：MEMFS 在 worker 裡看不到，這是唯一
 * 能驗證「worker 重建後 loadedPacks／ready 真的被清掉」的方式。
 */
export function engineStateForTest(): {
  hasWorker: boolean;
  ready: boolean;
  loadedPacks: string[];
  loadingPacks: string[];
} {
  return {
    hasWorker: worker !== null,
    ready: ready !== null,
    loadedPacks: [...loadedPacks],
    loadingPacks: [...loadingPacks.keys()],
  };
}

/** 只給單元測試用：把宿主拉回「剛啟動、還沒有 worker」的狀態。 */
export function resetEngineStateForTest(): void {
  resetWorkerState();
  failPending('Rime worker reset for test');
}

/**
 * 處理 `target: 'offscreen'` 的引擎請求。回傳 true 表示已接手（非同步回覆）。
 */
export function handleEngineRequest(message: unknown, respond: EngineResponder): boolean {
  const request = message as Partial<EngineMessage> & { target?: string };
  if (!request || request.target !== 'offscreen' || typeof request.cmd !== 'string') {
    return false;
  }
  void engineReady()
    .then(async () => {
      const args = (request.args ?? {}) as Record<string, unknown>;
      if (request.cmd === 'installCustomScheme') {
        const id = String(args.id || '');
        const source = await getCustomSource(id);
        if (!source) throw new Error(`找不到自訂方案資料：${id}`);
        try {
          return await callEngineWorker('installCustomSource', {
            groups: [{ files: source.files, schemas: source.schemas }],
          });
        } finally {
          await removeCustomSource(id).catch(() => undefined);
        }
      }
      if (request.cmd === 'installStoredSchema') {
        const id = String(args.id || '');
        const schema = await getInstalled(id);
        if (!schema) throw new Error(`找不到方案資料：${id}`);
        return installStored(schema);
      }
      if (request.cmd === 'setIME') {
        await ensureSchemaReady(String(args.schema || ''));
      } else if (request.cmd === 'schemaYaml') {
        await ensureSchemaReady(String(args.schemaId || ''));
      } else if (request.cmd === 'applySchemaConfig') {
        await ensureSchemaReady(String(args.schemaId || ''));
      } else if (request.cmd === 'deploy') {
        await ensureAllInstalledPacks();
      } else if (request.cmd === 'uninstallSchema') {
        const id = String(args.id || '');
        try {
          return await callEngineWorker('uninstallSchema', args);
        } finally {
          const meta = schemaMeta(id);
          if (meta) loadedPacks.delete(meta.packId);
          loadedPacks.delete(id);
        }
      }
      return callEngineWorker(request.cmd as string, args);
    })
    .then((result) => respond({ ok: true, result }))
    .catch((error) => respond({ ok: false, error: String(error) }));
  return true;
}
