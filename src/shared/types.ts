// Типы, общие для основного процесса и интерфейса.
import type { Background } from './background';
import type { Glass } from './glass';
import type { StyleName } from './styles';
import type { HomeTitle } from './title';
import type { EqSettings, TabEq } from './eq';
import type { VisualizerSettings } from './visualizer';
import type { Theme } from './theme';

/** Функции защиты, у каждой свой переключатель в настройках. */
export type Feature =
  | 'trackers'
  | 'adblock'
  | 'fingerprint'
  | 'safeBrowsing'
  | 'https'
  | 'httpsOnly'
  | 'cookies'
  | 'popups'
  | 'permissions';

export type Protection = Record<Feature, boolean>;
export type LevelName = 'strict' | 'normal' | 'minimal';

/** Функции, которые можно отключить для отдельного сайта. */
export type SiteFeature = 'trackers' | 'adblock' | 'cookies' | 'fingerprint' | 'popups' | 'https' | 'safeBrowsing';

export type PermissionKind =
  | 'camera'
  | 'microphone'
  | 'geolocation'
  | 'notifications'
  | 'clipboard'
  | 'localNetwork'
  | 'external';

/** browser: такую же, как у браузера. */
export type SiteTheme = 'browser' | 'light' | 'dark';
export const SITE_THEMES: SiteTheme[] = ['browser', 'light', 'dark'];

export type PermissionDecision = 'allow' | 'block';

export interface Settings {
  protection: Protection;
  /** Сайт -> список отключённых для него функций. */
  exceptions: Record<string, SiteFeature[]>;
  /** Источник (https://site) -> сохранённые решения. */
  permissions: Record<string, Partial<Record<PermissionKind, PermissionDecision>>>;
  searchEngine: string;
  /** Поисковые системы, которые добавил пользователь. */
  customEngines: SearchEngine[];
  /** Адрес сервера SearXNG для Nova Search. */
  novaSearch: string;
  /** Чем искать, если сервер SearXNG не отвечает. */
  spareEngine: string;
  /** Спрашивать у сервера SearXNG подсказки во время набора. */
  searchHints: boolean;
  /** Спрашивать подсказки запросов у Google. По умолчанию выключено: ему уходит набранный текст. */
  googleHints: boolean;
  /** Показывать на главной песню, которая сейчас играет. */
  homeMusic: boolean;
  /** Искать её слова в LRCLIB. По умолчанию выключено: ему уходят название и исполнитель. */
  lyrics: boolean;
  saveSearches: boolean;
  /** id готовой или своей темы. */
  theme: string;
  customThemes: Theme[];
  style: StyleName;
  /** Прозрачность и размытие стиля Glass. */
  glass: Glass;
  /** Фон главной страницы. */
  background: Background;
  /** Надпись на главной странице и её шрифт. */
  title: HomeTitle;
  /** Какую тему просить у сайтов. */
  siteTheme: SiteTheme;
  /** Затемнять сайты, у которых нет тёмной темы. */
  darkenSites: boolean;
  /** Сайты, которые затемнять не нужно. */
  darkenExcept: string[];
  proxy: ProxySettings;
  /** Пустая строка означает главную страницу Nova. */
  homeUrl: string;
  animations: boolean;
  splash: boolean;
  /** На какой язык переводить страницы. */
  translateTo: string;
  /** Боковые кнопки мыши листают историю вкладки. */
  sideButtons: boolean;
  /** Показывать анимации Nova, даже если в Windows они выключены. */
  ownMotion: boolean;
  /** Прозрачное стекло, даже если в Windows прозрачность выключена. */
  ownGlass: boolean;
  /** Открывать при запуске вкладки прошлого раза. */
  restoreTabs: boolean;
  /** Показывать на главной плитки частых сайтов. */
  tiles: boolean;
  askDownloadPath: boolean;
  /** Через сколько минут усыплять вкладку, 0: никогда. */
  sleepAfter: number;
  /** Сайты, вкладки с которыми сами не засыпают. */
  sleepExcept: string[];
  savePasswords: boolean;
  fillPasswords: boolean;
  equalizer: EqSettings;
  visualizer: VisualizerSettings;
  /** Общая громкость браузера, 0–100. */
  volume: number;
  /** Сайт без поддоменов -> громкость, которую для него запомнили. */
  siteVolumes: Record<string, SiteSound>;
  twitch: TwitchSettings;
  /** Включённые списки опасных сайтов. */
  dangerLists: DangerList['id'][];
  /** Прежний уровень защиты, пока человек не решил, что делать с новыми уровнями. */
  oldLevel: LevelName | 'custom' | '';
  /** Сообщение о новых уровнях уже показано. */
  levelsTold: boolean;
}

