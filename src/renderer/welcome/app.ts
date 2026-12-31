import { LEVEL_LABELS } from '../../shared/labels';
import { SPEED_NAMES, LOAD, adviseSpeed, speedOf, speedPatch, starsMove, type SpeedName } from '../../shared/speed';
import { GLASS } from '../../shared/glass';
import { STYLES, type StyleName } from '../../shared/styles';
import { THEMES } from '../../shared/theme';
import type { ImportSource, Settings, SettingsView, WelcomeView } from '../../shared/types';
import { $, h, icon, star, toggle } from '../shared/dom';
import { still } from '../shared/motion';
import { call, onChange, watchPrefs } from '../shared/page';
import { account, openForm, recoveryKey } from '../settings/account';
import { importParts, importSources, importedAnything } from '../settings/import';
import { smoothly } from '../settings/smooth';
import { choice, group, keepTyping, note, row, type Page } from '../settings/ui';
import { FEATURE_ART, guardArt, miniWindow, sleepOptions, sleepText, stars, syncArt } from './art';

type C = Node | string | null;
type StepId = 'account' | 'import' | 'look' | 'speed' | 'guard' | 'tour' | 'end';

const TITLES: Record<StepId, string> = { account: 'Аккаунт', import: 'Перенос', look: 'Вид', speed: 'Скорость', guard: 'Защита', tour: 'Что умеет', end: 'Готово' };

let view: SettingsView;
let info: WelcomeView;
let steps: StepId[] = [];
let at: StepId = 'account';
/** Советы больше не применяются сами: настройки выбраны человеком или пришли из облака. */
let own = false;
/** Шаг открыт из итогового списка: после него возвращаемся туда же. */
let fromEnd = false;
/** Открыта форма входа или регистрации. */
let form = false;
let byHand = false;
let more = false;
/** Шаги, где человек уже что-то выбрал. */
const chosen = new Set<StepId>();
const app = $('#app');

const page: Page = {
  get view() {
    return view;
  },
  render: () => draw(),
  refresh: () => refresh(),
};

const push = (text: string, cls: string, run: () => void): HTMLButtonElement => h('button', { class: cls, type: 'button', onclick: run }, text);
const change = (patch: Partial<Settings>): void => {
  chosen.add(at);
  void call('update', patch);
};

/** Вид до совета: «Пропустить шаг» и «Пропустить всё» возвращают его. */
let plain: Partial<Settings> | null = null;

/** Совет по внешнему виду виден сразу на всём мастере, поэтому применяется при входе на шаг. */
function adviseLook(): void {
  if (at !== 'look' || own || chosen.has('look') || plain) return;
  const { style, theme } = view.settings;
  plain = { style, theme };
  void call('update', { style: 'glass', theme: 'dark' } satisfies Partial<Settings>);
}
async function dropLook(): Promise<void> {
  if (plain && !chosen.has('look')) await call('update', plain);
  plain = null;
}

function go(to: StepId): void {
  at = to;
  form = byHand = false;
  void call('step', at, own);
  adviseLook();
  draw();
  document.body.scrollTop = 0;
  // Экранный диктор и клавиатура начинают с заголовка нового шага.
  app.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true });
}
const next = (): void => {
  if (fromEnd && at !== 'end') {
    fromEnd = false;
    return go('end');
  }
  go(steps[Math.min(steps.indexOf(at) + 1, steps.length - 1)]!);
};
const finish = (): void => void dropLook().then(() => call('finish'));

const head = (title: string, ...lead: C[]): HTMLElement => h('header', { class: 'top-text' }, h('h1', { tabindex: '-1' }, title), lead.length ? h('p', { class: 'lead' }, ...lead) : null);
const best = (): HTMLElement => h('em', { class: 'best' }, 'Рекомендуем');

// ---------- Аккаунт ----------

const cameFromCloud = (): boolean => view.account.signedIn && (view.account.taken.setting ?? 0) > 0;
const waitsMail = (): boolean => ['mail', 'browser'].includes(view.account.stage);

