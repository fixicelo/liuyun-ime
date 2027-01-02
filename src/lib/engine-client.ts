import { browser } from 'wxt/browser';

interface OffscreenContext {
  contextType: string;
}

interface ChromeLike {
  runtime: {
    getContexts?: (filter: { contextTypes: string[] }) => Promise<OffscreenContext[]>;
  };
  offscreen?: {
    hasDocument?: () => Promise<boolean>;
    createDocument: (options: {
      url: string;
      reasons: string[];
      justification: string;
    }) => Promise<void>;
  };
}

const chromeApi = (globalThis as unknown as { chrome?: ChromeLike }).chrome;

let creating: Promise<void> | null = null;

/**
 * Make sure the extension's single offscreen document exists.
 * All pages share this document, and therefore one Rime worker / user dict.
 */
export async function ensureEngineHost(): Promise<void> {
  // Firefox 沒有 offscreen API；引擎由 persistent background page 持有，
  // 開機時就已經在跑，這裡不需要（也不能）建立任何東西。
  if (!chromeApi?.offscreen) return;
  const offscreen = chromeApi.offscreen;

  let hasDocument = false;
  try {
    if (offscreen.hasDocument) {
      hasDocument = await offscreen.hasDocument();
    } else if (chromeApi.runtime.getContexts) {
      const contexts = await chromeApi.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
      hasDocument = contexts.length > 0;
    }
  } catch {
    hasDocument = false;
  }
  if (hasDocument) return;
  if (creating) return creating;

  creating = (async () => {
    try {
      await offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['WORKERS'],
        justification: 'Run the Rime WebAssembly input method engine in one worker shared by all tabs.',
      });
    } catch (error) {
      // Another tab / popup may have won the race. Treat that as success.
      if (!String(error).toLowerCase().includes('single offscreen')) throw error;
    }
  })().finally(() => {
    creating = null;
  });
  return creating;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * The host only replies once the whole command has finished, so `deploy` and
 * pack installs (whole dictionaries copied into the MEMFS) need a much larger
 * budget than an ordinary status/option call.
 */
const CALL_TIMEOUT_MS = 9_000;
const SLOW_CALL_TIMEOUT_MS = 240_000;
const SLOW_ENGINE_COMMANDS = new Set([
  'deploy',
  'installStoredSchema',
  'installCustomScheme',
  'setIME',
  'schemaYaml',
  // 寫回方案 YAML 時會先 syncfs 再 set_ime，與部署同一個量級；漏在 slow 清單
  // 會讓 host 端先用 20 秒 timeout 把 worker 重建。
  'applySchemaConfig',
  'userDataImport',
  'userDataExport',
  // 整份 /rime 檔案包：讀寫全部使用者檔案＋syncfs，比逐檔操作慢很多。
  'exportAllFiles',
  'importAllFiles',
]);
// 注意：offscreen 的 engine-host.ts 另有 WORKER_SLOW_COMMANDS（預設 20 秒）；
// 新增慢指令時兩邊都要加，否則 host 會先 timeout 並重建 worker。

/** Total attempts (first try + 3 retries). Only transient failures are retried. */
const MAX_ENGINE_ATTEMPTS = 4;
const RETRY_DELAY_MS = 160;

interface EngineResponse<T> {
  ok?: boolean;
  result?: T;
  error?: string;
}

/**
 * Marks an `ok: false` reply: the host already received the command and gave a
 * definitive answer (schema not installed, YAML error, deploy failed, …).
 * Retrying cannot fix that and only makes the caller wait ~4s per keystroke.
 * A symbol flag (instead of an Error subclass) keeps `String(error)` unchanged
 * for the UI.
 */
const HOST_REPLY_ERROR = Symbol('engine-host-reply');

function hostReplyError(message: string): Error {
  const error = new Error(message);
  Object.defineProperty(error, HOST_REPLY_ERROR, { value: true });
  return error;
}

/**
 * Failures caused by the offscreen document / message channel not being ready
 * yet. Anything not listed here (and every `ok: false` reply) is deterministic.
 */
