#!/usr/bin/env node
/**
 * 產生簡體中文（zh-Hans）介面用的對照表：src/lib/i18n-zh-hans.ts
 *
 * 我們的介面文案是繁體（台灣用語），簡體版不需要另一份手寫字典：
 * 用 OpenCC 的 twp→cn（台灣正體 → 簡體，含用語轉換）在建置前產生靜態表，
 * 執行期只做字串比對與逐字替換，不需要把 OpenCC 的詞典打進擴充功能。
 *
 *   node scripts/gen-zh-hans.mjs           # 產生
 *   node scripts/gen-zh-hans.mjs --check   # 只檢查是否為最新（CI／prepare-build 會用）
 *
 * 依賴：opencc-js、typescript 只在產生時用到（devDependency）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as OpenCC from 'opencc-js';
import * as ts from 'typescript/ast';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputPath = path.join(repoRoot, 'src', 'lib', 'i18n-zh-hans.ts');
const checkOnly = process.argv.includes('--check');
const toSimplified = OpenCC.Converter({ from: 'twp', to: 'cn' });

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|html)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const files = [
  ...walk(path.join(repoRoot, 'src')),
  ...walk(path.join(repoRoot, 'entrypoints')),
].filter((file) => (
  file !== outputPath
  // 純資料（13k 字頻序），不是介面文案，不該進簡體字典。
  && file !== path.join(repoRoot, 'src', 'lib', 'cin-frequency.ts')
  // 簡→繁單字表同上：一萬多個字不是 UI 文案。
  && file !== path.join(repoRoot, 'src', 'lib', 's2t.ts')
  && fs.existsSync(file)
));

/**
 * 程式碼特徵。之前用跨行 regex 抓字串，會把整段原始碼（從某個引號到下一個
 * 引號）當成 key；改用 TypeScript AST 後只剩真正的字串常值，這裡再擋掉
 * 包裹 HTML／JS 的字串。
 */
const CODE_TOKEN =
  /=>|\b(?:function|const|let|var|return|import|export|throw|typeof|instanceof|undefined)\b|\bthis\.|\bnew\s+[A-Z]|<\/?[a-zA-Z][^>]*>/;

/**
 * 從模板字串切出來的 HTML／屬性殘片，不是文案。
 *
 * 模板字串一大段是 HTML，addLiteral 會再切出文字節點與可翻譯屬性；但有些
 * 靜態片段剛好落在屬性中間，例如 `" aria-label="從程式碼模式移除`、
 * `">來源指紋`、`aria-label="啟用`，或整串屬性 `disabled aria-disabled="true"
 * title="此方案未宣告這個選項"`。這些進字典只會變成垃圾 key（而且會把
 * translateText 的整句比對弄髒），所以在 isUiText 就先擋掉；屬性裡真正的
 * 文案仍會由 addLiteral／addExtracted 另行抽出。
 */
function isMarkupFragment(text) {
  // 完整屬性（title="…"、aria-label='…'）：這一整串是標記，不是句子。
  if (/(?:^|\s)[\w-]+\s*=\s*(?:"[^"]*"|'[^']*')/.test(text)) return true;
  // 從標籤邊界切出來的殘片：以 > " ' 開頭，或以 > " ' 結尾。
  if (/^[>"']|[>"']$/.test(text)) return true;
  // 只是一個屬性名開頭（aria-label=…、data-x=…）。
  if (/^[\w-]+\s*=\s*/.test(text)) return true;
  return false;
}

/** 這段字串像不像要給人看的介面文案（而不是程式碼／HTML 片段）。 */
function isUiText(value) {
  const text = value.trim();
  if (!text || !CJK.test(text)) return false;
  // 真正的介面句字都很短；超過就當成整段程式碼／文件。
  if (text.length > 300) return false;
  if (CODE_TOKEN.test(text)) return false;
  if (isMarkupFragment(text)) return false;
  // 程式碼的標點密度遠高於文案，例如一長串 { … }; 或 =>。
  if ((text.match(/[{};=<>[\]\\]/g) ?? []).length >= 6) return false;
  if (/[\r\n]/.test(text)) {
    // 多行字串多半是模板／程式碼；短的純文案才留。
    if (text.length > 120) return false;
    if ((text.match(/\n/g) ?? []).length > 2) return false;
    if (/^\s*[})\];]/m.test(text) || /[};{]\s*$/m.test(text)) return false;
  }
  return true;
}

const allLiterals = new Set();
const uiLiterals = new Set();