function accountStep(): C[] {
  const { account: a, settings: s } = view;
  if (a.recovery) return [h('div', { class: 'forms' }, recoveryKey(page))];
  if (a.signedIn && !a.expired) {
    if (cameFromCloud()) {
      const { taken } = a;
      const line = (mark: 'star' | 'key' | 'image' | 'puzzle', name: string, text: string | number | undefined): HTMLElement | null =>
        text ? h('li', {}, icon(mark), h('span', {}, name), h('b', {}, String(text))) : null;
      const theme = THEMES.find((t) => t.id === s.theme)?.name ?? 'своя';
      return [
        h(
          'div',
          { class: 'split' },
          h(
            'div',
            {},
            head('Ваши настройки уже здесь', 'Nova взяла их из вашего аккаунта. Можно сразу начинать.'),
            h('div', { class: 'acts' }, push('Начать', 'big primary', finish), push('Всё же посмотреть шаги', 'big', next)),
            h('p', { class: 'fine' }, 'Шаги покажут ваши настройки. Сами собой они не изменятся.'),
          ),
          h(
            'ul',
            { class: 'came' },
            line('image', 'Вид', `${theme}, ${STYLES[s.style].title}`),
            line('star', 'Закладки', taken.bookmark),
            line('key', 'Пароли', taken.password),
            line('puzzle', 'Расширения', taken.extension && `${taken.extension}, поставить можно в настройках`),
          ),
        ),
      ];
    }
    const text = a.busy || !a.lastSync ? 'Проверяю, есть ли в облаке ваши данные. Ждать не нужно, можно идти дальше.' : a.error ? `Сейчас облако недоступно: ${a.error}. Nova попробует позже сама.` : 'Всё, что вы сохраните, появится и на других ваших компьютерах.';
    return [h('div', { class: 'split' }, head('Вы вошли', `${a.email}. ${text}`), syncArt())];
  }
  if (form || a.stage) {
    return [h('div', { class: 'forms' }, ...account(page), waitsMail() ? h('p', { class: 'fine mid' }, 'Ждать не нужно: идите дальше, а когда подтвердите почту, Nova войдёт сама и скажет об этом наверху.') : null)];
  }
  const open = (creating: boolean): void => {
    openForm(creating);
    form = true;
    draw();
  };
  const google = a.providers?.includes('google');
  return [
    h(
      'div',
      { class: 'split' },
      h(
        'div',
        {},
        head('Ваше на\u00a0каждом компьютере', 'С аккаунтом Nova закладки, пароли, темы и настройки появятся и на другом вашем компьютере. Всё шифруется здесь, до отправки.'),
        h(
          'div',
          { class: 'acts' },
          push('Создать аккаунт', 'big primary', () => open(true)),
          push('Войти', 'big', () => open(false)),
          google ? push('Войти через Google', 'big', () => (open(false), void call('accountExternal', 'google').then(refresh))) : null,
        ),
        h('p', { class: 'fine' }, 'Аккаунт необязателен: без него Nova работает полностью. Войти можно и позже, в настройках.'),
        a.waking ? note('Сервер просыпается. Он бесплатный и засыпает без посетителей, первый ответ может идти до минуты.') : null,
      ),
      syncArt(),
    ),
  ];
}

/** Новость об аккаунте, пока человек на другом шаге. */
function accountNews(): HTMLElement | null {
  const { account: a } = view;
  if (at === 'account') return null;
  const news = (text: string, action: string): HTMLElement => h('div', { class: 'news-line', role: 'status' }, h('span', {}, text), push(action, 'link', () => go('account')));
  if (a.recovery) return news('Вы вошли в аккаунт. Сохраните ключ восстановления, второй раз Nova его не покажет.', 'Показать ключ');
  if (a.stage === 'lock' || a.stage === 'reset' || a.stage === 'code') return news('Вход почти закончен.', 'Продолжить вход');
  if (waitsMail()) return news(a.stage === 'mail' ? 'Ждём, когда вы подтвердите почту.' : 'Ждём входа в вашем обычном браузере.', 'Открыть');
  if (cameFromCloud() && !own) return news('Из аккаунта пришли ваши настройки.', 'Посмотреть');
  return null;
}

// ---------- Перенос ----------

const importStep = (): C[] => [
  head('Забрать закладки с\u00a0собой?'),
  h('div', { class: 'forms wide' }, ...importParts.where(page), ...importParts.library(page), h('details', {}, h('summary', {}, 'Перенести и пароли'), h('div', {}, ...importParts.passwordFile(page)))),
];

