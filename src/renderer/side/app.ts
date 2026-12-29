import { GROUP_HUES, type SideItem, type SideSection } from '../../shared/types';
import { $, h, icon, type IconName } from '../shared/dom';
import { call, onChange, watchPrefs } from '../shared/page';

const SECTIONS: [SideSection, IconName, string, string][] = [
  ['tabs', 'window', 'Вкладки', 'Ничего не нашлось.'],
  ['bookmarks', 'star', 'Закладки', 'Здесь будут закладки. Страницу добавляет Ctrl+D.'],
  ['history', 'history', 'История', 'История пуста.'],
  ['downloads', 'download', 'Загрузки', 'Загрузок нет.'],
];

const search = $<HTMLInputElement>('#search');
let section: SideSection | '' = '';
let shown = '';
let request = 0;

function header(): void {
  $('#sections').replaceChildren(
    ...SECTIONS.map(([id, ico, title]) =>
      h('button', { role: 'tab', title, 'aria-label': title, 'aria-selected': String(id === section), onclick: () => void call('show', id) }, icon(ico)),
    ),
    h('span', { class: 'grow' }),
    h('button', { title: 'Скрыть панель (Ctrl+Shift+B)', 'aria-label': 'Скрыть панель', onclick: () => void call('show', '') }, icon('close')),
  );
}

function rowOf(i: SideItem): HTMLElement {
  const tabs = section === 'tabs';
  const open = (newTab: boolean): void => {
    if (tabs) void call('activate', i.id);
    else if (section === 'downloads') void call('download', i.id, 'open');
    else void call('open', i.url, newTab);
  };
  const el = h(
    'div',
    { class: ['item hover', i.active && 'active', i.asleep && 'asleep', i.group && 'grouped'].filter(Boolean).join(' ') },
    i.icon ? h('img', { src: i.icon, alt: '' }) : icon(section === 'downloads' ? 'file' : 'globe'),
    h(
      'button',
      {
        class: 'open',
        title: i.title,
        onclick: (e: MouseEvent) => open(e.ctrlKey),
        onauxclick: (e: MouseEvent) => {
          if (e.button !== 1) return;
          if (tabs) void call('close', i.id);
          else open(true);
        },
      },
      h('div', { class: 'name' }, i.title),
      i.hint || i.asleep ? h('div', { class: 'hint line' }, i.asleep ? `${i.hint}, спит` : i.hint) : null,
    ),
    tabs ? h('button', { class: 'ib', title: 'Закрыть', 'aria-label': `Закрыть ${i.title}`, onclick: () => void call('close', i.id) }, icon('close')) : null,
    section === 'downloads'
      ? h('button', { class: 'ib', title: 'Показать в папке', 'aria-label': 'Показать в папке', onclick: () => void call('download', i.id, 'folder') }, icon('folder'))
      : null,
  );
  if (i.group) el.style.setProperty('--g', `oklch(0.7 0.14 ${GROUP_HUES[i.group.color]})`);
  return el;
}

async function load(): Promise<void> {
  const id = ++request;
  const next = await call<SideSection | ''>('section');
  if (next !== section) {
    section = next;
    search.value = '';
    header();
  }
  if (!section) return;
  const items = await call<SideItem[]>('items', search.value);
  if (id !== request) return;
  // Состояние вкладок приходит часто, без изменений список не трогаем.
  const key = section + JSON.stringify(items);
  if (key === shown) return;
  shown = key;
  const rows: HTMLElement[] = [];
  let group = 0;
  for (const i of items) {
    const g = i.group?.id ?? 0;
    if (g && g !== group) rows.push(h('div', { class: 'title' }, i.group!.name || 'Группа'));
    group = g;
    rows.push(rowOf(i));
  }
  $('#list').replaceChildren(...(rows.length ? rows : [h('p', { class: 'empty' }, SECTIONS.find(([s]) => s === section)![3])]));
}

search.addEventListener('input', () => void load());
onChange((topic) => {
  if (topic !== 'settings') void load();
});
watchPrefs();
void load();
