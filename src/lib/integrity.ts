import { clearStoredHash, getStoredHash, saveStoredHash } from './schema-store';
import { SCHEMA_FILE_HASHES } from './schema-hashes';

const encoder = new TextEncoder();

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export type IntegrityResult =
  | { ok: true; mode: 'pinned' | 'remembered' | 'first-use' }
  | { ok: false; mode: 'mismatch'; expected: string; actual: string };

/**
 * 驗證方案庫下載檔。優先比對程式內建的指紋；沒有內建指紋時採 TOFU
 * （第一次看到就記住雜湊，之後同一個 URL 必須一致）。這樣即使上游
 * 還沒提供官方 checksum，也能偵測「同一個版本後來被換掉」的情況。
 */
export async function verifySchemaFile(url: string, buffer: ArrayBuffer): Promise<IntegrityResult> {
  const actual = await sha256Hex(buffer);
  const pinned = SCHEMA_FILE_HASHES[url];
  if (pinned) {
    if (pinned === actual) return { ok: true, mode: 'pinned' };
    return { ok: false, mode: 'mismatch', expected: pinned, actual };
  }

  const remembered = await getStoredHash(url);
  if (remembered) {
    if (remembered === actual) return { ok: true, mode: 'remembered' };
    return { ok: false, mode: 'mismatch', expected: remembered, actual };
  }

  await saveStoredHash(url, actual);
  return { ok: true, mode: 'first-use' };
}

/**
 * 忘記某個 URL 的 TOFU 指紋（「重新信任」用）。
 *
 * `verifySchemaFile` 對沒有內建指紋的 URL 採「第一次看到就記住」；上游內容
 * 真的換了（且沒有內建指紋可對）時，使用者唯一的出路是刪掉記住的指紋讓
 * 下一次下載重新記。由 options 頁的「重新信任」UI 接線；這裡只提供資料層。
 */
export { clearStoredHash };

/** 測試用：把字串轉成 ArrayBuffer。 */
export function toBuffer(text: string): ArrayBuffer {
  return encoder.encode(text).buffer as ArrayBuffer;
}
