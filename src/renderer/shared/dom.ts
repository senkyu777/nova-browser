// Маленькие помощники для DOM. Текст всегда вставляется как текст, не как HTML.

type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown>;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Props = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2), value as EventListener);
    } else if (key === 'class') el.className = String(value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

export const $ = <T extends HTMLElement = HTMLElement>(selector: string): T => {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`Нет элемента ${selector}`);
  return el;
};

const ICONS = {
  back: 'M15 5l-7 7 7 7',
  forward: 'M9 5l7 7-7 7',
  reload: 'M19 12a7 7 0 1 1-2.2-5.1M19 4v4h-4',
  stop: 'M6 6l12 12M18 6L6 18',
  home: 'M4 11l8-7 8 7M6 9.5V20h12V9.5',
  plus: 'M12 5v14M5 12h14',
  close: 'M7 7l10 10M17 7L7 17',
  star: 'M12 4l2.5 5.1 5.6.8-4 4 .9 5.6-5-2.7-5 2.7.9-5.6-4-4 5.6-.8z',
  download: 'M12 4v11M7.5 11l4.5 4.5 4.5-4.5M5 20h14',
  menu: 'M5 7h14M5 12h14M5 17h14',
  shield: 'M12 3l7.5 2.8v5.4c0 4.7-3 8.2-7.5 9.8-4.5-1.6-7.5-5.1-7.5-9.8V5.800z',
  search: 'M10.500 17a6.500 6.500 0 1 0 0-13 6.500 6.500 0 0 0 0 13zM15.300 15.300L20 20',
  history: 'M12 7.500V12l3 2M4.500 12a7.500 7.500 0 1 0 2.400-5.500M4.500 4.500v3.500H8',
  settings: 'M5 7h8M17 7h2M5 17h2M11 17h8M15 9.200a2.200 2.200 0 1 0 0-4.400 2.200 2.200 0 0 0 0 4.400zM9 19.200a2.200 2.200 0 1 0 0-4.400 2.200 2.200 0 0 0 0 4.400z',
  globe: 'M12 20.500a8.500 8.500 0 1 0 0-17 8.500 8.500 0 0 0 0 17zM3.500 12h17M12 3.500c5 5 5 12 0 17M12 3.500c-5 5-5 12 0 17',
  equalizer: 'M6 4v8M6 16v4M6 16a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM12 4v2M12 10v10M12 10a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 4v9M18 17v3M18 17a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  sound: 'M5 10v4h3l4 3.500v-11L8 10zM15.500 9.500a3.500 3.500 0 0 1 0 5M17.800 7a7 7 0 0 1 0 10',
  mute: 'M5 10v4h3l4 3.500v-11L8 10zM16 10l4 4M20 10l-4 4',
  spark: 'M11 4q1 6.500 7 8-6 1.500-7 8-1-6.500-7-8 6-1.500 7-8zM18.500 3.500v4M16.500 5.500h4',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  trash: 'M5 7h14M10 7V4.500h4V7M7 7l.8 12.500h8.400L17 7M10.500 11v5M13.500 11v5',
  edit: 'M5 19l1-4L16 5l3 3L9 18z',
  folder: 'M4 6.500h5.500l2 2.500H20v9.500H4z',
  pause: 'M9 6v12M15 6v12',
  play: 'M8 5.500l10 6.500-10 6.500z',
  warn: 'M12 4.500l8.500 15h-17zM12 10v4M12 16.800v.1',
  window: 'M4 6h16v12H4zM4 9.500h16',
  find: 'M5 6h14M5 11h6M5 16h4M15.500 17.500a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM17.700 16.700L20 19',
  route: 'M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM8 17h6.500a3 3 0 0 0 0-6h-5a2.500 2.500 0 0 1 0-5H16',
  puzzle: 'M9.500 6.500a2 2 0 1 1 4 0H18v4.500a2 2 0 1 1 0 4V19.500h-4.500a2 2 0 1 0-4 0H5V15a2 2 0 1 0 0-4V6.500z',
  columns: 'M4 5h16v14H4zM12 5v14',
  group: 'M4 7.500h6v4H4zM14 7.500h6v4h-6zM4 16h16',
  side: 'M4 5h16v14H4zM9.500 5v14M6 8.500h1.500M6 11.500h1.500',
  translate: 'M4 6h9M8.500 4v2M6 6c.5 3 2.500 5.500 6 7M11 6c-.5 3.500-3 6-7 7.500M12 20l4-10 4 10M13.500 17h5',
  book: 'M12 6.500C10 5 7.500 4.800 4 5v13c3.500-.2 6 0 8 1.500 2-1.500 4.500-1.700 8-1.500V5c-3.500-.2-6 0-8 1.500zM12 6.500v13',
  camera: 'M4 8h4l1.500-2.500h5L16 8h4v11H4zM12 16.500a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  pip: 'M4 5.500h16v13H4zM12.500 12h5v4h-5z',
  focus: 'M4 9V5h4M16 5h4v4M20 15v4h-4M8 19H4v-4M9.500 12h5',
  moon: 'M19 14.500A7.500 7.500 0 0 1 9.500 5a7.500 7.500 0 1 0 9.500 9.500z',
  command: 'M5 8l4 4-4 4M12 16.500h7',
  pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7',
  key: 'M8 19.500a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM11 12.500L19 4.500M15.500 8l2.500 2.500',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.500 20c.8-3.700 3.700-5.500 7.500-5.500s6.700 1.800 7.500 5.500',
  eye: 'M3 12c2.300-4 5.300-6 9-6s6.700 2 9 6c-2.300 4-5.300 6-9 6s-6.700-2-9-6zM12 14.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z',
  hide: 'M4 4l16 16M6.500 7.500C5.100 8.600 4 10.100 3 12c2.300 4 5.300 6 9 6 1.600 0 3-.4 4.300-1.100M10 6.200c.6-.1 1.300-.2 2-.2 3.700 0 6.700 2 9 6-.6 1-1.200 1.900-1.900 2.700',
  copy: 'M9 9h10v11H9zM15 9V4H5v11h4',
  check: 'M5 12.500l4.500 4.500L19 7.500',
  info: 'M12 20.500a8.500 8.500 0 1 0 0-17 8.500 8.500 0 0 0 0 17zM12 11v5.500M12 7.800v.1',
  image: 'M4 5h16v14H4zM4 16l4.500-4.500 4 4 2.500-2.500 5 5M15 10.200a1.200 1.200 0 1 0 0-2.400 1.200 1.200 0 0 0 0 2.400z',
  file: 'M7 4h7l4 4v12H7zM14 4v4h4',
} as const;

