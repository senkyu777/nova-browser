import { FEATURE_LABELS, LEVEL_LABELS, PERMISSION_LABELS, SITE_FEATURE_LABELS } from '../../shared/labels';
import {
  FEATURES,
  LEVELS,
  SITE_FEATURES,
  SLEEP_MINUTES,
  type Feature,
  type LevelName,
  type PermissionKind,
  type SettingsView,
  type SiteFeature,
} from '../../shared/types';
import { confirmDialog } from '../shared/confirm';
import { $, h, icon, toggle } from '../shared/dom';
import { still, windowsMotion } from '../shared/motion';
import { call, onChange, watchPrefs } from '../shared/page';
import { about } from './about';
import { account, passwords } from './account';
import { homePage, siteThemes, styles, themes } from './appearance';
import { assistant } from './assistant';
import { extensions } from './extensions';
import { importing } from './import';
import { media } from './media';
import { proxy } from './proxy';
import { smoothly } from './smooth';
import { sound } from './sound';
import { BLOCKS, blocks, choice, divider, keyForm, note, row, section, siteList, trash, type Child, type Page } from './ui';

const root = $('#root');
let view: SettingsView;

type Section = [id: string, title: string, content: () => Child[]];

/** Разделы настроек по блокам. Открытый раздел хранится в адресе: nova://settings/#search */
const MENU: [block: string, sections: Section[]][] = [
  [
    BLOCKS[0],
    [
      ['search', 'Поиск', () => searching()],
      ['look', 'Оформление', () => blocks(themes(page), [...styles(page), siteThemes(page), homePage()], [effects()])],
      ['protection', 'Защита', () => blocks([protection()], [adblock(), safeBrowsing(), exceptions()], [permissions()])],
      ['account', 'Аккаунт', () => account(page)],
    ],
  ],
  [
    BLOCKS[1],
    [
      ['passwords', 'Пароли', () => passwords(page)],
      ['extensions', 'Расширения', () => extensions(page)],
      ['proxy', 'Прокси', () => proxy(page)],
      ['general', 'Вкладки и загрузки', () => general()],
      ['media', 'Звук', () => [...sound(page), ...media(page)]],
      ['assistant', 'Помощник ИИ', () => assistant(page)],
    ],
  ],
  [
    BLOCKS[2],
    [
      ['import', 'Перенос', () => importing(page)],
      ['data', 'Данные', () => data()],
      ['about', 'О браузере', () => about(page)],
    ],
  ],
];
const PAGES = MENU.flatMap(([, sections]) => sections);
const current = (): string => PAGES.find(([id]) => id === location.hash.slice(1))?.[0] ?? PAGES[0]![0];

/** Сообщения под полями, которые должны пережить перерисовку. */
const notes = { exception: '', home: '', engine: '', key: '', data: '' };
let keyBusy = false;
const page: Page = {
  get view() {
    return view;
  },
  render: () => render(),
  refresh: () => refresh(),
};

// ---------- Защита ----------

async function chooseLevel(level: LevelName): Promise<void> {
  const lost = FEATURES.filter((f) => view.settings.protection[f] && !LEVELS[level][f]);
  if (lost.length) {
    const ok = await confirmDialog({
      title: 'Защита станет слабее',
      list: lost.map((f) => FEATURE_LABELS[f].risk),
      keep: 'Оставить как есть',
      go: `Включить «${LEVEL_LABELS[level].title}»`,
    });
    if (!ok) return;
  }
  await call('level', level);
}

async function setFeature(f: Feature, on: boolean): Promise<void> {
  if (!on) {
    const ok = await confirmDialog({
      title: 'Защита станет слабее',
      text: FEATURE_LABELS[f].risk,
      keep: 'Оставить включённой',
      go: 'Отключить',
    });
    if (!ok) return;
  }
  await call('feature', f, on);
}

