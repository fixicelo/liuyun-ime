// TOFU 憑證清單覆蓋測試：SCHEMA_PACKS 裡的每個下載檔案都必須有 pin 過的
// SHA-256（schema-hashes.ts）。沒有 hash 的 URL 一律被 integrity.ts 拒收，
// 所以清單漏一個檔案 = 那個 pack 永遠裝不起來；這裡在單測層擋下來，
// 免得等到 e2e 或真人安裝才發現。
//
// schema-catalog.ts 的 import 是 Vite 風格（無副檔名），沿用 engine.test.mjs
// 的 registerHooks 解析方式。
//
// 執行：node --experimental-strip-types --test tests/unit/integrity-coverage.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
  resolve(specifier, context, nextResolve) {
    // `./schema-packs` 這種 Vite 風格的 import 在 node 下要補上 .ts。
    if (/^\.{1,2}\//.test(specifier) && !/\.[cm]?[jt]s$/.test(specifier)) {
      try {
        return nextResolve(`${specifier}.ts`, context);
      } catch {
        // 不是 TypeScript 檔就照原本的方式解析。
      }
    }
    return nextResolve(specifier, context);
  },
});

const { SCHEMA_PACKS, resolvePackInstall } = await import('../../src/lib/schema-catalog.ts');
const { SCHEMA_FILE_HASHES } = await import('../../src/lib/schema-hashes.ts');

test('每個 pack 的每個下載檔案都有 pin 過的 SHA-256', () => {
  assert.ok(SCHEMA_PACKS.length > 0, 'SCHEMA_PACKS 不應為空');
  assert.ok(Object.keys(SCHEMA_FILE_HASHES).length > 0, 'hash 清單不應為空');

  for (const pack of SCHEMA_PACKS) {
    const install = resolvePackInstall(pack.id);
    assert.ok(install, `resolvePackInstall(${pack.id}) 不應為 undefined`);
    // 內建 pack（朙月拼音）隨擴充出貨、files 為空；要 pin 的是 CDN 下載檔。
    if (install.files.length === 0) continue;

    for (const file of install.files) {
      assert.ok(
        typeof file.url === 'string' && file.url.startsWith('https://'),
        `${pack.id}/${file.name} 的 URL 應為 https：${file.url}`,
      );
      assert.ok(
        Object.prototype.hasOwnProperty.call(SCHEMA_FILE_HASHES, file.url),
        `SCHEMA_FILE_HASHES 缺 ${file.url}（${pack.id}/${file.name}）——` +
          '跑 scripts/schema-hashes.mjs 重新產生清單，並人工核對 URL 版本',
      );
      assert.match(
        SCHEMA_FILE_HASHES[file.url],
        /^[0-9a-f]{64}$/i,
        `${file.url} 的 hash 不是 hex SHA-256`,
      );
    }
  }

  // 至少要有需要下載的 pack，否則這個覆蓋測試形同虛設。
  const downloadable = SCHEMA_PACKS.filter(
    (p) => (resolvePackInstall(p.id)?.files ?? []).length > 0,
  );
  assert.ok(downloadable.length > 0, '沒有任何 pack 需要 CDN 下載——覆蓋測試失效');
});

test('hash 清單的 key 全部是 jsDelivr CDN URL（@rime-contrib 套件或各上游原始碼）', () => {
  // 防清單被混入非 CDN 條目（例如本測試環境 URL）後 silently 失效。
  for (const url of Object.keys(SCHEMA_FILE_HASHES)) {
    assert.ok(
      url.startsWith('https://cdn.jsdelivr.net/'),
      `SCHEMA_FILE_HASHES 有非 CDN 條目：${url}`,
    );
  }
});
