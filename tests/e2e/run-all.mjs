/**
 * 一次跑完所有 e2e。
 *
 *   pnpm test                                 # 全部（fast + heavy），等於下面第一行
 *   pnpm test --tier=fast                     # 只跑快層（改動後最短回歸）
 *   pnpm test --tier=heavy                    # 只跑慢層（部署、下載、iframe）
 *   pnpm test engine i18n                     # 只跑指定幾條（名稱見 --list）
 *   pnpm test --list                          # 列出 suite 名稱與 tier
 *
 * 直接呼叫時多一層 pnpm，其餘參數照傳：
 *
 *   node tests/e2e/run-all.mjs                # 全部（fast + heavy）
 *   node tests/e2e/run-all.mjs --tier=fast    # 只跑快層
 *   node tests/e2e/run-all.mjs engine i18n    # 只跑指定幾條
 *   node tests/e2e/run-all.mjs --jobs=2       # 可選並行（預設單條依序跑）
 *   node tests/e2e/run-all.mjs --no-build     # 跳過先 build
 *   node tests/e2e/run-all.mjs --no-unit      # 跳過單元測試
 *   node tests/e2e/run-all.mjs --with-engine  # 同時跑 Node 引擎測試（與 Chrome 測試並行）
 *
 * 每條 suite 都會拿到自己的一組 `RIME_E2E_CDP_PORT`／`RIME_E2E_PAGE_PORT`
 * （由 PORT_BASE 往後配），所以不再需要固定 port，也不會互相撞。
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

/**
 * tier：fast＝改動後每次跑（UI 接線、i18n、popup、網站、快捷鍵…）；
 *       heavy＝真的部署／下載／iframe（pre-push 或 nightly）。
 */
const SUITES = [
  { name: 'options-wiring', file: 'options-wiring.mjs', tier: 'fast', timeoutMs: 180000 },
  { name: 'diagnostics', file: 'diagnostics.mjs', tier: 'fast', timeoutMs: 180000 },
  { name: 'i18n', file: 'i18n.mjs', tier: 'fast', timeoutMs: 180000 },
  { name: 'popup', file: 'popup.mjs', tier: 'fast', timeoutMs: 180000 },
  { name: 'quick-menu', file: 'quick-menu.mjs', tier: 'fast', timeoutMs: 180000 },
  { name: 'assist-sidebar', file: 'assist-sidebar.mjs', tier: 'fast', timeoutMs: 240000 },
  { name: 'default-ascii', file: 'default-ascii.mjs', tier: 'fast', timeoutMs: 180000 },
  { name: 'hotkey', file: 'hotkey.mjs', tier: 'fast', timeoutMs: 180000 },
  { name: 'shortcut-passthrough', file: 'shortcut-passthrough.mjs', tier: 'fast', timeoutMs: 180000 },
  { name: 'storage', file: 'storage.mjs', tier: 'fast', timeoutMs: 240000 },
  { name: 'sites', file: 'sites.mjs', tier: 'fast', timeoutMs: 240000 },
  { name: 'inline-preedit', file: 'inline-preedit.mjs', tier: 'fast', timeoutMs: 180000 },
  { name: 'hanzi-fast', file: 'hanzi-fast.mjs', tier: 'fast', timeoutMs: 120000 },
  { name: 'candidate-reuse', file: 'candidate-reuse.mjs', tier: 'fast', timeoutMs: 120000 },
  { name: 'editor-switch', file: 'editor-switch.mjs', tier: 'fast', timeoutMs: 180000 },
  { name: 'top-layer', file: 'top-layer.mjs', tier: 'heavy', timeoutMs: 180000 },
  { name: 'content-fix', file: 'content-fix.mjs', tier: 'heavy', timeoutMs: 240000 },
  { name: 'cin', file: 'cin.mjs', tier: 'heavy', timeoutMs: 240000 },
  { name: 'iframe-same-origin', file: 'iframe-same-origin.mjs', tier: 'heavy', timeoutMs: 240000 },
  { name: 'iframe-cross-origin', file: 'iframe-cross-origin.mjs', tier: 'heavy', timeoutMs: 240000 },
  { name: 'docs-beforeinput', file: 'docs-beforeinput.mjs', tier: 'heavy', timeoutMs: 240000 },
  { name: 'welcome', file: 'welcome.mjs', tier: 'heavy', timeoutMs: 420000 },
  { name: 'onboarding-zero', file: 'onboarding-zero.mjs', tier: 'heavy', timeoutMs: 420000 },
  { name: 'engine', file: 'engine.mjs', tier: 'heavy', timeoutMs: 900000 },
  { name: 'zhuyin-select', file: 'zhuyin-select.mjs', tier: 'heavy', timeoutMs: 420000 },
  { name: 'options-install', file: 'options-install.mjs', tier: 'heavy', timeoutMs: 420000 },
];

