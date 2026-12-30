import type { Suggestion, UiState } from '../../shared/types';
import { $, h, icon, siteIcon, type IconName } from '../shared/dom';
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
  /** Что набрал сам человек, без дописанного. */
  private text = '';
  /** Для какого текста показан список: он приходит чуть позже ввода. */
  private shownFor = '';
  /** Новая вкладка: курсор уже здесь, а список ждёт первой буквы. */
  private quiet = false;
  private state: UiState | null = null;

  constructor(private readonly pops: Popovers) {
    this.input.addEventListener('focus', () => {
      this.input.value = this.quiet ? '' : (this.state?.url ?? '');
      this.input.select();
      this.text = '';
      // Пустая строка сразу предлагает недавние запросы.
      if (!this.input.value && !this.quiet) void this.suggest();
      this.quiet = false;
    });
    // Первое нажатие выделяет адрес целиком, а не ставит курсор.
    this.input.addEventListener('pointerdown', (e) => {
      if (document.activeElement === this.input) {
        if (!this.input.value && !this.items.length) void this.suggest();
        return;
      }
      e.preventDefault();
      this.input.focus();
    });
    this.input.addEventListener('blur', () => this.reset());
    addEventListener('blur', () => this.input.blur());
    this.input.addEventListener('input', (e) => {
      const { inputType, isComposing } = e as InputEvent;
      this.typed = true;
      this.text = this.input.value;
      // Стирают или правят середину: дописывать нельзя, иначе лишнее не убрать.
      const atEnd = this.input.selectionStart === this.text.length;
      void this.suggest(atEnd && !isComposing && !inputType?.startsWith('delete'));
    });
    this.input.addEventListener('keydown', (e) => this.onKey(e));
  }

  update(state: UiState): void {
    const moved = this.state?.activeId !== state.activeId || this.state?.url !== state.url;
    this.state = state;
    const here = document.activeElement === this.input;
    if (!moved || (this.typed && here)) return;
    this.paint();
    if (here) this.input.select();
  }

  /** fresh: открыта новая вкладка, прежний адрес не нужен. */
  focus(fresh = false): void {
    if (fresh) {
      this.reset();
      this.quiet = true;
      this.input.blur();
    }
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

  private async suggest(complete = false): Promise<void> {
    const id = ++this.request;
    const { text } = this;
    const items = await call<Suggestion[]>('suggest', text, complete);
    if (id !== this.request) return;
    this.shownFor = text;
    if (!items.length) return this.closeList();
    this.selected = text ? 0 : -1;
    this.draw(items);
    const fill = items[0]?.fill;
    if (fill && this.input.value === text) {
      this.input.value = fill;
      this.input.setSelectionRange(text.length, fill.length);
    }
    const more = await call<Suggestion[]>('hints', text, complete);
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
          s.icon ? siteIcon(s.icon, '') : icon(SUGGEST_ICONS[s.type]),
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
      // Список ещё не успел за вводом: открываем то, что набрано.
      const picked = this.typed && this.shownFor === this.text ? this.items[this.selected] : undefined;
      this.go(picked?.value ?? this.input.value);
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
