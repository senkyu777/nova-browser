import type { Session } from 'electron';
import { EventEmitter } from 'node:events';
import { SYNC_KINDS, type AccountView, type Bookmark, type SyncKind } from '../../shared/types';
import type { BookmarkStore, HistoryStore } from '../library';
import type { Passwords } from '../passwords';
import type { SecretStore } from '../secrets';
import { SYNCED_SETTINGS, type SettingsStore } from '../settings';
import { JsonStore } from '../store';
import { VaultKeys, passwordKeys } from './crypto';
import { CloudError, Supabase, checkProject, type CloudUser, type Project } from './supabase';
import { Sync, type Source } from './sync';

const VAULT = 'cloud-vault';
const EVERY_MS = 5 * 60_000;
const AFTER_CHANGE_MS = 15_000;
const NOTE_MS = 400;
const HISTORY_PAGES = 3000;
const ICON_LIMIT = 8 * 1024;
const MIN_PASSWORD = 10;

interface Saved {
  project: Project;
  user: CloudUser | null;
  kinds: SyncKind[];
  lastSync: number;
}

/** Аккаунт необязателен: без него всё хранится только на этом компьютере. */
export class Account extends EventEmitter<{ change: [] }> {
  private readonly store = new JsonStore<Saved>(
    'account',
    { project: { url: '', key: '' }, user: null, kinds: [...SYNC_KINDS], lastSync: 0 },
    (raw, d) => ({ ...d, ...(raw as Partial<Saved> | null) }),
  );
  private readonly cloud: Supabase;
  private sync: Sync | null = null;
  private keys: VaultKeys | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private error = '';
  private timer: NodeJS.Timeout | null = null;
  private noting: NodeJS.Timeout | null = null;

  constructor(
    service: Session,
    private readonly secrets: SecretStore,
    private readonly settings: SettingsStore,
    private readonly bookmarks: BookmarkStore,
    private readonly history: HistoryStore,
    private readonly passwords: Passwords,
  ) {
    super();
    this.cloud = new Supabase(service, secrets, () => this.store.data.project);
    for (const source of [settings, bookmarks, history, passwords]) source.on('change', () => this.later());
    history.on('forget', (urls) => {
      if (this.keys && this.has('history')) this.sync?.forgetHistory(this.keys, urls);
    });
    history.on('clear', () => {
      if (this.store.data.user && this.has('history')) this.sync?.clearHistory();
    });
    void this.start();
  }

  private async start(): Promise<void> {
    await this.passwords.ready;
    this.sync = new Sync(this.cloud, this.sources(), () => SYNC_KINDS.filter((k) => this.has(k)));
    const root = this.store.data.user ? await this.secrets.get(VAULT) : '';
    if (root) this.keys = new VaultKeys(Buffer.from(root, 'base64'));
    setInterval(() => void this.syncNow(), EVERY_MS).unref();
    await this.syncNow();
    this.emit('change');
  }

  private has(kind: SyncKind): boolean {
    return this.store.data.kinds.includes(kind);
  }

  private changed(): void {
    this.store.save();
    this.emit('change');
  }

  view(): AccountView {
    const { project, user, kinds, lastSync } = this.store.data;
    return {
      project: project.url,
      email: user?.email ?? '',
      signedIn: user !== null,
      expired: user !== null && !this.cloud.hasSession,
      busy: this.running !== null,
      error: this.error,
      lastSync,
      kinds,
    };
  }

  // ---------- Проект и вход ----------

  async setProject(url: string, key: string): Promise<string | null> {
    if (this.store.data.user) return 'Сначала выйдите из аккаунта';
    if (!url) {
      this.store.data.project = { url: '', key: '' };
      this.changed();
      return null;
    }
    const project = checkProject(url, key);
    if (typeof project === 'string') return project;
    const before = this.store.data.project;
    this.store.data.project = project;
    try {
      await this.cloud.ping();
    } catch (e) {
      this.store.data.project = before;
      return message(e);
    }
    this.changed();
    return null;
  }

