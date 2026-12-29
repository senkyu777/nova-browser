import type { DownloadInfo } from '../../shared/types';
import { $, h, icon, type IconName } from '../shared/dom';
import { call, dayLabel, onChange, sizeLabel, watchPrefs } from '../shared/page';

const list = h('div');
const clear = h('button', { class: 'btn', onclick: () => void call('clear') }, 'Очистить список');
$('#root').append(h('div', { class: 'head' }, h('h1', {}, 'Загрузки'), clear), list);

const status = (d: DownloadInfo): string => {
  const size = d.total ? `${sizeLabel(d.received)} из ${sizeLabel(d.total)}` : sizeLabel(d.received);
  switch (d.state) {
    case 'progress':
      return size;
    case 'paused':
      return `Приостановлено, ${size}`;
    case 'done':
      return `${sizeLabel(d.received)}, ${dayLabel(d.time).toLowerCase()}`;
    case 'cancelled':
      return 'Отменено';
    case 'failed':
      return 'Не удалось загрузить';
    case 'blocked':
      return 'Остановлено: возможно, файл опасен. По данным Google Safe Browsing';
  }
};

function row(d: DownloadInfo): HTMLElement {
  const button = (name: IconName, label: string, action: string): HTMLElement =>
    h('button', { class: 'ib', title: label, 'aria-label': label, onclick: () => void call('action', d.id, action) }, icon(name));
  const active = d.state === 'progress' || d.state === 'paused';
  const text = [
    h('div', { class: 'name' }, d.name),
    h('div', { class: 'hint line' }, status(d)),
    active ? h('progress', d.total ? { max: d.total, value: d.received } : {}) : null,
  ];
  return h(
    'div',
    { class: d.state === 'done' ? 'item hover' : 'item' },
    icon(d.state === 'blocked' ? 'warn' : 'file'),
    d.state === 'done'
      ? h('button', { class: 'open', onclick: () => void call('action', d.id, 'open') }, ...text)
      : h('div', { class: 'grow' }, ...text),
    ...(d.state === 'progress' ? [button('pause', 'Приостановить', 'pause')] : []),
    ...(d.state === 'paused' ? [button('play', 'Продолжить', 'resume')] : []),
    ...(d.state === 'done' ? [button('folder', 'Показать в папке', 'folder')] : []),
    active ? button('close', 'Отменить', 'cancel') : button('close', 'Убрать из списка', 'remove'),
  );
}

async function render(): Promise<void> {
  const items = await call<DownloadInfo[]>('list');
  clear.hidden = !items.length;
  list.replaceChildren(
    ...(items.length ? items.map(row) : [h('p', { class: 'empty' }, 'Здесь появятся файлы, которые вы скачаете.')]),
  );
}

onChange((topic) => {
  if (topic === 'downloads') void render();
});
watchPrefs();
void render();
