#!/usr/bin/env node
/**
 * 檢查發布用的簡短說明一致：package.json 與 wxt.config.ts。
 * 上架資料 store/ 不進版控；本機存在 store/listing.md 時一併核對商店文案。
 * Manifest description 同時受 Chrome 的 132 字元上限限制。
 *
 *   node scripts/check-metadata.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const wxt = fs.readFileSync(path.join(repoRoot, 'wxt.config.ts'), 'utf8');
const listingPath = path.join(repoRoot, 'store/listing.md');
const listing = fs.existsSync(listingPath) ? fs.readFileSync(listingPath, 'utf8') : null;
const problems = [];

const wxtMatch = wxt.match(/description:\s*['"]([^'"]+)['"]/);
const listingMatch = listing === null ? null : listing.match(/### 簡短說明[^\n]*\n\n([^\n]+)/);

if (!pkg.description) problems.push('package.json 找不到 description');
if (!wxtMatch) problems.push('wxt.config.ts 找不到 manifest description');
if (listing !== null && !listingMatch) problems.push('store/listing.md 找不到「簡短說明」');

if (pkg.description && wxtMatch && wxtMatch[1] !== pkg.description) {
  problems.push(`wxt.config.ts description ≠ package.json description`);
}
if (pkg.description && listingMatch && listingMatch[1].trim() !== pkg.description) {
  problems.push('store/listing.md 簡短說明 ≠ package.json description');
}
if (pkg.description && [...pkg.description].length > 132) {
  problems.push(`description 有 ${[...pkg.description].length} 字元，超過 132 上限`);
}

if (problems.length > 0) {
  console.error('[metadata] 簡短說明不一致：');
  for (const problem of problems) console.error(`  - ${problem}`);
  const targets = ['package.json', 'wxt.config.ts'];
  if (listing !== null) targets.push('store/listing.md');
  console.error(`修正：同步 ${targets.join('、')} 的簡短說明。`);
  process.exit(1);
}
const contents = listing === null ? 'package.json／wxt.config.ts' : 'package.json／wxt.config.ts／store/listing.md';
console.log(`[metadata] OK：簡短說明一致（${contents}，${[...pkg.description].length} 字元）`);
