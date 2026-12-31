import { DOWNLOAD_KINDS, kindOf, type DownloadKind, type DownloadView } from '../../shared/downloads';
import { $, h, icon } from '../shared/dom';
import { DownloadRows } from '../shared/downloads';
import { call, dayLabel, onChange, watchPrefs } from '../shared/page';

const rows = new DownloadRows({ action: (id, action) => call('action', id, action), picture: (id) => call('picture', id) }, true);
let items: DownloadView[] = [];
let kind: DownloadKind | '' = '';
let drawn = '';

const search = h('input', { class: 'field', type: 'search', placeholder: 'Поиск в загрузках', 'aria-label': 'Поиск в загрузках' });
search.addEventListener('input', () => render());
const clear = h('button', { class: 'btn', title: 'Файлы на диске останутся', onclick: () => void call('clear') }, 'Очистить список');
const folder = h('button', { class: 'btn', onclick: () => void call('folder') }, icon('folder'), 'Папка');
const kinds = h('div', { class: 'kinds', role: 'group', 'aria-label': 'Вид файлов' });
const list = h('div', { class: 'days' });
$('#root').append(h('div', { class: 'head' }, h('h1', {}, 'Загрузки'), search, folder, clear), kinds, list);

function filters(): void {
  const count = (k: DownloadKind | ''): number => items.filter((d) => !k || kindOf(d.name) === k).length;
  const all: [DownloadKind | '', string][] = [['', 'Все'], ...Object.entries(DOWNLOAD_KINDS).map(([k, v]) => [k as DownloadKind, v.title] as [DownloadKind, string]), ['other', 'Другое']];
  const shown = all.filter(([k]) => count(k) > 0);
  if (!shown.some(([k]) => k === kind)) kind = '';
  kinds.hidden = shown.length < 3;
  const focused = (document.activeElement as HTMLElement | null)?.dataset.kind;
  kinds.replaceChildren(
    ...shown.map(([k, title]) =>
      h(
        'button',
        {
          class: k === kind ? 'kind on' : 'kind',
          'aria-pressed': k === kind,
          'data-kind': k,
          onclick: () => {
            kind = k;
            render();
          },
        },
        title,
        h('span', {}, String(count(k))),
      ),
    ),
  );
  if (focused !== undefined) kinds.querySelector<HTMLElement>(`[data-kind="${focused}"]`)?.focus();
}

function render(): void {
  const words = search.value.trim().toLowerCase();
  const hits = items.filter((d) => (!kind || kindOf(d.name) === kind) && (!words || `${d.name} ${d.url}`.toLowerCase().includes(words)));
  rows.keep(new Set(items.map((d) => d.id)));
  const groups = new Map<string, HTMLElement[]>();
  for (const d of hits) {
    const title = d.state === 'progress' || d.state === 'paused' ? 'Скачивается' : dayLabel(d.time);
    groups.set(title, [...(groups.get(title) ?? []), rows.row(d)]);
  }
  // Идущие загрузки всегда первые, остальные уже отсортированы по времени.
  const order = [...groups.entries()].sort(([a], [b]) => Number(b === 'Скачивается') - Number(a === 'Скачивается'));
  // Пока состав прежний, строки меняются на месте и страница не дёргается.
  const key = JSON.stringify([kind, order.map(([title, els]) => [title, els.map((e) => e.dataset.id)]), items.length > 0]);
  if (key === drawn) return;
  drawn = key;
  clear.hidden = search.hidden = !items.length;
  filters();
  list.replaceChildren(
    ...(order.length
      ? order.map(([title, els]) => h('section', {}, h('h2', {}, title), h('div', { class: 'group' }, ...els)))
      : [h('p', { class: 'empty' }, items.length ? 'Ничего не найдено.' : 'Здесь появятся файлы, которые вы скачаете.')]),
  );
}

async function load(): Promise<void> {
  items = await call<DownloadView[]>('list');
  render();
}

/** Файл могли удалить или перенести в Проводнике. */
async function check(): Promise<void> {
  rows.missing = new Set(await call<number[]>('missing'));
  if (document.visibilityState === 'visible') void call('seen');
  await load();
}

onChange((topic) => {
  if (topic === 'downloads') void load();
});
addEventListener('focus', () => void check());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void check();
});
watchPrefs();
void check();
