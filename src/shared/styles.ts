// Стили меняют форму, шрифты и эффекты, а цвета всегда берут из темы.
// Правила каждого стиля лежат в src/renderer/shared/styles/<имя>.css.

export type StyleName = 'standard' | 'glass' | 'neon' | 'retro' | 'paper' | 'minimal';

/** radius: скругление области страницы, его рисует само окно. */
export interface StyleInfo {
  title: string;
  hint: string;
  radius: number;
  /** Окно пропускает размытый рабочий стол (Windows 11). */
  acrylic?: boolean;
}

export const STYLES: Record<StyleName, StyleInfo> = {
  standard: { title: 'Стандарт', hint: 'Мягкое свечение и скругления.', radius: 12 },
  glass: { title: 'Glass', hint: 'Матовое стекло, под ним виден фон.', radius: 22, acrylic: true },
  neon: { title: 'Неон', hint: 'Тонкие светящиеся контуры.', radius: 6 },
  retro: { title: 'Ретро', hint: 'Прямые углы и объёмные кнопки.', radius: 0 },
  paper: { title: 'Бумага', hint: 'Книжный шрифт и тонкие линии.', radius: 3 },
  minimal: { title: 'Минимал', hint: 'Без рамок и теней, только цвет.', radius: 8 },
};
export const STYLE_NAMES = Object.keys(STYLES) as StyleName[];
