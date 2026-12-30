import { EXIT_LABELS, PROXY_LABELS, TOR_WARNING, WARP_WARNING, countryName } from '../../shared/labels';
import { EXITS, PROXY_MODES, type ProxyServer } from '../../shared/types';
import { h, toggle } from '../shared/dom';
import { call } from '../shared/page';
import { twitch } from './twitch';
import { blocks, button, choice, group, note, row, section, trash, type Child, type Page } from './ui';

type Result = { ok: boolean; text: string };

interface Parsed {
  type?: ProxyServer['type'];
  host: string;
  port: string;
  user?: string;
  password?: string;
}

const LETTERS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
/** Объединения и коды без страны, которые Chromium тоже умеет называть. */
const NOT_COUNTRIES = new Set(['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ']);
const COUNTRIES = LETTERS.flatMap((a) => LETTERS.map((b) => a + b))
  .filter((code) => !NOT_COUNTRIES.has(code) && countryName(code) !== code && new Intl.Locale(`und-${code}`).region === code)
  .map((code): [string, string] => [code, countryName(code)])
  .sort((a, b) => a[1].localeCompare(b[1], 'ru'));

/** Продавцы прокси дают одну строку: тип://логин:пароль@адрес:порт или адрес:порт:логин:пароль. */
function parseProxy(text: string): Parsed | null {
  const [, scheme = '', rest = ''] = /^(?:(socks5h?|https?):\/\/)?(.+?)\/?$/i.exec(text.trim()) ?? [];
  const found = scheme ? { type: /^socks/i.test(scheme) ? ('socks5' as const) : ('http' as const) } : {};
  const at = rest.lastIndexOf('@');
  if (at >= 0) {
    const [host = '', port = ''] = rest.slice(at + 1).split(':');
    const [user = '', ...password] = rest.slice(0, at).split(':');
    const plain = (s: string): string => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    };
    return { ...found, host, port, user: plain(user), password: plain(password.join(':')) };
  }
  const [host = '', port, user, ...password] = rest.split(':');
  if (!port) return null;
  return { ...found, host, port, ...(user ? { user, password: password.join(':') } : {}) };
}

const WARP_PORT = 40000;
let kind: ProxyServer['kind'] | null = null;
let type: ProxyServer['type'] = 'http';
let busy = false;
/** Выбранная, но ещё не сохранённая страна. Поля ввода страница настроек сохраняет сама. */
let country: string | null = null;
let result: Result | null = null;
let vpnBusy = false;
let vpnResult: Result | null = null;
let siteNote = '';
let directNote = '';
let modeNote = '';

export function proxy(page: Page): Child[] {
  const { mode, servers } = page.view.settings.proxy;
  if (kind === null) {
    kind = servers.custom ? 'custom' : 'warp';
    if (servers.custom) type = servers.custom.type;
  }
  const modes = section(
    'Прокси, VPN и Tor',
    h('p', {}, 'Помогают открыть сайт, который не работает в вашей сети. Nova пробует по порядку: свой прокси, VPN, WARP, затем Tor.'),
    h(
      'div',
      { class: 'levels', role: 'radiogroup', 'aria-label': 'Режим прокси' },
      ...PROXY_MODES.map((m) =>
        choice(
          m === mode,
          () =>
            void call<string | null>('proxyMode', m).then((problem) => {
              modeNote = problem ?? '';
              page.render();
            }),
          [h('b', {}, PROXY_LABELS[m].title), h('span', {}, PROXY_LABELS[m].hint)],
        ),
      ),
    ),
    note(modeNote, true),
    note('Такая вкладка светится, а в адресной строке видно, через что она идёт. Cookie и входы на сайты у неё свои, отдельно от обычных.'),
  );
  return blocks([modes, vpn(page), tor(page)], [connection(page, servers[kind]), twitch(page)], [straight(page), sites(page)]);
}

