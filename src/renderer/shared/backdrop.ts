import { hasPicture, pictureUrl, type Background } from '../../shared/background';
import { h } from './dom';
import { cssColor } from './look';

export interface Star {
  x: number;
  y: number;
  r: number;
  alpha: number;
}

const between = (min: number, max: number): number => min + Math.random() * (max - min);
export const someStars = (count: number): Star[] =>
  Array.from({ length: count }, () => ({ x: Math.random(), y: Math.random(), r: between(0.45, 1.25), alpha: between(0.25, 0.8) }));

/** Неподвижные звёзды. Координаты в долях экрана, чтобы они оставались на местах при изменении окна. */
export function paintStars(canvas: HTMLCanvasElement, stars: Star[]): void {
  const { clientWidth: w, clientHeight: hgt } = canvas;
  canvas.width = Math.round(w * devicePixelRatio);
  canvas.height = Math.round(hgt * devicePixelRatio);
  const g = canvas.getContext('2d')!;
  g.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  g.fillStyle = cssColor('--star');
  for (const s of stars) {
    g.globalAlpha = s.alpha;
    g.beginPath();
    g.arc(s.x * w, s.y * hgt, s.r, 0, Math.PI * 2);
    g.fill();
  }
}

/** Картинка или цвет под содержимым страницы: на главной и под стеклом настроек. */
export class Backdrop {
  readonly root = h('div', { id: 'backdrop', 'aria-hidden': 'true' });
  private readonly picture = h('div', { class: 'picture' });
  private readonly dim = h('div', { class: 'dim' });

  constructor() {
    this.root.append(this.picture, this.dim);
    document.body.prepend(this.root);
  }

  show(b: Background): void {
    const picture = hasPicture(b);
    document.documentElement.classList.toggle('picture', picture);
    this.root.dataset.kind = b.kind;
    // На любой картинке звёзды белые, цвет из светлой темы на ней потерялся бы.
    if (picture) document.documentElement.style.setProperty('--star', '#ffffff');
    else document.documentElement.style.removeProperty('--star');
    const { style } = this.picture;
    style.backgroundImage = picture ? `url("${pictureUrl(b)}")` : '';
    style.backgroundPosition = style.transformOrigin = `${b.x}% ${b.y}%`;
    style.transform = b.zoom > 100 ? `scale(${b.zoom / 100})` : '';
    style.filter = picture && b.blur ? `blur(${b.blur}px)` : '';
    // Размытие делает края прозрачными, поэтому прячем их за границу окна.
    style.inset = picture && b.blur ? `-${b.blur * 2}px` : '0';
    this.dim.style.opacity = picture ? String(b.dim / 100) : '0';
  }
}

const linear = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** Яркость самых светлых и самых тёмных мест картинки в середине экрана, где стоит заголовок. */
export async function middle(b: Background): Promise<{ low: number; high: number } | null> {
  const img = new Image();
  img.src = pictureUrl(b);
  try {
    await img.decode();
  } catch {
    return null;
  }
  const W = 64;
  const H = Math.max(8, Math.round((W * innerHeight) / innerWidth));
  const canvas = new OffscreenCanvas(W, H);
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  const scale = Math.max(W / img.naturalWidth, H / img.naturalHeight) * (b.zoom / 100);
  const [w, hgt] = [img.naturalWidth * scale, img.naturalHeight * scale];
  g.drawImage(img, ((W - w) * b.x) / 100, ((H - hgt) * b.y) / 100, w, hgt);
  const { data } = g.getImageData(Math.round(W * 0.3), Math.round(H * 0.28), Math.round(W * 0.4), Math.max(1, Math.round(H * 0.22)));
  const levels: number[] = [];
  for (let i = 0; i < data.length; i += 4) {
    const [r, gr, bl] = [data[i]!, data[i + 1]!, data[i + 2]!].map((v) => linear((v / 255) * (1 - b.dim / 100))) as [number, number, number];
    levels.push(0.2126 * r + 0.7152 * gr + 0.0722 * bl);
  }
  levels.sort((x, y) => x - y);
  return { low: levels[Math.floor(levels.length * 0.05)]!, high: levels[Math.floor(levels.length * 0.95)]! };
}
