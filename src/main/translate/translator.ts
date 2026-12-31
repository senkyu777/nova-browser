import { app, utilityProcess, type UtilityProcess } from 'electron';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { LANGUAGES, languageOf, scriptOf } from '../../shared/language';
import type { TranslateView } from '../../shared/types';
import type { Browser } from '../browser';
import { hostOf } from '../address';
import type { Tab } from '../tabs';

/** Модели Mozilla, те же, что скачивает Firefox. Больше ничего переводчику из сети не нужно. */
const SOURCE = 'https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data';
const INDEX_MS = 7 * 24 * 60 * 60 * 1000;
/** Переводчик занимает сотни мегабайт памяти: без дела не держим. */
const IDLE_MS = 90_000;
const WORLD = 1778;
/** Начало текста страницы, по нему узнаём язык. Скрипты и стили не читаем. */
const SAMPLE = `(() => {
  if (!document.body) return ['', ''];
  const all = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, (n) => n.parentElement?.closest('script,style,noscript,template') ? 2 : 1);
  let text = '';
  for (let n = all.nextNode(); n && text.length < 4000; n = all.nextNode()) if (n.data.trim().length > 2) text += n.data.trim() + ' ';
  return [document.documentElement.lang, text];
})()`;

interface Part {
  path: string;
  uncompressedHash?: string;
}
interface Model {
  architecture: string;
  releaseStatus?: string | null;
  files: Record<string, Part>;
}
type Pair = { from: string; to: string };

const unzip = promisify(gunzip);
const folder = (): string => join(app.getPath('userData'), 'Translate');

/** Движок в отдельном процессе: если он упадёт, браузер этого не заметит. */
class Engine {
  private child: UtilityProcess | null = null;
  private readonly waiting = new Map<number, [(v: unknown) => void, (e: Error) => void]>();
  private readonly loaded = new Set<string>();
  private ready: Promise<void> = Promise.resolve();
  private count = 0;
  private idle: NodeJS.Timeout | null = null;

  stop(): void {
    this.child?.kill();
    this.gone();
  }

  private gone(): void {
    this.child = null;
    this.loaded.clear();
    for (const [, fail] of this.waiting.values()) fail(new Error('переводчик закрылся'));
    this.waiting.clear();
  }

  /** Запускает процесс и ждёт, пока движок загрузится. */
  private start(): Promise<void> {
    if (!this.child) {
      const child = utilityProcess.fork(join(__dirname, 'translate-worker.js'), [], { serviceName: 'Nova: перевод', stdio: 'ignore' });
      this.child = child;
      child.on('message', ({ id, result, error }: { id: number; result: unknown; error?: { message: string } }) => {
        const entry = this.waiting.get(id);
        this.waiting.delete(id);
        if (error) entry?.[1](new Error(error.message));
        else entry?.[0](result);
        if (!this.waiting.size) this.idle = setTimeout(() => this.stop(), IDLE_MS);
      });
      child.on('exit', () => this.child === child && this.gone());
      this.ready = this.call<void>('initialize', { cacheSize: 0 });
    }
    return this.ready;
  }

  private call<T>(name: string, ...args: unknown[]): Promise<T> {
    if (this.idle) clearTimeout(this.idle);
    const id = ++this.count;
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, [resolve as (v: unknown) => void, reject]);
      this.child!.postMessage({ id, name, args });
    });
  }

  async load(pair: Pair, read: () => Promise<Record<'model' | 'shortlist', Buffer> & { vocabs: Buffer[] }>): Promise<void> {
    const key = `${pair.from}-${pair.to}`;
    await this.start();
    if (this.loaded.has(key)) return;
    const data = await read();
    const bytes = (b: Buffer): Uint8Array => new Uint8Array(b);
    await this.call('loadTranslationModel', pair, { model: bytes(data.model), shortlist: bytes(data.shortlist), vocabs: data.vocabs.map(bytes), qualityModel: null });
    this.loaded.add(key);
  }

  async translate(models: Pair[], texts: string[]): Promise<string[]> {
    const done = await this.call<{ target: { text: string } }[]>('translate', { models, texts: texts.map((text) => ({ text, html: true, qualityScores: false })) });
    return done.map((r) => r.target.text);
  }
}

