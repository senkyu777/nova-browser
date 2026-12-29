import { $, h } from '../shared/dom';
import { cssColor } from '../shared/look';

const between = (min: number, max: number): number => min + Math.random() * (max - min);

interface Star {
  x: number;
  y: number;
  r: number;
  alpha: number;
}

/**
 * Звёздное небо. Неподвижные звёзды рисуются один раз. Кадры считаются только
 * пока летит падающая звезда, в остальное время страница не нагружает процессор.
 */
export class Sky {
  private readonly still = $<HTMLCanvasElement>('#stars');
  private readonly moving = $<HTMLCanvasElement>('#meteor');
  private readonly twinkles = $('#twinkles');
  // Доли экрана, чтобы звёзды оставались на местах при изменении окна.
  private readonly stars: Star[];
  private enabled = false;
  private timer = 0;
  private frame = 0;

  constructor() {
    const count = Math.round(between(40, 60));
    const twinkling = 9;
    this.stars = Array.from({ length: count - twinkling }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: between(0.45, 1.25),
      alpha: between(0.25, 0.8),
    }));
    for (let i = 0; i < twinkling; i++) {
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
    addEventListener('nova-look', () => this.resize());
    document.addEventListener('visibilitychange', () => this.sync());
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    this.sync();
  }

  private sync(): void {
    const run = this.enabled && !document.hidden && !matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.body.classList.toggle('paused', !run);
    clearTimeout(this.timer);
    cancelAnimationFrame(this.frame);
    this.clearMeteor();
    if (run) this.schedule();
  }

  private schedule(): void {
    this.timer = window.setTimeout(() => this.fall(), between(5000, 10_000));
  }

  private resize(): void {
    const ratio = devicePixelRatio;
    const { clientWidth: w, clientHeight: hgt } = this.still;
    for (const c of [this.still, this.moving]) {
      c.width = Math.round(w * ratio);
      c.height = Math.round(hgt * ratio);
      c.getContext('2d')!.setTransform(ratio, 0, 0, ratio, 0, 0);
    }
    const g = this.still.getContext('2d')!;
    for (const s of this.stars) {
      g.globalAlpha = s.alpha;
      g.fillStyle = cssColor('--star');
      g.beginPath();
      g.arc(s.x * w, s.y * hgt, s.r, 0, Math.PI * 2);
      g.fill();
    }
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
      if (t >= 1) return this.schedule();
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
