import type { AccountDevice } from '../../shared/types';
import { confirmDialog } from '../shared/confirm';
import { h } from '../shared/dom';
import { call, dayLabel, timeLabel } from '../shared/page';
import { button, group, iconButton, note, row, section, unfold, type Child, type Page } from './ui';

type Result = { ok: boolean; text: string };

/** Столько весит самое большое фото, которое примет сервер. */
const PICTURE_MAX = 60 * 1024;
const SIDE = 256;

let said: Result | null = null;
let busy = false;
/** Открыто поле ника. */
let editing = false;
let emailShown = false;
let devices: AccountDevice[] | string | null = null;
let asked = false;

/** Квадрат 256×256 из середины картинки, сжатый до нужного веса. null: это не картинка. */
async function square(file: File): Promise<string | null> {
  const image = await createImageBitmap(file).catch(() => null);
  if (!image?.width || !image.height) return null;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIDE;
  const g = canvas.getContext('2d')!;
  g.imageSmoothingQuality = 'high';
  const side = Math.min(image.width, image.height);
  g.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, SIDE, SIDE);
  image.close();
  for (const quality of [0.9, 0.8, 0.65, 0.5, 0.3]) {
    const url = canvas.toDataURL('image/webp', quality);
    if ((url.length - url.indexOf(',') - 1) * 0.75 <= PICTURE_MAX) return url;
  }
  return null;
}

/** Круглая аватарка, а без фото первая буква ника. */
export const face = (avatar: string, nick: string): HTMLElement =>
  avatar ? h('img', { class: 'face', src: avatar, alt: '' }) : h('span', { class: 'face', 'aria-hidden': 'true' }, [...nick.trim()][0]?.toUpperCase() ?? 'N');

/** Фото, ник, почта и состояние. rest: строки под ними. */
export function profile(page: Page, ...rest: Child[]): HTMLElement {
  const { account: a } = page.view;
  const turn = (on: boolean): void => {
    editing = on;
    said = null;
    page.render();
    if (on) document.querySelector<HTMLElement>('.hero + .form .field')?.focus();
  };
  const [state, when] = a.waking
    ? ['busy', 'Сервер просыпается, это до минуты']
    : a.busy
      ? ['busy', 'Синхронизация…']
      : a.error
        ? ['bad', a.error]
        : a.lastSync
          ? ['', `Синхронизировано ${dayLabel(a.lastSync).toLowerCase()} в ${timeLabel(a.lastSync)}`]
          : ['off', 'Синхронизации ещё не было'];
  const save = async (nick: string | null, avatar?: string | null): Promise<void> => {
    if (busy) return;
    busy = true;
    said = { ok: true, text: 'Сохраняю…' };
    page.render();
    try {
      said = await call<Result>('accountProfile', nick ?? undefined, avatar === undefined ? '' : avatar);
      if (said.ok) editing = false;
    } finally {
      busy = false;
    }
    await page.refresh();
  };
  const nick = h('input', { class: 'field', type: 'text', placeholder: 'Ник', 'aria-label': 'Ник', autocomplete: 'off', spellcheck: 'false', 'data-keep': '' });
  // Пока человек печатает, defaultValue помогает отличить его правку от прежнего ника.
  nick.defaultValue = a.nick;
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true });
  file.addEventListener('change', () => {
    const picked = file.files?.[0];
    if (!picked) return;
    void square(picked).then((url) => {
      if (url) return save(null, url);
      said = { ok: false, text: 'Этот файл не похож на картинку. Подойдёт PNG, JPEG или WebP' };
      page.render();
      return undefined;
    });
  });
  const card = section(
    'Профиль',
    a.deleteAt
      ? h(
          'div',
          { class: 'news', role: 'alert' },
          h('b', {}, `Аккаунт удалится ${dayOf(a.deleteAt)}`),
          h('p', {}, 'До этого дня удаление можно отменить в кабинете на сайте. Данные на этом компьютере останутся в любом случае.'),
          button('Отменить удаление на сайте', () => void call('accountSite'), 'primary'),
        )
      : null,
    h(
      'div',
      { class: 'hero' },
      h('div', { class: 'photo' }, face(a.avatar, a.nick || a.email), file, iconButton('camera', a.avatar ? 'Сменить фото' : 'Добавить фото', () => file.click())),
      h(
        'div',
        { class: 'grow' },
        h('div', { class: 'nick' }, h('b', {}, a.nick || 'Аккаунт Nova'), editing ? null : iconButton('edit', 'Изменить ник', () => turn(true))),
        h(
          'div',
          { class: 'mail' },
          h('span', {}, emailShown ? a.email : '••••••••'),
          iconButton(emailShown ? 'hide' : 'eye', emailShown ? 'Скрыть почту' : 'Показать почту', () => {
            emailShown = !emailShown;
            page.render();
          }),
        ),
        h('div', { class: `state ${state}`, role: 'status' }, when),
      ),
      button('Синхронизировать', () => void call('accountSync'), 'primary'),
    ),
    editing
      ? h(
          'form',
          {
            class: 'form',
            onsubmit: (e: Event) => {
              e.preventDefault();
              void save(nick.value);
            },
          },
          nick,
          h('button', { class: 'btn primary', disabled: busy }, 'Сохранить'),
          a.avatar ? button('Убрать фото', () => void save(null, null)) : null,
          button('Отмена', () => turn(false), 'quiet'),
        )
      : null,
    said ? note(said.text, !said.ok) : editing ? note('Ник до 32 символов. Он одинаковый в Nova и на сайте, фото тоже.') : null,
    ...rest,
  );
  card.classList.add('me');
  return card;
}

