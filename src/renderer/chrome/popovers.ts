import { FEATURE_LABELS, LEVEL_LABELS, PERMISSION_LABELS, SITE_FEATURE_LABELS } from '../../shared/labels';
import { EXIT_LABELS, PROXY_LABELS, WARP_WARNING, countryName } from '../../shared/labels';
import { GROUP_HUES, SITE_ALL, SITE_FEATURES, type ActionInfo, type AskInfo, type SiteFeature, type SiteLoginPrompt, type TabGroup, type UiState } from '../../shared/types';
import { $, h, icon, toggle, type IconName } from '../shared/dom';
import { still } from '../shared/motion';
import { call, command, listen } from './api';
import { groupColor } from './tabstrip';

interface PageShot {
  x: number;
  y: number;
  width: number;
  height: number;
  url: string;
}

/** Столько меню тает, столько же в style.css (.pop). */
const CLOSE_MS = 150;

export type PopName = 'eq-pop' | 'dl-pop' | 'login-pop' | 'suggest' | 'menu' | 'site' | 'prompt' | 'proxy-pop' | 'keys-pop' | 'ext-pop' | 'ask-pop' | 'cmd-pop' | 'group-pop' | 'sound-pop' | 'account-pop';

/**
 * Одновременно открыта одна панель. На это время верхний слой растягивается
 * на всё окно, поэтому нажатие мимо панели её закрывает.
 */
export class Popovers {
  current: PopName | null = null;
  onClose: ((name: PopName) => void) | null = null;
  private readonly scrim = $('#scrim');
  private readonly underlay = $('#underlay');
  private readonly resized = new ResizeObserver(() => this.fit());
  /** Закрытое меню, которое ещё тает. */
  private leaving: { el: HTMLElement; timer: number } | null = null;

  constructor() {
    listen((channel, data) => {
      if (channel === 'pages' && this.current) this.light(data as PageShot[]);
    });
    addEventListener('animationend', () => this.fit());
    this.scrim.addEventListener('pointerdown', () => this.close());
    // За логином и паролем для сайта можно сходить в другую программу: это окно ждёт.
    addEventListener('blur', () => {
      if (this.current !== 'login-pop') this.close();
    });
    addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.current && this.current !== 'suggest') this.close();
    });
  }

  open(name: PopName): void {
    if (this.current === name) return;
    const el = $(`#${name}`);
    // Тает это же меню: оно просто возвращается, без нового появления.
    if (this.leaving?.el === el) {
      clearTimeout(this.leaving.timer);
      this.leaving = null;
      el.classList.remove('closing');
      this.underlay.classList.remove('closing');
    } else this.gone();
    if (this.current) {
      $(`#${this.current}`).hidden = true;
      this.resized.disconnect();
      this.onClose?.(this.current);
    }
    this.current = name;
    this.scrim.hidden = false;
    el.hidden = false;
    this.resized.observe(el);
    void call('overlay', true);
  }

  /** Растаявшее меню убирается вместе со снимком под ним. */
  private gone(): void {
    if (!this.leaving) return;
    const { el, timer } = this.leaving;
    clearTimeout(timer);
    this.leaving = null;
    el.hidden = true;
    el.classList.remove('closing');
    this.underlay.classList.remove('closing');
    this.underlay.replaceChildren();
    document.documentElement.classList.remove('lit');
  }

  /** Подкладывает снимок страниц под меню, чтобы стеклу было что размывать. */
  private light(shots: PageShot[]): void {
    this.underlay.replaceChildren(
      ...shots.map((s) => h('img', { src: s.url, alt: '', style: `left:${s.x}px;top:${s.y}px;width:${s.width}px;height:${s.height}px` })),
    );
    this.fit();
    document.documentElement.classList.add('lit');
  }

  /** Снимок виден ровно под меню, вокруг него живая страница. */
  private fit(): void {
    if (!this.current || !this.underlay.childElementCount) return;
    const pop = $(`#${this.current}`);
    // Размеры без учёта анимации: меню ещё растёт, а снимок уже ровно под его местом.
    const { offsetLeft: left, offsetTop: top, offsetWidth: width, offsetHeight: height } = pop;
    this.underlay.style.clipPath = `inset(${top}px ${innerWidth - left - width}px ${innerHeight - top - height}px ${left}px round ${getComputedStyle(pop).borderRadius})`;
  }

  close(): void {
    const name = this.current;
    if (!name) return;
    this.current = null;
    this.scrim.hidden = true;
    this.resized.disconnect();
    // Для браузера меню закрыто сразу: клавиатура возвращается странице, не дожидаясь анимации.
    const ms = still() ? 0 : CLOSE_MS;
    const el = $(`#${name}`);
    el.classList.add('closing');
    this.underlay.classList.add('closing');
    this.leaving = { el, timer: window.setTimeout(() => this.gone(), ms) };
    if (!ms) this.gone();
    void call('overlay', false, ms);
    this.onClose?.(name);
  }
}

