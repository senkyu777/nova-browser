/** Столько длится переход свечения, столько же в page.css (--glide). */
const GLIDE_MS = 350;

/** Недавние смены выбора: каким элемент был и когда изменился. */
const changes = new Map<string, { was: string; at: number }>();

const attribute = (el: Element): string => (el.matches('nav a') ? 'aria-current' : 'aria-checked');

function* marked(root: HTMLElement): Generator<[key: string, el: HTMLElement]> {
  for (const el of root.querySelectorAll<HTMLElement>('nav a, [role=switch]')) {
    yield [el.getAttribute('href') ?? el.getAttribute('aria-label') ?? '', el];
  }
  for (const group of root.querySelectorAll('[role=radiogroup]')) {
    let i = 0;
    for (const el of group.querySelectorAll<HTMLElement>('[role=radio]')) yield [`${group.getAttribute('aria-label')} ${i++}`, el];
  }
}

/**
 * Страница рисуется заново целиком, поэтому сам по себе CSS не знает, что было
 * выбрано раньше. Новым элементам на миг возвращаем прежнее состояние, и
 * свечение плавно переходит. Если во время перехода страница нарисовалась ещё
 * раз, он продолжается с того же места.
 */
export function smoothly(root: HTMLElement, draw: () => void): void {
  const before = new Map([...marked(root)].map(([key, el]) => [key, el.getAttribute(attribute(el))]));
  draw();
  const now = performance.now();
  const moving: { el: HTMLElement; to: string; since: number }[] = [];
  for (const [key, el] of marked(root)) {
    const to = el.getAttribute(attribute(el)) ?? '';
    const was = before.get(key);
    if (typeof was === 'string' && was !== to) changes.set(key, { was, at: now });
    const change = changes.get(key);
    if (!change) continue;
    if (now - change.at >= GLIDE_MS || change.was === to) changes.delete(key);
    else {
      el.setAttribute(attribute(el), change.was);
      moving.push({ el, to, since: now - change.at });
    }
  }
  if (!moving.length) return;
  // Прежнее состояние должно успеть примениться.
  void root.offsetWidth;
  for (const { el, to, since } of moving) {
    el.style.setProperty('--since', `${-Math.round(since)}ms`);
    el.setAttribute(attribute(el), to);
    setTimeout(() => el.style.removeProperty('--since'), GLIDE_MS);
  }
}
