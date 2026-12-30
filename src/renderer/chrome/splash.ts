import { $ } from '../shared/dom';
import { calm } from '../shared/motion';
import type { LaunchCheck } from './launch-check';

/** Без проверки обновлений заставка вместе с затуханием укладывается в две секунды. */
const HOLD_MS = 1500;
const LATEST_MS = 1540;
const FADE_MS = 440;
const SKIP_MS = 180;

/** Звёзды слетаются в точку, затем разлетаются по контуру логотипа и гаснут, когда проступает он сам. */
const GATHER_MS = 600;
const FORM_MS = 300;
const MELT_MS = 130;
const STARS = 120;

const between = (min: number, max: number): number => min + Math.random() * (max - min);
const clamp = (v: number): number => Math.max(0, Math.min(1, v));

/** Точка на контуре четырёхлучевой звезды, той же, что на значке. t: от 0 до 1, луч длиной 1. */
function outline(t: number): { x: number; y: number } {
  const side = Math.floor(t * 4) % 4;
  const k = (t * 4) % 1;
  const at = (angle: number, r: number): [number, number] => [r * Math.cos(angle), r * Math.sin(angle)];
  const start = (side - 1) * (Math.PI / 2);
  const [a, c, b] = [at(start, 1), at(start + Math.PI / 4, 0.17), at(start + Math.PI / 2, 1)];
  const mixed = (i: 0 | 1): number => (1 - k) ** 2 * a[i] + 2 * k * (1 - k) * c[i] + k ** 2 * b[i];
  return { x: mixed(0), y: mixed(1) };
}

interface Flying {
  /** Где звезда висит вначале: угол и расстояние до середины. */
  angle: number;
  far: number;
  /** Насколько закручивается путь. */
  turn: number;
  delay: number;
  size: number;
  bright: number;
  accent: boolean;
  target: { x: number; y: number };
}

function size(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const g = canvas.getContext('2d')!;
  const ratio = Math.min(devicePixelRatio, 2);
  const [w, hgt] = [Math.round(canvas.clientWidth * ratio), Math.round(canvas.clientHeight * ratio)];
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== hgt) canvas.height = hgt;
  g.setTransform(ratio, 0, 0, ratio, 0, 0);
  return g;
}

/** Рисует звёзды, пока не сложится логотип. Возвращает остановку. */
function fly(canvas: HTMLCanvasElement, mark: HTMLElement, began: number): () => void {
  const g = size(canvas);
  const [w, hgt] = [canvas.clientWidth, canvas.clientHeight];
  g.lineCap = 'round';
  const box = mark.getBoundingClientRect();
  const [cx, cy] = [box.left + box.width / 2, box.top + box.height / 2];
  // Цвета заданы на самой заставке: у светлых тем она всё равно тёмная.
  const look = getComputedStyle(canvas);
  const [star, accent] = ['--star', '--accent'].map((name) => look.getPropertyValue(name).trim()) as [string, string];

  const stars: Flying[] = Array.from({ length: STARS }, (_, i) => {
    const [x, y] = [between(-0.05, 1.05) * w - cx, between(-0.05, 1.05) * hgt - cy];
    return {
      angle: Math.atan2(y, x),
      far: Math.hypot(x, y),
      turn: between(0.35, 1.1),
      delay: between(0, 0.26),
      size: between(0.7, 1.9),
      bright: between(0.45, 1),
      accent: i % 4 === 0,
      target: outline((i + between(0, 0.6)) / STARS),
    };
  });
  const half = box.width / 2;

  let frame = 0;
  const draw = (now: number): void => {
    const time = now - began;
    g.clearRect(0, 0, w, hgt);
    const melt = 1 - clamp((time - GATHER_MS - FORM_MS) / MELT_MS);
    if (melt <= 0) return;
    for (const s of stars) {
      g.fillStyle = g.strokeStyle = s.accent ? accent : star;
      if (time < GATHER_MS) {
        const place = (ms: number): [number, number] => {
          const e = clamp((ms / GATHER_MS - s.delay) / (1 - s.delay)) ** 2.4;
          const [r, a] = [s.far * (1 - e), s.angle + s.turn * e];
          return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
        };
        const [x, y] = place(time);
        const [px, py] = place(Math.max(0, time - 46));
        g.globalAlpha = s.bright * clamp(time / 110);
        g.lineWidth = s.size * 1.5;
        g.beginPath();
        g.moveTo(px, py);
        // Нулевая линия с круглыми концами рисуется точкой.
        g.lineTo(x + 0.01, y);
        g.stroke();
      } else {
        const e = 1 - (1 - clamp((time - GATHER_MS) / FORM_MS)) ** 3;
        g.globalAlpha = s.bright * melt;
        g.beginPath();
        g.arc(cx + s.target.x * half * e, cy + s.target.y * half * e, s.size * (0.6 + 0.4 * melt), 0, Math.PI * 2);
        g.fill();
      }
    }
    frame = requestAnimationFrame(draw);
  };
  draw(began);
  return () => cancelAnimationFrame(frame);
}