function vpn(page: Page): HTMLElement {
  const { installed, list, active, status, problem } = page.view.vpn;
  const run = async (text: string, work: Promise<Result | null>): Promise<void> => {
    vpnBusy = true;
    vpnResult = { ok: true, text };
    page.render();
    try {
      vpnResult = await work;
    } catch {
      vpnResult = { ok: false, text: 'Не получилось. Попробуйте ещё раз.' };
    } finally {
      vpnBusy = false;
    }
    await page.refresh();
  };
  const add = button('Импортировать .conf', () => void run('Читаю файлы…', call<Result | null>('vpnImport')));
  add.classList.add('primary');
  const check = button('Проверить', () => void run('Подключаюсь…', call<Result>('vpnTest')));
  add.disabled = vpnBusy || !installed;
  check.disabled = vpnBusy;
  const now = { off: 'Выбран. Подключится, когда понадобится.', starting: 'Подключается…', ready: 'Подключён.', lost: problem, failed: problem }[status];
  return section(
    'VPN на вкладку',
    h('p', {}, 'Работает с Proton VPN Free и любым другим сервером WireGuard. Через VPN идёт только та вкладка, где он включён кнопкой «VPN» в адресной строке. Остальные вкладки и программы работают как обычно.'),
    installed ? null : note('В этой сборке нет программы wireproxy, VPN не заработает.', true),
    list.length
      ? group(
          ...list.map((v) => {
            const pick = h('input', { type: 'radio', name: 'vpn', checked: v.id === active, 'aria-label': `Использовать ${v.name}` });
            pick.addEventListener('change', () => void call('vpnServer', v.id).then(() => ((vpnResult = null), page.refresh())));
            const where = v.country ? countryName(v.country) : 'Страну покажет проверка';
            return row(v.name, v.id === active ? `${where}. ${now}` : `${where}.`, h('span', { style: 'display:flex;align-items:center;gap:10px' }, pick, trash(`Удалить ${v.name}`, () => void call('vpnRemove', v.id).then(() => ((vpnResult = null), page.refresh())))));
          }),
        )
      : h(
          'ol',
          { class: 'steps' },
          h('li', {}, 'Войдите в кабинет на account.protonvpn.com в любом браузере. Пароль Proton Nova не нужен.'),
          h('li', {}, 'Откройте «Downloads», затем «WireGuard configuration». Введите любое имя, выберите сервер и нажмите «Create», потом «Download».'),
          h('li', {}, 'Вернитесь сюда и импортируйте скачанный файл .conf. Можно выбрать несколько: по одному на страну.'),
        ),
    h('div', { class: 'form', style: 'margin-top:12px' }, add, list.length ? check : null),
    vpnResult ? note(vpnResult.text, !vpnResult.ok) : null,
    note('Ключи из файла хранятся на этом компьютере зашифрованными. Если VPN отключится, вкладка не перейдёт на прямое соединение. Там, где сеть закрывает WireGuard, такой VPN не подключится.'),
  );
}

function tor(page: Page): HTMLElement {
  const { tor: saved } = page.view.settings.proxy;
  const { tor: now } = page.view;
  const status = !now.installed
    ? 'В этой сборке программы Tor нет.'
    : {
        off: 'Запустится сам, когда понадобится, и закроется вместе с Nova.',
        starting: `Подключается: ${now.percent}%.`,
        ready: now.bridged ? 'Подключён через мосты.' : 'Подключён.',
        failed: 'Последнее подключение не удалось.',
      }[now.status];
  const flag = (key: 'on' | 'bridges', title: string, hint: string): HTMLElement => {
    const el = toggle(saved[key], title, (on) => void call('tor', { [key]: on }));
    el.disabled = !now.installed || (key === 'bridges' && !saved.on);
    return row(title, hint, el);
  };
  return section(
    'Tor',
    group(
      flag('on', 'Открывать заблокированные сайты через Tor', status),
      flag('bridges', 'Подключаться через мосты', 'Нужны там, где закрыт сам Tor. Если обычное подключение не удастся, Nova включит их сама.'),
    ),
    note(TOR_WARNING),
  );
}

