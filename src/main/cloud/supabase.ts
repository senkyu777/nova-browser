import type { Session } from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import type { SecretStore } from '../secrets';

const REFRESH = 'cloud-refresh';
/** Бесплатный сервер засыпает, и первый ответ идёт до минуты. */
const TIMEOUT_MS = 90_000;
/** Дольше этого обычный ответ не идёт: сервер, скорее всего, просыпается. */
const SLOW_MS = 4000;
const RETRY_MS = 3000;
/** Столько ждём прощания с сервером при выходе. */
const BYE_MS = 4000;

export class CloudError extends Error {
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(describe(code, status));
  }
}

const TEXTS: Record<string, string> = {
  invalid_credentials: 'Неверная почта или пароль',
  email_not_confirmed: 'Сначала подтвердите почту по ссылке из письма',
  user_already_exists: 'Аккаунт с этой почтой уже есть. Войдите в него',
  email_exists: 'Аккаунт с этой почтой уже есть. Войдите в него',
  email_address_invalid: 'Проверьте адрес почты',
  validation_failed: 'Проверьте адрес почты',
  over_email_send_rate_limit: 'Письма отправлялись слишком часто. Попробуйте через час',
  over_request_rate_limit: 'Слишком много попыток. Подождите несколько минут',
  signup_disabled: 'Регистрация на сервере выключена',
  email_provider_disabled: 'Вход по почте на сервере выключен',
  weak_password: 'Сервер не принял пароль: он требует более сложный',
  same_password: 'Новый пароль совпадает со старым',
  reauthentication_needed: 'Сервер требует подтвердить смену пароля кодом из письма, Nova этого не умеет',
  network: 'Нет связи с сервером',
  asleep: 'Сервер не ответил. Nova попробует ещё раз позже',
  code_expired: 'Код устарел. Войдите ещё раз, и придёт новый',
  code_wrong: 'Код не подошёл. Проверьте цифры в письме',
  mail_disabled: 'Письма на этом сервере не настроены',
  nick_long: 'Ник не длиннее 32 символов',
  nick_invalid: 'В нике от 2 до 32 символов, без знака @',
  nick_taken: 'Этот ник уже занят. Придумайте другой',
  bad_picture: 'Подойдёт картинка PNG, JPEG или WebP',
  quota: 'Место в облаке закончилось. Выключите синхронизацию истории или сотрите лишнее',
  PGRST205: 'В проекте нет таблиц Nova. Выполните SQL из настроек аккаунта',
  '42P01': 'В проекте нет таблиц Nova. Выполните SQL из настроек аккаунта',
  '42501': 'Нет доступа к таблицам. Выполните SQL из настроек аккаунта ещё раз',
  expired: 'Сеанс закончился. Войдите снова',
  otp_expired: 'Ссылка из письма устарела или уже использована. Запросите новую',
  access_denied: 'Вход отменён',
  flow_state_expired: 'Вход занял слишком много времени. Попробуйте ещё раз',
  flow_state_not_found: 'Вход устарел. Попробуйте ещё раз',
  provider_email_needs_verification: 'Сервис не подтвердил вашу почту. Проверьте её и попробуйте снова',
  email_address_not_authorized: 'Встроенная почта Supabase пишет только участникам проекта. Подключите в проекте свой SMTP',
  PGRST202: 'В проекте нет функции удаления. Выполните SQL из настроек аккаунта ещё раз',
  foreign: 'Ссылка из письма относится к другому аккаунту',
};

function describe(code: string, status: number): string {
  if (Object.hasOwn(TEXTS, code)) return TEXTS[code]!;
  if (status === 401 || status === 403) return 'Сервер не принял ключ проекта';
  if (status === 429) return TEXTS.over_request_rate_limit!;
  if (status >= 500) return 'Сервер временно не работает. Попробуйте позже';
  return `Ошибка сервера: ${code || status}`;
}

export interface Project {
  url: string;
  key: string;
}
export type Provider = 'google' | 'apple' | 'azure';
export interface CloudUser {
  id: string;
  email: string;
}

interface TokenReply {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: { id: string; email?: string };
  /** Включён двухэтапный вход: номер запроса, к которому подойдёт код из письма. */
  mfa?: string;
  /** Пустой список: такой аккаунт уже есть, Supabase не говорит об этом прямо. */
  identities?: unknown[];
}

const query = (redirect: string): string => `redirect_to=${encodeURIComponent(redirect)}`;