/** Пока окна ещё не видно: холст готовится заранее, а ненужная заставка убирается, чтобы не задерживать запуск. */
export function prepareSplash(enabled: boolean): void {
  if (!enabled || calm()) $('#splash').remove();
  else size($<HTMLCanvasElement>('#splash canvas')).fillRect(0, 0, 1, 1);
  document.documentElement.dataset.ready = '';
}

/** Нажатие клавиши, пока клавиатура у страницы под заставкой. */
export let skipSplash = (_now?: boolean): void => {};

/**
 * Заставка пропускается нажатием мыши или клавиши. Проверку обновлений ждёт не дольше трёх секунд.
 * Первая страница загружается под ней, поэтому запуск она не задерживает.
 */
export function playSplash(enabled: boolean, check: LaunchCheck, leaving: (ms: number) => unknown, done: () => unknown): void {
  const splash = document.querySelector<HTMLElement>('#splash');
  let stop = (): void => {};
  const finish = (): void => {
    skipSplash = () => {};
    stop();
    splash?.remove();
    void done();
  };
  if (!enabled || !splash || document.hidden || calm()) return finish();

  let left = false;
  const leave = (ms: number): void => {
    if (left) return;
    left = true;
    removeEventListener('keydown', skip);
    splash.style.setProperty('--fade', `${ms}ms`);
    splash.classList.add('leave');
    void leaving(ms);
    setTimeout(finish, ms);
  };
  const skip = (e?: Event): void => {
    // Кнопки на заставке нажимаются, а не пропускают её. Пока есть вопрос, из клавиш её закрывает только Esc.
    if (e?.type === 'pointerdown' && (e.target as Element).closest('.actions')) return;
    if (e?.type !== 'pointerdown' && check.asking && (e as KeyboardEvent | undefined)?.key !== 'Escape') return;
    leave(SKIP_MS);
  };
  splash.addEventListener('pointerdown', skip);
  addEventListener('keydown', skip);
  skipSplash = (now) => (now ? leave(SKIP_MS) : skip());

  const end = (): void => void check.settled().then(() => leave(FADE_MS));
  const asked = performance.now();
  const begin = (now: number): void => {
    if (left) return;
    splash.classList.add('play');
    stop = fly($<HTMLCanvasElement>('#splash canvas'), mark, now);
    setTimeout(end, Math.min(HOLD_MS, LATEST_MS - (performance.now() - asked)));
  };
  const mark = $('#splash .mark');
  // В низком окне логотипу над словом меньше места.
  const box = mark.getBoundingClientRect();
  mark.style.setProperty('--lift', `${-Math.min(128, Math.max(0, box.top - 4))}px`);
  // Первый кадр после появления окна иногда ждёт видеокарту: отсчёт начинается, когда он уже на экране.
  requestAnimationFrame(() => requestAnimationFrame(begin));
  // Окно могли свернуть, и кадров не будет вовсе.
  setTimeout(end, LATEST_MS);
}
