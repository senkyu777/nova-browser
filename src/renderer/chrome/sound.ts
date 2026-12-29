import type { TabInfo, UiState } from '../../shared/types';
import { $, h, icon, slider } from '../shared/dom';
import { call } from './api';
import { place, type Popovers } from './popovers';

let asked = 0;
let drawn = '';

const line = (t: TabInfo): HTMLElement => {
  const label = t.muted ? `Включить звук вкладки ${t.title}` : `Выключить звук вкладки ${t.title}`;
  return h(
    'div',
    { class: t.muted ? 'channel off' : 'channel' },
    h('button', { class: 'ib', title: t.muted ? 'Включить звук' : 'Выключить звук', 'aria-label': label, onclick: () => void call('mute', t.id) }, icon(t.muted ? 'mute' : 'sound')),
    slider(
      { label: t.title, value: t.volume, min: 0, max: 100, unit: '%' },
      (v) => void call('volume', t.id, v),
      (v) => void call('volume', t.id, v),
    ),
  );
};

/** Громкость выбранной вкладки, а под ней все остальные, где что-то играет. */
function render(s: UiState): void {
  const main = s.tabs.find((t) => t.id === asked) ?? s.tabs.find((t) => t.id === s.activeId)!;
  const others = s.tabs.filter((t) => t !== main && (t.audible || t.muted));
  // Пока двигают ползунок, перерисовывать нельзя: он выскользнет из-под указателя.
  const key = [main, ...others].map((t) => `${t.id} ${t.muted} ${t.title}`).join('\n');
  if (key === drawn) return;
  drawn = key;
  $('#sound-pop').replaceChildren(
    h('h2', {}, 'Громкость'),
    line(main),
    ...(others.length ? [h('hr'), h('p', {}, 'Ещё со звуком'), ...others.map(line)] : []),
  );
}

export function openSound(s: UiState, id: number, anchor: HTMLElement | undefined, pops: Popovers): void {
  asked = id;
  drawn = '';
  render(s);
  pops.open('sound-pop');
  if (anchor) place($('#sound-pop'), anchor);
  $('#sound-pop input').focus();
}

export function updateSound(s: UiState, pops: Popovers): void {
  if (pops.current === 'sound-pop') render(s);
}
