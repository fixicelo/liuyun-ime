/**
 * 候選窗主題的匯出／匯入要能 round-trip。
 * 執行：node --experimental-strip-types --test tests/unit/candidate-theme.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  DEFAULT_CANDIDATE_THEME,
  candidateThemeToBrowserYaml,
  candidateThemeToRimeYaml,
  hexToRime,
  normalizeCandidateTheme,
  parseBrowserThemeYaml,
  parseCandidateThemeYaml,
  resolvePalette,
  rimeToColor,
  sanitizeFontFamily,
} from '../../src/lib/candidate-theme.ts';

test('匯出的 YAML 可以原樣匯入：顏色、字體、圓角、行距都保留', () => {
  const source = normalizeCandidateTheme({
    ...DEFAULT_CANDIDATE_THEME,
    overrides: { back: '#123456', text: '#abcdef' },
    fontFamily: 'Georgia, serif',
    radius: 12,
    spacing: 6,
  });
  const imported = parseCandidateThemeYaml(candidateThemeToRimeYaml(source));
  assert.equal(imported.error, undefined);
  assert.ok(imported.theme);
  assert.equal(imported.theme.fontFamily, 'Georgia, serif');
  assert.equal(imported.theme.radius, 12);
  assert.equal(imported.theme.spacing, 6);
  assert.equal(imported.theme.overrides.back, '#123456');
  assert.equal(imported.theme.overrides.text, '#abcdef');
});

test('桌面版寫法 style/font_face、style/line_spacing 也讀得到', () => {
  const imported = parseCandidateThemeYaml(`
patch:
  style/color_scheme: custom
  style/font_face: "PingFang TC"
  style/corner_radius: 8
  style/line_spacing: 4
  preset_color_schemes:
    custom:
      back_color: 0xff202020
      text_color: 0xfff0f0f0
`);
  assert.equal(imported.error, undefined);
  assert.ok(imported.theme);
  assert.equal(imported.theme.fontFamily, 'PingFang TC');
  assert.equal(imported.theme.radius, 8);
  assert.equal(imported.theme.spacing, 4);
  assert.equal(imported.theme.overrides.back, '#202020');
  assert.equal(imported.theme.overrides.text, '#f0f0f0');
  // 只有一組 scheme：深色沿用 overrides，不要多塞一組相同的 overridesDark。
  assert.equal(imported.theme.overridesDark, undefined);
});

test('匯入後套用到目前主題：匯入的顏色優先', () => {
  const imported = parseCandidateThemeYaml('patch: { back_color: 0xff332211 }');
  assert.ok(imported.theme);
  const merged = normalizeCandidateTheme({
    ...DEFAULT_CANDIDATE_THEME,
    overrides: { ...DEFAULT_CANDIDATE_THEME.overrides, ...imported.theme.overrides },
  });
  assert.equal(resolvePalette(merged, 'light').back, '#112233');
});

test('舊格式：沒有 preset_color_schemes 時整份文件掃成一組 overrides', () => {
  const imported = parseCandidateThemeYaml(`
back_color: 0xff332211
text_color: 0xff000000
`);
  assert.equal(imported.error, undefined);
  assert.ok(imported.theme);
  assert.equal(imported.theme.overrides.back, '#112233');
  assert.equal(imported.theme.overrides.text, '#000000');
  assert.equal(imported.theme.overridesDark, undefined);
});

/* ── 瀏覽器外觀檔（完整設定，不是 Rime 格式） ───────────────────── */

test('瀏覽器外觀檔：preset、陰影、字體、圓角、行距、顏色都能 round-trip', () => {
  const source = normalizeCandidateTheme({
    preset: 'ink',
    overrides: { back: '#102030', text: '#f0f0f0' },
    fontFamily: 'Georgia, serif',
    radius: 9,
    spacing: 2,
    shadow: false,
  });
  const yaml = candidateThemeToBrowserYaml(source);
  assert.ok(!yaml.includes('overridesDark'));
  const parsed = parseBrowserThemeYaml(yaml);
  assert.equal(parsed.error, undefined);
  assert.deepEqual(parsed.theme, source);
});

test('瀏覽器外觀檔：overridesDark 會輸出並原樣讀回，light/dark 給不同 back', () => {
  const source = normalizeCandidateTheme({
    preset: 'paper',
    overrides: { back: '#101010' },
    overridesDark: { back: '#202020', text: '#fefefe' },
    radius: 12,
  });
  assert.ok(source.overridesDark);
  assert.match(candidateThemeToBrowserYaml(source), /overridesDark:/);
  const parsed = parseBrowserThemeYaml(candidateThemeToBrowserYaml(source));
  assert.equal(parsed.error, undefined);
  assert.deepEqual(parsed.theme, source);
  assert.equal(resolvePalette(parsed.theme, 'light').back, '#101010');
  assert.equal(resolvePalette(parsed.theme, 'dark').back, '#202020');
});

