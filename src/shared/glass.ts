// Стиль Glass: сколько краски в стекле, решают ползунок и читаемость текста.
import { alpha, colorsOf, contrast, mix, readable, type Palette } from './theme';

export interface Glass {
  /** Прозрачность и размытие, в процентах и пикселях. */
  clear: number;
  blur: number;
}

export const GLASS: Glass = { clear: 90, blur: 28 };
export const GLASS_LIMITS = { clear: [0, 100], blur: [0, 60] } as const;

export function cleanGlass(raw: unknown): Glass {
  const v = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Record<keyof Glass, unknown>>;
  const pick = (k: keyof Glass): number => {
    const [min, max] = GLASS_LIMITS[k];
    const n = v[k];
    return typeof n === 'number' && Number.isFinite(n) ? Math.round(Math.max(min, Math.min(max, n))) : GLASS[k];
  };
  return { clear: pick('clear'), blur: pick('blur') };
}

/** С запасом до 4,5: соседние карточки ещё бросают на стекло тень. */
const TEXT_MIN = 5.7;
const SOLID = 0.95;
/** Тон самого стекла (--sheen, у меню --sheen-pop) и слои поверх него (кнопки, поля): доли цвета текста. Слои заданы в glass.css. */
const SHEEN = 0.06;
const LAYER = 0.09;
/** Краска под выбранным пунктом, --accent-soft. */
const CHOSEN = 0.16;
/** Сжимает яркость фона: и белое фото, и чёрное оказываются в известных пределах. */
const SQUEEZE = 0.6;

const gray = (v: number): string => `#${Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0').repeat(3)}`;
const between = (a: number, b: number, t: number): number => a + (b - a) * t;

/**
 * Фон под стеклом может быть любым. Фильтр загоняет его яркость в пределы
 * [lo, hi], поэтому худший случай известен заранее, и прозрачность ограничена
 * так, чтобы текст читался и на нём.
 */
export function glassOf(p: Palette, g: Glass) {
  const c = colorsOf(p);
  const light = c.dark ? 0.5 : 1.22;
  const [lo, hi] = [(0.5 - SQUEEZE / 2) * light, (0.5 + SQUEEZE / 2) * light].map(gray) as [string, string];
  const under = (a: number): string[] =>
    [lo, hi].flatMap((v) => {
      const glass = mix(v, c.surface, a);
      return [glass, mix(glass, c.text, SHEEN)].flatMap((g) => [g, mix(g, c.text, LAYER), mix(g, c.accent, CHOSEN)]);
    });
  const legible = (a: number): boolean => under(a).every((v) => contrast(c.text, v) >= TEXT_MIN);
  let least = 0.16;
  while (least < SOLID && !legible(least)) least += 0.02;
  const tint = between(SOLID, least, g.clear / 100);
  const on = under(tint);
  const accent = readable(c.accent, on, 3);
  return {
    tint,
    on,
    vars: {
      '--glass-tint': alpha(c.surface, Math.round(tint * 100) / 100),
      // Насыщенность до сжатия: пределы яркости она не расширяет, поэтому на читаемость не влияет.
      '--glass-filter': `blur(${g.blur}px) saturate(3.2) contrast(${SQUEEZE}) brightness(${light})`,
      // Рамок и теней у стекла нет: от фона его отделяет только тон. В светлой теме карточки и так белее фона.
      '--sheen': c.dark ? alpha(c.text, SHEEN) : 'transparent',
      '--sheen-pop': alpha(c.text, SHEEN),
      // Вкладка и адресная строка: светлое стекло белеет, тёмное лишь слегка светлеет.
      '--lens': c.dark ? alpha(c.text, 0.085) : alpha('#ffffff', 0.5),
      '--text-2': readable(mix(c.text, c.bg, 0.24), on, TEXT_MIN),
      '--text-3': readable(mix(c.text, c.bg, 0.36), on, TEXT_MIN),
      '--accent': accent,
      '--on-accent': readable(mix(c.bg, accent, 0.08), [accent], 4.5),
    } as Record<string, string>,
    /** Доля цвета темы поверх размытого рабочего стола, который рисует Windows. */
    window: between(0.94, c.dark ? 0.32 : 0.48, g.clear / 100),
  };
}

export const glassCss = (p: Palette, g: Glass): string =>
  `:root{${Object.entries(glassOf(p, g).vars).map(([k, v]) => `${k}:${v}`).join(';')}}\n`;
