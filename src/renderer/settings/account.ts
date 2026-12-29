import type { LoginInfo, SyncKind } from '../../shared/types';
import schema from '../../../supabase/schema.sql';
import { confirmDialog } from '../shared/confirm';
import { h, toggle } from '../shared/dom';
import { call, dayLabel, timeLabel } from '../shared/page';
import { button, group, iconButton, note, row, section, trash, type Child, type Page } from './ui';

type Result = { ok: boolean; text: string };

let busy = false;
let result: Result | null = null;
let creating = false;
let copied = false;

const KINDS: [SyncKind, string, string][] = [
  ['bookmark', 'Закладки', ''],
  ['history', 'История', 'Последние 3000 страниц.'],
  ['setting', 'Настройки', 'Поиск, защита, исключения и внешний вид. Прокси и доступ к камере остаются на своём компьютере.'],
  ['theme', 'Свои темы', ''],
  ['password', 'Пароли', ''],
];

/** Поля с data-keep не очищаются, если страница обновилась во время ввода. */
const input = (label: string, type = 'text', value = ''): HTMLInputElement =>
  h('input', { class: 'field', type, value, placeholder: label, 'aria-label': label, autocomplete: 'off', spellcheck: 'false', 'data-keep': '' });

const run = async (page: Page, work: () => Promise<Result | string | null | void>, done = ''): Promise<void> => {
  if (busy) return;
  busy = true;
  result = null;
  page.render();
  try {
    const r = await work();
    result = typeof r === 'string' ? { ok: false, text: r } : (r ?? { ok: true, text: done });
  } finally {
    busy = false;
  }
  await page.refresh();
};

const form = (submit: () => void, ...children: Child[]): HTMLElement =>
  h(
    'form',
    {
      class: 'form',
      onsubmit: (e: Event) => {
        e.preventDefault();
        submit();
      },
    },
    ...children,
  );

const status = (): HTMLElement | null => (busy ? note('Подождите…') : result?.text ? note(result.text, !result.ok) : null);

export function account(page: Page): Child[] {
  const { account: a } = page.view;
  if (!a.project) return [project(page)];
  return a.signedIn && !a.expired ? [signedIn(page), what(page), security(page)] : [signIn(page), projectInfo(page)];
}

function project(page: Page): HTMLElement {
  const url = input('Project URL, например https://abcd.supabase.co');
  const key = input('Publishable key или anon key');
  return section(
    'Аккаунт',
    h('p', {}, 'Аккаунт нужен только для синхронизации между компьютерами. Без него браузер работает полностью, а данные хранятся здесь.'),
    h('p', {}, 'Данные лежат в вашем собственном бесплатном проекте Supabase и шифруются до отправки. Настройка занимает несколько минут:'),
    h(
      'ol',
      { class: 'steps' },
      h('li', {}, 'Создайте проект на supabase.com.'),
      h(
        'li',
        {},
        'Откройте в нём SQL Editor, вставьте этот код и нажмите Run. ',
        button(copied ? 'Скопировано' : 'Скопировать SQL', () => {
          void navigator.clipboard.writeText(schema).then(() => {
            copied = true;
            page.render();
          });
        }),
      ),
      h('li', {}, 'Скопируйте сюда адрес проекта и ключ publishable из раздела API Keys. Секретный ключ не нужен.'),
    ),
    form(
      () => void run(page, () => call<string | null>('accountProject', url.value, key.value)),
      url,
      key,
      h('button', { class: 'btn primary', disabled: busy }, 'Подключить'),
    ),
    status(),
  );
}

function projectInfo(page: Page): HTMLElement {
  return section(
    'Проект Supabase',
    group(row(page.view.account.project, 'Здесь хранятся зашифрованные данные.', button('Отключить', () => void run(page, () => call<string | null>('accountProject', '', ''))))),
  );
}

function signIn(page: Page): HTMLElement {
  const { account: a } = page.view;
  const email = input('Почта', 'email', a.email);
  const password = input('Пароль аккаунта', 'password');
  const again = input('Повторите пароль', 'password');
  const submit = (): void => {
    if (creating && password.value !== again.value) {
      result = { ok: false, text: 'Пароли не совпадают' };
      return page.render();
    }
    void run(page, () => call<Result>(creating ? 'accountCreate' : 'accountEnter', email.value, password.value));
  };
  return section(
    creating ? 'Новый аккаунт' : 'Вход в аккаунт',
    a.expired ? note('Сеанс закончился. Войдите снова, данные на этом компьютере на месте.', true) : null,
    form(submit, email, password, creating ? again : null, h('button', { class: 'btn primary', disabled: busy }, creating ? 'Создать аккаунт' : 'Войти')),
    status(),
    creating
      ? note('Запишите пароль. Он не отправляется на сервер, поэтому восстановить его и данные в облаке без него нельзя.')
      : null,
    h(
      'p',
      {},
      button(
        creating ? 'У меня уже есть аккаунт' : 'Создать аккаунт',
        () => {
          creating = !creating;
          result = null;
          page.render();
        },
        'quiet',
      ),
    ),
  );
}

function signedIn(page: Page): HTMLElement {
  const { account: a } = page.view;
  const last = a.lastSync ? `Последняя синхронизация: ${dayLabel(a.lastSync).toLowerCase()} в ${timeLabel(a.lastSync)}.` : 'Синхронизации ещё не было.';
  return section(
    'Аккаунт',
    group(
      row(a.email, a.busy ? 'Синхронизация…' : last, button('Синхронизировать', () => void call('accountSync'))),
      row(
        'Выйти',
        'Закладки, история и пароли останутся на этом компьютере.',
        button('Выйти', () => void run(page, () => call('accountLeave'))),
      ),
    ),
    a.error ? note(a.error, true) : null,
    status(),
  );
}

