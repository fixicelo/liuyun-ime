/**
 * custom_phrase.txt 的純解析／序列化（src/lib/phrases.ts）。
 *
 * 重點回歸：
 * - 註解、空行、格式錯誤的行在 round-trip 後原樣保留。
 * - CRLF、多個 TAB、空白碼、重複詞的邊界行為。
 * - 視覺化列表的 append／update／delete 不會靜默吃掉其他行。
 *
 * 執行：node --experimental-strip-types --test tests/unit/phrases.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appendPhrase,
  deletePhrase,
  duplicateTermCounts,
  normalizePhraseText,
  parsePhraseDocument,
  serializePhraseDocument,
  updatePhrase,
  validatePhraseFields,
} from '../../src/lib/phrases.ts';

const SAMPLE = [
  '# 自訂短語',
  '',
  '輸入法\trime',
  '瀏覽器\tliulanqi',
  '# 下面這行故意壞掉',
  '壞行沒有 TAB',
  '詞\t\t空白碼',
  '',
].join('\n');

test('解析：詞／碼、註解、空行與錯誤行分開，筆數只算有效短語', () => {
  const doc = parsePhraseDocument(SAMPLE);
  assert.equal(doc.count, 2);
  assert.equal(doc.ok, false);
  assert.equal(doc.errors.length, 2);
  assert.deepEqual(
    doc.entries.map((entry) => [entry.line, entry.term, entry.code]),
    [
      [3, '輸入法', 'rime'],
      [4, '瀏覽器', 'liulanqi'],
    ],
  );
  assert.equal(doc.error, '第 6 行格式應為「詞<TAB>碼」');
  assert.deepEqual(
    doc.lines.map((line) => line.kind),
    ['comment', 'blank', 'phrase', 'phrase', 'comment', 'invalid', 'invalid', 'blank'],
  );
});

test('round-trip：註解、空行、錯誤行原樣保留（LF）', () => {
  const doc = parsePhraseDocument(SAMPLE);
  assert.equal(serializePhraseDocument(doc), SAMPLE);
});

test('round-trip：CRLF 正規化後不再有 \\r，序列化為 LF', () => {
  const crlf = '# 標題\r\n詞\tci\r\n\r\n第二\tcode2\r\n';
  const doc = parsePhraseDocument(crlf);
  assert.equal(doc.text.includes('\r'), false);
  assert.equal(doc.count, 2);
  assert.deepEqual(
    doc.entries.map((entry) => [entry.term, entry.code]),
    [['詞', 'ci'], ['第二', 'code2']],
  );
  assert.equal(normalizePhraseText(crlf), doc.text);
  assert.equal(serializePhraseDocument(doc), '# 標題\n詞\tci\n\n第二\tcode2\n');
  // 再解析一次仍然穩定。
  assert.equal(serializePhraseDocument(parsePhraseDocument(doc.text)), doc.text);
});

test('多個 TAB：第三欄之後原樣保留，編輯時不會消失', () => {
  const doc = parsePhraseDocument('詞\tci\t5\t備註');
  assert.equal(doc.count, 1);
  assert.deepEqual(doc.entries[0].extra, ['5', '備註']);

  const edited = updatePhrase('詞\tci\t5\t備註', 1, '新詞', 'xin');
  assert.equal(edited.ok, true);
  assert.equal(edited.text, '新詞\txin\t5\t備註');
});

test('多個 TAB 但碼是空白：格式錯誤，不算進筆數', () => {
  const doc = parsePhraseDocument('詞\t\t碼');
  assert.equal(doc.count, 0);
  assert.equal(doc.ok, false);
  assert.equal(doc.error, '第 1 行格式應為「詞<TAB>碼」');
});

test('空白碼、只有詞、只有 TAB 都是錯誤行且原樣保留', () => {
  for (const source of ['詞\t', '詞', '\t碼', '\t', '   ']) {
    const doc = parsePhraseDocument(source);
    assert.equal(doc.count, 0, JSON.stringify(source));
    assert.equal(doc.ok, source.trim() === '', JSON.stringify(source));
    assert.equal(serializePhraseDocument(doc), source);
  }
  const blank = parsePhraseDocument('   ');
  assert.equal(blank.lines[0].kind, 'blank');
});

test('重複詞：每一條都保留，duplicateTermCounts 標出次數', () => {
  const doc = parsePhraseDocument('好\thao\n好\thao2\n好\thao\n别的\tde');
  assert.equal(doc.count, 4);
  assert.deepEqual(
    doc.entries.map((entry) => entry.code),
    ['hao', 'hao2', 'hao', 'de'],
  );
  const counts = duplicateTermCounts(doc.entries);
  assert.equal(counts.get('好'), 3);
  assert.equal(counts.get('别的'), 1);
});

test('append：空文件只寫一行；有內容時接在最後，不改註解與結尾換行', () => {
  const empty = appendPhrase('', '詞', 'ci');
  assert.equal(empty.ok, true);
  assert.equal(empty.text, '詞\tci');

  const withComment = appendPhrase('# 註解\n', '詞', 'ci');
  assert.equal(withComment.ok, true);
  assert.equal(withComment.text, '# 註解\n詞\tci');

  const withTrailingBlank = appendPhrase('舊\tjiu\n\n', '新', 'xin');
  assert.equal(withTrailingBlank.ok, true);
  assert.equal(withTrailingBlank.text, '舊\tjiu\n\n新\txin');
  assert.equal(withTrailingBlank.document.count, 2);
});

test('append 驗證：詞／碼必填、詞不能 # 開頭、不能有 TAB／換行', () => {
  assert.equal(validatePhraseFields('', 'ci'), '詞不能空白');
  assert.equal(validatePhraseFields('詞', '  '), '碼不能空白');
  assert.equal(validatePhraseFields('#詞', 'ci'), '詞不能以 # 開頭，會被當成註解');
  assert.equal(validatePhraseFields('詞\t詞', 'ci'), '詞不能包含 TAB 或換行');
  assert.equal(validatePhraseFields('詞', 'ci\nci'), '碼不能包含 TAB 或換行');
  assert.equal(validatePhraseFields(' 詞 ', ' ci '), null);

  const bad = appendPhrase(SAMPLE, '', 'ci');
  assert.equal(bad.ok, false);
  assert.equal(bad.error, '詞不能空白');
  assert.equal(bad.document.text, SAMPLE, '驗證失敗不能改動文件');
});

test('append 不會靜默刪掉格式錯誤的行', () => {
  const source = '# 註解\n壞行\n好\thao\n';
  const result = appendPhrase(source, '新', 'xin');
  assert.equal(result.ok, true);
  assert.equal(result.text, '# 註解\n壞行\n好\thao\n新\txin');
  assert.equal(result.document.errors.length, 1);
  assert.equal(result.document.count, 2);
});

test('update：只改指定短語行，註解／空行／錯誤行與其他短語不動', () => {
  const result = updatePhrase(SAMPLE, 3, '輸入法2', 'rime2');
  assert.equal(result.ok, true);
  assert.equal(
    result.text,
    SAMPLE.replace('輸入法\trime', '輸入法2\trime2'),
  );
  assert.equal(result.document.count, 2);
  assert.equal(result.document.errors.length, 2);
});

test('update：不能指定註解、空行或錯誤行', () => {
  assert.equal(updatePhrase(SAMPLE, 1, '詞', 'ci').ok, false);
  assert.equal(updatePhrase(SAMPLE, 2, '詞', 'ci').ok, false);
  assert.equal(updatePhrase(SAMPLE, 6, '詞', 'ci').ok, false);
  assert.equal(updatePhrase(SAMPLE, 999, '詞', 'ci').ok, false);
  // 驗證錯誤優先回報，且文件不變。
  const bad = updatePhrase(SAMPLE, 3, '', 'ci');
  assert.equal(bad.ok, false);
  assert.equal(bad.error, '詞不能空白');
  assert.equal(bad.document.text, SAMPLE);
});

test('delete：只刪指定的短語行，其他行原樣保留；刪光後是空字串', () => {
  const result = deletePhrase(SAMPLE, 4);
  assert.equal(result.ok, true);
  assert.equal(result.text, SAMPLE.replace('瀏覽器\tliulanqi\n', ''));
  assert.equal(result.document.count, 1);
  assert.equal(result.document.errors.length, 2);

  assert.equal(deletePhrase(SAMPLE, 1).ok, false, '不能刪註解');
  assert.equal(deletePhrase(SAMPLE, 6).ok, false, '不能刪錯誤行');
  assert.equal(deletePhrase('詞\tci', 1).text, '');
});

test('解析結果回報錯誤字串與有效筆數', () => {
  assert.deepEqual(
    (({ ok, count }) => ({ ok, count }))(parsePhraseDocument('詞\tci\n好\thao')),
    { ok: true, count: 2 },
  );
  const invalid = parsePhraseDocument('詞\tci\n壞行');
  assert.equal(invalid.ok, false);
  assert.equal(invalid.count, 1);
  assert.equal(invalid.error, '第 2 行格式應為「詞<TAB>碼」');
  assert.equal(parsePhraseDocument('# 只有註解\n').count, 0);
});

test('前後空白：詞／碼 trim 後顯示，但未編輯的行仍原樣 round-trip', () => {
  const source = '  詞  \t  ci  \n';
  const doc = parsePhraseDocument(source);
  assert.equal(doc.count, 1);
  assert.equal(doc.entries[0].term, '詞');
  assert.equal(doc.entries[0].code, 'ci');
  assert.equal(serializePhraseDocument(doc), source);

  const edited = updatePhrase(source, 1, '新詞', 'xin');
  assert.equal(edited.text, '新詞\txin\n');
});