/** Проверяет адрес и ключ проекта. Секретный ключ давать браузеру нельзя. */
export function checkProject(url: string, key: string): Project | string {
  let base: URL;
  try {
    base = new URL(/^https?:/i.test(url.trim()) ? url.trim() : `https://${url.trim()}`);
  } catch {
    return 'Введите адрес проекта, например https://abcd.supabase.co';
  }
  const local = /^(localhost|127\.0\.0\.1)$/.test(base.hostname);
  if (base.protocol !== 'https:' && !local) return 'Адрес проекта должен начинаться с https://';
  const k = key.trim();
  if (!/^[\w.-]{20,}$/.test(k)) return 'Введите ключ проекта (publishable или anon)';
  let role = '';
  try {
    role = String(JSON.parse(Buffer.from(k.split('.')[1] ?? '', 'base64url').toString()).role ?? '');
  } catch {
    /* новый формат ключа, это не JWT */
  }
  if (k.startsWith('sb_secret_') || role === 'service_role') {
    return 'Это секретный ключ, он открывает данные всех пользователей. Нужен publishable или anon';
  }
  return { url: base.origin, key: k };
}

/** Минимальный клиент Supabase: вход и таблицы. */
export class Supabase {
  private access = '';
  private expires = 0;
  private refreshing: Promise<void> | null = null;

  constructor(
    private readonly service: Session,
    private readonly secrets: SecretStore,
    private readonly project: () => Project,
    private readonly wakingChanged: () => void,
  ) {}

  private slow = 0;

  /** Ответа нет дольше обычного. */
  get waking(): boolean {
    return this.slow > 0;
  }

  private nap(by: 1 | -1): void {
    const before = this.waking;
    this.slow += by;
    if (before !== this.waking) this.wakingChanged();
  }

  get hasSession(): boolean {
    return this.secrets.has(REFRESH);
  }

