/**
 * Custom / Plum scheme installer.
 *
 * micro-plum resolves a Plum recipe (or a single GitHub schema URL) into the
 * Rime source files that scheme needs: the schema YAML, dictionaries, Lua
 * filters, OpenCC configs and imported presets. We fetch those through
 * jsDelivr (CORS friendly, immutable) and hand them to the worker, which writes
 * them into the persisted Rime user directory and recompiles.
 *
 * 「從網路下載」的 `.lua` 一律在寫入前剔除：librime-lua 會執行它們，而下載後執行
 * 正是 MV3 的遠端程式碼政策所禁止的。本機方案包（zip／資料夾）是使用者自己提供的
 * 檔案，不受此限，會保留 `.lua`。方案 YAML 引用但缺少的 Lua 模組只會令該功能停用。
 *
 * 匯入的檔案原樣保留（含全域設定、補丁、Lua、LICENSE）。與既有檔案同路徑時
 * 不在此處拒絕：由 options 頁在寫入前呼叫 worker 的 customSchemeConflicts，
 * 把「現有內容／新內容」並排列給使用者，確認後才覆蓋。
 */
import { JsDelivrDownloader, Recipe, normalizeTarget } from '@libreservice/micro-plum';
import { parse as parseYaml } from 'yaml';
import { applyLuaPolicy } from './lua-policy.ts';

export interface CustomSchemeFile {
  name: string;
  data: ArrayBuffer;
}

export interface CustomSchemeGroup {
  files: CustomSchemeFile[];
  schemas: { id: string; name: string }[];
}

export interface CustomInstallRequest {
  groups: CustomSchemeGroup[];
}

export interface CustomSchemeHooks {
  onProgress: (text: string) => void;
  /** Persist the downloaded sources where the offscreen document can read them. */
  persist: (request: CustomInstallRequest) => Promise<void>;
  /** Deploy the persisted source group identified by the primary schema id. */
  install: (schemaId: string) => Promise<unknown>;
}

export interface CustomSchemeResult {
  schemaId: string;
  name: string;
  fileCount: number;
  /** 被政策剔除的 Lua 腳本（路徑）；本機方案包與沒有 Lua 的來源為空。 */
  strippedLua: string[];
}

interface ParsedTarget {
  /** Passed to micro-plum; either `owner/repo[@branch]` or a GitHub schema URL. */
  target: string;
  /** Explicit schema ids; empty for schema URLs and auto-discovery. */
  schemaIds: string[];
}

const GITHUB_BLOB_RE = /^(https?:\/\/)?github\.com\//i;
const RAW_RE = /^(https?:\/\/)?raw\.githubusercontent\.com\//i;

/** 方案 id 的合法形式；同時防止 id 裡的路徑字元被拿去組檔名。 */
const SCHEMA_ID_RE = /^[a-z0-9_]+$/;

export function parseCustomSchemeInput(raw: string): ParsedTarget {
  const text = raw.trim();
  if (!text) throw new Error('請輸入 Plum 配方或 schema 網址');
  if (GITHUB_BLOB_RE.test(text) || RAW_RE.test(text) || /^https?:\/\//i.test(text)) {
    if (!normalizeTarget(text)) {
      throw new Error('只支援 GitHub 上 .schema.yaml 的 blob/raw 網址');
    }
    return { target: text, schemaIds: [] };
  }

  const comma = text.indexOf(',');
  const head = comma >= 0 ? text.slice(0, comma).trim() : text;
  const ids = comma >= 0
    ? text.slice(comma + 1).split(',').map((id) => id.trim()).filter(Boolean)
    : [];

  if (normalizeTarget(head)) return { target: head, schemaIds: ids };

  // Also accept `owner/repo/schema_id` for single-schema repositories.
  const slash = head.lastIndexOf('/');
  if (slash > 0) {
    const maybeTarget = head.slice(0, slash);
    const maybeId = head.slice(slash + 1);
    if (/^[a-z0-9_]+$/.test(maybeId) && normalizeTarget(maybeTarget)) {
      return { target: maybeTarget, schemaIds: [maybeId, ...ids] };
    }
  }
  throw new Error('無法解析目標；請用 owner/repo、owner/repo@branch、owner/repo/schema_id 或 schema 網址');
}

/** 探測方案清單的單次請求上限；網路卡住時要讓使用者看得到失敗，不是永遠轉圈。 */
const DISCOVERY_TIMEOUT_MS = 15_000;

