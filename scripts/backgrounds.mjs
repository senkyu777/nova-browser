// Рисует готовые фоны главной страницы: node scripts/backgrounds.mjs
// Картинки собраны из простых фигур и градиентов, чужих изображений здесь нет.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const out = join(dirname(fileURLToPath(import.meta.url)), '../src/renderer/shared/backgrounds');
const W = 1920;
const H = 1080;

let seed = 1;
const random = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
const between = (a, b) => a + random() * (b - a);
const n = (v) => Math.round(v * 10) / 10;

const gradient = (id, stops, dir = 'x1="0" y1="0" x2="0" y2="1"') =>
  `<linearGradient id="${id}" ${dir}>${stops.map(([at, color, a = 1]) => `<stop offset="${at}" stop-color="${color}" stop-opacity="${a}"/>`).join('')}</linearGradient>`;
/** Свет, который тает плавно, без видимого края. */
const glow = (id, color, a) =>
  `<radialGradient id="${id}">${[1, 0.82, 0.5, 0.22, 0.06, 0].map((k, i) => `<stop offset="${i / 5}" stop-color="${color}" stop-opacity="${Math.round(a * k * 100) / 100}"/>`).join('')}</radialGradient>`;
const spot = (id, x, y, rx, ry, turn = 0) => `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="url(#${id})" transform="rotate(${turn} ${x} ${y})"/>`;
const sky = (id) => `<rect width="${W}" height="${H}" fill="url(#${id})"/>`;
const save = (name, defs, body) =>
  writeFile(join(out, `${name}.svg`), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice"><defs>${defs}</defs>${body}</svg>\n`);

/** Гладкая линия через точки. */
function curve(points) {
  let d = `M${n(points[0][0])} ${n(points[0][1])}`;
  for (let i = 0; i < points.length - 1; i++) {
    const [p0, p1, p2, p3] = [points[i - 1] ?? points[i], points[i], points[i + 1], points[i + 2] ?? points[i + 1]];
    d += `C${n(p1[0] + (p2[0] - p0[0]) / 6)} ${n(p1[1] + (p2[1] - p0[1]) / 6)} ${n(p2[0] - (p3[0] - p1[0]) / 6)} ${n(p2[1] - (p3[1] - p1[1]) / 6)} ${n(p2[0])} ${n(p2[1])}`;
  }
  return d;
}
const land = (points, fill) => `<path d="${curve(points)}V${H}H0Z" fill="${fill}"/>`;
/** Острый горный хребет: ломаная с убывающими отклонениями. */
function ridge(y, height, steps, fill) {
  let points = [[0, y + between(-height, height) / 3], [W, y + between(-height, height) / 3]];
  let k = height;
  for (let s = 0; s < steps; s++) {
    const next = [points[0]];
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1], points[i]];
      next.push([(a[0] + b[0]) / 2 + between(-0.12, 0.12) * (b[0] - a[0]), (a[1] + b[1]) / 2 + between(-k, k)], b);
    }
    points = next;
    k *= 0.52;
  }
  return `<path d="M${points.map((p) => p.map(n).join(' ')).join('L')}V${H}H0Z" fill="${fill}"/>`;
}
const waves = (y, height, count, shift) => Array.from({ length: count + 1 }, (_, i) => [(W / count) * i, y + Math.sin(i * 1.7 + shift) * height + between(-height, height) * 0.35]);
const stars = (count, top, color = '#fff') =>
  Array.from({ length: count }, () => `<circle cx="${n(between(0, W))}" cy="${n(between(0, top))}" r="${n(between(0.6, 1.9))}" fill="${color}" opacity="${n(between(0.3, 0.9))}"/>`).join('');

await mkdir(out, { recursive: true });

seed = 77;
await save(
  'aurora',
  gradient('s', [[0, '#050b1e'], [0.55, '#0c2740'], [1, '#174a52']]) +
    gradient('a', [[0, '#3df5b0', 0], [0.55, '#3df5b0', 0.62], [1, '#48c9ff', 0]]) +
    gradient('b', [[0, '#8f6bff', 0], [0.5, '#7a7bff', 0.5], [1, '#3df5b0', 0]]) +
    '<filter id="f" x="-10%" y="-20%" width="120%" height="140%"><feGaussianBlur stdDeviation="34 22"/></filter>',
  sky('s') +
    stars(110, 620) +
    `<g filter="url(#f)"><path d="M-80 470C260 250 470 560 820 380S1420 180 2000 400V130C1500 -40 1150 210 830 130S240 60 -80 210Z" fill="url(#a)"/><path d="M-80 620C330 470 640 650 1010 490S1560 330 2000 540V330C1600 170 1230 340 960 300S330 260 -80 420Z" fill="url(#b)"/></g>` +
    ridge(850, 130, 7, '#0a1c2b') +
    ridge(960, 80, 7, '#050f1a'),
);

