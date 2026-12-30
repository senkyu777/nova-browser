import type { Suggestion } from '../../shared/types';
import { $, h, icon, siteIcon, type IconName } from './dom';
import { call } from './page';

const ICONS: Record<Suggestion['type'], IconName> = {
  search: 'search',
  recent: 'history',
  url: 'globe',
  history: 'history',
  bookmark: 'star',
};

/**
 * Подсказки под строкой поиска. Появляются только после ввода или нажатия на строку.
 * complete: дописывать набранное до привычного адреса.
 */
export class Suggest {
  private readonly box = $('#recent');
  private items: Suggestion[] = [];
  private index = -1;
  private request = 0;

  constructor(
    private readonly input: HTMLInputElement,
    private readonly open = (value: string): void => void call('navigate', value),
    private readonly complete = false,
  ) {
    input.addEventListener('input', (e) => {
      const { inputType, isComposing } = e as InputEvent;
      // Прежний выбор относится к прежнему тексту.
      this.index = -1;
      const atEnd = input.selectionStart === input.value.length;
      void this.load(this.complete && atEnd && !isComposing && !inputType?.startsWith('delete'));
    });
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

  private async load(complete = false): Promise<void> {
    const id = ++this.request;
    const text = this.input.value;
    const items = await call<Suggestion[]>('suggest', text, complete);
    if (id !== this.request) return;
    this.hide();
    if (!items.length) return;
    const mine = this.request;
    this.draw(items);
    const fill = items[0]?.fill;
    if (fill && this.input.value === text) {
      this.input.value = fill;
      this.input.setSelectionRange(text.length, fill.length);
      this.select(0);
    }
    const first = this.index;
    const more = await call<Suggestion[]>('hints', text, complete);
    // Пока сервер думал, человек мог уже выбрать строку или набрать дальше.
    if (mine !== this.request || !more.length || this.index !== first) return;
    this.draw(more);
    this.select(first);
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
      s.icon ? siteIcon(s.icon, '') : icon(ICONS[s.type]),
      h('span', { class: 'text' }, s.title),
      (s.type === 'history' || s.type === 'bookmark') &&
        h('span', { class: 'where' }, s.value.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')),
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
