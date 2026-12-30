import { app } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { connect, createServer, type Server } from 'node:net';
import { join } from 'node:path';
import type { VpnStatus } from '../shared/types';
import { wireproxyConfig, type WireGuard } from './wireguard';

/** WireGuard повторяет приветствие каждые 5 секунд. */
const CONNECT_MS = 20_000;
/** После стольких приветствий без ответа считаем, что связь пропала. */
const LOST_TRIES = 3;
const KEY = 'NOVA_WG_KEY';

const folder = (): string => (app.isPackaged ? join(process.resourcesPath, 'wireproxy') : join(app.getAppPath(), 'vendor', 'wireproxy'));

/**
 * Фоновая программа wireproxy: сама держит туннель WireGuard и открывает SOCKS5
 * только на этом компьютере. Сеть Windows она не меняет, права администратора ей
 * не нужны. Если Nova завершится аварийно, Windows закроет её вместе с ней.
 */
export class Vpn extends EventEmitter<{ change: []; ready: []; failed: [] }> {
  status: VpnStatus = 'off';
  /** Почему не получилось. */
  problem = '';
  /** 0: программа не запущена. */
  port = 0;
  private child: ChildProcess | null = null;
  private pipe: Server | null = null;
  private timer: NodeJS.Timeout | null = null;

  get installed(): boolean {
    return existsSync(join(folder(), 'wireproxy.exe'));
  }

  start(conf: WireGuard): void {
    if (this.status === 'starting' || this.status === 'ready' || this.status === 'lost') return;
    if (!this.installed) return this.fail('В этой сборке нет программы wireproxy.');
    this.set('starting');
    void this.run(conf).catch(() => this.fail('Не удалось запустить программу VPN.'));
  }

  private async run(conf: WireGuard): Promise<void> {
    const port = await freePort();
    if (this.status !== 'starting') return;
    // Настройки уходят программе по каналу и на диск не попадают. Канал отвечает один раз.
    const path = `\\\\.\\pipe\\nova-${randomBytes(24).toString('hex')}`;
    const pipe = createServer((socket) => {
      pipe.close();
      socket.on('error', () => {});
      socket.end(wireproxyConfig(conf, KEY, port));
    });
    this.pipe = pipe;
    await new Promise<void>((resolve, reject) => pipe.once('error', reject).listen(path, resolve));
    if (this.pipe !== pipe) return void pipe.close();

    const child = spawn(join(folder(), 'wireproxy.exe'), ['-c', path], {
      cwd: folder(),
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { SystemRoot: process.env.SystemRoot, [KEY]: conf.privateKey },
    });
    this.child = child;
    let rest = '';
    // В журнале есть адреса сайтов: читаем его на лету и нигде не храним.
    child.stderr.setEncoding('utf8').on('data', (part: string) => {
      const lines = (rest + part).split(/\r?\n/);
      rest = lines.pop()!.slice(-2000);
      if (this.child === child) for (const line of lines) this.read(line, port);
    });
    child.on('error', () => this.child === child && this.fail('Не удалось запустить программу VPN. Возможно, её остановил антивирус.'));
    child.on('exit', () => this.child === child && this.fail('Программа VPN закрылась.'));
    this.timer = setTimeout(
      () =>
        this.fail(
          'Сервер VPN не ответил за 20 секунд. Возможно, ваша сеть не пропускает WireGuard, сервер выключен или ключ больше не действует. ' +
            'Попробуйте другой сервер или скачайте новый файл в кабинете Proton.',
        ),
      CONNECT_MS,
    );
  }

  private read(line: string, port: number): void {
    if (line.includes('Received handshake response')) {
      if (this.status === 'starting') void this.connected(port);
      else if (this.status === 'lost') this.back();
      return;
    }
    const tries = Number(/Handshake did not complete after \d+ seconds, retrying \(try (\d+)\)/.exec(line)?.[1] ?? 0);
    if (this.status === 'ready' && (tries >= LOST_TRIES || line.includes('attempts, giving up'))) {
      this.set('lost', 'Сервер VPN перестал отвечать. Nova ждёт, пока связь вернётся.');
    }
  }

  private async connected(port: number): Promise<void> {
    const { child } = this;
    for (let i = 0; i < 40; i++) {
      if (await answers(port)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    if (this.child !== child || this.status !== 'starting') return;
    this.port = port;
    this.back();
  }

  private back(): void {
    this.quiet();
    this.set('ready');
    this.emit('ready');
  }

  private quiet(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private kill(): void {
    this.quiet();
    const { child, pipe } = this;
    this.child = this.pipe = null;
    this.port = 0;
    pipe?.close();
    child?.kill();
  }

  private fail(problem: string): void {
    this.kill();
    this.set('failed', problem);
    this.emit('failed');
  }

  /** Запускать нечего: сразу говорим почему. */
  refuse(problem: string): void {
    this.fail(problem);
  }

  stop(): void {
    this.kill();
    this.set('off');
  }

  private set(status: VpnStatus, problem = ''): void {
    this.status = status;
    this.problem = problem;
    this.emit('change');
  }
}

const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (address && typeof address === 'object' ? resolve(address.port) : reject(new Error('Нет порта'))));
    });
  });

const answers = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port, timeout: 1000 });
    const end = (ok: boolean) => () => {
      socket.destroy();
      resolve(ok);
    };
    socket.once('connect', end(true)).once('error', end(false)).once('timeout', end(false));
  });
