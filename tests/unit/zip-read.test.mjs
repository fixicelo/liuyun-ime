/**
 * zip 讀取器的單元測試（src/lib/zip-read.ts）。
 *
 * 這裡不碰瀏覽器：用 Node 建 zip（store 與 deflate），驗證：
 * - 一般 zip、UTF-8 檔名、多包一層的 GitHub 目錄會被拆掉；
 * - deflate 內容解壓正確；
 * - `../`、絕對路徑、加密、不支援的壓縮方式都會被拒；
 * - 檔案數與大小上限；解壓前以宣告大小預擋、解壓後驗 CRC32 與實際大小。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readZip, isValidZipPath, ZIP_DEFAULT_LIMITS } from '../../src/lib/zip-read.ts';

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflateRaw(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** entries: [{ name, data }]；method 8 時先壓縮。 */
async function makeZip(entries, { method = 8, encrypted = false } = {}) {
  const encoder = new TextEncoder();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = typeof entry.data === 'string' ? encoder.encode(entry.data) : entry.data;
    const compressed = method === 8 ? await deflateRaw(data) : data;
    const crc = crc32(data);
    const flags = 0x0800 | (encrypted ? 1 : 0);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, name, compressed);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(flags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(compressed.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(cd, name);
    offset += 30 + name.length + compressed.length;
  }
  const cdSize = central.reduce((n, part) => n + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...chunks, ...central, end]));
}

test('讀取上架 zip：保留相對路徑與 UTF-8 檔名', async () => {
  const bytes = await makeZip(
    [
      { name: 'foo.schema.yaml', data: 'schema:\n  name: Foo\n' },
      { name: 'opencc/foo.txt', data: 'A\tB\n' },
      { name: '說明.txt', data: 'hello' },
    ],
    { method: 0 },
  );
  const entries = await readZip(bytes);
  assert.deepEqual(entries.map((entry) => entry.name), ['foo.schema.yaml', 'opencc/foo.txt', '說明.txt']);
  assert.equal(new TextDecoder().decode(entries[2].bytes), 'hello');
});

test('讀取 deflate zip，內容正確', async () => {
  const text = 'x'.repeat(4000) + '壓縮測試';
  const bytes = await makeZip([{ name: 'a/b.txt', data: text }]);
  const entries = await readZip(bytes);
  assert.equal(entries.length, 1);
  assert.equal(new TextDecoder().decode(entries[0].bytes), text);
});

test('GitHub 下載 zip 多包的一層目錄會拆掉', async () => {
  const bytes = await makeZip([
    { name: 'repo-main/foo.schema.yaml', data: 'a' },
    { name: 'repo-main/dict.yaml', data: 'b' },
  ]);
  const entries = await readZip(bytes);
  assert.deepEqual(entries.map((entry) => entry.name), ['foo.schema.yaml', 'dict.yaml']);
});

test('Finder 的 .DS_Store／__MACOSX 不妨礙拆掉 repo 外層目錄', async () => {
  const bytes = await makeZip([
    { name: '.DS_Store', data: 'junk' },
    { name: '__MACOSX/._foo.schema.yaml', data: 'junk' },
    { name: 'repo-main/foo.schema.yaml', data: 'a' },
    { name: 'repo-main/dict.yaml', data: 'b' },
    { name: 'repo-main/.DS_Store', data: 'junk' },
  ]);
  const entries = await readZip(bytes);
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ['.DS_Store', '__MACOSX/._foo.schema.yaml', 'foo.schema.yaml', 'dict.yaml', '.DS_Store'],
  );
});

test('不安全路徑：../、絕對路徑、磁碟機代號', async () => {
  for (const bad of ['../evil.txt', '/etc/passwd', 'C:/x', 'a\\b', 'a//b', './x']) {
    assert.equal(isValidZipPath(bad), false, bad);
  }
  assert.equal(isValidZipPath('opencc/trad.txt'), true);
  const bytes = await makeZip([{ name: '../evil.txt', data: 'x' }, { name: 'ok.txt', data: 'y' }]);
  await assert.rejects(() => readZip(bytes), /不安全的路徑/);
});

