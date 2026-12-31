import { LOAD, starsMove } from '../../shared/speed';
import { SLEEP_MINUTES, SLEEP_NOW, type Settings } from '../../shared/types';
import { h, icon, star, type IconName } from './dom';

export type C = Node | string | null;
/** Одни и те же «случайные» числа при каждой перерисовке: звёзды не прыгают. */
const some = (i: number, k: number): number => {
  const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5;
  return x - Math.floor(x);
};
export const stars = (n: number): HTMLElement =>
  h(
    'span',
    { class: 'dots' },
    ...Array.from({ length: n }, (_, i) =>
      h('i', { style: `left:${(some(i, 1) * 99).toFixed(1)}%;top:${(some(i, 2) * 96).toFixed(1)}%;--s:${1 + (i % 3) * 0.6}px;--d:-${(some(i, 3) * 6).toFixed(1)}s` }),
    ),
  );
export const bars = (n: number): HTMLElement =>
  h('span', { class: 'bars' }, ...Array.from({ length: n }, (_, i) => h('i', { style: `--h:${(0.2 + some(i, 4) * 0.8).toFixed(2)};--d:-${some(i, 5).toFixed(2)}s;--t:${(0.45 + some(i, 6) * 0.6).toFixed(2)}s` })));
export const tab = (name: string, cls = '', mark: IconName | null = null, back: C = null, part = ''): HTMLElement =>
  h('span', { class: `m-tab ${cls}`, 'data-part': part || null }, back, mark ? icon(mark) : null, h('span', { class: 'up' }, name));

/** Сроки до минуты: «30 секунд», «1 минуту». */
const short = (m: number): string => (m < 1 ? `${m * 60} секунд` : '1 минуту');

export const sleepText = (minutes: number): string =>
  !minutes ? 'не засыпают' : minutes === SLEEP_NOW ? 'засыпают сразу, как открыть другую' : minutes <= 1 ? `засыпают через ${short(minutes)}` : minutes < 60 ? `засыпают через ${minutes} минут` : minutes === 60 ? 'засыпают через час' : `засыпают через ${minutes / 60} часа`;
export const sleepOptions = SLEEP_MINUTES;
/** То же для выпадающего списка. */
export const sleepLabel = (m: number): string => (!m ? 'Никогда' : m === SLEEP_NOW ? 'Сразу' : m <= 1 ? `Через ${short(m)}` : m < 60 ? `Через ${m} минут` : m === 60 ? 'Через час' : `Через ${m / 60} часа`);

/** Маленькое окно Nova, которое показывает настройки такими, какие они есть сейчас. */
export function miniWindow(s: Settings): HTMLElement {
  const { kind, preset, stars: over } = s.background;
  const picture = kind === 'preset' || kind === 'photo';
  const sky = kind === 'sky' || (picture && over);
  const parts = [
    s.animations ? 'moving' : 'still',
    s.style === 'glass' && s.glass.clear > 20 ? 'glass' : 'solid',
    s.sleepAfter && s.sleepAfter <= 15 ? 'sleepy' : '',
  ];
  return h(
    'div',
    { class: `mini ${parts.join(' ')}`, role: 'img', 'aria-label': 'Пример: окно Nova с этими настройками' },
    h(
      'div',
      { class: 'm-tabs' },
      h('span', { class: 'm-tab on' }, star(), h('span', { class: 'up' }, 'Главная')),
      tab('Музыка', 'play', 'sound', s.visualizer.on && s.animations ? bars(17) : null, 'music'),
      tab('Рецепты', 'nap', s.sleepAfter && s.sleepAfter <= 15 ? 'moon' : 'file', null, 'sleep'),
    ),
    h('div', { class: 'm-bar' }, icon('back'), h('span', { class: 'm-addr' }, icon('search'), 'Поиск или адрес')),
    h(
      'div',
      { class: 'm-page', 'data-part': 'sky' },
      picture ? h('span', { class: 'aurora', style: `background-image:url(/shared/backgrounds/${kind === 'preset' ? preset : 'aurora'}.svg)` }) : null,
      sky ? stars(26) : null,
      sky && s.animations ? h('span', { class: 'fall' }) : null,
      h('b', {}, 'Nova'),
      h('span', { class: 'm-search', 'data-part': 'glass' }, icon('search'), 'Найти или ввести адрес'),
    ),
  );
}

const percent = (n: number): string => (n < 1 ? 'меньше 1 %' : `около ${n} %`);

/** Замеры для этих настроек. */
export function loads(s: Settings): HTMLElement {
  const line = (text: string, value: number): HTMLElement => h('div', { class: 'load' }, h('span', {}, text), h('span', { class: 'track' }, h('i', { style: `width:${value * 9}%` })), h('b', {}, percent(value)));
  return h(
    'div',
    { class: 'loads' },
    h('b', {}, 'Сколько занимает одно ядро процессора'),
    line('Открыта главная', LOAD.home[starsMove(s) ? 'moving' : 'still']),
    line('Играет музыка', LOAD.music[s.animations && s.visualizer.on ? 'moving' : 'still']),
    h('small', {}, 'Наш замер на быстром компьютере (Ryzen 7 7800X3D). На вашем числа будут другими, чаще больше.'),
  );
}