test('瀏覽器外觀檔：壞 YAML 會回報錯誤，不是靜默套用', () => {
  const parsed = parseBrowserThemeYaml('overrides: [unclosed');
  assert.ok(parsed.error);
});

test('桌面匯出會帶入 font_point、horizontal、inline_preedit', () => {
  const theme = normalizeCandidateTheme({ preset: 'luna' });
  const yaml = candidateThemeToRimeYaml(theme, {
    fontSize: 16,
    candidateLayout: 'vertical',
    inlinePreedit: true,
  });
  assert.match(yaml, /style\/font_point: 12/);
  assert.match(yaml, /style\/horizontal: false/);
  assert.match(yaml, /style\/inline_preedit: true/);
});

test('瀏覽器外觀檔：Rime 匯出格式會被擋下，不會靜默清掉主題', () => {
  const rime = candidateThemeToRimeYaml(normalizeCandidateTheme({ preset: 'luna' }));
  const parsed = parseBrowserThemeYaml(rime);
  assert.ok(parsed.error);
  assert.equal(parsed.theme, undefined);
});

test('瀏覽器外觀檔：空檔、非 mapping、沒有可辨識欄位都報錯', () => {
  assert.ok(parseBrowserThemeYaml('   ').error);
  assert.ok(parseBrowserThemeYaml('# 只剩註解\n').error);
  assert.ok(parseBrowserThemeYaml('- a\n- b\n').error);
  assert.ok(parseBrowserThemeYaml('foo: bar\n').error);
});

test('瀏覽器外觀檔：不認得的 preset 直接報錯，不靜默退回 follow', () => {
  const parsed = parseBrowserThemeYaml('preset: neon\noverrides: {}\n');
  assert.ok(parsed.error);
  assert.match(parsed.error, /preset/);
  assert.equal(parsed.theme, undefined);
});

test('瀏覽器外觀檔：只有 preset: follow 也是有效的主題', () => {
  const parsed = parseBrowserThemeYaml('preset: follow\n');
  assert.equal(parsed.error, undefined);
  assert.ok(parsed.theme);
  assert.equal(parsed.theme.preset, 'follow');
  assert.deepEqual(parsed.theme.overrides, {});
});

test('瀏覽器外觀檔：只寫明確的版面欄位也算可辨識', () => {
  const parsed = parseBrowserThemeYaml('shadow: false\n');
  assert.equal(parsed.error, undefined);
  assert.ok(parsed.theme);
  assert.equal(parsed.theme.shadow, false);
});

/* ── 顏色正規化：YAML／設定裡的值一定要是 CSS 吃得下的字串 ───────── */

test('瀏覽器外觀檔：Rime 的 0xBBGGRR 會用 BGR 轉成 #rrggbb', () => {
  const parsed = parseBrowserThemeYaml('preset: follow\noverrides:\n  back: "0xCCAA88"\n');
  assert.equal(parsed.error, undefined);
  assert.ok(parsed.theme);
  // 0xCCAA88 = 藍 CC、綠 AA、紅 88 → #88aacc
  assert.equal(parsed.theme.overrides.back, '#88aacc');
});

test('瀏覽器外觀檔：numeric 0x0000FF／0x00FF00 等小值也是合法 BGR 顏色', () => {
  const red = parseBrowserThemeYaml('preset: follow\noverrides:\n  back: 0x0000FF\n');
  assert.equal(red.error, undefined);
  assert.equal(red.theme.overrides.back, '#ff0000');
  const green = parseBrowserThemeYaml('preset: follow\noverrides:\n  back: 0x00FF00\n');
  assert.equal(green.theme.overrides.back, '#00ff00');
});

test('瀏覽器外觀檔：YAML 未加引號的 0xCCAA88（number）也會轉成 CSS', () => {
  const parsed = parseBrowserThemeYaml('preset: follow\noverrides:\n  back: 0xCCAA88\n');
  assert.equal(parsed.error, undefined);
  assert.ok(parsed.theme);
  assert.equal(parsed.theme.overrides.back, '#88aacc');
});

