import type { TopSite } from '../../shared/types';
import { $, h, icon, type IconName } from '../shared/dom';
import { still } from '../shared/motion';
import { call } from '../shared/page';

/** Плитки сайтов под строкой поиска. */
export class Sites {
  private readonly box = $('#sites');
  private shown = '';

  async load(on: boolean): Promise<void> {
    const list = on ? await call<TopSite[]>('sites') : [];
    // Та же подборка не перерисовывается: иначе плитки появлялись бы заново.
    const key = JSON.stringify([on, list]);
    if (key === this.shown) return;
    const first = !this.shown;
    this.shown = key;
    this.box.hidden = !on;
    this.box.classList.toggle('still', !first);
    this.box.replaceChildren(...list.map((s, i) => this.tile(s, i)), this.add(list.length));
  }

  private tile(site: TopSite, index: number): HTMLElement {
    const open = (newTab: boolean): void => void call('open', site.url, newTab);
    const link = h(
      'button',
      { class: 'open', type: 'button', title: site.url },
      h('span', { class: 'face' }, site.icon ? h('img', { src: site.icon, alt: '', draggable: 'false' }) : h('b', {}, site.name[0]!.toUpperCase())),
      h('span', { class: 'name' }, site.name),
    );
    link.addEventListener('click', (e) => open(e.ctrlKey));
    link.addEventListener('auxclick', (e) => {
      if (e.button === 1) open(true);
    });
    const small = (mark: IconName, title: string, cls: string, run: () => void): HTMLElement =>
      h('button', { class: `hide ${cls}`, type: 'button', title, 'aria-label': `${title}: ${site.name}`, onclick: run }, icon(mark));
    return this.place(
      index,
      '',
      link,
      small('edit', 'Изменить', 'edit', () => edit(site)),
      small('close', 'Убрать с главной', '', () => void call('removeSite', site.id)),
    );
  }

  private add(index: number): HTMLElement {
    return this.place(
      index,
      'add',
      h('button', { class: 'open', type: 'button', title: 'Добавить свой сайт', onclick: () => edit(null) }, h('span', { class: 'face' }, icon('plus')), h('span', { class: 'name' }, 'Добавить')),
    );
  }

  private place(index: number, cls: string, ...children: HTMLElement[]): HTMLElement {
    const el = h('div', { class: `site ${cls}`.trim() }, ...children);
    el.style.setProperty('--i', String(index));
    return el;
  }
}

/** Окно с названием и ссылкой. site: null, если плитка новая. */
function edit(site: TopSite | null): void {
  const url = h('input', { class: 'field', value: site?.url ?? '', placeholder: 'example.com', autocomplete: 'off', spellcheck: 'false' });
  const name = h('input', { class: 'field', value: site?.name ?? '', placeholder: 'Как подписать плитку', maxlength: 40, autocomplete: 'off' });
  const bad = h('p', { class: 'bad', role: 'alert' });
  for (const el of [url, name]) el.addEventListener('input', () => (bad.textContent = ''));
  const title = site ? 'Изменить плитку' : 'Новая плитка';
  const shut = (): void => {
    dialog.classList.add('closing');
    setTimeout(() => dialog.close(), still() ? 0 : 150);
  };
  const save = async (e: Event): Promise<void> => {
    e.preventDefault();
    const problem = await call<string | null>('putSite', site?.id ?? '', name.value, url.value);
    bad.textContent = problem ?? '';
    if (problem) url.focus();
    else shut();
  };
  const dialog = h(
    'dialog',
    { 'aria-label': title },
    h('h2', {}, title),
    h(
      'form',
      { onsubmit: (e: Event) => void save(e) },
      h('label', {}, 'Ссылка', url),
      h('label', {}, 'Название', name),
      bad,
      h('div', { class: 'actions' }, h('button', { class: 'btn', type: 'button', onclick: shut }, 'Отмена'), h('button', { class: 'btn primary' }, 'Сохранить')),
    ),
  );
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  (site ? name : url).select();
}
