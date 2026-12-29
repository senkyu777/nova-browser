import { app } from 'electron';
import { EventEmitter } from 'node:events';
import type { SiteLoginPrompt } from '../shared/types';
import { hostOf } from './address';
import type { Tab, TabManager } from './tabs';

interface Pending extends SiteLoginPrompt {
  tab: Tab;
  reply: (username?: string, password?: string) => void;
}

/**
 * Вход через окно браузера (HTTP Basic и Digest): так закрыты роутеры, принтеры
 * и рабочие стенды. Пароль уходит только сайту и нигде не сохраняется.
 */
export class SiteLogin extends EventEmitter<{ change: [] }> {
  private pending: Pending[] = [];
  private nextId = 1;

  constructor(tabs: TabManager) {
    super();
    app.on('login', (event, wc, details, auth, callback) => {
      const tab = wc ? tabs.byContents(wc.id) : undefined;
      // Логин прокси вводит ProxyManager.
      if (auth.isProxy || !tab) return;
      // Картинка с чужого сайта не должна спрашивать пароль от имени открытой страницы.
      if (hostOf(details.url) !== hostOf(tab.heading || tab.wc.getURL())) return;
      event.preventDefault();
      // Сайт ответил, пусть и вопросом: ждать его и возвращаться на http больше не нужно.
      tabs.endUpgrade(tab);
      const { protocol, host } = new URL(details.url);
      this.pending.push({
        id: this.nextId++,
        tab,
        site: host,
        secure: protocol === 'https:',
        again: details.firstAuthAttempt === false,
        reply: callback,
      });
      this.emit('change');
    });
    tabs.on('attach', (tab) => {
      tab.wc.on('did-start-navigation', (d) => {
        if (d.isMainFrame && !d.isSameDocument) this.drop(tab);
      });
    });
    tabs.on('removed', (tab) => this.drop(tab));
  }

  view(tab: Tab): SiteLoginPrompt | null {
    const p = this.pending.find((x) => x.tab === tab);
    return p ? { id: p.id, site: p.site, secure: p.secure, again: p.again } : null;
  }

  /** Без логина и пароля: отказ, сайт покажет свою страницу «нужен вход». */
  answer(id: number, username?: string, password?: string): void {
    const asked = this.pending.find((p) => p.id === id);
    if (!asked) return;
    // Страница могла запросить сразу несколько закрытых файлов: один ответ подходит всем.
    const same = this.pending.filter((p) => p.tab === asked.tab && p.site === asked.site);
    this.pending = this.pending.filter((p) => !same.includes(p));
    for (const p of same) {
      if (username === undefined) p.reply();
      else p.reply(username, password ?? '');
    }
    this.emit('change');
  }

  private drop(tab: Tab): void {
    for (const p of this.pending.filter((x) => x.tab === tab)) this.answer(p.id);
  }
}
