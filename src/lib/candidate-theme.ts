import { parse } from 'yaml';

/**
 * 候選窗（輸入框浮層）的外觀。
 *
 * 這個型別刻意對齊 Rime 的 `style/` 與 `preset_color_schemes` 概念，讓使用者
 * 可以把這裡調好的值直接貼回桌面版 Rime 的 `*.custom.yaml`，或反過來匯入
 * 既有的 Rime 主題。與介面主題（`RimeTheme`）分開：介面主題決定 chrome 的
 * 明暗，候選窗主題決定「輸入框」長什麼樣子，兩者可以各自設定。
 */
export type CandidatePreset =
  | 'follow'
  | 'luna'
  | 'ink'
  | 'paper'
  | 'celadon'
  | 'indigo'
  | 'contrast';

export type UiMode = 'light' | 'dark';

export interface CandidateColors {
  back: string;
  text: string;
  comment: string;
  label: string;
  hilitedBack: string;
  hilitedText: string;
  hilitedComment: string;
  border: string;
  shadow: string;
}

export interface CandidateTheme {
  preset: CandidatePreset;
  /** 使用者逐項調整的顏色；未設定的項目跟隨 preset。 */
  overrides: Partial<CandidateColors>;
  /**
   * 深色介面另外一組調整。未設定時深色沿用 `overrides`（使用者只調了一組
   * 顏色，深淺共用）；設定後深色只套用這一組，未列出的項目跟隨 preset。
   */
  overridesDark?: Partial<CandidateColors>;
  /** 空字串＝跟隨介面字型。 */
  fontFamily: string;
  /** 圓角，4–20 px。 */
  radius: number;
  /** 候選之間的垂直間距，0–12 px。 */
  spacing: number;
  shadow: boolean;
}

export interface CandidatePresetMeta {
  id: CandidatePreset;
  label: string;
  hint: string;
  palette: Record<UiMode, CandidateColors>;
}

const FOLLOW_LIGHT: CandidateColors = {
  back: '#ffffff',
  text: '#1f2328',
  comment: '#4d5866',
  label: '#57606a',
  hilitedBack: '#2f6feb',
  hilitedText: '#ffffff',
  hilitedComment: '#ffffff',
  border: '#d5dce6',
  shadow: 'rgba(15, 23, 42, 0.18)',
};

const FOLLOW_DARK: CandidateColors = {
  back: '#171b22',
  text: '#e6edf3',
  comment: '#aab6c6',
  label: '#9aa7b8',
  hilitedBack: '#1f6feb',
  hilitedText: '#ffffff',
  hilitedComment: '#ffffff',
  border: '#39424e',
  shadow: 'rgba(0, 0, 0, 0.5)',
};