function protection(): HTMLElement {
  const { settings, level } = view;
  return section(
    'Защита',
    h(
      'div',
      { class: 'levels', role: 'radiogroup', 'aria-label': 'Уровень защиты' },
      ...(['strict', 'normal', 'minimal'] as const).map((l) =>
        choice(level === l, () => void chooseLevel(l), [h('b', {}, LEVEL_LABELS[l].title), h('span', {}, LEVEL_LABELS[l].hint)]),
      ),
    ),
    level === 'custom' ? h('p', {}, 'Сейчас включён ваш собственный набор функций.') : null,
    h(
      'div',
      { class: 'group' },
      ...FEATURES.map((f) =>
        row(
          FEATURE_LABELS[f].title,
          FEATURE_LABELS[f].hint,
          toggle(settings.protection[f], FEATURE_LABELS[f].title, (on) => void setFeature(f, on)),
        ),
      ),
    ),
    h('p', { class: 'note' }, 'Песочница, изоляция сайтов и проверка сертификатов включены всегда, отключить их нельзя.'),
  );
}

function adblock(): HTMLElement {
  const { ready, error, updatedAt, updating, total, lists } = view.adblock;
  const status = error
    ? `${error}, реклама пока не блокируется. Nova попробует снова через минуту.`
    : updating
      ? 'Списки фильтров загружаются.'
      : updatedAt
        ? `Обновлены ${new Date(updatedAt).toLocaleString('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}. Дальше сами, раз в сутки.`
        : '';
  return section(
    'Блокировка рекламы',
    h('p', {}, `Заблокировано запросов: ${total.toLocaleString('ru')}. На открытом сайте их число видно рядом со щитом, там же блокировку можно выключить только для него.`),
    row(
      `Списки: ${lists.join(', ')}`,
      status,
      h('button', { class: 'btn', type: 'button', disabled: updating || !(ready || error), onclick: () => void call('adblockUpdate') }, 'Обновить'),
    ),
  );
}

// ---------- Google Safe Browsing ----------

function safeBrowsing(): HTMLElement {
  const { hasKey, error } = view.safeBrowsing;

  const save = async (key: string): Promise<void> => {
    keyBusy = true;
    notes.key = 'Проверяю ключ…';
    render();
    const problem = await call<string | null>('safeBrowsingKey', key);
    keyBusy = false;
    notes.key = problem ?? (key ? 'Ключ работает и сохранён.' : 'Ключ удалён.');
    await refresh();
  };
  const status = error ?? (hasKey ? '' : 'Без ключа Nova не предупреждает об опасных сайтах.');
  return section(
    'Предупреждения об опасных сайтах',
    h(
      'p',
      {},
      'Для них нужен ключ Google Safe Browsing. Он бесплатный для некоммерческого использования. Создайте проект на console.cloud.google.com, ' +
        'включите в нём Safe Browsing API и скопируйте ключ из раздела «Credentials». ' +
        'Nova хранит его зашифрованным на этом компьютере.',
    ),
    keyForm({ label: 'Ключ Google Safe Browsing', saved: hasKey, busy: keyBusy, save: (key) => void save(key) }),
    notes.key ? note(notes.key) : note(status, true),
    h(
      'p',
      { class: 'note' },
      'Google старается давать точные и свежие сведения об опасных сайтах, но не гарантирует, что они полные и без ошибок.',
    ),
  );
}

// ---------- Исключения и разрешения ----------

