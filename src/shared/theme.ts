// Темы: шесть цветов задаёт человек, остальные вычисляются из них.

export interface Palette {
  /** Окно и фон страниц. */
  bg: string;
  /** Карточки, меню, адресная строка. */
  surface: string;
  text: string;
  accent: string;
  /** Свет в центре главной страницы и заставки. */
  sky: string;
  star: string;
}

export interface Theme {
  id: string;
  name: string;
  palette: Palette;
}

export const PALETTE_LABELS: Record<keyof Palette, string> = {
  bg: 'Фон',
  surface: 'Панели',
  text: 'Текст',
  accent: 'Акцент',
  sky: 'Небо',
  star: 'Звёзды',
};
export const PALETTE_KEYS = Object.keys(PALETTE_LABELS) as (keyof Palette)[];

const theme = (id: string, name: string, ...c: [string, string, string, string, string, string]): Theme => ({
  id,
  name,
  palette: { bg: c[0], surface: c[1], text: c[2], accent: c[3], sky: c[4], star: c[5] },
});

export const THEMES: Theme[] = [
  theme('dark', 'Тёмная', '#05070f', '#0c1122', '#e6ebfa', '#6c9dff', '#0b1431', '#d5e0ff'),
  theme('light', 'Светлая', '#edf1f9', '#ffffff', '#1a2236', '#2456c8', '#d9e4fb', '#5c78bd'),
  theme('space', 'Космос', '#0b0618', '#170e2d', '#f0e9ff', '#b283ff', '#2b1256', '#f2dfff'),
  theme('sunset', 'Закат', '#1b0b15', '#2a1321', '#ffece4', '#ff8f63', '#612340', '#ffe3c6'),
  theme('forest', 'Лес', '#07120d', '#0f2018', '#e6f4eb', '#62d191', '#143a28', '#e4f8d5'),
  theme('ocean', 'Океан', '#04141c', '#08232f', '#e1f4fa', '#3bc6dc', '#0b4056', '#d0f4ff'),
  theme('graphite', 'Графит', '#101113', '#1b1d20', '#efece6', '#f2b84b', '#2f2a20', '#ffe9bd'),
  theme('sakura', 'Сакура', '#fbeef3', '#ffffff', '#3a1c2a', '#b82f68', '#f8d3e1', '#c26a90'),
  theme('sand', 'Песок', '#f6efe3', '#fffbf4', '#33271a', '#99501a', '#eedbbb', '#b08650'),
];

const HEX = /^#[0-9a-f]{6}$/i;

export function isPalette(v: unknown): v is Palette {
  if (typeof v !== 'object' || v === null) return false;
  return PALETTE_KEYS.every((k) => HEX.test(String((v as Record<string, unknown>)[k])));
}

export const cleanPalette = (p: Palette): Palette =>
  Object.fromEntries(PALETTE_KEYS.map((k) => [k, p[k].toLowerCase()])) as unknown as Palette;

// ---------- Цвет ----------

type Rgb = [number, number, number];

const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const hex = (c: Rgb): string => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;

export const mix = (a: string, b: string, t: number): string => {
  const [x, y] = [rgb(a), rgb(b)];
  return hex(x.map((v, i) => v + (y[i]! - v) * t) as Rgb);
};
export const alpha = (c: string, a: number): string => `rgba(${rgb(c).join(', ')}, ${a})`;

