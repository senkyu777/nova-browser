import type { SideItem } from '../shared/types';
import { hostOf } from './address';
import { letterOf, type Browser } from './browser';
import { displayUrl } from './commands';
import { addressOf } from './tabs';

const LIMIT = 200;

/** Содержимое открытого раздела боковой панели. */
export function sideItems(b: Browser, query: string): SideItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const fits = (...parts: string[]): boolean => words.every((w) => parts.join(' ').toLowerCase().includes(w));
  switch (b.shell.section) {
    case 'tabs':
      return b.tabs.list
        .map((t): SideItem => {
          const url = displayUrl(addressOf(t));
          return {
            id: t.id,
            title: t.title,
            hint: hostOf(url).replace(/^www\./, ''),
            icon: t.favicon,
            letter: letterOf(url),
            url,
            active: t.id === b.tabs.activeId,
            asleep: t.asleep !== null,
            group: b.tabs.groups.get(t.group) ?? null,
          };
        })
        .filter((i) => fits(i.title, i.url));
    case 'bookmarks':
      return b.bookmarks
        .list()
        .filter((x) => fits(x.title, x.url))
        .slice(0, LIMIT)
        .map((x) => ({ id: x.id, title: x.title, hint: hostOf(x.url), icon: x.favicon ?? b.topSites.icon(x.url), letter: letterOf(x.url), url: x.url }));
    case 'history':
      return b.history
        .list(query)
        .slice(0, LIMIT)
        .map((x) => ({ id: x.id, title: x.title || x.url, hint: hostOf(x.url), icon: b.topSites.icon(x.url), letter: letterOf(x.url), url: x.url }));
    case 'downloads':
      return b.downloads
        .list()
        .filter((x) => fits(x.name))
        .slice(0, LIMIT)
        .map((x) => ({
          id: x.id,
          title: x.name,
          hint:
            x.state === 'done'
              ? 'Готово'
              : x.state === 'progress'
                ? `Загружается${x.total ? `, ${Math.floor((x.received / x.total) * 100)}%` : ''}`
                : x.state === 'paused'
                  ? 'Приостановлено'
                  : 'Не загружено',
          icon: null,
          letter: '',
          url: '',
        }));
    default:
      return [];
  }
}