export const CANDIDATE_PRESETS: CandidatePresetMeta[] = [
  {
    id: 'follow',
    label: '跟隨介面',
    hint: '與擴充功能的淺色／深色主題一致，最不容易出錯。',
    palette: { light: FOLLOW_LIGHT, dark: FOLLOW_DARK },
  },
  {
    id: 'luna',
    label: '朙月',
    hint: '暖白紙張配赭紅選字，接近傳統 Rime 桌面主題。',
    palette: {
      light: {
        back: '#fbf6ec',
        text: '#2b2620',
        comment: '#6f6152',
        label: '#7a6a56',
        hilitedBack: '#a63d21',
        hilitedText: '#ffffff',
        hilitedComment: '#ffe6dc',
        border: '#e3d6c2',
        shadow: 'rgba(70, 45, 20, 0.22)',
      },
      dark: {
        back: '#241d18',
        text: '#f3e9dc',
        comment: '#c3b09a',
        label: '#b39c82',
        hilitedBack: '#c25434',
        hilitedText: '#ffffff',
        hilitedComment: '#ffffff',
        border: '#463930',
        shadow: 'rgba(0, 0, 0, 0.55)',
      },
    },
  },
  {
    id: 'ink',
    label: '墨',
    hint: '淺色介面是淺墨紙，深色介面是墨塊冷白字。',
    palette: {
      light: {
        back: '#f4f5f7',
        text: '#16181d',
        comment: '#525a66',
        label: '#5f6874',
        hilitedBack: '#1f2937',
        hilitedText: '#ffffff',
        hilitedComment: '#d7dee8',
        border: '#d4d9e0',
        shadow: 'rgba(15, 23, 42, 0.16)',
      },
      dark: {
        back: '#101216',
        text: '#f4f6f8',
        comment: '#a7b0bd',
        label: '#98a2b3',
        hilitedBack: '#2b3a4d',
        hilitedText: '#ffffff',
        hilitedComment: '#dbe7f5',
        border: '#2c333d',
        shadow: 'rgba(0, 0, 0, 0.6)',
      },
    },
  },
  {
    id: 'paper',
    label: '淡雅',
    hint: '低飽和的藍灰，和大多數網站都合得來。',
    palette: {
      light: {
        back: '#f7f9fb',
        text: '#23303d',
        comment: '#54657a',
        label: '#64748b',
        hilitedBack: '#2c5d99',
        hilitedText: '#ffffff',
        hilitedComment: '#dbe9fb',
        border: '#dae1ea',
        shadow: 'rgba(15, 23, 42, 0.14)',
      },
      dark: {
        back: '#161d26',
        text: '#e8eef5',
        comment: '#a3b3c6',
        label: '#94a3b8',
        hilitedBack: '#2f6feb',
        hilitedText: '#ffffff',
        hilitedComment: '#ffffff',
        border: '#2f3a47',
        shadow: 'rgba(0, 0, 0, 0.5)',
      },
    },
  },
  {
    id: 'celadon',
    label: '青瓷',
    hint: '宋代青瓷的灰綠，安靜、低對比背景，長時間看不刺眼。',
    palette: {
      light: {
        back: '#eef3ec',
        text: '#22302a',
        comment: '#4f6357',
        label: '#5b6f63',
        hilitedBack: '#2f6b4f',
        hilitedText: '#ffffff',
        hilitedComment: '#dff0e5',
        border: '#d3e0d5',
        shadow: 'rgba(28, 54, 40, 0.16)',
      },
      dark: {
        back: '#16211c',
        text: '#e8f1ea',
        comment: '#a9c2b2',
        label: '#9ab5a4',
        hilitedBack: '#3f8a66',
        hilitedText: '#ffffff',
        hilitedComment: '#e6f6ec',
        border: '#2b3b33',
        shadow: 'rgba(0, 0, 0, 0.55)',
      },
    },
  },
  {
    id: 'indigo',
    label: '靛',
    hint: '淺色介面是淡靛，深色介面是深藍紫；和深色網站最協調。',
    palette: {
      light: {
        back: '#f3f4fa',
        text: '#1d2340',
        comment: '#4b5578',
        label: '#59648c',
        hilitedBack: '#3a4b9c',
        hilitedText: '#ffffff',
        hilitedComment: '#dde4ff',
        border: '#d9ddec',
        shadow: 'rgba(26, 32, 64, 0.18)',
      },
      dark: {
        back: '#121524',
        text: '#e8ebf8',
        comment: '#a7aecb',
        label: '#99a1c2',
        hilitedBack: '#4a5fc0',
        hilitedText: '#ffffff',
        hilitedComment: '#e2e8ff',
        border: '#2a3048',
        shadow: 'rgba(0, 0, 0, 0.55)',
      },
    },
  },
  {
    id: 'contrast',
    label: '高對比',
    hint: '純白或純黑底＋黃色選字，螢幕反光或低視力時最清楚。',
    palette: {
      light: {
        back: '#ffffff',
        text: '#000000',
        comment: '#1a1a1a',
        label: '#1a1a1a',
        hilitedBack: '#ffd400',
        hilitedText: '#000000',
        hilitedComment: '#1a1a1a',
        border: '#767676',
        shadow: 'rgba(0, 0, 0, 0.3)',
      },
      dark: {
        back: '#000000',
        text: '#ffffff',
        comment: '#f0f0f0',
        label: '#f0f0f0',
        hilitedBack: '#ffd400',
        hilitedText: '#000000',
        hilitedComment: '#1a1a1a',
        border: '#9e9e9e',
        shadow: 'rgba(0, 0, 0, 0.7)',
      },
    },
  },
];

export const CANDIDATE_COLOR_FIELDS: { key: keyof CandidateColors; label: string; rime: string }[] = [
  { key: 'back', label: '背景', rime: 'back_color' },
  { key: 'text', label: '文字', rime: 'text_color' },
  { key: 'comment', label: '註解文字', rime: 'comment_text_color' },
  { key: 'label', label: '序號', rime: 'label_color' },
  { key: 'hilitedBack', label: '選取候選背景', rime: 'hilited_candidate_back_color' },
  { key: 'hilitedText', label: '選取候選文字', rime: 'hilited_candidate_text_color' },
  { key: 'hilitedComment', label: '選取候選註解', rime: 'hilited_comment_text_color' },
  { key: 'border', label: '邊框', rime: 'border_color' },
  { key: 'shadow', label: '陰影', rime: 'shadow_color' },
];

