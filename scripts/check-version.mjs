#!/usr/bin/env node
/**
 * 檢查兩個地方的版本一致：package.json、wxt.config.ts。
 *
 *   node scripts/check-version.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version;
const problems = [];

const wxt = fs.readFileSync(path.join(repoRoot, 'wxt.config.ts'), 'utf8');
const wxtMatch = wxt.match(/version:\s*['"]([^'"]+)['"]/);
if (!wxtMatch) problems.push('wxt.config.ts 找不到 version');
else if (wxtMatch[1] !== version) problems.push(`wxt.config.ts ${wxtMatch[1]} ≠ package.json ${version}`);

if (problems.length > 0) {
  console.error('[version] 版本不一致：');
  for (const problem of problems) console.error(`  - ${problem}`);
  console.error('修正：同步 package.json 與 wxt.config.ts 的版本。');
  process.exit(1);
}
console.log(`[version] OK：${version}`);
