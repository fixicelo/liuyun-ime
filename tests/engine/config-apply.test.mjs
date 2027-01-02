/**
 * config-only 套用：字形（OpenCC）直接改 deployed schema，再叫引擎 reload，
 * 完全不跑 librime deploy。這條路徑是「套用字形」從 13 秒降到數十毫秒的關鍵。
 *
 * 執行：node --experimental-strip-types --test tests/engine/config-apply.test.mjs
 */
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, before, test } from 'node:test';
import { createEngine } from './harness.mjs';

// rime-config.ts 會 import schema-catalog.ts，後者用無副檔名的 './schema-packs'；
// Node 的 strip-types 不會自動補 .ts，這裡補一個解析 hook（與單元測試相同）。
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error?.code === 'ERR_MODULE_NOT_FOUND' && specifier.startsWith('.')) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw error;
    }
  },
});

const { parseDocument } = await import('yaml');
const { applyHanziFormToDeployedSchema } = await import('../../src/lib/rime-config.ts');

let engine;

before(async () => {
  engine = await createEngine();
  await engine.setSchema('luna_pinyin');
});

after(() => {
  engine?.dispose();
});

/** 送一串按鍵，空白上屏；回傳實際送出的文字。 */
async function commit(text) {
  await engine.call('process', { input: '{Escape}' });
  for (const char of text) await engine.call('process', { input: char });
  const result = await engine.call('process', { input: ' ' });
  return (result && result.committed) || '';
}

function simplificationIndex(content) {
  const doc = parseDocument(content);
  const switches = doc.get('switches');
  if (!switches || !Array.isArray(switches.items)) return null;
  const index = switches.items.findIndex((item) => item && item.get('name') === 'simplification');
  return index >= 0 ? index : null;
}

test('臺灣字形只改 deployed schema + reload，不 deploy 也會生效', async () => {
  const { content } = await engine.call('schemaYaml', { schemaId: 'luna_pinyin' });
  const index = simplificationIndex(content);
  assert.ok(index !== null, 'luna_pinyin 應該有 simplification switch');

  assert.equal(await commit('weile'), '爲了');

  const patched = applyHanziFormToDeployedSchema(content, 'tw', index);
  assert.match(patched, /opencc_config: t2tw\.json/);
  const result = await engine.call('applySchemaConfig', {
    schemaId: 'luna_pinyin',
    content: patched,
  });
  assert.deepEqual(result, { schema: 'luna_pinyin', reloaded: true });

  assert.equal(await commit('weile'), '為了');
});

test('切回繁體：移除 OpenCC 後恢復方案預設', async () => {
  const { content } = await engine.call('schemaYaml', { schemaId: 'luna_pinyin' });
  const index = simplificationIndex(content);
  const restored = applyHanziFormToDeployedSchema(content, 'trad', index);
  assert.doesNotMatch(restored, /opencc_config: t2tw\.json/);
  await engine.call('applySchemaConfig', { schemaId: 'luna_pinyin', content: restored });
  assert.equal(await commit('weile'), '爲了');
});

test('deploy 過的使用者 build/ 仍然可以 config-only 套用', async () => {
  // 真的跑一次 deploy，讓 /rime/build 出現完整產物；librime 之後會優先讀它。
  await engine.deploy();
  await engine.setSchema('luna_pinyin');
  assert.equal(await commit('weile'), '爲了');

  const { content } = await engine.call('schemaYaml', { schemaId: 'luna_pinyin' });
  const index = simplificationIndex(content);
  const patched = applyHanziFormToDeployedSchema(content, 'tw', index);
  await engine.call('applySchemaConfig', { schemaId: 'luna_pinyin', content: patched });
  assert.equal(await commit('weile'), '為了');
});
