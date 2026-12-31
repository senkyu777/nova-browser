import type { DownloadView } from '../../shared/downloads';
import type { UiState } from '../../shared/types';
import { $, h, icon } from '../shared/dom';
import { DownloadRows } from '../shared/downloads';
import { call, command } from './api';
import { place, type Popovers } from './popovers';

/** Последние загрузки в окне у кнопки. */
export class DownloadPanel {
  private readonly button = $('#downloads');
  private readonly pop = $('#dl-pop');
  private readonly rows = new DownloadRows({ action: (id, action) => call('download', id, action), picture: (id) => call('downloadPicture', id) }, false);
  private readonly list = h('div', { class: 'dl-list' });
  private drawn = '-';
  private summary = '';

  constructor(private readonly pops: Popovers) {
    this.button.append(h('span', { class: 'news' }));
    this.button.addEventListener('click', () => void this.open());
    this.pop.append(
      h('h2', {}, 'Загрузки'),
      this.list,
      h('hr', {}),
      h(
        'button',
        {
          class: 'row',
          onclick: () => {
            pops.close();
            command('downloads');
          },
        },
        icon('download'),
        h('span', { class: 'grow' }, 'Все загрузки'),
        h('span', { class: 'side' }, 'Ctrl+J'),
      ),
    );
  }

  private async open(): Promise<void> {
    if (this.pops.current === 'dl-pop') return this.pops.close();
    this.rows.missing = new Set(await call<number[]>('downloadMissing'));
    await this.load();
    this.pops.open('dl-pop');
    place(this.pop, this.button);
    void call('downloadSeen');
  }

  update(s: UiState): void {
    const { active, progress, fresh } = s.downloads;
    const { classList, style } = this.button;
    classList.toggle('busy', active > 0);
    classList.toggle('fresh', fresh > 0 && !active);
    style.setProperty('--done', String(Math.max(6, progress * 100)));
    const title = active ? `Загрузки: скачивается ${active}, готово ${Math.round(progress * 100)}%` : fresh ? 'Загрузки: файл скачан' : 'Загрузки (Ctrl+J)';
    if (this.button.title !== title) this.button.title = title;
    if (this.pops.current !== 'dl-pop') return;
    const key = JSON.stringify(s.downloads);
    // Размер меняется чаще, чем сводка: пока что-то качается, список свежий всегда.
    if (key === this.summary && !active) return;
    this.summary = key;
    void this.load();
    if (fresh) void call('downloadSeen');
  }

  private async load(): Promise<void> {
    const items = await call<DownloadView[]>('downloadList');
    this.rows.keep(new Set(items.map((d) => d.id)));
    const els = items.map((d) => this.rows.row(d));
    const key = items.map((d) => d.id).join();
    if (key === this.drawn) return;
    this.drawn = key;
    this.list.replaceChildren(...(els.length ? els : [h('p', { class: 'none' }, 'Здесь появятся файлы, которые вы скачаете.')]));
  }
}