// ---------- Внешний вид ----------

const SHOWN_THEMES = ['dark', 'light', 'space', 'ocean', 'forest', 'sunset'];

function lookStep(): C[] {
  const { settings: s } = view;
  const look = (id: StyleName, text: string): HTMLElement =>
    choice(s.style === id, () => change({ style: id }), [h('span', { class: `look-art ${id}` }, h('i'), h('i')), h('b', {}, STYLES[id].title, id === 'glass' ? best() : null), h('span', {}, text)]);
  return [
    head('Как должна выглядеть Nova?', 'Нажмите на карточку, и всё вокруг сразу изменится.'),
    h('div', { class: 'levels two', role: 'radiogroup', 'aria-label': 'Стиль' }, look('glass', 'Матовое стекло, сквозь него виден фон.'), look('standard', 'Обычные плотные панели, мягкое свечение.')),
    h(
      'div',
      { class: 'levels themes', role: 'radiogroup', 'aria-label': 'Тема' },
      ...THEMES.filter((t) => SHOWN_THEMES.includes(t.id) || t.id === s.theme).map((t) =>
        choice(
          s.theme === t.id,
          () => change({ theme: t.id }),
          [h('span', { class: 'theme-art', style: `background:linear-gradient(${t.palette.sky},${t.palette.bg})` }, h('i', { style: `background:${t.palette.surface}` }), h('i', { style: `background:${t.palette.accent}` })), h('b', {}, t.name, t.id === 'dark' ? best() : null)],
          'theme',
        ),
      ),
    ),
    h('p', { class: 'fine' }, 'Другие темы, стили и свои цвета есть в настройках, раздел «Внешний вид».'),
  ];
}

// ---------- Скорость и качество ----------

const SPEED: Record<SpeedName, { title: string; text: string; get: string; pay: string; marks: [string, number, string][] }> = {
  fast: {
    title: 'Быстрее',
    text: 'Ничего лишнего не движется',
    get: 'Меньше работы процессору, памяти уходит меньше, батарея держится дольше.',
    pay: 'Нет анимаций, живых звёзд, визуализера и заставки. Вкладки засыпают через 10 минут: при возврате страница загрузится заново.',
    marks: [['Бережёт память', 3, 'вкладки засыпают через 10 минут'], ['Плавность', 3, 'ничего не отвлекает процессор'], ['Бережёт батарею', 3, 'расходуется меньше всего']],
  },
  mid: {
    title: 'Баланс',
    text: 'Красиво, но без лишней работы',
    get: 'Анимации и визуализер на месте, а фон не нагружает процессор.',
    pay: 'На главной картинка вместо живых звёзд. Вкладки засыпают через 30 минут, при возврате страница загрузится заново.',
    marks: [['Бережёт память', 2, 'вкладки засыпают через 30 минут'], ['Плавность', 2, 'процессор занят, только пока играет музыка'], ['Бережёт батарею', 2, 'музыка расходует больше']],
  },
  nice: {
    title: 'Красивее',
    text: 'Живые звёзды и музыка в ритме',
    get: 'Звёзды мерцают и падают, вкладки не засыпают два часа.',
    pay: 'Процессор занят, пока открыта главная страница, и памяти уходит больше.',
    marks: [['Бережёт память', 1, 'вкладки засыпают через 2 часа'], ['Плавность', 1, 'слабому компьютеру может быть тяжело'], ['Бережёт батарею', 1, 'расходуется быстрее']],
  },
};

/** Что будет, если нажать «Далее»: пока человек не выбирал сам, это совет. */
const speedNow = (): SpeedName | '' => (own || chosen.has('speed') ? speedOf(view.settings) : adviseSpeed(info).name);
const percent = (n: number): string => (n < 1 ? 'меньше 1 %' : `около ${n} %`);

function loads(s: Settings): HTMLElement {
  const line = (text: string, value: number): HTMLElement => h('div', { class: 'load' }, h('span', {}, text), h('span', { class: 'track' }, h('i', { style: `width:${value * 9}%` })), h('b', {}, percent(value)));
  return h(
    'div',
    { class: 'loads' },
    h('b', {}, 'Сколько занимает одно ядро процессора'),
    line('Открыта главная', LOAD.home[starsMove(s) ? 'moving' : 'still']),
    line('Играет музыка', LOAD.music[s.animations && s.visualizer.on ? 'moving' : 'still']),
    h('small', {}, 'Наш замер на быстром компьютере (Ryzen 7 7800X3D). На вашем числа будут другими, чаще больше.'),
  );
}