const PORT_BASE = Number(process.env.RIME_E2E_PORT_BASE ?? 9450);
// 每條 suite 間隔 10 個 port，留給 suite 內另外開的頁面／iframe。
const PORTS_PER_SUITE = 10;

const args = process.argv.slice(2);

function argValue(name) {
  const withEquals = args.find((arg) => arg.startsWith(`--${name}=`));
  if (withEquals) return withEquals.slice(name.length + 3);
  const index = args.indexOf(`--${name}`);
  if (index >= 0 && args[index + 1] && !args[index + 1].startsWith('--')) return args[index + 1];
  return undefined;
}

/** 去掉 --flag 與它吃的值，剩下的是 suite 名稱。 */
function positionalArgs() {
  const out = [];
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--no-build' || arg === '--no-unit' || arg === '--list' || arg === '--with-engine') continue;
    if (arg === '--tier' || arg === '--jobs') {
      index += 1;
      continue;
    }
    if (arg.startsWith('--tier=') || arg.startsWith('--jobs=')) continue;
    if (arg.startsWith('--')) continue;
    out.push(arg);
  }
  return out;
}

const skipBuild = args.includes('--no-build');
const skipUnit = args.includes('--no-unit');
const withEngine = args.includes('--with-engine');
const requestedTier = argValue('tier');
const requested = positionalArgs();

if (requestedTier && !['fast', 'heavy', 'all'].includes(requestedTier)) {
  console.error(`--tier 只接受 fast、heavy、all，收到：${requestedTier}`);
  process.exit(2);
}

const selected = SUITES.filter((suite) => {
  if (requested.length > 0 && !requested.includes(suite.name)) return false;
  if (!requestedTier || requestedTier === 'all') return true;
  return suite.tier === requestedTier;
});

if (selected.length === 0) {
  console.error(`沒有符合的測試；可用：${SUITES.map((suite) => suite.name).join(', ')}`);
  process.exit(2);
}

if (args.includes('--list')) {
  for (const suite of selected) console.log(`${suite.tier}\t${suite.name}`);
  process.exit(0);
}

// 兩條並行曾在較慢的機器上把 Chrome／畫面切換拖慢，造成 storage、editor-switch、
// default-ascii 等時序敏感的測試偶發失敗；重跑單條都會過，因此預設單條依序跑，
// 要加速時可用 --jobs=N 明確打開並行。
const defaultJobs = 1;
const jobs = Math.max(
  1,
  Math.min(Number(argValue('jobs') ?? process.env.RIME_E2E_JOBS ?? defaultJobs) || 1, 4),
);

function cleanStaleBrowsers() {
  // 只清「上一次」留下來的 Chrome。這一步在 spawn 任何 suite 之前呼叫，
  // 所以不會誤殺本次並行中的其他 worker。
  spawnSync('pkill', ['-9', '-f', 'rime-e2e-'], { stdio: 'ignore' });
}

/**
 * Node 引擎測試（tests/engine）：跟 Chrome suite 並行跑，不佔 e2e 的 wall time。
 * 回傳 { name, done, seconds }；done 解析為 { ok }。
 */
