import { shell, type Session } from 'electron';
import { EventEmitter } from 'node:events';
import { SYNC_KINDS, type AccountBadge, type AccountDevice, type AccountView, type Bookmark, type SyncKind } from '../../shared/types';
import { CONFIG } from '../config';
import type { Extensions } from '../extensions/manager';
import type { BookmarkStore, HistoryStore } from '../library';
import type { Passwords } from '../passwords';
import type { SecretStore } from '../secrets';
import { SYNCED_SETTINGS, type SettingsStore } from '../settings';
import { JsonStore } from '../store';
import { VaultKeys, createRecoveryKey, passwordKeys } from './crypto';
import { Loopback } from './loopback';
import { CloudError, Supabase, checkProject, type CloudUser, type Project, type Provider } from './supabase';
import { Sync, type Source } from './sync';

const VAULT = 'cloud-vault';
const EVERY_MS = 5 * 60_000;
const AFTER_CHANGE_MS = 15_000;
const NOTE_MS = 400;
const HISTORY_PAGES = 3000;
const ICON_LIMIT = 8 * 1024;
const MIN_PASSWORD = 10;
const NICK_MAX = 32;
const PICTURE_MAX = 60 * 1024;
const LEAVE_MS = 8000;

const LINK_MINUTES = 65;
const BROWSER_MINUTES = 10;

type Result = { ok: boolean; text: string };
type Method = 'password' | Provider;

interface Saved {
  project: Project;
  user: CloudUser | null;
  /** Как человек вошёл. */
  method: Method;
  kinds: SyncKind[];
  /** Виды данных, о которых знала версия, сохранившая настройки. */
  seen: SyncKind[];
  lastSync: number;
  /** Подключён такой же сервер, как у Nova: с профилем и кабинетом на сайте. */
  nova: boolean;
  /** Копия профиля: фото видно сразу и без интернета. */
  profile: Profile | null;
}

interface Profile {
  nick: string;
  /** Картинка строкой data:, пустая, если фото нет. */
  avatar: string;
  /** Когда сервер удалит аккаунт, 0: не собирается. */
  deleteAt: number;
  /** Есть ли пароль: у вошедших через Google его может не быть. */
  password: boolean;
}

/** Вход, который ещё не закончен. */
type Stage =
  | { name: 'mail' | 'browser'; email: string }
  | { name: 'code'; email: string; id: string; wrap: Buffer }
  | { name: 'lock'; user: CloudUser; method: Method; fresh: boolean }
  | { name: 'reset'; user: CloudUser; known: boolean };

const SEEN_BEFORE: SyncKind[] = ['bookmark', 'history', 'setting', 'theme', 'password'];

/** Аккаунт необязателен: без него всё хранится только на этом компьютере. */
export class Account extends EventEmitter<{ change: []; returned: [] }> {
  private readonly store = new JsonStore<Saved>(
    'account',
    { project: { url: '', key: '' }, user: null, method: 'password', kinds: [...SYNC_KINDS], seen: [...SYNC_KINDS], lastSync: 0, nova: false, profile: null },
    (raw, d) => {
      const saved = { ...d, seen: SEEN_BEFORE, ...(raw as Partial<Saved> | null) };
      // Новые виды данных после обновления Nova включены, как и при первом входе.
      const added = SYNC_KINDS.filter((k) => !saved.seen.includes(k));
      return { ...saved, kinds: [...saved.kinds, ...added], seen: [...SYNC_KINDS] };
    },
  );
  private readonly loopback = new Loopback();
  private stage: Stage | null = null;
  private recovery = '';
  private message: Result | null = null;
  private readonly cloud: Supabase;
  private sync: Sync | null = null;
  private keys: VaultKeys | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private error = '';
  /** Последний запрос не дошёл до сервера. */
  private offline = false;
  private external_: Partial<Record<string, boolean>> | null = null;
  private asking: Promise<void> | null = null;
  private looking: Promise<void> | null = null;
  /** Растёт с каждой правкой профиля: ответ, спрошенный до неё, уже устарел. */
  private edits = 0;
  /** Номер фото для панели, 0: фото нет. */
  private photo = 0;
  /** Удаление аккаунта ждёт код из письма. */
  private removal = '';
  private timer: NodeJS.Timeout | null = null;
  private noting: NodeJS.Timeout | null = null;

