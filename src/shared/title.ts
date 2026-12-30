// Надпись на главной странице. Она же стоит на заставке: слово заставки перетекает в заголовок.

export const TITLE_FONTS = {
  standard: { name: 'Обычный', family: '', weight: 600 },
  strict: { name: 'Строгий', family: 'Bahnschrift', weight: 600 },
  book: { name: 'Книжный', family: 'Georgia', weight: 700 },
  wide: { name: 'Широкий', family: 'Arial Black', weight: 900 },
  poster: { name: 'Плакат', family: 'Impact', weight: 400 },
  code: { name: 'Машинка', family: 'Consolas', weight: 700 },
  hand: { name: 'От руки', family: 'Segoe Print', weight: 700 },
  script: { name: 'Пропись', family: 'Segoe Script', weight: 700 },
  comic: { name: 'Комикс', family: 'Comic Sans MS', weight: 700 },
} as const;
export type TitleFont = keyof typeof TITLE_FONTS;

export interface HomeTitle {
  /** Пусто: «Nova». */
  text: string;
  font: TitleFont;
}

export const TITLE: HomeTitle = { text: '', font: 'standard' };
export const TITLE_LENGTH = 24;

export function cleanTitle(raw: unknown): HomeTitle {
  const v = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Record<keyof HomeTitle, unknown>>;
  return {
    text: typeof v.text === 'string' ? [...v.text.replace(/\s+/g, ' ').trim()].slice(0, TITLE_LENGTH).join('') : '',
    font: typeof v.font === 'string' && Object.hasOwn(TITLE_FONTS, v.font) ? (v.font as TitleFont) : 'standard',
  };
}
