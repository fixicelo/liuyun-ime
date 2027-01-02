#!/usr/bin/env node
/**
 * Downloads the pinned librime WASM build and the built-in schema packs,
 * lays them out under public/engine/, and writes schema-manifest.json.
 *
 * The extension never loads anything from a CDN at runtime.
 */
import { createWriteStream, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const ROOT = new URL('..', import.meta.url).pathname;
const PUBLIC_ENGINE = join(ROOT, 'public', 'engine');
const CACHE = join(ROOT, 'node_modules', '.cache', 'rime-engine');
const FORCE = process.argv.includes('--force');
const IF_MISSING = process.argv.includes('--if-missing');
const UPDATE_LOCK = process.argv.includes('--update-lock');
const LOCK_PATH = join(ROOT, 'scripts', 'engine-lock.json');

// 引擎資產的 checksum 鎖定（scripts/engine-lock.json）。沒有這份鎖，換機或換人
// 重建時只能相信「npm / raw.githubusercontent 這次回傳的內容」，無法證明與
// 上一個 release 用同一份 wasm、prelude 與字典來源。
const LOCK = (() => {
  try {
    return JSON.parse(readFileSync(LOCK_PATH, 'utf8'));
  } catch {
    return { tarballs: {}, files: {} };
  }
})();

const ENGINE = {
  name: '@libreservice/my-rime',
  version: '0.10.9',
  files: ['rime.js', 'rime.wasm', 'rime.data'],
};

const SCHEMA_PACKAGES = {
  'luna-pinyin': '0.1.1',
  'terra-pinyin': '0.1.1',
  'double-pinyin': '0.1.1',
  'wubi': '0.1.2',
  'pinyin-simp': '0.1.1',
  'cangjie': '0.1.3',
  'quick': '0.1.1',
  'bopomofo': '0.1.1',
};

const SCHEMAS = [
  // The core schemes are bundled so a fresh browser can switch to them
  // without downloading anything. Dependencies that are themselves built in
  // are listed alongside the schema that needs them: the worker only writes
  // the files in the selected schema's manifest entry when switching.
  { id: 'luna_pinyin', name: '朙月拼音', packages: ['luna-pinyin'] },
  { id: 'terra_pinyin', name: '地球拼音', packages: ['terra-pinyin'] },
  { id: 'double_pinyin', name: '自然碼雙拼', packages: ['double-pinyin'] },
  { id: 'wubi86', name: '五筆86', packages: ['wubi', 'pinyin-simp'] },
  { id: 'pinyin_simp', name: '袖珍簡化字拼音', packages: ['pinyin-simp'] },
  { id: 'cangjie5', name: '倉頡五代', packages: ['cangjie'] },
  { id: 'quick5', name: '速成', packages: ['quick'] },
  { id: 'bopomofo', name: '注音', packages: ['bopomofo', 'terra-pinyin'] },
];

// 上游原始檔一律釘在 commit，不用 `master`。raw.githubusercontent.com 的
// `master` 會隨上游更新變動，同一份 lock 在不同時間抓到的內容可能不同，那樣
// checksum 就失去意義（2026-12 就撞到 default.yaml 已改版）。
const PINS = {
  'rime-prelude': 'cdda3e9a58eb8e980004c69daecd7692df48c02b',
  'rime-essay': 'd95eeae056df429ecf993038c325a216f0b28c5b',
  'rime-luna-pinyin': '84685a7e7793e43278ca29368977b79d74d37a03',
  'rime-terra-pinyin': '723e51bc266cf9464530c1ddedb856aa18e3da34',
  'rime-quick': '207d1efcc0dc9574510b61be861544edcf993736',
  'rime-stroke': '1e8fff9b9494ddec23b0cbc526bcfd8171a6fd48',
  'rime-cangjie': 'fcb3d7dd94ac1304663d575727d24d8107f6b082',
};

function rawUrl(repo, path) {
  const sha = PINS[repo];
  if (!sha) throw new Error(`no commit pin for ${repo}`);
  return `https://raw.githubusercontent.com/rime/${repo}/${sha}/${path}`;
}

// Rime needs its schema prelude and the dictionary sources to build a new
// schema at runtime (the "Advanced → save and deploy" flow). These are not
// part of the npm schema packages.
const PRELUDE = [
  ['default.yaml', rawUrl('rime-prelude', 'default.yaml')],
  ['key_bindings.yaml', rawUrl('rime-prelude', 'key_bindings.yaml')],
  ['punctuation.yaml', rawUrl('rime-prelude', 'punctuation.yaml')],
  ['symbols.yaml', rawUrl('rime-prelude', 'symbols.yaml')],
  // rime-luna-pinyin 的 pinyin.yaml：官方模糊音 __patch 的資料來源；
  // npm 的 luna-pinyin schema pack 不含這個檔，要另外從上游取。
  ['pinyin.yaml', rawUrl('rime-luna-pinyin', 'pinyin.yaml')],
  ['essay.txt', rawUrl('rime-essay', 'essay.txt')],
];

// 上游 @rime-contrib/luna-pinyin 的 luna_pinyin_fluency.schema.yaml 沒有宣告
// translator/prism，librime 就把 translator/dictionary（luna_pinyin）當成 prism
// 名。部署時 fluency 會用自己的（未套 custom patch 的）speller/algebra 重建
// luna_pinyin.prism.bin，把 luna_pinyin 剛用模糊音 patch 建好的 prism 蓋掉，
// 使用者照官方文件在 luna_pinyin.custom.yaml 套 pinyin:/zh_z_bufen 也不生效。
// 解包後補上 prism，讓語句流編譯到自己的檔案。
const POST_EXTRACT_PATCHES = {
  'luna-pinyin': [
    {
      file: 'luna_pinyin_fluency.schema.yaml',
      anchor: 'translator:\n  dictionary: luna_pinyin\n',
      insert: '  prism: luna_pinyin_fluency\n',
    },
  ],
};

const SOURCES = [
  ['luna_pinyin.dict.yaml', rawUrl('rime-luna-pinyin', 'luna_pinyin.dict.yaml')],
  ['terra_pinyin.dict.yaml', rawUrl('rime-terra-pinyin', 'terra_pinyin.dict.yaml')],
  ['quick5.dict.yaml', rawUrl('rime-quick', 'quick5.dict.yaml')],
  ['quick5.supplement.dict.yaml', rawUrl('rime-quick', 'quick5.supplement.dict.yaml')],
  ['stroke.dict.yaml', rawUrl('rime-stroke', 'stroke.dict.yaml')],
  ['cangjie5.dict.yaml', rawUrl('rime-cangjie', 'cangjie5.dict.yaml')],
  ['cangjie5.base.dict.yaml', rawUrl('rime-cangjie', 'cangjie5.base.dict.yaml')],
];

function tarballUrl(name, version) {
  const base = name.split('/').pop();
  return `https://registry.npmjs.org/${name}/-/${base}-${version}.tgz`;
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

const GENERATED_ENGINE_FILES = new Set(['worker.js', 'schema-manifest.json', 'THIRD_PARTY_NOTICES.txt']);

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function verifyFile(path, expected, label) {
  if (!expected) {
    throw new Error(`no checksum recorded for ${label}; run with --update-lock only when intentionally re-pinning`);
  }
  const actual = sha256(await readFile(path));
  if (actual !== expected) {
    throw new Error(`checksum mismatch for ${label}: expected ${expected}, got ${actual}`);
  }
}

async function verifyEngineTree() {
  for (const [relative, expected] of Object.entries(LOCK.files ?? {})) {
    const path = join(PUBLIC_ENGINE, relative);
    if (!(await exists(path))) throw new Error(`missing engine asset: ${relative}`);
    await verifyFile(path, expected, relative);
  }
}

async function download(url, dest, lockKey) {
  const expected = lockKey ? LOCK.tarballs?.[lockKey] ?? LOCK.files?.[lockKey] : undefined;
  // --update-lock 重釘時，expected 是「舊鎖」的指紋：有舊鎖就以舊鎖為信任根，
  // 快取與重新下載的內容都先驗舊 sha256，驗過才會走到 writeLock() 寫新鎖；
  // 沒有舊鎖條目（首次釘選或版本 bump）才維持原本的首次信任。
  const pinAgainstOldLock = UPDATE_LOCK && lockKey && Boolean(expected);
  const mustVerify = lockKey && (!UPDATE_LOCK || pinAgainstOldLock);
  if (!FORCE && (await exists(dest))) {
    const info = await stat(dest);
    if (info.size > 0) {
      if (mustVerify) {
        try {
          await verifyFile(dest, expected, lockKey);
          return dest;
        } catch (error) {
          console.warn(`  ! ${String(error)}; re-downloading`);
          await rm(dest, { force: true });
        }
      } else {
        return dest;
      }
    }
  }
  await mkdir(dirname(dest), { recursive: true });
  console.log(`  ↓ ${url}`);
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`download failed: ${response.status} ${url}`);
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(dest));
  if (mustVerify) {
    try {
      await verifyFile(dest, expected, lockKey);
    } catch (error) {
      if (pinAgainstOldLock) {
        // 有舊鎖時 --update-lock 不得默默換指紋：上游內容變了就先擋下，
        // 重釘必須是「刪掉舊鎖條目（或 bump 釘選版本）」的明確動作。
        throw new Error(
          `--update-lock refused: ${String(error)}; ` +
            `to re-pin intentionally, remove the old entry from scripts/engine-lock.json (or bump the pinned version)`,
        );
      }
      throw error;
    }
  }
  return dest;
}

