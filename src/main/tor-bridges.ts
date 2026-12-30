import { app, net, session, type Session } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { copyFile, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { connect } from 'node:net';
import { join } from 'node:path';
import type { BridgeCheck, BridgeResult, TorBridge } from '../shared/types';

export const torFolder = (): string => (app.isPackaged ? join(process.resourcesPath, 'tor') : join(app.getAppPath(), 'vendor', 'tor'));
export const torData = (): string => join(app.getPath('userData'), 'Tor');

export type Transport = 'obfs4' | 'snowflake' | 'meek';

/** Мосты, которые Tor Project кладёт в свой пакет. */
export function builtIn(...kinds: Transport[]): string[] {
  try {
    if (!existsSync(join(torFolder(), 'lyrebird.exe'))) return [];
    const { bridges } = JSON.parse(readFileSync(join(torFolder(), 'pt_config.json'), 'utf8')) as { bridges: Record<string, string[]> };
    return kinds.flatMap((k) => bridges[k] ?? []);
  } catch {
    return [];
  }
}

/** Строки мостов в том виде, в каком их выдаёт bridges.torproject.org. null: строка не похожа на мост. */
export function readBridges(text: string): string[] | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim().replace(/^bridge\s+/i, ''))
    .filter(Boolean);
  const good = /^(?:(?:obfs4|webtunnel|snowflake|meek_lite) )?(?:\d{1,3}(?:\.\d{1,3}){3}|\[[0-9a-f:]+\]):\d{1,5}(?: [0-9A-F]{40})?(?: [\x21-\x7e]+=[\x21-\x7e]*)*$/i;
  return lines.length <= 20 && lines.every((l) => l.length < 1500 && good.test(l)) ? lines : null;
}

/** Какими мостами пользоваться по выбору человека. */
export function bridgeLines(kind: TorBridge, own: string[], best: string): string[] {
  if (kind === 'off') return [];
  if (kind === 'own') return own;
  if (kind === 'best') return best ? [best] : builtIn('obfs4', 'snowflake');
  if (kind === 'obfs4' || kind === 'snowflake' || kind === 'meek') return builtIn(kind);
  return builtIn('obfs4', 'snowflake');
}

export const bridgeArgs = (lines: string[]): string[][] =>
  lines.length
    ? // Плюс добавляет строку к списку, без него осталась бы только последняя.
      [['--UseBridges', '1'], ['--ClientTransportPlugin', 'obfs4,snowflake,meek_lite,webtunnel exec lyrebird.exe'], ...lines.map((b) => ['+Bridge', b])]
    : [];