function speedStep(): C[] {
  const { settings: s } = view;
  const advice = adviseSpeed(info);
  const now = speedNow();
  const preview: Settings = now ? { ...s, ...speedPatch(now, s) } : s;
  const option = (id: SpeedName): HTMLElement => {
    const { title, text, get, pay } = SPEED[id];
    const on = now === id && !byHand;
    return choice(on, () => ((byHand = false), change(speedPatch(id, view.settings))), [
      h('b', {}, title, advice.name === id ? best() : null),
      h('span', {}, text),
      on ? h('span', { class: 'deal' }, h('b', {}, 'Получите. '), get) : null,
      on ? h('span', { class: 'deal' }, h('b', {}, 'Взамен. '), pay) : null,
    ].filter((x) => x !== null));
  };
  const marks = now && !byHand ? SPEED[now].marks : null;
  return [
    head('Быстрее или красивее?', `${advice.why}, поэтому советуем «${SPEED[advice.name].title}». Эти сведения остаются на вашем компьютере.`),
    h(
      'div',
      { class: 'speed' },
      h(
        'div',
        { class: 'opts' },
        byHand ? speedByHand(s) : h('div', { class: 'levels one', role: 'radiogroup', 'aria-label': 'Скорость и качество' }, ...SPEED_NAMES.map(option)),
        !now && !byHand ? h('p', { class: 'fine' }, 'Сейчас настройки свои. Нажмите «Далее», и они останутся как есть.') : null,
        push(byHand ? 'Вернуться к готовым вариантам' : 'Настроить самому', 'link', () => {
          // Своя настройка начинается с того, что сейчас видно в примере.
          if (!byHand && now) change(speedPatch(now, view.settings));
          byHand = !byHand;
          draw();
        }),
      ),
      h(
        'div',
        { class: 'show' },
        miniWindow(preview),
        marks
          ? h('div', { class: 'marks' }, ...marks.map(([name, n, text]) => h('div', {}, h('b', {}, name, h('span', { class: 'lvl', 'data-n': n, 'aria-hidden': 'true' }, h('i'), h('i'), h('i'))), h('small', {}, text))))
          : null,
        loads(preview),
      ),
    ),
  ];
}

function speedByHand(s: Settings): HTMLElement {
  const select = <T extends string | number>(label: string, now: T, options: [T, string][], pick: (v: T) => void): HTMLSelectElement => {
    const el = h('select', { class: 'field', 'aria-label': label }, ...options.map(([v, text]) => h('option', { value: String(v), selected: v === now }, text)));
    el.addEventListener('change', () => pick(options.find(([v]) => String(v) === el.value)![0]));
    return el;
  };
  const b = s.background;
  const kind = b.kind === 'photo' ? 'photo' : b.kind;
  return group(
    row('Анимации', 'Плавность. Без них всё появляется сразу, а звёзды и визуализер стоят.', toggle(s.animations, 'Анимации', (on) => change({ animations: on }))),
    row(
      'Фон главной',
      'Батарея и процессор. Живые звёзды работают, пока главная открыта, остальное нет.',
      select('Фон главной', kind, [['sky', 'Живые звёзды'], ['preset', 'Картинка'], ['theme', 'Цвет темы'], ...(b.kind === 'photo' ? ([['photo', 'Ваше фото']] as ['photo', string][]) : [])], (v) => (chosen.add(at), void call('background', { kind: v, stars: false }))),
    ),
    row('Визуализер', 'Батарея и процессор. Вкладка движется, только пока играет музыка.', toggle(s.visualizer.on, 'Визуализер', (on) => change({ visualizer: { ...s.visualizer, on } }))),
    row('Вкладки засыпают', 'Память. Чем раньше, тем больше её свободно, но при возврате страница загрузится заново.', select('Через сколько вкладки засыпают', s.sleepAfter, sleepOptions.map((m) => [m, m ? sleepText(m).replace('засыпают ', '') : 'никогда']), (v) => change({ sleepAfter: v }))),
    row('Заставка', 'Время. На быстром компьютере без неё окно готово раньше на 2 секунды.', toggle(s.splash, 'Заставка', (on) => change({ splash: on }))),
    s.style === 'glass'
      ? row('Прозрачное стекло', 'Плавность. Стекло добавляет работы, только пока под ним что-то движется.', toggle(s.glass.clear > 20, 'Прозрачное стекло', (on) => change({ glass: on ? GLASS : { clear: 0, blur: 0 } })))
      : null,
  );
}