export const place = (el: HTMLElement, anchor: HTMLElement): void => {
  const { left } = anchor.getBoundingClientRect();
  el.style.left = `${Math.max(8, Math.min(left, innerWidth - el.offsetWidth - 8))}px`;
};

// ---------- Главное меню ----------

export function renderMenu(state: UiState, pops: Popovers): void {
  const item = (ico: IconName, text: string, cmd: string, keys = '', disabled = false): HTMLElement =>
    h(
      'button',
      {
        class: 'row',
        role: 'menuitem',
        disabled,
        onclick: () => {
          pops.close();
          command(cmd);
        },
      },
      icon(ico),
      h('span', { class: 'grow' }, text),
      h('span', { class: 'side' }, keys),
    );
  const tile = (ico: IconName, text: string, cmd: string, keys: string, on = false): HTMLElement =>
    h(
      'button',
      {
        class: on ? 'tile on' : 'tile',
        role: 'menuitem',
        title: `${text} (${keys})`,
        onclick: () => {
          pops.close();
          command(cmd);
        },
      },
      icon(ico),
      text,
    );
  const zoomButton = (text: string, cmd: string, label: string): HTMLElement =>
    h('button', { class: 'btn', 'aria-label': label, onclick: () => command(cmd) }, text);

  const about = (version: string): HTMLElement => {
    const el = item('info', 'О Nova', 'about', version ? `Есть версия ${version}` : '');
    el.classList.toggle('news', version !== '');
    return el;
  };

  $('#menu').replaceChildren(
    item('plus', 'Новая вкладка', 'new-tab', 'Ctrl+T'),
    item('window', 'Вернуть закрытую вкладку', 'restore-tab', 'Ctrl+Shift+T', !state.canRestore),
    item('command', 'Командная строка', 'palette', 'Ctrl+K'),
    h(
      'div',
      { class: 'tiles' },
      tile('columns', 'Две рядом', 'split', 'Ctrl+Shift+E', state.split !== null),
      ...(state.readable || state.reader ? [tile('book', 'Чтение', 'reader', 'F9', state.reader)] : []),
      tile('camera', 'Снимок', 'screenshot', 'Ctrl+Shift+S'),
      tile('pip', 'Видео в окне', 'pip', 'Ctrl+Shift+P'),
      tile('side', 'Панель', 'side', 'Ctrl+Shift+B', state.side),
      tile('focus', 'Фокус', 'focus-mode', 'Ctrl+Shift+F', state.focus),
    ),
    h('hr'),
    item('star', 'Закладки', 'bookmarks', 'Ctrl+Shift+O'),
    item('history', 'История', 'history', 'Ctrl+H'),
    item('download', 'Загрузки', 'downloads', 'Ctrl+J'),
    h('hr'),
    h(
      'div',
      { class: 'row zoom' },
      icon('search'),
      h('span', { class: 'grow' }, 'Масштаб'),
      zoomButton('−', 'zoom-out', 'Уменьшить'),
      zoomButton(`${state.zoom}%`, 'zoom-reset', 'Вернуть 100%'),
      zoomButton('+', 'zoom-in', 'Увеличить'),
    ),
    item('find', 'Найти на странице', 'find', 'Ctrl+F'),
    item('sound', 'Громкость вкладок', 'sound'),
    h('hr'),
    item('puzzle', 'Расширения', 'extensions'),
    item('key', 'Пароли', 'passwords'),
    item('user', 'Аккаунт и синхронизация', 'account'),
    item('folder', 'Перенос из Chrome и Edge', 'import'),
    item('settings', 'Настройки', 'settings', 'Ctrl+,'),
    about(state.update),
  );
}