const nameOf = (line: string): string => (/^\d|^\[/.test(line) ? 'обычный' : line.split(' ')[0]!.replace('meek_lite', 'meek'));

const AT_ONCE = 3;
const BOOT_MS = 45_000;
const SPEED_BYTES = 1_000_000;
const SPEED_MS = 15_000;
/** Исходный код Tor на сервере самого проекта: посторонний сайт о проверке не узнает. */
const SAMPLE = 'https://dist.torproject.org/tor-0.4.9.18.tar.gz';
const PING = 'https://check.torproject.org/api/ip';

/**
 * Проверка мостов. Каждый мост проверяет отдельная программа Tor со своей папкой: рабочее
 * соединение при этом не трогаем.
 */
export class BridgeBench extends EventEmitter<{ change: [] }> {
  view: BridgeCheck = { running: false, total: 0, rows: [] };
  private readonly children = new Set<ChildProcess>();
  private turn = 0;

  stop(): void {
    this.turn++;
    for (const child of this.children) child.kill();
    this.children.clear();
    if (this.view.running) this.show({ running: false });
  }

  private show(patch: Partial<BridgeCheck>): void {
    this.view = { ...this.view, ...patch };
    this.emit('change');
  }

  /** Возвращает лучший мост, '' если быстрее без моста, null, если не подключился никто. */
  async run(own: string[], direct: boolean): Promise<string | null> {
    this.stop();
    const turn = this.turn;
    const count = new Map<string, number>();
    const jobs = [...(direct ? [''] : []), ...own, ...builtIn('obfs4', 'snowflake', 'meek')].map((line, i) => {
      const kind = line ? nameOf(line) : '';
      const n = (count.get(kind) ?? 0) + 1;
      count.set(kind, n);
      return { line, i, name: !line ? 'Без моста' : own.includes(line) ? `Свой ${kind}, ${n}` : `${kind}, ${n}` };
    });
    this.view = { running: true, total: jobs.length, rows: [] };
    this.emit('change');
    const found: (BridgeResult & { line: string })[] = [];
    const queue = [...jobs];
    const work = async (slot: number): Promise<void> => {
      for (let job = queue.shift(); job && turn === this.turn; job = queue.shift()) {
        const result = await this.test(job.line, slot).catch(() => null);
        if (turn !== this.turn) return;
        found.push({ line: job.line, name: job.name, ok: result !== null, ms: result?.ms ?? 0, speed: result?.speed ?? 0, best: false });
        found.sort((a, b) => scoreOf(a) - scoreOf(b));
        this.show({ rows: found.map(({ line: _line, ...row }, i) => ({ ...row, best: i === 0 && row.ok })) });
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, (_, slot) => work(slot)));
    if (turn !== this.turn) return null;
    this.show({ running: false });
    return found[0]?.ok ? found[0].line : null;
  }

  private async test(line: string, slot: number): Promise<{ ms: number; speed: number } | null> {
    // До обычного моста сначала просто стучимся: молчащий отсеется за пару секунд.
    const address = /^(?:obfs4 )?(\d[\d.]+|\[[0-9a-f:]+\]):(\d+)/i.exec(line);
    if (address && !(await answers(address[1]!.replace(/[[\]]/g, ''), Number(address[2])))) return null;
    const data = join(app.getPath('userData'), `TorCheck${slot}`);
    await rm(data, { recursive: true, force: true }).catch(() => {});
    await mkdir(data, { recursive: true });
    // Список узлов уже скачан рабочим Tor, второй раз грузить его незачем.
    for (const f of ['cached-certs', 'cached-microdesc-consensus', 'cached-microdescs', 'cached-microdescs.new']) await copyFile(join(torData(), f), join(data, f)).catch(() => {});
    const child = spawn(
      join(torFolder(), 'tor.exe'),
      [
        ['--ignore-missing-torrc'],
        ['-f', join(data, 'torrc')],
        ['--defaults-torrc', join(data, 'torrc-defaults')],
        ['--DataDirectory', data],
        ['--SocksPort', '127.0.0.1:auto'],
        ['--ControlPort', '0'],
        ['--ClientOnly', '1'],
        ['--SafeLogging', '1'],
        ['--Log', 'notice stdout'],
        ['--__OwningControllerProcess', String(process.pid)],
        ...bridgeArgs(line ? [line] : []),
      ].flat(),
      { cwd: torFolder(), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] },
    );
    this.children.add(child);
    const gone = new Promise<void>((resolve) => child.once('close', () => resolve()).once('error', () => resolve()));
    try {
      const port = await boot(child);
      if (!port) return null;
      const from = session.fromPartition(`nova-tor-check-${slot}`, { cache: false });
      await from.setProxy({ mode: 'fixed_servers', proxyRules: `socks5://127.0.0.1:${port}`, proxyBypassRules: '<-loopback>' });
      await from.closeAllConnections();
      // Первый запрос строит цепочку, задержку показывают следующие.
      if (!(await load(from, PING, 20_000))) return null;
      const times: number[] = [];
      for (let i = 0; i < 3; i++) times.push((await load(from, PING, 10_000))?.ms ?? 10_000);
      const sample = await load(from, SAMPLE, SPEED_MS, SPEED_BYTES);
      return { ms: Math.round(Math.min(...times)), speed: sample ? Math.round(sample.bytes / Math.max(0.05, sample.ms / 1000)) : 0 };
    } finally {
      child.kill();
      this.children.delete(child);
      await gone;
      await rm(data, { recursive: true, force: true }).catch(() => {});
    }
  }
}

