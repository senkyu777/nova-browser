import type { AccountBadge, UiState } from '../../shared/types';
import { $, h, icon } from '../shared/dom';
import { call, command } from './api';
import { place, type Popovers } from './popovers';

const el = $('#account');
let photo = '';
let photoId = 0;
let drawn = '';
let email = '';
/** Обновляет «2 мин назад», пока меню открыто. */
let clock = 0;

const letter = (a: AccountBadge): string => [...a.nick.trim()][0]?.toUpperCase() ?? 'N';
const face = (a: AccountBadge): HTMLElement => (photo && photoId ? h('img', { class: 'face', src: photo, alt: '' }) : h('span', { class: 'face', 'aria-hidden': 'true' }, letter(a)));

function ago(at: number): string {
  const min = Math.floor((Date.now() - at) / 60_000);
  if (min < 1) return 'только что';
  if (min < 60) return `${min} мин назад`;
  const hours = Math.floor(min / 60);
  return hours < 24 ? `${hours} ч назад` : `${Math.floor(hours / 24)} дн назад`;
}

function status(a: AccountBadge): string {
  if (a.status === 'expired') return 'Сеанс закончился, войдите снова';
  if (a.status === 'waking') return 'Сервер просыпается, это до минуты';
  if (a.status === 'busy') return 'Синхронизация…';
  if (a.status === 'offline') return 'Нет связи';
  if (a.status === 'error') return 'Синхронизация не удалась, причина в настройках';
  return a.lastSync ? `Синхронизировано ${ago(a.lastSync)}` : 'Синхронизации ещё не было';
}

/** Кнопка на панели. */
export function drawAccount(state: UiState, pops: Popovers): void {
  const { account: a } = state;
  el.hidden = !a;
  if (!a) return;
  if (a.photo !== photoId) {
    photoId = a.photo;
    if (!a.photo) photo = '';
    else
      void call<string>('accountPhoto').then((src) => {
        if (photoId !== a.photo) return;
        photo = src;
        drawn = '';
        drawAccount({ ...state, account: a }, pops);
      });
  }
  if (!a.signedIn) email = '';
  const key = JSON.stringify([a.signedIn, a.nick, photo.length, a.photo, a.status === 'expired']);
  if (key !== drawn) {
    drawn = key;
    el.replaceChildren(a.signedIn ? face(a) : icon('user'));
    el.classList.toggle('expired', a.status === 'expired');
    el.title = a.signedIn ? `Аккаунт${a.nick ? `: ${a.nick}` : ''}` : 'Войти в аккаунт';
    el.setAttribute('aria-label', el.title);
  }
  if (pops.current === 'account-pop') {
    if (a.signedIn) renderAccount(a, pops);
    else pops.close();
  }
}

export function openAccount(state: UiState, pops: Popovers): void {
  const { account: a } = state;
  if (!a) return;
  if (!a.signedIn || a.status === 'expired') return command('account');
  email = '';
  pops.open('account-pop');
  renderAccount(a, pops);
  // Ник и фото могли поменять на сайте.
  void call('accountLook');
}

function renderAccount(a: AccountBadge, pops: Popovers): void {
  const box = $('#account-pop');
  const action = (ico: Parameters<typeof icon>[0], text: string, run: () => void, disabled = false): HTMLElement =>
    h('button', { class: 'row', disabled, onclick: run }, icon(ico), h('span', { class: 'grow' }, text));
  const leave = (run: () => void) => (): void => {
    pops.close();
    run();
  };
  const eye = h(
    'button',
    {
      class: 'ib',
      title: email ? 'Скрыть почту' : 'Показать почту',
      'aria-label': email ? 'Скрыть почту' : 'Показать почту',
      onclick: () => {
        if (email) {
          email = '';
          return renderAccount(a, pops);
        }
        void call<string>('accountEmail').then((x) => {
          email = x;
          renderAccount(a, pops);
        });
      },
    },
    icon(email ? 'hide' : 'eye'),
  );
  const focused = box.contains(document.activeElement) ? document.activeElement?.getAttribute('aria-label') : null;
  box.replaceChildren(
    h(
      'div',
      { class: 'who' },
      face(a),
      h('div', { class: 'grow' }, h('h2', {}, a.nick || 'Без ника'), h('div', { class: 'mail' }, h('span', {}, email || '••••••••'), eye)),
    ),
    h('p', { role: 'status', class: a.status === 'offline' || a.status === 'error' ? 'state bad' : 'state' }, status(a)),
    ...(a.deleteAt
      ? [
          h('div', { class: 'confirm' }, `Аккаунт удалится ${new Date(a.deleteAt).toLocaleDateString('ru', { day: 'numeric', month: 'long' })}. `,
            h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: leave(() => void call('accountSite')) }, 'Отменить на сайте'))),
        ]
      : []),
    action('reload', 'Синхронизировать сейчас', () => void call('accountSync'), a.status === 'busy' || a.status === 'waking'),
    action('edit', 'Изменить профиль', leave(() => command('account'))),
    ...(a.nova ? [action('globe', 'Кабинет на сайте', leave(() => void call('accountSite')))] : []),
    h('hr'),
    action('close', 'Выйти', leave(() => void call('accountLeave'))),
  );
  place(box, el);
  if (focused) [...box.querySelectorAll<HTMLElement>('.mail .ib')].at(0)?.focus();
  clearTimeout(clock);
  clock = window.setTimeout(() => {
    if (pops.current === 'account-pop') renderAccount(a, pops);
  }, 30_000);
}
