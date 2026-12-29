import { $, h, icon, type IconName } from '../shared/dom';
import { call, watchPrefs } from '../shared/page';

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

const slot = h('div', {});
const proxyError = /^ERR_(PROXY|SOCKS|TUNNEL)_/.test(detail);
/** Сайт могли закрыть в этой сети: предлагаем прокси, если дело не в нём самом. */
function offerProxy(ready: boolean): void {
  if (kind !== 'network' || /ERR_(INTERNET_DISCONNECTED|FILE_NOT_FOUND|TOO_MANY_REDIRECTS)/.test(detail)) return;
  slot.replaceChildren(
    proxyError
      ? h('button', { class: 'btn', onclick: () => void call('proxySettings') }, 'Настройки прокси')
      : ready
        ? h('button', { class: 'btn', onclick: () => void call('viaProxy') }, 'Включить прокси в этой вкладке')
        : h(
            'p',
            { class: 'note' },
            'Если сайт закрыт в вашей сети, может помочь прокси или Cloudflare WARP. ',
            h('a', { href: '#', onclick: (e: Event) => (e.preventDefault(), void call('proxySettings')) }, 'Настроить'),
          ),
  );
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
  if (proxyError) {
    return {
      icon: 'globe',
      title: 'Прокси не отвечает',
      body: [site(), ' открывается через прокси, а он не пропустил запрос. Проверьте, что прокси или WARP включён.'],
      actions: [button('Попробовать снова', 'retry', true), button('Вернуться назад', 'back')],
    };
  }
  return {
    icon: 'globe',
    title: 'Страница не открылась',
    body: [site(), ' недоступен. ', NETWORK[detail] ?? 'Проверьте подключение к интернету и адрес сайта.'],
    actions: [button('Попробовать снова', 'retry', true), button('Вернуться назад', 'back')],
  };
}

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
watchPrefs((p) => offerProxy(p.proxyReady));
