#!/usr/bin/env node
/**
 * 由 web/i18n-en.json 產生官網用的 zh-Hans 對照表。
 *
 * 英文由人手譯；繁體→簡體用 OpenCC（twp → cn）預先算好，
 * 執行時只需查表，不必把 OpenCC 詞典帶到瀏覽器。
 *
 * 重新產生：node scripts/gen-web-i18n.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as OpenCC from 'opencc-js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const write = (file, text) => fs.writeFileSync(path.join(root, file), text);

const english = JSON.parse(read('web/i18n-en.json'));
const toSimplified = OpenCC.Converter({ from: 'twp', to: 'cn' });

const phrases = {};
const chars = {};
const charSeen = new Set();

function addChars(text) {
  for (const ch of text) {
    if (!/\p{Script=Han}/u.test(ch) || charSeen.has(ch)) continue;
    charSeen.add(ch);
    const simplified = toSimplified(ch);
    if (simplified !== ch) chars[ch] = simplified;
  }
}

for (const source of Object.keys(english)) {
  addChars(source);
  const simplified = toSimplified(source);
  if (simplified !== source) phrases[source] = simplified;
}

// 動態組出來嘅句子唔在字典；逐字表至少可以覆蓋呢啲新字。
for (const file of ['web/index.html', 'web/converter.html', 'web/theme.js']) {
  addChars(read(file));
  addChars(read('web/i18n-en.json'));
}

const data = { en: english, hans: { phrases, chars } };
write(
  'web/i18n-data.js',
  '/* 由 scripts/gen-web-i18n.mjs 產生；請改 web/i18n-en.json 再重新產生。 */\n' +
    'window.LIUYUN_I18N_DATA = ' + JSON.stringify(data) + ';\n'
);
console.log(`web/i18n-data.js：${Object.keys(english).length} 句英文、${Object.keys(phrases).length} 句簡體、${Object.keys(chars).length} 個簡體字。`);