// ---------- Очистка одного сайта ----------

/** Кнопка и вопрос перед удалением. again: перерисовать меню, true: с вопросом. */
function siteEraser(state: UiState, pops: Popovers, asking: boolean, again: (asking: boolean) => void): HTMLElement[] {
  const { exit } = state.proxy;
  const button = h('button', { class: 'row', onclick: () => again(!asking) }, icon('trash'), h('span', { class: 'grow' }, 'Очистить данные этого сайта'));
  if (!asking) return [button];
  return [
    button,
    h(
      'div',
      { class: 'confirm', role: 'alert' },
      `Удалить cookie и сохранённые данные ${state.host}${exit ? ` во вкладках через ${EXIT_LABELS[exit].by}` : ''}? На сайт нужно будет войти заново.` +
        (exit ? ' Обычные вкладки не изменятся.' : ''),
      h(
        'div',
        { class: 'actions' },
        h(
          'button',
          {
            class: 'btn primary',
            onclick: () => {
              pops.close();
              void call('clearSite');
            },
          },
          'Удалить',
        ),
        h('button', { class: 'btn', onclick: () => again(false) }, 'Не надо'),
      ),
    ),
  ];
}

// ---------- Защита на сайте ----------

export function renderSite(state: UiState, anchor: HTMLElement, pops: Popovers, confirming: SiteFeature | 'erase' | null = null): void {
  const el = $('#site');
  const again = (f: SiteFeature | 'erase' | null): void => renderSite(state, anchor, pops, f);
  const level = state.level === 'custom' ? 'Свой набор' : LEVEL_LABELS[state.level].title;

  const rows = SITE_FEATURES.flatMap((f) => {
    const allowed = state.protection[f];
    const on = allowed && !state.siteExceptions.includes(f);
    const sw = toggle(on, SITE_FEATURE_LABELS[f], (next) => {
      if (next) void call('exception', f, false);
      else again(f);
    });
    // Чего нет в уровне, того в списке не показываем. AdBlock включается отсюда для всех сайтов.
    if (!allowed && f !== 'adblock') return [];
    if (!allowed) return [h('div', { class: 'row' }, h('span', { class: 'grow' }, 'AdBlock на всех сайтах'), toggle(false, 'AdBlock на всех сайтах', () => void call('adblock', true)))];
    const row = h('div', { class: 'row' }, h('span', { class: 'grow' }, SITE_FEATURE_LABELS[f]), sw);
    if (confirming !== f) return [row];
    return [
      row,
      h(
        'div',
        { class: 'confirm', role: 'alert' },
        `Защита на ${state.host} станет слабее. ${FEATURE_LABELS[f].risk}`,
        h(
          'div',
          { class: 'actions' },
          h('button', { class: 'btn primary', onclick: () => again(null) }, 'Оставить защиту'),
          h('button', { class: 'btn', onclick: () => void call('exception', f, true) }, 'Отключить здесь'),
        ),
      ),
    ];
  });

  const web = state.kind === 'web';
  const guarded = SITE_ALL.some((f) => state.protection[f] && !state.siteExceptions.includes(f));
  el.replaceChildren(
    h('h2', {}, web ? state.host : 'Защита Nova'),
    h(
      'p',
      {},
      !web
        ? `Уровень защиты: ${level}.`
        : `${state.secure ? 'Соединение защищено.' : 'Соединение не защищено, данные могут перехватить.'} ` +
            `Заблокировано: ${state.blocked}.`,
    ),
    ...(web
      ? [
          h('div', { class: 'row main' }, h('span', { class: 'grow' }, 'Защита на этом сайте'), toggle(guarded, 'Защита на этом сайте', (on) => void call('protect', on))),
          ...(guarded ? [] : [h('p', {}, 'Выключена только здесь. О поддельных сайтах Nova всё равно предупредит.')]),
          h('hr'),
          ...rows,
        ]
      : []),
    ...(web && state.darken
      ? [
          h('hr'),
          h(
            'div',
            { class: 'row' },
            h('span', { class: 'grow' }, 'Затемнять этот сайт'),
            toggle(state.darken.on, 'Затемнять этот сайт', (on) => void call('darken', on)),
          ),
        ]
      : []),
    ...(state.safeBrowsingReady
      ? []
      : [h('p', {}, 'Проверка опасных сайтов не работает: списки ещё не загрузились. Их и ключ Google можно посмотреть в настройках.')]),
    h('hr'),
    ...(web ? siteEraser(state, pops, confirming === 'erase', (asking) => again(asking ? 'erase' : null)) : []),
    h(
      'button',
      { class: 'row', onclick: () => command('protection') },
      icon('settings'),
      h('span', { class: 'grow' }, 'Настройки защиты'),
      h('span', { class: 'side' }, level),
    ),
  );
  place(el, anchor);
}

