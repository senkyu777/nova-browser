import type { Session } from 'electron';
import { createHash, randomBytes } from 'node:crypto';
import type { SecretStore } from '../secrets';

const REFRESH = 'cloud-refresh';
const TIMEOUT_MS = 20_000;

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
  over_email_send_rate_limit: 'Supabase больше не отправляет писем в этот час. Попробуйте позже',
  over_request_rate_limit: 'Слишком много попыток. Подождите несколько минут',
  signup_disabled: 'В проекте Supabase выключена регистрация',
  email_provider_disabled: 'В проекте Supabase выключен вход по почте',
  weak_password: 'Проект Supabase не принял пароль: проверьте его требования к паролям',
  same_password: 'Новый пароль совпадает со старым',
  reauthentication_needed: 'Проект Supabase требует подтвердить смену пароля кодом из письма, Nova этого не умеет',
  network: 'Нет связи с Supabase',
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
  if (status === 401 || status === 403) return 'Supabase не принял ключ проекта';
  if (status === 429) return TEXTS.over_request_rate_limit!;
  if (status >= 500) return 'Supabase временно не работает. На бесплатном тарифе проект засыпает через неделю без запросов';
  return `Ошибка Supabase: ${code || status}`;
}

export interface Project {
  url: string;
  key: string;
}
export type Provider = 'google' | 'azure';
export interface CloudUser {
  id: string;
  email: string;
}

interface TokenReply {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  user?: { id: string; email?: string };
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
  ) {}

  get hasSession(): boolean {
    return this.secrets.has(REFRESH);
  }

  private async send<T>(path: string, init: { method?: string; body?: unknown; token?: string; prefer?: string }): Promise<T> {
    const { url, key } = this.project();
    let res: Response;
    let text: string;
    try {
      res = await this.service.fetch(url + path, {
        method: init.method ?? 'GET',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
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
      throw new CloudError('network', 0);
    }
    let data: unknown = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      if (res.ok) throw new CloudError('network', 0);
    }
    if (!res.ok) {
      const e = (data ?? {}) as { error_code?: string; code?: unknown };
      throw new CloudError(e.error_code ?? (typeof e.code === 'string' ? e.code : ''), res.status);
    }
    return data as T;
  }

  /** Проверка проекта. Возвращает включённые в нём способы входа. */
  async ping(): Promise<Partial<Record<string, boolean>>> {
    return (await this.send<{ external?: Record<string, boolean> } | null>('/auth/v1/settings', {}))?.external ?? {};
  }

  /** null: нужно подтвердить почту. Повторный вызов отправляет письмо ещё раз. */
  async signUp(email: string, password: string, redirect: string): Promise<CloudUser | null> {
    const reply = await this.send<TokenReply>(`/auth/v1/signup?${query(redirect)}`, { method: 'POST', body: { email, password } });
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

  async signIn(email: string, password: string): Promise<CloudUser> {
    return this.accept(await this.send('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } }));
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

  async signOut(): Promise<void> {
    try {
      await this.send('/auth/v1/logout?scope=local', { method: 'POST', token: await this.token() });
    } catch {
      /* без сети выходим только на этом компьютере */
    }
    await this.forget();
  }

  private async forget(): Promise<void> {
    this.access = '';
    await this.secrets.set(REFRESH, '');
  }

  /** Запрос к таблице от имени пользователя. */
  async table<T = null>(method: string, path: string, body?: unknown, prefer?: string): Promise<T> {
    const run = async (): Promise<T> =>
      this.send<T>(`/rest/v1/${path}`, {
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