/** Через что Nova узнаёт у Twitch список качеств. address: отдельный прокси только для этого. */
export const TWITCH_WAYS = ['address', 'custom', 'vpn', 'tor'] as const;
export interface TwitchSettings {
  on: boolean;
  via: (typeof TWITCH_WAYS)[number];
  /** socks5://1.2.3.4:1080. Пусто: не задан. */
  address: string;
}

export interface SiteSound {
  /** 0–100. */
  volume: number;
  muted: boolean;
}

export const SYNC_KINDS = ['bookmark', 'history', 'setting', 'theme', 'password', 'extension'] as const;
export type SyncKind = (typeof SYNC_KINDS)[number];

export interface AccountView {
  /** Адрес сервера, пустой, если он не подключён. */
  project: string;
  /** Сервер Nova: есть профиль, устройства и кабинет на сайте. */
  nova: boolean;
  /** Адрес кабинета на сайте. */
  site: string;
  nick: string;
  avatar: string;
  /** Когда сервер удалит аккаунт, 0: не собирается. */
  deleteAt: number;
  /** false: вход только через Google или Apple. */
  hasPassword: boolean;
  /** Удаление ждёт код из письма. */
  removing: boolean;
  /** Сервер долго не отвечает: бесплатный хостинг его усыпляет. */
  waking: boolean;
  /** Включённые на сервере способы входа, null: ещё не известно. */
  providers: ('google' | 'apple' | 'azure')[] | null;
  /** Проект задан при сборке Nova, настраивать его не нужно. */
  builtIn: boolean;
  /**
   * mail: ждём нажатия на ссылку в письме. browser: ждём входа в системном браузере.
   * code: нужен код из письма.
   * lock: вход выполнен, нужен пароль шифрования. reset: нужен новый пароль.
   */
  stage: '' | 'mail' | 'browser' | 'code' | 'lock' | 'reset';
  /** lock: данных в облаке ещё нет, пароль шифрования нужно придумать. */
  fresh: boolean;
  /** reset: ключ данных есть на этом компьютере, ключ восстановления не нужен. */
  known: boolean;
  /** Вход через Google или Microsoft: пароль нужен только для шифрования. */
  external: boolean;
  /** Новый ключ восстановления, пока человек его не сохранил. */
  recovery: string;
  /** Чем закончился вход в системном браузере. */
  message: { ok: boolean; text: string } | null;
  email: string;
  signedIn: boolean;
  /** Сеанс закончился, нужно войти снова. */
  expired: boolean;
  busy: boolean;
  error: string;
  lastSync: number;
  kinds: SyncKind[];
  /** Сколько записей пришло из облака после входа. */
  taken: Partial<Record<SyncKind, number>>;
}

/** Аккаунт на панели браузера. */
export interface AccountBadge {
  signedIn: boolean;
  nick: string;
  /** Номер фото, меняется вместе с ним. 0: фото нет. */
  photo: number;
  status: 'ok' | 'busy' | 'waking' | 'offline' | 'error' | 'expired';
  lastSync: number;
  nova: boolean;
  deleteAt: number;
}

/** Где открыт аккаунт. */
export interface AccountDevice {
  id: string;
  current: boolean;
  device: string;
  country: string;
  seen: number;
}

