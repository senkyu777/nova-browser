import type { Bookmark } from '../../shared/types';
import { $, h, icon, siteIcon } from '../shared/dom';
import { call, onChange, watchPrefs } from '../shared/page';

const search = h('input', { class: 'field', type: 'search', placeholder: 'Найти в закладках', 'aria-label': 'Найти в закладках' });
const list = h('div');
type Shown = Bookmark & { letter: string };
let bookmarks: Shown[] = [];
let editing = 0;

$('#root').append(h('div', { class: 'head' }, h('h1', {}, 'Закладки'), search), list);

function editor(b: Bookmark): HTMLElement {
  const input = h('input', { class: 'field grow', value: b.title, 'aria-label': 'Название закладки' });
  const finish = (save: boolean): void => {
    editing = 0;
    if (save && input.value.trim()) void call('rename', b.id, input.value);
    render();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
  requestAnimationFrame(() => input.select());
  return h('div', { class: 'item' }, input, h('button', { class: 'btn', onclick: () => finish(true) }, 'Сохранить'));
}

function render(): void {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = bookmarks.filter((b) => words.every((w) => `${b.title} ${b.url}`.toLowerCase().includes(w)));
  search.hidden = !bookmarks.length;
  if (!shown.length) {
    list.replaceChildren(
      h(
        'p',
        { class: 'empty' },
        bookmarks.length ? 'Ничего не нашлось.' : 'Чтобы сохранить страницу, нажмите на звезду в адресной строке или Ctrl+D.',
      ),
    );
    return;
  }
  list.replaceChildren(
    ...shown.map((b) =>
      b.id === editing
        ? editor(b)
        : h(
            'div',
            { class: 'item hover' },
            siteIcon(b.favicon, b.letter),
            h(
              'button',
              {
                class: 'open',
                onclick: (ev: MouseEvent) => void call('open', b.url, ev.ctrlKey),
                onauxclick: (ev: MouseEvent) => void (ev.button === 1 && call('open', b.url, true)),
              },
              h('div', { class: 'name' }, b.title),
              h('div', { class: 'hint line' }, b.url),
            ),
            h(
              'button',
              {
                class: 'ib',
                title: 'Переименовать',
                'aria-label': 'Переименовать',
                onclick: () => {
                  editing = b.id;
                  render();
                },
              },
              icon('edit'),
            ),
            h(
              'button',
              { class: 'ib', title: 'Удалить закладку', 'aria-label': 'Удалить закладку', onclick: () => void call('remove', b.id) },
              icon('trash'),
            ),
          ),
    ),
  );
}

async function load(): Promise<void> {
  bookmarks = await call<Shown[]>('list');
  render();
}

search.addEventListener('input', render);
onChange((topic) => {
  if (topic === 'bookmarks') void load();
});
watchPrefs();
void load();
