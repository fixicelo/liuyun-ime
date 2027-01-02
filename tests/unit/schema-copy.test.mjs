/**
 * 方案文案的用字檢查：介面是繁體中文，方案清單又是 popup 最先看到的內容，
 * 所以 label／hint／tag／description 不該混入簡化字（例如「五笔86」）。
 * 方案名稱本身是資料，但資料的「外框文字」必須和介面一致。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SCHEMA_CATALOG } from '../../src/lib/schema-packs.ts';

// 只列「繁體介面不可能出現」的簡化字，避免把臺／台、裡／里這類通用字誤判。
const SIMPLIFIED_ONLY =
  /[笔简仓颉体这为语词汉线网页击码龙际标号转写吴苏读说时间开关闭启动选择记录载图键盘鼠备换复杂钟础据库权问题]/;

test('方案清單的文案沒有混入簡化字', () => {
  const offenders = [];
  for (const schema of SCHEMA_CATALOG) {
    for (const field of ['label', 'hint', 'tag', 'description']) {
      const text = schema[field];
      const hit = text.match(SIMPLIFIED_ONLY);
      if (hit) offenders.push(`${schema.id}.${field}: ${text}（${hit[0]}）`);
    }
  }
  assert.deepEqual(offenders, []);
});