// ---------- Прокси ----------

export function renderProxy(state: UiState, anchor: HTMLElement, pops: Popovers, erasing = false): void {
  const { mode, exits, exit, waiting, site, route, listed, never, place: seen, looking, wanted, broken, vpn } = state.proxy;
  const settings = (): void => {
    pops.close();
    command('proxy-settings');
  };
  const el = $('#proxy-pop');
  const line = (text: string, control: HTMLElement): HTMLElement => h('div', { class: 'row' }, h('span', { class: 'grow' }, text), control);
  const status = !exits.length
    ? 'Обход не настроен. Включите Tor, добавьте файл WireGuard или свой прокси.'
    : waiting >= 0
      ? `Подключаюсь через Tor… ${waiting}%`
      : !site
        ? 'На этой странице прокси не нужен.'
        : exit
          ? `${site} открыт через ${EXIT_LABELS[exit].by}.`
          : `${site} открыт напрямую.`;
  const manual = route !== 'auto' && route !== 'off';
  const on = exit !== '' || waiting >= 0 || manual;
  const chosen = waiting >= 0 ? 'tor' : exit || route;
  el.replaceChildren(
    h('h2', {}, 'Прокси, VPN и Tor'),
    h('p', { role: 'status' }, status),
    ...(exit
      ? [
          h(
            'p',
            { class: 'seen' },
            ...(seen
              ? ['Сайты видят страну: ', h('b', {}, countryName(seen.country)), seen.ip ? `, адрес ${seen.ip}` : '', seen.ms ? `, задержка ${seen.ms} мс` : '']
              : [looking ? 'Узнаю страну выхода…' : 'Страну выхода узнать не удалось.']),
          ),
        ]
      : []),
    ...(exit === 'warp' ? [h('p', { class: 'warn' }, WARP_WARNING)] : []),
    ...(seen && wanted && wanted !== seen.country
      ? [h('p', { class: 'warn' }, exit === 'vpn' ? `По названию файла ожидалась другая страна: ${countryName(wanted)}.` : `В настройках у этого прокси указана другая страна: ${countryName(wanted)}.`)]
      : []),
    ...(vpn.on && vpn.problem ? [h('p', { class: 'warn' }, `${vpn.problem} Напрямую эта вкладка не выходит.`)] : []),
    ...(vpn.on && vpn.list.length > 1
      ? [
          h(
            'label',
            { class: 'row' },
            h('span', { class: 'grow' }, 'Сервер VPN'),
            h(
              'select',
              { class: 'field', onchange: (e: Event) => void call('vpnServer', (e.currentTarget as HTMLSelectElement).value) },
              ...vpn.list.map((v) => h('option', { value: v.id, selected: v.id === vpn.active }, v.name)),
            ),
          ),
        ]
      : []),
    ...(broken.count > 0
      ? [
          h(
            'p',
            { class: 'warn' },
            `Не загрузилось частей страницы: ${broken.count}. Серверы: ${broken.hosts.join(', ')}. ` +
              (exit ? 'Попробуйте другой выход или сервер.' : exits.length ? 'Возможно, сеть обрывает с ними связь. Попробуйте обход в этой вкладке.' : 'Возможно, сеть обрывает с ними связь.'),
          ),
        ]
      : []),
    ...(exits.length && mode !== 'always'
      ? [
          line('Обход в этой вкладке', toggle(on, 'Обход в этой вкладке', (next) => void call('proxyTab', next ? 'on' : 'off'))),
          ...(exits.length > 1 && on
            ? [
                h(
                  'div',
                  { class: 'modes', role: 'radiogroup', 'aria-label': 'Через что' },
                  ...exits.map((e) =>
                    h(
                      'button',
                      { class: 'btn', role: 'radio', 'aria-checked': String(e === chosen), onclick: () => void call('proxyTab', e) },
                      EXIT_LABELS[e].short,
                    ),
                  ),
                ),
              ]
            : []),
          ...(site
            ? [
                line(`Всегда открывать ${site} так`, toggle(listed, `Всегда открывать ${site} через прокси`, (next) => void call('proxySite', next))),
                line(`Всегда напрямую ${site}`, toggle(never, `Всегда открывать ${site} напрямую`, (next) => void call('proxyNever', next))),
              ]
            : []),
          ...(exit === 'tor'
            ? [
                h(
                  'button',
                  {
                    class: 'row',
                    onclick: () => {
                      pops.close();
                      void call('torRenew');
                    },
                  },
                  icon('route'),
                  h('span', { class: 'grow' }, 'Другие узлы Tor для этого сайта'),
                ),
              ]
            : []),
          ...(route !== 'auto' && mode === 'auto'
            ? [h('button', { class: 'row', onclick: () => void call('proxyTab', 'auto') }, icon('reload'), h('span', { class: 'grow' }, 'Снова выбирать автоматически'))]
            : []),
        ]
      : []),
    ...(mode === 'always' ? [h('p', {}, PROXY_LABELS.always.hint)] : []),
    ...(exit && mode !== 'always' ? [h('p', {}, 'У таких вкладок свои cookie: на сайты в них нужно войти отдельно.')] : []),
    h('hr'),
    ...(site ? siteEraser(state, pops, erasing, (asking) => renderProxy(state, anchor, pops, asking)) : []),
    h('button', { class: 'row', onclick: settings }, icon('settings'), h('span', { class: 'grow' }, 'Настройки прокси, VPN и Tor')),
  );
  place(el, anchor);
}