/** Сохранённый вход без самого пароля. */
export interface LoginInfo {
  id: string;
  origin: string;
  host: string;
  username: string;
  time: number;
}

/** Раздел «Пароли». Пока доступ закрыт, в нём только количество: ни сайтов, ни логинов. */
export interface PasswordsView {
  count: number;
  /** Логины здесь замаскированы. */
  list: LoginInfo[];
  never: string[];
  neverCount: number;
  lost: boolean;
  /** До какого времени открыт доступ. 0: закрыт. */
  until: number;
  /** Письмо с кодом отправлено. */
  asked: boolean;
}

export interface LoginOffer {
  host: string;
  username: string;
  /** Для этого логина уже есть другой пароль. */
  update: boolean;
}

export interface ExtensionInfo {
  id: string;
  name: string;
  version: string;
  description: string;
  icon: string;
  source: 'store' | 'folder';
  path: string;
  enabled: boolean;
  /** Показывать ли значок в панели. */
  pinned: boolean;
  /** Что расширение может делать, простыми словами. */
  warnings: string[];
  /** Чего Nova для него не умеет. */
  limits: string[];
  /** Почему расширение не сделает главного. Пусто: таких пробелов нет. */
  useless: string;
  options: boolean;
  error: string;
  /** Обновление, которое просит новые разрешения. */
  pending: { version: string; warnings: string[] } | null;
}

/** Значок расширения для открытой вкладки. */
export interface ActionInfo {
  id: string;
  name: string;
  title: string;
  badge: string;
  color: string;
  icon: string;
  pinned: boolean;
}

/** Вопрос поверх страницы: установка расширения и подобное. */
export interface AskInfo {
  id: string;
  title: string;
  icon: string;
  text: string;
  list: string[];
  note: string;
  /** Пусто: согласия не нужно, это сообщение. */
  yes: string;
  /** По умолчанию «Отмена». */
  no?: string;
}

/** Прежний браузер на этом компьютере. */
export interface ImportSource {
  id: 'chrome' | 'edge';
  name: string;
  profiles: { id: string; name: string }[];
}

/** Расширение прежнего браузера. */
export interface OldExtension {
  id: string;
  name: string;
  icon: string;
  /** Есть ли у него страница в Chrome Web Store. */
  store: boolean;
  /** Manifest V2. */
  old: boolean;
}

export interface PasswordFile {
  ok: boolean;
  text: string;
  /** Имя файла, который стоит удалить. */
  file: string;
}

export interface SearchEngine {
  id: string;
  name: string;
  /** Адрес, в котором %s заменяется запросом. */
  url: string;
}

export type SearchKind = 'all' | 'images' | 'videos' | 'news';

/** Одна находка Nova Search. Картинки идут через саму Nova. */
export interface FoundItem {
  url: string;
  host: string;
  title: string;
  text: string;
  image: string;
  time: number;
  length: string;
  author: string;
  engines: string[];
}

export interface SearchReply {
  /** Почему сервер не ответил, пусто: всё хорошо. */
  problem: string;
  /** Название запасного поисковика. */
  spare: string;
  items: FoundItem[];
  /** Сколько всего страниц нашли поисковики, 0: не сообщили. */
  total: number;
  answers: { text: string; url: string }[];
  /** «Возможно, вы имели в виду». */
  corrections: string[];
  suggestions: string[];
  card: { title: string; text: string; image: string; links: { title: string; url: string }[] } | null;
  /** Поисковики, которые не ответили серверу. */
  silent: string[];
}

export interface SearchRecord {
  query: string;
  time: number;
}

/** Авто: только сайты, которые не открываются напрямую. */
export type ProxyMode = 'auto' | 'always' | 'off';
export const PROXY_MODES: ProxyMode[] = ['auto', 'always', 'off'];

export interface ProxyServer {
  kind: 'warp' | 'custom';
  type: 'http' | 'socks5';
  host: string;
  port: number;
  /** Логин. Пароль хранится отдельно в зашифрованном виде. */
  user: string;
  /** Какой страны сервер по словам человека, двумя буквами. Пусто: не указана. */
  country: string;
}

