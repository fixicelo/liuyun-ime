// schema-store 開庫錯誤分類的回歸測試。
//
// openDb 的復原策略完全由 classifyOpenDbError 決定：回 'reopen' 的錯誤走
// 「刪庫重建」一次性重試，其餘一律 fail。把某個 DOMException 名字放進
// reopen 清單等於授權刪掉使用者的方案資料——這裡用矩陣固定每一項歸類。
//
// schema-store.ts 不 import 任何東西，不需要 resolve hooks 或 chrome 替身。
//
// 執行：node --experimental-strip-types --test tests/unit/schema-store.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  classifyOpenDbError,
  resetSchemaStoreForTest,
} from '../../src/lib/schema-store.ts';

const err = (name) => ({ name });

test('classifyOpenDbError：結構性損壞可刪庫重建，容量／權限絕不刪', () => {
  // reopen：這些代表庫的結構或狀態壞了，刪掉重建是標準復原。
  for (const name of ['InvalidStateError', 'UnknownError', 'DataError', 'InternalError', 'VersionError']) {
    assert.equal(classifyOpenDbError(err(name)), 'reopen', `${name} 應可刪庫重建`);
  }
  // fail：容量滿／權限拒絕刪了也不會好，刪庫只會白白丟資料。
  for (const name of ['QuotaExceededError', 'SecurityError', 'NotFoundError', 'AbortError']) {
    assert.equal(classifyOpenDbError(err(name)), 'fail', `${name} 不得刪庫`);
  }
});

test('classifyOpenDbError：非 DOMException 或缺 name 時 fail（deny-by-default）', () => {
  assert.equal(classifyOpenDbError(new Error('x')), 'fail');
  assert.equal(classifyOpenDbError({}), 'fail');
  assert.equal(classifyOpenDbError({ name: '' }), 'fail');
  assert.equal(classifyOpenDbError(null), 'fail');
  assert.equal(classifyOpenDbError(undefined), 'fail');
  // name 只是恰好同名的字串屬性——分類看的是可觀測行為，不靠 instanceof。
  assert.equal(classifyOpenDbError({ name: 'InvalidStateError' }), 'reopen');
});

test('resetSchemaStoreForTest：可安全呼叫，不丟例外', async () => {
  await resetSchemaStoreForTest();
});