export const DEFAULT_CANDIDATE_THEME: CandidateTheme = {
  preset: 'follow',
  overrides: {},
  fontFamily: '',
  radius: 10,
  spacing: 0,
  shadow: true,
};

export function prefersDark(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function resolveUiMode(theme: 'auto' | UiMode): UiMode {
  return theme === 'auto' ? (prefersDark() ? 'dark' : 'light') : theme;
}

export function presetMeta(id: CandidatePreset): CandidatePresetMeta {
  return CANDIDATE_PRESETS.find((item) => item.id === id) ?? CANDIDATE_PRESETS[0]!;
}

export function resolvePalette(theme: CandidateTheme, mode: UiMode): CandidateColors {
  const base = presetMeta(theme.preset).palette[mode];
  const merged = { ...base };
  // 沒有 overridesDark 時（使用者只調了一組顏色），深色沿用 overrides。
  const source = mode === 'dark' ? (theme.overridesDark ?? theme.overrides) : theme.overrides;
  for (const field of CANDIDATE_COLOR_FIELDS) {
    const value = source[field.key];
    if (value) merged[field.key] = value;
  }
  if (!theme.shadow) merged.shadow = 'transparent';
  return merged;
}

export function paletteCssVars(palette: CandidateColors): Record<string, string> {
  return {
    '--cw-back': palette.back,
    '--cw-text': palette.text,
    '--cw-comment': palette.comment,
    '--cw-label': palette.label,
    '--cw-hilited-back': palette.hilitedBack,
    '--cw-hilited-text': palette.hilitedText,
    '--cw-hilited-comment': palette.hilitedComment,
    '--cw-border': palette.border,
    '--cw-shadow': palette.shadow,
  };
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

const RGB_FUNCTION_RE = /^rgba?\(([^()]*)\)$/i;
const NUMBER_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/** `rgb()/rgba()` 必須完整收尾、3 或 4 個數字；RGB 0–255、alpha 0–1。 */
function normalizeRgbColor(value: string): string | null {
  const match = RGB_FUNCTION_RE.exec(value);
  if (!match) return null;
  const parts = (match[1] ?? '').split(',').map((part) => part.trim());
  if (parts.length < 3 || parts.length > 4) return null;
  if (!parts.every((part) => NUMBER_RE.test(part))) return null;
  const [r = 0, g = 0, b = 0] = parts.slice(0, 3).map(Number);
  const alpha = parts.length === 4 ? Number(parts[3]) : 1;
  if (![r, g, b].every((channel) => channel >= 0 && channel <= 255)) return null;
  if (!(alpha >= 0 && alpha <= 1)) return null;
  const channels = [r, g, b].map((channel) => String(Math.round(channel))).join(', ');
  if (parts.length === 3) return `rgb(${channels})`;
  // 與 rimeToColor 的 BGR alpha 一致用兩位小數，正規化才有幂等性。
  return `rgba(${channels}, ${alpha.toFixed(2)})`;
}

/**
 * 把任何來源（設定、YAML）的顏色正規化成 CSS 一定吃得下的字串。
 * 不合法回 null；`pickOverrides` 會直接丟棄，避免把 `0xCCAA88` 或半截
 * `rgba(1,2,3` 原樣塞進 CSS 變數。
 */
function normalizeColor(value: unknown): string | null {
  // YAML 會把未加引號的 0xCCAA88 解析成 number；Rime 的 BGR 數值要照樣轉成 CSS。
  if (typeof value === 'number') {
    // YAML 會把 0xCCAA88 解析成 number；Rime 的 numeric color 是 0xBBGGRR
    // 或 0xAABBGGRR，0x000000／0x0000FF 也都是合法顏色。
    if (!Number.isFinite(value) || value < 0 || value > 0xffffffff) return null;
    return rimeToColor(value >>> 0);
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^transparent$/i.test(trimmed)) return 'transparent';
  // Rime 是 BGR：不透明 0xBBGGRR、有透明度 0xAABBGGRR。
  if (/^0x(?:[0-9a-f]{6}|[0-9a-f]{8})$/i.test(trimmed)) return rimeToColor(trimmed);
  // CSS 十六進位：3／6 位原樣保留；8 位是 RRGGBBAA，轉成 rgba 讓各家瀏覽器一致。
  if (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(trimmed)) return trimmed.toLowerCase();
  if (/^#[0-9a-f]{8}$/i.test(trimmed)) return rimeToColor(trimmed);
  return normalizeRgbColor(trimmed);
}

function pickOverrides(source: unknown): Partial<CandidateColors> {
  const overrides: Partial<CandidateColors> = {};
  if (!source || typeof source !== 'object' || Array.isArray(source)) return overrides;
  for (const field of CANDIDATE_COLOR_FIELDS) {
    const color = normalizeColor((source as Partial<CandidateColors>)[field.key]);
    if (color) overrides[field.key] = color;
  }
  return overrides;
}

/** 引號段：字型名本身用引號包住時，內容不可再含引號、反斜線或換行。 */
const FONT_FAMILY_QUOTED = /^("[^"\\\n\r]+"|'[^'\\\n\r]+')$/;
/** 裸名稱：字母／數字／空白與 - _ . +；引號、括號與 CSS 結構字元一律拒收。 */
const FONT_FAMILY_BARE = /^[\p{L}\p{N} _\-.+]+$/u;

/**
 * fontFamily 會原樣進候選窗的 CSS（`font-family: <值>`），等同樣式注入點；
 * 只截 120 字元不夠。規則：以逗號切出每個 family，各自要麼是
 * 完整引號段、要麼是裸名稱；任一無效就整值丟棄（回 ''），不做部分保留。
 * settings-normalize（candidateTheme、savedThemes）與外觀 YAML 匯入
 * 都收斂到這一層，所有路徑結論一致。
 */
export function sanitizeFontFamily(value: unknown): string {
  if (typeof value !== 'string') return '';
  const text = value.trim().slice(0, 120);
  if (!text) return '';
  const valid = text.split(',').every((family) => {
    const name = family.trim();
    if (!name) return false;
    return FONT_FAMILY_QUOTED.test(name) || FONT_FAMILY_BARE.test(name);
  });
  return valid ? text : '';
}

export function normalizeCandidateTheme(raw: unknown): CandidateTheme {
  const value = raw && typeof raw === 'object' ? (raw as Partial<CandidateTheme>) : {};
  const preset = CANDIDATE_PRESETS.some((item) => item.id === value.preset)
    ? (value.preset as CandidatePreset)
    : DEFAULT_CANDIDATE_THEME.preset;
  const overrides = pickOverrides(value.overrides);
  const overridesDark = pickOverrides(value.overridesDark);
  const normalized: CandidateTheme = {
    preset,
    overrides,
    fontFamily: sanitizeFontFamily(value.fontFamily),
    radius: clamp(value.radius, 4, 20, DEFAULT_CANDIDATE_THEME.radius),
    spacing: clamp(value.spacing, 0, 12, DEFAULT_CANDIDATE_THEME.spacing),
    shadow: value.shadow !== false,
  };
  // 空物件不算「有深色調整」：留 undefined 才會讓深色沿用 overrides。
  if (Object.keys(overridesDark).length) normalized.overridesDark = overridesDark;
  return normalized;
}

/**
 * 瀏覽器專用的外觀檔格式：完整保留 preset、overrides、字體、圓角、行距、陰影。
 * 與 `candidateThemeToRimeYaml` 不同——那份是給桌面版 Rime 的 style 片段，
 * 這份只給擴充自己讀，放在「進階 → Rime 設定檔」裡可直接編輯。
 */
export function candidateThemeToBrowserYaml(theme: CandidateTheme): string {
  const colorLines = (values: Partial<CandidateColors>): string =>
    CANDIDATE_COLOR_FIELDS.flatMap((field) => {
      const color = normalizeColor(values[field.key]);
      // JSON.stringify：使用者值不會因為引號／換行破壞 YAML。
      return color ? [`  ${field.key}: ${JSON.stringify(color)}`] : [];
    }).join('\n');
  const overrides = colorLines(theme.overrides);
  const overridesDark = colorLines(theme.overridesDark ?? {});
  return `# 流雲輸入法（瀏覽器擴充）候選窗外觀
# 非 Rime 官方檔案；角色類似小狼毫的 weasel.custom.yaml。
# 官方說明：https://github.com/rime/home/wiki/CustomizationGuide
# 只影響這個擴充的候選窗，不會寫入 /rime，也不需要部署。
# 桌面版 Rime 請用「外觀 → 匯出 YAML」，貼進 weasel.custom.yaml／squirrel.custom.yaml。
preset: ${theme.preset}
fontFamily: ${JSON.stringify(theme.fontFamily)}
radius: ${theme.radius}
spacing: ${theme.spacing}
shadow: ${theme.shadow}
overrides:
${overrides || '  {}'}
${overridesDark ? `overridesDark:\n${overridesDark}\n` : ''}`;
}

export function parseBrowserThemeYaml(text: string): { theme?: CandidateTheme; error?: string } {
  if (!text.trim()) return { error: '外觀檔是空的' };
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (error) {
    return { error: `YAML 解析失敗：${(error as Error).message}` };
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { error: '外觀檔最外層必須是 mapping' };
  }
  const raw = doc as Record<string, unknown>;
  if (raw.preset !== undefined && raw.preset !== null) {
    const known = CANDIDATE_PRESETS.some((item) => item.id === raw.preset);
    if (!known) {
      // 靜默退回 follow 會讓使用者以為套用了，其實是別組配色；直接擋下。
      return {
        error: `preset 不認得：${JSON.stringify(raw.preset)}（可用：${CANDIDATE_PRESETS.map((item) => item.id).join('、')}）`,
      };
    }
  }
  const invalidColors: string[] = [];
  const invalidFonts: string[] = [];
  for (const key of ['overrides', 'overridesDark'] as const) {
    const source = raw[key];
    if (source === undefined || source === null) continue;
    if (!isMapping(source)) {
      invalidColors.push(`${key}（必須是 mapping）`);
      continue;
    }
    for (const field of CANDIDATE_COLOR_FIELDS) {
      const color = source[field.key];
      if (color === undefined || color === null) continue;
      // 明確寫了卻不是合法顏色：不要靜默退回 preset 或只套一半。
      if (normalizeColor(color) === null) invalidColors.push(`${key}.${field.key}`);
    }
  }
  // fontFamily 明確寫了卻不是合法字型清單：與顏色同款處理，直接擋下並列明。
  // 空字串是我們自己匯出的預設值，不算錯。
  if (raw.fontFamily !== undefined && raw.fontFamily !== null) {
    const font = typeof raw.fontFamily === 'string' ? raw.fontFamily : String(raw.fontFamily);
    if (font.trim() && sanitizeFontFamily(font) === '') invalidFonts.push('fontFamily');
  }
  if (invalidColors.length) {
    return {
      error: `顏色格式不合法：${invalidColors.join('、')}（支援 #rgb、#rrggbb、#rrggbbaa、rgb()、rgba()、0xBBGGRR、0xAABBGGRR、transparent）`,
    };
  }
  if (invalidFonts.length) {
    return {
      error: `字型格式不合法：${invalidFonts.join('、')}（字型名可用單雙引號包住，或以字母、數字、空白與 - _ . + 組成，多個以逗號分隔）`,
    };
  }
  const theme = normalizeCandidateTheme({
    preset: raw.preset,
    overrides: raw.overrides,
    overridesDark: raw.overridesDark,
    fontFamily: raw.fontFamily,
    radius: raw.radius,
    spacing: raw.spacing,
    shadow: raw.shadow,
  });
  const hasOverrides = Object.keys(theme.overrides).length > 0;
  const hasDarkOverrides = Object.keys(theme.overridesDark ?? {}).length > 0;
  const hasPreset = raw.preset !== undefined && raw.preset !== null;
  // 只認「明確寫出」的版面欄位；Rime 的 patch／preset_color_schemes 不含這些。
  const hasLayout = ['fontFamily', 'radius', 'spacing', 'shadow'].some(
    (key) => raw[key] !== undefined && raw[key] !== null,
  );
  if (!hasPreset && !hasOverrides && !hasDarkOverrides && !hasLayout) {
    return {
      error: '找不到可辨識的外觀欄位（preset、overrides、overridesDark、fontFamily、radius、spacing、shadow）；這是 Rime 桌面版格式嗎？請用「匯入 Rime 主題」。',
    };
  }
  return { theme };
}

/**
 * #rrggbb → Rime 的顏色字串。
 *
 * Rime（小狼毫／鼠鬚管）用 **BGR** 順序：不透明是 `0xBBGGRR`，
 * 有透明度是 `0xAABBGGRR`（不是 CSS 的 RRGGBB／AARRGGBB）。
 * 例：`#88aacc` → `0xCCAA88`。
 */
export function hexToRime(hex: string, alpha = 0xff): string {
  const value = hex.trim();
  if (/^0x[0-9a-f]{6,8}$/i.test(value)) return `0x${value.slice(2).toUpperCase()}`;
  if (value.toLowerCase() === 'transparent') return '0x00000000';
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(value);
  if (rgb) {
    const parts = (rgb[1] ?? '').split(',').map((part) => Number(part.trim()));
    const [r = 0, g = 0, b = 0, a = 1] = parts;
    const alphaByte = Math.round(Math.min(1, Math.max(0, a)) * 255);
    return packBgr(r, g, b, alphaByte);
  }
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value);
  const hexDigits = match?.[1];
  if (!hexDigits) return '0x00000000';
  const digits =
    hexDigits.length === 3
      ? hexDigits
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : hexDigits;
  const number = Number.parseInt(digits, 16);
  return packBgr((number >>> 16) & 0xff, (number >>> 8) & 0xff, number & 0xff, alpha);
}

function packBgr(r: number, g: number, b: number, alpha: number): string {
  const channel = (n: number) => Math.min(255, Math.max(0, Math.round(n)));
  const a = channel(alpha);
  const packed = a === 0xff
    ? ((channel(b) << 16) | (channel(g) << 8) | channel(r)) >>> 0
    : ((a << 24) | (channel(b) << 16) | (channel(g) << 8) | channel(r)) >>> 0;
  const digits = packed.toString(16).toUpperCase();
  return `0x${digits.padStart(a === 0xff ? 6 : 8, '0')}`;
}

/** Rime 的 `0xBBGGRR`／`0xAABBGGRR`（BGR）→ #rrggbb / rgba()。 */
function colorFromBgr(value: number, hasAlpha: boolean): string {
  const a = hasAlpha ? (value >>> 24) & 0xff : 0xff;
  const b = (value >>> 16) & 0xff;
  const g = (value >>> 8) & 0xff;
  const r = value & 0xff;
  return a === 0xff
    ? `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`
    : `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(2)})`;
}

export function rimeToColor(raw: unknown): string | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return null;
    return colorFromBgr(raw >>> 0, raw > 0xffffff);
  }
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (/^0x[0-9a-f]{6,8}$/i.test(value)) {
    const digits = value.slice(2);
    return colorFromBgr(Number.parseInt(digits, 16), digits.length === 8);
  }
  // CSS 的 #RRGGBBAA；Rime 不用這個寫法，但匯入 CSS 顏色時要讀對。
  // 這條必須在委派 normalizeColor 之前先 return：normalizeColor 的 8 位
  // hex 也會回呼這裡，先處理掉才不會互相遞迴。
  if (/^#[0-9a-f]{8}$/i.test(value)) {
    const digits = value.slice(1);
    const [r = 0, g = 0, b = 0, a = 255] = [0, 2, 4, 6].map((i) => Number.parseInt(digits.slice(i, i + 2), 16));
    if (a < 255) return `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(2)})`;
    return `#${digits.slice(0, 6)}`;
  }
  // 其餘的 hex 與 rgb()／rgba() 改走 normalizeColor 的同等驗證，
  // 不再寬鬆放行 4／5／7 位 hex 或只有前綴的「rgba(」；BGR 轉換維持原樣。
  return normalizeColor(value);
}

