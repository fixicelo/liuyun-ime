/**
 * 在 Node.js 直接跑 librime WASM 的引擎 harness（不開 Chrome）。
 *
 * 把 `public/engine/worker.js` 當 classic Web Worker 載入本 process 的 global，
 * 補上 worker / Emscripten 需要的宿主環境，再用 worker 自己的 `{id,cmd,args}`
 * 訊息介面驅動。所有檔案都在 MEMFS；harness 不寫 repo、不寫暫存檔、不快取。
 *
 * 用法：
 *   const engine = await createEngine();          // boot（載入 wasm、init）
 *   await engine.writeConfig('luna_pinyin.custom.yaml', yaml);
 *   await engine.deploy();
 *   const candidates = await engine.type('zong'); // string[]
 *   engine.readFile('/rime/build/luna_pinyin.schema.yaml').length; // 預設 utf8；傳 null 拿 bytes
 *   engine.dispose();
 *
 * 一個 process 只能建立一個引擎：worker.js / rime.js 的 top-level 宣告會留在
 * global lexical scope，重複 eval 會撞名。node --test 每個檔案各自一個 process。
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const engineDir = path.join(repoRoot, 'public/engine');
const workerFile = path.join(engineDir, 'worker.js');
const rimeFile = path.join(engineDir, 'rime.js');
const workerUrl = pathToFileURL(workerFile);

const REQUIRED_ASSETS = [
  'worker.js',
  'rime.js',
  'rime.wasm',
  'rime.data',
  'schema-manifest.json',
  'prelude/default.yaml',
  'prelude/pinyin.yaml',
  'prelude/essay.txt',
  'ime/luna-pinyin/luna_pinyin.schema.yaml',
];

function assertAssets() {
  const missing = REQUIRED_ASSETS.filter((rel) => !fs.existsSync(path.join(engineDir, rel)));
  if (missing.length > 0) {
    throw new Error(
      `librime 引擎資產缺少 ${missing.join(', ')}（${engineDir}）。\n`
      + '先跑 `node scripts/prepare-engine.mjs --if-missing`（或 `pnpm test:engine`）下載。',
    );
  }
}

/** 把 worker 看到的 URL 映射到 public/engine 下的實體檔案。 */
function resolveEngineFile(rawUrl) {
  const url = new URL(String(rawUrl), workerUrl);
  if (url.protocol === 'file:') return fileURLToPath(url);
  if (url.protocol === 'http:' || url.protocol === 'https:') {
    const pathname = decodeURIComponent(url.pathname);
    const marker = '/engine/';
    const index = pathname.indexOf(marker);
    return path.join(engineDir, index >= 0 ? pathname.slice(index + marker.length) : pathname.slice(1));
  }
  throw new TypeError(`[engine] unsupported URL: ${rawUrl}`);
}

const MIME = {
  '.json': 'application/json',
  '.wasm': 'application/wasm',
  '.yaml': 'text/yaml; charset=utf-8',
  '.bin': 'application/octet-stream',
  '.txt': 'text/plain; charset=utf-8',
  '.lua': 'text/plain; charset=utf-8',
};

function installGlobals() {
  globalThis.self = globalThis;
  // worker.js 用 self.location.href 算 BASE，所以讓它看到真正的 file:// 路徑。
  self.location = { href: workerUrl.href, pathname: workerUrl.pathname };
  // rime.js 的 Node 分支用 __dirname / require('fs'|'path'|'child_process')。
  globalThis.__dirname = engineDir;
  globalThis.require = createRequire(import.meta.url);

  // worker 用 fetch 讀 manifest / prelude / source / ime 資產。
  globalThis.fetch = async (input) => {
    const raw = typeof input === 'string' ? input : input && input.url ? input.url : String(input);
    const file = resolveEngineFile(raw);
    let body;
    try {
      body = await fs.promises.readFile(file);
    } catch (error) {
      if (error && error.code === 'ENOENT') return new Response('not found', { status: 404 });
      throw error;
    }
    return new Response(body, {
      status: 200,
      headers: { 'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream' },
    });
  };

  // worker.js 的 importScripts(BASE + 'rime.js')。
  // 載入 rime.js 期間暫時移除 importScripts，讓 Emscripten 走 Node 分支
  // （readAsync 直接用 fs 讀 rime.wasm，而不是 XHR）。
  globalThis.importScripts = (url) => {
    const file = resolveEngineFile(url);
    const source = fs.readFileSync(file, 'utf8');
    if (file === rimeFile) {
      // Node 分支會用 require('fs').readFile('file://...') 找 rime.data；
      // 直接提供 getPreloadedPackage，從本機讀入 1.1 MB 的 data package。
      globalThis.Module.getPreloadedPackage = (name) => {
        const buffer = fs.readFileSync(resolveEngineFile(name));
        return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
      };
    }
    const saved = globalThis.importScripts;
    delete globalThis.importScripts;
    try {
      vm.runInThisContext(source, { filename: file });
    } finally {
      globalThis.importScripts = saved;
    }
    if (file === rimeFile) patchFilesystem();
  };
}