  private async send<T>(path: string, init: { method?: string; body?: unknown; token?: string; prefer?: string }): Promise<T> {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      this.nap(1);
    }, SLOW_MS);
    try {
      return await this.ask<T>(path, init, Date.now() + TIMEOUT_MS);
    } finally {
      clearTimeout(timer);
      if (late) this.nap(-1);
    }
  }

  private async ask<T>(path: string, init: { method?: string; body?: unknown; token?: string; prefer?: string }, until: number): Promise<T> {
    const { url, key } = this.project();
    let res: Response;
    let text: string;
    try {
      res = await this.service.fetch(url + path, {
        method: init.method ?? 'GET',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(Math.max(1000, until - Date.now())),
        headers: {
          apikey: key,
          ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(init.prefer ? { prefer: init.prefer } : {}),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
      text = await res.text();
    } catch {
      throw new CloudError(Date.now() >= until - 100 ? 'asleep' : 'network', 0);
    }
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      if (res.ok) throw new CloudError('network', 0);
      // Страница хостинга вместо ответа сервера: сам сервер ещё запускается и запроса не видел.
      if ([502, 503, 504].includes(res.status)) {
        if (Date.now() + RETRY_MS > until) throw new CloudError('asleep', 0);
        await new Promise((done) => setTimeout(done, RETRY_MS));
        return this.ask<T>(path, init, until);
      }
    }
    if (!res.ok) {
      const e = (data ?? {}) as { error_code?: string; code?: unknown };
      throw new CloudError(e.error_code ?? (typeof e.code === 'string' ? e.code : ''), res.status);
    }
    return data as T;
  }

  /** Проверка проекта: включённые способы входа и сервер ли это Nova. */
  async ping(): Promise<{ external: Partial<Record<string, boolean>>; nova: boolean }> {
    const r = await this.send<{ external?: Record<string, boolean>; nova?: object } | null>('/auth/v1/settings', {});
    return { external: r?.external ?? {}, nova: r?.nova !== undefined };
  }

  /** null: нужно подтвердить почту. Повторный вызов отправляет письмо ещё раз. */
  async signUp(email: string, password: string, redirect: string, nick?: string): Promise<CloudUser | null> {
    const reply = await this.send<TokenReply>(`/auth/v1/signup?${query(redirect)}`, { method: 'POST', body: { email, password, nick } });
    if (reply.access_token) return this.accept(reply);
    if (reply.identities?.length === 0) throw new CloudError('user_already_exists', 422);
    return null;
  }

  /** Письмо со ссылкой для нового пароля. Есть ли такой аккаунт, сервер не сообщает. */
  async recover(email: string, redirect: string): Promise<void> {
    await this.send(`/auth/v1/recover?${query(redirect)}`, { method: 'POST', body: { email } });
  }

  /**
   * Сеанс из ссылки в письме. Письма идут без PKCE: с ним Supabase принимает
   * ссылку только первые пять минут. Поэтому проверяем, чей это сеанс.
   */
  async fromLink(reply: URLSearchParams, email: string): Promise<CloudUser> {
    const access_token = reply.get('access_token') ?? '';
    const user = await this.send<{ id: string; email?: string }>('/auth/v1/user', { token: access_token });
    if (user.email?.toLowerCase() !== email) throw new CloudError('foreign', 403);
    return this.accept({ access_token, refresh_token: reply.get('refresh_token') ?? '', expires_in: Number(reply.get('expires_in')) || 3600, user });
  }

  /** Адрес входа через Google или Microsoft и проверка, без которой ответ не примут. */
  oauth(provider: Provider, redirect: string): { url: string; verifier: string } {
    const verifier = randomBytes(48).toString('base64url');
    const params = new URLSearchParams({
      provider,
      redirect_to: redirect,
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 's256',
      ...(provider === 'azure' ? { scopes: 'email' } : {}),
    });
    return { url: `${this.project().url}/auth/v1/authorize?${params}`, verifier };
  }

  async exchange(auth_code: string, code_verifier: string): Promise<CloudUser> {
    return this.accept(await this.send('/auth/v1/token?grant_type=pkce', { method: 'POST', body: { auth_code, code_verifier } }));
  }

  /** Удаляет аккаунт вместе со всеми его данными на сервере. */
  async deleteUser(): Promise<void> {
    await this.table('POST', 'rpc/nova_delete_me', {});
    await this.forget();
  }

  /** Строка в ответе: нужен код из письма, это номер запроса для него. */
  async signIn(email: string, password: string): Promise<CloudUser | string> {
    const reply = await this.send<TokenReply>('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password, code: true } });
    return reply.mfa ? reply.mfa : this.accept(reply);
  }

  async enterCode(id: string, code: string): Promise<CloudUser> {
    return this.accept(await this.send('/nova/mfa', { method: 'POST', body: { id, code } }));
  }

  private async accept(r: TokenReply): Promise<CloudUser> {
    if (!r.access_token || !r.refresh_token || !r.user?.id) throw new CloudError('', 500);
    this.access = r.access_token;
    this.expires = Date.now() + (r.expires_in ?? 3600) * 1000;
    await this.secrets.set(REFRESH, r.refresh_token);
    return { id: r.user.id, email: r.user.email ?? '' };
  }

  private async token(): Promise<string> {
    if (this.access && Date.now() < this.expires - 60_000) return this.access;
    // Токен обновления одноразовый: два запроса сразу отменили бы сеанс.
    this.refreshing ??= this.refresh().finally(() => (this.refreshing = null));
    await this.refreshing;
    return this.access;
  }

  private async refresh(): Promise<void> {
    const refresh_token = await this.secrets.get(REFRESH);
    if (!refresh_token) throw new CloudError('expired', 401);
    try {
      await this.accept(
        await this.send('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token } }),
      );
    } catch (e) {
      if (!(e instanceof CloudError) || e.status < 400 || e.status >= 500 || e.status === 429) throw e;
      await this.forget();
      throw new CloudError('expired', 401);
    }
  }

  /** current не нужен сразу после ссылки из письма. */
  async setPassword(password: string, current?: string): Promise<void> {
    await this.send('/auth/v1/user', {
      method: 'PUT',
      token: await this.token(),
      body: { password, ...(current === undefined ? {} : { current_password: current }) },
    });
  }

  /** На этом компьютере выход мгновенный. Сервер узнаёт о нём в фоне: он может ещё спать. */
  async signOut(): Promise<void> {
    const { access } = this;
    const refresh_token = access && Date.now() < this.expires - 60_000 ? '' : await this.secrets.get(REFRESH);
    await this.forget();
    if (!access && !refresh_token) return;
    const bye = (async () => {
      const token = refresh_token
        ? (await this.send<TokenReply>('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token } })).access_token
        : access;
      if (token) await this.send('/auth/v1/logout?scope=local', { method: 'POST', token });
    })().catch(() => {
      /* без сети выходим только на этом компьютере */
    });
    await Promise.race([bye, new Promise((done) => setTimeout(done, BYE_MS))]);
  }

  /** Забывает сеанс на этом компьютере. */
  async forget(): Promise<void> {
    this.access = '';
    await this.secrets.set(REFRESH, '');
  }

  /** Запрос к таблице от имени пользователя. */
  table<T = null>(method: string, path: string, body?: unknown, prefer?: string): Promise<T> {
    return this.mine<T>(method, `/rest/v1/${path}`, body, prefer);
  }

  /** Любой запрос от имени пользователя. */
  async mine<T = null>(method: string, path: string, body?: unknown, prefer?: string): Promise<T> {
    const run = async (): Promise<T> =>
      this.send<T>(path, {
        method,
        token: await this.token(),
        ...(body === undefined ? {} : { body }),
        ...(prefer ? { prefer } : {}),
      });
    try {
      return await run();
    } catch (e) {
      if (!(e instanceof CloudError) || e.status !== 401 || e.code === 'expired') throw e;
      this.access = '';
      return run();
    }
  }
}