const RIME_KEY_TO_FIELD = new Map<string, keyof CandidateColors>(
  CANDIDATE_COLOR_FIELDS.map((field) => [field.rime, field.key] as [string, keyof CandidateColors]),
);
// 桌面版把「候選項文字」叫 candidate_text_color；瀏覽器只有一個 text。
RIME_KEY_TO_FIELD.set('candidate_text_color', 'text');

/**
 * 匯出成可以貼進 Rime `*.custom.yaml` 的片段：包含 `style/` 與
 * `preset_color_schemes`，淺色／深色各一組。
 */
export interface RimeThemeExportOptions {
  /** 瀏覽器候選窗字級（px）；桌面版會換算成 style/font_point（pt）。 */
  fontSize?: number;
  candidateLayout?: 'horizontal' | 'vertical';
  inlinePreedit?: boolean;
}

export function candidateThemeToRimeYaml(theme: CandidateTheme, options: RimeThemeExportOptions = {}): string {
  const light = resolvePalette(theme, 'light');
  const dark = resolvePalette(theme, 'dark');
  const colorLines = (palette: CandidateColors, indent: string) =>
    [
      ...CANDIDATE_COLOR_FIELDS.map(
        (field) => `${indent}${field.rime}: ${hexToRime(palette[field.key])}`,
      ),
      // 桌面版的 text_color 是編碼行；候選項文字另有 candidate_text_color。
      `${indent}candidate_text_color: ${hexToRime(palette.text)}`,
    ].join('\n');
  const font = theme.fontFamily ? `  style/font_face: "${theme.fontFamily.replace(/"/g, '\\"')}"\n` : '';
  // 這些是桌面前端（小狼毫／鼠鬚管）的 style key；瀏覽器本身用 CSS，
  // 但匯出時帶上，貼回桌面版才有相同的字級／排列／行內預編輯。
  const fontPoint =
    typeof options.fontSize === 'number' && Number.isFinite(options.fontSize)
      ? Math.round(options.fontSize * 0.75 * 10) / 10
      : undefined;
  const layout = options.candidateLayout;
  const desktopStyle = [
    fontPoint !== undefined ? `  style/font_point: ${fontPoint}\n` : '',
    layout ? `  style/horizontal: ${layout !== 'vertical'}\n` : '',
    options.inlinePreedit !== undefined ? `  style/inline_preedit: ${options.inlinePreedit}\n` : '',
  ].join('');
  return `# 流雲輸入法（瀏覽器擴充）候選窗主題
# 使用方式：Windows 貼進 weasel.custom.yaml、macOS 貼進 squirrel.custom.yaml，
# 再重新部署。顏色是 Rime 的 BGR 格式（0xBBGGRR／0xAABBGGRR）。
# 官方說明：https://github.com/rime/home/wiki/CustomizationGuide
# 桌面版會忽略瀏覽器專屬的陰影與間距微調。
patch:
${font}${desktopStyle}  style/corner_radius: ${theme.radius}
  style/line_spacing: ${theme.spacing}
  style/color_scheme: rime_browser_light
  style/color_scheme_dark: rime_browser_dark
  preset_color_schemes:
    rime_browser_light:
      name: "Rime Browser Light"
${colorLines(light, '      ')}
    rime_browser_dark:
      name: "Rime Browser Dark"
${colorLines(dark, '      ')}
`;
}

