// 移除問卷：URL 要是 HTTPS 的 Google Form，而且要經 runtime.setUninstallURL 註冊。
// 這裡不啟動瀏覽器，只驗 helper 的防禦性與 background 真的有呼叫。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const { UNINSTALL_SURVEY_URL, registerUninstallSurvey } = await import('../../src/lib/uninstall-survey.ts');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('移除問卷連結是 HTTPS 的 Google Form', () => {
  const url = new URL(UNINSTALL_SURVEY_URL);
  assert.equal(url.protocol, 'https:');
  assert.equal(url.hostname, 'docs.google.com');
  assert.match(url.pathname, /^\/forms\/d\/e\/.+\/viewform$/);
});

test('registerUninstallSurvey 會把問卷網址交給 runtime', () => {
  const seen = [];
  registerUninstallSurvey((url) => {
    seen.push(url);
  });
  assert.deepEqual(seen, [UNINSTALL_SURVEY_URL]);
});

test('registerUninstallSurvey 在 API 缺失或失敗時不會拋出錯誤', async () => {
  assert.doesNotThrow(() => registerUninstallSurvey(undefined));
  assert.doesNotThrow(() =>
    registerUninstallSurvey(() => {
      throw new Error('no api');
    }),
  );
  assert.doesNotThrow(() =>
    registerUninstallSurvey(() => Promise.reject(new Error('nope'))),
  );
  await new Promise((resolve) => setTimeout(resolve, 0)); // 讓 rejection 被 catch 收掉
});

test('background 在啟動時註冊移除問卷', () => {
  const source = fs.readFileSync(path.join(root, 'entrypoints/background.ts'), 'utf8');
  assert.match(source, /registerUninstallSurvey\(browser\.runtime\.setUninstallURL/);
});