// ---------- Группа вкладок ----------

export function renderGroup(g: TabGroup, anchor: HTMLElement | undefined, pops: Popovers): void {
  const el = $('#group-pop');
  const name = h('input', { class: 'field', value: g.name, placeholder: 'Название группы', 'aria-label': 'Название группы', maxlength: 40 });
  name.addEventListener('input', () => void call('group', g.id, { name: name.value }));
  name.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') pops.close();
  });
  const action = (ico: IconName, text: string, act: string): HTMLElement =>
    h(
      'button',
      {
        class: 'row',
        onclick: () => {
          pops.close();
          void call('groupAction', g.id, act);
        },
      },
      icon(ico),
      h('span', { class: 'grow' }, text),
    );
  const dots = GROUP_HUES.map((_, color) => {
    const dot = h('button', { class: 'dot', role: 'radio', 'aria-label': `Цвет ${color + 1}`, 'aria-checked': String(color === g.color) });
    dot.style.background = groupColor({ ...g, color });
    dot.addEventListener('click', () => {
      for (const d of dots) d.setAttribute('aria-checked', String(d === dot));
      void call('group', g.id, { color });
    });
    return dot;
  });
  el.replaceChildren(
    name,
    h('div', { class: 'dots', role: 'radiogroup', 'aria-label': 'Цвет группы' }, ...dots),
    action('plus', 'Новая вкладка в группе', 'new-tab'),
    action('stop', 'Разгруппировать', 'ungroup'),
    action('trash', 'Закрыть группу', 'close'),
  );
  pops.open('group-pop');
  if (anchor) place(el, anchor);
  name.select();
}