async function extract(tgz) {
  const dir = await mkdtemp(join(tmpdir(), 'rime-pkg-'));
  await execFileAsync('tar', ['-xzf', tgz, '-C', dir]);
  return join(dir, 'package');
}

async function copyDir(src, dest, { skipPackageJson = false } = {}) {
  await mkdir(dest, { recursive: true });
  for (const entry of await readdir(src, { withFileTypes: true })) {
    if (skipPackageJson && entry.name === 'package.json') continue;
    const from = join(src, entry.name);
    const to = join(dest, entry.name);
    if (entry.isDirectory()) {
      await copyDir(from, to, { skipPackageJson });
    } else if (entry.isFile()) {
      await mkdir(dirname(to), { recursive: true });
      await writeFile(to, await readFile(from));
    } else {
      // 解包後正常只有檔案與目錄；symlink 等特殊條目要明確列出，
      // 資產清單短少時才找得到原因。
      console.warn(`  ! copyDir: skipping ${entry.isSymbolicLink() ? 'symlink' : 'non-regular entry'}: ${from}`);
    }
  }
}

/**
 * 套用解包後的修正。刻意用「完整錨定文字」而不是 regex：上游改動 translator
 * 區塊時要立刻失敗，而不是默默 patch 到錯的地方。找不到錨點就 throw。
 */
