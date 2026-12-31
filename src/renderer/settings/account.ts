import type { LoginInfo, SyncKind } from '../../shared/types';
import schema from '../../../supabase/schema.sql';
import { confirmDialog } from '../shared/confirm';
import { h, icon, star, toggle, type IconName } from '../shared/dom';
import { call, dayLabel, timeLabel } from '../shared/page';
import { deviceList, forgetDevices, profile } from './profile';
import { blocks, button, group, iconButton, note, row, section, trash, type Child, type Page } from './ui';

type Result = { ok: boolean; text: string };

let busy = false;
let result: Result | null = null;
let creating = false;
let copied = false;
let copiedKey = false;
let waited = false;
/** Когда в последний раз спрашивали сервер о профиле и способах входа. */
let looked = 0;
let emailShown = false;
/** Открыта форма «Забыли пароль?». */
let forgot = false;

/** Открывает нужную форму: регистрацию или вход. */
export function openForm(create: boolean): void {
  creating = create;
  forgot = false;
  result = null;
}

const KINDS: [SyncKind, IconName, string, string][] = [
  ['bookmark', 'star', 'Закладки', ''],
  ['history', 'history', 'История', 'Последние 3000 страниц.'],
  ['setting', 'settings', 'Настройки', 'Поиск, защита, исключения и внешний вид. Прокси и доступ к камере остаются на своём компьютере.'],
  ['theme', 'image', 'Свои темы', ''],
  ['password', 'key', 'Пароли', ''],
  ['extension', 'puzzle', 'Список расширений', 'На другом компьютере Nova предложит поставить их из магазина.'],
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

/** Экран входа: значок, заголовок и узкий столбик полей по центру карточки. */
const entry = (mark: IconName | null, title: string, text: string, ...children: Child[]): HTMLElement =>
  h('section', { class: 'entry' }, h('div', { class: 'badge-big', 'aria-hidden': 'true' }, mark ? icon(mark) : star()), h('h2', {}, title), text ? h('p', { class: 'lead' }, text) : null, ...children);

const links = (...children: Child[]): HTMLElement => h('div', { class: 'links' }, ...children);

const status = (): HTMLElement | null => (busy ? note('Подождите…') : result?.text ? note(result.text, !result.ok) : null);

/** Ответ после возвращения из системного браузера хранит основной процесс. */
const outcome = (page: Page): HTMLElement | null => {
  const m = page.view.account.message;
  return m && !busy ? note(m.text, !m.ok) : status();
};

export function account(page: Page): Child[] {
  const { account: a } = page.view;
  if (a.project && Date.now() - looked > 60_000) {
    looked = Date.now();
    void call('accountLook');
  }
  if (!a.signedIn) {
    forgetDevices();
    emailShown = false;
  }
  // Человек вернулся из почты или браузера: прежняя подсказка больше не нужна.
  const waits = a.stage === 'mail' || a.stage === 'browser';
  if (waited && !waits) result = null;
  waited = waits;
  if (!a.project) return [project(page)];
  const key = a.recovery ? [recoveryKey(page)] : [];
  if (waits) return [waiting(page)];
  if (a.stage === 'code') return [code(page)];
  if (a.stage === 'lock' || a.stage === 'reset') return [unlocking(page)];
  if (a.signedIn && !a.expired) return blocks([...key, a.nova ? profile(page, mine(page)) : signedIn(page)], [what(page)], [a.nova ? deviceList(page) : null, security(page)]);
  return blocks([signIn(page)], [], [a.builtIn ? null : projectInfo(page)]);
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
    page.view.account.nova ? 'Свой сервер' : 'Проект Supabase',
    group(row(page.view.account.project, 'Здесь хранятся зашифрованные данные.', button('Отключить', () => void run(page, () => call<string | null>('accountProject', '', ''))))),
  );
}