function exceptions(): HTMLElement {
  const list = Object.entries(view.settings.exceptions).sort(([a], [b]) => a.localeCompare(b));
  const site = h('input', { class: 'field', placeholder: 'example.com', 'aria-label': 'Сайт' });
  const feature = h(
    'select',
    { class: 'field', 'aria-label': 'Что отключить' },
    ...SITE_FEATURES.map((f) => h('option', { value: f }, SITE_FEATURE_LABELS[f])),
  );
  const add = async (e: Event): Promise<void> => {
    e.preventDefault();
    const host = site.value.trim();
    if (!host) return;
    const f = feature.value as SiteFeature;
    const ok = await confirmDialog({
      title: `Защита на ${host} станет слабее`,
      text: FEATURE_LABELS[f].risk,
      keep: 'Не добавлять',
      go: 'Добавить исключение',
    });
    if (!ok) return;
    notes.exception = (await call<string | null>('exception', host, f, true)) ?? '';
    await refresh();
  };
  return section(
    'Исключения для сайтов',
    h('p', {}, 'На этих сайтах отключены выбранные функции защиты. Исключение действует и на поддомены.'),
    h('form', { class: 'form', onsubmit: (e: Event) => void add(e) }, site, feature, h('button', { class: 'btn' }, 'Добавить')),
    note(notes.exception, true),
    list.length
      ? h(
          'div',
          { class: 'group', style: 'margin-top:12px' },
          ...list.map(([host, features]) =>
            h(
              'div',
              { class: 'item' },
              h(
                'div',
                { class: 'grow' },
                h('div', { class: 'name' }, host),
                h(
                  'div',
                  { class: 'hint' },
                  features.length ? `Отключено: ${features.map((f) => SITE_FEATURE_LABELS[f].toLowerCase()).join(', ')}` : 'Вся защита включена',
                ),
              ),
              h(
                'button',
                {
                  class: 'ib',
                  title: 'Удалить исключение',
                  'aria-label': `Удалить исключение для ${host}`,
                  onclick: () => void call('removeException', host),
                },
                icon('trash'),
              ),
            ),
          ),
        )
      : null,
  );
}

function permissions(): HTMLElement {
  const list = Object.entries(view.settings.permissions);
  return section(
    'Доступ сайтов к устройствам',
    list.length
      ? h('p', {}, 'Нажмите на решение, чтобы забыть его. В следующий раз Nova снова спросит.')
      : h('p', {}, 'Сохранённых решений нет. Nova спросит, когда сайту понадобится доступ.'),
    list.length
      ? h(
          'div',
          { class: 'group' },
          ...list.map(([origin, kinds]) =>
            h(
              'div',
              { class: 'item' },
              h(
                'div',
                { class: 'grow' },
                h('div', { class: 'name' }, origin),
                h(
                  'div',
                  { class: 'chips' },
                  ...Object.entries(kinds).map(([k, d]) =>
                    h(
                      'button',
                      { class: 'chip', onclick: () => void call('permission', origin, k, null) },
                      `${PERMISSION_LABELS[k as PermissionKind] ?? k}: ${d === 'allow' ? 'разрешено' : 'запрещено'}`,
                    ),
                  ),
                ),
              ),
            ),
          ),
        )
      : null,
  );
}

// ---------- Поиск ----------

const update = async (patch: object, key: 'home' | null = null): Promise<void> => {
  const problem = await call<string | null>('update', patch);
  if (key) notes[key] = problem ?? '';
  await refresh();
};

const flag = (
  key: 'searchHints' | 'animations' | 'splash' | 'ownMotion' | 'restoreTabs' | 'tiles' | 'askDownloadPath' | 'saveSearches',
  title: string,
  hint: string,
): HTMLElement => row(title, hint, toggle(view.settings[key], title, (on) => void update({ [key]: on })));


function sleepSelect(): HTMLElement {
  const label = (m: number): string => (!m ? 'Никогда' : m < 60 ? `Через ${m} минут` : m === 60 ? 'Через час' : `Через ${m / 60} часа`);
  const el = h(
    'select',
    { class: 'field', 'aria-label': 'Усыплять неактивные вкладки' },
    ...SLEEP_MINUTES.map((m) => h('option', { value: m, selected: m === view.settings.sleepAfter }, label(m))),
  );
  el.addEventListener('change', () => void update({ sleepAfter: Number(el.value) }));
  return el;
}

const clearButton = (what: string, title: string, text: string, finished: string): HTMLElement =>
  h(
    'button',
    {
      class: 'btn',
      onclick: async () => {
        if (!(await confirmDialog({ title, text, keep: 'Отмена', go: 'Удалить' }))) return;
        await call('clearData', what);
        notes.data = finished;
        await refresh();
      },
    },
    'Удалить',
  );