/** fetch 加上逾時；環境沒有 AbortController 時不傳 signal。 */
async function fetchWithTimeout(url: string, init: RequestInit = {}): Promise<Response> {
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), DISCOVERY_TIMEOUT_MS)
    : null;
  try {
    return await fetch(url, { ...init, ...(controller ? { signal: controller.signal } : {}) });
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/** Discover the schema ids shipped by a GitHub repository. */
async function discoverSchemaIds(repo: string, branch?: string): Promise<string[]> {
  const ids = new Set<string>();
  try {
    const ref = branch ? `?ref=${encodeURIComponent(branch)}` : '';
    const response = await fetchWithTimeout(`https://api.github.com/repos/${repo}/contents${ref}`, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (response.ok) {
      const entries = (await response.json()) as { name?: string; type?: string }[];
      for (const entry of entries) {
        if (entry.type !== 'file' || !entry.name) continue;
        if (entry.name.endsWith('.schema.yaml')) ids.add(entry.name.replace(/\.schema\.yaml$/, ''));
      }
      if (ids.size > 0) return [...ids];
    }
  } catch {
    // Fall through to the jsDelivr listing API.
  }

  const version = branch || 'latest';
  let response: Response;
  try {
    response = await fetchWithTimeout(
      `https://data.jsdelivr.com/v1/packages/gh/${repo}@${version}?structure=flat`,
    );
  } catch (error) {
    // GitHub 與 jsDelivr 都失敗才丟錯；逾時要講清楚，否則使用者只看到
    // 「The user aborted a request」。
    const aborted = (error as { name?: string } | null)?.name === 'AbortError';
    throw new Error(
      aborted
        ? `偵測方案清單逾時（${DISCOVERY_TIMEOUT_MS / 1000} 秒）：請確認網路，或在結尾加上 schema id，例如 owner/repo/luna_pinyin`
        : `無法偵測方案清單：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (response.ok) {
    const data = (await response.json()) as { files?: { name?: string }[] };
    for (const file of data.files ?? []) {
      if (!file.name || !file.name.endsWith('.schema.yaml')) continue;
      if (file.name.includes('/')) continue;
      ids.add(file.name.replace(/\.schema\.yaml$/, ''));
    }
  }
  return [...ids];
}

function schemaNameFromYaml(id: string, content: Uint8Array | undefined): string {
  if (!content) return id;
  try {
    const parsed = parseYaml(new TextDecoder().decode(content)) as { schema?: { name?: unknown } } | null;
    const name = parsed?.schema?.name;
    return typeof name === 'string' && name.trim() ? name.trim() : id;
  } catch {
    return id;
  }
}

export async function installCustomSchemeFromSource(
  rawInput: string,
  hooks: CustomSchemeHooks,
): Promise<CustomSchemeResult> {
  const { target, schemaIds: explicitIds } = parseCustomSchemeInput(rawInput);
  hooks.onProgress('解析方案…');

  let schemaIds = explicitIds;
  if (schemaIds.length === 0) {
    const normalized = normalizeTarget(target);
    if (normalized?.schema) {
      schemaIds = [normalized.schema];
    } else if (normalized) {
      hooks.onProgress('偵測方案清單…');
      schemaIds = await discoverSchemaIds(normalized.repo, normalized.branch);
      if (schemaIds.length === 0) {
        throw new Error('找不到方案；請在結尾加上 schema id，例如 owner/repo/luna_pinyin');
      }
    }
  }
  if (schemaIds.length === 0) throw new Error('找不到方案 id');

  const failures: string[] = [];
  const loader = new JsDelivrDownloader(target, schemaIds);
  const recipe = new Recipe(loader, {
    onLoadFailure: (url, reason) => {
      failures.push(`${url} (${reason})`);
    },
  });
  hooks.onProgress('下載方案與詞典…');
  const downloaded = (await recipe.load()).filter(
    (entry): entry is CustomSchemeEntry => entry.content instanceof Uint8Array,
  );
  if (downloaded.length === 0) throw new Error('下載失敗，沒有取得任何檔案；請確認方案網址');
  return installCustomSchemeEntries(downloaded, hooks, { schemaIds });
}

/** 方案包裡的一個檔案；`file` 是相對於 Rime 使用者目錄的路徑。 */
export interface CustomSchemeEntry {
  file: string;
  content: Uint8Array;
}

export interface CustomSchemeEntryOptions {
  /** 明確指定要安裝的方案 id；省略時取方案包內第一層的 `*.schema.yaml`。 */
  schemaIds?: string[];
  /**
   * 保留 `.lua`（本機方案包用）。只有「網路下載」會剔除 Lua；
   * 本機檔案等同使用者自行補上的檔案，因此呼叫端要傳 true。
   */
  keepLua?: boolean;
}

/**
 * 依來源決定是否剔除 Lua：網路下載一律剔除 `.lua`；
 * 本機方案包（`keepLua: true`）保留。
 * 拆成純函式是為了讓「哪種來源會剔除」有單元測試釘住。
 */

/**
 * 方案包自己宣告的 schema_list 順序（主方案優先）。
 * 有的包用 default.yaml，有的只放 default.custom.yaml 的 patch.schema_list
 * （例如潮州話、福建話）；兩種都讀。
 */
function schemaListOrder(entries: CustomSchemeEntry[]): string[] {
  const out: string[] = [];
  for (const file of ['default.yaml', 'default.custom.yaml']) {
    const entry = entries.find((item) => item.file === file);
    if (!entry) continue;
    try {
      const parsed = parseYaml(new TextDecoder().decode(entry.content)) as {
        schema_list?: unknown;
        patch?: { schema_list?: unknown } | null;
      } | null;
      const list = Array.isArray(parsed?.schema_list)
        ? parsed.schema_list
        : Array.isArray(parsed?.patch?.schema_list)
          ? parsed.patch.schema_list
          : [];
      for (const item of list) {
        if (typeof item === 'string') out.push(item);
        else if (item && typeof item === 'object') {
          const schema = (item as { schema?: unknown }).schema;
          if (typeof schema === 'string') out.push(schema);
        }
      }
    } catch {
      // 壞掉的設定檔不影響其他來源
    }
  }
  return out;
}

/** 從 zip／資料夾得來的檔案直接安裝，跳過網路下載，其餘流程與 GitHub 安裝相同。 */
export async function installCustomSchemeEntries(
  entries: CustomSchemeEntry[],
  hooks: CustomSchemeHooks,
  options: CustomSchemeEntryOptions = {},
): Promise<CustomSchemeResult> {
  const { kept: loaded, strippedLua } = applyLuaPolicy(entries, {
    keepLua: options.keepLua === true,
  });
  if (loaded.length === 0) throw new Error('方案包裡沒有可安裝的檔案');

  const files: CustomSchemeFile[] = loaded.map((entry) => {
    const bytes = entry.content;
    const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    return { name: entry.file, data: copy };
  });

  const schemaEntries = loaded
    .map((entry) => {
      const base = entry.file.split('/').pop() ?? '';
      return base.endsWith('.schema.yaml') ? { id: base.slice(0, -'.schema.yaml'.length), entry } : null;
    })
    .filter((item): item is { id: string; entry: CustomSchemeEntry } => item !== null);
  const discovered = [...new Set(schemaEntries.map((item) => item.id))];
  // 方案 id 只接受小寫字母、數字、底線（worker 也以此組檔案路徑）；不合法略過。
  const usable = (options.schemaIds?.length ? options.schemaIds : discovered).filter((id) =>
    SCHEMA_ID_RE.test(id),
  );
  if (usable.length === 0) throw new Error('方案包內找不到可用的 *.schema.yaml，無法判斷要安裝哪個方案');
  // 多 schema 的方案包（例如霧凇拼音）：以包內 default.yaml 的 schema_list 第一項
  // 當主方案；沒有 default.yaml 就照檔案順序取第一個。
  const declared = schemaListOrder(loaded).filter((id) => usable.includes(id));
  const schemaIds = [...new Set([...declared, ...usable])];
  const schemas = schemaIds.map((id) => {
    const match = schemaEntries.find((item) => item.id === id);
    return { id, name: schemaNameFromYaml(id, match?.entry.content) };
  });

  const primary = schemas[0];
  if (!primary) throw new Error('方案包沒有對應的 schema 檔案');
  await hooks.persist({ groups: [{ files, schemas }] });
  hooks.onProgress(`部署中（${files.length} 個檔案，約 10–60 秒）…`);
  await hooks.install(primary.id);
  return { schemaId: primary.id, name: primary.name, fileCount: files.length, strippedLua };
}
