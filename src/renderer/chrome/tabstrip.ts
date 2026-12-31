import { EXIT_LABELS, countryName } from '../../shared/labels';
import { GROUP_HUES, type TabGroup, type TabInfo, type UiState } from '../../shared/types';
import { $, h, icon, siteIcon } from '../shared/dom';
import { cssColor } from '../shared/look';
import { still } from '../shared/motion';
import { call, command } from './api';

const MAX_WIDTH = 228;
const MIN_WIDTH = 44;
const NARROW = 74;
/** Закреплённая вкладка: один значок. */
const PIN_WIDTH = 42;
const LEAVE_MS = 200;
/** Столько вкладки едут на место, столько же в style.css. */
const MOVE_MS = 240;
const SPRING_MS = 460;
/** Вкладка у края полосы прокручивает её: ширина края и наибольший шаг за кадр. */
const EDGE = 48;
const EDGE_STEP = 14;
/** После закрытия крестиком ширина вкладок не меняется, пока мышь не ушла. Как часто это проверять. */
const HOLD_MS = 1500;
const DRAG_START = 5;
const CHIP_GAP = 6;

interface TabView {
  root: HTMLElement;
  ico: HTMLElement;
  title: HTMLElement;
  sound: HTMLElement;
  country: HTMLElement;
  eq: HTMLElement;
  /** Что сейчас нарисовано вместо значка: картинка или буква. */
  face: string | undefined;
}

export const groupColor = (g: TabGroup): string => `oklch(0.7 0.14 ${GROUP_HUES[g.color]})`;

/** Полоса вкладок. Все перемещения идут через transform, без пересчёта вёрстки. */
export class TabStrip {
  /** Правый щелчок по названию группы. */
  onEditGroup: (id: number) => void = () => {};
  /** Правый щелчок по вкладке. */
  onMenu: (id: number) => void = () => {};
  private readonly box = $('#tabs');
  private readonly plus = $('#new-tab');
  private readonly views = new Map<number, TabView>();
  private readonly chips = new Map<number, HTMLElement>();
  private groups = new Map<number, TabGroup>();
  private groupOf = new Map<number, number>();
  private order: number[] = [];
  /** Левый край каждой вкладки. */
  private readonly left = new Map<number, number>();
  private width = MAX_WIDTH;
  private pinned = new Set<number>();
  /** Ширина, с которой вкладку нарисовали в прошлый раз. */
  private readonly drawn = new Map<number, number>();
  private activeId = 0;
  private drag: { id: number; startX: number; scroll: number; x: number; offset: number; moved: boolean } | null = null;
  /** Следующий крестик остаётся под мышью: вкладки пока не расширяются. */
  private hold: number | null = null;
  /** Вкладку отпустили, но браузер ещё не подтвердил новый порядок. */
  private dropped = false;

  constructor() {
    new ResizeObserver(() => this.layout(false)).observe(this.box);
    this.box.addEventListener('pointerleave', () => this.release());
    this.box.addEventListener('wheel', (e) => (this.box.scrollLeft += e.deltaY || e.deltaX), { passive: true });
  }

  tab(id: number): HTMLElement | undefined {
    return this.views.get(id)?.root;
  }

  chip(group: number): HTMLElement | undefined {
    return this.chips.get(group);
  }

  update({ tabs, activeId, groups, split }: UiState): void {
    const first = this.views.size === 0;
    const ids = tabs.map((t) => t.id);
    for (const [id, view] of this.views) if (!ids.includes(id)) this.dismiss(id, view);
    this.groups = new Map(groups.map((g) => [g.id, g]));
    this.groupOf = new Map(tabs.map((t) => [t.id, t.group]));
    this.paintChips(tabs);
    this.pinned = new Set(tabs.filter((t) => t.pinned).map((t) => t.id));

    const fresh: TabView[] = [];
    for (const t of tabs) {
      let view = this.views.get(t.id);
      if (!view) {
        view = this.build(t.id);
        this.views.set(t.id, view);
        if (!first) {
          view.root.classList.add('enter');
          fresh.push(view);
        }
      }
      this.paint(view, t, t.id === activeId);
      view.root.classList.toggle('paired', split !== null && [split.left, split.right].includes(t.id));
    }

    if (this.drag?.moved || this.dropped) {
      // Во время перетаскивания порядком управляет указатель.
      this.order = [...this.order.filter((id) => ids.includes(id)), ...ids.filter((id) => !this.order.includes(id))];
    } else {
      this.order = ids;
    }
    this.layout(!first, fresh);
    if (activeId !== this.activeId) {
      this.activeId = activeId;
      this.reveal(activeId);
    }
  }