function startEngineTests() {
  const dir = path.join(repoRoot, 'tests', 'engine');
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.test.mjs'))
    .map((name) => path.join('tests', 'engine', name));
  const started = Date.now();
  const child = spawn(process.execPath, ['--experimental-strip-types', '--test', ...files], {
    cwd: repoRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const pipe = (stream, target) => {
    let buffer = '';
    stream.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) target.write(`[node-engine] ${line}\n`);
    });
    stream.on('end', () => {
      if (buffer) target.write(`[node-engine] ${buffer}\n`);
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  const done = new Promise((resolve) => {
    child.on('exit', (code) => {
      resolve({ name: 'node-engine', ok: code === 0, seconds: ((Date.now() - started) / 1000).toFixed(1) });
    });
  });
  return done;
}

function build() {
  console.log('[e2e] pnpm build');
  const result = spawnSync('pnpm', ['build'], { cwd: repoRoot, stdio: 'inherit' });
  if (result.status !== 0) {
    console.error('[e2e] build 失敗，中止');
    process.exit(1);
  }
}

function runSuite(suite, index) {
  const slot = SUITES.indexOf(suite);
  const cdpPort = PORT_BASE + slot * PORTS_PER_SUITE;
  const pagePort = cdpPort + 1;
  const env = {
    ...process.env,
    RIME_E2E_CDP_PORT: String(cdpPort),
    RIME_E2E_PAGE_PORT: String(pagePort),
  };
  return new Promise((resolve) => {
    const started = Date.now();
    const parallel = jobs > 1;
    const child = spawn(process.execPath, [path.join(here, suite.file)], {
      cwd: repoRoot,
      stdio: parallel ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      env,
    });
    if (parallel) {
      const prefix = `[${suite.name}] `;
      const pipe = (stream, target) => {
        let buffer = '';
        stream.on('data', (chunk) => {
          buffer += chunk.toString();
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) target.write(prefix + line + '\n');
        });
        stream.on('end', () => {
          if (buffer) target.write(prefix + buffer + '\n');
        });
      };
      pipe(child.stdout, process.stdout);
      pipe(child.stderr, process.stderr);
    }
    const timer = setTimeout(() => {
      console.error(`[e2e] ${suite.name} 逾時，強制結束`);
      child.kill('SIGKILL');
    }, suite.timeoutMs);
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      const seconds = ((Date.now() - started) / 1000).toFixed(1);
      resolve({ name: suite.name, index, ok: code === 0, code, signal, seconds });
    });
  });
}

async function runAll(suites) {
  const results = new Array(suites.length);
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= suites.length) return;
      const suite = suites[index];
      if (jobs === 1) console.log(`\n[e2e] === ${suite.name} (${suite.tier}) ===`);
      results[index] = await runSuite(suite, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(jobs, suites.length) }, worker));
  return results.filter(Boolean);
}

console.log(
  `[e2e] 執行 ${selected.length} 條（${requestedTier ?? 'all'}${jobs > 1 ? `, jobs=${jobs}` : ''}）：` +
    selected.map((suite) => suite.name).join(', '),
);
console.log(`[e2e] 擴充功能目錄：${process.env.RIME_EXT ?? path.join(repoRoot, '.output/chrome-mv3')}`);
if (!skipBuild) build();
if (!fs.existsSync(path.join(repoRoot, '.output', 'chrome-mv3', 'manifest.json'))) {
  console.error('[e2e] 找不到 .output/chrome-mv3/manifest.json，請先 pnpm build');
  process.exit(1);
}

// 單元測試放在 build 之後：engine-assets 這類檢查需要 prepare-engine 的產物，
// 太早跑會靜默 skip。
if (!skipUnit) {
  // 傳目錄給 `node --test` 在 Node 22 會被當成模組路徑而失敗，直接列出檔案。
  const unitDir = path.join(repoRoot, 'tests', 'unit');
  const unitFiles = fs
    .readdirSync(unitDir)
    .filter((name) => name.endsWith('.test.mjs'))
    .map((name) => path.join('tests', 'unit', name));
  console.log('[e2e] node --test ' + unitFiles.join(' '));
  const unit = spawnSync(process.execPath, ['--test', ...unitFiles], { cwd: repoRoot, stdio: 'inherit' });
  if (unit.status !== 0) {
    console.error('[e2e] 單元測試失敗，中止');
    process.exit(1);
  }
}

cleanStaleBrowsers();
const startedAt = Date.now();
const engineRun = withEngine ? startEngineTests() : null;
const results = await runAll(selected);
if (engineRun) results.push(await engineRun);

console.log('\n[e2e] 結果');
for (const result of results) {
  console.log(`  ${result.ok ? 'PASS' : 'FAIL'}  ${result.name}  (${result.seconds}s)`);
}
console.log(`[e2e] 總計 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
cleanStaleBrowsers();

const failed = results.filter((result) => !result.ok);
if (failed.length > 0) {
  console.error(`[e2e] ${failed.length} 條失敗：${failed.map((result) => result.name).join(', ')}`);
  process.exit(1);
}
console.log('[e2e] 全部通過');
