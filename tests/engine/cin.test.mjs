/**
 * .cin 匯入的引擎層測試：真的用 librime 編譯產生的 schema/dict，再按鍵查候選。
 * 不開 Chrome，也不需要網路。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cinToRimeFiles } from '../../src/lib/cin-import.ts';
import { createEngine } from './harness.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.join(here, '../fixtures/cin/qcode-sample.cin');

let engine;
let imported;
let deploy;

before(async () => {
  imported = cinToRimeFiles(fs.readFileSync(fixture), 'qcode-sample.cin', 'test fixture');
  engine = await createEngine();
  deploy = await engine.call('installCustomSource', {
    groups: [{
      files: imported.files,
      schemas: [{ id: imported.schemaId, name: imported.name }],
    }],
  });
  await engine.setSchema(imported.schemaId);
});

after(() => {
  engine?.dispose();
});

async function typeKeys(keys) {
  await engine.call('process', { input: '{Escape}' }).catch(() => undefined);
  let last = null;
  for (const key of keys) last = await engine.call('process', { input: key });
  return {
    ...last,
    candidates: (last?.candidates ?? []).map((candidate) => (
      typeof candidate === 'string' ? candidate : candidate?.text
    )),
  };
}

test('部署成功並登記匯入的方案', () => {
  assert.equal(deploy.status, 'success');
  assert.deepEqual(deploy.schemas, [{ id: 'cin_qcode', name: '快碼' }]);
  assert.ok(engine.exists('/rime/build/cin_qcode.table.bin'));
  assert.ok(engine.exists('/rime/build/cin_qcode.prism.bin'));
});

test('字母、數字與標點編碼都打得出候選', async () => {
  assert.equal((await typeKeys(['[', 'n'])).candidates[0], 'Π');
  assert.equal((await typeKeys(['.', '1', '.'])).candidates[0], '÷');
  assert.equal((await typeKeys(['=', '-'])).candidates[0], '±');
  assert.equal((await typeKeys(['h', '7'])).candidates[0], '巷');
  assert.equal((await typeKeys(['1'])).candidates[0], '一');
  assert.equal((await typeKeys([','])).candidates[0], '‧');
  assert.equal((await typeKeys(['a', 'b', 'c'])).candidates[0], '仍然');
});

test('數字是編碼鍵時，Shift+2 選第二個候選', async () => {
  const menu = await typeKeys(['h', '7']);
  assert.deepEqual(menu.selectLabels, ['!', '@', '#', '$', '%', '^', '&', '*', '(', ')']);
  assert.deepEqual(menu.candidates.slice(0, 2), ['巷', '芑']);
  const first = await typeKeys(['h', '7', '{Shift+1}']);
  assert.equal(first.committed, '巷');
  const picked = await typeKeys(['1', ']', '[', '{Shift+2}']);
  assert.equal(picked.committed, 'ⅰ');
});
