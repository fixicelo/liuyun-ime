/**
 * 最小 ZIP 讀取器：只為「匯入方案包」服務。
 *
 * 方案包是使用者自己選的本機檔案，不需要串流、不需要 ZIP64：讀 EOCD、走中央
 * 目錄、逐檔解壓。壓縮只支援 store（0）與 deflate（8），後者交給瀏覽器原生的
 * `DecompressionStream('deflate-raw')`。中央目錄宣告的未壓縮大小會在解壓前
 * 預擋、解壓後驗證，內容再算一次 CRC32 比對目錄欄位；任何路徑穿越、超限、
 * 加密檔或目錄說謊都直接拒絕，避免半套檔案寫進 /rime。
 */
export interface ZipEntry {
  /** 正規化後的相對路徑（以 `/` 分隔，不含前導 `/`）。 */
  name: string;
  bytes: Uint8Array;
}

export interface ZipReadLimits {
  maxFiles?: number;
  maxFileBytes?: number;
  maxTotalBytes?: number;
}

export const ZIP_DEFAULT_LIMITS: Required<ZipReadLimits> = {
  // 方案包通常 < 300 個檔；上限放寬到 4000 與 /rime 檔案包一致。
  maxFiles: 4000,
  maxFileBytes: 24 * 1024 * 1024,
  // plum 的完整方案（含稀土詞典、OpenCC）可能 20–40 MB。
  maxTotalBytes: 96 * 1024 * 1024,
};

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const EOCD_MIN = 22;
const MAX_COMMENT = 0xffff;

/** 標準 CRC32（IEEE 802.3），與 zip 中央目錄裡記錄的檢查碼同源。 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    // CRC_TABLE 建表時 0..255 全填滿、i < length：兩個 `?? 0` 只是過 noUncheckedIndexedAccess。
    const byte = bytes[i] ?? 0;
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function isValidZipPath(name: string): boolean {
  if (!name || name.startsWith('/') || name.includes('\\') || name.includes('\0')) return false;
  if (/^[a-zA-Z]:/.test(name)) return false;
  return !name.split('/').some((part) => part === '' || part === '.' || part === '..');
}

/** macOS／Windows 壓縮工具常會塞進來的雜項；判斷共同根目錄時不該算它們。 */
export function isZipMetadataName(name: string): boolean {
  return name.startsWith('__MACOSX/') || name === '.DS_Store' || name.endsWith('/.DS_Store');
}

function stripCommonRoot(entries: ZipEntry[]): ZipEntry[] {
  // Finder／`zip` 會在根目錄多塞 .DS_Store 或 __MACOSX/：它們不屬於 repo 的
  // 那一層資料夾，若不先忽略，下面的「所有 entry 都有同一段前綴」判斷
  // 會永遠失敗，整包安裝路徑就少了那層 repo-ref/，方案也就找不到。
  const content = entries.filter((entry) => !isZipMetadataName(entry.name));
  if (content.length < 2) return entries;
  const firstSegments = new Set<string>();
  for (const entry of content) {
    const slash = entry.name.indexOf('/');
    if (slash <= 0) return entries;
    firstSegments.add(entry.name.slice(0, slash));
  }
  if (firstSegments.size !== 1) return entries;
  const root = [...firstSegments][0] + '/';
  // GitHub「Download ZIP」會多包一層 repo-ref/；只有全部檔案都在同一層才拆。
  // 雜項 entry 若也在該層就一起拆，之後由匯入端過濾掉。
  return entries.map((entry) =>
    entry.name.startsWith(root) ? { ...entry, name: entry.name.slice(root.length) } : entry,
  );
}

