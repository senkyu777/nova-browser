import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net';

const OK = 0;
const FAILED = 5;

/** Собирает ровно столько байтов, сколько нужно следующему шагу SOCKS5. */
function reader(socket: Socket): (count: number) => Promise<Buffer> {
  return (count) =>
    new Promise((resolve, reject) => {
      const take = (): void => {
        const part = socket.read(count) as Buffer | null;
        if (!part) return;
        stop();
        if (part.length === count) resolve(part);
        else reject(new Error('короткий ответ'));
      };
      const lost = (): void => {
        stop();
        reject(new Error('соединение закрыто'));
      };
      const stop = (): void => {
        socket.off('readable', take).off('close', lost).off('error', lost);
      };
      socket.on('readable', take).on('close', lost).on('error', lost);
      take();
    });
}

/**
 * Дверь между Nova и Tor. Tor строит отдельную цепочку узлов для каждого имени
 * пользователя SOCKS5, а Chromium имя передать не умеет. Дверь подставляет его
 * сама, поэтому сменить цепочку можно за мгновение, не трогая остальные вкладки.
 */
export class TorDoor {
  private server: Server | null = null;
  private target = 0;
  private circuit = 1;
  private readonly open = new Map<Socket, string>();

  /** Возвращает порт, который отдаём Chromium. Имена сайтов проходят насквозь, их узнаёт только Tor. */
  async listen(target: number): Promise<number> {
    this.close();
    this.target = target;
    const server = createServer((client) => void this.serve(client).catch(() => client.destroy()));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    this.server = server;
    return (server.address() as AddressInfo).port;
  }

  /** Новая цепочка. Старые соединения с этими сайтами закрываем, остальные доживают на прежней. */
  renew(belongs: (host: string) => boolean): void {
    this.circuit++;
    for (const [socket, host] of this.open) if (belongs(host)) socket.destroy();
  }

  close(): void {
    this.server?.close();
    this.server = null;
    for (const socket of this.open.keys()) socket.destroy();
    this.open.clear();
  }

  private async serve(client: Socket): Promise<void> {
    client.on('error', () => client.destroy());
    const ask = reader(client);
    const [version, methods] = await ask(2);
    if (version !== 5) throw new Error('не SOCKS5');
    await ask(methods!);
    client.write(Buffer.from([5, 0]));

    const head = await ask(4);
    const kind = head[3];
    // 3: имя сайта, 1 и 4: IP-адрес.
    const size = kind === 3 ? await ask(1) : Buffer.alloc(0);
    const address = await ask(kind === 3 ? size[0]! : kind === 1 ? 4 : 16);
    const port = await ask(2);
    this.open.set(client, kind === 3 ? address.toString('latin1') : '');
    client.once('close', () => this.open.delete(client));

    const tor = connect({ host: '127.0.0.1', port: this.target });
    tor.on('error', () => tor.destroy());
    client.once('close', () => tor.destroy());
    const answer = reader(tor);
    const user = Buffer.from(`nova-${this.circuit}`);
    tor.write(Buffer.from([5, 1, 2]));
    if ((await answer(2))[1] !== 2) throw new Error('Tor не принял имя');
    tor.write(Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([1, 120])]));
    if ((await answer(2))[1] !== OK) throw new Error('Tor не принял имя');
    tor.write(Buffer.concat([head, size, address, port]));

    const reply = await answer(4);
    const bound = await answer(reply[3] === 1 ? 6 : reply[3] === 4 ? 18 : (await answer(1))[0]! + 2);
    if (reply[1] !== OK) {
      client.end(Buffer.from([5, reply[1] ?? FAILED, 0, 1, 0, 0, 0, 0, 0, 0]));
      tor.destroy();
      return;
    }
    client.write(Buffer.concat([Buffer.from([5, 0, 0, reply[3]!]), reply[3] === 3 ? Buffer.from([bound.length - 2]) : Buffer.alloc(0), bound]));
    client.pipe(tor).pipe(client);
    tor.once('close', () => client.destroy());
  }
}
