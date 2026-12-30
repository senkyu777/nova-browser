import type { TwitchSettings } from '../../shared/types';
import { h, toggle } from '../shared/dom';
import { call } from '../shared/page';
import { button, group, note, row, section, type Page } from './ui';

let message = '';
let bad = false;
let busy = false;

const WAYS: Record<TwitchSettings['via'], string> = {
  address: 'Отдельный прокси',
  custom: 'Свой прокси из этого раздела',
  vpn: 'VPN',
  tor: 'Tor',
};

/** Качество на Twitch, которое урезали по стране. */
export function twitch(page: Page): HTMLElement {
  const { twitch: t, proxy } = page.view.settings;
  const save = async (patch: Partial<TwitchSettings>): Promise<void> => {
    message = (await call<string | null>('twitch', patch)) ?? '';
    bad = message !== '';
    await page.refresh();
  };
  const test = async (): Promise<void> => {
    if (busy) return;
    busy = true;
    message = 'Проверяю…';
    bad = false;
    page.render();
    try {
      const answer = await call<{ ok: boolean; text: string }>('twitchTest');
      message = answer.text;
      bad = !answer.ok;
    } finally {
      busy = false;
    }
    page.render();
  };
  // Чего нет, того и не предлагаем. Уже выбранное остаётся в списке: видно, что именно пропало.
  const has: Record<TwitchSettings['via'], boolean> = {
    address: true,
    custom: proxy.servers.custom !== null,
    vpn: proxy.vpn.list.length > 0,
    tor: proxy.tor.on && proxy.tor.accepted,
  };
  const via = h(
    'select',
    { class: 'field', 'aria-label': 'Через что узнавать качества Twitch' },
    ...(Object.keys(WAYS) as TwitchSettings['via'][])
      .filter((w) => has[w] || w === t.via)
      .map((w) => h('option', { value: w, selected: w === t.via }, has[w] ? WAYS[w] : `${WAYS[w]} (не настроено)`)),
  );
  via.addEventListener('change', () => void save({ via: via.value as TwitchSettings['via'] }));
  const address = h('input', { class: 'field', value: t.address, placeholder: 'socks5://203.0.113.5:1080', spellcheck: 'false', 'aria-label': 'Адрес прокси для Twitch' });
  return section(
    'Качество на Twitch',
    h('p', {}, 'В некоторых странах Twitch не показывает 1080p. Nova узнаёт список качеств через другую страну, а само видео загружает напрямую, поэтому скорость не падает.'),
    group(
      row('Полное качество на Twitch', 'Если прокси не ответит за 4 секунды, стрим откроется в обычном качестве.', toggle(t.on, 'Полное качество на Twitch', (on) => void save({ on }))),
      t.on ? row('Через что', 'Нужна страна, где Twitch ничего не ограничивает.', via) : null,
    ),
    t.on && t.via === 'address'
      ? h(
          'form',
          {
            class: 'form',
            onsubmit: (e: Event) => {
              e.preventDefault();
              void save({ address: address.value });
            },
          },
          address,
          h('button', { class: 'btn' }, 'Сохранить'),
          button('Проверить', () => void test()),
        )
      : t.on
        ? h('div', { class: 'form' }, button('Проверить', () => void test()))
        : null,
    note(message, bad),
    h(
      'p',
      { class: 'note' },
      'Ваш вход и cookie Twitch через прокси не отправляются, список запрашивается как для гостя. Поэтому 1440p, которое Twitch даёт только после входа, так не открыть, а перед стримом может быть реклама той страны.',
    ),
  );
}
