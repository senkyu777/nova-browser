import type { SiteTheme, Exit, Feature, LevelName, PermissionKind, ProxyMode, SiteFeature } from './types';

export const PROXY_LABELS: Record<ProxyMode, { title: string; hint: string }> = {
  auto: { title: 'Авто', hint: 'Включается сам и только во вкладке, где сайт не открылся напрямую. Остальные вкладки работают без прокси.' },
  always: { title: 'Всегда', hint: 'Все сайты во всех вкладках идут через свой прокси или WARP.' },
  off: { title: 'Вручную', hint: 'Сам не включается. Его можно включить для отдельной вкладки.' },
};

/** short: в адресной строке, by: «открыт через …». */
export const EXIT_LABELS: Record<Exit, { title: string; short: string; by: string }> = {
  custom: { title: 'Свой прокси', short: 'Прокси', by: 'ваш прокси' },
  vpn: { title: 'VPN (WireGuard)', short: 'VPN', by: 'VPN' },
  warp: { title: 'Cloudflare WARP', short: 'WARP', by: 'WARP' },
  tor: { title: 'Tor', short: 'Tor', by: 'Tor' },
};

const REGIONS = new Intl.DisplayNames(['ru'], { type: 'region', fallback: 'none' });
export const countryName = (code: string): string => (/^[A-Z]{2}$/.test(code) && REGIONS.of(code)) || code;

export const WARP_WARNING =
  'WARP не меняет страну: он выдаёт адрес той же страны, откуда вы подключились. Ограничения по стране, например в TikTok, он не снимает.';

export const TOR_WARNING =
  'Tor открывает заблокированные сайты через компьютеры добровольцев, поэтому страницы грузятся медленно, а некоторые сайты не пускают его посетителей. ' +
  'Nova с Tor не так анонимна, как Tor Browser: сайты по-прежнему могут узнать ваш браузер. В некоторых странах Tor запрещён.';

export const FEATURE_LABELS: Record<Feature, { title: string; hint: string; risk: string }> = {
  trackers: {
    title: 'Блокировка трекеров',
    hint: 'Не загружает известные счётчики и скрипты слежки. На вид сайты не меняются.',
    risk: 'Известные трекеры смогут следить за вами на разных сайтах.',
  },
  adblock: {
    title: 'AdBlock',
    hint: 'Убирает рекламу на страницах и в видео, а вместе с ней и трекеры.',
    risk: 'Сайты смогут показывать рекламу.',
  },
  fingerprint: {
    title: 'Защита от отпечатка',
    hint: 'Немного меняет рисунки и звук, по которым сайты узнают компьютер без cookie. Редкие сайты могут просить лишние проверки.',
    risk: 'Сайты смогут узнавать ваш компьютер по его особенностям даже без cookie.',
  },
  safeBrowsing: {
    title: 'Предупреждения об опасных сайтах',
    hint: 'Останавливает переход на поддельные и вредоносные сайты из бесплатных списков, а с ключом Google ещё и по его базе.',
    risk: 'Nova не предупредит о фишинге и вредоносных сайтах.',
  },
  https: {
    title: 'Переход на HTTPS',
    hint: 'Открывает защищённую версию сайта, если она есть.',
    risk: 'Данные на сайтах без HTTPS можно перехватить или подменить.',
  },
  httpsOnly: {
    title: 'Спрашивать перед открытием без HTTPS',
    hint: 'Если защищённой версии нет, Nova сначала предупредит вас.',
    risk: 'Сайты без HTTPS будут открываться без вопроса.',
  },
  cookies: {
    title: 'Блокировка сторонних cookie',
    hint: 'Cookie работают только для сайта, который вы открыли.',
    risk: 'Рекламные сети смогут узнавать вас на разных сайтах.',
  },
  popups: {
    title: 'Блокировка всплывающих окон',
    hint: 'Сайт не может открывать вкладки без вашего нажатия.',
    risk: 'Сайты смогут открывать новые вкладки сами.',
  },
  permissions: {
    title: 'Запрос доступа к устройствам',
    hint: 'Камера, микрофон и геолокация доступны только с вашего согласия.',
    risk: 'Любой сайт получит камеру, микрофон и геолокацию без вопроса.',
  },
};

export const SITE_FEATURE_LABELS: Record<SiteFeature, string> = {
  trackers: 'Трекеры',
  adblock: 'Реклама',
  fingerprint: 'Отпечаток браузера',
  cookies: 'Сторонние cookie',
  popups: 'Всплывающие окна',
  https: 'Переход на HTTPS',
  safeBrowsing: 'Опасные сайты',
};

export const SITE_THEME_LABELS: Record<SiteTheme, { title: string; hint: string }> = {
  browser: { title: 'Как в браузере', hint: 'Тёмная тема Nova включает тёмные сайты, светлая светлые.' },
  light: { title: 'Всегда светлая', hint: 'Сайты светлые при любой теме Nova.' },
  dark: { title: 'Всегда тёмная', hint: 'Сайты тёмные, если у них есть такая тема.' },
};

export const LEVEL_LABELS: Record<LevelName, { title: string; hint: string }> = {
  normal: { title: 'Обычная', hint: 'Останавливает опасные сайты, всплывающие окна и известные трекеры. Вход на сайты работает как обычно.' },
  strict: { title: 'Строгая', hint: 'Ещё убирает рекламу и сторонние cookie, мешает узнать вас по отпечатку. Некоторым сайтам это мешает.' },
  minimal: { title: 'Минимальная', hint: 'Только опасные сайты, HTTPS и запрос доступа. Реклама видна.' },
};

export const PERMISSION_LABELS: Record<PermissionKind, string> = {
  camera: 'Камера',
  microphone: 'Микрофон',
  geolocation: 'Геолокация',
  notifications: 'Уведомления',
  clipboard: 'Чтение буфера обмена',
  localNetwork: 'Устройства в локальной сети',
  external: 'Открытие другого приложения',
};