export type IconName = keyof typeof ICONS;

export function icon(name: IconName): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'i');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

/** Звезда Nova из логотипа, залитая. */
export function star(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '70 70 372 372');
  svg.setAttribute('class', 'nova-star');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M256 70Q280 232 442 256Q280 280 256 442Q232 280 70 256Q232 232 256 70Z');
  svg.append(path);
  return svg;
}

/** Значок сайта. Нет картинки: первая буква сайта, а у страниц самой Nova её звезда. */
export function siteIcon(image: string | null, letter: string): Element {
  const spare = (): Element => {
    if (!letter) return star();
    const el = h('span', { class: 'letter', 'aria-hidden': 'true' }, letter);
    // Один и тот же сайт всегда одного оттенка.
    el.style.setProperty('--hue', String((letter.codePointAt(0)! * 47) % 360));
    return el;
  };
  if (!image) return spare();
  const img = h('img', { class: 'site-icon', src: image, alt: '', draggable: 'false' });
  img.addEventListener('error', () => img.replaceWith(spare()));
  return img;
}

/** Заменяет <span data-icon="name"> в разметке на иконки. */
export function mountIcons(root: ParentNode = document): void {
  for (const el of root.querySelectorAll<HTMLElement>('[data-icon]')) {
    el.prepend(icon(el.dataset.icon as IconName));
    delete el.dataset.icon;
  }
}

export function toggle(on: boolean, label: string, onChange: (on: boolean) => void): HTMLButtonElement {
  const el = h('button', { class: 'switch', role: 'switch', 'aria-checked': on, 'aria-label': label });
  el.addEventListener('click', () => onChange(el.getAttribute('aria-checked') !== 'true'));
  setToggle(el, on);
  return el;
}

/** Ползунок с подписью. input: каждое движение, change: палец отпустили. */
export function slider(
  o: { label: string; value: number; min: number; max: number; unit: string },
  input: (value: number) => void,
  change: (value: number) => void,
): HTMLElement {
  const text = (v: number): string => `${v}${o.unit}`;
  const out = h('output', {}, text(o.value));
  const el = h('input', { type: 'range', min: o.min, max: o.max, value: o.value, 'aria-label': o.label });
  const fill = (): void => el.style.setProperty('--done', `${((Number(el.value) - o.min) / (o.max - o.min)) * 100}%`);
  el.addEventListener('input', () => {
    out.textContent = text(Number(el.value));
    fill();
    input(Number(el.value));
  });
  el.addEventListener('change', () => change(Number(el.value)));
  fill();
  return h('label', { class: 'slider' }, h('span', {}, o.label), out, el);
}

export const setToggle = (el: HTMLElement, on: boolean): void => el.setAttribute('aria-checked', String(on));
