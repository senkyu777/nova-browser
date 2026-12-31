import { cssColor } from '../shared/look';

type Rgb = [number, number, number];

const SIDE = 48;
const HUES = 24;
/** Меньше этой доли цветных точек: обложка чёрно-белая. */
const COLOURED = 0.05;

export interface Tint {
  /** Для полос и свечения. */
  color: string;
  /** Тот же цвет, но контрастнее: для слов поверх обложки. */
  text: string;
  /** Уже размытая крошечная обложка: растянутая на весь экран, она не нагружает видеокарту. */
  glow: HTMLCanvasElement;
}

const paper = (): [HTMLCanvasElement, CanvasRenderingContext2D] => {
  const el = document.createElement('canvas');
  el.width = el.height = SIDE;
  return [el, el.getContext('2d', { willReadFrequently: true })!];
};

function hsl([r, g, b]: Rgb): Rgb {
  const [max, min] = [Math.max(r, g, b) / 255, Math.min(r, g, b) / 255];
  const [l, d] = [(max + min) / 2, max - min];
  if (!d) return [0, 0, l];
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const h = max === x ? ((y - z) / d + 6) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return [h * 60, d / (1 - Math.abs(2 * l - 1)), l];
}

function rgb([h, s, l]: Rgb): Rgb {
  const f = (n: number): number => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

const light = (c: Rgb): number => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** Каких цветных точек больше, такой и цвет. Белое, серое и чёрное не считаются, пока есть цветное. */
export function mainColor(data: Uint8ClampedArray): Rgb {
  const bins = Array.from({ length: HUES }, () => ({ n: 0, h: 0, s: 0, l: 0 }));
  let coloured = 0;
  let grey = 0;
  for (let i = 0; i < data.length; i += 4) {
    const c: Rgb = [data[i]!, data[i + 1]!, data[i + 2]!];
    const [h, s, l] = hsl(c);
    grey += l;
    // Насыщенность тёмных и светлых точек глазом не видна.
    const seen = (Math.max(...c) - Math.min(...c)) / 255;
    if (seen < 0.14) continue;
    coloured++;
    const bin = bins[Math.floor((h / 360) * HUES) % HUES]!;
    // Важно, сколько точек, а не насколько они яркие: блёклые считаются лишь чуть слабее.
    const weight = Math.min(1, seen / 0.4);
    bin.n += weight;
    bin.h += h * weight;
    bin.s += s * weight;
    bin.l += l * weight;
  }
  const points = data.length / 4;
  if (coloured < points * COLOURED) return [0, 0, grey / points];
  // Один цвет часто делят соседние оттенки.
  const near = (i: number): number => bins[i]!.n + (bins[(i + 1) % HUES]!.n + bins[(i + HUES - 1) % HUES]!.n) * 0.6;
  let best = 0;
  for (let i = 1; i < HUES; i++) if (near(i) > near(best)) best = i;
  const bin = bins[best]!.n ? bins[best]! : bins[(best + 1) % HUES]!.n ? bins[(best + 1) % HUES]! : bins[(best + HUES - 1) % HUES]!;
  return [bin.h / bin.n, bin.s / bin.n, bin.l / bin.n];
}

/** Цвет обложки, поправленный так, чтобы крупные слова этого цвета читались на фоне темы. */
export async function tint(src: string): Promise<Tint | null> {
  const img = new Image();
  img.src = src;
  try {
    await img.decode();
  } catch {
    return null;
  }
  const [, c] = paper();
  c.drawImage(img, 0, 0, SIDE, SIDE);
  const [h, s, l] = mainColor(c.getImageData(0, 0, SIDE, SIDE).data);
  c.fillStyle = cssColor('--bg');
  c.fillRect(0, 0, 1, 1);
  const back = light([...c.getImageData(0, 0, 1, 1).data.slice(0, 3)] as Rgb);
  const dark = back < 0.18;
  const vivid = s ? Math.max(0.55, Math.min(0.95, s)) : 0;
  const readable = (from: number, contrast: number): number => {
    let level = from;
    const reads = (): boolean => {
      const mine = light(rgb([h, vivid, level]));
      return (Math.max(mine, back) + 0.05) / (Math.min(mine, back) + 0.05) >= contrast;
    };
    while (!reads() && level > 0.05 && level < 0.95) level += dark ? 0.02 : -0.02;
    return level;
  };
  const level = readable(dark ? Math.max(0.5, Math.min(0.75, l)) : Math.min(0.45, l), 4.2);
  const [glow, g] = paper();
  g.filter = 'blur(5px) saturate(1.5)';
  // С запасом по краям: размытие не должно показать пустоту.
  g.drawImage(img, -8, -8, SIDE + 16, SIDE + 16);
  const css = (l: number): string => `rgb(${rgb([h, vivid, l]).join(' ')})`;
  return { color: css(level), text: css(readable(level, 7)), glow };
}
