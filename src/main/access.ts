import { powerMonitor, type WebContents } from 'electron';
import { EventEmitter } from 'node:events';
import type { Account } from './cloud/account';

/** Сколько пароли открыты после верного кода. */
const OPEN_MS = 5 * 60_000;

/**
 * Доступ к списку паролей. Открывается кодом из письма на пять минут и только для той вкладки
 * настроек, где код ввели. Решает главный процесс: сама страница открыть себе ничего не может.
 */
export class PasswordAccess extends EventEmitter<{ change: [] }> {
  /** Номер запроса на сервере: код ждём. */
  private request = '';
  private page: WebContents | null = null;
  private until = 0;
  private timer: NodeJS.Timeout | null = null;
  private readonly gone = (): void => this.close();
  private readonly left = (e: { isMainFrame: boolean; isSameDocument: boolean }): void => {
    if (e.isMainFrame && !e.isSameDocument) this.close();
  };

  constructor(private readonly account: Account) {
    super();
    powerMonitor.on('lock-screen', this.gone);
    powerMonitor.on('suspend', this.gone);
    account.on('change', () => {
      if (!account.canReveal && (this.page || this.request)) this.close();
    });
  }

  get asked(): boolean {
    return this.request !== '';
  }

  /** До какого времени пароли открыты для этой страницы, 0: закрыты. */
  openFor(page: WebContents): number {
    return this.page === page && Date.now() < this.until ? this.until : 0;
  }

  /** Просит прислать код. Возвращает текст ошибки. */
  async ask(): Promise<string | null> {
    const r = await this.account.askReveal();
    if ('id' in r) this.request = r.id;
    this.emit('change');
    return 'id' in r ? null : r.error;
  }

  async enter(page: WebContents, code: string): Promise<string | null> {
    const { request } = this;
    if (!request) return 'Сначала запросите код';
    const r = await this.account.checkReveal(request, code);
    // Пока сервер отвечал, доступ могли закрыть: выход, блокировка Windows, другая вкладка.
    if (this.request !== request || page.isDestroyed()) return null;
    if (r.over) this.request = '';
    if (!r.error) this.open(page);
    this.emit('change');
    return r.error;
  }

  private open(page: WebContents): void {
    this.drop();
    this.page = page;
    this.until = Date.now() + OPEN_MS;
    this.timer = setTimeout(this.gone, OPEN_MS);
    page.once('destroyed', this.gone);
    page.on('did-start-navigation', this.left);
  }

  private drop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.request = '';
    this.until = 0;
    this.page?.off('destroyed', this.gone);
    this.page?.off('did-start-navigation', this.left);
    this.page = null;
  }

  close(): void {
    if (!this.page && !this.request) return;
    this.drop();
    this.emit('change');
  }
}
