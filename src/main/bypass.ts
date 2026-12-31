import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { reader } from './socks-door';

/** Сколько ждать ответа сайта, прежде чем разрезать приветствие иначе. */
const ANSWER_MS = 3500;
const CONNECT_MS = 6000;
/** Пауза между частями: иначе система склеит их в один пакет. */
const PAUSE_MS = 12;

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Где в приветствии TLS записано имя сайта. null: это не приветствие. */
export function findName(hello: Buffer): { from: number; to: number } | null {
  try {
    if (hello[0] !== 0x16 || hello[5] !== 1) return null;
    // Заголовки записи и рукопожатия, версия, случайные байты.
    let at = 5 + 4 + 2 + 32;
    at += 1 + hello.readUInt8(at);
    at += 2 + hello.readUInt16BE(at);
    at += 1 + hello.readUInt8(at);
    const end = Math.min(hello.length, at + 2 + hello.readUInt16BE(at));
    at += 2;
    while (at + 4 <= end) {
      const [kind, size] = [hello.readUInt16BE(at), hello.readUInt16BE(at + 2)];
      if (kind === 0) {
        const from = at + 9;
        return { from, to: from + hello.readUInt16BE(at + 7) };
      }
      at += 4 + size;
    }
  } catch {
    /* обрезанное приветствие */
  }
  return null;
}

/** Делит одно приветствие на несколько записей TLS. Для сервера это то же самое приветствие. */
export function records(hello: Buffer, cuts: number[]): Buffer[] {
  const body = hello.subarray(5);
  const edges = [0, ...cuts.map((c) => c - 5).filter((c) => c > 0 && c < body.length), body.length];
  return edges.slice(1).map((to, i) => {
    const part = body.subarray(edges[i], to);
    const head = Buffer.from([0x16, hello[1]!, hello[2]!, 0, 0]);
    head.writeUInt16BE(part.length, 3);
    return Buffer.concat([head, part]);
  });
}

const slices = (data: Buffer, cuts: number[]): Buffer[] => {
  const edges = [0, ...cuts.filter((c) => c > 0 && c < data.length), data.length];
  return edges.slice(1).map((to, i) => data.subarray(edges[i], to));
};

type Way = (hello: Buffer, name: { from: number; to: number }) => Buffer[];
/**
 * Как разрезать приветствие. Фильтр провайдера ищет в нём имя сайта и обрывает связь, а
 * разрезанное имя часто не узнаёт. Первым идёт сочетание обоих приёмов: по исследованиям, по
 * отдельности они на российские фильтры почти не действуют.
 */
const WAYS: Way[] = [
  (hello, { from, to }) => records(hello, [(from + to) >> 1]).flatMap((r) => slices(r, [3])),
  (hello, { from, to }) => records(hello, [from + 1, (from + to) >> 1, to - 1]).flatMap((r) => slices(r, [1])),
  (hello, { from, to }) => slices(hello, [1, (from + to) >> 1]),
  (hello, { from, to }) => [Buffer.concat(records(hello, [(from + to) >> 1]))],
];

/**
 * Встроенный обход: соединяет Chromium с сайтом напрямую, но первое сообщение отправляет по
 * частям. Чужих серверов здесь нет, шифрование и сертификат сайта Chromium проверяет сам, а
 * адрес компьютера сайт видит настоящий. Слушает только этот компьютер.
 */
export class Bypass {
  private server: Server | null = null;
  private readonly open = new Set<Socket>();
  /** Какой способ сработал для сайта. */
  private readonly best = new Map<string, number>();
  port = 0;

  constructor(
    private readonly find: (host: string) => Promise<string[]>,
    /** Ходим только на сайты, для которых обход включён. */
    private readonly allows: (host: string) => boolean,
  ) {}

  async listen(): Promise<void> {
    if (this.server) return;
    const server = createServer((client) => void this.serve(client).catch(() => client.destroy()));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    this.port = (server.address() as AddressInfo).port;
  }

  close(): void {
    this.server?.close();
    this.server = null;
    this.port = 0;
    for (const socket of this.open) socket.destroy();
    this.open.clear();
  }

