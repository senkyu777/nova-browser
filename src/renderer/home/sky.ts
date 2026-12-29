import { $, h } from '../shared/dom';
import { paintStars, someStars } from '../shared/backdrop';
import { cssColor } from '../shared/look';
import { calm, windowsMotion } from '../shared/motion';

const between = (min: number, max: number): number => min + Math.random() * (max - min);

/**
 * Звёздное небо. Неподвижные звёзды рисуются один раз. Кадры считаются только
 * пока летит падающая звезда, в остальное время страница не нагружает процессор.
 */
export class Sky {
  private readonly still = $<HTMLCanvasElement>('#stars');
  private readonly moving = $<HTMLCanvasElement>('#meteor');
  private readonly twinkles = $('#twinkles');
  private readonly stars = someStars(Math.round(between(31, 51)));
  private enabled = false;
  private visible = true;
  /** Цвет, которым звёзды уже нарисованы. */
  private color = cssColor('--star');
  private timer = 0;
  private frame = 0;

  constructor() {
    for (let i = 0; i < 9; i++) {
      const size = between(1.6, 2.8);
      this.twinkles.append(
        h('span', {
          class: 'twinkle',
          style:
            `left:${between(2, 98)}%;top:${between(2, 96)}%;width:${size}px;height:${size}px;` +
            `animation-duration:${between(3.5, 7)}s;animation-delay:-${between(0, 7)}s`,
        }),
      );
    }
    new ResizeObserver(() => this.resize()).observe(this.still);
    addEventListener('nova-look', () => {
      this.resize();
      this.sync();
    });
    document.addEventListener('visibilitychange', () => this.sync());
    windowsMotion.addEventListener('change', () => this.sync());
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    this.sync();
  }

  /** На фоне без звёзд небо не рисуется и не считает кадры. */
  setVisible(on: boolean): void {
    for (const el of [this.still, this.moving, this.twinkles]) el.hidden = !on;
    if (on && (!this.visible || cssColor('--star') !== this.color)) this.resize();
    if (on === this.visible) return;
    this.visible = on;
    this.sync();
  }

  private sync(): void {
    const run = this.enabled && this.visible && !document.hidden && !calm();
    document.body.classList.toggle('paused', !run);
    clearTimeout(this.timer);
    cancelAnimationFrame(this.frame);
    this.clearMeteor();
    // Первая звезда падает вскоре после открытия, дальше реже.
    if (run) this.schedule(between(900, 2200));
  }

  private schedule(wait = between(3500, 8000)): void {
    this.timer = window.setTimeout(() => this.fall(), wait);
  }

  private resize(): void {
    this.color = cssColor('--star');
    paintStars(this.still, this.stars);
    const ratio = devicePixelRatio;
    this.moving.width = Math.round(this.moving.clientWidth * ratio);
    this.moving.height = Math.round(this.moving.clientHeight * ratio);
    this.moving.getContext('2d')!.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  private clearMeteor(): void {
    this.moving.getContext('2d')!.clearRect(0, 0, this.moving.clientWidth, this.moving.clientHeight);
  }

  private fall(): void {
    const g = this.moving.getContext('2d')!;
    const { clientWidth: w, clientHeight: hgt } = this.moving;
    const toRight = Math.random() < 0.5;
    const angle = between(0.42, 0.72);
    const dx = Math.cos(angle) * (toRight ? 1 : -1);
    const dy = Math.sin(angle);
    const startX = toRight ? between(0.05, 0.55) * w : between(0.45, 0.95) * w;
    const startY = between(0.02, 0.28) * hgt;
    const distance = between(0.32, 0.5) * Math.max(w, 700);
    const tail = between(110, 170);
    const duration = between(1000, 1400);
    const star = cssColor('--star');
    const accent = cssColor('--accent');
    let began = 0;

    const draw = (now: number): void => {
      began ||= now;
      const t = Math.min(1, (now - began) / duration);
      g.clearRect(0, 0, w, hgt);
      // Иногда следом летит вторая.
      if (t >= 1) return this.schedule(Math.random() < 0.22 ? between(120, 500) : undefined);
      const eased = 1 - (1 - t) ** 1.7;
      const x = startX + dx * distance * eased;
      const y = startY + dy * distance * eased;
      // Хвост вырастает вместе с пройденным путём и тает к концу полёта.
      const length = Math.min(tail, distance * eased);
      const alpha = Math.min(1, t * 6) * (1 - t) ** 0.8;
      const line = g.createLinearGradient(x, y, x - dx * length, y - dy * length);
      const fade = (color: string, a: number): string => color + Math.round(255 * a).toString(16).padStart(2, '0');
      line.addColorStop(0, fade(star, 0.9 * alpha));
      line.addColorStop(0.3, fade(accent, 0.45 * alpha));
      line.addColorStop(1, fade(accent, 0));
      g.strokeStyle = line;
      g.lineWidth = 1.5;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x - dx * length, y - dy * length);
      g.stroke();
      g.fillStyle = fade(star, alpha);
      g.beginPath();
      g.arc(x, y, 1.5, 0, Math.PI * 2);
      g.fill();
      this.frame = requestAnimationFrame(draw);
    };
    this.frame = requestAnimationFrame(draw);
  }
}