export interface CandidateThemeImport {
  theme?: Partial<CandidateTheme>;
  warnings: string[];
  error?: string;
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const SCHEMES_KEY = 'preset_color_schemes';

/**
 * 收集所有 `preset_color_schemes` 底下的 scheme。支援三種寫法：
 * - `preset_color_schemes: { name: {...} }`（本擴充匯出、標準 Rime）
 * - `preset_color_schemes/name: {...}`（custom.yaml 的 patch 路徑）
 * - `preset_color_schemes/name/back_color: 0x...`（逐欄位的 patch 路徑）
 */
function collectSchemes(doc: Record<string, unknown>): Map<string, Record<string, unknown>> {
  const schemes = new Map<string, Record<string, unknown>>();
  const addScheme = (id: string, value: Record<string, unknown>): void => {
    schemes.set(id, { ...(schemes.get(id) ?? {}), ...value });
  };
  const addField = (id: string, field: string, value: unknown): void => {
    schemes.set(id, { ...(schemes.get(id) ?? {}), [field]: value });
  };

  const walk = (node: unknown, depth: number): void => {
    if (!isMapping(node) || depth > 8) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === SCHEMES_KEY) {
        if (isMapping(value)) {
          for (const [id, scheme] of Object.entries(value)) {
            if (isMapping(scheme)) addScheme(id, scheme);
          }
        }
        continue;
      }
      if (key.startsWith(`${SCHEMES_KEY}/`)) {
        const rest = key.slice(SCHEMES_KEY.length + 1);
        const slash = rest.indexOf('/');
        if (slash === -1) {
          if (isMapping(value)) addScheme(rest, value);
        } else {
          const id = rest.slice(0, slash);
          if (id) addField(id, rest.slice(slash + 1), value);
        }
        continue;
      }
      walk(value, depth + 1);
    }
  };
  walk(doc, 0);
  return schemes;
}