  constructor(
    service: Session,
    private readonly secrets: SecretStore,
    private readonly settings: SettingsStore,
    private readonly bookmarks: BookmarkStore,
    private readonly history: HistoryStore,
    private readonly passwords: Passwords,
    private readonly extensions: Extensions,
  ) {
    super();
    this.cloud = new Supabase(service, secrets, () => this.project, () => this.emit('change'));
    if (this.store.data.profile?.avatar) this.photo = 1;
    for (const source of [settings, bookmarks, history, passwords, extensions]) source.on('change', () => this.later());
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
    // Ключ не расшифровался, например профиль перенесли с другого компьютера: просим войти снова, а не молчим.
    else if (this.store.data.user) await this.cloud.forget();
    setInterval(() => void this.syncNow(), EVERY_MS).unref();
    // Вход, который не закончили до закрытия Nova.
    if (!this.store.data.user && this.cloud.hasSession) await this.cloud.signOut();
    await this.syncNow();
    this.emit('change');
  }

  /** Проект, заданный человеком, важнее встроенного. */
  private get project(): Project {
    return this.store.data.project.url ? this.store.data.project : CONFIG.supabase;
  }

  /** Наш сервер: на нём есть профиль, устройства и кабинет на сайте. */
  private get nova(): boolean {
    return this.store.data.project.url ? this.store.data.nova : CONFIG.supabase.url !== '';
  }

  /** Кабинет на сайте. */
  get site(): string {
    return this.nova ? `${this.project.url}/account.html` : '';
  }

  private has(kind: SyncKind): boolean {
    return this.store.data.kinds.includes(kind);
  }

  private changed(): void {
    this.store.save();
    this.emit('change');
  }

  view(): AccountView {
    const { user, kinds, lastSync } = this.store.data;
    const { stage } = this;
    return {
      project: this.project.url,
      nova: this.nova,
      site: this.site,
      nick: this.store.data.profile?.nick ?? '',
      avatar: this.store.data.profile?.avatar ?? '',
      deleteAt: this.store.data.profile?.deleteAt ?? 0,
      hasPassword: this.store.data.profile?.password ?? this.store.data.method === 'password',
      removing: this.removal !== '',
      waking: this.cloud.waking,
      taken: this.sync?.taken ?? {},
      providers: this.external_ && (['google', 'apple', 'azure'] as const).filter((p) => this.external_![p] === true),
      builtIn: !this.store.data.project.url && CONFIG.supabase.url !== '',
      stage: stage?.name ?? '',
      fresh: stage?.name === 'lock' && stage.fresh,
      known: stage?.name === 'reset' && stage.known,
      external: (stage?.name === 'lock' ? stage.method : this.store.data.method) !== 'password',
      recovery: this.recovery,
      message: this.message,
      email: (stage ? ('user' in stage ? stage.user.email : stage.email) : '') || (user?.email ?? ''),
      signedIn: user !== null,
      expired: user !== null && !this.cloud.hasSession,
      busy: this.running !== null,
      error: this.error,
      lastSync,
      kinds,
    };
  }

  /** Для кнопки на панели. Почта и сама картинка сюда не входят: состояние рассылается часто. */
  badge(): AccountBadge | null {
    if (!this.project.url) return null;
    const { user, profile, lastSync } = this.store.data;
    const expired = user !== null && !this.cloud.hasSession;
    return {
      signedIn: user !== null,
      nick: profile?.nick ?? '',
      photo: this.photo,
      status: expired ? 'expired' : this.cloud.waking ? 'waking' : this.running ? 'busy' : this.offline ? 'offline' : this.error ? 'error' : 'ok',
      lastSync,
      nova: this.nova,
      deleteAt: profile?.deleteAt ?? 0,
    };
  }

  // ---------- Профиль ----------

