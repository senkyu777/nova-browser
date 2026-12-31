import type { SettingsView } from '../../shared/types';
import { h, icon, type IconName } from '../shared/dom';

export type Child = HTMLElement | string | null;

/** То, что разделы настроек получают от страницы. */
export interface Page {
  view: SettingsView;
  /** Перерисовать с теми же данными. */
  render(): void;
  /** Заново получить данные и перерисовать. */
  refresh(): Promise<void>;
}

export const section = (title: string, ...children: Child[]): HTMLElement =>
  h('section', {}, h('h2', {}, title), ...children);

/** Подпись блока с линией, которая тает к краям. */
export const divider = (title: string): HTMLElement => h('div', { class: 'divider' }, h('span', {}, title));

export const BLOCKS = ['Основные', 'Дополнительные', 'Прочее'] as const;

/** Содержимое раздела: главное сверху, редко нужное внизу. Пустые блоки не показываются. */
export const blocks = (main: Child[], more: Child[] = [], rest: Child[] = []): Child[] => {
  const full = (list: Child[]): boolean => list.some((c) => c !== null);
  return [
    ...main,
    ...(full(more) ? [divider(BLOCKS[1]), ...more] : []),
    ...(full(rest) ? [divider(BLOCKS[2]), ...rest] : []),
  ];
};

/** Карточка, которую можно выбрать: тема, стиль, уровень защиты, режим. */
export const choice = (on: boolean, pick: () => void, children: Child[], kind = ''): HTMLButtonElement =>
  h(
    'button',
    { class: `level ${kind}`.trim(), type: 'button', role: 'radio', 'aria-checked': String(on), onclick: pick },
    ...children,
    h('span', { class: 'tick', 'aria-hidden': 'true' }, icon('check')),
  );

/** mark: значок в цветной плашке слева. */
export const row = (title: string, hint: string, control: HTMLElement | null, mark?: IconName): HTMLElement =>
  h(
    'div',
    { class: 'item' },
    mark ? h('span', { class: 'mark' }, icon(mark)) : null,
    h('div', { class: 'grow' }, h('div', {}, title), hint ? h('div', { class: 'hint' }, hint) : null),
    control,
  );

export const note = (text: string, bad = false): HTMLElement | null =>
  text ? h('p', { class: bad ? 'note bad' : 'note', role: 'status' }, text) : null;

export const iconButton = (name: IconName, label: string, run: () => void): HTMLElement =>
  h('button', { class: 'ib', type: 'button', title: label, 'aria-label': label, onclick: run }, icon(name));

/** Кнопка под коротким списком: открывает его целиком и сворачивает обратно. */
export const unfold = (open: boolean, text: string, flip: () => void): HTMLElement =>
  h('button', { class: 'more', type: 'button', 'aria-expanded': String(open), onclick: flip }, open ? 'Свернуть' : text, icon(open ? 'up' : 'down'));

export const trash = (label: string, run: () => void): HTMLElement => iconButton('trash', label, run);

export const button = (text: string, run: () => void, kind = ''): HTMLButtonElement =>
  h('button', { class: `btn ${kind}`, type: 'button', onclick: run }, text);

export const group = (...children: Child[]): HTMLElement => h('div', { class: 'group' }, ...children);

/** Поля с data-keep не очищаются, если страница обновилась во время ввода. */
export const input = (label: string, type = 'text', value = ''): HTMLInputElement =>
  h('input', { class: 'field', type, value, placeholder: label, 'aria-label': label, autocomplete: 'off', spellcheck: 'false', 'data-keep': '' });

export const form = (submit: () => void, ...children: Child[]): HTMLElement =>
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

/** Перерисовка не должна сбрасывать фокус и недописанный текст. skip: поле, о котором страница заботится сама. */
export function keepTyping(root: HTMLElement, replace: () => void, skip?: HTMLElement): void {
  const fields = (): (HTMLInputElement | HTMLTextAreaElement)[] =>
    [...root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input:not([type=file]), textarea')].filter((i) => i !== skip);
  const focused = document.activeElement;
  const label = focused === skip ? null : focused?.getAttribute('aria-label');
  // У карточек и ссылок подписи нет: возвращаем фокус на то же место по счёту.
  const alike = focused instanceof HTMLElement && focused !== skip && root.contains(focused) && !label ? `${focused.tagName}${focused.getAttribute('role') === 'radio' ? '[role=radio]' : ''}` : '';
  const place = alike ? [...root.querySelectorAll(alike)].indexOf(focused!) : -1;
  const drafts = new Map(fields().map((i) => [i.getAttribute('aria-label'), [i.value, i.defaultValue]]));
  replace();
  for (const i of fields()) {
    const [value, initial] = drafts.get(i.getAttribute('aria-label')) ?? ['', ''];
    // Ключи после отправки в поле не возвращаем, цвета хранит сам редактор.
    const keep = 'keep' in i.dataset || (i.type !== 'password' && i.type !== 'color');
    if (value !== initial && keep) i.value = value!;
  }
  if (label) root.querySelector<HTMLElement>(`[aria-label="${CSS.escape(label)}"]`)?.focus({ preventScroll: true });
  else if (place >= 0) root.querySelectorAll<HTMLElement>(alike)[place]?.focus({ preventScroll: true });
}

const siteNotes = new Map<string, string>();

/** Список сайтов: поле, кнопка «Добавить» и сами сайты с удалением. */
export function siteList(page: Page, o: { label: string; sites: string[]; add: (site: string) => Promise<string | null>; remove: (site: string) => void; forget: string }): Child[] {
  const site = h('input', { class: 'field', placeholder: 'example.com', 'aria-label': o.label });
  const add = (e: Event): void => {
    e.preventDefault();
    if (!site.value.trim()) return;
    void o.add(site.value).then((problem) => {
      siteNotes.set(o.label, problem ?? '');
      if (!problem) site.value = '';
      page.render();
    });
  };
  return [
    h('form', { class: 'form', onsubmit: add }, site, h('button', { class: 'btn' }, 'Добавить')),
    note(siteNotes.get(o.label) ?? '', true),
    o.sites.length ? group(...[...o.sites].sort().map((s) => row(s, '', trash(`${o.forget} ${s}`, () => o.remove(s))))) : null,
  ];
}

/** Поле ключа или пароля: сохранённое значение никогда не показывается. */
export function keyForm(o: {
  label: string;
  saved: boolean;
  busy: boolean;
  save: (key: string) => void;
}): HTMLElement {
  const input = h('input', {
    class: 'field',
    type: 'password',
    autocomplete: 'off',
    spellcheck: 'false',
    placeholder: o.saved ? 'Ключ сохранён. Введите новый, чтобы заменить' : 'Ключ API',
    'aria-label': o.label,
  });
  return h(
    'form',
    {
      class: 'form',
      onsubmit: (e: Event) => {
        e.preventDefault();
        if (input.value.trim() && !o.busy) o.save(input.value);
      },
    },
    input,
    h('button', { class: 'btn primary', disabled: o.busy }, 'Проверить и сохранить'),
    o.saved ? button('Удалить', () => o.save('')) : null,
  );
}
