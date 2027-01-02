/**
 * 判斷一次「套用」是否真的需要重新編譯（deploy）。
 *
 * Rime 的 deploy 會重新讀取 schema／詞典並編譯，10–30 秒內會佔住唯一的
 * engine worker。pageSize、schema_list、trad↔simp 這類只改 YAML 或 runtime
 * option 的變更不需要它；spelling hints、數字後標點、臺灣／香港的 OpenCC
 * 與 custom_phrase translator 才需要。
 *
 * 這裡刻意保持純函式，讓 `node --experimental-strip-types` 可以直接測。
 */

export type DeployHanziForm = 'trad' | 'simp' | 'tw' | 'hk';

export interface NativeFormSnapshot {
  pageSize: number;
  digitSeparatorAscii: boolean;
  showSpellingHints: boolean;
  hanziforms: DeployHanziForm;
}

export function needsFullDeploy(
  now: NativeFormSnapshot,
  baseline: NativeFormSnapshot | null,
  hasPhrases: boolean,
  hasManagedPhrases: boolean,
): boolean {
  if (!baseline) return true;
  if (now.digitSeparatorAscii !== baseline.digitSeparatorAscii) return true;
  if (now.showSpellingHints !== baseline.showSpellingHints) return true;

  const openccNow = now.hanziforms === 'tw' || now.hanziforms === 'hk';
  const openccBefore = baseline.hanziforms === 'tw' || baseline.hanziforms === 'hk';
  if ((openccNow || openccBefore) && now.hanziforms !== baseline.hanziforms) return true;

  // custom_phrase 會新增／移除 table_translator，必須重新編譯。
  if (hasPhrases || hasManagedPhrases) return true;

  // pageSize、schema_list 與 trad↔simp 都可以只寫 YAML＋runtime setter。
  return false;
}

/**
 * 這次「套用」能不能只改部署後的 schema 設定，跳過 librime deploy？
 *
 * 字形（含臺灣／香港的 OpenCC）只影響 `simplifier/opencc_config` 與
 * `switches/<simplification>/reset`；實測直接改 `build/*.schema.yaml` 再
 * `set_ime` 就會生效，不需要重編 13 秒的字典。pageSize、schema_list 本來就
 * 不用編譯。拼音提示與數字後標點仍然走完整 deploy，短語則會新增 translator。
 *
 * baseline 尚未建立時回 false：第一次套用保守地跑一次完整 deploy，順便把
 * build 目錄建立起來。
 */
export function canApplyConfigWithoutDeploy(
  now: NativeFormSnapshot,
  baseline: NativeFormSnapshot | null,
  hasPhrases: boolean,
  hasManagedPhrases: boolean,
): boolean {
  if (!baseline) return false;
  if (hasPhrases || hasManagedPhrases) return false;
  if (now.digitSeparatorAscii !== baseline.digitSeparatorAscii) return false;
  if (now.showSpellingHints !== baseline.showSpellingHints) return false;
  return true;
}
