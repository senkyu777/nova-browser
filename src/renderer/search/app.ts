import type { FoundItem, SearchKind, SearchReply } from '../../shared/types';
import { $, h, icon, mountIcons, type IconName } from '../shared/dom';
import { call, watchPrefs } from '../shared/page';
import { Suggest } from '../shared/suggest';

const KINDS: [SearchKind, string, IconName][] = [
  ['all', 'Все', 'search'],
  ['images', 'Картинки', 'image'],
  ['videos', 'Видео', 'play'],
  ['news', 'Новости', 'file'],
];
const LAST_PAGE = 10;
/** Сколько видно ошибку, прежде чем откроется запасной поисковик. */
const SPARE_SECONDS = 4;

const params = new URLSearchParams(location.search);
const query = params.get('q')?.trim() ?? '';
const kind = KINDS.find(([k]) => k === params.get('kind'))?.[0] ?? 'all';
const first = Math.max(1, Math.min(LAST_PAGE, Math.round(Number(params.get('page'))) || 1));
const address = (k: SearchKind, page = 1): string =>
  `?${new URLSearchParams({ q: query, ...(k === 'all' ? {} : { kind: k }), ...(page > 1 ? { page: String(page) } : {}) })}`;
const root = $('#root');
const input = $<HTMLInputElement>('#query');
const go = (q: string, k: SearchKind): void => void call('search', q, k);

mountIcons();
watchPrefs();
document.title = query ? `${query} — Nova Search` : 'Nova Search';
input.value = query;
/** Подсказка с «?» остаётся в том же разделе, адрес сайта открывается как обычно. */
const pick = (value: string): void => {
  if (value.startsWith('?')) go(value.slice(1), kind);
  else void call('navigate', value);
};
const suggest = new Suggest(input, pick);
$('#form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (suggest.picked) pick(suggest.picked);
  else if (input.value.trim()) go(input.value.trim(), kind);
});
$('#kinds').append(
  ...KINDS.map(([k, title, name]) => h('a', { href: address(k), 'aria-current': k === kind ? 'page' : 'false' }, icon(name), title)),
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

/** Путь к странице вместо длинного адреса: example.com › blog › 2026. */
function crumbs(url: string): string {
  const { pathname } = new URL(url);
  const parts = pathname.split('/').filter(Boolean).slice(0, 3).map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  });
  return parts.map((p) => ` › ${p.length > 28 ? `${p.slice(0, 27)}…` : p}`).join('');
}

const DRAW: Record<SearchKind, (i: FoundItem) => HTMLElement> = {
  all: (i) =>
    h(
      'article',
      {},
      link(
        i.url,
        'hit',
        h('span', { class: 'mark', 'aria-hidden': 'true' }, [...i.host][0]?.toUpperCase() ?? '?'),
        h('span', { class: 'where' }, h('b', {}, i.host), h('small', {}, i.host + crumbs(i.url))),
        h('h2', {}, i.title),
      ),
      i.text || i.time ? h('p', {}, i.time ? h('span', { class: 'date' }, `${when(i.time)} — `) : null, i.text) : null,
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
    ...(r.corrections.length
      ? [
          h(
            'p',
            { class: 'meant' },
            'Возможно, вы имели в виду: ',
            ...r.corrections.map((s) => h('button', { type: 'button', onclick: () => go(s, kind) }, s)),
          ),
        ]
      : []),
  ];
}

const related = (words: string[]): HTMLElement | null =>
  words.length
    ? h(
        'section',
        { class: 'related' },
        h('h2', {}, 'Похожие запросы'),
        h('div', {}, ...words.map((s) => h('button', { type: 'button', onclick: () => go(s, kind) }, icon('search'), s))),
      )
    : null;