  /** Спрашивает у сервера способы входа, а для вошедших профиль. Ошибки не мешают: останется копия. */
  look(): Promise<void> {
    if (this.store.data.user) return this.lookProfile();
    if (!this.project.url || this.external_) return Promise.resolve();
    this.asking ??= this.cloud
      .ping()
      .then(
        (r) => void (this.external_ = r.external),
        () => undefined,
      )
      .finally(() => {
        this.asking = null;
        this.emit('change');
      });
    return this.asking;
  }

  private lookProfile(): Promise<void> {
    const { user } = this.store.data;
    if (!this.nova || !user || !this.cloud.hasSession) return Promise.resolve();
    this.looking ??= (async () => {
      const { edits } = this;
      try {
        const r = await this.cloud.mine<{ nick?: unknown; avatar?: unknown; deleteAt?: unknown; password?: unknown }>('GET', '/nova/summary');
        this.offline = false;
        if (this.store.data.user?.id !== user.id || edits !== this.edits) return;
        this.keepProfile({
          nick: typeof r.nick === 'string' ? r.nick.slice(0, 80) : '',
          avatar: isPicture(r.avatar) ? r.avatar : '',
          deleteAt: Number(r.deleteAt) || 0,
          password: r.password !== false,
        });
      } catch (e) {
        this.offline = lost(e);
      }
    })().finally(() => {
      this.looking = null;
      this.emit('change');
    });
    return this.looking;
  }

  private keepProfile(profile: Profile): void {
    const before = this.store.data.profile;
    if (before?.avatar !== profile.avatar) this.photo = profile.avatar ? this.photo + 1 : 0;
    this.store.data.profile = profile;
    this.changed();
  }

  /** avatar: null удаляет фото. */
  editProfile(nick: string | undefined, avatar: string | null | undefined): Promise<Result> {
    return this.attempt(async () => {
      if (!this.store.data.user) return later;
      if (nick !== undefined && [...nick.trim()].length > NICK_MAX) return { ok: false, text: `Ник не длиннее ${NICK_MAX} символов` };
      if (avatar && !isPicture(avatar)) return { ok: false, text: 'Подойдёт картинка PNG, JPEG или WebP не больше 60 КБ' };
      this.edits++;
      await this.cloud.mine('PUT', '/nova/profile', { ...(nick === undefined ? {} : { nick: nick.trim() }), ...(avatar === undefined ? {} : { avatar }) });
      this.edits++;
      const old = this.store.data.profile ?? { nick: '', avatar: '', deleteAt: 0, password: this.store.data.method === 'password' };
      this.keepProfile({ ...old, ...(nick === undefined ? {} : { nick: nick.trim() }), ...(avatar === undefined ? {} : { avatar: avatar ?? '' }) });
      return { ok: true, text: 'Сохранено' };
    });
  }

  /** Где открыт аккаунт. Строка: почему список не получен. */
  async devices(): Promise<AccountDevice[] | string> {
    try {
      const list = await this.cloud.mine<Record<string, unknown>[]>('GET', '/nova/sessions');
      return list.map((d) => ({
        id: String(d.id),
        current: d.current === true,
        device: String(d.device ?? 'Неизвестное устройство'),
        country: String(d.country ?? ''),
        seen: Number(d.seen) || 0,
      }));
    } catch (e) {
      return message(e);
    }
  }

  async endDevice(id: string): Promise<string | null> {
    try {
      await this.cloud.mine('DELETE', `/nova/sessions?id=${encodeURIComponent(id)}`);
      return null;
    } catch (e) {
      return message(e);
    }
  }

  // ---------- Проект и вход ----------