// ---------- Защита ----------

function guardStep(): C[] {
  const { settings: s, level } = view;
  const now = own || chosen.has('guard') ? level : 'normal';
  const pick = (id: 'normal' | 'strict'): void => {
    chosen.add('guard');
    void call('level', id);
  };
  const option = (id: 'normal' | 'strict', text: string): HTMLElement => choice(now === id, () => pick(id), [h('b', {}, LEVEL_LABELS[id].title, id === 'normal' ? best() : null), h('span', {}, text)]);
  return [
    head('Сколько защиты нужно?', 'Опасные сайты Nova останавливает в обоих вариантах.'),
    h(
      'div',
      { class: 'speed' },
      h(
        'div',
        { class: 'opts' },
        h(
          'div',
          { class: 'levels one', role: 'radiogroup', 'aria-label': 'Защита' },
          option('normal', 'Останавливает слежку и всплывающие окна. Сайты работают как обычно.'),
          option('strict', 'Ещё убирает рекламу и чужие cookie. Некоторые сайты могут сломаться: не войдёт, не покажет видео.'),
        ),
        now === 'custom' || now === 'minimal' ? h('p', { class: 'fine' }, 'Сейчас набор свой. Нажмите «Далее», и он останется как есть.') : null,
        now === 'normal'
          ? group(row('Убирать рекламу', 'Можно и в обычной защите.', toggle(s.protection.adblock, 'Убирать рекламу', (on) => (chosen.add('guard'), void call('feature', 'adblock', on)))))
          : null,
        h('p', { class: 'tip' }, h('span', { class: 'shield' }, icon('shield')), 'Сайт сломался? Нажмите на щит слева от адреса и выключите защиту только для него.'),
      ),
      h('div', { class: 'guards', role: 'img', 'aria-label': 'Одна и та же страница без защиты и с ней' }, guardArt('Без защиты', { trackers: false, adblock: false, cookies: false }), guardArt('С вашей защитой', s.protection)),
    ),
  ];
}

// ---------- Что умеет Nova ----------

type Feature = { art: keyof typeof FEATURE_ART; title: string; text: string; where: string; limit?: string; on?: () => boolean; set?: (on: boolean) => void };
const FEATURES: Feature[] = [
  { art: 'sound', title: 'Звук каждой вкладки', text: 'Сделайте одну вкладку тише, другую громче. Эквалайзер добавит баса.', where: 'динамик на вкладке и кнопка с ползунками' },
  { art: 'tabs', title: 'Закрепить и собрать', text: 'Почта всегда под рукой, а вкладки об отпуске лежат в одной группе.', where: 'правый щелчок по вкладке' },
  { art: 'translate', title: 'Перевод страниц', text: 'Читайте чужие сайты по-русски. Переводит сам компьютер, текст никуда не уходит.', where: 'кнопка в адресной строке' },
  { art: 'reader', title: 'Режим чтения', text: 'Оставляет от статьи только текст, без меню и рекламы.', where: 'кнопка с книгой или F9' },
  { art: 'exit', title: 'VPN или Tor для вкладки', text: 'Одна вкладка идёт через другую страну, остальные как обычно.', where: 'кнопка «VPN» и меню вкладки', limit: 'Медленнее, и не все сайты пускают. Для VPN нужен файл, например из Proton.' },
  { art: 'bypass', title: 'Встроенный обход', text: 'Сам включается, если провайдер обрывает связь с сайтом.', where: 'настройки, «VPN и Tor»', limit: 'Помогает не всегда, страну не меняет.', on: () => view.settings.proxy.bypass.on, set: (on) => void call('bypass', on) },
  { art: 'visualizer', title: 'Визуализер', text: 'Вкладка с музыкой движется в ритм. Рисунок и цвет можно выбрать.', where: 'настройки, «Звук»', on: () => view.settings.visualizer.on, set: (on) => change({ visualizer: { ...view.settings.visualizer, on } }) },
];
const MORE: Feature[] = [
  { art: 'split', title: 'Две страницы рядом', text: 'Сравнивайте товары или смотрите лекцию и пишите заметки.', where: 'Ctrl+Shift+E' },
  { art: 'shot', title: 'Снимок страницы', text: 'Видимая часть или вся страница целиком, даже очень длинная.', where: 'Ctrl+Shift+S' },
  { art: 'pip', title: 'Видео в окне', text: 'Ролик остаётся поверх других окон, пока вы заняты.', where: 'Ctrl+Shift+P', limit: 'Некоторые сайты это запрещают.' },
  { art: 'lyrics', title: 'Слова песен', text: 'Пока играет музыка, новая вкладка показывает слова.', where: 'настройки, «Звук»', limit: 'Название песни и исполнитель уходят в сервис LRCLIB. Поэтому выключено.', on: () => view.settings.lyrics, set: (on) => change({ lyrics: on }) },
  { art: 'palette', title: 'Командная строка', text: 'Не знаете, где кнопка? Напишите, что нужно.', where: 'Ctrl+K' },
];