/** Номера страниц. SearXNG не сообщает, сколько их всего, поэтому «Далее» есть, пока на странице что-то нашлось. */
function pager(some: boolean): HTMLElement | null {
  const last = some ? Math.min(LAST_PAGE, Math.max(first + 4, 5)) : first;
  if (last === 1) return null;
  const from = Math.max(1, last - 9);
  return h(
    'nav',
    { class: 'pager', 'aria-label': 'Страницы результатов' },
    first > 1 ? h('a', { class: 'step', href: address(kind, first - 1), rel: 'prev' }, icon('back'), 'Назад') : null,
    ...Array.from({ length: last - from + 1 }, (_, i) => from + i).map((n) =>
      h('a', { href: address(kind, n), 'aria-current': n === first ? 'page' : 'false', 'aria-label': `Страница ${n}` }, String(n)),
    ),
    some && first < LAST_PAGE ? h('a', { class: 'step', href: address(kind, first + 1), rel: 'next' }, 'Далее', icon('forward')) : null,
  );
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

/** Сервер не ответил: показываем причину и через несколько секунд открываем запасной поисковик. */
function failure(problem: string, spare: string): HTMLElement {
  let left = SPARE_SECONDS;
  let timer = 0;
  const text = (): string => `Через ${left} с откроется ${spare}.`;
  const countdown = h('p', { class: 'countdown' }, text());
  const stay = h('button', { class: 'btn', type: 'button' }, 'Остаться здесь');
  const stop = (): void => {
    clearInterval(timer);
    countdown.remove();
    stay.remove();
  };
  stay.addEventListener('click', stop);
  const act = (title: string, method: string, primary = false): HTMLElement =>
    h('button', { class: primary ? 'btn primary' : 'btn', type: 'button', onclick: () => { stop(); void call(method, query); } }, title);
  // Вернулись кнопкой «Назад»: второй раз не уводим, иначе со страницы было бы не уйти.
  const [visit] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  if (visit?.type === 'back_forward') stop();
  else {
    timer = window.setInterval(() => {
      if (document.hidden) return;
      left--;
      countdown.textContent = text();
      if (left <= 0) {
        stop();
        void call('spare', query);
      }
    }, 1000);
    // Человек начал новый запрос: не перебиваем.
    input.addEventListener('input', stop, { once: true });
  }
  return h(
    'section',
    { class: 'card failure', role: 'alert' },
    icon('warn'),
    h('h1', {}, 'Nova Search не отвечает'),
    h('p', {}, problem),
    countdown,
    h(
      'div',
      { class: 'form' },
      act(`Искать в ${spare}`, 'spare', true),
      stay,
      h('button', { class: 'btn', type: 'button', onclick: () => location.reload() }, 'Попробовать снова'),
      act('Настройки поиска', 'searchSettings'),
    ),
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
  const started = performance.now();
  let page = first - 1;

  const load = async (): Promise<void> => {
    more.disabled = true;
    more.textContent = page >= first ? 'Ищу…' : 'Показать ещё';
    const r = await call<SearchReply>('find', query, kind, page + 1);
    page++;
    if (r.problem) {
      if (page === first) return root.replaceChildren(failure(r.problem, r.spare));
      more.disabled = false;
      more.textContent = 'Не получилось, попробовать снова';
      page--;
      return;
    }
    if (page === first) {
      const side = kind === 'all' && first === 1 && r.card ? card(r.card) : null;
      const seconds = Math.max(0.1, (performance.now() - started) / 1000).toLocaleString('ru', { maximumFractionDigits: 1 });
      const count = r.total ? `Примерно ${r.total.toLocaleString('ru')} результатов, ` : '';
      root.classList.toggle('wide', kind === 'images' || kind === 'videos');
      root.replaceChildren(
        h(
          'div',
          { class: 'column' },
          r.items.length ? h('p', { class: 'stats' }, `${first > 1 ? `Страница ${first}. ` : ''}${count}${seconds} с`) : null,
          ...(first === 1 ? extras(r) : []),
          list,
          more,
          kind === 'images' ? null : related(r.suggestions),
          kind === 'images' ? null : pager(r.items.length > 0),
          h('p', { class: 'note about' }, 'Результаты собирает ваш сервер SearXNG. Рекламы нет, запросы он не сохраняет.'),
        ),
        ...(side ? [side] : []),
      );
    }
    const fresh = r.items.filter((i) => !seen.has(i.url) && (kind !== 'images' || i.image));
    for (const i of fresh) seen.add(i.url);
    list.append(...fresh.map(DRAW[kind]));
    if (!seen.size) {
      list.replaceChildren(
        h('p', { class: 'empty' }, r.silent.length ? `Ничего не нашлось. Не ответили: ${r.silent.join(', ')}.` : 'Ничего не нашлось. Попробуйте другие слова.'),
        h('p', { class: 'empty' }, h('button', { class: 'btn', type: 'button', onclick: () => void call('spare', query) }, `Искать в ${r.spare}`)),
      );
    }
    // Картинки листаются подряд, остальное по страницам.
    more.hidden = kind !== 'images' || !fresh.length || page >= LAST_PAGE;
    more.disabled = false;
    more.textContent = 'Показать ещё';
  };
  more.addEventListener('click', () => void load());
  await load();
}
void show();
