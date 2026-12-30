// Стили меняют форму, шрифты и эффекты, а цвета всегда берут из темы.
// Правила каждого стиля лежат в src/renderer/shared/styles/<имя>.css.

export type StyleName = 'standard' | 'glass' | 'neon' | 'retro' | 'paper' | 'minimal';

export interface StyleInfo {
  title: string;
  hint: string;
  /** Окно пропускает размытый рабочий стол (Windows 11). */
  acrylic?: boolean;
}

export const STYLES: Record<StyleName, StyleInfo> = {
  standard: { title: 'Стандарт', hint: 'Мягкое свечение и скругления.' },
  glass: { title: 'Glass', hint: 'Матовое стекло без рамок и теней, под ним виден фон.', acrylic: true },
  neon: { title: 'Неон', hint: 'Тонкие светящиеся контуры.' },
  retro: { title: 'Ретро', hint: 'Прямые углы и объёмные кнопки.' },
  paper: { title: 'Бумага', hint: 'Книжный шрифт и тонкие линии.' },
  minimal: { title: 'Минимал', hint: 'Без рамок и теней, только цвет.' },
};
export const STYLE_NAMES = Object.keys(STYLES) as StyleName[];