function addLiteral(value) {
  const text = value.trim();
  if (!text || !CJK.test(text)) return;
  allLiterals.add(text);
  if (isUiText(text)) uiLiterals.add(text);

  // 模板字串常常一大段就是 HTML；整段會被 isUiText 擋掉，但裡面的文字節點
  // 與可翻譯屬性才是真正的 UI 文案，這裡把它們抽出來（只處理已 parse 的
  // 字串值，不是掃原始碼）。
  for (const match of text.matchAll(/>([^<>]+)</g)) addExtracted(match[1]);
  for (const match of text.matchAll(/(?:placeholder|title|aria-label)="([^"]+)"/g)) addExtracted(match[1]);
}

function addExtracted(raw) {
  const text = raw.trim();
  if (!text || !CJK.test(text)) return;
  allLiterals.add(text);
  if (isUiText(text)) uiLiterals.add(text);
}

/**
 * 收集單一 TS 檔的字串常值（含模板字串的靜態片段）。
 *
 * TypeScript 7 的 compiler API 已移到 `typescript/ast`，預設匯出只剩版本資訊；
 * 這裡改用官方 scanner 逐個 token 掃描。模板插值結尾的 `}` 要用
 * `reScanTemplateToken` 重新讀成 TemplateMiddle／TemplateTail；在模板插值內
 * 出現的正規表達式（例如 /^0x[0-9a-f]{6}$/）也要先用 `reScanSlashToken` 讀成單一
 * token，否則其中的大括號會讓插值層數算錯。抽出結果與 AST 走訪相同。
 */
const REGEX_DISALLOWED_AFTER = new Set([
  ts.SyntaxKind.Identifier,
  ts.SyntaxKind.PrivateIdentifier,
  ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.BigIntLiteral,
  ts.SyntaxKind.StringLiteral,
  ts.SyntaxKind.NoSubstitutionTemplateLiteral,
  ts.SyntaxKind.RegularExpressionLiteral,
  ts.SyntaxKind.TemplateTail,
  ts.SyntaxKind.CloseParenToken,
  ts.SyntaxKind.CloseBracketToken,
  ts.SyntaxKind.CloseBraceToken,
  ts.SyntaxKind.ThisKeyword,
  ts.SyntaxKind.SuperKeyword,
  ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.FalseKeyword,
  ts.SyntaxKind.NullKeyword,
  ts.SyntaxKind.PlusPlusToken,
  ts.SyntaxKind.MinusMinusToken,
]);

function collectTsLiterals(file, add) {
  const source = fs.readFileSync(file, 'utf8');
  const scanner = ts.createScanner(true, ts.LanguageVariant.Standard, source);
  const templateBraceDepth = [];
  let previous = null;
  let token = scanner.scan();
  let guard = 0;
  while (token !== ts.SyntaxKind.EndOfFile) {
    if (++guard > source.length * 2 + 100) throw new Error(`scanner 沒有前進：${file}`);
    let rescan = null;
    if (
      (token === ts.SyntaxKind.SlashToken || token === ts.SyntaxKind.SlashEqualsToken)
      && !REGEX_DISALLOWED_AFTER.has(previous)
    ) {
      rescan = scanner.reScanSlashToken();
    } else if (token === ts.SyntaxKind.StringLiteral || token === ts.SyntaxKind.NoSubstitutionTemplateLiteral) {
      add(scanner.getTokenValue());
    } else if (token === ts.SyntaxKind.RegularExpressionLiteral) {
      // 正規表達式不是介面文案。
    } else if (token === ts.SyntaxKind.TemplateHead) {
      add(scanner.getTokenValue());
      templateBraceDepth.push(0);
    } else if (token === ts.SyntaxKind.OpenBraceToken && templateBraceDepth.length > 0) {
      templateBraceDepth[templateBraceDepth.length - 1]++;
    } else if (token === ts.SyntaxKind.CloseBraceToken && templateBraceDepth.length > 0) {
      if (templateBraceDepth[templateBraceDepth.length - 1] === 0) {
        // 這個 `}` 結束的是模板插值，不是普通區塊：讓 scanner 重新讀成模板片段。
        rescan = scanner.reScanTemplateToken(false);
        add(scanner.getTokenValue());
        if (rescan === ts.SyntaxKind.TemplateTail) templateBraceDepth.pop();
      } else {
        templateBraceDepth[templateBraceDepth.length - 1]--;
      }
    } else if (token === ts.SyntaxKind.TemplateTail) {
      add(scanner.getTokenValue());
      templateBraceDepth.pop();
    }
    previous = rescan ?? token;
    token = scanner.scan();
  }
}