test('加密或不支援的壓縮方式會被拒', async () => {
  const encrypted = await makeZip([{ name: 'a.txt', data: 'x' }], { method: 0, encrypted: true });
  await assert.rejects(() => readZip(encrypted), /加密/);

  const bytes = await makeZip([{ name: 'a.txt', data: 'x' }], { method: 0 });
  // 把中央目錄的 method 改成 12（bzip2）。
  const marker = Buffer.from(bytes).indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(marker >= 0);
  new DataView(bytes.buffer).setUint16(marker + 10, 12, true);
  await assert.rejects(() => readZip(bytes), /不支援的 zip 壓縮方式/);
});

test('CRC32 不符會被拒收', async () => {
  const bytes = await makeZip([{ name: 'a.txt', data: 'hello' }], { method: 0 });
  const marker = Buffer.from(bytes).indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(marker >= 0);
  // 把中央目錄裡的 CRC 欄位（+16）改壞，內容本身不動。
  new DataView(bytes.buffer).setUint32(marker + 16, 0xdeadbeef, true);
  await assert.rejects(() => readZip(bytes), /CRC32 不符/);
});

test('中央目錄宣告的未壓縮大小說謊會被拒收', async () => {
  const bytes = await makeZip([{ name: 'a.txt', data: '0123456789' }], { method: 0 });
  const marker = Buffer.from(bytes).indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(marker >= 0);
  // 實際 10 bytes，目錄騙成 5：目錄說謊的 zip 一律整包拒收。
  new DataView(bytes.buffer).setUint32(marker + 24, 5, true);
  await assert.rejects(() => readZip(bytes), /未壓縮大小與實際不符/);
});

test('說謊的壓縮炸彈：宣告小、實際巨大，會在解壓途中被掐斷', async () => {
  const bytes = await makeZip([{ name: 'bomb.txt', data: 'x'.repeat(65536) }]);
  const marker = Buffer.from(bytes).indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.ok(marker >= 0);
  // 目錄宣告 100 bytes（通過預擋），實際解開 64KB（超過 maxFileBytes）。
  new DataView(bytes.buffer).setUint32(marker + 24, 100, true);
  await assert.rejects(() => readZip(bytes, { maxFileBytes: 4096 }), /解壓後過大/);
});

test('誠實的大檔在解壓前就被宣告值預擋', async () => {
  const bytes = await makeZip([{ name: 'big.txt', data: 'x'.repeat(8192) }]);
  await assert.rejects(() => readZip(bytes, { maxFileBytes: 4096 }), /檔案過大/);
});

test('上限：檔案數、解壓後總大小', async () => {
  const many = Array.from({ length: 5 }, (_, i) => ({ name: `f${i}.txt`, data: 'x' }));
  const bytes = await makeZip(many, { method: 0 });
  await assert.rejects(() => readZip(bytes, { maxFiles: 3 }), /檔案太多/);

  const big = await makeZip([{ name: 'big.txt', data: 'x'.repeat(2048) }], { method: 0 });
  await assert.rejects(() => readZip(big, { maxTotalBytes: 1024 }), /解壓後太大/);

  const one = await makeZip([{ name: 'big.txt', data: 'x'.repeat(2048) }], { method: 0 });
  await assert.rejects(() => readZip(one, { maxFileBytes: 1024 }), /檔案過大/);
});

test('預設上限足夠大，且非 zip 會被拒', async () => {
  assert.ok(ZIP_DEFAULT_LIMITS.maxTotalBytes >= 32 * 1024 * 1024);
  await assert.rejects(() => readZip(new Uint8Array(10)), /太小/);
  await assert.rejects(() => readZip(new Uint8Array(100)), /找不到中央目錄結尾/);
});
