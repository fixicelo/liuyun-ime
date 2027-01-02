import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

/** 取出 YAML 裡某個頂層鍵的區塊（到下一個頂層鍵為止）。 */
function topLevelBlock(yaml, key) {
  const lines = yaml.split('\n');
  const start = lines.indexOf(`${key}:`);
  assert.ok(start >= 0, `找不到 ${key}:`);
  const block = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line && !/^[ \t]/.test(line)) break;
    block.push(line);
  }
  return block.join('\n');
}

test('prepare-engine 會下載並鎖定 pinyin.yaml', async () => {
  const script = await readFile(new URL('../../scripts/prepare-engine.mjs', import.meta.url), 'utf8');
  assert.match(script, /pinyin\.yaml/);
  assert.match(script, /rime-luna-pinyin/);
  const lock = JSON.parse(await readFile(new URL('../../scripts/engine-lock.json', import.meta.url), 'utf8'));
  assert.match(lock.files['prelude/pinyin.yaml'] ?? '', /^[0-9a-f]{64}$/);
});

test('已準備的 pinyin.yaml 含官方模糊音 __patch 資料（未準備時跳過）', async (t) => {
  let yaml;
  try {
    yaml = await readFile(new URL('../../public/engine/prelude/pinyin.yaml', import.meta.url), 'utf8');
  } catch {
    t.skip('public/engine 尚未由 prepare-engine 產生');
    return;
  }
  assert.match(yaml, /^zh_z_bufen:/m);
  assert.match(yaml, /pinyin:\/zh_z_bufen/);
});

test('worker 的 seedPrelude 會把 pinyin.yaml 寫進共享目錄', async () => {
  const worker = await readFile(new URL('../../src/engine/worker.js', import.meta.url), 'utf8');
  assert.match(worker, /'pinyin\.yaml'/);
});

// luna_pinyin、luna_pinyin_fluency、luna_quanpin 共用 translator/dictionary:
// luna_pinyin。fluency 若沒有自己的 translator/prism，部署時會用未套 custom
// patch 的 algebra 重建並覆寫 luna_pinyin.prism.bin，讓使用者的模糊音失效。
test('內建 luna_pinyin_fluency 宣告自己的 translator/prism（未準備時跳過）', async (t) => {
  let yaml;
  try {
    yaml = await readFile(
      new URL('../../public/engine/ime/luna-pinyin/luna_pinyin_fluency.schema.yaml', import.meta.url),
      'utf8',
    );
  } catch {
    t.skip('public/engine 尚未由 prepare-engine 產生');
    return;
  }
  const translator = topLevelBlock(yaml, 'translator');
  assert.match(translator, /^\s+dictionary: luna_pinyin\s*$/m);
  assert.match(translator, /^\s+prism: luna_pinyin_fluency\s*$/m);
});

test('prepare-engine 解包後會補上 fluency prism（避免 --force 被上游覆蓋）', async () => {
  const script = await readFile(new URL('../../scripts/prepare-engine.mjs', import.meta.url), 'utf8');
  assert.match(script, /luna_pinyin_fluency\.schema\.yaml/);
  assert.match(script, /prism: luna_pinyin_fluency/);
  // 必須在 copyDir 之後實際呼叫，而不是只宣告常數。
  assert.match(script, /applyPostExtractPatches\(target, pkg\)/);
  assert.match(script, /anchor not found/);
});

test('engine-lock 的 fluency schema 雜湊與實際檔案一致（未準備時跳過）', async (t) => {
  const key = 'ime/luna-pinyin/luna_pinyin_fluency.schema.yaml';
  const lock = JSON.parse(await readFile(new URL('../../scripts/engine-lock.json', import.meta.url), 'utf8'));
  let buffer;
  try {
    buffer = await readFile(new URL(`../../public/engine/${key}`, import.meta.url));
  } catch {
    t.skip('public/engine 尚未由 prepare-engine 產生');
    return;
  }
  assert.match(lock.files[key] ?? '', /^[0-9a-f]{64}$/);
  assert.equal(lock.files[key], createHash('sha256').update(buffer).digest('hex'));
});
