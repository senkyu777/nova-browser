import type { Suggestion } from '../../shared/types';
import { $, h, icon, type IconName } from './dom';
import { call } from './page';

const ICONS: Record<Suggestion['type'], IconName> = {
  search: 'search',
  recent: 'history',
  url: 'globe',
  history: 'history',
  bookmark: 'star',
};

/** Подсказки под строкой поиска. Появляются только после ввода или нажатия на строку. */
export class Suggest {
  private readonly box = $('#recent');
  private items: Suggestion[] = [];
  private index = -1;
  private request = 0;

  constructor(
    private readonly input: HTMLInputElement,
    private readonly open = (value: string): void => void call('navigate', value),
  ) {
    input.addEventListener('input', () => void this.load());
    input.addEventListener('pointerdown', () => void this.load());
    input.addEventListener('blur', () => this.hide());
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.hide();
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const n = this.items.length;
      if (!n) void this.load();
      else if (e.key === 'ArrowDown') this.select((this.index + 1) % n);
      else this.select(this.index <= 0 ? n - 1 : this.index - 1);
    });
  }

  /** Выбранная подсказка, или null, если нужно взять введённый текст. */
  get picked(): string | null {
    return this.items[this.index]?.value ?? null;
  }

  private hide(): void {
    this.request++;
    this.items = [];
    this.index = -1;
    this.box.hidden = true;
  }

  private select(index: number): void {
    this.index = index;
    [...this.box.children].forEach((el, i) => el.setAttribute('aria-selected', String(i === index)));
  }

  private async load(): Promise<void> {
    const id = ++this.request;
    const items = await call<Suggestion[]>('suggest', this.input.value);
    if (id !== this.request) return;
    this.hide();
    if (!items.length) return;
    const mine = this.request;
    this.draw(items);
    const more = await call<Suggestion[]>('hints', this.input.value);
    // Пока сервер думал, человек мог уже выбрать строку или набрать дальше.
    if (mine === this.request && more.length && this.index < 0) this.draw(more);
  }

  private draw(items: Suggestion[]): void {
    this.items = items;
    this.box.hidden = false;
    this.box.replaceChildren(...items.map((s) => this.row(s)));
  }

  private row(s: Suggestion): HTMLElement {
    const forget = (e: Event): void => {
      e.stopPropagation();
      void call('forgetSearch', s.title).then(() => this.load());
    };
    return h(
      'div',
      {
        role: 'option',
        onpointerdown: (e: Event) => e.preventDefault(),
        onclick: () => this.open(s.value),
      },
      icon(ICONS[s.type]),
      h('span', { class: 'text' }, s.title),
      s.type === 'recent' &&
        h(
          'button',
          {
            type: 'button',
            title: 'Удалить из истории поиска',
            'aria-label': 'Удалить из истории поиска',
            tabindex: -1,
            onclick: forget,
          },
          icon('close'),
        ),
    );
  }
}
