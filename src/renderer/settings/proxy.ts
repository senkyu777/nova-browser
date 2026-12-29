import { EXIT_LABELS, PROXY_LABELS, TOR_WARNING } from '../../shared/labels';
import { EXITS, PROXY_MODES, type ProxyServer } from '../../shared/types';
import { h, toggle } from '../shared/dom';
import { call } from '../shared/page';
import { blocks, button, choice, group, note, row, section, trash, type Child, type Page } from './ui';

type Result = { ok: boolean; text: string };

const WARP_PORT = 40000;
let kind: ProxyServer['kind'] | null = null;
let type: ProxyServer['type'] = 'http';
let busy = false;
let result: Result | null = null;
let siteNote = '';
let modeNote = '';

export function proxy(page: Page): Child[] {
  const { mode, servers } = page.view.settings.proxy;
  if (kind === null) {
    kind = servers.custom ? 'custom' : 'warp';
    if (servers.custom) type = servers.custom.type;
  }
  const modes = section(
    'Прокси и Tor',
    h('p', {}, 'Помогают открыть сайт, который не работает в вашей сети. Nova пробует по порядку: свой прокси, WARP, затем Tor.'),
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
  return blocks([modes, tor(page)], [connection(page, servers[kind])], [sites(page)]);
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
  const { sites: list, never } = page.view.settings.proxy;
  const site = h('input', { class: 'field', placeholder: 'example.com', 'aria-label': 'Сайт для прокси' });
  const how = h(
    'select',
    { class: 'field', 'aria-label': 'Как открывать' },
    h('option', { value: '' }, 'Всегда в обход'),
    ...EXITS.map((e) => h('option', { value: e }, `Всегда через ${EXIT_LABELS[e].by}`)),
    h('option', { value: 'never' }, 'Никогда'),
  );
  const add = (e: Event): void => {
    e.preventDefault();
    const answer = how.value === 'never' ? call<string | null>('proxyNever', site.value, true) : call<string | null>('proxySite', site.value, true, how.value);
    void answer.then((problem) => {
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
    never.length
      ? group(
          h('h3', {}, 'Никогда'),
          ...[...never].sort().map((name) => row(name, 'Только напрямую.', trash(`Убрать ${name}`, () => void call('proxyNever', name, false)))),
        )
      : null,
  );
}

function connection(page: Page, own: ProxyServer | null): HTMLElement {
  const pick = (label: string, value: string, options: [string, string][], change: (v: string) => void): HTMLElement => {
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

  const host = input('Адрес прокси', own?.host ?? '', 'Адрес, например 192.168.1.10');
  const port = input('Порт', own ? String(own.port) : kind === 'warp' ? String(WARP_PORT) : '');
  const user = input('Логин', own?.user ?? '', 'Логин, если нужен');
  const password = input('Пароль прокси', '', own?.user ? 'Пароль сохранён' : 'Пароль, если нужен', true);

  const run = async (work: Promise<Result>): Promise<void> => {
    busy = true;
    result = { ok: true, text: 'Проверяю…' };
    page.render();
    try {
      result = await work;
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
      user: kind === 'custom' && type === 'http' ? user.value : '',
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
          result = null;
          page.render();
        }),
      ),
      kind === 'custom'
        ? row(
            'Тип',
            type === 'http' ? 'Можно с логином и паролем.' : 'Только без логина: с паролем SOCKS5 в Chromium не работает.',
            pick('Тип прокси', type, [['http', 'HTTP'], ['socks5', 'SOCKS5']], (v) => {
              type = v as ProxyServer['type'];
              page.render();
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
    h(
      'form',
      { class: 'form', style: 'margin-top:12px', onsubmit: save },
      ...(kind === 'custom' ? [host] : []),
      port,
      ...(kind === 'custom' && type === 'http' ? [user, password] : []),
      h('button', { class: 'btn primary', disabled: busy }, 'Сохранить и проверить'),
      own ? button('Удалить', () => void call('proxyServer', { kind, remove: true }).then(() => ((result = null), page.refresh()))) : null,
    ),
    result ? note(result.text, !result.ok) : null,
    h('p', { class: 'note' }, 'Владелец прокси видит, какие сайты вы открываете. Содержимое страниц с HTTPS он не видит.'),
  );
}
