/**
 * Lua 剔除政策：從網路下載的自訂方案一律剔除 `.lua`；本機方案包（zip／資料夾）
 * 保留。全專案只有這一種行為——沒有「商店版／完整版」分叉。
 *
 * 理由：librime-lua 會執行 `.lua`，而「下載後執行」正是 MV3 的遠端程式碼政策
 * 所禁止的。方案是資料，`.lua` 是程式碼；要跑自訂 Lua 就自己補本機檔案。
 */
export function applyLuaPolicy<T extends { file: string }>(
  entries: T[],
  options: { keepLua?: boolean } = {},
): { kept: T[]; strippedLua: string[] } {
  if (options.keepLua) return { kept: entries, strippedLua: [] };
  const isLua = (entry: T) => /\.lua$/i.test(entry.file);
  return {
    kept: entries.filter((entry) => !isLua(entry)),
    strippedLua: entries.filter(isLua).map((entry) => entry.file),
  };
}