let serverNote: { ok: boolean; text: string } | null = null;
let serverBusy = false;

function novaSearch(): HTMLElement {
  const url = h('input', { class: 'field', value: view.settings.novaSearch, 'aria-label': 'Адрес сервера Nova Search', spellcheck: 'false', autocomplete: 'off' });
  const s = view.settings;
  const others = [...view.engines, ...s.customEngines].filter((e) => !e.url.startsWith('nova:'));
  const spare = h(
    'select',
    { class: 'field', 'aria-label': 'Запасной поисковик' },
    ...others.map((e) => h('option', { value: e.id, selected: e.id === s.spareEngine }, e.name)),
  );
  spare.addEventListener('change', () => void update({ spareEngine: spare.value }));
  const save = async (e: Event): Promise<void> => {
    e.preventDefault();
    if (serverBusy) return;
    serverBusy = true;
    serverNote = { ok: true, text: 'Проверяю…' };
    render();
    serverNote = await call<{ ok: boolean; text: string }>('novaSearch', url.value);
    serverBusy = false;
    await refresh();
  };
  return section(
    'Nova Search',
    h('p', {}, 'Поиск без рекламы: результаты нескольких поисковиков собирает бесплатная программа SearXNG на вашем компьютере. Она работает в Docker, пошаговая установка описана в README.'),
    h('form', { class: 'form', onsubmit: (e: Event) => void save(e) }, url, h('button', { class: 'btn', disabled: serverBusy }, 'Сохранить и проверить')),
    serverNote ? note(serverNote.text, !serverNote.ok) : null,
    h(
      'div',
      { class: 'form' },
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          onclick: async () => {
            serverNote = await call<{ ok: boolean; text: string } | null>('novaSearchFiles');
            render();
          },
        },
        'Сохранить файлы для запуска',
      ),
    ),
    h(
      'div',
      { class: 'group' },
      flag('searchHints', 'Подсказки во время набора', 'Пока вы печатаете, запрос уходит на сервер SearXNG, а он спрашивает DuckDuckGo.'),
      row('Если сервер не отвечает', 'Nova покажет ошибку и через несколько секунд откроет этот поисковик.', spare),
    ),
    note('SearXNG не сохраняет запросы. Поисковики, которые она спрашивает, видят запрос и адрес вашей сети, но не ваши cookie.'),
  );
}

function searching(): Child[] {
  const { settings: s, engines, searches } = view;
  const engine = h(
    'select',
    { class: 'field', 'aria-label': 'Поисковая система' },
    ...[...engines, ...s.customEngines].map((e) =>
      h('option', { value: e.id, selected: e.id === s.searchEngine }, e.name),
    ),
  );
  engine.addEventListener('change', () => void update({ searchEngine: engine.value }));
  const name = h('input', { class: 'field', placeholder: 'Название', 'aria-label': 'Название поисковой системы' });
  const url = h('input', {
    class: 'field',
    placeholder: 'https://example.com/search?q=%s',
    'aria-label': 'Адрес поиска, %s заменяет запрос',
    spellcheck: 'false',
  });
  const add = async (e: Event): Promise<void> => {
    e.preventDefault();
    notes.engine = (await call<string | null>('addEngine', name.value, url.value)) ?? '';
    if (!notes.engine) name.value = url.value = '';
    await refresh();
  };

  return blocks(
    [
      section(
        'Поисковая система',
        h('div', { class: 'group' }, row('Искать через', 'Адресная строка, главная страница и меню выделенного текста.', engine)),
      ),
    ],
    [
      novaSearch(),
      section(
        'Своя поисковая система',
        h('p', {}, 'Найдите что-нибудь на нужном сайте, скопируйте адрес и замените в нём запрос на %s.'),
        h('form', { class: 'form', onsubmit: (e: Event) => void add(e) }, name, url, h('button', { class: 'btn' }, 'Добавить')),
        note(notes.engine, true),
        s.customEngines.length
          ? h(
              'div',
              { class: 'group', style: 'margin-top:12px' },
              ...s.customEngines.map((e) =>
                row(e.name, e.url, trash(`Удалить ${e.name}`, () => void call('removeEngine', e.id))),
              ),
            )
          : null,
      ),
    ],
    [
      section(
        'История поиска',
        h(
          'div',
          { class: 'group' },
          flag('saveSearches', 'Запоминать запросы', 'Запросы видны в подсказках адресной строки и главной страницы.'),
          row(
            'Очистить историю поиска',
            searches.length ? `Сохранено запросов: ${searches.length}.` : 'Запросов пока нет.',
            clearButton('searches', 'Удалить историю поиска?', 'Вернуть её будет нельзя.', ''),
          ),
        ),
        searches.length
          ? h(
              'div',
              { class: 'group', style: 'margin-top:12px' },
              ...searches
                .slice(0, 50)
                .map((r) =>
                  h(
                    'div',
                    { class: 'item' },
                    h('div', { class: 'grow name' }, r.query),
                    trash('Удалить запрос', () => void call('forgetSearch', r.query)),
                  ),
                ),
            )
          : null,
      ),
    ],
  );
}