  async signUp(email: string, password: string): Promise<{ ok: boolean; text: string }> {
    if (password.length < MIN_PASSWORD) return { ok: false, text: `Пароль должен быть не короче ${MIN_PASSWORD} символов` };
    try {
      const { auth, wrap } = await passwordKeys(email, password);
      const user = await this.cloud.signUp(email.trim().toLowerCase(), auth);
      if (!user) return { ok: true, text: 'Откройте письмо от Supabase, подтвердите почту и войдите. Если письма нет, проверьте спам' };
      return await this.enter(user, wrap);
    } catch (e) {
      return { ok: false, text: message(e) };
    }
  }

  async signIn(email: string, password: string): Promise<{ ok: boolean; text: string }> {
    try {
      const { auth, wrap } = await passwordKeys(email, password);
      return await this.enter(await this.cloud.signIn(email.trim().toLowerCase(), auth), wrap);
    } catch (e) {
      return { ok: false, text: message(e) };
    }
  }

  private async vault(): Promise<unknown> {
    const [row] = await this.cloud.table<{ wrapped: unknown }[]>('GET', 'nova_vault?select=wrapped');
    return row?.wrapped;
  }

  private async enter(user: CloudUser, wrap: Buffer): Promise<{ ok: boolean; text: string }> {
    try {
      let wrapped = await this.vault();
      if (!wrapped) {
        // Два устройства могли создать ключ одновременно: побеждает первое.
        const row = { user_id: user.id, wrapped: [VaultKeys.create().wrap(wrap)] };
        await this.cloud.table('POST', 'nova_vault', row, 'resolution=ignore-duplicates,return=minimal');
        wrapped = await this.vault();
      }
      const keys = VaultKeys.unwrap(wrap, wrapped);
      if (!keys) throw new Error('Вход выполнен, но данные в облаке зашифрованы другим паролем');
      if (this.store.data.user?.id !== user.id) this.sync?.reset();
      await this.secrets.set(VAULT, keys.root.toString('base64'));
      this.keys = keys;
    } catch (e) {
      await this.cloud.signOut();
      return { ok: false, text: message(e) };
    }
    this.store.data.user = user;
    this.changed();
    void this.syncNow();
    return { ok: true, text: '' };
  }

  async signOut(): Promise<void> {
    await this.syncNow();
    await this.cloud.signOut();
    await this.secrets.set(VAULT, '');
    this.keys = null;
    this.sync?.reset();
    this.error = '';
    this.store.data = { ...this.store.data, user: null, lastSync: 0 };
    this.changed();
  }

  async setPassword(current: string, next: string): Promise<{ ok: boolean; text: string }> {
    const { user } = this.store.data;
    if (!user || !this.keys) return { ok: false, text: 'Сначала войдите в аккаунт' };
    if (next.length < MIN_PASSWORD) return { ok: false, text: `Пароль должен быть не короче ${MIN_PASSWORD} символов` };
    try {
      const old = await passwordKeys(user.email, current);
      const fresh = await passwordKeys(user.email, next);
      await this.cloud.signIn(user.email, old.auth);
      const save = (keys: Buffer[]): Promise<null> =>
        this.cloud.table('PATCH', `nova_vault?user_id=eq.${user.id}`, { wrapped: keys.map((k) => this.keys!.wrap(k)) }, 'return=minimal');
      // Пока меняется пароль, подходят оба: обрыв связи не закроет доступ к данным.
      await save([old.wrap, fresh.wrap]);
      try {
        await this.cloud.setPassword(old.auth, fresh.auth);
      } catch (e) {
        if (e instanceof CloudError && e.code !== 'network') await save([old.wrap]);
        throw e;
      }
      await save([fresh.wrap]);
      return { ok: true, text: 'Пароль изменён' };
    } catch (e) {
      return { ok: false, text: message(e) };
    }
  }

  /** Стирает всё в облаке и выходит. На компьютере данные остаются. */
  async wipe(): Promise<string | null> {
    const { user } = this.store.data;
    if (!user) return null;
    try {
      await this.running;
      await this.cloud.table('DELETE', `nova_items?user_id=eq.${user.id}`, undefined, 'return=minimal');
      await this.cloud.table('DELETE', `nova_vault?user_id=eq.${user.id}`, undefined, 'return=minimal');
    } catch (e) {
      return message(e);
    }
    this.keys = null;
    await this.signOut();
    return null;
  }