/** Откуда сайты видят вкладку. */
export interface ExitPlace {
  country: string;
  ip: string;
  /** Задержка запроса через этот выход, мс. 0: не измерена. */
  ms: number;
}

/** Запросы страницы, которые оборвала сеть. hosts: какие серверы чаще всего. */
export interface BrokenLoads {
  count: number;
  hosts: string[];
}

/** Чем вкладка может обойти блокировку, в порядке, в котором Nova это пробует. */
export const EXITS = ['custom', 'vpn', 'warp', 'tor'] as const;
export type Exit = (typeof EXITS)[number];

export interface ProxySite {
  time: number;
  /** Через что сайт открылся. Пусто: первое, что настроено. */
  exit: Exit | '';
  /** Добавлен человеком: сам из списка не исчезает. */
  manual: boolean;
}

export interface ProxySettings {
  mode: ProxyMode;
  servers: { custom: ProxyServer | null; warp: ProxyServer | null };
  /** Сайты, которые сразу открываются через прокси. */
  sites: Record<string, ProxySite>;
  /** Сайты, которые всегда открываются напрямую. */
  never: string[];
  /** Готовый список таких сайтов уже добавлен. */
  directSet: boolean;
  /** Встроенный обход без серверов: сайт и когда обход для него помог. */
  bypass: { on: boolean; sites: Record<string, number> };
  tor: {
    on: boolean;
    /** Человек прочитал предупреждение о Tor и согласился. */
    accepted: boolean;
    /** Nova заметила, что обычный вход в Tor закрыт, и сразу идёт через мосты. */
    bridges: boolean;
    /** Какими мостами пользоваться. */
    bridge: TorBridge;
    /** Строки своих мостов. */
    own: string[];
    /** Мост, который победил в последней проверке. */
    best: string;
    /** Страна выхода двумя буквами. Пусто: выбирает Tor. */
    country: string;
    /** Подключаться вместе с запуском браузера. */
    early: boolean;
  };
  vpn: { list: VpnServer[]; /** id выбранного сервера. */ active: string };
}

/** Файл WireGuard, который добавил человек. Сами ключи хранятся отдельно, в зашифрованном виде. */
export interface VpnServer {
  id: string;
  name: string;
  /** Страна по названию файла, двумя буквами. Пусто: по названию не понять. */
  country: string;
}

/** lost: программа работает, но сервер перестал отвечать. */
export type VpnStatus = 'off' | 'starting' | 'ready' | 'lost' | 'failed';

/** VPN глазами панели, настроек и страницы ожидания. */
export interface VpnView {
  installed: boolean;
  status: VpnStatus;
  /** Почему не получилось, простыми словами. */
  problem: string;
  list: VpnServer[];
  active: string;
}

/** Прокси глазами открытой вкладки. */
export interface ProxyState {
  mode: ProxyMode;
  /** Что настроено и включено. */
  exits: Exit[];
  /** Через что идёт эта вкладка, пусто: напрямую. */
  exit: Exit | '';
  /** Процент подключения к Tor, если вкладка его ждёт, иначе -1. */
  waiting: number;
  site: string;
  /** Решение человека для этой вкладки. auto: выбирает Nova. */
  route: ProxyRoute;
  /** Этот сайт всегда открывается через прокси. */
  listed: boolean;
  /** Этот сайт никогда не открывается через прокси. */
  never: boolean;
  /** Настоящая страна выхода. null: ещё не известна. */
  place: ExitPlace | null;
  looking: boolean;
  /** Страна, которую человек указал для своего прокси. */
  wanted: string;
  broken: BrokenLoads;
  /** on: человек включил VPN в этой вкладке или она уже идёт через него. */
  vpn: VpnView & { on: boolean };
}