async function inflateRaw(data: Uint8Array, maxBytes: number, name: string): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('這個瀏覽器不支援解壓縮（DecompressionStream）；請改用較新的 Chrome／Firefox');
  }
  const buffer = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  const stream = new Blob([buffer])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'))
    .getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await stream.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    // 邊解邊擋：壓縮炸彈會在超過上限的瞬間被掐斷，而不是整包解完才發現。
    if (size > maxBytes) {
      await stream.cancel().catch(() => undefined);
      throw new Error(`zip 內檔案解壓後過大（${name}，上限 ${maxBytes} bytes）`);
    }
  }
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function readZip(
  input: ArrayBuffer | Uint8Array,
  limits: ZipReadLimits = {},
): Promise<ZipEntry[]> {
  const { maxFiles, maxFileBytes, maxTotalBytes } = { ...ZIP_DEFAULT_LIMITS, ...limits };
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < EOCD_MIN) throw new Error('不是有效的 zip（檔案太小）');
  const dv = view(bytes);

  // 從檔尾往前找 EOCD；註解最多 65535 bytes。
  let eocd = -1;
  const floor = Math.max(0, bytes.byteLength - EOCD_MIN - MAX_COMMENT);
  for (let i = bytes.byteLength - EOCD_MIN; i >= floor; i -= 1) {
    if (dv.getUint32(i, true) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是有效的 zip（找不到中央目錄結尾）');

  const count = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error('暫不支援 ZIP64 方案包；請在轉換器改用一般 zip');
  }
  if (cdOffset + cdSize > bytes.byteLength) throw new Error('zip 中央目錄超出檔案範圍');
  if (count > maxFiles) throw new Error(`zip 內檔案太多（${count} 個，上限 ${maxFiles}）`);

  const decoder = new TextDecoder('utf-8');
  const out: ZipEntry[] = [];
  let cursor = cdOffset;
  let total = 0;

  for (let n = 0; n < count; n += 1) {
    if (cursor + 46 > cdOffset + cdSize) throw new Error('zip 中央目錄格式錯誤');
    const v = dv;
    if (v.getUint32(cursor, true) !== CD_SIG) throw new Error('zip 中央目錄格式錯誤');
    const flags = v.getUint16(cursor + 8, true);
    const method = v.getUint16(cursor + 10, true);
    const declaredCrc = v.getUint32(cursor + 16, true);
    const compSize = v.getUint32(cursor + 20, true);
    const declaredSize = v.getUint32(cursor + 24, true);
    const nameLen = v.getUint16(cursor + 28, true);
    const extraLen = v.getUint16(cursor + 30, true);
    const commentLen = v.getUint16(cursor + 32, true);
    const localOffset = v.getUint32(cursor + 42, true);
    const nameStart = cursor + 46;
    if (nameStart + nameLen > bytes.byteLength) throw new Error('zip 檔名超出檔案範圍');
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    const next = nameStart + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) {
      cursor = next;
      continue;
    }
    if (flags & 0x1) throw new Error(`zip 含加密檔案（${name}），請先解除密碼`);
    if (!isValidZipPath(name)) throw new Error(`zip 內有不安全的路徑：${name}`);
    // 解壓前先用中央目錄「宣告」的未壓縮大小預擋：誠實的炸彈（目錄就寫明很
    // 大）在這裡就結束；說謊的炸彈交給下面的實際大小驗證收尾。
    if (declaredSize > maxFileBytes) throw new Error(`zip 內檔案過大（${name}，上限 ${maxFileBytes} bytes）`);
    total += declaredSize;
    if (total > maxTotalBytes) throw new Error(`zip 解壓後太大（上限 ${maxTotalBytes} bytes）`);

    if (localOffset + 30 > bytes.byteLength) throw new Error(`zip 檔案標頭超出範圍：${name}`);
    if (v.getUint32(localOffset, true) !== LOCAL_SIG) throw new Error(`zip 檔案標頭錯誤：${name}`);
    const localNameLen = v.getUint16(localOffset + 26, true);
    const localExtraLen = v.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compSize > bytes.byteLength) throw new Error(`zip 檔案內容超出範圍：${name}`);

    let data: Uint8Array;
    if (method === 0) {
      data = bytes.slice(dataStart, dataStart + compSize);
    } else if (method === 8) {
      data = await inflateRaw(bytes.subarray(dataStart, dataStart + compSize), maxFileBytes, name);
    } else {
      throw new Error(`不支援的 zip 壓縮方式（method ${method}）：${name}`);
    }
    // 目錄說謊就整包拒收：宣告大小與實際不符，代表內容不可信。
    if (data.byteLength !== declaredSize) {
      throw new Error(`zip 中央目錄宣告的未壓縮大小與實際不符：${name}`);
    }
    // 內容完整性：重算 CRC32 與目錄欄位比對，損毀或中途被換過的包直接拒收。
    if (crc32(data) !== declaredCrc) {
      throw new Error(`zip 檔案損毀（CRC32 不符）：${name}`);
    }
    out.push({ name, bytes: data });
    cursor = next;
  }

  if (out.length === 0) throw new Error('zip 內沒有任何檔案');
  return stripCommonRoot(out);
}
