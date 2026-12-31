import { ElectronBlocker } from '@ghostery/adblocker-electron';
import { app, ipcMain, utilityProcess, type IpcMainEvent, type IpcMainInvokeEvent, type Session } from 'electron';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getDomain } from 'tldts';
import { hostOf, isSignIn } from '../address';
import { scriptWhile } from '../page-script';
import type { SettingsStore } from '../settings';
import { JsonStore } from '../store';
import { LISTS, RESOURCES, TRACKERS, type FilterJob } from './filter-lists';

const REFRESH_MS = 24 * 60 * 60 * 1000;
const RETRY_MS = 60_000;
const FETCH_MS = 60_000;

type Details = Electron.OnBeforeRequestListenerDetails;
/** Полный набор фильтров или только трекеры. */
type Kind = 'full' | 'trackers';
type BlockResult = { cancel?: boolean; redirectURL?: string };

/** Что страница получает до запуска своих скриптов. */
export interface PageGuard {
  css: string;
  scripts: string[];
}
export interface PageFeatures {
  classes: string[];
  hrefs: string[];
  ids: string[];
}

const NOTHING: PageGuard = { css: '', scripts: [] };
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 5000) : []);

/**
 * Реклама и трекеры. Electron допускает лишь один обработчик webRequest на
 * событие, поэтому вместо enableBlockingInSession() движок вызывается из общего
 * фильтра запросов (requests.ts).
 */
export class Adblock extends EventEmitter<{ change: [] }> {
  ready = false;
  error: string | null = null;
  updatedAt: number | null = null;
  updating = false;
  /**
   * Наборы в памяти: полный и только трекеры, для тех, у кого реклама не блокируется.
   * Обычно нужен один из двух, поэтому каждый читается с диска при первом обращении.
   */
  private kept: Partial<Record<Kind, ElectronBlocker>> = {};
  private timer: NodeJS.Timeout | null = null;
  private readonly dir = join(app.getPath('userData'), 'nova', 'filters');
  private readonly files: Record<Kind, string> = { full: join(this.dir, 'engine.bin'), trackers: join(this.dir, 'trackers.bin') };
  private readonly stats = new JsonStore('adblock-stats', { total: 0 }, (raw, d) => {
    const total = Number((raw as { total?: unknown } | null)?.total);
    return Number.isFinite(total) && total >= 0 ? { total } : d;
  });

  constructor(
    private readonly settings: SettingsStore,
    private readonly service: Session,
  ) {
    super();
    // Выключенный набор память не занимает.
    settings.on('change', () => {
      const { adblock, trackers } = settings.data.protection;
      if (!adblock) delete this.kept.full;
      if (!trackers) delete this.kept.trackers;
    });
  }

  private set(kind: Kind): ElectronBlocker | null {
    const kept = this.kept[kind];
    if (kept || !this.ready || !existsSync(this.files[kind])) return kept ?? null;
    try {
      return (this.kept[kind] = ElectronBlocker.deserialize(readFileSync(this.files[kind])));
    } catch (e) {
      // Файл испорчен или от другой версии: собираем заново.
      console.error('Фильтры на диске:', e);
      this.ready = false;
      this.kept = {};
      void this.refresh();
      return null;
    }
  }

  get total(): number {
    return this.stats.data.total;
  }

  count(): void {
    this.stats.data.total++;
    this.stats.save();
  }

  /** Подключает скрытие рекламных блоков и скрипты фильтров. */
  attach(sessions: Session[]): void {
    scriptWhile(sessions, this.settings, 'guard.js', () => this.settings.data.protection.adblock);
    // Ответ синхронный: страница ждёт его и не успевает прочитать рекламу раньше фильтров.
    ipcMain.on('nova:guard', (event, url: unknown, top: unknown) => {
      let answer = NOTHING;
      try {
        answer = this.guard(event, String(url), top === true);
      } catch (e) {
        console.error('Фильтры страницы:', e);
      }
      event.returnValue = answer;
    });
    ipcMain.handle('nova:guard-more', (event, url: unknown, found: PageFeatures) => {
      const engine = this.allowed(event, String(url), false) ? this.set('full') : null;
      if (!engine) return '';
      const { hostname, domain } = names(String(url));
      return engine.getCosmeticsFilters({
        url: String(url),
        hostname,
        domain,
        classes: strings(found?.classes),
        hrefs: strings(found?.hrefs),
        ids: strings(found?.ids),
        getBaseRules: false,
        getInjectionRules: false,
        getExtendedRules: false,
        getRulesFromHostname: false,
        getRulesFromDOM: true,
      }).styles;
    });
  }

  /** Выключатель действует на сайт целиком, вместе со встроенными в него страницами. */
  private allowed(event: IpcMainEvent | IpcMainInvokeEvent, url: string, top: boolean): boolean {
    if (!/^https?:/.test(url)) return false;
    return this.hides(top ? url : (event.senderFrame?.top?.url ?? event.sender.getURL()));
  }

  /** Фильтруется ли страница, открытая во вкладке. */
  covers(page: string): boolean {
    return this.engineFor(page) !== null;
  }

  /** Прячутся ли на странице сами рекламные блоки. */
  private hides(page: string): boolean {
    return !isSignIn(page) && this.settings.isOn('adblock', hostOf(page));
  }

