#!/usr/bin/env node
/**
 * 產生方案庫下載檔的 SHA-256 指紋（src/lib/schema-hashes.ts）。
 *
 * 指紋來源是 npm tarball 及方案明確指定的 jsDelivr 上游檔案；維護者在更新
 * @rime-contrib 版本或上游檔案 URL 後執行 `node scripts/schema-hashes.mjs`，
 * 把新指紋一起提交。
 */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const text = await readFile(path.join(root, 'src/lib/schema-packs.ts'), 'utf8');
const chunks = text.split(/(?=\n  \{\n    id: ")/).slice(1);
const hashes = {};
for (const chunk of chunks) {
  const id = /id: "([^"]+)"/.exec(chunk)?.[1];
  const version = /version: "([^"]+)"/.exec(chunk)?.[1];
  const filesBlock = /files: \[([\s\S]*?)\n    \]/.exec(chunk)?.[1];
  if (!id || !version || !filesBlock) continue;
  // 多數檔案在 @rime-contrib npm 套件；子方案、詞典與符號表等少數附 url 的
  // 檔案直接取該 URL。以 `{` 切開逐個物件，新舊（單行／多行）寫法都適用。
  const entries = filesBlock
    .split('{')
    .slice(1)
    .map((objectText) => ({
      name: /name: "([^"]+)"/.exec(objectText)?.[1],
      url: /url: "([^"]+)"/.exec(objectText)?.[1],
    }))
    .filter((entry) => entry.name);
  for (const entry of entries) {
    const url = entry.url ?? `https://cdn.jsdelivr.net/npm/@rime-contrib/${id}@${version}/${entry.name}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    const buf = Buffer.from(await res.arrayBuffer());
    hashes[url] = createHash('sha256').update(buf).digest('hex');
    process.stdout.write('.');
  }
}
const body = `// 由 scripts/schema-hashes.mjs 產生，請勿手改。\n// key 是下載 URL，value 是該檔案的 SHA-256（hex）。\nexport const SCHEMA_FILE_HASHES: Record<string, string> = ${JSON.stringify(hashes, null, 2)};\n`;
await writeFile(path.join(root, 'src/lib/schema-hashes.ts'), body);
console.log(`\nwrote ${Object.keys(hashes).length} hashes`);
