import type { FoundItem, SearchKind, SearchReply } from '../../shared/types';
import { $, h, icon, mountIcons } from '../shared/dom';
import { call, watchPrefs } from '../shared/page';

const KINDS: [SearchKind, string][] = [
  ['all', 'Всё'],
  ['images', 'Картинки'],
  ['videos', 'Видео'],
  ['news', 'Новости'],
];
const LAST_PAGE = 10;

const params = new URLSearchParams(location.search);
const query = params.get('q')?.trim() ?? '';
const kind = KINDS.find(([k]) => k === params.get('kind'))?.[0] ?? 'all';
const root = $('#root');
const input = $<HTMLInputElement>('#query');
const go = (q: string, k: SearchKind): void => void call('search', q, k);

mountIcons();
watchPrefs();
document.title = query ? `${query} — Nova Search` : 'Nova Search';
input.value = query;
$('#form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (input.value.trim()) go(input.value.trim(), kind);
});
$('#kinds').append(
  ...KINDS.map(([k, title]) =>
    h('a', { href: `?${new URLSearchParams({ q: query, kind: k })}`, 'aria-current': k === kind ? 'page' : 'false' }, title),
  ),
);

/** Ссылка на сайт. Обычное нажатие открывает её здесь, с Ctrl или средней кнопкой в новой вкладке. */
function link(url: string, className: string, ...children: (Node | string | null)[]): HTMLElement {
  const open = (e: MouseEvent, newTab: boolean): void => {
    e.preventDefault();
    void call('open', url, newTab);
  };
  return h(
    'a',
    {
      class: className,
      href: url,
      onclick: (e: MouseEvent) => open(e, e.ctrlKey || e.metaKey),
      onauxclick: (e: MouseEvent) => {
        if (e.button === 1) open(e, true);
      },
    },
    ...children,
  );
}

const picture = (src: string, className = ''): HTMLElement => {
  const img = h('img', { src, alt: '', loading: 'lazy', class: className });
  // Картинка могла исчезнуть с сайта: пустого места не оставляем.
  img.addEventListener('error', () => img.closest('.image-tile')?.remove() ?? img.remove());
  return img;
};
const when = (time: number): string => (time ? new Date(time).toLocaleDateString('ru', { day: 'numeric', month: 'long', year: 'numeric' }) : '');
const meta = (...parts: string[]): HTMLElement => h('div', { class: 'meta' }, parts.filter(Boolean).join(' · '));

const DRAW: Record<SearchKind, (i: FoundItem) => HTMLElement> = {
  all: (i) =>
    h(
      'article',
      {},
      h('div', { class: 'where' }, h('span', { class: 'mark', 'aria-hidden': 'true' }, [...i.host][0]?.toUpperCase() ?? '?'), i.host),
      h('h2', {}, link(i.url, '', i.title)),
      i.text ? h('p', {}, i.text) : null,
      meta(when(i.time), i.engines.join(', ')),
    ),
  images: (i) => link(i.url, 'image-tile', picture(i.image), h('span', { class: 'caption' }, h('b', {}, i.title), i.host)),
  videos: (i) =>
    link(
      i.url,
      'video-tile',
      h('span', { class: 'frame' }, i.image ? picture(i.image) : icon('play'), i.length ? h('span', { class: 'length' }, i.length) : null),
      h('b', {}, i.title),
      meta(i.host, i.author, when(i.time)),
    ),
  news: (i) =>
    h(
      'article',
      { class: 'news' },
      h('div', {}, meta(i.author || i.host, when(i.time)), h('h2', {}, link(i.url, '', i.title)), i.text ? h('p', {}, i.text) : null),
      i.image ? picture(i.image) : null,
    ),
};

function extras(r: SearchReply): HTMLElement[] {
  return [
    ...r.answers.map((a) => h('section', { class: 'card answer' }, h('p', {}, a.text), a.url ? link(a.url, 'source', a.url) : null)),
    ...(r.suggestions.length
      ? [
          h(
            'div',
            { class: 'related' },
            h('span', {}, 'Похожие запросы:'),
            ...r.suggestions.map((s) => h('button', { class: 'chip', type: 'button', onclick: () => go(s, kind) }, s)),
          ),
        ]
      : []),
  ];
}

const card = (c: NonNullable<SearchReply['card']>): HTMLElement =>
  h(
    'aside',
    { class: 'card' },
    c.image ? picture(c.image) : null,
    h('h2', {}, c.title),
    c.text ? h('p', {}, c.text) : null,
    ...c.links.map((l) => link(l.url, 'source', l.title)),
  );

/** Nova Search не ответил: предлагаем искать в Google. */
function failure(problem: string): HTMLElement {
  const act = (text: string, method: string, primary = false): HTMLElement =>
    h('button', { class: primary ? 'btn primary' : 'btn', type: 'button', onclick: () => void call(method, query) }, text);
  return h(
    'section',
    { class: 'card failure', role: 'alert' },
    icon('warn'),
    h('h1', {}, 'Nova Search не отвечает'),
    h('p', {}, problem),
    h('div', { class: 'form' }, act('Искать в Google', 'google', true), h('button', { class: 'btn', type: 'button', onclick: () => location.reload() }, 'Попробовать снова'), act('Настройки', 'searchSettings')),
  );
}

async function show(): Promise<void> {
  if (!query) {
    input.focus();
    return;
  }
  const list = h('div', { class: `results ${kind}` });
  const more = h('button', { class: 'btn more', type: 'button', hidden: true }, 'Показать ещё');
  const wait = h('p', { class: 'wait', role: 'status' }, 'Ищу…');
  root.replaceChildren(wait);
  const seen = new Set<string>();
  let page = 0;

  const load = async (): Promise<void> => {
    more.disabled = true;
    more.textContent = page ? 'Ищу…' : 'Показать ещё';
    const r = await call<SearchReply>('find', query, kind, page + 1);
    page++;
    if (page === 1) {
      if (r.problem) return root.replaceChildren(failure(r.problem));
      const side = kind === 'all' && r.card ? card(r.card) : null;
      root.classList.toggle('wide', kind === 'images' || kind === 'videos');
      root.replaceChildren(
        h('div', { class: 'column' }, ...extras(r), list, more, h('p', { class: 'note about' }, 'Результаты собирает ваш сервер SearXNG. Рекламы нет, запросы он не сохраняет.')),
        ...(side ? [side] : []),
      );
    }
    const fresh = r.items.filter((i) => !seen.has(i.url) && (kind !== 'images' || i.image));
    for (const i of fresh) seen.add(i.url);
    list.append(...fresh.map(DRAW[kind]));
    if (!seen.size) {
      list.replaceChildren(
        h('p', { class: 'empty' }, r.silent.length ? `Ничего не нашлось. Не ответили: ${r.silent.join(', ')}.` : 'Ничего не нашлось. Попробуйте другие слова.'),
        h('p', { class: 'empty' }, h('button', { class: 'btn', type: 'button', onclick: () => void call('google', query) }, 'Искать в Google')),
      );
    }
    more.hidden = !fresh.length || page >= LAST_PAGE;
    more.disabled = false;
    more.textContent = 'Показать ещё';
  };
  more.addEventListener('click', () => void load());
  await load();
}
void show();
