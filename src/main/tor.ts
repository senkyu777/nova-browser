import { app } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { SocksDoor } from './socks-door';

/** Столько Tor может стоять на одном проценте, прежде чем мы решим, что его не пускают. */
const STUCK_MS = 35_000;
const STUCK_BRIDGES_MS = 75_000;

export type TorStatus = 'off' | 'starting' | 'ready' | 'failed';

const folder = (): string => (app.isPackaged ? join(process.resourcesPath, 'tor') : join(app.getAppPath(), 'vendor', 'tor'));

/**
 * Фоновая программа Tor из официального Tor Expert Bundle. Окон у неё нет, она
 * слушает случайный порт только на этом компьютере. Запускается, когда нужна
 * первой вкладке, и закрывается вместе с браузером: Tor сам следит за процессом Nova.
 */
export class Tor extends EventEmitter<{ change: []; ready: []; failed: [] }> {
  status: TorStatus = 'off';
  percent = 0;
  /** Порт для Chromium. */
  port = 0;
  /** Порт самого Tor. */
  private inner = 0;
  private circuit = 1;
  private readonly door = new SocksDoor(() => [`nova-${this.circuit}`, 'x']);
  bridged = false;
  private child: ChildProcess | null = null;
  private stuck: NodeJS.Timeout | null = null;

  /** Есть ли программа рядом с браузером. */
  get installed(): boolean {
    return existsSync(join(folder(), 'tor.exe'));
  }

  start(bridges: boolean): void {
    if (this.status === 'starting' || this.status === 'ready') return;
    if (!this.installed) return this.fail();
    void this.run(bridges);
  }

  private async run(bridges: boolean): Promise<void> {
    this.set('starting', 0);
    this.bridged = bridges;
    const data = join(app.getPath('userData'), 'Tor');
    await mkdir(data, { recursive: true }).catch(() => {});
    if (this.status !== 'starting') return;
    const options: string[][] = [
      ['--ignore-missing-torrc'],
      ['-f', join(data, 'torrc')],
      ['--defaults-torrc', join(data, 'torrc-defaults')],
      ['--DataDirectory', data],
      // Только этот компьютер, порт выбирает Tor.
      ['--SocksPort', '127.0.0.1:auto'],
      ['--ControlPort', '0'],
      ['--ClientOnly', '1'],
      ['--AvoidDiskWrites', '1'],
      ['--SafeLogging', '1'],
      ['--Log', 'notice stdout'],
      // Tor закроется сам, даже если Nova завершится аварийно.
      ['--__OwningControllerProcess', String(process.pid)],
      ...(bridges ? this.bridges() : []),
    ];
    // Относительный путь к мостам не зависит от пробелов и русских букв в пути установки.
    const child = spawn(join(folder(), 'tor.exe'), options.flat(), { cwd: folder(), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    this.child = child;
    let rest = '';
    child.stdout.setEncoding('utf8').on('data', (part: string) => {
      const lines = (rest + part).split(/\r?\n/);
      rest = lines.pop()!;
      if (this.child === child) for (const line of lines) this.read(line);
    });
    child.on('error', () => this.child === child && this.fail());
    child.on('exit', () => {
      if (this.child !== child) return;
      this.child = null;
      if (this.status === 'ready') this.set('off', 0);
      else this.fail();
    });
    this.wait();
  }

  private read(line: string): void {
    const port = /Opened Socks listener.* on 127\.0\.0\.1:(\d+)/.exec(line)?.[1];
    if (port) this.inner = Number(port);
    const percent = /Bootstrapped (\d+)%/.exec(line)?.[1];
    if (!percent || this.status !== 'starting') return;
    this.percent = Number(percent);
    this.wait();
    if (this.percent === 100 && this.inner) void this.connected();
    else this.emit('change');
  }

  private async connected(): Promise<void> {
    this.quiet();
    const { child } = this;
    try {
      const port = await this.door.listen('127.0.0.1', this.inner);
      if (this.child !== child) return;
      this.port = port;
      this.set('ready', 100);
      this.emit('ready');
    } catch {
      this.fail();
    }
  }

  /** Другая цепочка узлов: сайты часто не пускают только некоторые из них. */
  renew(belongs: (host: string) => boolean): void {
    this.circuit++;
    this.door.drop(belongs);
  }

  /** Процент должен расти. Если встал, пробуем мосты: они нужны там, где Tor закрыт. */
  private wait(): void {
    this.quiet();
    this.stuck = setTimeout(() => {
      if (this.bridged || !this.bridges().length) return this.fail();
      this.kill();
      void this.run(true);
    }, this.bridged ? STUCK_BRIDGES_MS : STUCK_MS);
  }

  /** Мосты, которые Tor Project кладёт в свой пакет. */
  private bridges(): string[][] {
    try {
      const { bridges } = JSON.parse(readFileSync(join(folder(), 'pt_config.json'), 'utf8')) as { bridges: Record<string, string[]> };
      const list = [...(bridges.obfs4 ?? []), ...(bridges.snowflake ?? [])];
      if (!list.length || !existsSync(join(folder(), 'lyrebird.exe'))) return [];
      // Плюс добавляет строку к списку, без него осталась бы только последняя.
      return [['--UseBridges', '1'], ['--ClientTransportPlugin', 'obfs4,snowflake exec lyrebird.exe'], ...list.map((b) => ['+Bridge', b])];
    } catch {
      return [];
    }
  }

  private quiet(): void {
    if (this.stuck) clearTimeout(this.stuck);
    this.stuck = null;
  }

  private kill(): void {
    this.quiet();
    const { child } = this;
    this.child = null;
    this.port = this.inner = 0;
    this.door.close();
    child?.kill();
  }

  private fail(): void {
    this.kill();
    this.set('failed', 0);
    this.emit('failed');
  }

  stop(): void {
    this.kill();
    this.set('off', 0);
  }

  private set(status: TorStatus, percent: number): void {
    this.status = status;
    this.percent = percent;
    this.emit('change');
  }
}
