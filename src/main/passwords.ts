import { ipcMain } from 'electron';
import { randomBytes, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { LoginInfo, LoginOffer } from '../shared/types';
import { hostOf } from './address';
import { seal, unseal } from './cloud/crypto';
import { siteOf } from './proxy';
import type { SecretStore } from './secrets';
import type { SettingsStore } from './settings';
import { JsonStore } from './store';
import type { Tab, TabManager } from './tabs';

const KEY = 'password-store';
/** Сколько ждать, что вход удался, прежде чем забыть введённое. */
const PENDING_MS = 60_000;

export interface Login {
  id: string;
  /** Точный источник: пароль подставляется только на нём. */
  origin: string;
  username: string;
  password: string;
  time: number;
}

interface Saved {
  /** Зашифрованный список. Ключ лежит в SecretStore под защитой Windows. */
  data: string;
  /** Сайты, для которых сохранять пароль не предлагаем. */
  never: string[];
  /** Прежние данные, которые не удалось расшифровать. */
  lost: string;
}

interface Pending {
  origin: string;
  username: string;
  password: string;
  until: number;
}

const isLogin = (v: unknown): v is Login => {
  const l = v as Partial<Login> | null;
  return (
    typeof l?.origin === 'string' && typeof l.username === 'string' && typeof l.password === 'string' && typeof l.time === 'number'
  );
};

/** Пароли сохраняются только для защищённых сайтов и своего компьютера. */
const secureOrigin = (url: string): string => {
  try {
    const { protocol, hostname, origin } = new URL(url);
    return protocol === 'https:' || (protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname)) ? origin : '';
  } catch {
    return '';
  }
};

const text = (v: unknown, limit = 1000): string => (typeof v === 'string' ? v.slice(0, limit) : '');

/** Сохранённые пароли, их подстановка и предложение сохранить новый. */
export class Passwords extends EventEmitter<{ change: []; offer: [] }> {
  intact = true;
  readonly ready: Promise<void>;
  private readonly store = new JsonStore<Saved>('passwords', { data: '', never: [], lost: '' }, (raw, d) => ({
    ...d,
    ...(raw as Partial<Saved> | null),
  }));
  private all: Login[] = [];
  private key: Buffer | null = null;
  private readonly pending = new Map<number, Pending>();
  private readonly names = new Map<number, { site: string; username: string }>();
  private readonly offers = new Map<number, Pending>();

  constructor(
    private readonly secrets: SecretStore,
    private readonly settings: SettingsStore,
    private readonly tabs: TabManager,
  ) {
    super();
    this.ready = this.load();
    tabs.on('removed', (tab) => {
      for (const map of [this.pending, this.names, this.offers]) map.delete(tab.id);
    });
    this.listen();
  }

  private async load(): Promise<void> {
    const saved = await this.secrets.get(KEY);
    if (saved) this.key = Buffer.from(saved, 'base64');
    const { data } = this.store.data;
    const plain = data && this.key ? unseal(this.key, data) : null;
    if (plain) this.all = (JSON.parse(plain) as unknown[]).filter(isLogin);
    this.intact = plain !== null;
    if (data && plain === null) {
      // Другая учётная запись Windows или повреждённый файл: старое не затираем.
      this.store.data = { ...this.store.data, data: '', lost: data };
      this.key = null;
      this.store.save();
    }
    if (!this.key) {
      this.key = randomBytes(32);
      await this.secrets.set(KEY, this.key.toString('base64'));
    }
    this.emit('change');
  }

  private changed(): void {
    if (!this.key) return;
    this.store.data.data = seal(this.key, JSON.stringify(this.all));
    this.store.save();
    this.emit('change');
  }

  // ---------- Список ----------

  get lost(): boolean {
    return this.store.data.lost !== '';
  }
  get never(): string[] {
    return this.store.data.never;
  }

  /** Без самих паролей. */
  list(): LoginInfo[] {
    return this.all
      .map(({ id, origin, username, time }) => ({ id, origin, host: hostOf(origin), username, time }))
      .sort((a, b) => a.host.localeCompare(b.host) || a.username.localeCompare(b.username));
  }

  reveal(id: string): string {
    return this.all.find((l) => l.id === id)?.password ?? '';
  }

  add(site: string, username: string, password: string): string | null {
    const origin = secureOrigin(/^https?:/i.test(site) ? site : `https://${site}`);
    if (!origin || !hostOf(origin).includes('.') && !origin.startsWith('http:')) return 'Введите адрес сайта, например example.com';
    if (!password) return 'Введите пароль';
    this.put(origin, username.trim(), password);
    return null;
  }

  /** Пароли из файла другого браузера. То, что уже сохранено в Nova, не меняется. */
  include(rows: { url: string; username: string; password: string }[]): { added: number; same: number; kept: number; skipped: number } {
    const count = { added: 0, same: 0, kept: 0, skipped: 0 };
    const known = new Map(this.all.map((l) => [`${l.origin}\n${l.username}`, l]));
    for (const { url, username, password } of rows) {
      const origin = secureOrigin(url);
      if (!origin || !password) {
        count.skipped++;
        continue;
      }
      const old = known.get(`${origin}\n${username}`);
      if (old) count[old.password === password ? 'same' : 'kept']++;
      else {
        const login = { id: randomUUID(), origin, username, password, time: Date.now() };
        known.set(`${origin}\n${username}`, login);
        this.all.push(login);
        count.added++;
      }
    }
    if (count.added) this.changed();
    return count;
  }

