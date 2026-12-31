import { h } from '../shared/dom';
import { call, dayLabel, timeLabel } from '../shared/page';
import { button, group, note, row, section, type Child, type Page } from './ui';

let asked = false;

export function about(page: Page): Child[] {
  const { version, update: u } = page.view;
  // Страницу открыли: заодно проверяем, если давно не проверяли.
  if (!asked) {
    asked = true;
    void call('updateCheck', true);
  }
  const busy = u.status === 'checking' || u.status === 'downloading';
  const checked = u.checkedAt ? ` Проверено ${dayLabel(u.checkedAt).toLowerCase()} в ${timeLabel(u.checkedAt)}.` : '';
  const status = {
    off: 'Эта сборка не обновляется сама: в ней не задан репозиторий на GitHub. Новую версию можно поставить установщиком.',
    idle: 'Нажмите «Проверить», чтобы узнать, есть ли новая версия.',
    checking: 'Проверяю…',
    latest: `Это последняя версия.${checked}`,
    available: `Вышла версия ${u.version}.`,
    downloading: `Скачиваю версию ${u.version}: ${u.progress}%. Можно работать дальше.`,
    ready: `Версия ${u.version} скачана. Nova закроется на минуту и откроется с теми же вкладками. Недописанный текст на страницах может пропасть.`,
  }[u.status];
  const action =
    u.status === 'off'
      ? null
      : u.status === 'ready'
        ? button('Перезапустить и обновить', () => void call('updateRestart'), 'primary')
        : u.status === 'available' || u.status === 'downloading'
          ? h('button', { class: 'btn primary', type: 'button', disabled: busy, onclick: () => void call('updateDownload') }, 'Обновить')
          : h('button', { class: 'btn', type: 'button', disabled: busy, onclick: () => void call('updateCheck', false) }, 'Проверить');
  return [
    section(
      'О Nova',
      group(row(`Nova ${version.app}`, status, action)),
      group(row('Пройти знакомство заново', 'Шаги первого запуска покажут ваши нынешние настройки. Сами они ничего не сбросят.', button('Открыть', () => void call('welcome')))),
      u.status === 'downloading' ? h('progress', { max: 100, value: u.progress, 'aria-label': 'Загрузка обновления' }) : null,
      u.error ? note(u.error, true) : null,
      u.status === 'ready' ? note('Если не перезапускать сейчас, обновление установится, когда вы сами закроете Nova.') : null,
      h('p', { class: 'note', style: 'margin-top:16px' }, `Chromium ${version.chromium}, Electron ${version.electron}.`),
    ),
  ];
}
