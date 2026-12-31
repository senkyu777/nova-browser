import { app, powerMonitor, type WebContentsView } from 'electron';
import { readdirSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import type { WelcomeView } from '../shared/types';
import type { Browser } from './browser';
import { JsonStore } from './store';

interface State {
  /** Знакомство пройдено или пропущено: само больше не появится. */
  done: boolean;
  /** Шаг, на котором остановились. */
  step: string;
  /** Настройки выбирал сам человек или они пришли из облака: советы их не меняют. */
  own: boolean;
  /** Ссылки из других программ: откроются после знакомства. */
  links: string[];
}

/** Nova на этом компьютере ещё не запускали. Спрашивать нужно раньше, чем появятся первые файлы. */
export function isNewProfile(): boolean {
  try {
    return readdirSync(join(app.getPath('userData'), 'nova')).length === 0;
  } catch {
    return true;
  }
}

/** Знакомство с Nova при первом запуске: страница nova://welcome поверх всего окна. */
export class Welcome {
  // Нет файла: профиль создан раньше, чем появилось знакомство, и показывать его не нужно.
  private readonly store = new JsonStore<State>('welcome', { done: true, step: '', own: false, links: [] }, (raw, d) => ({
    ...d,
    ...(raw as Partial<State> | null),
  }));
  private page: WebContentsView | null = null;
  /** Человек сам открыл знакомство из настроек. */
  private again = false;

  constructor(
    private readonly b: Browser,
    fresh: boolean,
  ) {
    if (!fresh) return;
    this.store.data = { done: false, step: '', own: false, links: [] };
    // Сразу на диск: после сбоя на заставке профиль уже не выглядел бы новым.
    this.store.save();
    this.store.flush();
  }

  get active(): boolean {
    return !this.store.data.done || this.again;
  }

  /** Страница знакомства, если она открыта. */
  get wc(): Electron.WebContents | null {
    return this.page?.webContents ?? null;
  }

  /** Загружает страницу под заставкой. */
  prepare(): void {
    if (this.active) this.page ??= this.b.shell.createCover('nova://welcome/');
  }

  show(): void {
    if (this.page) this.b.shell.setCover(this.page);
  }

  /** «Пройти знакомство заново». */
  repeat(): void {
    if (this.active) return;
    this.again = true;
    this.prepare();
    this.show();
  }

  /** Ссылка из другой программы ждёт конца знакомства. */
  keep(url: string): void {
    this.store.data.links.push(url);
    this.store.save();
  }

  /** Ссылки, которые так и не успели открыться. */
  takeLinks(): string[] {
    const { links } = this.store.data;
    if (!links.length) return [];
    this.store.data.links = [];
    this.store.save();
    return links;
  }

  view(): WelcomeView {
    const { step, own } = this.store.data;
    return {
      step: this.again ? '' : step,
      own: this.again || own,
      again: this.again,
      memory: totalmem() / 2 ** 30,
      threads: cpus().length,
      battery: powerMonitor.isOnBatteryPower(),
    };
  }

  step(id: string, own: boolean): void {
    if (this.again) return;
    Object.assign(this.store.data, { step: id.slice(0, 20), own: this.store.data.own || own });
    this.store.save();
  }

  finish(): void {
    if (!this.active) return;
    this.again = false;
    Object.assign(this.store.data, { done: true, step: '' });
    this.store.save();
    const { page, b } = this;
    this.page = null;
    b.shell.setCover(null);
    for (const url of this.takeLinks()) b.tabs.create({ url });
    b.shell.focusPage();
    // Страница ещё ждёт ответа на свой вызов.
    if (page) setImmediate(() => page.webContents.close());
  }
}
