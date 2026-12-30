import { TOR_WARNING } from '../../shared/labels';
import type { TorView, VpnView } from '../../shared/types';
import { $, h, icon, type IconName } from '../shared/dom';
import { call, onChange, watchPrefs } from '../shared/page';

const params = new URLSearchParams(location.search);
const kind = params.get('kind') ?? 'network';
const url = params.get('url') ?? '';
const detail = params.get('detail') ?? '';
let host = url;
try {
  host = new URL(url).hostname || url;
} catch {
  /* показываем адрес целиком */
}
const site = (): HTMLElement => h('span', { class: 'site' }, host);

/** Через что ещё пробовали открыть сайт. */
const tried = (params.get('tried') ?? '').split(',').filter(Boolean);
const slot = h('div', {});
const proxyError = /^ERR_(PROXY|SOCKS|TUNNEL)_/.test(detail);
/** Сайт могли закрыть в этой сети: предлагаем прокси, если дело не в нём самом. */
function offerProxy(ready: boolean, only: boolean): void {
  if (kind !== 'network' || tried.length || /ERR_(INTERNET_DISCONNECTED|FILE_NOT_FOUND|TOO_MANY_REDIRECTS)/.test(detail)) return;
  slot.replaceChildren(
    proxyError
      ? h('button', { class: 'btn', onclick: () => void call('proxySettings') }, 'Настройки прокси')
      : ready
        ? h('button', { class: 'btn', onclick: () => void call('viaProxy') }, only ? 'Открыть через VPN или Tor в этой вкладке' : 'Открыть в обход блокировки')
        : h(
            'p',
            { class: 'note' },
            'Если сайт закрыт в вашей сети, может помочь Tor, Cloudflare WARP или свой прокси. ',
            h('a', { href: '#', onclick: (e: Event) => (e.preventDefault(), void call('proxySettings')) }, 'Настроить'),
          ),
  );
  // Иначе непонятно, почему Nova не попробовала обход сама.
  if (only && !proxyError) {
    slot.prepend(h('p', { class: 'note' }, 'Сайт в списке «Всегда напрямую», поэтому сама Nova обход не включает. Похоже, ваша сеть его не открывает. Через VPN и Tor он откроется, но каталог может быть урезан: сайт увидит другую страну.'));
  }
}

const button = (text: string, method: string, primary = false): HTMLElement =>
  h('button', { class: primary ? 'btn primary' : 'btn', onclick: () => void call(method) }, text);

const THREATS: Record<string, { title: string; text: string }> = {
  SOCIAL_ENGINEERING: {
    title: 'Возможно, это поддельный сайт',
    text: 'Он может выдавать себя за другой сайт, чтобы узнать ваши пароли, телефон или данные карты.',
  },
  MALWARE: {
    title: 'Этот сайт может навредить компьютеру',
    text: 'Возможно, он попытается установить вредоносную программу, которая крадёт или удаляет данные.',
  },
  UNWANTED_SOFTWARE: {
    title: 'Сайт может распространять нежелательные программы',
    text: 'Они могут менять домашнюю страницу, показывать рекламу и мешать работе компьютера.',
  },
};

const NETWORK: Record<string, string> = {
  ERR_NAME_NOT_RESOLVED: 'Сайт с таким адресом не найден. Проверьте, нет ли опечатки.',
  ERR_INTERNET_DISCONNECTED: 'Нет подключения к интернету.',
  ERR_CONNECTION_REFUSED: 'Сайт отклонил подключение. Возможно, он временно не работает.',
  ERR_CONNECTION_TIMED_OUT: 'Сайт слишком долго не отвечает.',
  ERR_TIMED_OUT: 'Сайт слишком долго не отвечает.',
  ERR_TOO_MANY_REDIRECTS: 'Сайт бесконечно перенаправляет запрос. Может помочь удаление его cookie.',
  ERR_FILE_NOT_FOUND: 'Такого файла нет.',
};