/** 單一 scheme 裡的顏色欄位；同名欄位只取第一個，避免巢狀重複時覆蓋。 */
function schemeColors(scheme: Record<string, unknown>): Partial<CandidateColors> {
  const colors: Partial<CandidateColors> = {};
  for (const [key, value] of Object.entries(scheme)) {
    const bareKey = key.replace(/^style\//, '');
    const field = RIME_KEY_TO_FIELD.get(bareKey);
    if (!field || colors[field] !== undefined) continue;
    const color = rimeToColor(value);
    if (color) colors[field] = color;
  }
  return colors;
}

/** 解析匯入的 YAML：接受本擴充匯出的格式、Rime 的 preset_color_schemes、或單一顏色方案。 */
export function parseCandidateThemeYaml(text: string): CandidateThemeImport {
  const warnings: string[] = [];
  if (!text.trim()) return { warnings, error: '請貼上 YAML 內容' };
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (error) {
    return { warnings, error: `YAML 解析失敗：${(error as Error).message}` };
  }
  if (!isMapping(doc)) return { warnings, error: 'YAML 內容不是物件' };

  const styles: { fontFamily?: string; radius?: number; spacing?: number } = {};
  const singlePalette: Partial<CandidateColors> = {};
  const colorsSeen = new Set<keyof CandidateColors>();
  let colorScheme = '';
  let colorSchemeDark = '';

  // 只走訪 style／單一 palette；scheme 裡的顏色另外由 collectSchemes 處理，
  // 才不會出現「dark scheme 的顏色先被看到、light 反而被蓋掉」。
  const visitStyle = (node: unknown, depth: number): void => {
    if (!isMapping(node) || depth > 8) return;
    for (const [key, value] of Object.entries(node)) {
      if (key === SCHEMES_KEY || key.startsWith(`${SCHEMES_KEY}/`)) continue;
      if (isMapping(value)) {
        visitStyle(value, depth + 1);
        continue;
      }
      // Rime 的 custom.yaml 會把 style 底下的 key 寫成 `style/font_face`、
      // `style/line_spacing`；匯出的 YAML 也長這樣，比對前先去掉前綴。
      const bareKey = key.replace(/^style\//, '');
      if (bareKey === 'font_face' && typeof value === 'string') {
        // 匯入 Rime 主題的 font_face 同樣走 sanitize，無效即丟並記 warning。
        const font = sanitizeFontFamily(value);
        if (!font) warnings.push(`已忽略 font_face：字型名不合法（${String(value).slice(0, 40)}）`);
        else styles.fontFamily = font;
      }
      else if (bareKey === 'font_point' && Number.isFinite(Number(value))) {
        // Rime 的 font_point 是 pt；這裡只當成「使用者偏好」參考，不覆寫 px 設定。
        warnings.push(`已忽略 font_point: ${String(value)}（請用「字級」調整 px）`);
      } else if (bareKey === 'corner_radius' && Number.isFinite(Number(value))) styles.radius = Number(value);
      else if (bareKey === 'line_spacing' && Number.isFinite(Number(value))) styles.spacing = Number(value);
      else if (bareKey === 'color_scheme' && typeof value === 'string') colorScheme = value;
      else if (bareKey === 'color_scheme_dark' && typeof value === 'string') colorSchemeDark = value;
      const field = RIME_KEY_TO_FIELD.get(bareKey);
      if (field) {
        const color = rimeToColor(value);
        if (color && !colorsSeen.has(field)) {
          colorsSeen.add(field);
          singlePalette[field] = color;
        }
      }
    }
  };
  visitStyle(doc, 0);

  const schemes = collectSchemes(doc);
  const overrides: Partial<CandidateColors> = {};
  const darkOverrides: Partial<CandidateColors> = {};

  if (schemes.size > 0) {
    const ids = [...schemes.keys()];
    const first = ids[0]!;
    let lightId = colorScheme && schemes.has(colorScheme) ? colorScheme : '';
    if (!lightId) {
      if (colorScheme) warnings.push(`找不到 color_scheme「${colorScheme}」，改取第一組「${first}」`);
      else warnings.push('未指定 color_scheme，取第一組');
      lightId = first;
    }
    Object.assign(overrides, schemeColors(schemes.get(lightId)!));

    if (ids.length > 1) {
      let darkId = colorSchemeDark && schemes.has(colorSchemeDark) ? colorSchemeDark : '';
      if (!darkId) {
        const fallback = ids.find((id) => id !== lightId) ?? first;
        warnings.push(
          colorSchemeDark
            ? `找不到 color_scheme_dark「${colorSchemeDark}」，改取「${fallback}」`
            : `未指定 color_scheme_dark，取「${fallback}」`,
        );
        darkId = fallback;
      }
      // 明暗指向同一組時只留一組 overrides，深色自然沿用。
      if (darkId !== lightId) Object.assign(darkOverrides, schemeColors(schemes.get(darkId)!));
    } else if (colorSchemeDark && colorSchemeDark !== lightId && !schemes.has(colorSchemeDark)) {
      warnings.push(`找不到 color_scheme_dark「${colorSchemeDark}」對應的方案`);
    }
  } else {
    // 舊格式：整份文件只有一組 palette（可能放在 patch 或頂層）。
    Object.assign(overrides, singlePalette);
  }

  const theme: Partial<CandidateTheme> = { preset: 'follow', overrides };
  if (styles.fontFamily !== undefined) theme.fontFamily = styles.fontFamily;
  if (styles.radius !== undefined) theme.radius = styles.radius;
  if (styles.spacing !== undefined) theme.spacing = styles.spacing;
  if (Object.keys(darkOverrides).length) theme.overridesDark = darkOverrides;

  if (!Object.keys(overrides).length && !theme.fontFamily && theme.radius === undefined) {
    return { warnings, error: '找不到可辨識的 Rime 主題欄位（back_color、text_color…）' };
  }
  return { theme, warnings };
}
