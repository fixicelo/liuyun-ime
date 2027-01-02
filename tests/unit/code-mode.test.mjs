/**
 * 程式碼模式：網站清單由使用者擁有（預設只負責第一次填入）。
 * 執行：node --experimental-strip-types --test tests/unit/code-mode.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CODE_EDITOR_HOSTS, isCodeModeHost } from '../../src/lib/code-mode.ts';

test('清單裡的主機（含子網域）才是程式碼模式', () => {
  const settings = { codeModeSites: ['vscode.dev'] };
  assert.equal(isCodeModeHost('vscode.dev', settings), true);
  assert.equal(isCodeModeHost('abc.vscode.dev', settings), true);
  assert.equal(isCodeModeHost('github.dev', settings), false);
});

test('清單是使用者擁有的：清空就全部關閉', () => {
  assert.equal(isCodeModeHost('vscode.dev', { codeModeSites: [] }), false);
});

test('可以加入非預設網站', () => {
  const settings = { codeModeSites: ['codepen.io'] };
  assert.equal(isCodeModeHost('codepen.io', settings), true);
  assert.equal(isCodeModeHost('www.codepen.io', settings), true);
});

test('預設清單只是第一次填入的種子，不是硬性規則', () => {
  assert.ok(CODE_EDITOR_HOSTS.includes('vscode.dev'));
  const withoutDefaults = { codeModeSites: ['example.com'] };
  assert.equal(isCodeModeHost('vscode.dev', withoutDefaults), false);
});