function signIn(page: Page): HTMLElement {
  const { account: a } = page.view;
  const nick = input('Ник');
  nick.maxLength = 32;
  const email = input('Почта', 'email', a.email);
  const password = input('Пароль аккаунта', 'password');
  const again = input('Повторите пароль', 'password');
  const turn = (change: () => void): void => {
    change();
    result = null;
    page.render();
  };
  if (forgot) {
    return entry(
      'key',
      'Новый пароль',
      'На почту придёт письмо со ссылкой. Откройте её на этом компьютере, пока Nova запущена. Чтобы не потерять данные в облаке, понадобится ключ восстановления.',
      form(
        () =>
          void run(page, async () => {
            const r = await call<Result>('accountRecover', email.value);
            if (r.ok) forgot = false;
            return r;
          }),
        email,
        h('button', { class: 'btn primary', disabled: busy }, 'Отправить письмо'),
      ),
      outcome(page),
      links(button('Вернуться ко входу', () => turn(() => (forgot = false)), 'quiet')),
    );
  }
  const submit = (): void => {
    if (creating && password.value !== again.value) {
      result = { ok: false, text: 'Пароли не совпадают' };
      return page.render();
    }
    void run(page, () => call<Result>(creating ? 'accountCreate' : 'accountEnter', email.value, password.value, nick.value));
  };
  const outside = (provider: string, title: string): HTMLElement =>
    button(title, () => void run(page, () => call<Result>('accountExternal', provider)));
  return entry(
    null,
    creating ? 'Новый аккаунт' : 'Вход в аккаунт',
    a.nova ? 'Один аккаунт в Nova и на сайте. Он необязателен: без него браузер работает полностью.' : '',
    a.expired ? note('Сеанс закончился. Войдите снова, данные на этом компьютере на месте.', true) : null,
    form(submit, creating && a.nova ? nick : null, email, password, creating ? again : null, h('button', { class: 'btn primary', disabled: busy }, creating ? 'Создать аккаунт' : 'Войти')),
    outcome(page),
    creating ? note('Не короче 10 символов. Этим же паролем шифруются данные, на сервер он не отправляется. После регистрации Nova даст ключ восстановления на случай, если вы его забудете.') : null,
    links(
      button(creating ? 'У меня уже есть аккаунт' : 'Создать аккаунт', () => turn(() => (creating = !creating)), 'quiet'),
      creating ? null : button('Забыли пароль?', () => turn(() => (forgot = true)), 'quiet'),
    ),
    ...(a.providers?.length
      ? [
          h('div', { class: 'or' }, 'или'),
          h('div', { class: 'form' }, ...a.providers.map((p) => outside(p, `Войти через ${PROVIDERS[p]}`))),
          note('Откроется ваш обычный браузер. Пароль от этого сервиса Nova не видит.'),
        ]
      : []),
    a.waking ? waking() : null,
  );
}

const PROVIDERS = { google: 'Google', apple: 'Apple', azure: 'Microsoft' };

const waking = (): HTMLElement | null => note('Сервер просыпается. Он бесплатный и засыпает без посетителей, первый ответ может идти до минуты.');

/** Второй шаг входа: код из письма. */
function code(page: Page): HTMLElement {
  const { account: a } = page.view;
  const digits = input('Код из письма');
  digits.inputMode = 'numeric';
  digits.maxLength = 9;
  digits.autofocus = true;
  return entry(
    'shield',
    'Введите код',
    `У аккаунта включён двухэтапный вход. Мы отправили шесть цифр на ${a.email}, они действуют десять минут. Если письма нет, проверьте спам.`,
    form(() => void run(page, () => call<Result>('accountCode', digits.value)), digits, h('button', { class: 'btn primary', disabled: busy }, 'Войти')),
    outcome(page),
    a.waking ? waking() : null,
    links(button('Вернуться ко входу', () => void run(page, () => call('accountCancel')), 'quiet')),
  );
}

function waiting(page: Page): HTMLElement {
  const { account: a } = page.view;
  const cancel = button('Отменить', () => {
    result = null;
    void run(page, () => call('accountCancel'));
  });
  return a.stage === 'mail'
    ? entry('file', 'Проверьте почту', `Письмо отправлено на ${a.email}.`, outcome(page), links(cancel))
    : entry('globe', 'Продолжите в браузере', 'Вход открылся в вашем обычном браузере. Когда закончите, Nova продолжит сама.', outcome(page), links(cancel));
}