// ---------- Расширения ----------

const actionIcon = (a: ActionInfo): Node => (a.icon ? h('img', { src: a.icon, alt: '' }) : h('span', { class: 'letter' }, [...a.name][0] ?? '?'));

const activate = (id: string, anchor: HTMLElement): void => {
  const { x, y, width, height } = anchor.getBoundingClientRect();
  void call('extension', id, x, y, width, height);
};

let drawn = '';
/** Закреплённые значки в панели. */
export function renderActions(list: ActionInfo[]): void {
  const pinned = list.filter((a) => a.pinned).slice(0, 6);
  const key = JSON.stringify(pinned);
  $('#puzzle').hidden = !list.length;
  if (key === drawn) return;
  drawn = key;
  $('#extensions').replaceChildren(
    ...pinned.map((a) => {
      const badge = a.badge ? h('span', { class: 'badge', style: a.color ? `background:${a.color};color:#fff` : '' }, a.badge) : null;
      const el = h('button', { class: 'ib action', title: a.title, 'aria-label': a.name }, actionIcon(a), badge);
      el.addEventListener('click', () => activate(a.id, el));
      return el;
    }),
  );
}

export function renderExtensions(state: UiState, anchor: HTMLElement, pops: Popovers): void {
  const el = $('#ext-pop');
  el.replaceChildren(
    h('h2', {}, 'Расширения'),
    ...state.extensions.map((a) =>
      h(
        'div',
        { class: 'pair' },
        h(
          'button',
          {
            class: 'row',
            onclick: () => {
              pops.close();
              activate(a.id, anchor);
            },
          },
          actionIcon(a),
          h('span', { class: 'grow' }, a.name),
          h('span', { class: 'side' }, a.badge),
        ),
        h(
          'button',
          {
            class: a.pinned ? 'ib on' : 'ib',
            'aria-pressed': String(a.pinned),
            title: a.pinned ? 'Убрать из панели' : 'Показать в панели',
            'aria-label': `Показывать ${a.name} в панели`,
            onclick: () => void call('pin', a.id, !a.pinned),
          },
          icon('pin'),
        ),
      ),
    ),
    h('hr'),
    h(
      'button',
      {
        class: 'row',
        onclick: () => {
          pops.close();
          command('extensions');
        },
      },
      icon('settings'),
      h('span', { class: 'grow' }, 'Управлять расширениями'),
    ),
  );
  place(el, anchor);
}

/** Вопрос по центру окна. Кнопка согласия оживает не сразу, чтобы её не нажали случайно. */
export function renderAsk(a: AskInfo): void {
  const yes = h('button', { class: 'btn', disabled: true, onclick: () => void call('ask', a.id, true) }, a.yes);
  setTimeout(() => (yes.disabled = false), 700);
  $('#ask-pop').replaceChildren(
    a.icon ? h('img', { src: a.icon, alt: '' }) : icon('puzzle'),
    h('h2', { id: 'ask-title' }, a.title),
    h('p', {}, a.text),
    ...(a.list.length ? [h('ul', {}, ...a.list.map((t) => h('li', {}, t)))] : []),
    ...(a.note ? [h('p', { class: 'warn' }, a.note)] : []),
    h('div', { class: 'actions' }, a.yes ? yes : null, h('button', { class: 'btn primary', onclick: () => void call('ask', a.id, false) }, a.no ?? 'Отмена')),
  );
}

// ---------- Пароли ----------