function what(page: Page): HTMLElement {
  const { kinds } = page.view.account;
  return section(
    'Что синхронизировать',
    group(...KINDS.map(([kind, title, hint]) => row(title, hint, toggle(kinds.includes(kind), title, (on) => void call('accountKind', kind, on))))),
    note('Всё шифруется на этом компьютере. Supabase видит вашу почту, число записей, их вид и время изменения, но не содержимое.'),
  );
}

function security(page: Page): HTMLElement {
  const current = input('Текущий пароль', 'password');
  const next = input('Новый пароль', 'password');
  return section(
    'Пароль аккаунта',
    form(
      () => void run(page, () => call<Result>('accountPassword', current.value, next.value)),
      current,
      next,
      h('button', { class: 'btn', disabled: busy }, 'Изменить'),
    ),
    h('h3', {}, 'Данные в облаке'),
    group(
      row(
        'Стереть данные из облака',
        'Удаляет все записи и выходит из аккаунта. На этом компьютере всё останется.',
        button('Стереть', () => {
          void confirmDialog({
            title: 'Стереть данные из облака?',
            text: 'Вернуть их будет нельзя. На компьютерах, где вы уже вошли, данные останутся.',
            keep: 'Отмена',
            go: 'Стереть',
          }).then((ok) => (ok ? run(page, () => call<string | null>('accountWipe')) : undefined));
        }),
      ),
    ),
  );
}

// ---------- Пароли ----------

let logins: LoginInfo[] = [];
let shown: { id: string; password: string } | null = null;
let filter = '';
let addNote = '';
let copiedId = '';

export function passwords(page: Page): Child[] {
  const { settings: s, passwords: p } = page.view;
  const flag = (key: 'savePasswords' | 'fillPasswords', title: string, hint: string): HTMLElement =>
    row(title, hint, toggle(s[key], title, (on) => void call('update', { [key]: on })));
  const site = input('Сайт');
  const name = input('Логин');
  const password = input('Новый пароль для сайта', 'password');
  const add = async (): Promise<void> => {
    addNote = (await call<string | null>('passwordAdd', site.value, name.value, password.value)) ?? '';
    if (!addNote) site.value = name.value = password.value = '';
    await page.refresh();
  };
  const search = h('input', { class: 'field', type: 'search', placeholder: 'Найти пароль', 'aria-label': 'Найти пароль' });
  search.value = filter;
  search.addEventListener('input', () => {
    filter = search.value;
    page.render();
  });
  logins = p.list.filter((l) => `${l.host} ${l.username}`.toLowerCase().includes(filter.trim().toLowerCase()));

  return [
    section(
      'Пароли',
      group(
        flag('savePasswords', 'Предлагать сохранение', 'После входа на сайт Nova спросит, запомнить ли пароль.'),
        flag('fillPasswords', 'Подставлять автоматически', 'Когда вы нажимаете на поле входа. Только на том же сайте и только по HTTPS.'),
      ),
      p.lost ? note('Прежние пароли не удалось расшифровать: их сохранили под другой учётной записью Windows. Войдите в аккаунт Nova, чтобы получить их из облака.', true) : null,
      h('h3', {}, 'Добавить пароль'),
      form(() => void add(), site, name, password, h('button', { class: 'btn' }, 'Добавить')),
      note(addNote, true),
    ),
    section(
      'Сохранённые пароли',
      p.list.length > 5 ? h('div', { class: 'form' }, search) : null,
      logins.length
        ? group(...logins.map((l) => login(page, l)))
        : h('p', {}, p.list.length ? 'Ничего не нашлось.' : 'Пока пусто.'),
      note('Пароли зашифрованы ключом, который защищает Windows. Любой, кто работает под вашей учётной записью Windows, сможет их увидеть.'),
    ),
    p.never.length
      ? section(
          'Никогда не сохранять',
          group(...p.never.map((n) => row(n, '', trash(`Убрать ${n}`, () => void call('passwordAllow', n))))),
        )
      : null,
  ];
}

function login(page: Page, l: LoginInfo): HTMLElement {
  const open = shown?.id === l.id;
  return h(
    'div',
    { class: 'item' },
    h(
      'div',
      { class: 'grow' },
      h('div', { class: 'name' }, l.origin.startsWith('http:') ? l.origin : l.host),
      h('div', { class: 'hint' }, l.username || 'Без логина', open ? h('span', { class: 'secret' }, shown!.password) : null),
    ),
    iconButton(open ? 'hide' : 'eye', open ? `Скрыть пароль ${l.host}` : `Показать пароль ${l.host} ${l.username}`, () => {
      if (open) {
        shown = null;
        page.render();
      } else {
        void call<string>('passwordReveal', l.id).then((password) => {
          shown = { id: l.id, password };
          page.render();
        });
      }
    }),
    iconButton(copiedId === l.id ? 'check' : 'copy', `Скопировать пароль ${l.host} ${l.username}`, () => {
      void call('passwordCopy', l.id).then(() => {
        copiedId = l.id;
        page.render();
      });
    }),
    trash(`Удалить пароль ${l.host} ${l.username}`, () => {
      void confirmDialog({
        title: `Удалить пароль для ${l.host}?`,
        text: page.view.account.signedIn ? 'Он удалится и на других ваших компьютерах.' : 'Вернуть его будет нельзя.',
        keep: 'Отмена',
        go: 'Удалить',
      }).then((ok) => (ok ? call('passwordRemove', l.id) : undefined));
    }),
  );
}