  private paintChips(tabs: TabInfo[]): void {
    for (const [id, el] of this.chips) {
      if (this.groups.has(id)) continue;
      el.remove();
      this.chips.delete(id);
    }
    for (const g of this.groups.values()) {
      let el = this.chips.get(g.id);
      if (!el) {
        el = h('button', { class: 'chip-group' });
        el.addEventListener('click', () => void call('group', g.id, { collapsed: !this.groups.get(g.id)?.collapsed }));
        el.addEventListener('contextmenu', () => this.onEditGroup(g.id));
        this.chips.set(g.id, el);
        this.box.append(el);
      }
      const count = tabs.filter((t) => t.group === g.id).length;
      const text = [g.name, g.collapsed ? String(count) : ''].filter(Boolean).join(' ');
      if (el.textContent !== text) el.textContent = text;
      el.style.setProperty('--g', groupColor(g));
      el.setAttribute('aria-expanded', String(!g.collapsed));
      const label = `Группа ${g.name || 'без названия'}, вкладок: ${count}`;
      el.setAttribute('aria-label', label);
      el.title = `${label}. Щелчок: ${g.collapsed ? 'развернуть' : 'свернуть'}, правый щелчок: изменить`;
    }
  }

  private build(id: number): TabView {
    const ico = h('span', { class: 'ico' });
    const title = h('span', { class: 'title' });
    const sound = h('button', { class: 'sound', tabindex: -1, hidden: true }, h('span', {}, icon('sound')), h('span', {}, icon('mute')));
    const country = h('span', { class: 'country', 'aria-hidden': 'true' });
    const eq = h('span', { class: 'eq', hidden: true, title: 'На этой вкладке включён эквалайзер' }, icon('equalizer'));
    const close = h('button', { class: 'x', title: 'Закрыть (Ctrl+W)', 'aria-label': 'Закрыть вкладку' }, icon('close'));
    const root = h(
      'div',
      { class: 'tab', role: 'tab', 'data-id': id },
      h('div', { class: 'body' }, h('span', { class: 'active' }), h('span', { class: 'hover' }), h('span', { class: 'aura' }), ico, title, country, eq, sound, close),
    );
    close.addEventListener('click', (e) => {
      // detail 0: нажали с клавиатуры. У последней вкладки справа держать нечего.
      if (e.detail && this.order.at(-1) !== id) this.keepWidth();
      command('close-tab', id);
    });
    sound.addEventListener('click', () => void call('mute', id));
    sound.addEventListener(
      'wheel',
      (e) => {
        // Иначе колесо заодно прокрутит полосу вкладок.
        e.stopPropagation();
        void call('volume', id, Math.max(0, Math.min(100, Number(sound.dataset.volume) - Math.sign(e.deltaY) * 5)));
      },
      { passive: true },
    );
    root.addEventListener('auxclick', (e) => {
      // Закреплённую средней кнопкой легко закрыть случайно.
      if (e.button === 1 && !this.pinned.has(id)) command('close-tab', id);
    });
    root.addEventListener('contextmenu', () => this.onMenu(id));
    const press = (e: PointerEvent): void => {
      if (e.button !== 0 || (e.target as Element).closest('button')) return;
      void call('activate', id);
      root.setPointerCapture(e.pointerId);
      this.drag = { id, startX: e.clientX, scroll: this.box.scrollLeft, x: e.clientX, offset: this.left.get(id) ?? 0, moved: false };
    };
    root.addEventListener('pointerdown', press);
    // Пока зажата другая кнопка мыши (например, боковая «Назад»), нажатие и отпускание левой
    // приходят как pointermove: pointerdown бывает только у первой кнопки, pointerup у последней.
    root.addEventListener('pointermove', (e) => {
      const held = (e.buttons & 1) !== 0;
      if (!this.drag) {
        if (held) press(e);
        return;
      }
      // Нажали вторую кнопку: вкладку сразу отпускаем. Иначе над страницей мышь перейдёт к ней,
      // и об отпускании левой кнопки панель уже не узнает: вкладка прилипла бы к мыши.
      if (held && e.button <= 0) return this.onDrag(e, root);
      if (root.hasPointerCapture(e.pointerId)) root.releasePointerCapture(e.pointerId);
      this.endDrag(root);
    });
    root.addEventListener('pointerup', () => this.endDrag(root));
    root.addEventListener('pointercancel', () => this.endDrag(root));
    this.box.append(root);
    return { root, ico, title, sound, country, eq, face: undefined };
  }

