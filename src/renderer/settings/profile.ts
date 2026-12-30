import type { AccountDevice } from '../../shared/types';
import { confirmDialog } from '../shared/confirm';
import { h } from '../shared/dom';
import { call, dayLabel, timeLabel } from '../shared/page';
import { button, group, note, row, section, type Page } from './ui';

type Result = { ok: boolean; text: string };

/** Столько весит самое большое фото, которое примет сервер. */
const PICTURE_MAX = 60 * 1024;
const SIDE = 256;

let said: Result | null = null;
let busy = false;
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

export function profile(page: Page): HTMLElement {
  const { account: a } = page.view;
  const save = async (nick: string | null, avatar?: string | null): Promise<void> => {
    if (busy) return;
    busy = true;
    said = { ok: true, text: 'Сохраняю…' };
    page.render();
    try {
      said = await call<Result>('accountProfile', nick ?? undefined, avatar === undefined ? '' : avatar);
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
  return section(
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
      { class: 'profile' },
      face(a.avatar, a.nick || a.email),
      h(
        'div',
        { class: 'grow' },
        h(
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
        ),
        h(
          'div',
          { class: 'form', style: 'margin-top:8px' },
          file,
          button(a.avatar ? 'Другое фото' : 'Выбрать фото', () => file.click()),
          a.avatar ? button('Убрать фото', () => void save(null, null), 'quiet') : null,
        ),
      ),
    ),
    said ? note(said.text, !said.ok) : note('Ник до 32 символов. Фото обрежется до квадрата и сожмётся само. Они одинаковые в Nova и на сайте.'),
  );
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
    if (d.current) return void call('accountLeave');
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
            ...devices.map((d) =>
              row(
                d.device,
                [d.current ? 'Это устройство' : '', country(d.country), d.seen ? `${dayLabel(d.seen)} в ${timeLabel(d.seen)}` : ''].filter(Boolean).join(', '),
                button('Выйти', () => end(d)),
              ),
            ),
          ),
    h('div', { class: 'form', style: 'margin-top:12px' }, button('Обновить список', () => void load(), 'quiet')),
    note('Если какое-то устройство вам незнакомо, выйдите на нём и смените пароль.'),
  );
}

/** Другой человек или выход: прежний список уже чужой. */
export function forgetDevices(): void {
  devices = null;
  asked = false;
  said = null;
}