function sites(page: Page): HTMLElement {
  const { sites: list } = page.view.settings.proxy;
  const site = h('input', { class: 'field', placeholder: 'example.com', 'aria-label': 'Сайт для прокси' });
  const how = h(
    'select',
    { class: 'field', 'aria-label': 'Как открывать' },
    h('option', { value: '' }, 'Всегда в обход'),
    ...EXITS.map((e) => h('option', { value: e }, `Всегда через ${EXIT_LABELS[e].by}`)),
  );
  const add = (e: Event): void => {
    e.preventDefault();
    void call<string | null>('proxySite', site.value, true, how.value).then((problem) => {
      siteNote = problem ?? '';
      if (!problem) site.value = '';
      page.render();
    });
  };
  const names = Object.keys(list).sort();
  return section(
    'Сайты',
    h(
      'p',
      {},
      'Сюда попадают и сайты, которые не открылись напрямую, но открылись в обход: в следующий раз их вкладка сразу пойдёт тем же путём. ' +
        'Через неделю Nova снова попробует прямое соединение. Сайты, которые вы добавили сами, остаются.',
    ),
    h('form', { class: 'form', onsubmit: add }, site, how, h('button', { class: 'btn' }, 'Добавить')),
    note(siteNote, true),
    names.length
      ? group(
          h('h3', {}, 'Всегда'),
          ...names.map((name) => {
            const { manual, exit } = list[name]!;
            const by = exit ? `Через ${EXIT_LABELS[exit].by}` : 'Первым доступным способом';
            return row(name, `${by}. ${manual ? 'Добавлен вами.' : 'Добавлен автоматически.'}`, trash(`Убрать ${name}`, () => void call('proxySite', name, false)));
          }),
        )
      : null,
  );
}

/** Сайты, которым нужна настоящая страна. */
function straight(page: Page): HTMLElement {
  const { never, mode } = page.view.settings.proxy;
  const site = h('input', { class: 'field', placeholder: 'example.com', 'aria-label': 'Сайт, который всегда открывать напрямую' });
  const add = (e: Event): void => {
    e.preventDefault();
    void call<string | null>('proxyNever', site.value, true).then((problem) => {
      directNote = problem ?? '';
      if (!problem) site.value = '';
      page.render();
    });
  };
  return section(
    'Всегда напрямую',
    h('p', {}, 'Эти сайты открываются без прокси, VPN и Tor. Через чужую страну Кинопоиск, например, показывает «0 фильмов» онлайн. Если такой сайт открыт во вкладке с VPN, Nova предложит перейти на прямое соединение, но сама режим не сменит.'),
    mode === 'always' ? note('Сейчас выбран режим «Всегда»: в нём через прокси идут все сайты, и этот список не действует.', true) : null,
    h('form', { class: 'form', onsubmit: add }, site, h('button', { class: 'btn' }, 'Добавить')),
    note(directNote, true),
    never.length ? group(...[...never].sort().map((name) => row(name, 'Вместе со всеми поддоменами.', trash(`Убрать ${name}`, () => void call('proxyNever', name, false))))) : h('p', {}, 'Список пуст.'),
  );
}