/** dropping: вход, который просят удалить. */
export function renderKeys(state: UiState, anchor: HTMLElement, pops: Popovers, dropping = ''): void {
  const ask = (id: string): void => renderKeys(state, anchor, pops, id);
  const el = $('#keys-pop');
  const act = (run: () => unknown) => () => {
    pops.close();
    run();
  };
  el.replaceChildren(
    h('h2', {}, 'Подставить пароль'),
    ...state.logins.map((l) =>
      l.id === dropping
        ? h(
            'div',
            { class: 'row' },
            h('span', { class: 'grow' }, `Удалить «${l.username || 'Без логина'}»?`),
            h('button', { class: 'btn', onclick: () => ask('') }, 'Нет'),
            h('button', { class: 'btn primary', onclick: act(() => call('fillForget', l.id)) }, 'Удалить'),
          )
        : h(
            'div',
            { class: 'key-row' },
            h(
              'button',
              { class: 'row', onclick: act(() => call('fill', l.id)) },
              icon('user'),
              h('span', { class: 'grow' }, l.username || 'Без логина'),
              h('span', { class: 'side' }, l.host === state.host ? '' : l.host),
            ),
            h('button', { class: 'ib', title: 'Удалить', 'aria-label': `Удалить ${l.username || 'вход без логина'}`, onclick: () => ask(l.id) }, icon('trash')),
          ),
    ),
    h('hr'),
    h('button', { class: 'row', onclick: act(() => command('passwords')) }, icon('settings'), h('span', { class: 'grow' }, 'Все пароли')),
  );
  place(el, anchor);
}

// ---------- Вход на сайт через окно браузера ----------

export function renderSiteLogin(p: SiteLoginPrompt, anchor: HTMLElement): void {
  const el = $('#login-pop');
  const field = (label: string, type: string): HTMLInputElement =>
    h('input', { class: 'field', type, placeholder: label, 'aria-label': label, autocomplete: 'off', spellcheck: 'false' });
  const name = field('Логин', 'text');
  const password = field('Пароль', 'password');
  el.replaceChildren(
    h('h2', { id: 'login-title' }, `${p.site} просит войти`),
    ...(p.again ? [h('p', { class: 'warn', role: 'alert' }, 'Логин или пароль не подошли.')] : []),
    ...(p.secure ? [] : [h('p', { class: 'warn' }, 'Соединение не защищено: пароль увидит любой, кто наблюдает за сетью.')]),
    h(
      'form',
      {
        onsubmit: (e: Event) => {
          e.preventDefault();
          void call('siteLogin', p.id, name.value, password.value);
        },
      },
      name,
      password,
      h(
        'div',
        { class: 'actions' },
        h('button', { class: 'btn primary' }, 'Войти'),
        h('button', { class: 'btn', type: 'button', onclick: () => void call('siteLogin', p.id) }, 'Отмена'),
      ),
    ),
  );
  place(el, anchor);
  name.focus();
}

// ---------- Запрос разрешения ----------

export function renderPrompt(state: UiState, anchor: HTMLElement): void {
  const p = state.prompt;
  if (!p) return;
  const el = $('#prompt');
  const external = p.kinds[0] === 'external';
  const remember = h('input', { type: 'checkbox' });
  const answer = (allow: boolean) => () => void call('answer', p.id, allow, remember.checked);
  el.replaceChildren(
    h('h2', {}, external ? `${p.site} хочет открыть другое приложение` : `${p.site} запрашивает доступ`),
    external
      ? h('p', { class: 'detail', title: p.detail ?? '' }, p.detail ?? '')
      : h('ul', {}, ...p.kinds.map((k) => h('li', {}, PERMISSION_LABELS[k]))),
    ...(external ? [] : [h('label', {}, remember, 'Запомнить для этого сайта')]),
    h(
      'div',
      { class: 'actions' },
      h('button', { class: 'btn', onclick: answer(true) }, external ? 'Открыть' : 'Разрешить'),
      h('button', { class: 'btn primary', onclick: answer(false) }, 'Запретить'),
    ),
  );
  place(el, anchor);
}
