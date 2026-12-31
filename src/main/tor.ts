import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { SocksDoor } from './socks-door';
import { bridgeArgs, torData, torFolder } from './tor-bridges';
import { nearest, pingCircuit } from './tor-ping';

/** Столько Tor может стоять на одном проценте, прежде чем мы решим, что его не пускают. */
const STUCK_MS = 35_000;
const STUCK_BRIDGES_MS = 75_000;
/** На первых процентах виден сам вход: если он закрыт, дольше ждать незачем. */
const STUCK_DOOR_MS = 20_000;
/** Сколько цепочек меряем и сколько лучших ждём, чтобы не задерживать первую страницу. */
const RACERS = 6;
const ENOUGH = 4;
const RACE_MS = 5000;
/** Tor сам меняет цепочки, поэтому старый замер ничего не значит. */
const FRESH_MS = 8 * 60_000;
/** Сколько ближайших мостов даём Tor: на случай, если один из них закрыт. */
const NEAR = 2;

export type TorStatus = 'off' | 'starting' | 'ready' | 'failed';

const folder = torFolder;
/** Имя, по которому Tor отличает цепочки друг от друга. */
const nameOf = (circuit: number): string => `nova-${circuit}`;

/** Как подключаться. */
export interface TorPlan {
  bridges: string[];
  /** Сразу через мосты, обычный вход не пробовать. */
  straight: boolean;
  /** Обычный вход закрыт: можно ли самим перейти на мосты. */
  fallback: boolean;
  /** Страна выхода, пусто: любая. */
  country: string;
}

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
  private circuit = 0;
  private lastCircuit = 0;
  /** Измеренные цепочки, от быстрой к медленной. */
  private pool: { id: number; ms: number; at: number }[] = [];
  private racing: Promise<void> | null = null;
  /** Задержка цепочки, которой сейчас пользуемся, 0: не измерена. */
  ping = 0;
  private readonly door = new SocksDoor(() => [nameOf(this.circuit), 'x']);
  bridged = false;
  /** Мосты и страну выбирает человек, спрашиваем перед каждым запуском. */
  plan: () => TorPlan = () => ({ bridges: [], straight: false, fallback: false, country: '' });
  private child: ChildProcess | null = null;
  private turn = 0;
  private narrow = false;
  private stuck: NodeJS.Timeout | null = null;
  /** Ближайшие мосты не подключились: пробуем все. */
  private wide = false;

  /** Есть ли программа рядом с браузером. */
  get installed(): boolean {
    return existsSync(join(folder(), 'tor.exe'));
  }

  start(): void {
    if (this.status === 'starting' || this.status === 'ready') return;
    if (!this.installed) return this.fail();
    this.wide = false;
    void this.run(this.plan().straight);
  }

  /** Выбор человека изменился. Остановленный Tor узнает о нём при запуске. */
  restart(): void {
    if (this.status === 'off') return;
    this.kill();
    this.status = 'off';
    this.start();
  }

  private async run(bridged: boolean): Promise<void> {
    const plan = this.plan();
    this.set('starting', 0);
    this.bridged = bridged;
    const data = torData();
    const turn = ++this.turn;
    const [near] = await Promise.all([bridged && !this.wide ? nearest(plan.bridges, NEAR) : [], mkdir(data, { recursive: true }).catch(() => {})]);
    if (this.status !== 'starting' || turn !== this.turn) return;
    this.narrow = near.length > 0;
    const options: string[][] = [
      ['--ignore-missing-torrc'],
      ['-f', join(data, 'torrc')],
      ['--defaults-torrc', join(data, 'torrc-defaults')],
      ['--DataDirectory', data],
      // Только этот компьютер, порт выбирает Tor.
      // Цепочку, которой пользуются, Tor не меняет посреди работы. Так же настроен Tor Browser.
      ['--SocksPort', '127.0.0.1:auto KeepAliveIsolateSOCKSAuth'],
      ['--ControlPort', '0'],
      ['--ClientOnly', '1'],
      ['--AvoidDiskWrites', '1'],
      ['--SafeLogging', '1'],
      ['--Log', 'notice stdout'],
      // Tor закроется сам, даже если Nova завершится аварийно.
      ['--__OwningControllerProcess', String(process.pid)],
      ...(plan.country ? [['--ExitNodes', `{${plan.country.toLowerCase()}}`], ['--StrictNodes', '1'], ['--GeoIPFile', 'geoip'], ['--GeoIPv6File', 'geoip6']] : []),
      ...(bridged ? bridgeArgs(this.narrow ? near : plan.bridges) : []),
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
      // Первую страницу открываем сразу через самую быструю из измеренных цепочек.
      await this.firstOfRace();
      if (this.child !== child) return;
      this.port = port;
      this.next();
      this.set('ready', 100);
      this.emit('ready');
    } catch {
      this.fail();
    }
  }

  /** Ждёт, пока сравнить станет что: четыре замера, все замеры или пять секунд. */
  private firstOfRace(): Promise<void> {
    return new Promise((resolve) => {
      const end = (): void => {
        clearInterval(look);
        clearTimeout(late);
        resolve();
      };
      const look = setInterval(() => this.pool.length >= ENOUGH && end(), 50);
      const late = setTimeout(end, RACE_MS);
      void this.race().then(end);
    });
  }

  /** Берёт самую быструю измеренную цепочку. Если таких нет, Tor построит новую. */
  private next(): void {
    this.pool = this.pool.filter((c) => Date.now() - c.at < FRESH_MS);
    const best = this.pool.shift();
    this.circuit = best?.id ?? ++this.lastCircuit;
    this.ping = best?.ms ?? 0;
    if (this.pool.length < 2) void this.race();
  }

  /**
   * Строит несколько цепочек и меряет задержку. Узлы по-прежнему выбирает сам Tor по своим
   * правилам, мы только берём быструю из готовых: так анонимность не страдает.
   */
  private race(): Promise<void> {
    const { child, inner } = this;
    this.racing ??= Promise.all(
      Array.from({ length: RACERS }, async () => {
        const id = ++this.lastCircuit;
        const ms = await pingCircuit(inner, nameOf(id));
        if (!ms || this.child !== child) return;
        this.pool.push({ id, ms, at: Date.now() });
        this.pool.sort((a, b) => a.ms - b.ms);
      }),
    ).then(() => void (this.racing = null));
    return this.racing;
  }

  /** Другая цепочка узлов: сайты часто не пускают только некоторые из них. */
  renew(belongs: (host: string) => boolean): void {
    this.next();
    this.door.drop(belongs);
  }

  /** Процент должен расти. Если встал, пробуем мосты: они нужны там, где Tor закрыт. */
  private wait(): void {
    this.quiet();
    this.stuck = setTimeout(() => {
      const { fallback, bridges } = this.plan();
      if (this.bridged ? !this.narrow : !fallback || !bridges.length) return this.fail();
      this.wide = this.bridged;
      this.kill();
      void this.run(true);
    }, this.bridged ? (this.narrow ? STUCK_MS : STUCK_BRIDGES_MS) : this.percent < 15 ? STUCK_DOOR_MS : STUCK_MS);
  }

  private quiet(): void {
    if (this.stuck) clearTimeout(this.stuck);
    this.stuck = null;
  }

  private kill(): void {
    this.quiet();
    const { child } = this;
    this.child = null;
    this.port = this.inner = this.ping = 0;
    this.pool = [];
    this.racing = null;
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
