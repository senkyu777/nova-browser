import { GLASS } from '../../shared/glass';
import { SPEED_NAMES, SPEED_TEXT, speedOf, speedPatch } from '../../shared/speed';
import type { Settings } from '../../shared/types';
import { h, toggle } from '../shared/dom';
import { loads, miniWindow, sleepLabel, sleepOptions } from '../shared/mini';
import { call } from '../shared/page';
import { choice, group, note, row, section, type Child, type Page } from './ui';

/** Что можно выключить ради скорости. Рядом пример: он сразу показывает, что поменялось. */
export function optimize(page: Page): Child[] {
  const { settings: s } = page.view;
  const change = (patch: Partial<Settings>): void => void call('update', patch);
  const now = speedOf(s);
  const example = miniWindow(s);

  /** part: часть примера, которая подсвечивается, пока мышь или фокус на строке. */
  const item = (title: string, saves: string, hint: string, control: HTMLElement, part = ''): HTMLElement => {
    const el = row(title, hint, control);
    el.querySelector('.grow > div')!.append(h('span', { class: 'saves' }, saves));
    const show = (on: boolean) => (): void => {
      if (on && part) example.dataset.show = part;
      else delete example.dataset.show;
    };
    for (const [event, on] of [['pointerenter', true], ['pointerleave', false], ['focusin', true], ['focusout', false]] as const) el.addEventListener(event, show(on));
    return el;
  };
  const pick = (label: string, value: string, options: [string, string][], save: (v: string) => void): HTMLElement => {
    const el = h('select', { class: 'field', 'aria-label': label }, ...options.map(([v, text]) => h('option', { value: v, selected: v === value }, text)));
    el.addEventListener('change', () => save(el.value));
    return el;
  };
  const flag = (key: 'animations' | 'splash' | 'homeMusic', title: string): HTMLElement => toggle(s[key], title, (on) => change({ [key]: on }));
  const { background: b } = s;

  return [
    section(
      'Готовые наборы',
      h('p', {}, 'Меняют сразу всё, что ниже. Темы, вкладки, защита и аккаунт остаются прежними.'),
      h(
        'div',
        { class: 'levels', role: 'radiogroup', 'aria-label': 'Готовые наборы' },
        ...SPEED_NAMES.map((name) =>
          choice(now === name, () => change(speedPatch(name, s)), [h('strong', {}, SPEED_TEXT[name].title), h('div', { class: 'hint' }, SPEED_TEXT[name].text)]),
        ),
      ),
      now ? null : note('Сейчас настройки свои.'),
    ),
    section(
      'Что можно выключить',
      h(
        'div',
        { class: 'tune' },
        group(
          item('Засыпание вкладок', 'память', 'Чем раньше вкладка засыпает, тем больше памяти свободно. При возврате страница загрузится заново. «Сразу»: как только открыли другую.', pick('Когда вкладки засыпают', String(s.sleepAfter), sleepOptions.map((m) => [String(m), sleepLabel(m)]), (v) => change({ sleepAfter: Number(v) })), 'sleep'),
          item('Фон главной', 'процессор', 'Живые звёзды рисуются всё время, пока открыта главная. Картинка и цвет темы почти ничего не тратят.', pick('Фон главной', b.kind, [['sky', 'Живые звёзды'], ['preset', 'Картинка'], ['theme', 'Цвет темы'], ...(b.kind === 'photo' ? ([['photo', 'Ваше фото']] as [string, string][]) : [])], (v) => change({ background: { ...b, kind: v as typeof b.kind, stars: false } })), 'sky'),
          item('Визуализер', 'процессор', 'Полосы на вкладке, пока играет музыка.', toggle(s.visualizer.on, 'Визуализер', (on) => change({ visualizer: { ...s.visualizer, on } })), 'music'),
          item('Песня на главной', 'процессор', 'Обложка, слова и полосы, если главная открыта, пока играет музыка.', flag('homeMusic', 'Песня на главной'), 'sky'),
          s.style === 'glass'
            ? item('Прозрачное стекло', 'видеокарта', 'Размытие под панелями. Работает, пока под стеклом что-то движется.', toggle(s.glass.clear > 20, 'Прозрачное стекло', (on) => change({ glass: on ? GLASS : { clear: 0, blur: 0 } })), 'glass')
            : null,
          item('Анимации', 'процессор', 'Меню, вкладки, звёзды и визуализер. Без них всё появляется сразу.', flag('animations', 'Анимации')),
          item('Заставка при запуске', 'время', 'Без неё окно готово раньше примерно на 2 секунды.', flag('splash', 'Заставка при запуске')),
        ),
        h('div', { class: 'example' }, h('b', {}, 'Пример'), example, loads(s)),
      ),
    ),
  ];
}