/** Node 沒有 indexedDB：把 worker 的 IDBFS mount 換成 MEMFS，syncfs 直接成功。 */
function patchFilesystem() {
  const FS = globalThis.Module && globalThis.Module.FS;
  const IDBFS = globalThis.IDBFS;
  const MEMFS = globalThis.MEMFS;
  if (!FS || !IDBFS || !MEMFS) throw new Error('[engine] rime.js 沒有暴露 FS/IDBFS/MEMFS');
  if (FS.__nodeEnginePatched) return;
  Object.defineProperty(FS, '__nodeEnginePatched', { value: true });
  const originalMount = FS.mount.bind(FS);
  FS.mount = (filesystem, mountOpts, mountpoint) => (
    originalMount(filesystem === IDBFS ? MEMFS : filesystem, mountOpts, mountpoint)
  );
  FS.syncfs = (populate, callback) => {
    queueMicrotask(() => (typeof callback === 'function' ? callback(null) : undefined));
  };
}

function loadWorker() {
  vm.runInThisContext(fs.readFileSync(workerFile, 'utf8'), { filename: workerFile });
  if (typeof globalThis.onmessage !== 'function') throw new Error('[engine] worker.js 沒有設定 self.onmessage');
}

let shared = null;

class Engine {
  constructor() {
    this.timeout = 300000;
    this.defaultSchema = 'luna_pinyin';
    this.schema = '';
    this.lastResult = null;
    this.disposed = false;
    this.nextRequestId = 1;
    this.pending = new Map();
    globalThis.postMessage = (message) => this.#onMessage(message);
  }

  #onMessage(message) {
    if (!message || message.id === undefined) return;
    const waiter = this.pending.get(message.id);
    if (!waiter) return;
    this.pending.delete(message.id);
    clearTimeout(waiter.timer);
    if (message.type === 'error') waiter.reject(new Error(String(message.error)));
    else waiter.resolve(message.result);
  }

  /** 送 worker 指令；timeout 到了就 reject（避免測試卡死）。 */
  call(cmd, args = {}, timeout = this.timeout) {
    if (this.disposed) return Promise.reject(new Error('[engine] disposed'));
    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`[engine] ${cmd} timeout after ${timeout}ms`));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        // ping 走 {type:'ping'}，不經過 worker 的 handle()。
        globalThis.onmessage({ data: cmd === 'ping' ? { type: 'ping', id } : { id, cmd, args } });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  /** 重新確認 boot 完成（createEngine 已 boot，這裡冪等）。 */
  boot() {
    return this.call('status');
  }

  /** worker 的 deploy；成功回傳 { status:'success', schemas:[...] }。 */
  deploy() {
    this.schema = '';
    return this.call('deploy', {});
  }

  writeConfig(name, content) {
    return this.call('configWrite', { name, content });
  }

  async setSchema(schema = 'luna_pinyin') {
    const result = await this.call('setIME', { schema });
    this.schema = schema;
    return result;
  }

  /**
   * 模擬打字：先 Escape 清掉上一個組字，再逐字送 process。
   * 回傳最後一個 state 的候選文字（string[]）；完整結果在 this.lastResult。
   */
  async type(text) {
    if (!this.schema) await this.setSchema(this.defaultSchema);
    await this.call('process', { input: '{Escape}' }).catch(() => undefined);
    let last = null;
    for (const char of [...String(text)]) {
      last = await this.call('process', { input: char });
    }
    this.lastResult = last;
    return (last && Array.isArray(last.candidates) ? last.candidates : []).map((candidate) => (
      typeof candidate === 'string' ? candidate : candidate && candidate.text
    )).filter((value) => typeof value === 'string');
  }

  readFile(filePath, encoding = 'utf8') {
    const FS = globalThis.Module.FS;
    return FS.readFile(filePath, encoding ? { encoding } : undefined);
  }

  exists(filePath) {
    return globalThis.Module.FS.analyzePath(filePath).exists;
  }

  stat(filePath) {
    const FS = globalThis.Module.FS;
    const info = FS.stat(filePath);
    return {
      size: info.size,
      mode: info.mode,
      mtime: info.mtime,
      isFile: FS.isFile(info.mode),
      isDir: FS.isDir(info.mode),
    };
  }

  /** 讀部署後真正生效的 schema YAML（/rime/build/...）。 */
  dumpSchema(schema = this.schema || this.defaultSchema) {
    const file = `/rime/build/${schema}.schema.yaml`;
    return this.exists(file) ? this.readFile(file) : null;
  }

  /** 等所有未完成的請求結束後關閉；不刪 MEMFS，不需要（只在記憶體）。 */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error('[engine] disposed'));
    }
    this.pending.clear();
    shared = null;
  }
}

/**
 * 建立（並 boot）引擎。第二次呼叫會拋錯：global 只有一份 worker/rime。
 * @param {{ schema?: string, timeout?: number }} [options]
 */
export async function createEngine({ schema = 'luna_pinyin', timeout = 300000 } = {}) {
  if (shared) throw new Error('[engine] 一個 process 只能建立一個引擎（worker.js/rime.js 的 global 宣告無法重新載入）');
  assertAssets();
  installGlobals();
  loadWorker();
  shared = new Engine();
  shared.timeout = timeout;
  shared.defaultSchema = schema;
  await shared.call('ping');
  await shared.boot();
  return shared;
}

export { engineDir };