/** Пароль шифрования после входа через Google или Microsoft и новый пароль по ссылке из письма. */
function unlocking(page: Page): HTMLElement {
  const { account: a } = page.view;
  const next = input('Новый пароль', 'password');
  const again = input('Повторите пароль', 'password');
  const key = input('Ключ восстановления');
  const same = (): boolean => {
    if (next.value === again.value) return true;
    result = { ok: false, text: 'Пароли не совпадают' };
    page.render();
    return false;
  };
  const reset = (erase: boolean): void => {
    if (same()) void run(page, () => call<Result>('accountReset', next.value, erase ? '' : key.value, erase), 'Готово');
  };
  const startOver = (): void => {
    void confirmDialog({
      title: 'Начать облако заново?',
      text: 'Всё, что сейчас лежит в облаке, сотрётся: открыть его без пароля и ключа восстановления нельзя. Вместо него загрузятся данные с этого компьютера.',
      keep: 'Отмена',
      go: 'Стереть и начать заново',
    }).then((ok) => (ok ? reset(true) : undefined));
  };
  const cancel = button('Отменить вход', () => void run(page, () => call('accountCancel')), 'quiet');
  const renew: Child[] = [
    form(() => reset(false), next, again, a.known ? null : key, h('button', { class: 'btn primary', disabled: busy }, 'Сохранить')),
    a.known ? null : note('Ключ восстановления Nova показала при регистрации. Он открывает данные в облаке без старого пароля.'),
    a.known ? null : h('p', { style: 'margin-top:12px' }, button('Ключа нет, начать облако заново', startOver, 'quiet')),
  ];
  if (a.stage === 'reset') return entry('key', 'Новый пароль', `Аккаунт ${a.email}.`, ...renew, outcome(page), links(cancel));

  const password = input('Пароль шифрования', 'password');
  if (a.fresh) {
    return entry(
      'key',
      'Придумайте пароль шифрования',
      `Вы вошли как ${a.email}. Данные шифруются на этом компьютере, и для этого нужен отдельный пароль. Ни сервер, ни Google его не узнают.`,
      form(
        () => {
          if (same()) void run(page, () => call<Result>('accountUnlock', next.value));
        },
        next,
        again,
        h('button', { class: 'btn primary', disabled: busy }, 'Продолжить'),
      ),
      note('Не короче 10 символов. Он понадобится на каждом новом компьютере.'),
      outcome(page),
      links(cancel),
    );
  }
  return entry(
    'key',
    'Введите пароль шифрования',
    `Вы вошли как ${a.email}. Чтобы открыть данные из облака, нужен пароль, которым они зашифрованы. Если у аккаунта есть обычный пароль, это он.`,
    form(() => void run(page, () => call<Result>('accountUnlock', password.value)), password, h('button', { class: 'btn primary', disabled: busy }, 'Открыть')),
    outcome(page),
    h('details', {}, h('summary', {}, 'Забыли пароль шифрования?'), h('div', {}, ...renew.filter((x) => x !== null))),
    links(cancel),
  );
}

export function recoveryKey(page: Page): HTMLElement {
  const { recovery } = page.view.account;
  return section(
    'Сохраните ключ восстановления',
    h('p', {}, 'Если вы забудете пароль, только этот ключ откроет данные в облаке. Второй раз Nova его не покажет.'),
    group(h('div', { class: 'item' }, h('div', { class: 'grow secret', style: 'margin:0' }, recovery))),
    h(
      'div',
      { class: 'form', style: 'margin-top:12px' },
      button(copiedKey ? 'Скопировано' : 'Скопировать', () => {
        void navigator.clipboard.writeText(recovery).then(() => {
          copiedKey = true;
          page.render();
        });
      }),
      button('Сохранить в файл', () => void call('accountRecoveryFile')),
      button(
        'Я сохранил ключ',
        () => {
          copiedKey = false;
          void call('accountRecoverySaved');
        },
        'primary',
      ),
    ),
  );
}

/** Строки под профилем на нашем сервере. */
const mine = (page: Page): HTMLElement =>
  h(
    'div',
    {},
    group(
      row('Кабинет на сайте', 'Пароль, двухэтапный вход и привязка Google.', button('Открыть', () => void call('accountSite')), 'globe'),
      row('Выйти', 'Закладки, история и пароли останутся на этом компьютере.', button('Выйти', () => void run(page, () => call('accountLeave'))), 'close'),
    ),
    outcome(page),
  );

/** Аккаунт на своём сервере: профиля и кабинета там нет. */
function signedIn(page: Page): HTMLElement {
  const { account: a } = page.view;
  const last = a.lastSync ? `Последняя синхронизация: ${dayLabel(a.lastSync).toLowerCase()} в ${timeLabel(a.lastSync)}.` : 'Синхронизации ещё не было.';
  return section(
    'Аккаунт',
    group(
      row(
        emailShown ? a.email : '••••••••',
        'Почта аккаунта.',
        iconButton(emailShown ? 'hide' : 'eye', emailShown ? 'Скрыть почту' : 'Показать почту', () => {
          emailShown = !emailShown;
          page.render();
        }),
      ),
      row('Синхронизация', a.waking ? 'Сервер просыпается, это занимает до минуты.' : a.busy ? 'Синхронизация…' : last, button('Синхронизировать', () => void call('accountSync'))),
      row(
        'Выйти',
        'Закладки, история и пароли останутся на этом компьютере.',
        button('Выйти', () => void run(page, () => call('accountLeave'))),
      ),
    ),
    a.error ? note(a.error, true) : null,
    outcome(page),
  );
}