  private async serve(client: Socket): Promise<void> {
    client.on('error', () => client.destroy());
    client.setNoDelay(true);
    this.open.add(client);
    client.once('close', () => this.open.delete(client));
    const ask = reader(client);
    const [version, methods] = await ask(2);
    if (version !== 5) throw new Error('не SOCKS5');
    await ask(methods!);
    client.write(Buffer.from([5, 0]));
    const [, command, , kind] = await ask(4);
    const refuse = (code: number): void => void client.end(Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]));
    if (command !== 1 || kind !== 3) return refuse(8);
    const host = (await ask((await ask(1))[0]!)).toString('latin1').toLowerCase();
    const port = (await ask(2)).readUInt16BE(0);
    if (!this.allows(host)) return refuse(2);

    const addresses = await this.find(host).catch(() => []);
    let upstream = await this.reach(addresses, port);
    if (!upstream) return refuse(4);
    client.once('close', () => upstream?.destroy());
    client.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));

    const first = await firstMessage(client);
    const name = findName(first);
    if (!name) {
      upstream.write(first);
      return this.join(client, upstream);
    }
    const start = this.best.get(host) ?? 0;
    for (let i = 0; i < WAYS.length; i++) {
      const way = (start + i) % WAYS.length;
      upstream ??= await this.reach(addresses, port);
      if (client.destroyed) return void upstream?.destroy();
      if (!upstream) continue;
      const answer = await say(upstream, WAYS[way]!(first, name));
      if (answer) {
        this.best.set(host, way);
        client.write(answer);
        return this.join(client, upstream);
      }
      upstream.destroy();
      upstream = null;
    }
    client.destroy();
  }

  private join(client: Socket, upstream: Socket): void {
    client.pipe(upstream).pipe(client);
    upstream.once('close', () => client.destroy());
    if (upstream.destroyed) client.destroy();
  }

  private async reach(addresses: string[], port: number): Promise<Socket | null> {
    for (const host of addresses.slice(0, 3)) {
      const socket = connect({ host, port });
      socket.setNoDelay(true);
      const ok = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), CONNECT_MS);
        socket.once('connect', () => (clearTimeout(timer), resolve(true)));
        socket.on('error', () => (clearTimeout(timer), resolve(false)));
      });
      if (ok) return socket;
      socket.destroy();
    }
    return null;
  }
}

/** Приветствие TLS целиком: оно бывает больше одного пакета. */
const firstMessage = (client: Socket): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    let got = Buffer.alloc(0);
    const take = (): void => {
      for (let part = client.read() as Buffer | null; part; part = client.read() as Buffer | null) got = Buffer.concat([got, part]);
      if (!got.length) return;
      if (got[0] === 0x16 && (got.length < 5 || got.length < 5 + got.readUInt16BE(3))) return;
      done();
      resolve(got);
    };
    const lost = (): void => {
      done();
      reject(new Error('соединение закрыто'));
    };
    const done = (): void => void client.off('readable', take).off('close', lost);
    client.on('readable', take).on('close', lost);
    take();
  });

/** Отправляет приветствие частями. Возвращает начало ответа, null, если связь оборвали или молчат. */
async function say(socket: Socket, parts: Buffer[]): Promise<Buffer | null> {
  const answer = new Promise<Buffer | null>((resolve) => {
    const end = (data: Buffer | null): void => {
      clearTimeout(timer);
      socket.off('data', heard).off('close', silent);
      socket.pause();
      // 0x16: сервер продолжает рукопожатие. Всё остальное: отказ или подмена.
      resolve(data?.[0] === 0x16 ? data : null);
    };
    const heard = (data: Buffer): void => end(data);
    const silent = (): void => end(null);
    const timer = setTimeout(silent, ANSWER_MS);
    socket.on('data', heard).once('close', silent);
  });
  for (const [i, part] of parts.entries()) {
    if (socket.destroyed) break;
    if (i) await pause(PAUSE_MS);
    socket.write(part);
  }
  return answer;
}

/** Сценарий для Chromium: перечисленные сайты через обход, все остальные как всегда. */
export const bypassScript = (sites: string[], port: number): string =>
  `function FindProxyForURL(url, host) { var s = ${JSON.stringify(Object.fromEntries(sites.map((s) => [s, 1])))}; if (url.substring(0, 6) !== 'https:' && url.substring(0, 4) !== 'wss:') return 'DIRECT'; for (var h = host; h; ) { if (s.hasOwnProperty(h)) return 'SOCKS5 127.0.0.1:${port}'; var i = h.indexOf('.'); if (i < 0) break; h = h.substring(i + 1); } return 'DIRECT'; }`;
