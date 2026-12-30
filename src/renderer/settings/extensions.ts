import type { ExtensionInfo } from '../../shared/types';
import { h, icon, toggle } from '../shared/dom';
import { call } from '../shared/page';
import { blocks, button, group, note, section, trash, type Child, type Page } from './ui';

const SPONSORBLOCK = 'mnjggcdmjocbbbhaepdhchncahnbgone';

let message = '';
let bad = false;
let busy = false;

async function run(page: Page, method: string, done = '', ...args: string[]): Promise<void> {
  if (busy) return;
  busy = true;
  message = '';
  page.render();
  try {
    const answer = await call<string | null>(method, ...args);
    bad = method !== 'extensionUpdate' && Boolean(answer);
    message = answer === 'cancelled' ? '' : (answer ?? done);
  } finally {
    busy = false;
  }
  await page.refresh();
}

export function extensions(page: Page): Child[] {
  const list = page.view.extensions;
  const others = page.view.otherExtensions;
  const main = [
    section(
      'Расширения',
      h('p', {}, 'Nova запускает расширения Chrome. Работают не все: Electron поддерживает только часть их возможностей. О том, что не заработает, Nova скажет перед установкой.'),
      h(
        'div',
        { class: 'form' },
        button('Открыть Chrome Web Store', () => void call('extensionStore'), 'primary'),
        button('Загрузить из папки', () => void run(page, 'extensionFolder')),
        list.some((e) => e.source === 'store') ? button('Проверить обновления', () => void run(page, 'extensionUpdate')) : null,
      ),
      busy ? note('Подождите…') : note(message, bad),
      h(
        'p',
        { class: 'note' },
        'Расширение Edge ставится из распакованной папки: в ней должен лежать файл manifest.json. ',
        'Установленные в Edge расширения хранятся в папке %LocalAppData%\\Microsoft\\Edge\\User Data\\Default\\Extensions.',
      ),
    ),
    section('Установленные', ...(list.length ? list.map((e) => card(e)) : [h('p', {}, 'Пока ничего не установлено.')])),
  ];
  const elsewhere = others.length
    ? section(
        'С других ваших компьютеров',
        h('p', {}, 'Перед установкой Nova покажет разрешения.'),
        group(
          ...others.map((e) =>
            h(
              'div',
              { class: 'item' },
              icon('puzzle'),
              h('div', { class: 'grow name' }, e.name),
              button('Установить', () => void run(page, 'extensionInstall', '', e.id)),
              trash(`Убрать ${e.name} из списка`, () => void call('extensionForget', e.id)),
            ),
          ),
        ),
      )
    : null;
  const skipper = list.some((e) => e.id === SPONSORBLOCK)
    ? null
    : section(
        'Полезное',
        group(
          h(
            'div',
            { class: 'item' },
            icon('puzzle'),
            h(
              'div',
              { class: 'grow' },
              h('div', {}, 'SponsorBlock для YouTube'),
              h('div', { class: 'hint' }, 'Сам пропускает рекламу, которую автор вставил в ролик. Работает на роликах, где зрители отметили такие места. Проверено в Nova.'),
            ),
            button('Установить', () => void run(page, 'extensionInstall', '', SPONSORBLOCK)),
          ),
        ),
      );
  return blocks([...main, skipper], [elsewhere]);
}

function card(e: ExtensionInfo): HTMLElement {
  const act = (method: string, ...args: unknown[]) => () => void call(method, e.id, ...args);
  return h(
    'div',
    { class: 'group extension' },
    h(
      'div',
      { class: 'item' },
      e.icon ? h('img', { src: e.icon, alt: '' }) : icon('puzzle'),
      h(
        'div',
        { class: 'grow' },
        h('div', { class: 'name' }, e.name),
        h('div', { class: 'hint' }, `Версия ${e.version}. ${e.source === 'store' ? 'Из Chrome Web Store.' : `Из папки ${e.path}`}`),
        e.description ? h('div', { class: 'hint' }, e.description) : null,
        e.error ? note(e.error, true) : null,
        !e.error && e.useless ? note(e.useless, true) : null,
      ),
      toggle(e.enabled, `Включить ${e.name}`, (on) => void call('extensionEnable', e.id, on)),
      trash(`Удалить ${e.name}`, act('extensionRemove')),
    ),
    e.pending
      ? h(
          'div',
          { class: 'item' },
          h('div', { class: 'grow' }, h('div', {}, `Версия ${e.pending.version} просит больше`), h('div', { class: 'hint' }, `${e.pending.warnings.join('. ')}.`)),
          button('Разрешить и обновить', act('extensionApprove')),
        )
      : null,
    h(
      'details',
      {},
      h('summary', {}, 'Разрешения'),
      e.warnings.length ? h('ul', {}, ...e.warnings.map((w) => h('li', {}, w))) : h('p', {}, 'Особых разрешений нет.'),
      e.limits.length ? h('p', {}, `Не работают в Nova: ${e.limits.join(', ')}.`) : null,
    ),
    e.options && e.enabled && !e.error ? h('div', { class: 'item' }, button('Настройки расширения', act('extensionOptions'))) : null,
  );
}