const TRANSIENT_ENGINE_ERRORS = [
  '引擎沒有回應',
  '引擎尚未就緒',
  'receiving end does not exist',
  'could not establish connection',
  'message port closed',
  'network timeout',
  'network error',
  'timed out',
  'timeout',
  'offscreen document is not ready',
  'offscreen 尚未就緒',
  '尚未建立 offscreen',
  'extension context invalidated',
];

/**
 * 這些指令一旦送達就可能已經改了引擎狀態（組字、選詞、翻頁、選項開關、
 * 切方案、頁大小）。「逾時」只代表宿主沒有等到回應：重送等於把使用者輸入
 * 做兩次，所以逾時類錯誤對這些指令一律不再重試。訊息根本沒送達
 * 的失敗（receiving end／could not establish connection／offscreen 未就緒）
 * 仍然可以安全重試。
 */
const NON_IDEMPOTENT_ENGINE_COMMANDS = new Set([
  'process',
  'selectCandidate',
  'changePage',
  'setOption',
  'setOptions',
  'setIME',
  'setPageSize',
]);

/** 逾時類錯誤文字；對非冪等指令從 transient 集合剔除。 */
const TIMEOUT_ERROR_PATTERNS = ['引擎沒有回應', 'timed out', 'timeout', '引擎指令逾時'];

/**
 * True only when retrying the same command could succeed.
 * 不帶指令名時檢查完整 transient 錯誤清單。
 */
export function isTransientEngineError(error: unknown): boolean {
  return isTransientEngineErrorFor(null, error);
}

function isTransientEngineErrorFor(cmd: string | null, error: unknown): boolean {
  // A reply from the host is authoritative, even if its text looks transient.
  if (typeof error === 'object' && error !== null && HOST_REPLY_ERROR in error) return false;
  const message = (error instanceof Error ? error.message : String(error ?? '')).toLowerCase();
  if (!message) return false;
  // 非冪等指令的逾時代表「指令已送達、只是沒等到回應」；重送會把選詞／
  // 組字做兩次，直接把錯誤丟回呼叫端。
  const patterns =
    cmd !== null && NON_IDEMPOTENT_ENGINE_COMMANDS.has(cmd)
      ? TRANSIENT_ENGINE_ERRORS.filter((pattern) => !TIMEOUT_ERROR_PATTERNS.includes(pattern))
      : TRANSIENT_ENGINE_ERRORS;
  return patterns.some((pattern) => message.includes(pattern));
}

/** Bound one `sendMessage` so a silent host cannot hang the caller forever. */
function withTimeout<T>(task: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([task, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer);
  });
}

/**
 * Call the engine through the offscreen document.
 * Used by the background service worker, popup and options page.
 */
export async function callEngine<T = unknown>(
  cmd: string,
  args: object = {},
): Promise<T> {
  await ensureEngineHost();
  const slow = SLOW_ENGINE_COMMANDS.has(cmd);
  const timeoutMs = slow ? SLOW_CALL_TIMEOUT_MS : CALL_TIMEOUT_MS;
  // A slow command that ran out of its generous budget is stuck; retrying would
  // just block for another few minutes. Fast commands may simply have raced the
  // host's start-up, so their timeout stays transient — except for the
  // non-idempotent commands above, whose timeout is never retried.
  const timeoutMessage = slow
    ? `引擎指令逾時（${cmd} 超過 ${Math.round(timeoutMs / 1000)} 秒）`
    : `引擎沒有回應（${cmd} 超過 ${Math.round(timeoutMs / 1000)} 秒）`;
  let lastError: unknown;
  for (let attempt = 1; attempt <= MAX_ENGINE_ATTEMPTS; attempt += 1) {
    try {
      const response = await withTimeout<EngineResponse<T> | undefined>(
        browser.runtime.sendMessage({ target: 'offscreen', cmd, args }) as Promise<
          EngineResponse<T> | undefined
        >,
        timeoutMs,
        timeoutMessage,
      );
      if (!response) throw new Error('引擎沒有回應');
      if (!response.ok) throw hostReplyError(response.error || '引擎錯誤');
      return response.result as T;
    } catch (error) {
      lastError = error;
      if (!isTransientEngineErrorFor(cmd, error) || attempt === MAX_ENGINE_ATTEMPTS) break;
      await delay(RETRY_DELAY_MS * attempt);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
