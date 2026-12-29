import { Readability } from '@mozilla/readability';
import { $, h } from '../shared/dom';
import { call, watchPrefs } from '../shared/page';

const root = $('#root');
const url = new URLSearchParams(location.search).get('url') ?? '';

// ---------- Разбор ----------

/** Разрешённые элементы. Остальные заменяются своим содержимым. */
const KEEP = new Set(
  ('P H1 H2 H3 H4 H5 H6 UL OL LI DL DT DD BLOCKQUOTE PRE CODE FIGURE FIGCAPTION IMG A B STRONG I EM U S ' +
    'SUB SUP BR HR TABLE THEAD TBODY TFOOT TR TD TH CAPTION DIV SECTION SPAN MARK SMALL KBD').split(' '),
);
const DROP = new Set('SCRIPT STYLE NOSCRIPT TEMPLATE IFRAME OBJECT EMBED FORM INPUT BUTTON SELECT TEXTAREA SVG LINK META'.split(' '));

/** Строит статью заново из безопасных элементов: чужая разметка в страницу не попадает. */
function rebuild(node: Node): Node | null {
  if (node instanceof Text || node.nodeType === Node.TEXT_NODE) return document.createTextNode(node.textContent ?? '');
  if (node.nodeType !== Node.ELEMENT_NODE) return null;
  const from = node as Element;
  const tag = from.tagName.toUpperCase();
  if (DROP.has(tag)) return null;
  const out = KEEP.has(tag) ? document.createElement(tag) : document.createDocumentFragment();
  if (out instanceof HTMLImageElement) {
    const src = from.getAttribute('src') ?? '';
    if (!/^(https?:|data:image\/)/i.test(src)) return null;
    out.src = src;
    out.alt = from.getAttribute('alt') ?? '';
    out.loading = 'lazy';
    out.addEventListener('error', () => out.remove());
    return out;
  }
  if (out instanceof HTMLAnchorElement) {
    const href = from.getAttribute('href') ?? '';
    if (/^https?:/i.test(href)) out.href = href;
  }
  if (out instanceof HTMLTableCellElement) {
    out.colSpan = Number(from.getAttribute('colspan')) || 1;
    out.rowSpan = Number(from.getAttribute('rowspan')) || 1;
  }
  for (const child of from.childNodes) {
    const copy = rebuild(child);
    if (copy) out.append(copy);
  }
  return out;
}

function parse(html: string): { title: string; meta: string; body: Node } | null {
  // Документ из DOMParser ничего не загружает и не выполняет.
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const base = doc.createElement('base');
  base.href = new URL(doc.querySelector('base')?.getAttribute('href') ?? '', url).href;
  doc.head.prepend(base);
  const found = new Readability<Node>(doc, { serializer: (el) => el }).parse();
  if (!found?.content || (found.length ?? 0) < 200) return null;
  const body = rebuild(found.content);
  if (!body) return null;
  const minutes = Math.max(1, Math.round((found.textContent ?? '').split(/\s+/).length / 190));
  const site = found.siteName || new URL(url).hostname.replace(/^www\./, '');
  return {
    title: found.title || site,
    meta: [site, found.byline, `${minutes} мин чтения`].filter(Boolean).join(' · '),
    body,
  };
}

// ---------- Вид ----------

const look = { size: 19, serif: false, wide: false, ...read() };
function read(): object {
  try {
    return JSON.parse(localStorage.getItem('look') ?? '{}') as object;
  } catch {
    return {};
  }
}

function tools(): void {
  const set = (patch: Partial<typeof look>) => () => {
    Object.assign(look, patch);
    look.size = Math.max(14, Math.min(32, look.size));
    localStorage.setItem('look', JSON.stringify(look));
    tools();
  };
  root.classList.toggle('serif', look.serif);
  document.documentElement.style.setProperty('--size', `${look.size}px`);
  document.documentElement.style.setProperty('--measure', look.wide ? '980px' : '700px');
  const button = (text: string, label: string, run: () => void, on?: boolean): HTMLElement =>
    h('button', { class: 'btn', 'aria-label': label, title: label, 'aria-pressed': on === undefined ? null : String(on), onclick: run }, text);
  $('#tools').replaceChildren(
    button('А−', 'Мельче', set({ size: look.size - 2 })),
    button('А+', 'Крупнее', set({ size: look.size + 2 })),
    button('Засечки', 'Шрифт с засечками', set({ serif: !look.serif }), look.serif),
    button('Широко', 'Широкий текст', set({ wide: !look.wide }), look.wide),
    button('Обычный вид', 'Вернуться к странице (F9)', () => void call('original')),
  );
}

function failed(text: string): void {
  root.replaceChildren(
    h('h1', {}, 'Читать нечего'),
    h('p', {}, text),
    h('button', { class: 'btn primary', onclick: () => void call('original') }, 'Открыть страницу'),
  );
}

async function start(): Promise<void> {
  const html = await call<string | null>('get');
  if (!html) return failed('Текст статьи хранится, пока браузер открыт. Откройте страницу и включите режим чтения снова.');
  let article: ReturnType<typeof parse> = null;
  try {
    article = parse(html);
  } catch (e) {
    console.error(e);
  }
  if (!article) return failed('На этой странице не нашлось статьи.');
  document.title = article.title;
  root.replaceChildren(h('h1', {}, article.title), h('div', { id: 'meta' }, article.meta), h('article', {}, article.body));
}

root.addEventListener('click', (e) => {
  const link = (e.target as Element).closest('a');
  if (!link) return;
  e.preventDefault();
  if (link.href) void call('open', link.href, e.ctrlKey);
});
root.addEventListener('auxclick', (e) => {
  const link = (e.target as Element).closest('a');
  if (!link || e.button !== 1) return;
  e.preventDefault();
  void call('open', link.href, true);
});

watchPrefs();
tools();
void start();