function card(f: Feature): HTMLElement {
  const on = f.on?.() ?? true;
  return h(
    'article',
    { class: `card${on ? '' : ' off'}` },
    h('div', { class: 'art', 'aria-hidden': 'true' }, ...FEATURE_ART[f.art]()),
    h('div', { class: 'card-top' }, h('h2', {}, f.title), f.set ? toggle(on, f.title, f.set) : null),
    h('p', {}, f.text),
    f.limit ? h('p', { class: 'limit' }, f.limit) : null,
    h('p', { class: 'where' }, h('span', {}, 'Где: '), f.where),
  );
}

const tourStep = (): C[] => [
  head('Что умеет Nova', 'Запоминать не нужно: всё это есть и в настройках.'),
  h(
    'div',
    { class: 'cards' },
    ...(more ? MORE : FEATURES).map(card),
    h('button', { class: 'card more', type: 'button', onclick: () => ((more = !more), draw()) }, h('b', {}, more ? 'Назад к первым' : 'Ещё'), h('span', {}, more ? 'Звук, группы, перевод, чтение, VPN и визуализер' : 'Две страницы рядом, снимок страницы, видео в окне, слова песен, командная строка')),
  ),
];

// ---------- Итог ----------

function endStep(): C[] {
  const { settings: s, account: a, level } = view;
  const theme = THEMES.find((t) => t.id === s.theme)?.name ?? 'своя тема';
  const speed = speedOf(s);
  const line = (step: StepId, title: string, text: string): HTMLElement | null =>
    steps.includes(step)
      ? row(title, text, h('button', { class: 'btn', type: 'button', 'aria-label': `Изменить: ${title}`, onclick: () => ((fromEnd = true), go(step)) }, 'Изменить'))
      : null;
  const off = [s.proxy.bypass.on ? '' : 'обход', s.visualizer.on ? '' : 'визуализер'].filter(Boolean);
  return [
    head('Всё готово', 'Любой выбор можно поменять в настройках.'),
    h(
      'div',
      { class: 'forms wide' },
      group(
        line('account', 'Аккаунт', a.signedIn ? a.email : waitsMail() ? 'Ждём подтверждения почты' : 'Без аккаунта'),
        line('import', 'Перенос', importedAnything() || 'Ничего не переносили'),
        line('look', 'Вид', `${theme}, ${STYLES[s.style].title}`),
        line('speed', 'Скорость', `${speed ? SPEED[speed].title : 'Своя настройка'}. Вкладки ${sleepText(s.sleepAfter)}`),
        line('guard', 'Защита', `${level === 'custom' ? 'Свой набор' : LEVEL_LABELS[level].title}, реклама ${s.protection.adblock ? 'убирается' : 'видна'}`),
        line('tour', 'Возможности', off.length ? `Выключены: ${off.join(', ')}` : 'Обход и визуализер включены'),
        view.defaultBrowser.can
          ? row(
              view.defaultBrowser.mine ? 'Nova уже основной браузер' : 'Основной браузер',
              view.defaultBrowser.mine ? 'Ссылки из других программ открываются здесь.' : 'Windows сама спросит подтверждение: выберите Nova и нажмите «Сделать по умолчанию».',
              view.defaultBrowser.mine ? null : push('Сделать Nova основным', 'btn', () => void call('defaultBrowser')),
            )
          : null,
      ),
    ),
  ];
}