  private paint(v: TabView, t: TabInfo, active: boolean): void {
    v.root.setAttribute('aria-selected', String(active));
    v.root.classList.toggle('loading', t.loading);
    v.root.classList.toggle('asleep', t.asleep);
    v.root.classList.toggle('pinned', t.pinned);
    v.root.classList.toggle('proxied', t.exit !== '');
    const way = t.exit ? `${EXIT_LABELS[t.exit].short} ${t.country}`.trim() : '';
    if (v.country.textContent !== way) v.country.textContent = way;
    const group = this.groups.get(t.group);
    v.root.classList.toggle('grouped', group !== undefined);
    if (group) v.root.style.setProperty('--g', groupColor(group));
    if (v.title.textContent !== t.title) v.title.textContent = t.title;
    const hint = t.title + (t.exit ? ` (через ${EXIT_LABELS[t.exit].by}${t.country ? `, ${countryName(t.country)}` : ''})` : '') + (t.asleep ? ' (спит)' : '');
    if (v.root.title !== hint) v.root.title = hint;
    v.eq.hidden = !t.eq;
    const audible = t.audible || t.muted;
    v.sound.hidden = !audible;
    v.root.classList.toggle('sounding', audible);
    v.sound.classList.toggle('off', t.muted);
    if (audible) {
      const label = `${t.muted ? 'Включить' : 'Выключить'} звук вкладки`;
      v.sound.setAttribute('aria-label', label);
      v.sound.title = `${label}. Громкость ${t.volume}%: колесо мыши или правый щелчок`;
      v.sound.dataset.volume = String(t.volume);
    }
    const face = t.favicon ?? t.letter;
    if (v.face !== face) {
      v.face = face;
      v.ico.replaceChildren(siteIcon(t.favicon, t.letter), h('span', { class: 'spin' }));
    }
  }

  private dismiss(id: number, view: TabView): void {
    this.views.delete(id);
    this.left.delete(id);
    this.drawn.delete(id);
    if (this.drag?.id === id) this.drag = null;
    view.root.classList.add('leave');
    setTimeout(() => view.root.remove(), LEAVE_MS);
  }

  private keepWidth(): void {
    if (this.hold) clearTimeout(this.hold);
    // Над областью, за которую тянут окно, страница не видит мышь, поэтому проверяем сами.
    this.hold = window.setTimeout(() => {
      this.hold = null;
      if (this.box.matches(':hover')) this.keepWidth();
      else this.layout(true);
    }, HOLD_MS);
  }

  private release(): void {
    if (!this.hold) return;
    clearTimeout(this.hold);
    this.hold = null;
    this.layout(true);
  }

  private folded(id: number): boolean {
    return this.groups.get(this.groupOf.get(id) ?? 0)?.collapsed ?? false;
  }

  private widthOf(id: number): number {
    return this.folded(id) ? 0 : this.pinned.has(id) ? PIN_WIDTH : this.width;
  }

