/**
 * Lua 剔除政策的單元測試（src/lib/lua-policy.ts `applyLuaPolicy`）。
 *
 * 政策：從網路下載的自訂方案一律剔除 `.lua`；本機方案包（keepLua: true）保留。
 * 沒有「商店版／完整版」兩種行為。這條界線是 zip 匯入能帶 Lua 方言方案的前提。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyLuaPolicy } from '../../src/lib/lua-policy.ts';

const entries = [
  { file: 'luna_pinyin.schema.yaml' },
  { file: 'luna_pinyin.dict.yaml' },
  { file: 'lua/comment_filter.lua' },
];

test('網路下載方案：剔除 .lua 並回報被剔除的檔名', () => {
  const { kept, strippedLua } = applyLuaPolicy(entries);
  assert.deepEqual(kept.map((entry) => entry.file), ['luna_pinyin.schema.yaml', 'luna_pinyin.dict.yaml']);
  assert.deepEqual(strippedLua, ['lua/comment_filter.lua']);
});

test('本機方案包：保留 .lua', () => {
  const { kept, strippedLua } = applyLuaPolicy(entries, { keepLua: true });
  assert.equal(kept.length, 3);
  assert.deepEqual(strippedLua, []);
});

test('沒有任何 .lua 時不改變輸入', () => {
  const plain = [{ file: 'a.schema.yaml' }, { file: 'b.dict.yaml' }];
  const { kept, strippedLua } = applyLuaPolicy(plain);
  assert.deepEqual(kept, plain);
  assert.deepEqual(strippedLua, []);
});