// ---------- Страница ----------

const BODY: Record<StepId, () => C[]> = { account: accountStep, import: importStep, look: lookStep, speed: speedStep, guard: guardStep, tour: tourStep, end: endStep };

/** «Далее» принимает совет, если человек ничего не выбрал. Свои настройки и настройки из облака не трогает. */
async function accept(): Promise<void> {
  const advised = !own && !chosen.has(at);
  if (advised && at === 'speed') await call('update', speedPatch(adviseSpeed(info).name, view.settings));
  if (advised && at === 'guard') await call('level', 'normal');
  chosen.add(at);
  next();
}

function draw(): void {
  if (!view || !info) return;
  // Движения не будет: его выключили в Nova или в Windows.
  document.documentElement.classList.toggle('calm', still());
  const n = steps.indexOf(at);
  const { signedIn } = view.account;
  const ahead = at !== 'account' || signedIn ? (fromEnd ? 'К списку' : 'Далее') : waitsMail() ? 'Далее' : 'Далее без аккаунта';
  const cloud = at === 'account' && cameFromCloud() && !view.account.recovery;
  const build = (): HTMLElement[] => [
    h(
      'div',
      { class: 'bar' },
      h('span', { class: 'brand' }, star(), 'Nova'),
      h(
        'div',
        { class: 'way-steps', role: 'progressbar', 'aria-valuemin': 1, 'aria-valuemax': steps.length, 'aria-valuenow': n + 1, 'aria-valuetext': `Шаг ${n + 1} из ${steps.length}: ${TITLES[at]}` },
        h('span', {}, `Шаг ${n + 1} из ${steps.length}. ${TITLES[at]}`),
        h('span', { class: 'segs' }, ...steps.map((_, i) => h('i', { class: i < n ? 'done' : i === n ? 'now' : '' }))),
      ),
      h('span', {}, at === 'end' ? null : push(info.again ? 'Закрыть' : 'Пропустить всё', 'quiet', finish)),
    ),
    ...[accountNews()].filter((x) => x !== null),
    h('main', { class: `at-${at}` }, ...BODY[at]().filter((x) => x !== null)),
    h(
      'div',
      { class: 'foot' },
      n || (form && !signedIn && !waitsMail()) ? push('Назад', 'nav', () => (at === 'account' ? ((form = false), openForm(false), void call('accountCancel').then(refresh)) : ((fromEnd = false), go(steps[n - 1]!)))) : null,
      h('span', { class: 'gap' }),
      ['account', 'end'].includes(at) || fromEnd ? null : push('Пропустить шаг', 'quiet', () => void dropLook().then(next)),
      cloud ? null : at === 'end' ? push(info.again ? 'Готово' : 'Начать', 'nav primary', finish) : push(ahead, at === 'account' && !signedIn && !waitsMail() ? 'nav' : 'nav primary', () => void accept()),
    ),
  ];
  keepTyping(app, () => smoothly(app, () => app.replaceChildren(...build())));
}

async function refresh(): Promise<void> {
  view = await call<SettingsView>('get');
  if (cameFromCloud() && !own && !chosen.size) {
    own = true;
    void call('step', at, own);
  }
  draw();
}

async function begin(): Promise<void> {
  const [first, start, found] = await Promise.all([call<SettingsView>('get'), call<WelcomeView>('start'), importSources() as Promise<ImportSource[]>]);
  view = first;
  info = start;
  own = info.own;
  steps = (Object.keys(TITLES) as StepId[]).filter((id) => id !== 'import' || found.length > 0);
  at = steps.find((id) => id === info.step) ?? steps[0]!;
  void call('accountLook');
  adviseLook();
  draw();
}

$('#sky').append(...stars(38).childNodes);
watchPrefs();
onChange((topic) => {
  if (topic === 'settings') void refresh();
});
void begin();
