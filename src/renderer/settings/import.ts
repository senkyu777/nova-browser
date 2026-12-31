import type { ImportSource, OldExtension, PasswordFile } from '../../shared/types';
import { h, icon, toggle } from '../shared/dom';
import { call } from '../shared/page';
import { button, choice, group, note, row, section, type Child, type Page } from './ui';

const STEPS = ['Откуда', 'Закладки и история', 'Пароли', 'Расширения', 'Вход на сайты'];

let step = 0;
let busy = false;
let sources: ImportSource[] | null = null;
let from = { browser: '', profile: '' };
const what = { bookmarks: true, history: true };
let data: { ok: boolean; text: string } | null = null;
let file: (PasswordFile & { state?: 'deleted' | 'kept' | string }) | null = null;
let list: OldExtension[] | null = null;
const installed = new Map<string, string>();

async function work(page: Page, run: () => Promise<void>): Promise<void> {
  if (busy) return;
  busy = true;
  page.render();
  try {
    await run();
  } finally {
    busy = false;
    page.render();
  }
}

/** Прежние браузеры на этом компьютере: знакомству нужно знать, показывать ли свой шаг. */
export async function importSources(): Promise<ImportSource[]> {
  sources = await call<ImportSource[]>('importSources');
  const first = sources[0];
  if (first && !from.browser) from = { browser: first.id, profile: first.profiles[0]!.id };
  return sources;
}
/** Чем закончился перенос, одной строкой. */
export const importedAnything = (): string => [data?.ok ? data.text : '', file?.ok ? file.text : ''].filter(Boolean).join(' ');

const loadSources = (page: Page): Promise<void> =>
  work(page, async () => {
    await importSources();
  });

export function importing(page: Page): Child[] {
  if (!sources && !busy) void loadSources(page);
  const go = (to: number): void => {
    step = to;
    page.render();
    document.body.scrollTop = 0;
  };
  const body = [where, library, passwordFile, extensionList, signIn][step]!(page);
  const ready = step > 0 || from.browser !== '';
  return [
    section(
      'Перенос из Chrome и Edge',
      h('p', {}, `Шаг ${step + 1} из ${STEPS.length}. ${STEPS[step]}`),
      h('progress', { max: STEPS.length, value: step + 1, 'aria-label': 'Ход переноса' }),
    ),
    h('section', { class: 'wizard' }, ...body.filter((x) => x !== null)),
    h(
      'div',
      { class: 'form wizard-nav' },
      step ? button('Назад', () => go(step - 1)) : null,
      step < STEPS.length - 1 ? h('button', { class: 'btn primary', type: 'button', disabled: !ready || busy, onclick: () => go(step + 1) }, 'Далее') : button('Готово', () => {
        step = 0;
        location.hash = '#search';
      }, 'primary'),
    ),
  ];
}

/** Те же части переноса для знакомства. */
export const importParts = { where, library, passwordFile };

// ---------- 1. Откуда ----------

function where(page: Page): Child[] {
  if (!sources) return [note('Ищу браузеры…')];
  if (!sources.length) {
    return [h('p', {}, 'Chrome и Edge на этом компьютере не найдены.'), button('Искать ещё раз', () => void loadSources(page))];
  }
  return [
    h('p', {}, 'Nova прочитает закладки, историю и список расширений. Прежний браузер не изменится.'),
    h(
      'div',
      { class: 'levels', role: 'radiogroup', 'aria-label': 'Прежний браузер' },
      ...sources.flatMap((s) =>
        s.profiles.map((p) =>
          choice(
            from.browser === s.id && from.profile === p.id,
            () => {
              if (from.browser !== s.id || from.profile !== p.id) {
                data = null;
                list = null;
              }
              from = { browser: s.id, profile: p.id };
              page.render();
            },
            [h('b', {}, s.name), h('span', {}, `Профиль «${p.name}»`)],
          ),
        ),
      ),
    ),
  ];
}

// ---------- 2. Закладки и история ----------

function library(page: Page): Child[] {
  const flag = (key: 'bookmarks' | 'history', title: string, hint: string): HTMLElement =>
    row(
      title,
      hint,
      toggle(what[key], title, (on) => {
        what[key] = on;
        page.render();
      }),
    );
  return [
    group(
      flag('bookmarks', 'Закладки', 'В Nova закладки идут одним списком, поэтому папки не сохранятся.'),
      flag('history', 'История', 'Последние 8000 страниц.'),
    ),
    h(
      'div',
      { class: 'form', style: 'margin-top:14px' },
      h(
        'button',
        {
          class: 'btn primary',
          type: 'button',
          disabled: busy || (!what.bookmarks && !what.history),
          onclick: () => void work(page, async () => void (data = await call('importRun', from.browser, from.profile, what))),
        },
        data ? 'Перенести ещё раз' : 'Перенести',
      ),
    ),
    busy ? note('Переношу…') : data ? note(data.text, !data.ok) : null,
  ];
}

// ---------- 3. Пароли ----------

