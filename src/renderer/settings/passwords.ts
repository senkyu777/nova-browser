import type { LoginInfo } from '../../shared/types';
import { confirmDialog } from '../shared/confirm';
import { h, toggle } from '../shared/dom';
import { call } from '../shared/page';
import { blocks, button, form, group, iconButton, input, note, row, section, trash, type Child, type Page } from './ui';

/** Показанный пароль прячется сам. */
const SHOWN_MS = 30_000;

let shown: { id: string; password: string } | null = null;
let hiding = 0;
let filter = '';
let addNote = '';
let copiedId = '';
let problem = '';
let busy = false;
/** Без аккаунта: человек нажал «Показать список». */
let refused = false;

function hide(): void {
  clearTimeout(hiding);
  shown = null;
}

/** Доступ закрылся: на странице не должно остаться ничего из открытого. */
function forget(): void {
  hide();
  filter = '';
  copiedId = '';
}

async function work(page: Page, run: () => Promise<string | null>): Promise<void> {
  if (busy) return;
  busy = true;
  problem = '';
  page.render();
  try {
    problem = (await run()) ?? '';
  } finally {
    busy = false;
    await page.refresh();
  }
}

export function passwords(page: Page): Child[] {
  const { settings: s, passwords: p } = page.view;
  if (!p.until) forget();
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
    section('Сохранённые пароли', ...(p.until ? opened(page) : closed(page))),
    section(
      'Как это защищено',
      h('p', {}, 'Пароли зашифрованы, ключ защищает Windows. Код из письма нужен, чтобы их увидеть, скопировать или открыть список. На сайтах они подставляются без кода.'),
      h('p', {}, 'Это защищает от того, кто сел за ваш компьютер, но не от вируса под вашей учётной записью Windows. Пока вы отошли, другой человек может и войти на сайт, где пароль подставляется сам. Поэтому уходя блокируйте Windows: Win + L.'),
      h('p', {}, 'Если почта открыта в этом же браузере, письмо увидит и тот, кто за ним сидит. Лучше читать код на телефоне.'),
    ),
  ]);
}

/** Пока код не введён, видно только количество. */
function closed(page: Page): Child[] {
  const { passwords: p, account: a } = page.view;
  if (!p.count && !p.neverCount) return [h('p', {}, 'Пока пусто.')];
  const total = group(
    row(
      `Сохранено паролей: ${p.count}`,
      p.neverCount ? `Сайтов, где Nova не предлагает сохранить: ${p.neverCount}` : 'Сайты и логины скрыты.',
      p.asked
        ? null
        : h(
            'button',
            {
              class: 'btn',
              type: 'button',
              disabled: busy,
              onclick: () => {
                refused = !a.signedIn;
                if (refused) page.render();
                else void work(page, () => call<string | null>('passwordAsk'));
              },
            },
            busy ? 'Отправляю письмо…' : 'Показать список',
          ),
    ),
  );
  if (!a.signedIn) {
    return [
      total,
      refused
        ? h(
            'div',
            { role: 'status', style: 'margin-top:14px' },
            h('p', {}, 'Чтобы увидеть пароли, нужен код из письма, а письмо приходит на почту аккаунта Nova. Войдите в аккаунт или создайте его: сохранённые пароли останутся на месте.'),
            button('Войти в аккаунт', () => (location.hash = '#account'), 'primary'),
          )
        : null,
    ];
  }
  if (!p.asked) return [total, note(problem, true)];
  const code = input('Код из письма');
  code.inputMode = 'numeric';
  code.maxLength = 12;
  code.placeholder = '000000';
  return [
    total,
    h('p', {}, `Мы отправили код на ${a.email}. Он действует 10 минут. Лучше открыть письмо на телефоне.`),
    form(
      () => void work(page, () => call<string | null>('passwordCode', code.value)),
      code,
      h('button', { class: 'btn primary', disabled: busy }, 'Показать список'),
      button('Отправить ещё раз', () => void work(page, () => call<string | null>('passwordAsk')), 'quiet'),
      button('Отмена', () => ((problem = ''), void call('passwordHide').then(() => page.refresh())), 'quiet'),
    ),
    note(problem, true),
  ];
}

const clock = (until: number): string => {
  const left = Math.max(0, Math.ceil((until - Date.now()) / 1000));
  return `Список открыт ещё ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
};

function opened(page: Page): Child[] {
  const { passwords: p } = page.view;
  const search = h('input', { class: 'field', type: 'search', placeholder: 'Найти сайт', 'aria-label': 'Найти пароль' });
  search.value = filter;
  search.addEventListener('input', () => {
    filter = search.value;
    page.render();
  });
  const time = h('span', { role: 'timer' }, clock(p.until));
  // Идёт только само время, страница при этом не перерисовывается.
  const tick = setInterval(() => (time.isConnected ? (time.textContent = clock(p.until)) : clearInterval(tick)), 1000);
  const found = p.list.filter((l) => l.host.toLowerCase().includes(filter.trim().toLowerCase()));
  return [
    h('div', { class: 'form open-until' }, time, button('Скрыть сейчас', () => void call('passwordHide').then(() => page.refresh()))),
    p.list.length > 5 ? h('div', { class: 'form' }, search) : null,
    found.length ? group(...found.map((l) => login(page, l))) : h('p', {}, p.list.length ? 'Ничего не нашлось.' : 'Пока пусто.'),
    ...(p.never.length ? [h('h3', {}, 'Никогда не сохранять'), group(...p.never.map((n) => row(n, '', trash(`Убрать ${n}`, () => void call('passwordAllow', n)))))] : []),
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
      h('div', { class: 'hint' }, l.username || 'Без логина', h('span', { class: 'secret' }, open ? shown!.password : '••••••••')),
    ),
    iconButton(open ? 'hide' : 'eye', open ? `Скрыть пароль ${l.host}` : `Показать пароль ${l.host} ${l.username}`, () => {
      hide();
      if (open) return page.render();
      void call<string>('passwordReveal', l.id).then((password) => {
        if (!password) return void page.refresh();
        shown = { id: l.id, password };
        hiding = window.setTimeout(() => {
          hide();
          page.render();
        }, SHOWN_MS);
        page.render();
      });
    }),
    iconButton(copiedId === l.id ? 'check' : 'copy', `Скопировать пароль ${l.host} ${l.username}`, () => {
      void call<boolean>('passwordCopy', l.id).then((ok) => {
        if (!ok) return void page.refresh();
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
