/**
 * Schema catalogue helpers on top of `schema-packs.ts`.
 *
 * Install unit = npm pack (`SCHEMA_PACKS`). Each pack carries prebuilt
 * `*.bin` + `*.schema.yaml` for one or more schema ids, so installing a pack
 * makes every schema in it available. Packs that depend on another pack
 * (e.g. 注音 → 地球拼音) are resolved with `resolvePackInstall()`.
 */
// Explicit `.ts` extensions keep this module importable by Node's type-stripping
// unit tests (`node --experimental-strip-types`); Vite resolves them as usual.
import {
  SCHEMA_CATALOG,
  SCHEMA_PACKS,
  SUPPORTED_RUNTIME_OPTIONS,
  type RimeRuntimeOption,
  type SchemaMeta,
  type SchemaPack,
} from './schema-packs.ts';

export type { RimeRuntimeOption, SchemaMeta, SchemaPack } from './schema-packs.ts';
export { SCHEMA_CATALOG, SCHEMA_PACKS, SUPPORTED_RUNTIME_OPTIONS };

export const CDN_BASE = 'https://cdn.jsdelivr.net/npm/@rime-contrib';

/** 方案包檔案的實際下載 URL：預設在 @rime-contrib npm 套件，少數（loengfan）自帶完整 URL。 */
export function packFileUrl(pack: SchemaPack, file: SchemaPack['files'][number]): string {
  return file.url ?? `${CDN_BASE}/${pack.id}@${pack.version}/${file.name}`;
}

export const SCHEMA_BY_ID = new Map(SCHEMA_CATALOG.map((schema) => [schema.id, schema]));
export const PACK_BY_ID = new Map(SCHEMA_PACKS.map((pack) => [pack.id, pack]));

/** Options this extension knows how to toggle at runtime. */
export const RIME_RUNTIME_OPTIONS: RimeRuntimeOption[] = [...SUPPORTED_RUNTIME_OPTIONS];

export function schemaMeta(id: string): SchemaMeta | undefined {
  return SCHEMA_BY_ID.get(id);
}

/**
 * Pack id that stores/installs the schema. Dependencies are recorded as schema
 * ids (`pinyin_simp`, `terra_pinyin`, `cangjie5`) while IndexedDB and the
 * worker key packs by pack id (`pinyin-simp`, `terra-pinyin`, `cangjie`).
 * Unknown ids（例如自訂方案）原樣回傳，因為它們不屬於任何靜態 pack。
 */
export function packIdForSchemaId(id: string): string {
  return schemaMeta(id)?.packId ?? id;
}

export function schemaPack(packId: string): SchemaPack | undefined {
  return PACK_BY_ID.get(packId);
}

export function packOfSchema(schemaId: string): SchemaPack | undefined {
  const meta = schemaMeta(schemaId);
  return meta ? PACK_BY_ID.get(meta.packId) : undefined;
}

export function packSchemas(packId: string): SchemaMeta[] {
  const pack = PACK_BY_ID.get(packId);
  if (!pack) return [];
  return pack.schemaIds.map((id) => SCHEMA_BY_ID.get(id)).filter((meta): meta is SchemaMeta => Boolean(meta));
}

/** All schema ids made available by the given installed pack ids. */
export function installedSchemaIds(packIds: Iterable<string>): Set<string> {
  const installed = new Set(packIds);
  const ids = new Set<string>();
  for (const meta of SCHEMA_CATALOG) {
    if (meta.builtin || installed.has(meta.packId)) ids.add(meta.id);
  }
  return ids;
}

/** Runtime switches declared by the schema; unknown schemas are treated as fully capable. */
export function schemaSwitches(id: string): RimeRuntimeOption[] {
  const meta = schemaMeta(id);
  return meta ? [...meta.switches] : [...SUPPORTED_RUNTIME_OPTIONS];
}

export function supportsRimeOption(id: string, option: RimeRuntimeOption): boolean {
  return schemaSwitches(id).includes(option);
}

/**
 * Default option values for a schema, following the schema's own `switches:`
 * defaults. Notably `simplification` starts enabled for native simplified
 * schemes (五筆 86, 袖珍簡拼) instead of being forced to traditional.
 * Emoji suggestions stay off for new installs even when the schema supports
 * the switch: they used to outrank real homophones in the first five
 * candidates. Users who already saved `true` (or toggle it in the quick
 * menu) keep it.
 */
export function defaultOptionsForSchema(id: string): Record<RimeRuntimeOption, boolean> {
  const meta = schemaMeta(id);
  return {
    ascii_punct: false,
    full_shape: false,
    simplification: Boolean(meta?.scriptSimplified),
    extended_charset: false,
    emoji_suggestion: false,
  };
}

export function isBuiltinPack(packId: string): boolean {
  return Boolean(PACK_BY_ID.get(packId)?.builtin);
}

/** Packs needed for `packId`, deepest-first, excluding builtin packs. */
export function packInstallOrder(packId: string): SchemaPack[] {
  const ordered: SchemaPack[] = [];
  const visit = (id: string, seen: Set<string>): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const pack = PACK_BY_ID.get(id);
    if (!pack) return;
    for (const dependency of pack.dependencies) visit(dependency, seen);
    if (!pack.builtin) ordered.push(pack);
  };
  visit(packId, new Set());
  return ordered;
}

export interface PackDownloadFile {
  packId: string;
  name: string;
  url: string;
  size: number;
}

export interface PackInstallPlan {
  /** Packs that must be downloaded, in install order (dependencies first). */
  packs: SchemaPack[];
  /** Schema ids that become available after installing the plan. */
  schemaIds: string[];
  files: PackDownloadFile[];
  /** Total bytes to download (excluding builtin packs). */
  size: number;
}

export function resolvePackInstall(packId: string): PackInstallPlan | undefined {
  const target = PACK_BY_ID.get(packId);
  if (!target) return undefined;
  const packs = packInstallOrder(packId);
  const schemaIds = new Set<string>();
  for (const pack of packs) for (const id of pack.schemaIds) schemaIds.add(id);
  for (const id of target.schemaIds) schemaIds.add(id);
  const files: PackDownloadFile[] = [];
  for (const pack of packs) {
    for (const file of pack.files) {
      files.push({
        packId: pack.id,
        name: file.name,
        size: file.size,
        url: packFileUrl(pack, file),
      });
    }
  }
  return {
    packs,
    schemaIds: [...schemaIds],
    files,
    size: packs.reduce((total, pack) => total + pack.size, 0),
  };
}

/** Human readable dependencies of a schema, e.g. ["地球拼音"]. */
export function catalogDependencies(meta: SchemaMeta): string[] {
  return meta.dependencies.map((id) => SCHEMA_BY_ID.get(id)?.label ?? id);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export const TAG_ORDER = ['音碼', '雙拼', '形碼', '方言', '並擊', '古音', '音標', '其他'] as const;

export function tagRank(tag: string): number {
  const index = TAG_ORDER.indexOf(tag as (typeof TAG_ORDER)[number]);
  return index === -1 ? TAG_ORDER.length : index;
}