function passwordFile(page: Page): Child[] {
  const chrome = from.browser !== 'edge';
  const drop = (): Promise<void> =>
    work(page, async () => {
      const problem = await call<string | null>('importDropFile');
      if (file) file.state = problem ?? 'deleted';
    });
  const asking = file?.ok && file.state !== 'deleted' && file.state !== 'kept';
  return [
    h('p', {}, 'Пароли прежнего браузера зашифрованы, и Nova их не взламывает. Выгрузите их сами:'),
    h(
      'ol',
      { class: 'steps' },
      h('li', {}, chrome ? 'В Chrome откройте меню, «Пароли и автозаполнение», «Google Менеджер паролей», «Настройки».' : 'В Edge откройте «Настройки», раздел с паролями, и меню «…» над списком.'),
      h('li', {}, chrome ? 'Напротив пункта экспорта паролей нажмите «Скачать файл» и подтвердите вход Windows.' : 'Выберите экспорт паролей и подтвердите вход Windows.'),
      h('li', {}, 'Выберите здесь сохранённый файл CSV.'),
    ),
    button('Выбрать файл с паролями', () =>
      void work(page, async () => {
        const next = await call<PasswordFile | null>('importPasswords');
        if (next) file = next;
      }),
      'primary',
    ),
    busy ? note('Подождите…') : file ? note(file.text, !file.ok) : null,
    asking
      ? h(
          'div',
          { class: 'group', role: 'alert', style: 'margin-top:14px' },
          row(`Удалить файл «${file!.file}»?`, 'Пароли в нём лежат открытым текстом, их прочитает любая программа. Файл удалится сразу, мимо корзины.', null),
          h(
            'div',
            { class: 'form', style: 'padding:0 12px 10px' },
            button('Удалить файл', () => void drop(), 'primary'),
            button('Оставить', () => {
              file!.state = 'kept';
              page.render();
            }),
          ),
          file!.state ? note(file!.state, true) : null,
        )
      : null,
    file?.state === 'deleted' ? note('Файл с паролями удалён.') : null,
    file?.state === 'kept' ? note('Файл остался на диске. Не забудьте удалить его сами.', true) : null,
  ];
}

// ---------- 4. Расширения ----------

function extensionList(page: Page): Child[] {
  if (!list && !busy) void work(page, async () => void (list = await call('importExtensions', from.browser, from.profile)));
  if (!list) return [note('Читаю список…')];
  if (!list.length) return [h('p', {}, 'В этом профиле расширений нет.')];
  const have = new Set(page.view.extensions.map((e) => e.id));
  const card = (e: OldExtension): HTMLElement => {
    const problem = installed.get(e.id);
    const hint = have.has(e.id)
      ? 'Установлено в Nova.'
      : e.old
        ? 'Старый формат (Manifest V2), такие расширения больше не поддерживаются.'
        : e.store
          ? 'Из Chrome Web Store.'
          : 'Из магазина Edge. Nova ставит расширения из Chrome Web Store, поищите его там по названию.';
    const install = (): Promise<void> =>
      work(page, async () => {
        const answer = await call<string | null>('extensionInstall', e.id);
        if (answer && answer !== 'cancelled') installed.set(e.id, answer);
        else installed.delete(e.id);
        await page.refresh();
      });
    const action = have.has(e.id)
      ? icon('check')
      : e.old
        ? null
        : e.store
          ? h('button', { class: 'btn', type: 'button', disabled: busy, 'aria-label': `Установить ${e.name}`, onclick: () => void install() }, 'Установить')
          : button('Найти', () => void call('importSearch', e.name));
    return h(
      'div',
      { class: 'item' },
      e.icon ? h('img', { src: e.icon, alt: '' }) : icon('puzzle'),
      h('div', { class: 'grow' }, h('div', { class: 'name' }, e.name), h('div', { class: 'hint' }, hint), problem ? note(problem, true) : null),
      action as HTMLElement | null,
    );
  };
  return [
    h('p', {}, 'Nova скачает расширения из магазина заново и перед каждым покажет его разрешения. Настройки внутри расширений не переносятся.'),
    busy ? note('Подождите…') : null,
    group(...list.map(card)),
  ];
}

// ---------- 5. Вход на сайты ----------

function signIn(): Child[] {
  const site = (name: string, url: string): HTMLElement => row(name, '', button('Войти', () => void call('importOpen', url)));
  return [
    h('p', {}, 'Cookie прежнего браузера зашифрованы и остаются в нём, поэтому на сайты нужно войти заново. Сохранённые пароли Nova подставит сама.'),
    group(site('Gmail', 'https://mail.google.com/'), site('YouTube', 'https://www.youtube.com/'), site('Twitch', 'https://www.twitch.tv/login')),
    note('Google иногда не пускает в аккаунт из малоизвестных браузеров с надписью «Этот браузер может быть небезопасным». Тогда войти в Gmail и YouTube через Nova не получится, обойти это Nova не пытается.'),
  ];
}
