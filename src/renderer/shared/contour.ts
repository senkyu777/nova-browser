import type { VisualizerSettings } from '../../shared/visualizer';
import { cssColor } from './look';

/** Сколько полос спектра получает рисунок: от басов к высоким частотам. */
export const BANDS = 28;
/** На столько холст выступает за вкладку. Дальше место занимают край окна и соседние вкладки. */
export const ROOM = { top: 6, right: 4, bottom: 2, left: 4 };
const STEP = 2;
const BAR = 3;
const GAP = 3;
const SPARKS = 64;

interface Spark {
  at: number;
  speed: number;
  depth: number;
  drift: number;
  life: number;
  size: number;
}

/**
 * Рисует звук вокруг вкладки. Точки контура посчитаны заранее, поэтому кадр
 * стоит долю миллисекунды. Место под названием приглушено: текст лежит выше.
 */
export class Contour {
  private readonly ctx: CanvasRenderingContext2D;
  private settings: VisualizerSettings | null = null;
  private dpr = 1;
  private width = 0;
  private height = 0;
  private round = 0;
  /** x, y и направление внутрь для каждой точки контура, начиная с середины нижнего края. */
  private points = new Float32Array(0);
  private count = 0;
  private paint: CanvasGradient | string = '';
  private glow = '';
  private outline = new Path2D();
  private shade: HTMLCanvasElement | null = null;
  private sparks: Spark[] = [];
  private energy = 0;
  private beat = 0;
  private phase = 0;
  /** Вкладка внизу переходит в панель (стиль Glass): линии там не проводим. */
  private open = false;

  constructor(readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
  }

  /** Размер вкладки, её скругление, цвета. Вызывается, когда что-то из этого изменилось. */
  fit(settings: VisualizerSettings): void {
    this.settings = settings;
    const { canvas } = this;
    const dpr = (this.dpr = devicePixelRatio);
    const [wide, tall] = [canvas.clientWidth, canvas.clientHeight];
    this.width = wide - ROOM.left - ROOM.right;
    this.height = tall - ROOM.top - ROOM.bottom;
    canvas.style.setProperty('--bright', String(settings.brightness / 100));
    if (this.width < 20 || this.height < 10) return void (this.count = 0);
    const [w, h] = [Math.round(wide * dpr), Math.round(tall * dpr)];
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const round = Number.parseFloat(getComputedStyle(canvas.parentElement!).borderTopLeftRadius) || 0;
    this.open = getComputedStyle(canvas).getPropertyValue('--viz-open').trim() === '1';
    this.round = Math.min(round, this.height / 2, this.width / 2);
    this.trace(this.round);
    this.shade = this.mask();

    const accent = settings.color.startsWith('#') ? settings.color : cssColor('--accent');
    if (settings.color === 'rainbow' || settings.style === 'rainbow') {
      const rainbow = this.ctx.createLinearGradient(0, 0, wide, 0);
      for (const [at, hue] of [[0, 330], [0.25, 280], [0.5, 220], [0.75, 170], [1, 130]] as const) rainbow.addColorStop(at, `oklch(0.75 0.16 ${hue})`);
      this.paint = rainbow;
      this.glow = 'oklch(0.7 0.15 250)';
    } else this.paint = this.glow = accent;
  }