  /** Полный набор фильтров включает и трекеры. */
  private engineFor(page: string): ElectronBlocker | null {
    if (this.hides(page)) return this.set('full');
    return !isSignIn(page) && this.settings.isOn('trackers', hostOf(page)) ? this.set('trackers') : null;
  }

  private guard(event: IpcMainEvent, url: string, top: boolean): PageGuard {
    const engine = this.allowed(event, url, top) ? this.set('full') : null;
    if (!engine) return NOTHING;
    const { active, styles, scripts } = engine.getCosmeticsFilters({
      url,
      ...names(url),
      getBaseRules: true,
      getInjectionRules: true,
      getExtendedRules: false,
      getRulesFromHostname: true,
      getRulesFromDOM: false,
    });
    return active ? { css: styles, scripts } : NOTHING;
  }

  /** Сохранённые фильтры готовы до первой вкладки: иначе она откроется с рекламой. */
  async load(): Promise<void> {
    if (!this.ready && existsSync(this.files.full)) {
      // После обновления Nova второго файла ещё нет: сразу собираем заново.
      const whole = existsSync(this.files.trackers);
      this.ready = true;
      this.error = null;
      this.updatedAt = whole ? statSync(this.files.full).mtimeMs : 0;
      this.emit('change');
    }
    // Фильтры версии 1.4: в них не было RU AdList.
    void rm(join(this.dir, '..', 'adblock-engine.bin'), { force: true }).catch(() => {});
    if (this.updatedAt && Date.now() - this.updatedAt < REFRESH_MS) this.schedule(REFRESH_MS - (Date.now() - this.updatedAt));
    else await this.refresh();
  }

  /** Скачивает списки. Если один не скачался, остаётся его прошлая копия. */
  async refresh(): Promise<void> {
    if (this.updating) return;
    this.updating = true;
    this.emit('change');
    try {
      await mkdir(this.dir, { recursive: true });
      const texts: string[] = [];
      let failed = 0;
      await Promise.all(
        LISTS.flatMap((l) =>
          l.urls.map(async (url, i) => {
            const file = join(this.dir, `${l.id}-${i}.txt`);
            if (!(await this.download(url, file))) failed++;
            if (await stat(file).catch(() => null)) texts.push(file);
          }),
        ),
      );
      const resources = join(this.dir, 'resources.json');
      if (!(await this.download(RESOURCES, resources))) failed++;
      if (!texts.length) throw new Error('Списки не скачались');
      if (!(await stat(resources).catch(() => null))) await writeFile(resources, '{"scriptlets":[],"redirects":[]}');
      const out = `${this.files.full}.tmp`;
      const light = `${this.files.trackers}.tmp`;
      await this.compile({ texts: texts.sort(), resources, out, trackers: texts.filter((f) => TRACKERS.test(f)), light });
      // Оба набора проверяются, а в памяти остаётся тот, что нужен сейчас.
      const full = ElectronBlocker.deserialize(await readFile(out));
      const trackers = ElectronBlocker.deserialize(await readFile(light));
      await rename(out, this.files.full);
      await rename(light, this.files.trackers);
      this.kept = this.settings.data.protection.adblock ? { full } : { trackers };
      this.ready = true;
      this.error = null;
      this.updatedAt = Date.now();
      this.schedule(failed ? RETRY_MS * 10 : REFRESH_MS);
    } catch (e) {
      this.error = this.ready ? null : 'Не удалось загрузить списки фильтров';
      console.error('Списки фильтров:', e);
      this.schedule(RETRY_MS);
    } finally {
      this.updating = false;
      this.emit('change');
    }
  }

  private async download(url: string, file: string): Promise<boolean> {
    try {
      const res = await this.service.fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(FETCH_MS) });
      const text = res.ok ? await res.text() : '';
      // Страница с ошибкой вместо списка не должна затереть прошлую копию.
      if (text.length < 1000 || /^\s*<(!doctype|html)/i.test(text)) return false;
      await writeFile(`${file}.tmp`, text);
      await rename(`${file}.tmp`, file);
      return true;
    } catch {
      return false;
    }
  }

  private compile(job: FilterJob): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = utilityProcess.fork(join(__dirname, 'filters.js'), [], { serviceName: 'Nova: фильтры' });
      child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`Разбор списков закончился с кодом ${code}`))));
      child.postMessage(job);
    });
  }

  private schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), ms);
    this.timer.unref();
  }

  /** topUrl: адрес страницы, которая загружает ресурс. */
  check(details: Details, topUrl: string): BlockResult {
    const engine = this.engineFor(topUrl);
    if (!engine) return {};
    let result: BlockResult = {};
    // Обработчик движка синхронный, callback вызывается до выхода из метода.
    engine.onBeforeRequest({ ...details, referrer: topUrl } as Details, (r) => {
      result = r;
    });
    return result;
  }

  headers(details: Electron.OnHeadersReceivedListenerDetails, page: string): Record<string, string[]> | undefined {
    let out: Record<string, string[]> | undefined;
    this.engineFor(page)?.onHeadersReceived(details, (r) => {
      out = r.responseHeaders as Record<string, string[]> | undefined;
    });
    return out;
  }
}

function names(url: string): { hostname: string; domain: string } {
  const hostname = hostOf(url);
  return { hostname, domain: getDomain(hostname) ?? hostname };
}