test('瀏覽器外觀檔：0xAABBGGRR 會轉成 rgba，overridesDark 也一樣', () => {
  const parsed = parseBrowserThemeYaml(
    'preset: follow\noverrides:\n  back: "0xAACCAA88"\noverridesDark:\n  text: "0x80CCAA88"\n',
  );
  assert.equal(parsed.error, undefined);
  assert.ok(parsed.theme);
  assert.equal(parsed.theme.overrides.back, 'rgba(136, 170, 204, 0.67)');
  assert.equal(parsed.theme.overridesDark.text, 'rgba(136, 170, 204, 0.50)');
});

test('瀏覽器外觀檔：#rrggbbaa 轉成 rgba，合法的 rgb()／transparent 保留', () => {
  const parsed = parseBrowserThemeYaml(
    [
      'preset: follow',
      'overrides:',
      '  back: "#11223380"',
      '  text: "rgb(136, 170, 204)"',
      '  shadow: "transparent"',
      '',
    ].join('\n'),
  );
  assert.equal(parsed.error, undefined);
  assert.ok(parsed.theme);
  assert.equal(parsed.theme.overrides.back, 'rgba(17, 34, 51, 0.50)');
  assert.equal(parsed.theme.overrides.text, 'rgb(136, 170, 204)');
  assert.equal(parsed.theme.overrides.shadow, 'transparent');
});

test('normalizeCandidateTheme 丟棄不合法的顏色：不完整 rgba()、#12、rgb(999,0,0)', () => {
  const theme = normalizeCandidateTheme({
    overrides: {
      back: '#12',
      text: 'rgb(999,0,0)',
      border: 'rgba(1,2,3',
      comment: '#abcd',
      label: '12',
    },
  });
  assert.deepEqual(theme.overrides, {});
});

test('瀏覽器外觀檔：overrides 只有非法顏色時報錯，不退回預設主題', () => {
  const parsed = parseBrowserThemeYaml('preset: follow\noverrides:\n  back: "#12"\n');
  assert.ok(parsed.error);
  assert.equal(parsed.theme, undefined);

  const incomplete = parseBrowserThemeYaml('preset: follow\noverrides:\n  back: "rgba(1,2,3"\n');
  assert.ok(incomplete.error);
  assert.equal(incomplete.theme, undefined);
});

test('瀏覽器外觀檔：部分顏色非法時報錯並列出欄位，不套用半份主題', () => {
  const parsed = parseBrowserThemeYaml(
    'preset: follow\noverrides:\n  back: "#123456"\n  text: "rgb(999,0,0)"\n',
  );
  assert.ok(parsed.error);
  assert.match(parsed.error, /overrides\.text/);
  assert.equal(parsed.theme, undefined);
});

/* ── rimeToColor 不再寬鬆放行 ─────────────────────────── */

test('rimeToColor：4／5／7 位 hex 與殘缺的「rgba(」前綴一律退 null', () => {
  assert.equal(rimeToColor('#abcd'), null);
  assert.equal(rimeToColor('#12345'), null);
  assert.equal(rimeToColor('#1234567'), null);
  assert.equal(rimeToColor('rgba(1,2,3'), null);
  assert.equal(rimeToColor('rgba('), null);
  assert.equal(rimeToColor('rgb(1 2 3)'), null);
});

test('rimeToColor：hex 與 rgb()／rgba() 走 normalizeColor 同等正規化', () => {
  assert.equal(rimeToColor('#CCAA88'), '#ccaa88');
  assert.equal(rimeToColor('#abc'), '#abc');
  assert.equal(rimeToColor('rgb(1,2,3)'), 'rgb(1, 2, 3)');
  assert.equal(rimeToColor('rgba(1, 2, 3, 0.5)'), 'rgba(1, 2, 3, 0.50)');
  assert.equal(rimeToColor('transparent'), 'transparent');
});

test('rimeToColor：BGR 與 #rrggbbaa 的行為維持不變', () => {
  assert.equal(rimeToColor('0xCCAA88'), '#88aacc');
  assert.equal(rimeToColor('#11223380'), 'rgba(17, 34, 51, 0.50)');
  assert.equal(rimeToColor('#112233ff'), '#112233');
});

/* ── fontFamily 會進 CSS，統一在 normalize 層 sanitize ──── */

test('sanitizeFontFamily：合法的字型清單原樣保留', () => {
  assert.equal(sanitizeFontFamily('Georgia, serif'), 'Georgia, serif');
  assert.equal(sanitizeFontFamily('"PingFang TC"'), '"PingFang TC"');
  assert.equal(
    sanitizeFontFamily('Noto Sans TC, "LXGW WenKai", monospace'),
    'Noto Sans TC, "LXGW WenKai", monospace',
  );
});

