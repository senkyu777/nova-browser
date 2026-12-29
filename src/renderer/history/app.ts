import type { HistoryEntry } from '../../shared/types';
import { confirmDialog } from '../shared/confirm';
import { $, h, icon } from '../shared/dom';
import { call, dayLabel, onChange, timeLabel, watchPrefs } from '../shared/page';

const search = h('input', { class: 'field', type: 'search', placeholder: 'Найти в истории', 'aria-label': 'Найти в истории' });
const list = h('div');
const clear = h('button', { class: 'btn' }, 'Удалить всё');
let request = 0;

$('#root').append(h('div', { class: 'head' }, h('h1', {}, 'История'), search, clear), list);

async function render(): Promise<void> {
  const id = ++request;
  const entries = await call<HistoryEntry[]>('list', search.value);
  if (id !== request) return;
  clear.hidden = !entries.length && !search.value;
  if (!entries.length) {
    list.replaceChildren(
      h('p', { class: 'empty' }, search.value ? 'Ничего не нашлось.' : 'Здесь появятся страницы, которые вы откроете.'),
    );
    return;
  }
  const out: HTMLElement[] = [];
  let day = '';
  for (const e of entries) {
    const label = dayLabel(e.time);
    if (label !== day) {
      day = label;
      out.push(h('h3', {}, label));
    }
    out.push(
      h(
        'div',
        { class: 'item hover' },
        h('span', { class: 'time' }, timeLabel(e.time)),
        h(
          'button',
          {
            class: 'open',
            onclick: (ev: MouseEvent) => void call('open', e.url, ev.ctrlKey),
            onauxclick: (ev: MouseEvent) => void (ev.button === 1 && call('open', e.url, true)),
          },
          h('div', { class: 'name' }, e.title || e.url),
          h('div', { class: 'hint line' }, e.url),
        ),
        h(
          'button',
          { class: 'ib', title: 'Удалить из истории', 'aria-label': 'Удалить из истории', onclick: () => void call('remove', e.id) },
          icon('close'),
        ),
      ),
    );
  }
  list.replaceChildren(...out);
}

search.addEventListener('input', () => void render());
clear.addEventListener('click', async () => {
  const ok = await confirmDialog({
    title: 'Удалить всю историю?',
    text: 'Вернуть её будет нельзя.',
    keep: 'Отмена',
    go: 'Удалить',
  });
  if (ok) await call('clear');
});
onChange((topic) => {
  if (topic === 'history') void render();
});
watchPrefs();
void render();
