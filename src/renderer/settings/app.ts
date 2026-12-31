import { LANGUAGES } from '../../shared/language';
import { FEATURE_LABELS, LEVEL_LABELS, PERMISSION_LABELS, SITE_FEATURE_LABELS } from '../../shared/labels';
import {
  FEATURES,
  LEVELS,
  SITE_FEATURES,
  SLEEP_MINUTES,
  type DangerList,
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
import { extensions } from './extensions';
import { importing } from './import';
import { media } from './media';
import { proxy } from './proxy';
import { smoothly } from './smooth';
import { sound } from './sound';
import { blocks, button, choice, divider, group, keyForm, note, row, section, siteList, trash, type Child, type Page } from './ui';

const root = $('#root');
let view: SettingsView;

type Section = [id: string, title: string, content: () => Child[]];

/** Разделы настроек. Открытый раздел хранится в адресе: nova://settings/#tabs. Без него открывается первый. */
const PAGES: Section[] = [
  ['account', 'Аккаунт', () => [...account(page), part('passwords', 'Пароли'), ...passwords(page)]],
  ['general', 'Основные', () => [searchEngine(), homeUrl(), translation(), downloads(), divider('Дополнительно для поиска'), novaSearch(), ownEngines(), searchHistory(), part('import', 'Перенос из другого браузера'), ...importing(page)]],
  ['look', 'Внешний вид', () => blocks(themes(page), [...styles(page), siteThemes(page), homePage()], [effects()])],
  ['tabs', 'Вкладки', () => tabs()],
  ['media', 'Звук', () => [...sound(page), ...media(page)]],
  ['protection', 'Приватность', () => [protection(), adblock(), safeBrowsing(), exceptions(), permissions(), part('data', 'Данные'), ...data()]],
  ['proxy', 'VPN и Tor', () => proxy(page)],
  ['extensions', 'Расширения', () => extensions(page)],
  ['about', 'О Nova', () => about(page)],
];
/** Прежние разделы теперь части других: их адреса продолжают работать. */
const PARTS: Record<string, string> = { search: 'general', import: 'general', data: 'protection', passwords: 'account' };

/** Подпись части раздела, к которой ведёт свой адрес. */
function part(id: string, title: string): HTMLElement {
  const el = divider(title);
  el.id = `part-${id}`;
  return el;
}

const asked = (): string => location.hash.slice(1);
const current = (): string => PAGES.find(([id]) => id === (PARTS[asked()] ?? asked()))?.[0] ?? PAGES[0]![0];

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

/** AdBlock сам блокирует и трекеры, поэтому при нём их отдельно не выключить. */
function featureToggle(f: Feature): HTMLElement {
  const { protection: p } = view.settings;
  const held = f === 'trackers' && p.adblock;
  const el = toggle(p[f] || held, FEATURE_LABELS[f].title, (on) => void setFeature(f, on));
  el.disabled = held;
  if (held) el.title = 'Трекеры блокирует AdBlock';
  return el;
}

/** Рассказ о новых уровнях тем, кто пользовался прежними. Пока человек не решит, у него всё по-старому. */
function levelNews(): HTMLElement | null {
  const { oldLevel } = view.settings;
  if (!oldLevel) return null;
  const was = { strict: 'Строгий', normal: 'Обычный', minimal: 'Минимальный', custom: 'Свой набор' }[oldLevel];
  const extra = oldLevel === 'strict' ? 'Новая «Строгая» ещё и мешает узнавать вас по отпечатку, у вас эта защита пока выключена. ' : '';
  return h(
    'div',
    { class: 'news', role: 'status' },
    h('b', {}, 'Уровни защиты изменились, ваш набор остался прежним'),
    h('p', {}, `У вас был уровень «${was}». ${extra}В новой «Обычной» AdBlock включается отдельным переключателем.`),
    h(
      'div',
      { class: 'form' },
      button('Оставить как есть', () => void call('levelSeen'), 'primary'),
      ...(oldLevel === 'strict' ? [button('Включить новую «Строгую»', () => void call('level', 'strict'))] : []),
    ),
  );
}

function protection(): HTMLElement {
  const { level } = view;
  return section(
    'Защита',
    levelNews(),
    h(
      'div',
      { class: 'levels', role: 'radiogroup', 'aria-label': 'Уровень защиты' },
      // Минимальная осталась только у тех, кто выбрал её раньше.
      ...(['normal', 'strict', 'minimal'] as const).filter((l) => l !== 'minimal' || level === l).map((l) =>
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
          featureToggle(f),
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
  const named = {
    phishing: ['Поддельные сайты', 'Список malware-filter из данных OpenPhish, PhishTank и IPThreat. Только для личного пользования.'],
    malware: ['Вредоносные сайты', 'Список malware-filter из данных URLhaus: сайты, с которых сейчас раздают вирусы.'],
  } as const;
  const state = (l: DangerList): string =>
    l.count
      ? `Сайтов: ${l.count.toLocaleString('ru')}, обновлён ${new Date(l.updatedAt).toLocaleString('ru', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })}.`
      : l.failed
        ? 'Не скачался, Nova попробует снова через десять минут.'
        : 'Загружается.';
  return section(
    'Предупреждения об опасных сайтах',
    h('p', {}, 'Списки лежат на этом компьютере, поэтому адреса, которые вы открываете, никуда не отправляются.'),
    group(...view.dangerLists.map((l) => row(named[l.id][0], `${named[l.id][1]}${l.on ? ` ${state(l)}` : ''}`, toggle(l.on, named[l.id][0], (on) => void call('dangerList', l.id, on))))),
    h('p', { class: 'note' }, 'Списки обновляются дважды в сутки, поэтому совсем новую подделку могут пропустить. Блокируется весь сайт, а не одна страница, иногда по ошибке: тогда на предупреждении можно открыть его всё равно.'),
    h('h3', {}, 'Проверка по базе Google'),
    h(
      'p',
      {},
      'Она находит больше и свежее. Нужен ключ Google Safe Browsing, бесплатный для некоммерческого использования: создайте проект на console.cloud.google.com, ' +
        'включите в нём Safe Browsing API и скопируйте ключ из раздела «Credentials». ' +
        'Nova хранит его зашифрованным, а в Google отправляет только короткую часть хеша адреса.',
    ),
    keyForm({ label: 'Ключ Google Safe Browsing', saved: hasKey, busy: keyBusy, save: (key) => void save(key) }),
    notes.key ? note(notes.key) : note(error ?? '', true),
    h('p', { class: 'note' }, 'Google старается давать точные и свежие сведения об опасных сайтах, но не гарантирует, что они полные и без ошибок.'),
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
  key: 'searchHints' | 'googleHints' | 'animations' | 'splash' | 'ownMotion' | 'sideButtons' | 'restoreTabs' | 'tiles' | 'askDownloadPath' | 'saveSearches',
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

function searchEngine(): HTMLElement {
  const { settings: s, engines } = view;
  const engine = h(
    'select',
    { class: 'field', 'aria-label': 'Поисковая система' },
    ...[...engines, ...s.customEngines].map((e) =>
      h('option', { value: e.id, selected: e.id === s.searchEngine }, e.name),
    ),
  );
  engine.addEventListener('change', () => void update({ searchEngine: engine.value }));
  return section(
    'Поисковая система',
    h('div', { class: 'group' }, row('Искать через', 'Адресная строка, главная страница и меню выделенного текста.', engine),
      s.searchEngine === 'google' &&
        flag('googleHints', 'Подсказки от Google', 'Пока вы печатаете, набранный текст уходит в Google, без cookie и вашего аккаунта. Адреса сайтов не отправляются. Во вкладках с Tor, VPN и прокси подсказок нет.')),
  );
}

function ownEngines(): HTMLElement {
  const s = view.settings;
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

  return section(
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
  );
}

function searchHistory(): HTMLElement {
  const { searches } = view;
  return section(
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

function homeUrl(): HTMLElement {
  const s = view.settings;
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

  return section(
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
  );
}

function tabs(): Child[] {
  const s = view.settings;
  return [
    section(
      'Вкладки',
      h(
        'div',
        { class: 'group' },
        flag('restoreTabs', 'Открывать прошлые вкладки при запуске', 'Вместе с группами. Пока это включено, список открытых вкладок хранится на диске.'),
        flag('sideButtons', 'Листать страницы боковыми кнопками мыши', 'Mouse4 открывает прошлую страницу вкладки, Mouse5 следующую. Если выключено, эти кнопки Nova не трогает.'),
        row(
          'Усыплять неактивные вкладки',
          'Страница выгружается из памяти и загружается снова, когда вы к ней вернётесь. Закреплённые тоже. Не засыпают вкладки со звуком, видео, звонком, загрузкой и набранным текстом. Если на компьютере кончается память, вкладки засыпают уже через 5 минут.',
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
  ];
}

let languagesSize: number | null = null;

function translation(): HTMLElement {
  if (languagesSize === null) {
    languagesSize = 0;
    void call<number>('translateStored').then((size) => {
      languagesSize = size;
      if (size) render();
    });
  }
  const { translateTo } = view.settings;
  const select = h('select', { class: 'field', 'aria-label': 'На какой язык переводить' }, ...Object.entries(LANGUAGES).map(([code, name]) => h('option', { value: code, selected: code === translateTo }, name)));
  select.addEventListener('change', () => void update({ translateTo: select.value }));
  return section(
    'Перевод страниц',
    h(
      'div',
      { class: 'group' },
      row('Переводить на', 'Кнопка перевода появляется в адресной строке, когда страница на другом языке.', select),
      languagesSize
        ? row(
            'Скачанные языки',
            `Занимают ${Math.round(languagesSize / 1e6)} МБ. Понадобятся снова, Nova их скачает.`,
            h(
              'button',
              {
                class: 'btn',
                onclick: () =>
                  void call('translateClear').then(() => {
                    languagesSize = 0;
                    render();
                  }),
              },
              'Удалить',
            ),
          )
        : null,
    ),
    h('p', {}, 'Перевод идёт на вашем компьютере, текст страниц никуда не отправляется. Языковые файлы Mozilla (20–30 МБ на язык) скачиваются один раз, при первом переводе.'),
  );
}

function downloads(): HTMLElement {
  return section(
    'Загрузки',
    h(
      'div',
      { class: 'group' },
      flag('askDownloadPath', 'Спрашивать, куда сохранить', 'Если выключено, файлы попадают в папку «Загрузки».'),
    ),
  );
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

/** Что человек ищет в настройках. */
let query = '';

/** Слова, которыми настройку ищут, а в тексте их нет. */
const ALSO: [title: RegExp, words: string][] = [
  [/^Поисковая система/, 'google яндекс поисковик браузер по умолчанию'],
  [/^Вкладки/, 'сон спящие память оперативная закрепить запуск'],
  [/^(Общая громкость|Громкость|Звук)/, 'звук тише громче mute'],
  [/^Защита/, 'безопасность вирусы фишинг трекеры cookie куки реклама adblock щит'],
  [/^Блокировка рекламы/, 'adblock адблок реклама фильтры'],
  [/^VPN/, 'впн wireguard proton протон страна'],
  [/^Профиль/, 'ник аватар аватарка фото имя картинка'],
  [/^Где открыт/, 'устройства сеансы выйти везде'],
  [/^Tor/, 'тор мосты анонимность луковый'],
  [/^Качество на Twitch/, 'твич 1080 1440 стрим разрешение'],
  [/^(Прокси|Свой прокси|WARP)/, 'proxy socks сервер warp'],
  [/^Темы?/, 'цвет оформление тёмная светлая дизайн'],
  [/^Эффекты/, 'анимация заставка звёзды'],
  [/^Полезное/, 'sponsorblock youtube ютуб реклама в видео'],
  [/^(Аккаунт|Синхронизация|Вход)/, 'профиль синхронизация облако войти'],
  [/^Разрешения/, 'камера микрофон уведомления геолокация'],
  [/^Данные/, 'очистить удалить кэш cookie история'],
];

const plain = (text: string): string => text.toLowerCase().replaceAll('ё', 'е');
/** Окончание не важно: «громкость» найдёт и «громкости». */
const stems = (text: string): string[] =>
  plain(text).split(/[^a-zа-я0-9]+/).filter(Boolean).map((w) => (w.length > 5 ? w.slice(0, -2) : w.length > 4 ? w.slice(0, -1) : w));

/** Карточки со всех разделов, где нашлось искомое. Это те же самые карточки, настройки в них сразу работают. */
function found(): Child[] {
  const words = stems(query);
  const fits = (text: string): boolean => {
    const where = ` ${plain(text).replace(/[^a-zа-я0-9]+/g, ' ')}`;
    return words.every((w) => where.includes(` ${w}`));
  };
  const out: { rank: number; list: Child[] }[] = [];
  for (const [id, title, content] of PAGES) {
    const cards = content().flatMap((el): { el: HTMLElement; rank: number }[] => {
      if (!(el instanceof HTMLElement) || el.classList.contains('divider')) return [];
      const name = el.querySelector('h2')?.textContent ?? '';
      const also = ALSO.find(([t]) => t.test(name))?.[1] ?? '';
      const rows = [...el.querySelectorAll<HTMLElement>('.item, .level')].filter((x) => fits(x.textContent ?? ''));
      for (const x of rows) x.classList.add('hit');
      const rank = fits(name) ? 3 : rows.length ? 2 : fits(`${title} ${name} ${also} ${el.textContent}`) ? 1 : 0;
      return rank ? [{ el, rank }] : [];
    });
    cards.sort((a, b) => b.rank - a.rank);
    if (cards.length) out.push({ rank: cards[0]!.rank, list: [h('h3', { class: 'from' }, h('a', { href: `#${id}`, onclick: () => leaveSearch(id) }, title)), ...cards.map((c) => c.el)] });
  }
  out.sort((a, b) => b.rank - a.rank);
  return out.length ? out.flatMap((x) => x.list) : [h('section', {}, h('h2', {}, 'Ничего не нашлось'), h('p', {}, 'Попробуйте другое слово, например «громкость», «тема» или «прокси».'))];
}

/** Быстрый переход по длинному разделу. */
function contents(cards: Child[]): Child[] {
  const titles = cards.flatMap((el) => {
    const name = el instanceof HTMLElement ? el.querySelector(':scope > h2')?.textContent : '';
    return name ? [{ el: el as HTMLElement, name }] : [];
  });
  if (titles.length < 5) return cards;
  const go = (el: HTMLElement): void => el.scrollIntoView({ block: 'start', behavior: still() ? 'auto' : 'smooth' });
  return [h('div', { class: 'jump', role: 'navigation', 'aria-label': 'На этой странице' }, ...titles.map(({ el, name }) => h('button', { class: 'chip', type: 'button', onclick: () => go(el) }, name))), ...cards];
}

const lookFor = h('input', { class: 'field find', type: 'search', placeholder: 'Поиск по настройкам', 'aria-label': 'Поиск по настройкам', spellcheck: 'false' });
lookFor.addEventListener('input', () => {
  query = lookFor.value.trim();
  render();
  document.body.scrollTop = 0;
});
lookFor.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !lookFor.value) return;
  e.preventDefault();
  lookFor.value = query = '';
  render();
});

function render(): void {
  // Перерисовка не должна сбрасывать прокрутку, фокус и недописанный текст.
  const top = document.body.scrollTop;
  const focused = document.activeElement;
  const label = focused === lookFor ? null : focused?.getAttribute('aria-label');
  const drafts = new Map(
    [...root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type=file]), textarea')].map((i) => [i.getAttribute('aria-label'), [i.value, i.defaultValue] as const]),
  );
  const open = PAGES.find(([id]) => id === current())!;
  const nav = h(
    'nav',
    { 'aria-label': 'Разделы настроек' },
    h('h1', {}, 'Настройки'),
    lookFor,
    ...PAGES.map(([id, title]) => h('a', { href: `#${id}`, 'aria-current': !query && id === open[0] ? 'page' : 'false', onclick: () => leaveSearch(id) }, title)),
  );
  root.className = 'with-nav';
  const content = h('div', { class: 'content' }, ...(query ? found() : contents(open[2]())).filter((x) => x !== null));
  smoothly(root, () => root.replaceChildren(nav, content));
  for (const i of root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type=file]), textarea')) {
    if (i === lookFor) continue;
    const [value, initial] = drafts.get(i.getAttribute('aria-label')) ?? ['', ''];
    // Ключи после отправки в поле не возвращаем, цвета хранит сам редактор темы.
    const keep = 'keep' in i.dataset || (i.type !== 'password' && i.type !== 'color');
    if (value !== initial && keep) i.value = value;
  }
  if (focused === lookFor) lookFor.focus({ preventScroll: true });
  if (label) root.querySelector<HTMLElement>(`[aria-label="${CSS.escape(label)}"]`)?.focus({ preventScroll: true });
  document.body.scrollTop = top;
}

/** Щелчок по разделу заканчивает поиск. Адрес мог и не измениться, тогда hashchange не придёт. */
function leaveSearch(id: string): void {
  if (!query) return;
  lookFor.value = query = '';
  if (asked() === id) render();
}

/** Прокручивает к части раздела, если адрес ведёт к ней. */
function reveal(): void {
  const el = PARTS[asked()] ? document.getElementById(`part-${asked()}`) : null;
  if (el) el.scrollIntoView({ block: 'start' });
  else document.body.scrollTop = 0;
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
  if (first) {
    reveal();
    appear();
  }
}

watchPrefs();
addEventListener('hashchange', () => {
  lookFor.value = query = '';
  render();
  reveal();
  appear();
});
onChange((topic) => {
  if (topic === 'settings') void refresh();
});
void refresh();
