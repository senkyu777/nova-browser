import type { WebContents } from 'electron';
import { hostOf, isSignIn } from './address';
import type { Appearance } from './appearance';
import { siteOf } from './proxy';
import type { SettingsStore } from './settings';
import type { Tab, TabManager } from './tabs';

const WORLD = 998;

/**
 * Тёмная ли страница сама: заявила тёмную схему или у неё тёмный фон.
 * Затемнение Chromium меняет только отрисовку, поэтому стили здесь исходные.
 */
const ALREADY_DARK = `(() => {
  const root = document.documentElement;
  if (!root || !document.body) return null;
  if (/dark/.test(getComputedStyle(root).colorScheme)) return true;
  const level = (el) => {
    const m = getComputedStyle(el).backgroundColor.match(/[\\d.]+/g)?.map(Number) ?? [];
    return m.length < 3 || m[3] === 0 ? null : (0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]) / 255;
  };
  const middle = document.elementsFromPoint(innerWidth / 2, innerHeight / 2);
  const levels = [...middle, document.body, root].map(level).filter((v) => v !== null);
  return levels.length > 0 && levels[0] < 0.3 && levels.at(-1) < 0.3;
})()`;

/**
 * Затемняет сайты, у которых нет своей тёмной темы. Работает встроенный в
 * Chromium режим: он меняет цвета фона и текста, а фото и видео не трогает.
 * Пока переключатель выключен, к страницам ничего не подключается.
 */
export class DarkSites {
  /** Сайты, которые оказались тёмными сами. */
  private readonly dark = new Set<string>();
  private readonly applied = new WeakMap<WebContents, boolean>();
  private last = '';

  constructor(
    private readonly settings: SettingsStore,
    private readonly appearance: Appearance,
    private readonly tabs: TabManager,
  ) {
    tabs.on('attach', (tab) => {
      const { wc } = tab;
      wc.on('did-start-navigation', (d) => {
        if (d.isMainFrame && !d.isSameDocument) this.apply(wc, d.url);
      });
      for (const event of ['dom-ready', 'did-finish-load'] as const) wc.on(event as 'dom-ready', () => void this.look(wc));
    });
    settings.on('change', () => this.refresh());
  }

  /** Сайтам передаётся тёмная схема, и человек попросил затемнять остальные. */
  get active(): boolean {
    return this.settings.data.darkenSites && this.appearance.sitesDark;
  }

  excepted(url: string): boolean {
    return this.settings.data.darkenExcept.includes(siteOf(hostOf(url)));
  }

  /** Затемнена ли вкладка сейчас. */
  on(tab: Tab): boolean {
    return this.applied.get(tab.wc) === true;
  }

  private wanted(url: string): boolean {
    return this.active && /^https?:/.test(url) && !isSignIn(url) && !this.excepted(url) && !this.dark.has(hostOf(url));
  }

  private refresh(): void {
    const { darkenSites, darkenExcept } = this.settings.data;
    const key = JSON.stringify([darkenSites, darkenExcept, this.appearance.sitesDark]);
    if (key === this.last) return;
    this.last = key;
    // Сайт с одной и той же темой мог смениться вместе с темой браузера.
    this.dark.clear();
    for (const { wc } of this.tabs.list) {
      if (wc.isDestroyed()) continue;
      this.apply(wc, wc.getURL());
      void this.look(wc);
    }
  }

  private async look(wc: WebContents): Promise<void> {
    if (wc.isDestroyed()) return;
    const url = wc.getURL();
    if (!this.wanted(url)) return;
    const dark = await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: ALREADY_DARK }]).catch(() => null);
    if (dark !== true || wc.isDestroyed() || wc.getURL() !== url) return;
    this.dark.add(hostOf(url));
    this.apply(wc, url);
  }

  private apply(wc: WebContents, url: string): void {
    const on = this.wanted(url);
    if ((this.applied.get(wc) ?? false) === on) return;
    const { debugger: link } = wc;
    try {
      if (on && !link.isAttached()) {
        link.attach('1.3');
        // Инструменты разработчика могут занять канал: тогда страница останется обычной.
        link.once('detach', () => this.applied.delete(wc));
      }
      if (link.isAttached()) {
        void link.sendCommand('Emulation.setAutoDarkModeOverride', on ? { enabled: true } : {}).catch(() => {});
        if (!on && !this.active) link.detach();
      }
      this.applied.set(wc, on);
    } catch {
      this.applied.delete(wc);
    }
  }
}