  private trace(r: number): void {
    const { width: w, height: h } = this;
    const [x0, y0] = [ROOM.left, ROOM.top];
    const out: number[] = [];
    const line = (ax: number, ay: number, bx: number, by: number, nx: number, ny: number): void => {
      const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / STEP));
      for (let i = 0; i < n; i++) out.push(ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n, nx, ny);
    };
    const corner = (cx: number, cy: number, from: number): void => {
      const n = Math.round((r * Math.PI) / 2 / STEP);
      for (let i = 0; i < n; i++) {
        const a = from + (i / n) * (Math.PI / 2);
        out.push(cx + r * Math.cos(a), cy + r * Math.sin(a), -Math.cos(a), -Math.sin(a));
      }
    };
    const [x1, y1, mid] = [x0 + w, y0 + h, x0 + w / 2];
    const { open } = this;
    const foot = open ? this.canvas.clientHeight : y1 - r;
    if (!open) {
      line(mid, y1, x0 + r, y1, 0, -1);
      corner(x0 + r, y1 - r, Math.PI / 2);
    }
    line(x0, foot, x0, y0 + r, 1, 0);
    corner(x0 + r, y0 + r, Math.PI);
    line(x0 + r, y0, x1 - r, y0, 0, 1);
    corner(x1 - r, y0 + r, -Math.PI / 2);
    line(x1, y0 + r, x1, foot, -1, 0);
    if (!open) {
      corner(x1 - r, y1 - r, 0);
      line(x1 - r, y1, mid, y1, 0, -1);
    }
    this.points = Float32Array.from(out);
    this.count = out.length / 4;
    this.outline = new Path2D();
    const inner = Math.max(0, r - 1);
    if (open) {
      this.outline.moveTo(x0 + 1, foot);
      this.outline.arcTo(x0 + 1, y0 + 1, x0 + 1 + inner, y0 + 1, inner);
      this.outline.arcTo(x1 - 1, y0 + 1, x1 - 1, y0 + 1 + inner, inner);
      this.outline.lineTo(x1 - 1, foot);
    } else this.outline.roundRect(x0 + 1, y0 + 1, w - 2, h - 2, inner);
  }

  /** Пятно с мягким краем там, где название и кнопки. */
  private mask(): HTMLCanvasElement {
    const el = document.createElement('canvas');
    el.width = this.canvas.width;
    el.height = this.canvas.height;
    const c = el.getContext('2d')!;
    c.scale(this.dpr, this.dpr);
    c.filter = `blur(${3 * this.dpr}px)`;
    c.fillStyle = 'rgb(0 0 0 / 0.72)';
    c.beginPath();
    c.roundRect(ROOM.left + 8, ROOM.top + 8, this.width - 16, this.height - 16, 8);
    c.fill();
    return el;
  }

  reset(): void {
    this.sparks = [];
    this.energy = this.beat = 0;
    this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /** Громкость в точке контура: внизу посередине басы, наверху самые высокие частоты. */
  private level(levels: ArrayLike<number>, i: number): number {
    const { count } = this;
    const way = (Math.min(i, count - i) / (count / 2)) * (BANDS - 1);
    const k = Math.min(BANDS - 2, Math.floor(way));
    return levels[k]! + (levels[k + 1]! - levels[k]!) * (way - k);
  }

  /** levels: BANDS чисел от 0 до 1. dt: секунды с прошлого кадра. */
  draw(levels: ArrayLike<number>, dt: number): void {
    const { ctx, canvas, settings, dpr } = this;
    if (!settings || !this.count) return;
    let low = 0;
    for (let i = 0; i < 8; i++) low += levels[i]! / 8;
    this.beat = Math.max(0, low - this.energy);
    this.energy = low > this.energy ? low : this.energy + (low - this.energy) * Math.min(1, dt * 7);
    this.phase += dt * (1.5 + 5 * this.energy);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = ctx.fillStyle = this.paint;
    ctx.shadowColor = this.glow;
    ctx.shadowBlur = 0;
    if (settings.style === 'classic') return this.classic(levels, settings.height);
    if (settings.style === 'drops') return this.flip(() => this.classic(levels, settings.height));
    this[settings.style](levels, settings.height * 0.6, dt);

    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
    ctx.globalCompositeOperation = 'destination-out';
    ctx.drawImage(this.shade!, 0, 0);
    if (this.open && settings.style !== 'bottom' && settings.style !== 'top') this.melt();
    ctx.globalCompositeOperation = 'source-over';
  }

  /** Рисунок растворяется к низу вкладки, где начинается панель. */
  private melt(): void {
    const { ctx, canvas, dpr } = this;
    const from = canvas.height - 17 * dpr;
    const fade = ctx.createLinearGradient(0, from, 0, canvas.height - 6 * dpr);
    fade.addColorStop(0, 'transparent');
    fade.addColorStop(1, '#000');
    ctx.fillStyle = fade;
    ctx.fillRect(0, from, canvas.width, canvas.height - from);
  }

  /** Контур, который звук вдавливает внутрь, а волна несёт от басов к высоким. */
  private ring(levels: ArrayLike<number>, reach: number): Path2D {
    const { points, count, phase } = this;
    const path = new Path2D();
    for (let i = 0; i < count; i++) {
      const way = Math.min(i, count - i) * STEP;
      const d = 1 + this.level(levels, i) * reach * (0.55 + 0.45 * Math.sin(way * 0.16 - phase * 2.4));
      const x = points[i * 4]! + points[i * 4 + 2]! * d;
      const y = points[i * 4 + 1]! + points[i * 4 + 3]! * d;
      if (i) path.lineTo(x, y);
      else path.moveTo(x, y);
    }
    if (!this.open) path.closePath();
    return path;
  }

  private wave(levels: ArrayLike<number>, reach: number): void {
    const { ctx } = this;
    const ring = this.ring(levels, reach);
    const body = new Path2D(this.outline);
    body.addPath(ring);
    ctx.globalAlpha = 0.28;
    ctx.fill(body, 'evenodd');
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 6 * this.dpr;
    ctx.lineWidth = 1.8;
    ctx.stroke(ring);
  }

  private bars(levels: ArrayLike<number>, reach: number): void {
    const { ctx, points, count } = this;
    const path = new Path2D();
    const total = Math.floor((count * STEP) / (BAR + GAP) / 2) * 2;
    for (let n = 0; n < total; n++) {
      const i = Math.floor(((n + 0.5) / total) * count);
      const [x, y, nx, ny] = [points[i * 4]!, points[i * 4 + 1]!, points[i * 4 + 2]!, points[i * 4 + 3]!];
      const size = 0.5 + this.level(levels, i) * reach;
      path.moveTo(x + nx * 1.5, y + ny * 1.5);
      path.lineTo(x + nx * (1.5 + size), y + ny * (1.5 + size));
    }
    ctx.lineWidth = BAR;
    ctx.shadowBlur = 5 * this.dpr;
    ctx.stroke(path);
  }

  private pulse(_levels: ArrayLike<number>, reach: number): void {
    const { ctx, energy: e, outline } = this;
    for (const [wide, alpha] of [[reach * 1.8 * e, 0.16 * e], [reach * 0.9 * e, 0.3 * e], [3 + 2 * e, 0.45 * e]] as const) {
      ctx.globalAlpha = alpha;
      ctx.lineWidth = Math.max(0.5, wide);
      ctx.stroke(outline);
    }
    ctx.globalAlpha = 0.3 + 0.7 * e;
    ctx.shadowBlur = (4 + 10 * e) * this.dpr;
    ctx.lineWidth = 1.5 + e;
    ctx.stroke(outline);
  }

  private particles(_levels: ArrayLike<number>, reach: number, dt: number): void {
    const { ctx, sparks, points, count, energy } = this;
    let born = energy * 40 * dt + this.beat * 14;
    while (sparks.length < SPARKS && Math.random() < born--) {
      const side = Math.random() < 0.5 ? 1 : -1;
      sparks.push({
        at: Math.random() * count,
        speed: side * (12 + Math.random() * 26),
        depth: 1 + Math.random() * 2,
        drift: Math.random() * reach,
        life: 1,
        size: 0.8 + Math.random() * 1.3,
      });
    }
    ctx.globalAlpha = 0.25 + 0.35 * energy;
    ctx.lineWidth = 1.2;
    ctx.stroke(this.outline);
    // Одинаковые по яркости искры рисуются разом: так дешевле, чем по одной.
    const layers = [new Path2D(), new Path2D(), new Path2D()];
    for (let n = sparks.length - 1; n >= 0; n--) {
      const s = sparks[n]!;
      s.life -= dt * 0.9;
      if (s.life <= 0) {
        sparks.splice(n, 1);
        continue;
      }
      const at = s.at + s.speed * (0.4 + 1.6 * energy) * dt;
      // У открытого контура концы далеко друг от друга: искра гаснет, а не перескакивает.
      if (this.open && (at < 0 || at >= count)) s.life = 0;
      s.at = (at + count) % count;
      s.depth += s.drift * dt * 0.9;
      const i = Math.floor(s.at) % count;
      const x = points[i * 4]! + points[i * 4 + 2]! * s.depth;
      const y = points[i * 4 + 1]! + points[i * 4 + 3]! * s.depth;
      const path = layers[Math.min(2, Math.floor(s.life * 3))]!;
      path.moveTo(x + s.size, y);
      path.arc(x, y, s.size, 0, Math.PI * 2);
    }
    ctx.shadowBlur = 5 * this.dpr;
    layers.forEach((path, i) => {
      ctx.globalAlpha = 0.35 + 0.32 * i;
      ctx.fill(path);
    });
  }

  private rainbow(levels: ArrayLike<number>, reach: number): void {
    const { ctx } = this;
    const turn = ctx.createConicGradient(this.phase * 0.8, ROOM.left + this.width / 2, ROOM.top + this.height / 2);
    for (let i = 0; i <= 6; i++) turn.addColorStop(i / 6, `oklch(0.76 0.17 ${(i * 60) % 360})`);
    ctx.strokeStyle = turn;
    const ring = this.ring(levels, reach * 0.6);
    ctx.globalAlpha = 0.28;
    ctx.lineWidth = 4 + 7 * this.energy;
    ctx.stroke(ring);
    ctx.globalAlpha = 1;
    ctx.lineWidth = 2 + this.energy;
    ctx.stroke(ring);
  }

  private bottom(levels: ArrayLike<number>, reach: number): void {
    // У открытой вкладки низа нет: свет висит чуть выше панели и гаснет в обе стороны.
    this.inside(() => this.glowFrom(levels, reach, ROOM.top + this.height - (this.open ? 5 : 0), this.open));
  }

  private top(levels: ArrayLike<number>, reach: number): void {
    this.inside(() => this.flip(() => this.glowFrom(levels, reach, ROOM.top + this.height, false)));
  }

  /** За скруглённые края вкладки свет не выходит. */
  private inside(draw: () => void): void {
    const { ctx } = this;
    ctx.save();
    ctx.clip(this.outline);
    draw();
    ctx.restore();
  }

  /** Тот же рисунок, но от верхнего края вниз. */
  private flip(draw: () => void): void {
    const { ctx } = this;
    ctx.save();
    ctx.translate(0, ROOM.top * 2 + this.height);
    ctx.scale(1, -1);
    draw();
    ctx.restore();
  }

  /** Мягкий свет от края: к углам и вдаль гаснет сам, без линии по краю. */
  private glowFrom(levels: ArrayLike<number>, reach: number, floor: number, floating: boolean): void {
    const { ctx, width, energy, dpr } = this;
    const n = 28;
    const [left, wide] = [ROOM.left + 10, width - 20];
    const rise: number[] = [];
    for (let i = 0; i <= n; i++) {
      const way = Math.abs(i / n - 0.5) * 2;
      const at = way * (BANDS - 2);
      const k = Math.floor(at);
      rise.push((0.6 + (levels[k]! + (levels[k + 1]! - levels[k]!) * (at - k)) * reach * 1.8) * (1 - way ** 4));
    }
    const hill = (up: number, down: number): Path2D => {
      const path = new Path2D();
      let [px, py] = [left, floor];
      path.moveTo(px, py);
      const to = (x: number, y: number): void => {
        path.quadraticCurveTo(px, py, (px + x) / 2, (py + y) / 2);
        [px, py] = [x, y];
      };
      for (let i = 1; i <= n; i++) to(left + (wide * i) / n, floor - rise[i]! * up);
      for (let i = n - 1; i >= 0; i--) to(left + (wide * i) / n, floor + Math.min(3, rise[i]!) * down);
      path.closePath();
      return path;
    };
    const down = floating ? 0.35 : 1;
    ctx.filter = `blur(${3.5 * dpr}px)`;
    ctx.globalAlpha = 0.4 + 0.3 * energy;
    ctx.fill(hill(1, down));
    ctx.filter = `blur(${2 * dpr}px)`;
    ctx.globalAlpha = 0.45 + 0.5 * energy;
    ctx.fill(hill(0.55, down));
    ctx.filter = 'none';
  }

  /** Середина: басы, к краям частоты растут. */
  private classic(levels: ArrayLike<number>, tall: number): void {
    const { ctx, width, height } = this;
    // На скруглённые углы полосы не заходят.
    const inner = width - 2 * Math.max(10, this.round);
    const count = Math.max(4, Math.floor((inner + GAP) / (BAR + GAP)));
    const left = ROOM.left + (width - (count * (BAR + GAP) - GAP)) / 2;
    const floor = ROOM.top + height;
    const bars = new Path2D();
    for (let i = 0; i < count; i++) {
      const way = Math.abs(i - (count - 1) / 2) / (count / 2);
      const level = levels[Math.min(BANDS - 1, Math.round(way * (BANDS - 1)))]!;
      const size = Math.max(2, Math.min(height, level * tall));
      bars.roundRect(left + i * (BAR + GAP), floor - size - 1, BAR, size, 1.5);
    }
    if (typeof this.paint === 'string') {
      // Кверху полосы бледнеют: название вкладки над ними должно читаться.
      const rise = ctx.createLinearGradient(0, floor, 0, floor - tall);
      rise.addColorStop(0, this.paint);
      rise.addColorStop(1, `color-mix(in srgb, ${this.paint} 45%, transparent)`);
      ctx.fillStyle = rise;
    }
    ctx.shadowBlur = 7 * this.dpr;
    ctx.fill(bars);
  }
}