const CERTS: Record<string, string> = {
  ERR_CERT_DATE_INVALID: 'Срок действия сертификата истёк или ещё не начался. Проверьте дату на компьютере.',
  ERR_CERT_COMMON_NAME_INVALID: 'Сертификат выдан для другого сайта.',
  ERR_CERT_AUTHORITY_INVALID: 'Сертификат выдан организацией, которой Windows не доверяет.',
  ERR_CERT_REVOKED: 'Сертификат сайта отозван.',
};

const NAMES: Record<string, string> = { custom: 'ваш прокси', vpn: 'VPN', warp: 'WARP', tor: 'Tor' };

/** Честный отчёт: что пробовали и чем кончилось. */
function attempts(): string {
  const names = tried.flatMap((t) => NAMES[t] ?? []);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} и ${names.at(-1)}` : names[0];
  const down = tried.includes('tor-down') ? ' Подключиться к Tor не получилось, даже через мосты: возможно, он закрыт в вашей сети.' : '';
  return (list ? ` Через ${list} он тоже не открылся.` : '') + down;
}

/** Страница ожидания Tor. Адрес откроется сам, когда Tor подключится. */
function connecting(): void {
  const root = $('#root');
  root.className = 'warning';
  const title = h('h1', {});
  const text = h('p', { role: 'status' });
  const bar = h('progress', { max: 100, 'aria-label': 'Подключение к Tor' });
  const actions = h('div', { class: 'actions' });
  root.append(icon('route'), title, text, bar, actions);
  let shown = '';
  const draw = (t: TorView): void => {
    const asking = !t.accepted;
    title.textContent = asking ? 'Открыть через Tor?' : `Подключаюсь через Tor… ${t.percent}%`;
    document.title = asking ? 'Открыть через Tor?' : `Подключаюсь через Tor… ${t.percent}%`;
    bar.hidden = asking;
    bar.value = Math.max(2, t.percent);
    if (shown === String(asking) + t.bridged) return;
    shown = String(asking) + t.bridged;
    text.replaceChildren(
      ...(asking
        ? [site(), detail ? ' не открылся напрямую. ' : ' откроется через Tor. ', detail === 'ERR_NAME_NOT_RESOLVED' ? 'Сначала проверьте, нет ли в адресе опечатки. ' : '', TOR_WARNING]
        : [site(), t.bridged ? ' откроется, как только будет связь. Обычный вход в Tor закрыт, пробую через мосты: это может занять пару минут.' : ' откроется, как только будет связь. Первый раз это занимает до минуты.']),
    );
    actions.replaceChildren(
      ...(asking ? [button('Подключить Tor', 'torAccept', true), button('Не использовать Tor', 'torRefuse')] : [button('Не ждать', 'torCancel')]),
    );
  };
  const load = (): void => void call<TorView>('tor').then(draw);
  onChange((topic) => {
    if (topic === 'tor') load();
  });
  load();
  watchPrefs();
}

/** Страница ожидания VPN. Пока связи нет, адрес не открывается и напрямую не уходит. */
function joining(): void {
  const root = $('#root');
  root.className = 'warning';
  const title = h('h1', {});
  const text = h('p', { role: 'status' });
  const bar = h('progress', { 'aria-label': 'Подключение к VPN' });
  const actions = h('div', { class: 'actions' });
  root.append(icon('shield'), title, text, bar, actions);
  const draw = (v: VpnView): void => {
    const bad = v.status === 'failed' || v.status === 'lost' || !v.installed;
    const name = v.list.find((s) => s.id === v.active)?.name;
    document.title = title.textContent = bad ? 'VPN не подключён' : 'Подключаю VPN…';
    bar.hidden = v.status === 'failed' || !v.installed;
    text.replaceChildren(
      ...(bad ? [`${v.problem || 'В этой сборке нет программы wireproxy.'} `] : []),
      site(),
      bad ? ' не открыт: без VPN эта вкладка в интернет не выходит.' : ` откроется через ${name ?? 'VPN'}, как только будет связь.`,
    );
    actions.replaceChildren(
      ...(v.status === 'failed' ? [button('Попробовать снова', 'retry', true)] : []),
      button('Открыть без VPN', 'vpnOff'),
      ...(bad ? [button('Настройки VPN', 'proxySettings')] : []),
    );
  };
  const load = (): void => void call<VpnView>('vpn').then(draw);
  onChange((topic) => {
    if (topic === 'vpn') load();
  });
  load();
  watchPrefs();
}

function content(): { icon: IconName; title: string; body: (Node | string)[]; actions: HTMLElement[]; extra?: Node[] } {
  if (kind === 'danger') {
    const threat = THREATS[detail] ?? THREATS.MALWARE!;
    const proceed = h('button', { class: 'btn quiet', onclick: () => void call('proceed') }, 'Всё равно открыть, понимая риск');
    const more = h(
      'button',
      {
        class: 'btn quiet',
        onclick: (e: Event) => (e.currentTarget as HTMLElement).replaceWith(proceed),
      },
      'Подробнее',
    );
    return {
      icon: 'warn',
      title: threat.title,
      body: ['Nova остановила переход на ', site(), `. ${threat.text}`],
      actions: [button('Вернуться назад', 'back', true), more],
      extra: [
        h(
          'p',
          { class: 'code' },
          'Предупреждение предоставлено Google (Advisory provided by Google). Google не гарантирует, что сведения полные и без ошибок.',
        ),
      ],
    };
  }
  if (kind === 'https') {
    return {
      icon: 'shield',
      title: 'Сайт не поддерживает HTTPS',
      body: [
        'Соединение с ',
        site(),
        ' не защищено. Всё, что вы введёте на нём, могут увидеть или подменить другие люди в сети.',
      ],
      actions: [button('Вернуться назад', 'back', true), button('Открыть без защиты', 'proceed')],
    };
  }
  if (kind === 'cert') {
    return {
      icon: 'shield',
      title: 'Не удалось подтвердить подлинность сайта',
      body: [
        CERTS[detail] ?? 'Сертификат сайта не прошёл проверку.',
        ' Возможно, кто-то пытается перехватить ваши данные на ',
        site(),
        '. Nova не открывает такие сайты.',
      ],
      actions: [button('Вернуться назад', 'back', true), button('Проверить ещё раз', 'retry')],
    };
  }
  if (kind === 'crash') {
    return {
      icon: 'window',
      title: 'Страница перестала работать',
      body: [site(), ' неожиданно закрылась. Попробуйте загрузить её ещё раз.'],
      actions: [button('Загрузить снова', 'retry', true)],
    };
  }
  if (proxyError && tried.includes('vpn')) {
    return {
      icon: 'globe',
      title: 'Сайт не открылся через VPN',
      body: ['VPN подключён, но ', site(), ' через него не ответил. Проверьте адрес или выберите другой сервер VPN. Напрямую Nova его не открывала.'],
      actions: [button('Попробовать снова', 'retry', true), button('Вернуться назад', 'back')],
    };
  }
  if (proxyError && !tried.includes('tor')) {
    return {
      icon: 'globe',
      title: 'Прокси не отвечает',
      body: [site(), ` открывается через ${NAMES[tried[0] ?? ''] ?? 'прокси'}, а он не пропустил запрос. Проверьте, что он включён.`],
      actions: [button('Попробовать снова', 'retry', true), button('Вернуться назад', 'back')],
    };
  }
  return {
    icon: 'globe',
    title: 'Страница не открылась',
    body: [site(), ' недоступен. ', NETWORK[detail] ?? 'Проверьте подключение к интернету и адрес сайта.', attempts()],
    actions: [button('Попробовать снова', 'retry', true), button('Вернуться назад', 'back')],
  };
}

if (kind === 'tor') connecting();
else if (kind === 'vpn') joining();
else show();

function show(): void {
  const c = content();
  document.title = c.title;
  $('#root').className = 'warning';
  $('#root').append(
    icon(c.icon),
    h('h1', {}, c.title),
    h('p', {}, ...c.body),
    h('div', { class: 'actions' }, ...c.actions),
    ...(c.extra ?? []),
    slot,
    ...(detail && kind !== 'danger' ? [h('p', { class: 'code' }, detail)] : []),
  );
  void (kind === 'network' ? call<boolean>('onlyDirect') : Promise.resolve(false)).then((only) => watchPrefs((p) => offerProxy(p.proxyReady, only)));
}