interface Job {
  from: string;
  to: string;
  site: string;
  status: 'loading' | 'on' | 'failed';
  percent: number;
}

/** Перевод страниц на этом компьютере. Текст страниц никуда не отправляется. */
export class Translator {
  private readonly engine = new Engine();
  private readonly languages = new Map<number, string>();
  private readonly jobs = new Map<number, Job>();
  private index: Record<string, Model[]> | null = null;
  private line: Promise<unknown> = Promise.resolve();
  private readonly fetching = new Map<string, Promise<void>>();

  constructor(private readonly b: Browser) {
    b.tabs.on('attach', (tab) => {
      const { wc } = tab;
      wc.on('did-navigate', () => {
        if (tab.wc !== wc) return;
        this.languages.delete(tab.id);
        const job = this.jobs.get(tab.id);
        if (job && job.site !== hostOf(wc.getURL())) this.jobs.delete(tab.id);
      });
      wc.on('did-stop-loading', () => tab.wc === wc && void this.look(tab));
    });
    b.tabs.on('removed', (tab) => {
      this.languages.delete(tab.id);
      this.jobs.delete(tab.id);
    });
    app.on('will-quit', () => this.engine.stop());
  }

  private get target(): string {
    return this.b.settings.data.translateTo;
  }

  view(tab: Tab): TranslateView | null {
    const from = this.languages.get(tab.id) ?? '';
    const job = this.jobs.get(tab.id);
    if (job) return { from: job.from, to: job.to, status: job.status, percent: job.percent };
    return from && from !== this.target ? { from, to: this.target, status: 'off', percent: 0 } : null;
  }