// ---------- Остальное ----------

function effects(): HTMLElement {
  const { animations, ownMotion } = view.settings;
  return section(
    'Эффекты',
    h(
      'div',
      { class: 'group' },
      flag('animations', 'Анимации', 'Вкладки, меню, мерцание и падающие звёзды на главной странице.'),
      flag('splash', 'Заставка при запуске', 'Не дольше двух секунд, пропускается нажатием мыши или клавиши. Без анимаций не показывается.'),
      animations && (windowsMotion.matches || ownMotion)
        ? flag('ownMotion', 'Показывать, даже если в Windows анимации выключены', 'Только в самой Nova. Сайты по-прежнему видят настройку Windows.')
        : null,
    ),
    animations && windowsMotion.matches && !ownMotion
      ? note('В Windows выключены «Эффекты анимации», поэтому Nova тоже показывает всё без движения.')
      : null,
  );
}

function general(): Child[] {
  const { settings: s } = view;
  const field = (value: string, placeholder: string, label: string, save: (v: string) => void): HTMLElement => {
    const input = h('input', { class: 'field', value, placeholder, 'aria-label': label, spellcheck: 'false' });
    return h(
      'form',
      {
        class: 'form',
        style: 'padding:0 12px 12px',
        onsubmit: (e: Event) => {
          e.preventDefault();
          save(input.value.trim());
        },
      },
      input,
      h('button', { class: 'btn' }, 'Сохранить'),
    );
  };

  return [
    section(
      'Главная страница',
      h(
        'div',
        { class: 'group' },
        row('Домашняя страница', 'Открывается в новой вкладке и по кнопке «Домой». Пустое поле: главная страница Nova.', h('span')),
        field(s.homeUrl, 'Главная страница Nova', 'Домашняя страница', (v) => void update({ homeUrl: v }, 'home')),
        note(notes.home, true),
        flag('tiles', 'Плитки частых сайтов', 'До восьми сайтов под строкой поиска. Считаются по истории на этом компьютере.'),
        view.hiddenSites && s.tiles
          ? row('Убранные плитки', `Сайтов: ${view.hiddenSites}.`, h('button', { class: 'btn', onclick: () => void call('restoreSites') }, 'Вернуть'))
          : null,
      ),
    ),
    section(
      'Вкладки',
      h(
        'div',
        { class: 'group' },
        flag('restoreTabs', 'Открывать прошлые вкладки при запуске', 'Вместе с группами. Пока это включено, список открытых вкладок хранится на диске.'),
        row(
          'Усыплять неактивные вкладки',
          'Страница выгружается из памяти и загружается снова, когда вы к ней вернётесь. Закреплённые тоже. Не засыпают вкладки со звуком, видео, звонком, загрузкой и набранным текстом.',
          sleepSelect(),
        ),
      ),
      ...(s.sleepAfter
        ? [
            h('h3', {}, 'Никогда не усыплять'),
            ...siteList(page, {
              label: 'Сайт, который не засыпает',
              sites: s.sleepExcept,
              add: (site) => call<string | null>('sleepSite', site, false),
              remove: (site) => void call('sleepSite', site, true),
              forget: 'Снова усыплять',
            }),
          ]
        : []),
    ),
    section(
      'Загрузки',
      h(
        'div',
        { class: 'group' },
        flag('askDownloadPath', 'Спрашивать, куда сохранить', 'Если выключено, файлы попадают в папку «Загрузки».'),
      ),
    ),

  ];
}