function what(page: Page): HTMLElement {
  const { kinds } = page.view.account;
  return section(
    'Что синхронизировать',
    group(...KINDS.map(([kind, mark, title, hint]) => row(title, hint, toggle(kinds.includes(kind), title, (on) => void call('accountKind', kind, on)), mark))),
    note('Всё шифруется на этом компьютере. Сервер видит вашу почту, число записей, их вид и время изменения, но не содержимое. Правки с двух компьютеров объединяются, а если изменить одно и то же, останется более поздняя.'),
  );
}

function security(page: Page): HTMLElement {
  const { external, email, nova, hasPassword, removing } = page.view.account;
  const name = external ? 'пароль шифрования' : 'пароль';
  const current = input(`Текущий ${name}`, 'password');
  const next = input('Новый пароль', 'password');
  const confirm = input('Пароль для удаления аккаунта', 'password');
  const fromMail = input('Код из письма для удаления');
  const remove = (): void => {
    void confirmDialog({
      title: `Удалить аккаунт ${email}?`,
      text: nova
        ? 'Через неделю сотрутся аккаунт и все его данные в облаке. До этого дня удаление можно отменить на сайте. На компьютерах, где вы уже вошли, данные останутся.'
        : 'Сотрутся аккаунт и все его данные в облаке, вернуть их нельзя. На компьютерах, где вы уже вошли, данные останутся.',
      keep: 'Отмена',
      go: 'Удалить аккаунт',
    }).then((ok) => (ok ? run(page, () => call<Result>('accountDelete', confirm.value)) : undefined));
  };
  return section(
    external ? 'Пароль шифрования' : 'Пароль и вход',
    nova ? group(row('Пароль, двухэтапный вход и Google', 'Меняются в кабинете на сайте.', button('Открыть кабинет', () => void call('accountSite')), 'shield')) : null,
    nova && external ? h('h3', {}, 'Сменить пароль шифрования') : null,
    nova && !external
      ? null
      : form(
          () => void run(page, () => call<Result>('accountPassword', current.value, next.value)),
          current,
          next,
          h('button', { class: 'btn', disabled: busy }, 'Изменить'),
        ),
    h('div', { style: 'height:12px' }),
    group(
      nova && !hasPassword ? null : row('Забыли пароль?', 'Письмо со ссылкой придёт на почту аккаунта.', button('Отправить письмо', () => void run(page, () => call<Result>('accountRecover', email))), 'key'),
      row('Ключ восстановления', 'Открывает данные в облаке без пароля. Новый ключ отменяет прежний.', button('Создать новый', () => void run(page, () => call<Result>('accountRecoveryKey'))), 'copy'),
    ),
    h('h3', {}, 'Данные в облаке'),
    group(
      row(
        'Стереть данные из облака',
        'Удаляет все записи и выходит, сам аккаунт остаётся. На этом компьютере ничего не изменится.',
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
    h('h3', {}, 'Удалить аккаунт'),
    h(
      'p',
      {},
      nova
        ? 'Аккаунт и его данные в облаке удалятся через неделю. Всё это время удаление можно отменить на сайте. На этом компьютере всё останется.'
        : 'Аккаунт и его данные в облаке удалятся навсегда. На этом компьютере всё останется.',
    ),
    removing
      ? form(
          () => void run(page, () => call<Result>('accountDeleteCode', fromMail.value)),
          fromMail,
          h('button', { class: 'btn', disabled: busy }, 'Подтвердить удаление'),
          button('Передумал', () => void run(page, () => call<Result>('accountDeleteCode', '')), 'quiet'),
        )
      : (nova ? !hasPassword : external)
        ? button('Удалить аккаунт', remove) : form(remove, confirm, h('button', { class: 'btn', disabled: busy }, 'Удалить аккаунт')),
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

  const never = p.never.length
    ? section('Никогда не сохранять', group(...p.never.map((n) => row(n, '', trash(`Убрать ${n}`, () => void call('passwordAllow', n))))))
    : null;
  return blocks([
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
  ], [], [never]);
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