function connection(page: Page, own: ProxyServer | null): HTMLElement {
  const pick = (label: string, value: string, options: [string, string][], change: (v: string) => void): HTMLSelectElement => {
    const el = h(
      'select',
      { class: 'field', 'aria-label': label },
      ...options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)),
    );
    el.addEventListener('change', () => change(el.value));
    return el;
  };
  const input = (label: string, value: string, placeholder = label, hidden = false): HTMLInputElement =>
    h('input', {
      class: 'field',
      type: hidden ? 'password' : 'text',
      value,
      placeholder,
      'aria-label': label,
      autocomplete: 'off',
      spellcheck: 'false',
    });

  const host = input('Адрес прокси', own?.host ?? '', 'Адрес или вся строка прокси');
  const port = input('Порт', own ? String(own.port) : kind === 'warp' ? String(WARP_PORT) : '');
  const user = input('Логин', own?.user ?? '', 'Логин, если нужен');
  const password = input('Пароль прокси', '', own?.user ? 'Пароль сохранён' : 'Пароль, если нужен', true);
  // Страница перерисовывается и сама, например после обновления фильтров: введённый пароль не теряем.
  password.dataset.keep = '';
  // Без перерисовки: она стёрла бы введённый пароль.
  const kindOf = pick('Тип прокси', type, [['http', 'HTTP'], ['socks5', 'SOCKS5']], (v) => void (type = v as ProxyServer['type']));
  const chosen = country ?? own?.country ?? '';
  host.addEventListener('change', () => {
    const found = kind === 'custom' ? parseProxy(host.value) : null;
    if (!found) return;
    host.value = found.host;
    port.value = found.port;
    if (found.user !== undefined) user.value = found.user;
    if (found.password !== undefined) password.value = found.password;
    if (found.type) kindOf.value = type = found.type;
  });

  const run = async (work: Promise<Result>): Promise<void> => {
    busy = true;
    result = { ok: true, text: 'Проверяю…' };
    page.render();
    try {
      result = await work;
      const typed = document.querySelector<HTMLInputElement>('[aria-label="Пароль прокси"]');
      if (result.ok && typed) typed.value = '';
    } finally {
      busy = false;
    }
    await page.refresh();
  };
  const save = (e: Event): void => {
    e.preventDefault();
    if (busy) return;
    const next = {
      kind,
      type,
      host: host.value,
      port: Number(port.value.trim()),
      user: kind === 'custom' ? user.value : '',
      country: kind === 'custom' ? (country ?? chosen) : '',
    };
    void run(call<Result>('proxyServer', next, password.value ? password.value : null));
  };

  return section(
    'Свой прокси и WARP',
    group(
      row(
        'Что настроить',
        kind === 'warp' ? 'Бесплатный сервис Cloudflare, его программа ставится отдельно.' : 'Сервер, адрес которого вы знаете.',
        pick('Что настроить', kind!, [['warp', 'Cloudflare WARP'], ['custom', 'Свой прокси']], (v) => {
          kind = v as ProxyServer['kind'];
          result = country = null;
          page.render();
        }),
      ),
      kind === 'custom'
        ? row(
            'Тип',
            'Его называет тот, кто дал прокси.',
            kindOf,
          )
        : null,
      kind === 'custom'
        ? row(
            'Страна прокси',
            'Nova сверит её с той, которую видят сайты. Сама она страну не меняет: это зависит от сервера.',
            pick('Страна прокси', chosen, [['', 'Не указана'], ...COUNTRIES], (v) => {
              country = v;
            }),
          )
        : null,
    ),
    kind === 'warp'
      ? h(
          'p',
          { style: 'margin-top:14px' },
          'Установите WARP с сайта one.one.one.one. В его настройках откройте «Advanced», затем «Configure Proxy», ' +
            'включите прокси и задайте порт. После этого выберите режим «Local proxy» и подключитесь.',
        )
      : null,
    kind === 'warp' ? note(WARP_WARNING) : null,
    h(
      'form',
      { class: 'form', style: 'margin-top:12px', onsubmit: save },
      ...(kind === 'custom' ? [host] : []),
      port,
      ...(kind === 'custom' ? [user, password] : []),
      h('button', { class: 'btn primary', disabled: busy }, 'Сохранить и проверить'),
      own ? button('Удалить', () => void call('proxyServer', { kind, remove: true }).then(() => ((result = null), page.refresh()))) : null,
    ),
    result ? note(result.text, !result.ok) : null,
    h('p', { class: 'note' }, 'Владелец прокси видит, какие сайты вы открываете. Содержимое страниц с HTTPS он не видит.'),
  );
}