  async setProject(url: string, key: string): Promise<string | null> {
    if (this.store.data.user) return 'Сначала выйдите из аккаунта';
    this.external_ = null;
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
      const { external, nova } = await this.cloud.ping();
      this.external_ = external;
      this.store.data.nova = nova;
    } catch (e) {
      this.store.data.project = before;
      return message(e);
    }
    this.changed();
    return null;
  }

  async signUp(email: string, password: string, nick = ''): Promise<Result> {
    const name = nick.trim();
    if (this.nova && ([...name].length < 2 || name.includes('@'))) return { ok: false, text: 'Придумайте ник: от 2 до 32 символов, без знака @' };
    if (password.length < MIN_PASSWORD) return tooShort;
    const address = email.trim().toLowerCase();
    return this.attempt(async () => {
      const { auth, wrap } = await passwordKeys(address, password);
      const redirect = await this.loopback.open(LINK_MINUTES, (reply) =>
        this.back(reply, async () => {
          // Ссылку открыли по старому письму: почта подтверждена, но сеанса в ответе нет.
          if (!reply.has('access_token')) {
            this.stage = null;
            return { ok: true, text: 'Почта подтверждена. Войдите в аккаунт' };
          }
          return this.enter(await this.cloud.fromLink(reply, address), wrap);
        }),
      );
      const user = await this.cloud.signUp(address, auth, redirect, this.nova ? name : undefined);
      if (user) {
        this.loopback.close();
        return this.enter(user, wrap);
      }
      this.stage = { name: 'mail', email: address };
      return { ok: true, text: 'Откройте письмо и нажмите на ссылку на этом компьютере, пока Nova запущена: вход завершится сам. Если письма нет, проверьте спам' };
    });
  }

  async signIn(email: string, password: string): Promise<Result> {
    return this.attempt(async () => {
      const address = email.trim().toLowerCase();
      const { auth, wrap } = await passwordKeys(address, password);
      const user = await this.cloud.signIn(address, auth);
      if (typeof user !== 'string') return this.enter(user, wrap);
      this.stage = { name: 'code', email: address, id: user, wrap };
      return done;
    });
  }

  /** Код из письма: второй шаг входа по паролю. */
  enterCode(code: string): Promise<Result> {
    return this.attempt(async () => {
      const { stage } = this;
      if (stage?.name !== 'code') return later;
      return this.enter(await this.cloud.enterCode(stage.id, code.replace(/\s/g, '')), stage.wrap);
    });
  }

  /** Вход через Google, Apple или Microsoft в системном браузере. */
  external(provider: Provider): Promise<Result> {
    return this.attempt(async () => {
      if (!(await this.cloud.ping()).external[provider]) return { ok: false, text: `Вход через ${PROVIDERS[provider]} на сервере не включён` };
      let verifier = '';
      const redirect = await this.loopback.open(BROWSER_MINUTES, (reply) =>
        this.back(reply, async () => {
          const user = await this.cloud.exchange(reply.get('code') ?? '', verifier);
          const vault = await this.vault();
          const mine = this.keyOf(user, vault);
          if (mine) return this.finish(user, mine, provider);
          this.stage = { name: 'lock', user, method: provider, fresh: !vault };
          return done;
        }),
      );
      const login = this.cloud.oauth(provider, redirect);
      verifier = login.verifier;
      this.stage = { name: 'browser', email: '' };
      await shell.openExternal(login.url);
      return done;
    });
  }

  /** Письмо со ссылкой для нового пароля. */
  recover(email: string): Promise<Result> {
    const address = email.trim().toLowerCase();
    return this.attempt(async () => {
      if (!address.includes('@')) return { ok: false, text: 'Введите почту аккаунта' };
      const redirect = await this.loopback.open(LINK_MINUTES, (reply) =>
        this.back(reply, async () => {
          const user = await this.cloud.fromLink(reply, address);
          const vault = await this.vault();
          this.stage = { name: 'reset', user, known: !vault || this.keyOf(user, vault) !== null };
          return done;
        }),
      );
      await this.cloud.recover(address, redirect);
      this.stage = { name: 'mail', email: address };
      return { ok: true, text: 'Если такой аккаунт есть, письмо уже в пути. Откройте ссылку из него на этом компьютере, пока Nova запущена' };
    });
  }

  /** Пароль шифрования после входа через Google или Microsoft. */
  unlock(password: string): Promise<Result> {
    return this.attempt(async () => {
      const { stage } = this;
      if (stage?.name !== 'lock') return later;
      if (stage.fresh && password.length < MIN_PASSWORD) return tooShort;
      const { wrap } = await passwordKeys(stage.user.email, password);
      if (!stage.fresh && !VaultKeys.unwrap(wrap, await this.vault())) return { ok: false, text: 'Пароль шифрования не подошёл' };
      return this.enter(stage.user, wrap, stage.method);
    });
  }

  /**
   * Новый пароль. Данные в облаке открывает ключ с этого компьютера или ключ
   * восстановления. Без них остаётся стереть облако и загрузить всё отсюда.
   */
  reset(password: string, recoveryKey: string, erase: boolean): Promise<Result> {
    return this.attempt(async () => {
      const { stage } = this;
      if (stage?.name !== 'lock' && stage?.name !== 'reset') return later;
      if (password.length < MIN_PASSWORD) return tooShort;
      const { user } = stage;
      const method = stage.name === 'lock' ? stage.method : 'password';
      const { auth, wrap } = await passwordKeys(user.email, password);
      const vault = await this.vault();
      const keys = this.keyOf(user, vault) ?? (recoveryKey.trim() ? VaultKeys.recover(recoveryKey, vault) : null);
      if (vault && !keys && recoveryKey.trim()) return { ok: false, text: 'Ключ восстановления не подошёл' };
      if (vault && !keys && !erase) return { ok: false, text: 'Введите ключ восстановления' };
      const save = (wrapped: string[]): Promise<null> => this.saveVault(user, wrapped);
      // Сначала ключ данных, потом пароль: обрыв посередине не закроет доступ.
      const recovery = VaultKeys.byRecovery(vault);
      if (keys) await save([...VaultKeys.byPassword(vault), ...keys.pack([wrap], recovery)]);
      if (stage.name === 'reset') {
        await this.cloud.setPassword(auth).catch((e: unknown) => {
          if (!(e instanceof CloudError) || e.code !== 'same_password') throw e;
        });
      }
      if (keys) {
        await save(keys.pack([wrap], recovery));
        return this.finish(user, keys, method);
      }
      if (vault) await this.eraseCloud(user);
      this.sync?.reset();
      return this.enter(user, wrap, method);
    });
  }

  /** Человек передумал. */
  async cancel(): Promise<void> {
    this.loopback.close();
    const { stage } = this;
    this.stage = null;
    this.message = null;
    if (stage?.name === 'lock' && !this.store.data.user) await this.cloud.signOut();
    if (stage?.name === 'reset' && !this.store.data.user) await this.cloud.signOut();
    this.emit('change');
  }

  /** Общая обработка ошибок для всех способов входа. */
  private async attempt(work: () => Promise<Result>): Promise<Result> {
    this.message = null;
    try {
      return await work();
    } catch (e) {
      return { ok: false, text: message(e) };
    } finally {
      this.emit('change');
    }
  }

  /** Человек вернулся из системного браузера. Возвращает текст для той страницы. */
  private async back(reply: URLSearchParams, work: () => Promise<Result>): Promise<string> {
    const result = await this.attempt(async () => {
      if (reply.has('error') || reply.has('error_code')) throw new CloudError(reply.get('error_code') || reply.get('error') || '', 400);
      return work();
    });
    if (!result.ok && (this.stage?.name === 'mail' || this.stage?.name === 'browser')) this.stage = null;
    this.message = result.text ? result : null;
    this.emit('change');
    this.emit('returned');
    return result.ok ? 'Готово. Эту вкладку можно закрыть, продолжайте в Nova.' : `${result.text}. Вернитесь в Nova.`;
  }

  // ---------- Ключ данных ----------

  /** Ключ этого аккаунта, если он есть на компьютере и ещё подходит к облаку. */
  private keyOf(user: CloudUser, vault: unknown): VaultKeys | null {
    return vault && this.store.data.user?.id === user.id && this.keys?.fits(vault) ? this.keys : null;
  }

  private async vault(): Promise<unknown> {
    const [row] = await this.cloud.table<{ wrapped: unknown }[]>('GET', 'nova_vault?select=wrapped');
    return row?.wrapped;
  }

  private saveVault(user: CloudUser, wrapped: string[]): Promise<null> {
    return this.cloud.table('PATCH', `nova_vault?user_id=eq.${user.id}`, { wrapped }, 'return=minimal');
  }

  private async enter(user: CloudUser, wrap: Buffer, method: Method = 'password'): Promise<Result> {
    try {
      let wrapped = await this.vault();
      let recovery = '';
      if (!wrapped) {
        recovery = createRecoveryKey();
        const fresh = VaultKeys.create();
        // Два устройства могли создать ключ одновременно: побеждает первое.
        const row = { user_id: user.id, wrapped: fresh.pack([wrap], [fresh.wrapForRecovery(recovery)]) };
        await this.cloud.table('POST', 'nova_vault', row, 'resolution=ignore-duplicates,return=minimal');
        wrapped = await this.vault();
        if (!VaultKeys.recover(recovery, wrapped)) recovery = '';
      }
      const keys = VaultKeys.unwrap(wrap, wrapped);
      if (!keys) {
        // Пароль шифрования меняли, когда входили через Google или Microsoft.
        this.stage = { name: 'lock', user, method, fresh: false };
        return { ok: false, text: 'Вход выполнен, но данные в облаке зашифрованы другим паролем. Введите его' };
      }
      if (recovery) this.recovery = recovery;
      return await this.finish(user, keys, method);
    } catch (e) {
      await this.cloud.signOut();
      throw e;
    }
  }

  private async finish(user: CloudUser, keys: VaultKeys, method: Method): Promise<Result> {
    // Другой ключ данных: в облаке всё начато заново, объединяемся с ним как в первый раз.
    if (this.store.data.user?.id !== user.id || !this.keys?.root.equals(keys.root)) this.sync?.reset();
    await this.secrets.set(VAULT, keys.root.toString('base64'));
    this.keys = keys;
    this.stage = null;
    this.error = '';
    // Профиль другого человека показывать нельзя даже мгновение.
    if (this.store.data.user?.id !== user.id) this.dropProfile();
    this.store.data = { ...this.store.data, user, method };
    this.changed();
    void this.lookProfile();
    void this.syncNow();
    return done;
  }

  async signOut(): Promise<void> {
    // Последние правки успевают уйти, но спящий сервер выход не задерживает.
    await Promise.race([this.syncNow(), new Promise((r) => setTimeout(r, LEAVE_MS))]);
    await this.leave();
    await this.cloud.signOut();
  }

  private dropProfile(): void {
    this.edits++;
    this.photo = 0;
    this.store.data.profile = null;
  }

  /** Забывает аккаунт на этом компьютере. Закладки, история и пароли остаются. */
  private async leave(): Promise<void> {
    await this.secrets.set(VAULT, '');
    this.keys = null;
    this.stage = null;
    this.recovery = '';
    this.message = null;
    this.sync?.reset();
    this.error = '';
    this.offline = false;
    this.removal = '';
    this.dropProfile();
    this.store.data = { ...this.store.data, user: null, method: 'password', lastSync: 0 };
    this.changed();
  }

  setPassword(current: string, next: string): Promise<Result> {
    return this.attempt(async () => {
      const { user, method } = this.store.data;
      const { keys } = this;
      if (!user || !keys) return later;
      if (next.length < MIN_PASSWORD) return tooShort;
      const old = await passwordKeys(user.email, current);
      const fresh = await passwordKeys(user.email, next);
      if (method === 'password' && typeof (await this.cloud.signIn(user.email, old.auth)) === 'string') return onSite;
      const vault = await this.vault();
      const recovery = VaultKeys.byRecovery(vault);
      if (method !== 'password') {
        // Пароль шифрования сервер не знает, поэтому проверяем его сами.
        if (!VaultKeys.unwrap(old.wrap, vault)) return { ok: false, text: 'Текущий пароль шифрования не подошёл' };
        await this.saveVault(user, keys.pack([fresh.wrap], recovery));
        return { ok: true, text: 'Пароль шифрования изменён' };
      }
      // Пока меняется пароль, подходят оба: обрыв связи не закроет доступ к данным.
      await this.saveVault(user, keys.pack([old.wrap, fresh.wrap], recovery));
      try {
        await this.cloud.setPassword(fresh.auth, old.auth);
      } catch (e) {
        if (e instanceof CloudError && e.code !== 'network') await this.saveVault(user, keys.pack([old.wrap], recovery));
        throw e;
      }
      await this.saveVault(user, keys.pack([fresh.wrap], recovery));
      return { ok: true, text: 'Пароль изменён' };
    });
  }

  /** Прежний ключ восстановления перестаёт работать. */
  newRecoveryKey(): Promise<Result> {
    return this.attempt(async () => {
      const { user } = this.store.data;
      if (!user || !this.keys) return later;
      const key = createRecoveryKey();
      await this.saveVault(user, [...VaultKeys.byPassword(await this.vault()), ...this.keys.pack([], [this.keys.wrapForRecovery(key)])]);
      this.recovery = key;
      return done;
    });
  }

  forgetRecovery(): void {
    this.recovery = '';
    this.emit('change');
  }

  private async eraseCloud(user: CloudUser): Promise<void> {
    await this.cloud.table('DELETE', `nova_items?user_id=eq.${user.id}`, undefined, 'return=minimal');
    await this.cloud.table('DELETE', `nova_vault?user_id=eq.${user.id}`, undefined, 'return=minimal');
  }

  /** Стирает всё в облаке и выходит. На компьютере данные остаются. */
  async wipe(): Promise<string | null> {
    const { user } = this.store.data;
    if (!user) return null;
    try {
      await this.running;
      await this.eraseCloud(user);
    } catch (e) {
      return message(e);
    }
    this.keys = null;
    await this.signOut();
    return null;
  }

  /** Удаляет сам аккаунт. На компьютере данные остаются. Наш сервер ждёт неделю и сначала присылает код. */
  remove(password: string): Promise<Result> {
    return this.attempt(async () => {
      const { user, method, profile } = this.store.data;
      if (!user) return later;
      if (this.nova) {
        const auth = profile?.password === false ? '' : (await passwordKeys(user.email, password)).auth;
        const r = await this.cloud.mine<{ id?: string; at?: number }>('POST', '/nova/delete', { password: auth });
        if (!r.id) return this.planned(r.at);
        this.removal = r.id;
        return { ok: true, text: 'Мы отправили код на почту аккаунта. Введите его, чтобы подтвердить удаление' };
      }
      await this.running;
      if (method === 'password' && typeof (await this.cloud.signIn(user.email, (await passwordKeys(user.email, password)).auth)) === 'string') return onSite;
      this.keys = null;
      try {
        await this.cloud.deleteUser();
      } catch (e) {
        const root = await this.secrets.get(VAULT);
        if (root) this.keys = new VaultKeys(Buffer.from(root, 'base64'));
        throw e;
      }
      await this.leave();
      return { ok: true, text: 'Аккаунт удалён. Данные на этом компьютере остались' };
    });
  }

  /** Код из письма для удаления. Пустой: человек передумал. */
  confirmRemoval(code: string): Promise<Result> {
    return this.attempt(async () => {
      const id = this.removal;
      if (!code.trim()) {
        this.removal = '';
        return done;
      }
      if (!id) return later;
      const r = await this.cloud.mine<{ at?: number }>('PUT', '/nova/delete', { id, code: code.replace(/\s/g, '') });
      return this.planned(r.at);
    });
  }

  private planned(at = 0): Result {
    this.removal = '';
    const { profile } = this.store.data;
    if (profile) this.keepProfile({ ...profile, deleteAt: at });
    void this.lookProfile();
    return { ok: true, text: `Аккаунт удалится ${new Date(at).toLocaleDateString('ru', { day: 'numeric', month: 'long' })}. До этого дня удаление можно отменить на сайте` };
  }

  // ---------- Код для просмотра паролей ----------

  /** Вошёл ли человек в аккаунт, на почту которого можно прислать код. */
  get canReveal(): boolean {
    return this.store.data.user !== null && this.keys !== null && this.cloud.hasSession;
  }

  async askReveal(): Promise<{ id: string } | { error: string }> {
    if (!this.canReveal) return { error: 'Сначала войдите в аккаунт Nova' };
    if (!this.nova) return { error: 'Ваш сервер не умеет присылать коды. Пароли можно подставлять на сайтах, но не смотреть' };
    try {
      const { id } = await this.cloud.mine<{ id?: string }>('POST', '/nova/reveal', {});
      return id ? { id } : { error: message(null) };
    } catch (e) {
      return { error: revealText(e) };
    }
  }

  /** over: этот код больше не подойдёт, нужен новый. */
  async checkReveal(id: string, code: string): Promise<{ error: string | null; over: boolean }> {
    try {
      await this.cloud.mine('PUT', '/nova/reveal', { id, code: code.replace(/\s/g, '') });
      return { error: null, over: true };
    } catch (e) {
      return { error: revealText(e), over: e instanceof CloudError && e.code === 'code_expired' };
    }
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
      const { keys, sync } = this;
      if (keys && sync) void this.withPasswords(() => sync.note(keys));
    }, NOTE_MS);
    if (!this.keys || this.running) {
      this.again = this.running !== null;
      return;
    }
    this.timer ??= setTimeout(() => void this.syncNow(), AFTER_CHANGE_MS);
  }

  /** Пароли расшифрованы только на время сверки, и только если они вообще синхронизируются. */
  private withPasswords<T>(work: () => T | Promise<T>): Promise<T> {
    return this.has('password') ? this.passwords.use(work) : Promise.resolve(work());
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
        const bad = await this.withPasswords(() => sync.run(keys, user.id));
        this.error = bad ? `Не удалось расшифровать записей: ${bad}` : '';
        this.store.data.lastSync = Date.now();
        this.offline = false;
        void this.lookProfile();
      } catch (e) {
        // Без связи это не ошибка: данные на месте, попробуем позже.
        this.offline = lost(e);
        this.error = this.offline ? '' : message(e);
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
    const { settings, bookmarks, history, passwords, extensions } = this;
    return {
      setting: {
        deletes: false,
        joint: true,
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
      extension: {
        deletes: true,
        intact: extensions.sharedIntact,
        read: () => new Map([...extensions.sharedList()].map(([id, { name, time }]) => [id, { value: { name }, time }])),
        write: (items) => extensions.mergeShared(items),
      },
    };
  }
}