// 1) TS 字串常值（含模板字串的靜態片段）
for (const file of files.filter((name) => name.endsWith('.ts'))) {
  collectTsLiterals(file, addLiteral);
}

// 2) HTML 的文字節點與可翻譯屬性
for (const file of files.filter((name) => name.endsWith('.html'))) {
  const source = fs.readFileSync(file, 'utf8');
  for (const match of source.matchAll(/>([^<>]+)</g)) {
    const text = match[1].trim();
    if (text && CJK.test(text)) {
      allLiterals.add(text);
      uiLiterals.add(text);
    }
  }
  for (const match of source.matchAll(/(?:placeholder|title|aria-label)="([^"]+)"/g)) {
    const text = match[1].trim();
    if (text && CJK.test(text)) {
      allLiterals.add(text);
      uiLiterals.add(text);
    }
  }
}

const phrases = {};
const charMap = {};

for (const literal of uiLiterals) {
  const converted = toSimplified(literal);
  if (converted && converted !== literal) phrases[literal] = converted;
}

// 逐字對照：直接轉單字最穩定（對齊整句會因為詞序／長度變化而錯位），
// 少數單字有語境差異（藉／乾／著）再用 EXCEPTIONS 覆寫。
//
// 逐字表只佔幾 KB，字集從所有含中文的字串收集（包含被 isUiText 擋掉的長句），
// 這樣動態文案或長段落至少還能逐字轉換。
const EXCEPTIONS = {
  藉: '借',
  乾: '干',
  著: '着',
  隻: '只',
  麼: '么',
  甚: '什',
};

const charSet = new Set();
for (const literal of allLiterals) for (const char of literal) if (CJK.test(char)) charSet.add(char);
for (const [from, to] of Object.entries(EXCEPTIONS)) charMap[from] = to;
for (const char of charSet) {
  const converted = toSimplified(char);
  if (converted.length === 1 && converted !== char && CJK.test(converted)) charMap[char] = converted;
}

const sortedPhrases = Object.fromEntries(Object.entries(phrases).sort(([a], [b]) => a.localeCompare(b, 'zh-Hant')));
const sortedChars = Object.fromEntries(Object.entries(charMap).sort(([a], [b]) => a.localeCompare(b, 'zh-Hant')));

const banner = `/**
 * 簡體中文（zh-Hans）介面對照表：由 \`node scripts/gen-zh-hans.mjs\` 產生，請不要手改。
 *
 * 來源是介面上的繁體文案，用 OpenCC（twp → cn）轉成簡體與大陸用語
 * （設定→设置、檔案→文件、資訊→信息、介面→界面……）。
 * 執行期只做「整句比對 + 逐字替換」，不需要把 OpenCC 詞典打進擴充功能。
 *
 * 重新產生：node scripts/gen-zh-hans.mjs
 */

/** 整句對照；key 是繁體原文（trim 後）。 */
export const ZH_HANS_PHRASES: Record<string, string> = ${JSON.stringify(sortedPhrases, null, 2)};

/** 逐字對照；用於有插值的動態文案（例如「3 個方案包」「第 2 頁」）。 */
export const ZH_HANS_CHARS: Record<string, string> = ${JSON.stringify(sortedChars, null, 2)};

/** 把繁體字串就地轉成簡體：先試整句，再逐字替換。 */
export function toSimplified(zhHant: string): string {
  const trimmed = zhHant.trim();
  const phrase = ZH_HANS_PHRASES[trimmed];
  if (phrase) return zhHant.replace(trimmed, phrase);
  let out = '';
  for (const char of zhHant) out += ZH_HANS_CHARS[char] ?? char;
  return out;
}
`;

if (checkOnly) {
  const existing = fs.existsSync(outputPath) ? fs.readFileSync(outputPath, 'utf8') : '';
  if (existing !== banner) {
    console.error('[zh-hans] i18n-zh-hans.ts 不是最新，請執行 node scripts/gen-zh-hans.mjs');
    process.exit(1);
  }
  console.log('[zh-hans] OK');
  process.exit(0);
}

fs.writeFileSync(outputPath, banner);
const size = Buffer.byteLength(banner);
console.log(
  `[zh-hans] ${Object.keys(sortedPhrases).length} 條整句、${Object.keys(sortedChars).length} 個字 → ${path.relative(repoRoot, outputPath)}（${(size / 1024).toFixed(1)} KB）`,
);