async function applyPostExtractPatches(dir, pkg) {
  for (const patch of POST_EXTRACT_PATCHES[pkg] ?? []) {
    const path = join(dir, patch.file);
    let text;
    try {
      text = await readFile(path, 'utf8');
    } catch (error) {
      throw new Error(`post-extract patch: cannot read ${patch.file}: ${String(error)}`);
    }
    if (text.includes(patch.insert)) continue;
    const at = text.indexOf(patch.anchor);
    if (at < 0) {
      throw new Error(
        `post-extract patch: anchor not found in ${patch.file}: ${JSON.stringify(patch.anchor)}`,
      );
    }
    if (text.indexOf(patch.anchor, at + 1) >= 0) {
      throw new Error(`post-extract patch: anchor is not unique in ${patch.file}`);
    }
    await writeFile(
      path,
      text.slice(0, at + patch.anchor.length) + patch.insert + text.slice(at + patch.anchor.length),
    );
    console.log(`  ✎ patched ${patch.file}: inserted ${JSON.stringify(patch.insert.trim())}`);
  }
}

async function walk(dir, base = dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full, base)));
    else if (entry.isFile()) out.push(relative(base, full));
  }
  return out;
}

async function expectedFiles() {
  const list = [];
  for (const file of ENGINE.files) list.push(join(PUBLIC_ENGINE, file));
  list.push(join(PUBLIC_ENGINE, 'worker.js'));
  for (const [pkg, version] of Object.entries(SCHEMA_PACKAGES)) {
    const dir = join(PUBLIC_ENGINE, 'ime', pkg);
    if (!(await exists(dir))) return null;
    const files = await readdir(dir);
    if (files.length === 0) return null;
  }
  const manifestPath = join(PUBLIC_ENGINE, 'schema-manifest.json');
  if (!(await exists(manifestPath))) return null;
  list.push(manifestPath);
  for (const [name] of PRELUDE) list.push(join(PUBLIC_ENGINE, 'prelude', name));
  for (const [name] of SOURCES) list.push(join(PUBLIC_ENGINE, 'source', name));
  return list;
}