  setKind(kind: SyncKind, on: boolean): void {
    if (!SYNC_KINDS.includes(kind) || this.has(kind) === on) return;
    const { kinds } = this.store.data;
    this.store.data.kinds = on ? [...kinds, kind] : kinds.filter((k) => k !== kind);
    this.sync?.restart(kind);
    this.changed();
    if (on) void this.syncNow();
  }

  // ---------- Синхронизация ----------

  private later(): void {
    this.noting ??= setTimeout(() => {
      this.noting = null;
      if (this.keys) this.sync?.note(this.keys);
    }, NOTE_MS);
    if (!this.keys || this.running) {
      this.again = this.running !== null;
      return;
    }
    this.timer ??= setTimeout(() => void this.syncNow(), AFTER_CHANGE_MS);
  }

  syncNow(): Promise<void> {
    if (this.running) return this.running;
    const { user } = this.store.data;
    const { keys, sync } = this;
    if (!user || !keys || !sync || !this.cloud.hasSession) return Promise.resolve();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.again = false;
    this.running = (async () => {
      try {
        const bad = await sync.run(keys, user.id);
        this.error = bad ? `Не удалось расшифровать записей: ${bad}` : '';
        this.store.data.lastSync = Date.now();
      } catch (e) {
        this.error = message(e);
      }
    })().finally(() => {
      this.running = null;
      this.changed();
      if (this.again) this.later();
    });
    this.emit('change');
    return this.running;
  }

  private sources(): Record<SyncKind, Source> {
    const { settings, bookmarks, history, passwords } = this;
    return {
      setting: {
        deletes: false,
        intact: settings.intact,
        read: () => new Map(SYNCED_SETTINGS.map((k) => [k, { value: settings.data[k], time: 0 }])),
        write: (items) => settings.merge(Object.fromEntries(items.filter((i) => i.value !== null).map((i) => [i.key, i.value]))),
      },
      theme: {
        deletes: true,
        intact: settings.intact,
        read: () => new Map(settings.data.customThemes.map((t) => [t.id, { value: { name: t.name, palette: t.palette }, time: 1 }])),
        write: (items) => {
          const themes = new Map<string, unknown>(settings.data.customThemes.map((t) => [t.id, t]));
          for (const { key, value } of items) {
            if (value === null) themes.delete(key);
            else themes.set(key, { ...(value as object), id: key });
          }
          settings.merge({ customThemes: [...themes.values()] });
        },
      },
      bookmark: {
        deletes: true,
        intact: bookmarks.intact,
        read: () =>
          new Map(
            bookmarks.list().map((b) => {
              const favicon = (b.favicon?.length ?? 0) < ICON_LIMIT ? b.favicon : null;
              return [b.url, { value: { title: b.title, favicon, time: b.time }, time: b.time }];
            }),
          ),
        write: (items) => bookmarks.merge(items.map(({ key, value }) => ({ url: key, value: value as Omit<Bookmark, 'id' | 'url'> | null }))),
      },
      history: {
        deletes: false,
        intact: history.intact,
        read: () => new Map(history.pages(HISTORY_PAGES).map((e) => [e.url, { value: { title: e.title, time: e.time }, time: e.time }])),
        write: (items) => history.merge(items as { key: string; value: { title: string; time: number } | number | null }[]),
      },
      password: {
        deletes: true,
        intact: passwords.intact,
        read: () =>
          new Map(
            passwords
              .entries()
              .map(({ origin, username, password, time }) => [`${origin}\n${username}`, { value: { origin, username, password, time }, time }]),
          ),
        write: (items) => passwords.merge(items),
      },
    };
  }
}

const message = (e: unknown): string => {
  if (!(e instanceof CloudError)) console.error('Аккаунт:', e instanceof Error ? e.message : 'ошибка');
  return e instanceof Error ? e.message : 'Неизвестная ошибка';
};