/** Меньше: лучше. Сколько секунд открывалась бы страница в 2 МБ. */
const scoreOf = (r: BridgeResult): number => (r.ok ? (r.ms / 1000) * 4 + 2_000_000 / Math.max(r.speed, 1000) : Infinity);

const answers = (host: string, port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host, port, timeout: 5000 });
    const end = (ok: boolean) => () => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', end(true)).once('error', end(false)).once('timeout', end(false));
  });

/** Порт, когда Tor подключился, 0, если не вышло. */
const boot = (child: ChildProcess): Promise<number> =>
  new Promise((resolve) => {
    let port = 0;
    let rest = '';
    const end = (value: number): void => {
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => end(0), BOOT_MS);
    child.once('exit', () => end(0)).once('error', () => end(0));
    child.stdout!.setEncoding('utf8').on('data', (part: string) => {
      const lines = (rest + part).split(/\r?\n/);
      rest = lines.pop()!;
      for (const line of lines) {
        port = Number(/Opened Socks listener.* on 127\.0\.0\.1:(\d+)/.exec(line)?.[1] ?? port);
        if (line.includes('Bootstrapped 100%')) end(port);
      }
    });
  });

/** Загружает адрес и меряет время. limit: сколько байт достаточно. */
const load = (from: Session, url: string, wait: number, limit = Infinity): Promise<{ ms: number; bytes: number } | null> =>
  new Promise((resolve) => {
    const start = performance.now();
    let first = 0;
    let bytes = 0;
    const r = net.request({ url, session: from, cache: 'no-store', credentials: 'omit' });
    const end = (ok: boolean): void => {
      clearTimeout(timer);
      // Скорость считаем с первого байта: ожидание ответа уже учтено в задержке.
      resolve(ok ? { ms: performance.now() - (limit === Infinity ? start : first), bytes } : null);
    };
    const timer = setTimeout(() => {
      r.abort();
      end(bytes > 50_000);
    }, wait);
    r.on('error', () => end(false));
    r.on('response', (res) => {
      first = performance.now();
      res.on('error', () => end(false));
      res.on('data', (d) => {
        bytes += d.length;
        if (bytes < limit) return;
        end(true);
        r.abort();
      });
      res.on('end', () => end(res.statusCode === 200));
    });
    r.end();
  });

let counted: { at: number; list: { code: string; count: number }[] } | null = null;

/** В каких странах сейчас есть выходные узлы: из списка узлов, который Tor уже скачал. */
export async function exitCountries(): Promise<{ code: string; count: number }[]> {
  const file = join(torData(), 'cached-microdesc-consensus');
  const at = await stat(file).then((s) => s.mtimeMs, () => 0);
  if (!at) return [];
  if (counted?.at === at) return counted.list;
  const [nodes, table] = await Promise.all([readFile(file, 'latin1'), readFile(join(torFolder(), 'geoip'), 'latin1')]).catch(() => ['', '']);
  const from: number[] = [];
  const to: number[] = [];
  const codes: string[] = [];
  for (const line of table.split('\n')) {
    const [a, b, code] = line.split(',');
    if (!code || line.startsWith('#')) continue;
    from.push(Number(a));
    to.push(Number(b));
    codes.push(code.trim());
  }
  const countryOf = (ip: string): string => {
    const n = ip.split('.').reduce((sum, x) => sum * 256 + Number(x), 0);
    let low = 0;
    let high = from.length - 1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (from[mid]! > n) high = mid - 1;
      else if (to[mid]! < n) low = mid + 1;
      else return codes[mid]!;
    }
    return '';
  };
  const count = new Map<string, number>();
  let ip = '';
  for (const line of nodes.split('\n')) {
    if (line.startsWith('r ')) ip = line.split(' ')[5] ?? '';
    else if (line.startsWith('s ') && / Exit\b/.test(line) && !line.includes('BadExit') && line.includes(' Running')) {
      const code = countryOf(ip);
      if (/^[A-Z]{2}$/.test(code) && code !== 'XX') count.set(code, (count.get(code) ?? 0) + 1);
    }
  }
  const list = [...count].map(([code, n]) => ({ code, count: n })).sort((a, b) => b.count - a.count);
  counted = { at, list };
  return list;
}