async function writeLock() {
  const lock = {
    generatedWith: 'scripts/prepare-engine.mjs',
    generatedAt: new Date().toISOString(),
    tarballs: {},
    files: {},
  };
  for (const [key, file] of [
    [`my-rime-${ENGINE.version}`, join(CACHE, `my-rime-${ENGINE.version}.tgz`)],
    ...Object.entries(SCHEMA_PACKAGES).map(([pkg, version]) => [
      `${pkg}-${version}`,
      join(CACHE, `${pkg}-${version}.tgz`),
    ]),
  ]) {
    lock.tarballs[key] = sha256(await readFile(file));
  }
  for (const relativePath of await walk(PUBLIC_ENGINE)) {
    if (GENERATED_ENGINE_FILES.has(relativePath)) continue;
    lock.files[relativePath] = sha256(await readFile(join(PUBLIC_ENGINE, relativePath)));
  }
  await writeFile(LOCK_PATH, `${JSON.stringify(lock, null, 2)}\n`);
  console.log(`wrote engine lock → ${relative(ROOT, LOCK_PATH)} (${Object.keys(lock.files).length} files)`);
}

async function main() {
  // `--force` 要能蓋過 `--if-missing`，否則 `pnpm engine:fetch --force` 會因為
  // 資產已存在而被跳過。
  if (IF_MISSING && !FORCE) {
    const files = await expectedFiles();
    if (files && (await Promise.all(files.map(exists))).every(Boolean)) {
      try {
        await verifyEngineTree();
        console.log('engine assets already present and verified; skipping');
        return;
      } catch (error) {
        console.warn(`engine assets failed verification (${String(error)}); rebuilding`);
        await rm(PUBLIC_ENGINE, { recursive: true, force: true });
        await mkdir(PUBLIC_ENGINE, { recursive: true });
      }
    }
  }

  if (FORCE) await rm(PUBLIC_ENGINE, { recursive: true, force: true });
  await mkdir(PUBLIC_ENGINE, { recursive: true });
  await mkdir(CACHE, { recursive: true });

  console.log(`Rime engine ${ENGINE.version}`);
  const engineTgz = await download(
    tarballUrl(ENGINE.name, ENGINE.version),
    join(CACHE, `my-rime-${ENGINE.version}.tgz`),
    `my-rime-${ENGINE.version}`,
  );
  const engineDir = await extract(engineTgz);
  for (const file of ENGINE.files) {
    await writeFile(join(PUBLIC_ENGINE, file), await readFile(join(engineDir, 'dist', file)));
  }

  await rm(join(PUBLIC_ENGINE, 'ime'), { recursive: true, force: true });

  console.log('Schema packs');
  for (const [pkg, version] of Object.entries(SCHEMA_PACKAGES)) {
    const tgz = await download(
      tarballUrl(`@rime-contrib/${pkg}`, version),
      join(CACHE, `${pkg}-${version}.tgz`),
      `${pkg}-${version}`,
    );
    const dir = await extract(tgz);
    const target = join(PUBLIC_ENGINE, 'ime', pkg);
    await copyDir(dir, target, { skipPackageJson: true });
    await applyPostExtractPatches(target, pkg);
  }

  console.log('Rime prelude + dictionary sources');
  for (const [name, url] of PRELUDE) {
    await download(url, join(PUBLIC_ENGINE, 'prelude', name), `prelude/${name}`);
  }
  for (const [name, url] of SOURCES) {
    await download(url, join(PUBLIC_ENGINE, 'source', name), `source/${name}`);
  }

  const workerSource = join(ROOT, 'src', 'engine', 'worker.js');
  if (!(await exists(workerSource))) throw new Error(`missing ${workerSource}`);
  await writeFile(join(PUBLIC_ENGINE, 'worker.js'), await readFile(workerSource));

  const schemas = {};
  for (const schema of SCHEMAS) {
    const seen = new Set();
    const files = [];
    for (const pkg of schema.packages) {
      const dir = join(PUBLIC_ENGINE, 'ime', pkg);
      for (const name of await walk(dir)) {
        const key = `${pkg}/${name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        files.push({ target: pkg, name });
      }
    }
    schemas[schema.id] = { name: schema.name, files };
  }

  const manifest = {
    engine: { name: ENGINE.name, version: ENGINE.version },
    generatedAt: new Date().toISOString(),
    schemas,
  };
  await writeFile(join(PUBLIC_ENGINE, 'schema-manifest.json'), JSON.stringify(manifest, null, 2));
  await writeFile(
    join(PUBLIC_ENGINE, 'THIRD_PARTY_NOTICES.txt'),
    [
      'Rime WebAssembly engine: @libreservice/my-rime (AGPL-3.0-or-later)',
      '  https://github.com/LibreService/my_rime',
      '  https://www.npmjs.com/package/@libreservice/my-rime',
      '',
      'Rime prelude: rime/rime-prelude (LGPL-3.0)',
      '  https://github.com/rime/rime-prelude',
      '',
      'Essay: rime/rime-essay (LGPL-3.0)',
      '  https://github.com/rime/rime-essay',
      '',
      'Pinyin presets: rime/rime-luna-pinyin (LGPL-3.0)',
      '  https://github.com/rime/rime-luna-pinyin',
      '',
      'Schema sources: rime/rime-luna-pinyin, rime-terra-pinyin, rime-quick, rime-stroke, rime-cangjie',
      '',
      'Schema data: @rime-contrib/* packages (core schemes are bundled; other schemes are downloaded on demand from jsDelivr)',
      '  https://github.com/rime/rime-luna-pinyin',
      '  https://github.com/rime/rime-terra-pinyin',
      '  https://github.com/rime/rime-quick',
      '  https://github.com/rime/rime-stroke',
      '  https://github.com/rime/rime-cantonese',
      '',
      'Per-package versions and licenses: THIRD_PARTY_LICENSES.md',
      'Full license texts: licenses/ (AGPL-3.0, LGPL-3.0, GPL-3.0, Apache-2.0, CC-BY-4.0)',
      '',
      'Liuyun is licensed AGPL-3.0-or-later; see LICENSE and NOTICE.',
      '',
    ].join('\n'),
  );

  const sizes = {};
  for (const path of [join(PUBLIC_ENGINE, 'rime.js'), join(PUBLIC_ENGINE, 'rime.wasm'), join(PUBLIC_ENGINE, 'rime.data')]) {
    sizes[relative(PUBLIC_ENGINE, path)] = (await stat(path)).size;
  }
  let schemaBytes = 0;
  for (const schema of SCHEMAS) {
    for (const file of schemas[schema.id].files) {
      schemaBytes += (await stat(join(PUBLIC_ENGINE, 'ime', file.target, file.name))).size;
    }
  }
  if (UPDATE_LOCK) {
    await writeLock();
  } else {
    await verifyEngineTree();
  }
  console.log('engine files:', sizes);
  console.log(`schema bytes (sum of schema file lists): ${schemaBytes}`);
  console.log('done →', PUBLIC_ENGINE);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