/** auto: только если обычный вход закрыт. off: никогда. */
export const TOR_BRIDGES = ['auto', 'off', 'obfs4', 'snowflake', 'meek', 'best', 'own'] as const;
export type TorBridge = (typeof TOR_BRIDGES)[number];

export interface BridgeResult {
  name: string;
  ok: boolean;
  /** Задержка, мс. */
  ms: number;
  /** Байт в секунду. */
  speed: number;
  best: boolean;
}

export interface BridgeCheck {
  running: boolean;
  total: number;
  rows: BridgeResult[];
}

/** Tor глазами страницы ожидания и настроек. */
/** Перевод открытой страницы. off: можно перевести. */
export interface TranslateView {
  from: string;
  to: string;
  status: 'off' | 'loading' | 'on' | 'failed';
  /** Сколько скачано, если язык нужен впервые. */
  percent: number;
}

export interface TorView {
  installed: boolean;
  status: 'off' | 'starting' | 'ready' | 'failed';
  percent: number;
  /** Подключение идёт через мосты. */
  bridged: boolean;
  /** Задержка выбранной цепочки, мс. 0: не измерена. */
  ping: number;
  accepted: boolean;
  place: ExitPlace | null;
  looking: boolean;
  check: BridgeCheck;
  /** Чем закончилась проверка мостов. */
  verdict: string;
}

/** on: первое, что сработает. Имя выхода: только он. */
export type ProxyRoute = 'auto' | 'on' | 'off' | Exit;

/** Бесплатный список опасных сайтов, который лежит на компьютере. */
export interface DangerList {
  id: 'phishing' | 'malware';
  on: boolean;
  /** Сколько в нём сайтов, 0: ещё не скачан. */
  count: number;
  updatedAt: number;
  failed: boolean;
}

export interface SafeBrowsingStatus {
  hasKey: boolean;
  /** Заполнено, если последняя проверка не удалась. */
  error: string | null;
}

/** Модуль Widevine для защищённой музыки и видео. */
export interface DrmView {
  status: 'loading' | 'ready' | 'failed';
  version: string;
  /** Есть ли рабочая подпись castLabs. Без неё Spotify отказывает. */
  signed: boolean;
}

export interface UpdateView {
  /** off: сборка без адреса обновлений. */
  status: 'off' | 'idle' | 'checking' | 'latest' | 'available' | 'downloading' | 'ready';
  /** Новая версия, если она есть. */
  version: string;
  progress: number;
  error: string;
  checkedAt: number;
}

/** Что нужно знакомству при первом запуске, кроме самих настроек. */
export interface WelcomeView {
  step: string;
  /** Настройки уже выбраны: советы их не меняют. */
  own: boolean;
  /** Открыто из настроек. */
  again: boolean;
  /** Память в ГБ, потоки процессора и питание. Никуда не отправляются. */
  memory: number;
  threads: number;
  battery: boolean;
}

export interface DefaultBrowserView {
  /** Установленную Nova можно сделать основной. */
  can: boolean;
  mine: boolean;
}

export interface SettingsView {
  defaultBrowser: DefaultBrowserView;
  settings: Settings;
  level: LevelName | 'custom';
  engines: SearchEngine[];
  searches: SearchRecord[];
  /** Сколько плиток убрано с главной страницы. */
  hiddenSites: number;
  safeBrowsing: SafeBrowsingStatus;
  dangerLists: DangerList[];
  account: AccountView;
  passwords: PasswordsView;
  extensions: ExtensionInfo[];
  /** Стоят на других компьютерах, но не здесь. */
  otherExtensions: { id: string; name: string }[];
  adblock: { ready: boolean; error: string | null; updatedAt: number | null; updating: boolean; total: number; lists: string[] };
  version: { app: string; chromium: string; electron: string };
  update: UpdateView;
  drm: DrmView;
  tor: TorView;
  vpn: VpnView;
}

export interface HistoryEntry {
  id: number;
  url: string;
  title: string;
  time: number;
}

export interface Bookmark {
  id: number;
  url: string;
  title: string;
  favicon: string | null;
  time: number;
}