function data(): Child[] {
  return [
    section(
      'Данные',
      h(
        'div',
        { class: 'group' },
        row('История', 'Все посещённые страницы.', clearButton('history', 'Удалить всю историю?', 'Вернуть её будет нельзя.', 'История удалена.')),
        row(
          'Cookie и данные сайтов',
          'Вы выйдете из аккаунтов на всех сайтах.',
          clearButton('cookies', 'Удалить cookie и данные сайтов?', 'Вы выйдете из аккаунтов на всех сайтах.', 'Cookie и данные сайтов удалены.'),
        ),
        row(
          'Кэш',
          'Сохранённые картинки и файлы страниц.',
          clearButton('cache', 'Очистить кэш?', 'Страницы один раз загрузятся медленнее.', 'Кэш очищен.'),
        ),
      ),
      note(notes.data),
    ),
  ];
}

function render(): void {
  // Перерисовка не должна сбрасывать прокрутку, фокус и недописанный текст.
  const top = document.body.scrollTop;
  const label = document.activeElement?.getAttribute('aria-label');
  const drafts = new Map(
    [...root.querySelectorAll('input')].map((i) => [i.getAttribute('aria-label'), [i.value, i.defaultValue] as const]),
  );
  const open = PAGES.find(([id]) => id === current())!;
  const nav = h(
    'nav',
    { 'aria-label': 'Разделы настроек' },
    h('h1', {}, 'Настройки'),
    ...MENU.flatMap(([block, sections]) => [
      divider(block),
      ...sections.map(([id, title]) => h('a', { href: `#${id}`, 'aria-current': id === open[0] ? 'page' : 'false' }, title)),
    ]),
  );
  root.className = 'with-nav';
  const content = h('div', { class: 'content' }, ...open[2]().filter((x) => x !== null));
  smoothly(root, () => root.replaceChildren(nav, content));
  for (const i of root.querySelectorAll('input')) {
    const [value, initial] = drafts.get(i.getAttribute('aria-label')) ?? ['', ''];
    // Ключи после отправки в поле не возвращаем, цвета хранит сам редактор темы.
    const keep = 'keep' in i.dataset || (i.type !== 'password' && i.type !== 'color');
    if (value !== initial && keep) i.value = value;
  }
  if (label) root.querySelector<HTMLElement>(`[aria-label="${CSS.escape(label)}"]`)?.focus({ preventScroll: true });
  document.body.scrollTop = top;
}

/** Карточки открытого раздела поднимаются по очереди. При перерисовке того же раздела стоят на месте. */
function appear(): void {
  if (still()) return;
  [...root.querySelectorAll<HTMLElement>('.content > *')].slice(0, 6).forEach((el, i) => {
    el.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], {
      duration: 220,
      delay: i * 35,
      easing: 'cubic-bezier(0.22, 0.8, 0.3, 1)',
      fill: 'backwards',
    });
  });
}

async function refresh(): Promise<void> {
  const first = !view;
  view = await call<SettingsView>('get');
  render();
  if (first) appear();
}

watchPrefs();
addEventListener('hashchange', () => {
  render();
  document.body.scrollTop = 0;
  appear();
});
onChange((topic) => {
  if (topic === 'settings') void refresh();
});
void refresh();
