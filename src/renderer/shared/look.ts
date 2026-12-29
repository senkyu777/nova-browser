let current = '';

/**
 * Меняет оформление на лету. Новый look.css загружается рядом со старым,
 * поэтому при переключении темы страница не мигает.
 */
export function setLook(key: string): void {
  if (key === current) return;
  // Первый ключ описывает то, что уже загружено вместе со страницей.
  const first = current === '';
  current = key;
  if (first) return;
  const old = document.querySelectorAll('link[data-look], link#look');
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.dataset.look = '';
  link.href = `/shared/look.css?${encodeURIComponent(key)}`;
  link.addEventListener('load', () => {
    for (const el of old) el.remove();
    dispatchEvent(new Event('nova-look'));
  });
  document.head.append(link);
}

export const cssColor = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();
