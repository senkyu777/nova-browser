import { PROXY_LABELS } from '../../shared/labels';
import { PROXY_MODES, type ProxyServer } from '../../shared/types';
import { h } from '../shared/dom';
import { call } from '../shared/page';
import { button, group, note, row, section, trash, type Child, type Page } from './ui';

type Result = { ok: boolean; text: string };

const WARP_PORT = 40000;
let kind: ProxyServer['kind'] | null = null;
let type: ProxyServer['type'] = 'http';
let busy = false;
let result: Result | null = null;
let siteNote = '';
let modeNote = '';

export function proxy(page: Page): Child[] {
  const { mode, server, sites } = page.view.settings.proxy;
  if (kind === null) {
    kind = server?.kind ?? 'warp';
    if (server?.kind === 'custom') type = server.type;
  }
  const names = Object.keys(sites).sort();
  const site = h('input', { class: 'field', placeholder: 'example.com', 'aria-label': 'Сайт для прокси' });

  return [
    section(
      'Прокси',
      h(
        'div',
        { class: 'levels', role: 'radiogroup', 'aria-label': 'Режим прокси' },
        ...PROXY_MODES.map((m) =>
          h(
            'button',
            {
              class: 'level',
              role: 'radio',
              'aria-checked': String(m === mode),
              onclick: () =>
                void call<string | null>('proxyMode', m).then((problem) => {
                  modeNote = problem ?? '';
                  page.render();
                }),
            },
            h('b', {}, PROXY_LABELS[m].title),
            h('span', {}, PROXY_LABELS[m].hint),
          ),
        ),
      ),
      note(modeNote, true),
      h(
        'p',
        { class: 'note' },
        'Вкладка с прокси светится. Cookie и входы на сайты у таких вкладок свои, отдельно от обычных.',
      ),
    ),
    connection(page, server),
    section(
      'Сайты через прокси',
      h(
        'p',
        {},
        'Сюда попадают сайты, которые не открылись напрямую, но открылись через прокси: в следующий раз их вкладка ' +
          'сразу пойдёт через него. Через неделю Nova снова попробует прямое соединение. Сайты, которые вы добавили ' +
          'сами, остаются. Список действует в режиме «Авто».',
      ),
      h(
        'form',
        {
          class: 'form',
          onsubmit: (e: Event) => {
            e.preventDefault();
            void call<string | null>('proxySite', site.value, true).then((problem) => {
              siteNote = problem ?? '';
              if (!problem) site.value = '';
              page.render();
            });
          },
        },
        site,
        h('button', { class: 'btn' }, 'Добавить'),
      ),
      note(siteNote, true),
      names.length
        ? h(
            'div',
            { class: 'group', style: 'margin-top:12px' },
            ...names.map((name) => {
              return row(
                name,
                sites[name]!.manual ? 'Добавлен вами.' : 'Добавлен автоматически.',
                trash(`Убрать ${name}`, () => void call('proxySite', name, false)),
              );
            }),
          )
        : null,
    ),
  ];
}

function connection(page: Page, server: ProxyServer | null): HTMLElement {
  const own = server?.kind === kind ? server : null;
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
    'Сервер',
    group(
      row(
        'Чем пользоваться',
        kind === 'warp' ? 'Бесплатный сервис Cloudflare, его программа ставится отдельно.' : 'Сервер, адрес которого вы знаете.',
        pick('Чем пользоваться', kind!, [['warp', 'Cloudflare WARP'], ['custom', 'Свой прокси']], (v) => {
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
      own ? button('Удалить', () => void call('proxyServer', null).then(() => ((result = null), page.refresh()))) : null,
    ),
    result ? note(result.text, !result.ok) : null,
    h('p', { class: 'note' }, 'Владелец прокси видит, какие сайты вы открываете. Содержимое страниц с HTTPS он не видит.'),
  );
}
