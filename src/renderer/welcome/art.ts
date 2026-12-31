import { h, icon, type IconName } from '../shared/dom';
import { bars, tab, type C } from '../shared/mini';

// Примеры нарисованы здесь же, на вымышленных данных: картинок из интернета в знакомстве нет.

/** Два компьютера с одними и теми же данными. */
export function syncArt(): HTMLElement {
  const pc = (name: string, cls: string): HTMLElement =>
    h(
      'div',
      { class: `pc ${cls}` },
      h('div', { class: 'pc-name' }, name),
      ...(
        [
          ['star', 'Закладки'],
          ['key', 'Пароли'],
          ['image', 'Темы'],
          ['settings', 'Настройки'],
        ] as [IconName, string][]
      ).map(([mark, text], n) => h('div', { class: 'pc-row', style: `--n:${n}` }, icon(mark), text)),
    );
  return h('div', { class: 'sync', 'aria-hidden': 'true' }, pc('Дома', 'a'), h('div', { class: 'wire' }, h('span', { class: 'lock' }, icon('key')), h('small', {}, 'зашифровано')), pc('На работе', 'b'));
}

/** Страница с рекламой и слежкой: что из этого останется. */
export function guardArt(title: string, p: { trackers: boolean; adblock: boolean; cookies: boolean }): HTMLElement {
  const spy = (name: string, off: boolean): HTMLElement => h('li', { class: off ? 'off' : '' }, icon(off ? 'check' : 'eye'), off ? `${name}: остановлено` : name);
  return h(
    'figure',
    { class: 'guard' },
    h('figcaption', {}, title),
    h(
      'div',
      { class: 'g-page' },
      h('b', {}, 'Пирог с яблоками'),
      h('i'),
      h('i', { style: 'width:82%' }),
      p.adblock ? null : h('span', { class: 'g-ad' }, 'Реклама. Купите диван!'),
      h('i', { style: 'width:91%' }),
      h('i', { style: 'width:64%' }),
      p.adblock ? null : h('span', { class: 'g-ad low' }, 'Ещё реклама'),
    ),
    h('ul', {}, spy('Счётчики следят за вами', p.trackers || p.adblock), spy('Чужие cookie помнят вас', p.cookies)),
  );
}

export const FEATURE_ART = {
  sound: (): C[] => [h('div', { class: 'row1' }, tab('Музыка', 'on', 'sound')), h('div', { class: 'eqs' }, ...[62, 78, 55, 40, 48, 60, 74, 66].map((v) => h('span', { style: `--v:${v}%` }, h('i'))))],
  tabs: (): C[] => [
    h('div', { class: 'row1' }, h('span', { class: 'pin' }, icon('pin')), h('span', { class: 'grp' }, 'Отпуск'), tab('Билеты', 'g'), tab('Отели', 'g')),
    h('div', { class: 'row1' }, h('span', { class: 'grp two' }, 'Работа'), h('span', { class: 'aside' }, 'свёрнута, 4 вкладки')),
  ],
  translate: (): C[] => [h('div', { class: 'swap' }, h('p', {}, 'The museum is open every day except Monday.'), h('p', {}, 'Музей открыт каждый день, кроме понедельника.'))],
  reader: (): C[] => [h('div', { class: 'readers' }, h('div', { class: 'messy' }, ...[...'abcdefg'].map((c) => h('i', { class: c }))), icon('forward'), h('div', { class: 'clean' }, ...[...'1234567'].map(() => h('i'))))],
  exit: (): C[] => [h('div', { class: 'ways' }, h('span', {}, tab('Новости')), h('i', { class: 'way' }), h('small', {}, 'напрямую'), h('span', {}, tab('Форум', 'on', 'globe')), h('i', { class: 'way far' }), h('small', {}, 'через Нидерланды'))],
  bypass: (): C[] => [h('div', { class: 'cuts' }, h('span', {}, h('i'), h('i'), h('i'), h('i')), h('b', {}, icon('shield')), h('span', { class: 'ok' }, icon('globe')))],
  visualizer: (): C[] => [h('div', { class: 'row1' }, tab('Ночной эфир', 'on play wide', 'sound', bars(26)))],
  split: (): C[] => [h('div', { class: 'halves' }, h('span', {}, h('i'), h('i'), h('i')), h('span', {}, h('i'), h('i'), h('i')))],
  shot: (): C[] => [h('div', { class: 'shot' }, icon('camera'))],
  pip: (): C[] => [h('div', { class: 'pip' }, h('i'), h('i'), h('i'), h('span', {}, icon('pip')))],
  lyrics: (): C[] => [h('div', { class: 'lines' }, h('span', {}, 'слова первой строки'), h('b', {}, 'слова этой строки'), h('span', {}, 'слова следующей'))],
  palette: (): C[] => [h('div', { class: 'm-addr' }, icon('command'), 'снимок всей страницы')],
};