export const dayOf = (at: number): string => new Date(at).toLocaleDateString('ru', { day: 'numeric', month: 'long' });

/** «Россия» вместо RU. */
const country = (code: string): string => {
  try {
    return /^[A-Z]{2}$/.test(code) ? (new Intl.DisplayNames('ru', { type: 'region' }).of(code) ?? code) : code;
  } catch {
    return code;
  }
};

const FEW_DEVICES = 2;
let allDevices = false;

/** Где открыт аккаунт. */
export function deviceList(page: Page): HTMLElement {
  const load = async (): Promise<void> => {
    devices = await call<AccountDevice[] | string>('accountDevices');
    page.render();
  };
  if (!asked) {
    asked = true;
    void load();
  }
  const end = (d: AccountDevice): void => {
    void confirmDialog({
      title: `Выйти на устройстве «${d.device}»?`,
      text: 'Синхронизация там остановится, пока вы не войдёте снова. Закладки и пароли на том компьютере останутся.',
      keep: 'Отмена',
      go: 'Выйти там',
    }).then(async (ok) => {
      if (!ok) return;
      const problem = await call<string | null>('accountDeviceEnd', d.id);
      if (problem) devices = problem;
      else await load();
      page.render();
    });
  };
  return section(
    'Где открыт аккаунт',
    devices === null
      ? h('p', {}, 'Загружается…')
      : typeof devices === 'string'
        ? note(devices, true)
        : group(
            // Своё устройство и последнее из остальных, прочие по кнопке.
            ...(allDevices ? devices : devices.slice(0, FEW_DEVICES)).map((d) =>
              row(
                d.device,
                [country(d.country), d.seen ? `${dayLabel(d.seen)} в ${timeLabel(d.seen)}` : ''].filter(Boolean).join(', '),
                d.current ? h('span', { class: 'badge' }, 'Это устройство') : button('Выйти', () => end(d)),
                'window',
              ),
            ),
          ),
    h(
      'div',
      { class: 'form', style: 'margin-top:12px' },
      Array.isArray(devices) && devices.length > FEW_DEVICES
        ? unfold(allDevices, `Показать ещё ${devices.length - FEW_DEVICES}`, () => {
            allDevices = !allDevices;
            page.render();
          })
        : null,
      button('Обновить список', () => void load(), 'quiet'),
    ),
    note('Если какое-то устройство вам незнакомо, выйдите на нём и смените пароль.'),
  );
}

/** Другой человек или выход: прежний список уже чужой. */
export function forgetDevices(): void {
  devices = null;
  asked = allDevices = false;
  said = null;
  editing = emailShown = false;
}
