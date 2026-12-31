/**
 * Работает на переводимой странице в отдельном мире: сайт этот код не видит. Узлы страницы не
 * двигаем и не создаём, меняем только текст внутри них, поэтому ссылки, кнопки и скрипты
 * сайта остаются на месте.
 */
interface Unit {
  html: string;
  /** Тексты этого куска: в каком теге перевода они лежат и какими по счёту. */
  slots: { node: Text; tag: number; order: number }[];
}
interface Page {
  next: () => Promise<{ id: number; html: string }[]>;
  put: (done: { id: number; html: string }[]) => void;
  stop: () => void;
}

(() => {
  const scope = globalThis as unknown as { novaTranslate?: Page; novaSkip?: string };
  scope.novaTranslate?.stop();

  const SKIP = 'script,style,noscript,template,code,pre,kbd,samp,textarea,svg,math,canvas,iframe,object,[translate="no"],.notranslate,[contenteditable=""],[contenteditable="true"]';
  const INLINE = new Set(['A', 'ABBR', 'B', 'BDI', 'BDO', 'CITE', 'DEL', 'DFN', 'EM', 'FONT', 'I', 'INS', 'LABEL', 'MARK', 'Q', 'S', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'TIME', 'U', 'WBR']);
  const BATCH = 24;
  const LIMIT = 4000;

  const before = new Map<Text, string>();
  /** Что мы сами записали: по этому узнаём свои изменения среди чужих. */
  const ours = new WeakMap<Text, string>();
  const hints = new Map<HTMLElement, string>();
  const units = new Map<number, Unit | HTMLElement>();
  let near: number[] = [];
  let far: number[] = [];
  let count = 0;
  let wake: (() => void) | null = null;
  let stopped = false;

  /** Письменность, на которую переводим: такой текст на странице уже понятен. */
  const done = scope.novaSkip ? new RegExp(`\\p{Script=${scope.novaSkip}}`, 'gu') : null;
  const worth = (text: string): boolean => {
    const letters = text.match(/\p{L}/gu)?.length ?? 0;
    return letters > 1 && (!done || (text.match(done)?.length ?? 0) < letters / 2);
  };
  const escape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const plain = (s: string): string => s.replace(/&(amp|lt|gt|quot|nbsp|#(\d+));/g, (all, name: string, code?: string) => (code ? String.fromCodePoint(Number(code)) : ({ amp: '&', lt: '<', gt: '>', quot: '"', nbsp: '\u00a0' })[name] ?? all));
  const inline = (el: Element): boolean => INLINE.has(el.tagName) && !el.shadowRoot && !el.matches(SKIP) && [...el.children].every(inline);

  const enqueue = (item: Unit | HTMLElement, el: Element | null): void => {
    const id = ++count;
    units.set(id, item);
    const box = el?.getBoundingClientRect();
    // Сначала то, что человек видит.
    (box && box.bottom > -200 && box.top < innerHeight * 1.5 && box.width ? near : far).push(id);
  };

  /** Соседние тексты и строчные теги переводим вместе: по отдельности слова теряют смысл. */
  const flush = (run: Node[]): void => {
    if (!run.length) return;
    const slots: Unit['slots'] = [];
    let tags = 0;
    const write = (node: Node, tag: number, state: { order: number }): string => {
      if (node instanceof Text) {
        const text = node.data;
        if (!text) return '';
        slots.push({ node, tag, order: state.order });
        return escape(text.replace(/\s+/g, ' '));
      }
      if (!(node instanceof Element)) return '';
      const own = ++tags;
      const inside = { order: 0 };
      const body = [...node.childNodes].map((n) => {
        const part = write(n, own, inside);
        if (n instanceof Element) inside.order++;
        return part;
      });
      return `<b id="${own}">${body.join('')}</b>`;
    };
    const state = { order: 0 };
    const html = run
      .map((node) => {
        const part = write(node, 0, state);
        if (node instanceof Element) state.order++;
        return part;
      })
      .join('')
      .trim();
    if (worth(html.replace(/<[^>]*>|&\w+;/g, '')) && html.length < LIMIT) enqueue({ html, slots }, slots[0]?.node.parentElement ?? null);
  };

  const walk = (root: ParentNode): void => {
    if (root instanceof Element && (root.matches(SKIP) || root.closest(SKIP))) return;
    let run: Node[] = [];
    for (const node of root.childNodes) {
      if (node instanceof Text) {
        if (ours.get(node) !== node.data) run.push(node);
        else {
          flush(run);
          run = [];
        }
      } else if (node instanceof Element && node.tagName !== 'BR' && inline(node) && !within(node)) run.push(node);
      else {
        flush(run);
        run = [];
        if (node instanceof Element) walk(node);
      }
    }
    flush(run);
    const shadow = root instanceof Element ? root.shadowRoot : null;
    if (shadow) {
      watch(shadow);
      walk(shadow);
    }
    if ((root instanceof HTMLInputElement || root instanceof HTMLTextAreaElement) && worth(root.placeholder) && !hints.has(root)) {
      hints.set(root, root.placeholder);
      enqueue(root, root);
    }
  };
  /** Внутри уже есть переведённый текст: такой кусок второй раз не берём. */
  const within = (el: Element): boolean => {
    const all = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = all.nextNode() as Text | null; n; n = all.nextNode() as Text | null) if (ours.get(n) === n.data && n.data.trim()) return true;
    return false;
  };

  const dirty = new Set<Node>();
  let timer = 0;
  const observer = new MutationObserver((changes) => {
    for (const { type, target, addedNodes } of changes) {
      if (type === 'characterData') {
        if (target instanceof Text && ours.get(target) !== target.data && target.parentElement) dirty.add(target.parentElement);
      } else for (const node of addedNodes) if (node instanceof Element) dirty.add(node); else if (node instanceof Text && node.data.trim() && ours.get(node) !== node.data) dirty.add(target);
    }
    if (dirty.size && !timer) timer = window.setTimeout(again, 250);
  });
  const again = (): void => {
    timer = 0;
    const fresh = [...dirty].filter((n) => n.isConnected);
    dirty.clear();
    const set = new Set(fresh);
    for (const node of fresh) {
      let up = node.parentNode;
      while (up && !set.has(up)) up = up.parentNode;
      if (!up) walk(node as Element);
    }
    if (near.length || far.length) wake?.();
  };
  const watch = (root: Node): void => observer.observe(root, { childList: true, subtree: true, characterData: true });

  const put = (unit: Unit, html: string): void => {
    // Собираем тексты перевода по тегам: open хранит, внутри какого тега сейчас стоим.
    const parts = new Map<string, string>();
    const open: { tag: number; order: number }[] = [{ tag: 0, order: 0 }];
    for (const [, close, id, text] of html.matchAll(/<(\/?)b(?:\s+id="?(\d+)"?)?\s*>|([^<]+)/g)) {
      const top = open.at(-1)!;
      if (text !== undefined) parts.set(`${top.tag} ${top.order}`, (parts.get(`${top.tag} ${top.order}`) ?? '') + plain(text));
      else if (close) {
        if (open.length > 1) open.pop();
        open.at(-1)!.order++;
      } else open.push({ tag: Number(id), order: 0 });
    }
    const last = new Map<number, Text>();
    const texts = new Map<Text, string>();
    const taken = new Set<string>();
    for (const { node, tag, order } of unit.slots) {
      const key = `${tag} ${order}`;
      texts.set(node, taken.has(key) ? '' : (parts.get(key) ?? ''));
      taken.add(key);
      last.set(tag, node);
    }
    // Кусок, для которого своего места на странице не было, не теряем: дописываем рядом.
    for (const [key, text] of parts) {
      const node = last.get(Number(key.split(' ')[0])) ?? unit.slots.at(-1)?.node;
      if (!taken.has(key) && text.trim() && node) texts.set(node, `${texts.get(node)}${text}`);
    }
    for (const [node, text] of texts) {
      const was = node.data;
      // Между тегом и знаком препинания переводчик ставит лишний пробел.
      const tidy = text.replace(/^\s+(?=[.,!?;:)»])/, '');
      const full = !tidy.trim() && was.trim() ? tidy : (/^\s/.test(was) && !/^[\s.,!?;:)»]/.test(tidy) ? ' ' : '') + tidy + (/\s$/.test(was) && !/\s$/.test(tidy) ? ' ' : '');
      if (!before.has(node)) before.set(node, was);
      ours.set(node, full);
      node.data = full;
    }
  };

  const page: Page = {
    async next() {
      while (!stopped && !near.length && !far.length) await new Promise<void>((resolve) => (wake = resolve));
      wake = null;
      if (stopped) return [];
      const from = near.length ? near : far;
      return from.splice(0, BATCH).map((id) => {
        const item = units.get(id)!;
        return { id, html: item instanceof HTMLElement ? escape(hints.get(item)!) : item.html };
      });
    },
    put(done) {
      if (stopped) return;
      for (const { id, html } of done) {
        const item = units.get(id);
        units.delete(id);
        if (item instanceof HTMLElement) (item as HTMLInputElement).placeholder = plain(html.replace(/<[^>]*>/g, ''));
        // Пока переводили, сайт мог поменять текст сам: тогда его придёт черёд ещё раз.
        else if (item && item.slots.every((s) => s.node.isConnected)) put(item, html);
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      observer.disconnect();
      clearTimeout(timer);
      for (const [node, text] of before) if (ours.get(node) === node.data) node.data = text;
      for (const [el, text] of hints) (el as HTMLInputElement).placeholder = text;
      near = [];
      far = [];
      wake?.();
      delete scope.novaTranslate;
    },
  };
  scope.novaTranslate = page;
  watch(document.documentElement);
  if (document.body) walk(document.body);
  const heading = document.querySelector('title')?.firstChild;
  if (heading instanceof Text) flush([heading]);
})();
