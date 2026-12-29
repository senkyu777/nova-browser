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

export const row = (title: string, hint: string, control: HTMLElement | null): HTMLElement =>
  h(
    'div',
    { class: 'item' },
    h('div', { class: 'grow' }, h('div', {}, title), hint ? h('div', { class: 'hint' }, hint) : null),
    control,
  );

export const note = (text: string, bad = false): HTMLElement | null =>
  text ? h('p', { class: bad ? 'note bad' : 'note', role: 'status' }, text) : null;

export const iconButton = (name: IconName, label: string, run: () => void): HTMLElement =>
  h('button', { class: 'ib', type: 'button', title: label, 'aria-label': label, onclick: run }, icon(name));

export const trash = (label: string, run: () => void): HTMLElement => iconButton('trash', label, run);

export const button = (text: string, run: () => void, kind = ''): HTMLButtonElement =>
  h('button', { class: `btn ${kind}`, type: 'button', onclick: run }, text);

export const group = (...children: Child[]): HTMLElement => h('div', { class: 'group' }, ...children);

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