  private async look(tab: Tab): Promise<void> {
    const { wc } = tab;
    if (!/^https?:/.test(wc.getURL()) || this.languages.has(tab.id)) return;
    const found = (await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: SAMPLE }]).catch(() => null)) as [string, string] | null;
    if (!found || tab.wc !== wc || wc.isDestroyed()) return;
    const from = languageOf(String(found[0]), String(found[1]));
    this.languages.set(tab.id, from);
    const job = this.jobs.get(tab.id);
    // Следующая страница того же сайта на том же языке: человек уже просил переводить.
    if (job?.status === 'on') {
      this.jobs.delete(tab.id);
      if (job.from === from) void this.start(tab, from);
    }
    this.b.touch();
  }

  async toggle(tab: Tab): Promise<void> {
    if (this.jobs.has(tab.id)) return this.stop(tab);
    if (!/^https?:/.test(tab.wc.getURL())) return;
    this.languages.get(tab.id) ?? (await this.look(tab));
    const from = this.languages.get(tab.id);
    if (!from) return this.b.say('Не удалось узнать язык этой страницы');
    if (from === this.target) return this.b.say(`Страница уже на нужном языке: ${LANGUAGES[from]!.toLowerCase()}`);
    await this.start(tab, from);
  }

  stop(tab: Tab): void {
    this.jobs.delete(tab.id);
    if (!tab.wc.isDestroyed()) void tab.wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: 'globalThis.novaTranslate?.stop()' }]).catch(() => {});
    this.b.touch();
  }

  private async start(tab: Tab, from: string): Promise<void> {
    const { wc } = tab;
    const job: Job = { from, to: this.target, site: hostOf(wc.getURL()), status: 'loading', percent: 0 };
    this.jobs.set(tab.id, job);
    this.b.touch();
    const live = (): boolean => this.jobs.get(tab.id) === job && tab.wc === wc && !wc.isDestroyed();
    try {
      const pairs = await this.route(from, job.to);
      await this.fetchAll(pairs, (percent) => {
        if (job.percent === percent) return;
        job.percent = percent;
        this.b.touch();
      });
      if (!live()) return;
      const own = scriptOf(from) === scriptOf(job.to) ? '' : scriptOf(job.to) || 'Latin';
      await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `globalThis.novaSkip = ${JSON.stringify(own)}` }, { code: await readFile(join(__dirname, 'translate-page.js'), 'utf8') }, { code: '0' }]);
      job.status = 'on';
      this.b.touch();
      await this.work(tab, pairs, live);
    } catch (e) {
      if (!live()) return;
      job.status = 'failed';
      this.jobs.delete(tab.id);
      this.b.say(e instanceof Error && e.message === 'пара' ? `Для языка «${LANGUAGES[from]}» перевода пока нет` : 'Перевести не удалось. Проверьте подключение к интернету');
    }
  }

  /** Страница отдаёт текст порциями, сначала видимый. Ждёт и то, что сайт догрузит потом. */
  private async work(tab: Tab, pairs: Pair[], live: () => boolean): Promise<void> {
    const { wc } = tab;
    const { mainFrame } = wc;
    while (live() && wc.mainFrame === mainFrame) {
      const batch = (await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: 'globalThis.novaTranslate?.next() ?? null' }]).catch(() => null)) as { id: number; html: string }[] | null;
      // Страница закрылась или перевод остановили.
      if (!Array.isArray(batch) || !batch.length || !live()) return;
      const texts = await this.translate(pairs, batch.map((u) => String(u.html)));
      if (!live()) return;
      const done = JSON.stringify(batch.map((u, i) => ({ id: Number(u.id), html: texts[i] })));
      await wc.executeJavaScriptInIsolatedWorld(WORLD, [{ code: `globalThis.novaTranslate?.put(${done})` }]);
    }
  }

  /** Движок один на все вкладки, порции идут по очереди. */
  private translate(pairs: Pair[], texts: string[]): Promise<string[]> {
    const run = this.line.then(async () => {
      for (const pair of pairs) await this.engine.load(pair, () => this.read(pair));
      return this.engine.translate(pairs, texts);
    });
    this.line = run.catch(() => {});
    return run;
  }

  // ---------- Модели ----------

  /** Прямой модели между многими языками нет, тогда переводим через английский. */
  private async route(from: string, to: string): Promise<Pair[]> {
    const models = await this.models();
    if (models[`${from}-${to}`]) return [{ from, to }];
    if (models[`${from}-en`] && models[`en-${to}`]) return [{ from, to: 'en' }, { from: 'en', to }];
    throw new Error('пара');
  }

  private async models(): Promise<Record<string, Model[]>> {
    if (this.index) return this.index;
    const file = join(folder(), 'models.json');
    const fresh = await stat(file).then((s) => Date.now() - s.mtimeMs < INDEX_MS, () => false);
    let text = fresh ? await readFile(file, 'utf8') : '';
    if (!text) {
      try {
        const answer = await this.b.service.fetch(`${SOURCE}/db/models.json`, { signal: AbortSignal.timeout(20_000), credentials: 'omit' });
        if (!answer.ok) throw new Error(String(answer.status));
        text = await answer.text();
        JSON.parse(text);
        await mkdir(folder(), { recursive: true });
        await writeFile(file, text);
      } catch (e) {
        // Без интернета годится и прошлый список.
        text = await readFile(file, 'utf8').catch(() => {
          throw e;
        });
      }
    }
    return (this.index = (JSON.parse(text) as { models: Record<string, Model[]> }).models);
  }

  private async pick(pair: Pair): Promise<Model> {
    const all = (await this.models())[`${pair.from}-${pair.to}`] ?? [];
    const rank = (m: Model): number => (m.releaseStatus?.startsWith('Release') ? 0 : 10) + ({ 'base-memory': 0, tiny: 1, base: 2 }[m.architecture] ?? 5);
    const best = [...all].sort((a, b) => rank(a) - rank(b))[0];
    if (!best) throw new Error('пара');
    return best;
  }

  private async parts(pair: Pair): Promise<{ kind: string; part: Part; file: string }[]> {
    const { files } = await this.pick(pair);
    return Object.entries(files).map(([kind, part]) => {
      if (!/^models(\/[\w-][\w.-]*)+\.gz$/.test(part.path)) throw new Error('неверный путь');
      return { kind, part, file: join(folder(), `${pair.from}-${pair.to}`, part.path.split('/').at(-1)!.replace(/\.gz$/, '')) };
    });
  }

  private async fetchAll(pairs: Pair[], progress: (percent: number) => void): Promise<void> {
    const shares = pairs.map(() => 0);
    await Promise.all(
      pairs.map(async (pair, i) => {
        const key = `${pair.from}-${pair.to}`;
        let work = this.fetching.get(key);
        if (!work) {
          work = this.download(pair, (part) => {
            shares[i] = part;
            progress(Math.floor((shares.reduce((a, b) => a + b, 0) / pairs.length) * 100));
          }).finally(() => this.fetching.delete(key));
          this.fetching.set(key, work);
        }
        await work;
      }),
    );
  }

  private async download(pair: Pair, progress: (share: number) => void): Promise<void> {
    for (const { kind, part, file } of await this.parts(pair)) {
      if (await stat(file).then(() => true, () => false)) continue;
      const answer = await this.b.service.fetch(`${SOURCE}/${part.path}`, { credentials: 'omit' });
      if (!answer.ok || !answer.body) throw new Error(String(answer.status));
      const total = Number(answer.headers.get('content-length')) || 0;
      const chunks: Uint8Array[] = [];
      let got = 0;
      for await (const chunk of answer.body as unknown as AsyncIterable<Uint8Array>) {
        chunks.push(chunk);
        got += chunk.length;
        if (kind === 'model' && total) progress(Math.min(0.99, got / total));
      }
      const packed = Buffer.concat(chunks);
      const data = packed[0] === 0x1f && packed[1] === 0x8b ? await unzip(packed) : packed;
      if (part.uncompressedHash && createHash('sha256').update(data).digest('hex') !== part.uncompressedHash) throw new Error('файл повреждён');
      await mkdir(join(file, '..'), { recursive: true });
      await writeFile(`${file}.part`, data);
      await rename(`${file}.part`, file);
    }
    progress(1);
  }

  private async read(pair: Pair): Promise<{ model: Buffer; shortlist: Buffer; vocabs: Buffer[] }> {
    const parts = await this.parts(pair);
    const one = async (kind: string): Promise<Buffer | null> => {
      const found = parts.find((p) => p.kind === kind);
      return found ? readFile(found.file) : null;
    };
    const both = await one('vocab');
    const vocabs = both ? [both] : [(await one('srcVocab')) ?? (await one('sourceVocab')), (await one('trgVocab')) ?? (await one('targetVocab'))].filter((v) => v !== null);
    const [model, shortlist] = [await one('model'), await one('lexicalShortlist')];
    if (!model || !shortlist || !vocabs.length) throw new Error('пара');
    return { model, shortlist, vocabs };
  }

  /** Сколько места занимают скачанные языки. */
  async stored(): Promise<number> {
    const names = await readdir(folder(), { recursive: true }).catch(() => []);
    const sizes = await Promise.all(names.map((name) => stat(join(folder(), name)).then((s) => (s.isFile() ? s.size : 0), () => 0)));
    return sizes.reduce((a, b) => a + b, 0);
  }

  async clear(): Promise<void> {
    this.engine.stop();
    this.index = null;
    await rm(folder(), { recursive: true, force: true });
  }
}
