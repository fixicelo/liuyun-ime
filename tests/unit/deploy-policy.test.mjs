import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canApplyConfigWithoutDeploy, needsFullDeploy } from '../../src/lib/deploy-policy.ts';

const base = {
  pageSize: 5,
  digitSeparatorAscii: false,
  showSpellingHints: true,
  hanziforms: 'trad',
};

test('pageSize／schema_list 類變更不需要 deploy', () => {
  assert.equal(needsFullDeploy({ ...base, pageSize: 9 }, base, false, false), false);
});

test('baseline 未建立時保守 deploy', () => {
  assert.equal(needsFullDeploy(base, null, false, false), true);
});

test('數字後標點與拼音提示需要 deploy', () => {
  assert.equal(needsFullDeploy({ ...base, digitSeparatorAscii: true }, base, false, false), true);
  assert.equal(needsFullDeploy({ ...base, showSpellingHints: false }, base, false, false), true);
});

test('trad↔simp 不需要 deploy；臺灣／香港的 OpenCC 需要', () => {
  assert.equal(needsFullDeploy({ ...base, hanziforms: 'simp' }, base, false, false), false);
  assert.equal(needsFullDeploy({ ...base, hanziforms: 'tw' }, base, false, false), true);
  assert.equal(needsFullDeploy({ ...base, hanziforms: 'trad' }, { ...base, hanziforms: 'hk' }, false, false), true);
});

test('短語或曾托管短語需要 deploy', () => {
  assert.equal(needsFullDeploy(base, base, true, false), true);
  assert.equal(needsFullDeploy(base, base, false, true), true);
});

test('字形（含臺灣／香港）可以 config-only 套用，不必重編字典', () => {
  assert.equal(canApplyConfigWithoutDeploy(base, base, false, false), true);
  assert.equal(canApplyConfigWithoutDeploy({ ...base, hanziforms: 'tw' }, base, false, false), true);
  assert.equal(canApplyConfigWithoutDeploy({ ...base, hanziforms: 'hk' }, base, false, false), true);
  assert.equal(
    canApplyConfigWithoutDeploy({ ...base, hanziforms: 'trad' }, { ...base, hanziforms: 'hk' }, false, false),
    true,
  );
  // pageSize 也是 config-only。
  assert.equal(canApplyConfigWithoutDeploy({ ...base, pageSize: 9 }, base, false, false), true);
});

test('config-only 不適用：baseline 未建立、拼音提示、數字後標點、短語', () => {
  assert.equal(canApplyConfigWithoutDeploy(base, null, false, false), false);
  assert.equal(canApplyConfigWithoutDeploy({ ...base, showSpellingHints: false }, base, false, false), false);
  assert.equal(canApplyConfigWithoutDeploy({ ...base, digitSeparatorAscii: true }, base, false, false), false);
  assert.equal(canApplyConfigWithoutDeploy(base, base, true, false), false);
  assert.equal(canApplyConfigWithoutDeploy(base, base, false, true), false);
});

test('canApplyConfigWithoutDeploy：baseline 未建立時不能跳過', () => {
  assert.equal(canApplyConfigWithoutDeploy(base, null, false, false), false);
});

test('canApplyConfigWithoutDeploy：數字後標點與拼音提示不能跳過', () => {
  assert.equal(canApplyConfigWithoutDeploy({ ...base, digitSeparatorAscii: true }, base, false, false), false);
  assert.equal(canApplyConfigWithoutDeploy({ ...base, showSpellingHints: false }, base, false, false), false);
});

test('canApplyConfigWithoutDeploy：短語或托管短語不能跳過', () => {
  assert.equal(canApplyConfigWithoutDeploy(base, base, true, false), false);
  assert.equal(canApplyConfigWithoutDeploy(base, base, false, true), false);
});

test('canApplyConfigWithoutDeploy：pageSize 與字形可以只改設定、不重編', () => {
  assert.equal(canApplyConfigWithoutDeploy({ ...base, pageSize: 9 }, base, false, false), true);
  assert.equal(canApplyConfigWithoutDeploy({ ...base, hanziforms: 'tw' }, base, false, false), true);
  assert.equal(canApplyConfigWithoutDeploy(base, base, false, false), true);
});
