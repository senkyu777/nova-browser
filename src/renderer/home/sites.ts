import type { TopSite } from '../../shared/types';
import { $, h, icon } from '../shared/dom';
import { call } from '../shared/page';

/** Плитки сайтов, на которые заходят чаще всего. */
export class Sites {
  private readonly box = $('#sites');
  private shown = '';

  async load(on: boolean): Promise<void> {
    const list = on ? await call<TopSite[]>('sites') : [];
    // Та же подборка не перерисовывается: иначе плитки появлялись бы заново.
    const key = JSON.stringify(list);
    if (key === this.shown) return;
    const first = !this.shown;
    this.shown = key;
    this.box.hidden = !list.length;
    this.box.classList.toggle('still', !first);
    this.box.replaceChildren(...list.map((s, i) => this.tile(s, i)));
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
    const hide = h(
      'button',
      { class: 'hide', type: 'button', title: 'Убрать с главной', 'aria-label': `Убрать ${site.name} с главной`, onclick: () => void call('hideSite', site.name) },
      icon('close'),
    );
    const el = h('div', { class: 'site' }, link, hide);
    el.style.setProperty('--i', String(index));
    return el;
  }
}