const PROVIDERS: Record<Provider, string> = { google: 'Google', apple: 'Apple', azure: 'Microsoft' };
/** Не дошло до сервера: нет сети или он ещё спит. */
const lost = (e: unknown): boolean => e instanceof CloudError && ['network', 'asleep'].includes(e.code);
const revealText = (e: unknown): string => {
  if (lost(e)) return 'Нет связи с сервером, поэтому пароли сейчас не показываются. На сайтах они подставляются как обычно';
  if (e instanceof CloudError && e.code === 'code_expired') return 'Код устарел, или попытки закончились. Запросите новый';
  if (e instanceof CloudError && e.status === 404) return 'Сервер Nova пока не умеет присылать этот код. Попробуйте позже';
  return message(e);
};
/** Только картинка и ничего больше: строка пришла с сервера и попадёт на страницы Nova. */
const isPicture = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= PICTURE_MAX * 1.4 && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(v);

const done: Result = { ok: true, text: '' };
const onSite: Result = { ok: false, text: 'У аккаунта включён двухэтапный вход. Сделайте это в кабинете на сайте' };
const later: Result = { ok: false, text: 'Сначала войдите в аккаунт' };
const tooShort: Result = { ok: false, text: `Пароль должен быть не короче ${MIN_PASSWORD} символов` };

const message = (e: unknown): string => {
  if (!(e instanceof CloudError)) console.error('Аккаунт:', e instanceof Error ? e.message : 'ошибка');
  return e instanceof Error ? e.message : 'Неизвестная ошибка';
};