  private put(origin: string, username: string, password: string): void {
    const old = this.all.find((l) => l.origin === origin && l.username === username);
    if (old) Object.assign(old, { password, time: Date.now() });
    else this.all.push({ id: randomUUID(), origin, username, password, time: Date.now() });
    this.changed();
  }

  remove(id: string): void {
    this.all = this.all.filter((l) => l.id !== id);
    this.changed();
  }

  allowAgain(site: string): void {
    this.store.data.never = this.never.filter((s) => s !== site);
    this.store.save();
    this.emit('change');
  }

  /** Для синхронизации. */
  entries(): readonly Login[] {
    return this.all;
  }
  merge(items: { key: string; value: unknown }[]): void {
    for (const { key, value } of items) {
      const i = this.all.findIndex((l) => `${l.origin}\n${l.username}` === key);
      if (value === null) {
        if (i >= 0) this.all.splice(i, 1);
      } else if (isLogin(value) && secureOrigin(value.origin) === value.origin) {
        const { origin, username, password, time } = value;
        if (i >= 0) this.all[i] = { ...this.all[i]!, password, time };
        else this.all.push({ id: randomUUID(), origin, username, password, time });
      }
    }
    this.changed();
  }

  // ---------- Для адресной строки ----------

  /** Пароли этого сайта, включая другие его поддомены. */
  forSite(url: string): LoginInfo[] {
    const origin = secureOrigin(url);
    if (!origin) return [];
    const site = siteOf(hostOf(origin));
    return this.list()
      .filter((l) => siteOf(l.host) === site)
      .sort((a, b) => Number(b.origin === origin) - Number(a.origin === origin) || b.time - a.time);
  }

  /** Человек сам выбрал запись в меню браузера. */
  fill(tab: Tab, id: string): void {
    const login = this.all.find((l) => l.id === id);
    const url = tab.wc.getURL();
    if (!login || !this.forSite(url).some((l) => l.id === id)) return;
    tab.wc.mainFrame.send('nova:fill', { username: login.username, password: login.password });
    tab.wc.focus();
  }

  offer(tab: Tab): LoginOffer | null {
    const o = this.offers.get(tab.id);
    if (!o) return null;
    return { host: hostOf(o.origin), username: o.username, update: this.all.some((l) => l.origin === o.origin && l.username === o.username) };
  }

  answer(tab: Tab, action: string): void {
    const o = this.offers.get(tab.id);
    if (!o) return;
    this.offers.delete(tab.id);
    if (action === 'save') this.put(o.origin, o.username, o.password);
    if (action === 'never') {
      this.store.data.never = [...new Set([...this.never, hostOf(o.origin)])];
      this.store.save();
      this.emit('change');
    }
    this.emit('offer');
  }

  // ---------- Страницы ----------

  /**
   * Канал для форм входа. Источник берём у самого фрейма, а не из сообщения,
   * поэтому сайт может получить только свой пароль.
   */
  private listen(): void {
    ipcMain.handle('nova:form', (event, method: unknown, a: unknown, b: unknown) => {
      const tab = this.tabs.byContents(event.sender.id);
      const frame = event.senderFrame;
      if (!tab || !frame) return null;
      const origin = secureOrigin(frame.url);
      // Чужие фреймы внутри страницы паролей не получают.
      if (!origin || frame.origin !== origin || tab.wc.mainFrame.origin !== origin) return null;
      if (method === 'fill') return this.match(tab, origin, text(a));
      if (method === 'name') this.names.set(tab.id, { site: siteOf(hostOf(origin)), username: text(a) });
      if (method === 'login') this.entered(tab, origin, text(a), text(b));
      if (method === 'state' && a === false) this.succeeded(tab);
      return null;
    });
  }

  /** Подстановка только в ответ на настоящее нажатие человека. */
  private match(tab: Tab, origin: string, typed: string): { username: string; password: string } | null {
    if (!this.settings.data.fillPasswords || !this.tabs.hadGesture(tab)) return null;
    const own = this.all.filter((l) => l.origin === origin && (!typed || l.username === typed));
    const login = own.sort((x, y) => y.time - x.time)[0];
    return login ? { username: login.username, password: login.password } : null;
  }

  private entered(tab: Tab, origin: string, name: string, password: string): void {
    const host = hostOf(origin);
    if (!this.settings.data.savePasswords || !password || this.never.includes(host)) return;
    const earlier = this.names.get(tab.id);
    // Почту могли спросить на предыдущей странице.
    const username = name.trim() || (earlier?.site === siteOf(host) ? earlier.username : '');
    if (this.all.some((l) => l.origin === origin && l.username === username && l.password === password)) return;
    this.pending.set(tab.id, { origin, username, password, until: Date.now() + PENDING_MS });
  }

  /** Поля пароля на странице больше нет: значит, вход, скорее всего, удался. */
  private succeeded(tab: Tab): void {
    const p = this.pending.get(tab.id);
    if (!p) return;
    this.pending.delete(tab.id);
    if (Date.now() > p.until) return;
    this.offers.set(tab.id, p);
    this.emit('offer');
  }
}