export type DownloadState = 'progress' | 'paused' | 'done' | 'cancelled' | 'failed' | 'blocked';

export interface DownloadInfo {
  id: number;
  url: string;
  name: string;
  path: string;
  received: number;
  total: number;
  state: DownloadState;
  time: number;
  /** Через что качали. Нет у старых записей: повторить такую загрузку нельзя, адрес мог бы выйти наружу. */
  via?: Exit | '';
  /** Стоит не по просьбе человека: пропала связь. */
  cut?: boolean;
}

export interface TabInfo {
  id: number;
  title: string;
  favicon: string | null;
  /** Первая буква сайта, если значка нет. Пусто на страницах самой Nova. */
  letter: string;
  loading: boolean;
  audible: boolean;
  muted: boolean;
  /** Громкость вкладки, 0–100. */
  volume: number;
  /** Сайт, для которого можно запомнить громкость. Пусто на страницах самой Nova. */
  site: string;
  /** Громкость этого сайта сохранена. */
  remembered: boolean;
  /** Эквалайзер вкладки, null: выключен. */
  eq: TabEq | null;
  /** id группы, 0: вне групп. */
  group: number;
  asleep: boolean;
  pinned: boolean;
  /** Через что идёт страница, пусто: напрямую. */
  exit: Exit | '';
  /** Страна выхода двумя буквами, пусто: не известна. */
  country: string;
}

/** Оттенки групп вкладок. Насыщенность и яркость общие, подпись берёт цвет темы. */
export const GROUP_HUES = [255, 150, 60, 25, 350, 305, 200, 105];

export interface TabGroup {
  id: number;
  name: string;
  /** Номер в GROUP_HUES. */
  color: number;
  collapsed: boolean;
}

export const SLEEP_MINUTES = [0, 5, 10, 15, 30, 60, 120, 180];

export const SIDE_SECTIONS = ['tabs', 'bookmarks', 'history', 'downloads'] as const;
export type SideSection = (typeof SIDE_SECTIONS)[number];

/** Строка меню вкладки. line: черта перед ней. */
export interface TabMenuItem {
  key: string;
  text: string;
  icon: string;
  off?: boolean;
  line?: boolean;
}

/** Строка боковой панели, одинаковая для всех разделов. */
export interface SideItem {
  id: number;
  title: string;
  hint: string;
  icon: string | null;
  letter: string;
  url: string;
  active?: boolean;
  asleep?: boolean;
  group?: TabGroup | null;
}

export interface PermissionPrompt {
  id: number;
  site: string;
  kinds: PermissionKind[];
  /** Для внешних приложений: какой адрес будет открыт. */
  detail: string | null;
}

/** Сайт просит логин и пароль через окно браузера. */
export interface SiteLoginPrompt {
  id: number;
  site: string;
  secure: boolean;
  /** Прошлый пароль не подошёл. */
  again: boolean;
}

