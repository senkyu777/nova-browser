import { connect } from 'node:net';

/** Сервер самого проекта Tor: посторонний сайт о замере не узнает. */
const TARGET = 'check.torproject.org';

/** Сколько миллисекунд сервер отвечает на стук, 0: молчит. */
export const knock = (host: string, port: number, wait = 3000): Promise<number> =>
  new Promise((resolve) => {
    const start = performance.now();
    const socket = connect({ host, port, timeout: wait });
    const end = (ms: number): void => {
      socket.destroy();
      resolve(ms);
    };
    socket
      .once('connect', () => end(Math.max(1, Math.round(performance.now() - start))))
      .once('error', () => end(0))
      .once('timeout', () => end(0));
  });

/** Соединение с сайтом через цепочку с этим именем. Возвращает, сколько оно заняло, 0: не вышло. */
const through = (port: number, name: string, wait: number): Promise<number> =>
  new Promise((resolve) => {
    const socket = connect({ host: '127.0.0.1', port });
    const timer = setTimeout(() => end(0), wait);
    const end = (ms: number): void => {
      clearTimeout(timer);
      socket.destroy();
      resolve(ms);
    };
    const user = Buffer.from(name);
    const host = Buffer.from(TARGET);
    const steps: [reply: number, send: Buffer][] = [
      [2, Buffer.concat([Buffer.from([1, user.length]), user, Buffer.from([1, 0x78])])],
      [2, Buffer.concat([Buffer.from([5, 1, 0, 3, host.length]), host, Buffer.from([1, 0xbb])])],
    ];
    let got = Buffer.alloc(0);
    let start = 0;
    socket.once('connect', () => socket.write(Buffer.from([5, 1, 2])));
    socket.on('data', (part) => {
      got = Buffer.concat([got, part]);
      const step = steps[0];
      if (step) {
        if (got.length < step[0]) return;
        got = got.subarray(step[0]);
        steps.shift();
        start = performance.now();
        socket.write(step[1]);
      } else if (got.length >= 2) end(got[1] === 0 ? Math.max(1, Math.round(performance.now() - start)) : 0);
    });
    socket.once('error', () => end(0)).once('close', () => end(0));
  });

/**
 * Задержка цепочки Tor. Первое соединение её строит, поэтому считаем только следующие:
 * это путь через все узлы до сайта и обратно.
 */
export async function pingCircuit(port: number, name: string): Promise<number> {
  if (!(await through(port, name, 12_000))) return 0;
  const times = [await through(port, name, 6000), await through(port, name, 6000)].filter(Boolean);
  return times.length ? Math.min(...times) : 0;
}

const addressOf = (line: string): [host: string, port: number] | null => {
  const found = /^(?:obfs4 )?(\d[\d.]+|\[[0-9a-f:]+\]):(\d+)/i.exec(line);
  return found ? [found[1]!.replace(/[[\]]/g, ''), Number(found[2])] : null;
};

/**
 * Мосты, которые отвечают быстрее всех. Snowflake и meek не адреса, а способы: постучаться к ним
 * нельзя, они идут запасными. Пустой список: выбирать не из чего.
 */
export async function nearest(lines: string[], count: number): Promise<string[]> {
  const known = lines.flatMap((line) => {
    const address = addressOf(line);
    return address ? [{ line, address }] : [];
  });
  if (known.length <= count) return [];
  const timed = await Promise.all(known.map(async ({ line, address }) => ({ line, ms: await knock(...address) })));
  return timed
    .filter((b) => b.ms > 0)
    .sort((a, b) => a.ms - b.ms)
    .slice(0, count)
    .map((b) => b.line);
}