const luminance = (c: string): number => {
  const [r, g, b] = rgb(c).map((v) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** Контраст по WCAG: от 1 до 21. Для обычного текста нужно не меньше 4,5. */
export const contrast = (a: string, b: string): number => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

const worst = (c: string, on: string[]): number => Math.min(...on.map((b) => contrast(c, b)));
const pole = (on: string[]): string => (worst('#ffffff', on) >= worst('#000000', on) ? '#ffffff' : '#000000');

/** Сдвигает цвет к белому или чёрному, пока он не станет читаемым на всех фонах. */
export function readable(color: string, on: string[], min: number): string {
  const target = pole(on);
  for (let t = 0; t < 1; t += 0.04) {
    const c = mix(color, target, t);
    if (worst(c, on) >= min) return c;
  }
  return target;
}

/** Приближает цвет к фону, пока разница не станет допустимой. */
function near(color: string, bg: string, max: number): string {
  for (let t = 0; t < 1; t += 0.04) {
    const c = mix(color, bg, t);
    if (contrast(c, bg) <= max) return c;
  }
  return bg;
}

export const TEXT_CONTRAST = 4.5;

/** Все цвета интерфейса. Контраст исправляется здесь, поэтому нечитаемая тема невозможна. */
export function colorsOf(p: Palette) {
  let { bg } = p;
  // На среднем сером не читается ни белый, ни чёрный текст: уводим фон в сторону.
  const away = pole([bg]) === '#ffffff' ? '#000000' : '#ffffff';
  while (contrast(bg, pole([bg])) < 9) bg = mix(bg, away, 0.06);
  const dark = pole([bg]) === '#ffffff';
  const surface = near(p.surface, bg, 1.35);
  const sky = near(p.sky, bg, dark ? 1.85 : 1.35);

  const tint = mix(p.text, p.accent, 0.62);
  const surface2 = mix(surface, tint, 0.05);
  const surface3 = mix(surface, tint, 0.1);
  const all = [bg, surface, surface2, surface3, sky];
  const text = readable(p.text, all, 7);
  const text2 = readable(mix(text, bg, 0.34), all, TEXT_CONTRAST);
  const text3 = readable(mix(text, bg, 0.5), all, TEXT_CONTRAST);
  const accent = readable(p.accent, all, TEXT_CONTRAST);
  const onAccent = readable(mix(bg, accent, 0.08), [accent], TEXT_CONTRAST);
  return {
    dark, bg, surface, surface2, surface3, sky, text, text2, text3, accent, onAccent, tint,
    deep: dark ? mix(bg, '#000000', 0.45) : mix(bg, tint, 0.05),
    star: readable(p.star, [bg, sky], 3),
    title: dark ? mix(text, '#ffffff', 0.5) : text,
  };
}

/** Цвета заставки. Она ночная всегда: у светлой темы ночь собирается из её акцента. */
export function nightOf(p: Palette) {
  const c = colorsOf(p);
  if (c.dark) return { bg: c.deep, sky: c.sky, star: c.star, title: c.title, accent: c.accent };
  const bg = mix('#04060d', c.accent, 0.05);
  const sky = mix('#04060d', c.accent, 0.3);
  return { bg, sky, star: mix('#ffffff', c.accent, 0.12), title: '#ffffff', accent: readable(p.accent, [bg, sky], TEXT_CONTRAST) };
}

/** Пояснения, что пришлось поправить в палитре ради читаемости. */
export function paletteNotes(p: Palette): string[] {
  const c = colorsOf(p);
  const fixed: Record<string, string> = { bg: c.bg, surface: c.surface, text: c.text, accent: c.accent, sky: c.sky, star: c.star };
  return PALETTE_KEYS.filter((k) => fixed[k] !== p[k].toLowerCase()).map((k) => PALETTE_LABELS[k].toLowerCase());
}

export function themeVars(p: Palette): Record<string, string> {
  const c = colorsOf(p);
  const shade = c.dark ? '#000000' : mix(c.text, c.bg, 0.2);
  const night = nightOf(p);
  return {
    'color-scheme': c.dark ? 'dark' : 'light',
    '--bg': c.bg,
    '--bg-deep': c.deep,
    '--surface': c.surface,
    '--surface-2': c.surface2,
    '--surface-3': c.surface3,
    '--pop': mix(c.surface, c.tint, 0.015),
    '--card': alpha(c.surface, c.dark ? 0.8 : 0.9),
    '--field': alpha(mix(c.surface, c.tint, 0.03), 0.86),
    '--line': alpha(c.tint, c.dark ? 0.13 : 0.24),
    '--hover': alpha(c.tint, 0.17),
    '--text': c.text,
    '--text-2': c.text2,
    '--text-3': c.text3,
    '--title': c.title,
    '--accent': c.accent,
    '--on-accent': c.onAccent,
    '--accent-soft': alpha(c.accent, 0.16),
    '--accent-line': alpha(c.accent, 0.22),
    '--accent-glow': alpha(c.accent, c.dark ? 0.2 : 0.14),
    '--accent-strong': alpha(c.accent, c.dark ? 0.5 : 0.25),
    '--glow': `0 0 24px ${alpha(c.accent, 0.22)}`,
    '--shadow': alpha(shade, c.dark ? 0.55 : 0.2),
    '--shade': alpha(c.dark ? c.deep : shade, c.dark ? 0.7 : 0.4),
    '--sky': c.sky,
    '--sky-mid': mix(c.bg, c.sky, 0.3),
    '--star': c.star,
    '--night': night.bg,
    '--night-sky': night.sky,
    '--night-star': night.star,
    '--night-title': night.title,
    '--night-accent': night.accent,
    '--tab-top': mix(c.surface3, c.accent, 0.04),
    '--tab-bottom': c.surface2,
  };
}

export const themeCss = (p: Palette): string =>
  `:root{${Object.entries(themeVars(p)).map(([k, v]) => `${k}:${v}`).join(';')}}\n`;