/** Состояние, по которому рисуется верхняя панель. */
export interface UiState {
  /** null: сервер для аккаунтов не задан. */
  account: AccountBadge | null;
  tabs: TabInfo[];
  activeId: number;
  groups: TabGroup[];
  /** Вкладки, открытые рядом на одном экране. */
  split: { left: number; right: number } | null;
  /** Режим фокуса: видна только страница. */
  focus: boolean;
  side: boolean;
  /** Открыт режим чтения / на странице есть статья. */
  reader: boolean;
  readable: boolean;
  translate: TranslateView | null;
  /** Короткое сообщение под панелью. */
  notice: { text: string; folder: boolean } | null;
  /** Сайт из списка «Всегда напрямую» открыт через прокси или VPN. */
  detour: { site: string; exit: Exit } | null;
  /** Во вкладке с Tor играет видео, а VPN настроен: предлагаем перейти на него. */
  vpnOffer: boolean;
  /** Адрес для показа, пустой на главной странице. */
  url: string;
  host: string;
  kind: 'web' | 'internal' | 'error';
  secure: boolean;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  canRestore: boolean;
  bookmarked: boolean;
  blocked: number;
  zoom: number;
  protection: Protection;
  level: LevelName | 'custom';
  siteExceptions: SiteFeature[];
  safeBrowsingReady: boolean;
  prompt: PermissionPrompt | null;
  siteLogin: SiteLoginPrompt | null;
  popup: { site: string; url: string } | null;
  find: { active: number; total: number } | null;
  /** fresh: сколько файлов скачалось, пока список не открывали. */
  downloads: { active: number; progress: number; fresh: number };
  animations: boolean;
  eq: Pick<EqSettings, 'last' | 'mine'>;
  visualizer: VisualizerSettings;
  look: string;
  proxy: ProxyState;
  /** Сохранённые входы для открытого сайта. */
  logins: LoginInfo[];
  /** Предложение сохранить только что введённый пароль. */
  login: LoginOffer | null;
  extensions: ActionInfo[];
  ask: AskInfo | null;
  /** Затемнение открытого сайта: null, если оно сейчас не работает. */
  darken: { site: string; on: boolean } | null;
  /** Номер новой версии Nova, пустой, если её нет. */
  update: string;
}

export interface Suggestion {
  type: 'search' | 'recent' | 'url' | 'history' | 'bookmark';
  title: string;
  /** Строка, которую нужно открыть. */
  value: string;
  /** Набранное, дописанное до адреса: «s» и «spotify.com». */
  fill?: string;
  /** Значок сайта. */
  icon?: string;
}

/** Плитка на главной странице. */
export interface TopSite {
  /** Имя сайта без www, по нему плитку можно убрать. */
  name: string;
  url: string;
  icon: string | null;
}

/** Настройки, нужные внутренним страницам для оформления. */
export interface PagePrefs {
  animations: boolean;
  look: string;
  engine: string;
  proxyReady: boolean;
  background: Background;
  /** Надпись на главной странице и её шрифт. */
  title: HomeTitle;
  tiles: boolean;
  homeMusic: boolean;
  /** Сверху ещё идёт заставка: главная страница появится вслед за ней. */
  splash: boolean;
  /** Включён стиль Glass: под содержимым внутренних страниц виден фон. */
  glass: boolean;
}

export const FEATURES: Feature[] = [
  'safeBrowsing',
  'trackers',
  'adblock',
  'popups',
  'cookies',
  'fingerprint',
  'https',
  'httpsOnly',
  'permissions',
];

export const SITE_FEATURES: SiteFeature[] = ['trackers', 'adblock', 'cookies', 'fingerprint', 'popups', 'https', 'safeBrowsing'];
/** Что выключает общий выключатель сайта. Предупреждения о подделках остаются: их снимают отдельно. */
export const SITE_ALL: SiteFeature[] = SITE_FEATURES.filter((f) => f !== 'safeBrowsing');

export const LEVELS: Record<LevelName, Protection> = {
  strict: {
    trackers: true,
    adblock: true,
    fingerprint: true,
    safeBrowsing: true,
    https: true,
    httpsOnly: true,
    cookies: true,
    popups: true,
    permissions: true,
  },
  normal: {
    trackers: true,
    // Реклама в обычном уровне включается своим переключателем.
    adblock: false,
    fingerprint: false,
    safeBrowsing: true,
    https: true,
    httpsOnly: false,
    cookies: false,
    popups: true,
    permissions: true,
  },
  minimal: {
    trackers: false,
    adblock: false,
    fingerprint: false,
    safeBrowsing: true,
    https: true,
    httpsOnly: false,
    cookies: false,
    popups: false,
    permissions: true,
  },
};

export function levelOf(p: Protection): LevelName | 'custom' {
  for (const name of ['strict', 'normal', 'minimal'] as const) {
    if (FEATURES.every((f) => LEVELS[name][f] === p[f] || (name === 'normal' && f === 'adblock'))) return name;
  }
  return 'custom';
}
