import { TITLE_FONTS, type HomeTitle } from '../../shared/title';

const SIZE = 92;
/** Поля по бокам от надписи. */
const SIDES = 80;
const WIDEST = 960;

/** Ставит надпись и шрифт. Длинная уменьшается, чтобы поместиться в одну строку. */
export function applyTitle(places: HTMLElement[], t: HomeTitle): void {
  const text = t.text || 'Nova';
  const { family, weight } = TITLE_FONTS[t.font];
  const { style } = document.documentElement;
  const spare = getComputedStyle(document.documentElement).getPropertyValue('--font-display');
  const font = family ? `'${family}', ${spare}` : spare;
  const g = document.createElement('canvas').getContext('2d')!;
  g.font = `${weight} ${SIZE}px ${font}`;
  const room = Math.max(120, Math.min(WIDEST, innerWidth - SIDES));
  style.setProperty('--title-font', font);
  style.setProperty('--title-weight', String(weight));
  style.setProperty('--title-fit', String(Math.min(1, room / Math.max(1, g.measureText(text).width))));
  for (const el of places) {
    el.textContent = text;
    // Блик и свечение рисуют псевдоэлементы с тем же словом.
    el.dataset.text = text;
  }
}
