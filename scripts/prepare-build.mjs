#!/usr/bin/env node
/**
 * 建置前的共同準備。build／zip 的每一條 script 都顯式呼叫這支，
 * 順序固定：
 *
 *   1. package.json／wxt.config.ts 的版本一致
 *   2. package.json／wxt.config.ts 的簡短說明一致（商店文案存在時一併核對）
 *   3. 簡體（zh-Hans）翻譯沒有落後
 *   4. 引擎資產存在且符合 scripts/engine-lock.json（缺了才下載）
 *   5. src/engine/worker.js 同步到 public/engine/
 *
 * dev 不呼叫這支：重啟 dev server 不該先等三份檢查。
 *
 *   node scripts/prepare-build.mjs
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const steps = [
 { file: 'check-version.mjs', args: [], label: '版本一致（package.json／wxt.config.ts）' },
  { file: 'check-metadata.mjs', args: [], label: '簡短說明一致（package.json／wxt.config.ts，商店文案存在時一併核對）' },
  { file: 'gen-zh-hans.mjs', args: ['--check'], label: '簡體（zh-Hans）翻譯沒有落後' },
  { file: 'prepare-engine.mjs', args: ['--if-missing'], label: '引擎資產存在且符合 scripts/engine-lock.json' },
  { file: 'sync-worker.mjs', args: [], label: '同步 src/engine/worker.js → public/engine/' },
];

for (const step of steps) {
  console.log(`[prepare-build] ${step.label}`);
  const result = spawnSync(process.execPath, [path.join(root, 'scripts', step.file), ...step.args], {
    stdio: 'inherit',
    cwd: root,
  });
  if (result.status !== 0) {
    console.error(`[prepare-build] 中止：${step.label}`);
    process.exit(result.status ?? 1);
  }
}

console.log('[prepare-build] OK');
