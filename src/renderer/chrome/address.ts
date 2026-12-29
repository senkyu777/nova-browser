import type { Suggestion, UiState } from '../../shared/types';
import { $, h, icon, type IconName } from '../shared/dom';
import { call } from './api';
import type { Popovers } from './popovers';

const SUGGEST_ICONS: Record<Suggestion['type'], IconName> = {
  search: 'search',
  recent: 'history',
  url: 'globe',
  history: 'history',
  bookmark: 'star',
};

/** Адресная строка с подсказками. */
export class AddressBar {
  private readonly box = $('#address');
  private readonly input = $<HTMLInputElement>('#address-input');
  private readonly view = $('#address-view');
  private readonly list = $('#suggest');
  private items: Suggestion[] = [];
  private selected = 0;
  private request = 0;
  private typed = false;
  private state: UiState | null = null;

  constructor(private readonly pops: Popovers) {
    this.input.addEventListener('focus', () => {
      this.input.value = this.state?.url ?? '';
      this.input.select();
      // Пустая строка сразу предлагает недавние запросы.
      if (!this.input.value) void this.suggest();
    });
    // Первое нажатие выделяет адрес целиком, а не ставит курсор.
    this.input.addEventListener('pointerdown', (e) => {
      if (document.activeElement === this.input) return;
      e.preventDefault();
      this.input.focus();
    });
    this.input.addEventListener('blur', () => this.reset());
    addEventListener('blur', () => this.input.blur());
    this.input.addEventListener('input', () => {
      this.typed = true;
      void this.suggest();
    });
    this.input.addEventListener('keydown', (e) => this.onKey(e));
  }

  update(state: UiState): void {
    const moved = this.state?.activeId !== state.activeId || this.state?.url !== state.url;
    this.state = state;
    if (moved && !(this.typed && document.activeElement === this.input)) this.paint();
  }

  focus(): void {
    if (document.activeElement === this.input) this.input.select();
    else this.input.focus();
  }

  private paint(): void {
    const url = this.state?.url ?? '';
    this.input.value = url;
    this.box.classList.toggle('viewing', url !== '');
    if (!url) return;
    const parts = /^([a-z]+:\/\/)([^/?#]*)(.*)$/i.exec(url);
    if (!parts) {
      this.view.textContent = url;
      return;
    }
    const [, scheme, host, rest] = parts;
    const web = /^https?:/.test(scheme!);
    let path = rest === '/' ? '' : rest!;
    try {
      path = decodeURI(path);
    } catch {
      /* оставляем адрес как есть */
    }
    this.view.replaceChildren(
      ...(scheme === 'http://' ? [h('span', { class: 'insecure' }, 'Не защищено')] : []),
      ...(web ? [] : [scheme!]),
      h('b', {}, web ? host!.replace(/^www\./, '') : host!),
      path,
    );
  }

  private reset(): void {
    this.typed = false;
    this.request++;
    this.closeList();
    this.paint();
  }

  private closeList(): void {
    this.items = [];
    if (this.pops.current === 'suggest') this.pops.close();
  }

  private async suggest(): Promise<void> {
    const id = ++this.request;
    const items = await call<Suggestion[]>('suggest', this.input.value);
    if (id !== this.request) return;
    if (!items.length) return this.closeList();
    this.selected = this.input.value ? 0 : -1;
    this.draw(items);
    const more = await call<Suggestion[]>('hints', this.input.value);
    // Пока сервер думал, человек мог уже выбрать строку стрелками.
    if (id === this.request && more.length && this.selected <= 0) this.draw(more);
  }

  private draw(items: Suggestion[]): void {
    this.items = items;
    const { left, width } = this.box.getBoundingClientRect();
    this.list.style.cssText = `left:${left}px;width:${width}px;top:88px`;
    this.list.replaceChildren(
      ...items.map((s, i) =>
        h(
          'button',
          {
            class: 'row',
            role: 'option',
            tabindex: -1,
            onpointerdown: (e: Event) => e.preventDefault(),
            onclick: () => this.go(s.value),
            onpointermove: () => this.select(i, false),
          },
          icon(SUGGEST_ICONS[s.type]),
          h('span', { class: 'grow' }, s.title),
          s.type === 'history' || s.type === 'bookmark'
            ? h('span', { class: 'side' }, s.value.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, ''))
            : null,
          s.type === 'recent'
            ? h('span', {
                class: 'forget',
                title: 'Удалить из истории поиска',
                onclick: (e: Event) => {
                  e.stopPropagation();
                  void call('forgetSearch', s.title).then(() => this.suggest());
                },
              }, icon('close'))
            : null,
        ),
      ),
    );
    this.select(this.selected, false);
    this.pops.open('suggest');
  }

  private select(index: number, fill: boolean): void {
    this.selected = index;
    [...this.list.children].forEach((el, i) => {
      el.classList.toggle('sel', i === index);
      el.setAttribute('aria-selected', String(i === index));
    });
    const s = this.items[index];
    if (fill && s) this.input.value = s.value.replace(/^\?/, '');
  }

  private onKey(e: KeyboardEvent): void {
    if (e.key === 'Enter' && !this.input.value.trim()) return;
    if (e.key === 'Enter') {
      const picked = this.items[this.selected];
      this.go(picked && this.typed && this.selected > 0 ? picked.value : this.input.value);
    } else if (e.key === 'Escape') {
      if (this.typed) {
        this.reset();
        this.input.value = this.state?.url ?? '';
        this.input.select();
      } else void call('focusPage');
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && this.items.length) {
      e.preventDefault();
      this.typed = true;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const from = this.selected < 0 && step < 0 ? 0 : this.selected;
      this.select((from + step + this.items.length) % this.items.length, true);
    }
  }

  private go(value: string): void {
    if (!value.trim()) return;
    this.input.blur();
    void call('navigate', value);
  }
}