test('sanitizeFontFamily：引號、括號或 CSS 結構字元就整值丟棄', () => {
  assert.equal(sanitizeFontFamily('Arial; color: red'), '');
  assert.equal(sanitizeFontFamily('Font{bad}'), '');
  assert.equal(sanitizeFontFamily('<script>'), '');
  assert.equal(sanitizeFontFamily('F\\ont'), '');
  assert.equal(sanitizeFontFamily('He"llo'), '');
  assert.equal(sanitizeFontFamily('Georgia,'), '');
  assert.equal(sanitizeFontFamily(123), '');
});

test('sanitizeFontFamily：超過 120 字元先截斷，截斷後不合法就丟棄', () => {
  assert.equal(sanitizeFontFamily('A'.repeat(200)), 'A'.repeat(120));
  // 截斷落在引號段中間 → 引號不成對 → 整值無效。
  assert.equal(sanitizeFontFamily(`"${'A'.repeat(200)}"`), '');
});

test('normalizeCandidateTheme：fontFamily 壞值退回空字串（預設字型）', () => {
  assert.equal(normalizeCandidateTheme({ fontFamily: 'Arial; background: url(x)' }).fontFamily, '');
  assert.equal(normalizeCandidateTheme({ fontFamily: 'Georgia, serif' }).fontFamily, 'Georgia, serif');
});

test('瀏覽器外觀檔：fontFamily 不合法時報錯，不套半份主題', () => {
  // 引號內容再含引號 → 引號段被截斷，CSS 有機會讀到結構字元，必須整值擋下。
  const parsed = parseBrowserThemeYaml('preset: follow\nfontFamily: He"llo\n');
  assert.ok(parsed.error);
  assert.match(parsed.error, /字型格式不合法/);
  assert.equal(parsed.theme, undefined);
  // 空字串是我們自己匯出的預設值，不算錯。
  const empty = parseBrowserThemeYaml('preset: follow\nfontFamily: ""\n');
  assert.equal(empty.error, undefined);
  assert.ok(empty.theme);
});

test('Rime 匯入：font_face 不合法時忽略並記 warning', () => {
  const imported = parseCandidateThemeYaml(`
patch:
  style/font_face: He"llo
  preset_color_schemes:
    solo:
      back_color: 0xff112233
`);
  assert.equal(imported.error, undefined);
  assert.ok(imported.theme);
  assert.equal(imported.theme.fontFamily, undefined);
  assert.ok(imported.warnings.some((warning) => warning.includes('font_face')));
});

test('瀏覽器外觀檔：正規化後的值可以再次 round-trip', () => {
  const source = normalizeCandidateTheme({
    preset: 'paper',
    overrides: { back: '0xCCAA88', text: 'rgba(1,2,3,0.5)' },
    overridesDark: { back: '#11223380' },
  });
  assert.equal(source.overrides.back, '#88aacc');
  const parsed = parseBrowserThemeYaml(candidateThemeToBrowserYaml(source));
  assert.equal(parsed.error, undefined);
  assert.ok(parsed.theme);
  assert.deepEqual(parsed.theme, source);
});

/* ── Rime 格式的 light / dark ─────────────────────────────────── */

test('Rime 匯出含 light/dark 兩種顏色：overrides 與 overridesDark 各自正確', () => {
  const source = normalizeCandidateTheme({
    preset: 'paper',
    overrides: { back: '#112233' },
    overridesDark: { back: '#445566' },
  });
  const parsed = parseCandidateThemeYaml(candidateThemeToRimeYaml(source));
  assert.equal(parsed.error, undefined);
  assert.ok(parsed.theme);
  assert.equal(parsed.theme.overrides.back, '#112233');
  assert.equal(parsed.theme.overridesDark.back, '#445566');
  // dark 的顏色不能反過來蓋掉 light。
  assert.notEqual(parsed.theme.overrides.back, parsed.theme.overridesDark.back);

  const imported = normalizeCandidateTheme(parsed.theme);
  assert.equal(resolvePalette(imported, 'light').back, '#112233');
  assert.equal(resolvePalette(imported, 'dark').back, '#445566');
});

test('Rime 主題：style/color_scheme 與 color_scheme_dark 在頂層也讀得到', () => {
  const parsed = parseCandidateThemeYaml(`
style/color_scheme: day
style/color_scheme_dark: night
preset_color_schemes:
  day:
    back_color: 0xffffffff
  night:
    back_color: 0xff000000
`);
  assert.equal(parsed.error, undefined);
  assert.ok(parsed.theme);
  assert.equal(parsed.theme.overrides.back, '#ffffff');
  assert.equal(parsed.theme.overridesDark.back, '#000000');
});