  private layout(animate: boolean, fresh: TabView[] = []): void {
    if (!this.order.length) return;
    // Поле по краям: у стиля Glass вкладка внизу расширяется и не должна обрезаться.
    const room = this.box.clientWidth - 2 * (parseFloat(getComputedStyle(this.box).getPropertyValue('--inset')) || 0);
    const chipWidth = new Map([...this.chips].map(([id, el]) => [id, el.offsetWidth + CHIP_GAP]));
    const chips = [...chipWidth.values()].reduce((a, b) => a + b, 0);
    const pins = this.order.filter((id) => this.pinned.has(id)).length;
    const count = Math.max(1, this.order.filter((id) => !this.folded(id)).length - pins);
    const fits = Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.floor((room - chips - pins * PIN_WIDTH) / count)));
    this.width = this.hold ? Math.min(this.width, fits) : fits;

    const dragged = this.drag?.moved ? this.drag.id : 0;
    const placed = new Set<number>();
    let x = 0;
    for (const id of this.order) {
      const view = this.views.get(id);
      if (!view) continue;
      const group = this.groupOf.get(id) ?? 0;
      // Название стоит перед первой вкладкой группы. Та, которую тянут, его за собой не уводит.
      const alone = this.order.filter((o) => this.groupOf.get(o) === group).length === 1;
      if (group && !placed.has(group) && (id !== dragged || alone)) {
        placed.add(group);
        this.chips.get(group)!.style.transform = `translateX(${x}px)`;
        x += chipWidth.get(group) ?? 0;
      }
      this.left.set(id, x);
      const { root } = view;
      const folded = this.folded(id);
      const width = this.pinned.has(id) ? PIN_WIDTH : this.width;
      const was = this.drawn.get(id) ?? width;
      if (animate && was !== width && !folded && !fresh.includes(view) && !still()) this.stretch(root, was, width);
      this.drawn.set(id, width);
      root.style.width = `${width}px`;
      root.classList.toggle('narrow', width < NARROW);
      root.classList.toggle('folded', folded);
      if (id !== dragged) {
        const instant = !animate || fresh.includes(view);
        if (instant) root.style.transition = 'none';
        root.style.transform = `translateX(${x}px)`;
        if (instant) {
          void root.offsetWidth;
          root.style.transition = '';
        }
        if (fresh.includes(view)) requestAnimationFrame(() => root.classList.remove('enter'));
      }
      x += this.widthOf(id);
    }
    this.plus.style.transform = `translateX(${Math.min(x, room)}px)`;
  }

  /**
   * Ширина меняется сразу, а фон вкладки и крестик доезжают до неё через transform:
   * текст не искажается и вёрстка не пересчитывается на каждом кадре.
   */
  private stretch(root: HTMLElement, before: number, width: number): void {
    // То же движение, что у .tab в CSS: в Glass это пружина.
    const spring = cssColor('--spring');
    const timing = spring ? { duration: SPRING_MS, easing: spring } : { duration: MOVE_MS, easing: 'cubic-bezier(0.22, 0.8, 0.3, 1)' };
    // Прошлый переход мог не закончиться: продолжаем с того, что видно сейчас.
    const seen = new DOMMatrixReadOnly(getComputedStyle(root.querySelector('.active')!).transform).a;
    const from = before * seen;
    for (const el of root.querySelectorAll('.active, .hover, .aura')) {
      el.animate([{ transform: `scaleX(${from / width})` }, { transform: 'none' }], timing);
    }
    for (const el of root.querySelectorAll('.x, .sound')) {
      el.animate([{ transform: `translateX(${from - width}px)` }, { transform: 'none' }], timing);
    }
  }

  private reveal(id: number): void {
    const left = this.left.get(id) ?? 0;
    const { scrollLeft, clientWidth } = this.box;
    if (left < scrollLeft) this.box.scrollTo({ left, behavior: 'smooth' });
    else if (left + this.widthOf(id) > scrollLeft + clientWidth) {
      this.box.scrollTo({ left: left + this.widthOf(id) - clientWidth, behavior: 'smooth' });
    }
  }

  private onDrag(e: PointerEvent, root: HTMLElement): void {
    const d = this.drag;
    if (!d) return;
    d.x = e.clientX;
    if (!d.moved) {
      if (Math.abs(d.x - d.startX) < DRAG_START) return;
      d.moved = true;
      root.classList.add('dragging');
      this.creep(d, root);
    }
    this.follow(d, root);
  }

  /** Пока вкладку держат у края, полоса едет дальше. */
  private creep(d: NonNullable<TabStrip['drag']>, root: HTMLElement): void {
    if (this.drag !== d) return;
    const { left, right } = this.box.getBoundingClientRect();
    const over = d.x < left + EDGE ? d.x - left - EDGE : Math.max(0, d.x - right + EDGE);
    const was = this.box.scrollLeft;
    if (over) this.box.scrollLeft += Math.max(-1, Math.min(1, over / EDGE)) * EDGE_STEP;
    if (this.box.scrollLeft !== was) this.follow(d, root);
    requestAnimationFrame(() => this.creep(d, root));
  }

  private follow(d: NonNullable<TabStrip['drag']>, root: HTMLElement): void {
    const delta = d.x - d.startX + this.box.scrollLeft - d.scroll;
    const others = this.order.filter((id) => id !== d.id);
    const last = others.at(-1);
    const end = last === undefined ? 0 : Math.max(this.left.get(last)! + this.widthOf(last), this.left.get(d.id)!);
    const x = Math.max(0, Math.min(end, d.offset + delta));
    root.style.transform = `translateX(${x}px)`;
    // Место: сколько вкладок остаётся левее середины той, которую тянут.
    const middle = (id: number): number => this.left.get(id)! + this.widthOf(id) / 2;
    const wanted = others.filter((id) => middle(id) < x + (this.left.get(id)! < this.left.get(d.id)! ? 0 : this.widthOf(d.id))).length;
    // Закреплённые и обычные вкладки не смешиваются.
    const pins = others.filter((id) => this.pinned.has(id)).length;
    const target = this.pinned.has(d.id) ? Math.min(wanted, pins) : Math.max(wanted, pins);
    if (target !== this.order.indexOf(d.id)) {
      this.order = [...others.slice(0, target), d.id, ...others.slice(target)];
      this.layout(true);
    }
  }

  private endDrag(root: HTMLElement): void {
    const d = this.drag;
    this.drag = null;
    if (!d?.moved) return;
    // Пока вкладка доезжает до места, она остаётся над соседними.
    root.classList.replace('dragging', 'settling');
    setTimeout(() => root.classList.remove('settling'), SPRING_MS);
    void root.offsetWidth;
    this.layout(true);
    // Состояние со старым порядком могло уйти раньше: до ответа оно вкладку назад не вернёт.
    this.dropped = true;
    void call('move', d.id, this.order.indexOf(d.id)).finally(() => (this.dropped = false));
  }
}
