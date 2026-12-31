import { MINE_LIMIT, cleanEq, type EqSettings, type EqSound, type TabEq } from '../shared/eq';
import type { Browser } from './browser';
import type { Tab } from './tabs';

/** Эквалайзер одной вкладки. */
interface Own {
  sound: EqSound;
  /** Сайт, который включил его сам. Пусто: включил человек для вкладки. */
  site: string;
}

/**
 * Помнит, на каких вкладках и сайтах включён эквалайзер. Сам звук обрабатывает панель
 * (renderer/chrome/eq-engine.ts): в страницу Nova ничего не встраивает.
 */
export class Equalizer {
  private readonly own = new WeakMap<Tab, Own>();
  /** Вкладка -> сайт, чей звук захватить не вышло: сам он там больше не включается. */
  private readonly sealed = new WeakMap<Tab, string>();
  private readonly seen = new WeakMap<Tab, string>();

  constructor(private readonly b: Browser) {}

  private get data(): EqSettings {
    return this.b.settings.data.equalizer;
  }

  private save(patch: Partial<EqSettings>): void {
    this.b.settings.update({ equalizer: { ...this.data, ...patch } });
  }

  view(tab: Tab): TabEq | null {
    this.follow(tab);
    const own = this.own.get(tab);
    return own && !tab.wc.isDestroyed() ? { sound: own.sound, site: own.site, source: tab.asleep ? 0 : tab.wc.id } : null;
  }

  /** Вкладка перешла на другой сайт: его эквалайзер включается, а чужой выключается. */
  private follow(tab: Tab): void {
    const site = this.b.tabs.siteOf(tab);
    if (this.seen.get(tab) === site) return;
    this.seen.set(tab, site);
    const saved = site && this.sealed.get(tab) !== site ? this.data.sites[site] : undefined;
    if (saved) this.own.set(tab, { sound: saved, site });
    // Включённый руками для вкладки остаётся с ней и на других сайтах.
    else if (this.own.get(tab)?.site) this.own.delete(tab);
  }

  /** sound: включить или поменять звук, true: включить с последним звуком, null: выключить. */
  set(id: number, sound: unknown): void {
    const tab = this.b.tabs.byId(id);
    if (!tab) return;
    const site = this.own.get(tab)?.site ?? '';
    if (sound === null) this.own.delete(tab);
    else {
      this.sealed.delete(tab);
      const own = { sound: cleanEq(sound === true ? this.data.last : sound), site };
      this.own.set(tab, own);
      if (sound !== true) this.save({ last: own.sound, ...(site ? { sites: { ...this.data.sites, [site]: own.sound } } : {}) });
      if (site && sound !== true) this.spread(site);
    }
    this.b.touch();
  }

  /** «Всегда включать на этом сайте». */
  bind(id: number, on: boolean): void {
    const tab = this.b.tabs.byId(id);
    const site = tab ? this.b.tabs.siteOf(tab) : '';
    if (!tab || !site) return;
    const { [site]: _old, ...sites } = this.data.sites;
    if (on) {
      const sound = this.own.get(tab)?.sound ?? this.data.last;
      this.own.set(tab, { sound, site });
      this.save({ sites: { ...sites, [site]: sound } });
      this.spread(site);
    } else {
      this.save({ sites });
      // На этой вкладке он остаётся, на других вкладках сайта выключается.
      for (const t of this.b.tabs.list) if (this.own.get(t)?.site === site && t !== tab) this.own.delete(t);
      const own = this.own.get(tab);
      if (own) this.own.set(tab, { ...own, site: '' });
    }
    this.b.touch();
  }

  /** Все вкладки сайта звучат одинаково. */
  private spread(site: string): void {
    const sound = this.data.sites[site];
    if (!sound) return;
    for (const t of this.b.tabs.list) if (this.b.tabs.siteOf(t) === site && this.sealed.get(t) !== site) this.own.set(t, { sound, site });
  }

  keep(name: string, sound: unknown): void {
    const title = name.trim().slice(0, 24);
    if (!title) return;
    const rest = this.data.mine.filter((m) => m.name !== title);
    this.save({ mine: [...rest, { name: title, sound: cleanEq(sound) }].slice(-MINE_LIMIT) });
    this.b.touch();
  }

  forget(name: string): void {
    this.save({ mine: this.data.mine.filter((m) => m.name !== name) });
    this.b.touch();
  }

  /** Вкладка звучит, а в захвате тишина: возвращаем ей собственный звук. */
  silent(id: number): void {
    const tab = this.b.tabs.byId(id);
    if (!tab || !this.own.has(tab)) return;
    this.sealed.set(tab, this.b.tabs.siteOf(tab));
    this.own.delete(tab);
    this.b.say('Этот сайт не отдаёт звук для обработки, эквалайзер выключен');
  }
}