test('Rime 主題有多組 scheme 但沒指定 color_scheme：light 第一組、dark 第二組並警告', () => {
  const parsed = parseCandidateThemeYaml(`
patch:
  preset_color_schemes:
    first:
      back_color: 0xff010101
    second:
      back_color: 0xff020202
`);
  assert.equal(parsed.error, undefined);
  assert.ok(parsed.theme);
  assert.equal(parsed.theme.overrides.back, '#010101');
  assert.equal(parsed.theme.overridesDark.back, '#020202');
  assert.ok(parsed.warnings.some((warning) => warning.includes('未指定 color_scheme')));
  assert.ok(parsed.warnings.some((warning) => warning.includes('未指定 color_scheme_dark')));
});

test('Rime 主題只有一組 scheme 時不設 overridesDark', () => {
  const parsed = parseCandidateThemeYaml(`
patch:
  style/color_scheme: solo
  preset_color_schemes:
    solo:
      back_color: 0xff112233
`);
  assert.equal(parsed.error, undefined);
  assert.ok(parsed.theme);
  assert.equal(parsed.theme.overrides.back, '#332211');
  assert.equal(parsed.theme.overridesDark, undefined);
});

/* ── 資料模型：overridesDark 的解析與套用 ─────────────────────── */

test('normalizeCandidateTheme 只保留合法的 overridesDark 顏色', () => {
  const theme = normalizeCandidateTheme({
    overridesDark: { back: '#123456', text: 'not-a-color', border: '12' },
  });
  assert.deepEqual(theme.overridesDark, { back: '#123456' });

  const empty = normalizeCandidateTheme({ overridesDark: { text: 'nope' } });
  assert.equal(empty.overridesDark, undefined);
});

test('只設定一組 overrides 時深淺色共用同一組', () => {
  const theme = normalizeCandidateTheme({ overrides: { back: '#123456' } });
  assert.equal(theme.overridesDark, undefined);
  assert.equal(resolvePalette(theme, 'light').back, '#123456');
  assert.equal(resolvePalette(theme, 'dark').back, '#123456');
});

test('深色只套用 overridesDark；未列出的項目跟隨 preset dark', () => {
  const theme = normalizeCandidateTheme({
    preset: 'ink',
    overrides: { text: '#111111' },
    overridesDark: { back: '#222222' },
  });
  const baseDark = resolvePalette(normalizeCandidateTheme({ preset: 'ink' }), 'dark');
  const dark = resolvePalette(theme, 'dark');
  assert.equal(dark.back, '#222222');
  assert.equal(dark.text, baseDark.text);
  assert.equal(resolvePalette(theme, 'light').text, '#111111');
});

/* ── Rime 顏色是 BGR ──────────────────────────────────────────── */

test('Rime 顏色是 BGR：0xBBGGRR，不是 RGB', () => {
  // 官方指南範例：0xccaa88 = 藍 cc、綠 aa、紅 88 → #88aacc
  assert.equal(rimeToColor('0xccaa88'), '#88aacc');
  assert.equal(hexToRime('#88aacc'), '0xCCAA88');
});

test('有透明度時是 0xAABBGGRR', () => {
  assert.equal(hexToRime('rgba(136, 170, 204, 0.5)'), '0x80CCAA88');
  assert.equal(rimeToColor('0x80ccaa88'), 'rgba(136, 170, 204, 0.50)');
  assert.equal(rimeToColor('0x00000000'), 'rgba(0, 0, 0, 0.00)');
});

test('數字形式的 Rime 顏色也走 BGR', () => {
  assert.equal(rimeToColor(0xccaa88), '#88aacc');
  assert.equal(rimeToColor(0x80ccaa88), 'rgba(136, 170, 204, 0.50)');
});

test('官方指南的 Weasel 配色片段可以匯入（BGR）', () => {
  const parsed = parseCandidateThemeYaml(`
patch:
  "style/color_scheme": starcraft
  "preset_color_schemes/starcraft":
    name: 星際我爭霸
    back_color: 0x000000
    text_color: 0xccaa88
    hilited_candidate_text_color: 0x60ffa8
`);
  assert.equal(parsed.error, undefined);
  assert.ok(parsed.theme);
  assert.equal(parsed.theme.overrides.back, '#000000');
  assert.equal(parsed.theme.overrides.text, '#88aacc');
  assert.equal(parsed.theme.overrides.hilitedText, '#a8ff60');
});