seed = 4242;
await save(
  'nebula',
  gradient('s', [[0, '#0a0518'], [1, '#140a2c']]) +
    glow('a', '#ff5fa8', 0.62) + glow('b', '#6a5cff', 0.7) + glow('c', '#36c6ff', 0.5) + glow('d', '#ffb36b', 0.5) + glow('e', '#0a0518', 0.85),
  sky('s') +
    spot('b', 640, 420, 900, 460, -24) + spot('a', 1180, 560, 760, 330, -24) + spot('c', 420, 760, 620, 300, -24) + spot('d', 1300, 470, 330, 170, -24) + spot('e', 930, 560, 460, 90, -30) + spot('b', 1620, 230, 420, 260, -24) +
    stars(260, H) +
    Array.from({ length: 7 }, () => { const [x, y, r] = [between(80, W - 80), between(60, H - 60), between(2, 3.4)]; return `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r * 5)}" fill="#fff" opacity=".09"/><circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" fill="#fff"/>`; }).join(''),
);

seed = 31;
await save(
  'mountains',
  gradient('s', [[0, '#2b2a5e'], [0.34, '#8a4a7d'], [0.6, '#f08a6b'], [0.8, '#ffd3a1']]) + glow('u', '#fff0cf', 0.95) +
    gradient('m1', [[0, '#b56a83'], [1, '#e59a8c']]) + gradient('m2', [[0, '#7c4a74'], [1, '#a9637f']]) + gradient('m3', [[0, '#4b315f'], [1, '#6d4169']]) + gradient('m4', [[0, '#231b40'], [1, '#1a1430']]),
  sky('s') + spot('u', 1290, 470, 520, 520) + '<circle cx="1290" cy="470" r="56" fill="#fff6df"/>' +
    ridge(640, 130, 7, 'url(#m1)') + ridge(745, 130, 7, 'url(#m2)') + ridge(860, 110, 7, 'url(#m3)') + ridge(975, 80, 7, 'url(#m4)'),
);

seed = 905;
await save(
  'dunes',
  gradient('s', [[0, '#f6d9b8'], [0.5, '#f9e7cf'], [1, '#f3c79b']]) + glow('u', '#fffaf0', 0.95) +
    gradient('d1', [[0, '#eebf90'], [1, '#d99a68']]) + gradient('d2', [[0, '#e2a673'], [1, '#c47e52']]) + gradient('d3', [[0, '#c98355'], [1, '#9c5a3c']]) + gradient('d4', [[0, '#a5603f'], [1, '#6f3b2b']]),
  sky('s') + spot('u', 520, 330, 460, 460) + '<circle cx="520" cy="330" r="64" fill="#fffdf6"/>' +
    land(waves(600, 46, 5, 0.4), 'url(#d1)') + land(waves(705, 62, 4, 2.1), 'url(#d2)') + land(waves(830, 70, 4, 4), 'url(#d3)') + land(waves(960, 58, 3, 1), 'url(#d4)'),
);

seed = 612;
await save(
  'ocean',
  gradient('s', [[0, '#8fd3f4'], [0.5, '#d9f2fb']]) + glow('u', '#ffffff', 0.95) +
    ['#5fb9dc', '#3d9ccb', '#2580b5', '#176598', '#0f4d7a', '#0a3859'].map((c, i, all) => gradient(`w${i}`, [[0, c], [1, all[i + 1] ?? '#072843']])).join(''),
  sky('s') + spot('u', 1380, 250, 480, 360) + Array.from({ length: 6 }, (_, i) => land(waves(520 + i * 92, 16 + i * 7, 9 - i, i * 1.9), `url(#w${i})`)).join(''),
);

seed = 88;
await save(
  'mist',
  gradient('s', [[0, '#dfe9ec'], [1, '#b9d0cf']]) + ['#a9c5c3', '#86aaa6', '#5f8984', '#3d6762', '#234844'].map((c, i) => gradient(`h${i}`, [[0, c], [1, i < 4 ? '#d3e2e0' : '#122a2f']])).join(''),
  sky('s') + Array.from({ length: 5 }, (_, i) => ridge(470 + i * 130, 120 - i * 10, 6, `url(#h${i})`)).join(''),
);
