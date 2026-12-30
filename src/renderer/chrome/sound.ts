import type { TabInfo, TabMenuItem, UiState } from '../../shared/types';
import { $, h, icon, slider, toggle, type IconName } from '../shared/dom';
import { call } from './api';
import { place, type Popovers } from './popovers';

let asked = 0;
let drawn = '';

const line = (t: TabInfo, name: string): HTMLElement => {
  const label = t.muted ? `Включить звук вкладки ${t.title}` : `Выключить звук вкладки ${t.title}`;
  return h(
    'div',
    { class: t.muted ? 'channel off' : 'channel' },
    h('button', { class: 'ib', title: t.muted ? 'Включить звук' : 'Выключить звук', 'aria-label': label, onclick: () => void call('mute', t.id) }, icon(t.muted ? 'mute' : 'sound')),
    slider(
      { label: name, value: t.volume, min: 0, max: 100, unit: '%' },
      (v) => void call('volume', t.id, v),
      (v) => void call('volume', t.id, v),
    ),
  );
};

const remember = (t: TabInfo): HTMLElement =>
  h(
    'div',
    { class: 'row keep' },
    h('div', { class: 'grow' }, 'Запомнить для этого сайта', h('small', {}, t.site)),
    toggle(t.remembered, 'Запомнить громкость для этого сайта', (on) => void call('rememberVolume', t.id, on)),
  );

/** Громкость выбранной вкладки, а под ней все остальные, где что-то играет. */
function render(s: UiState): void {
  const main = s.tabs.find((t) => t.id === asked) ?? s.tabs.find((t) => t.id === s.activeId)!;
  const others = s.tabs.filter((t) => t !== main && (t.audible || t.muted));
  // Пока двигают ползунок, перерисовывать нельзя: он выскользнет из-под указателя.
  const key = [main, ...others].map((t) => `${t.id} ${t.muted} ${t.title} ${t.site} ${t.remembered}`).join('\n');
  if (key === drawn) return;
  drawn = key;
  $('#sound-pop .levels').replaceChildren(
    h('h2', {}, main.title),
    line(main, 'Громкость вкладки'),
    ...(main.site ? [remember(main)] : []),
    ...(others.length ? [h('p', {}, 'Ещё со звуком'), ...others.map((t) => line(t, t.title))] : []),
  );
}

const rowOf = (id: number, i: TabMenuItem, pops: Popovers): HTMLElement[] => [
  ...(i.line ? [h('hr')] : []),
  h(
    'button',
    {
      class: 'row',
      role: 'menuitem',
      disabled: i.off,
      'data-key': i.key,
      onclick: () => {
        pops.close();
        void call('tabAction', id, i.key);
      },
    },
    icon(i.icon as IconName),
    h('span', { class: 'grow' }, i.text),
  ),
];

/** Окно вкладки: громкость и всё, что с вкладкой можно сделать. */
export async function openTab(state: () => UiState | null, id: number, anchor: HTMLElement | undefined, pops: Popovers): Promise<void> {
  const items = await call<TabMenuItem[]>('tabMenu', id);
  const s = state();
  if (!s) return;
  asked = id;
  drawn = '';
  const pop = $('#sound-pop');
  pop.replaceChildren(h('div', { class: 'levels' }), h('hr'), h('div', { class: 'actions', role: 'menu' }, ...items.flatMap((i) => rowOf(id, i, pops))));
  render(s);
  pops.open('sound-pop');
  pop.scrollTop = 0;
  if (anchor) place(pop, anchor);
  $('#sound-pop input').focus({ preventScroll: true });
}

export function updateSound(s: UiState, pops: Popovers): void {
  if (pops.current !== 'sound-pop') return;
  // Вкладку закрыли, пока её окно открыто.
  if (s.tabs.some((t) => t.id === asked)) render(s);
  else pops.close();
}
