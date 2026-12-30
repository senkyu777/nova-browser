import { isIP } from 'node:net';

/** Всё, что Nova берёт из файла .conf. Остальные строки она не читает и не передаёт дальше. */
export interface WireGuard {
  privateKey: string;
  address: string[];
  dns: string[];
  mtu: number;
  publicKey: string;
  presharedKey: string;
  endpoint: string;
}

const KEY = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;
const isEndpoint = (v: string): boolean => {
  const [, host = '', port = ''] = /^(.+):(\d{1,5})$/.exec(v) ?? [];
  const six = /^\[(.+)\]$/.exec(host)?.[1];
  return Number(port) > 0 && Number(port) < 65536 && (six ? isIP(six) === 6 : /^[a-z0-9.-]+$/i.test(host));
};
const isRange = (v: string): boolean => {
  const [ip = '', size, ...more] = v.split('/');
  const kind = isIP(ip);
  return kind > 0 && !more.length && (size === undefined || (/^\d{1,3}$/.test(size) && Number(size) <= (kind === 4 ? 32 : 128)));
};

/** Название сервера Proton пишет комментарием: «# NL-FREE#12». Из имени файла берём, если комментария нет. */
function nameOf(text: string, file: string): string {
  const note = /^\s*#\s*([A-Z]{2}(?:-[A-Z]+)*#\d+)\s*$/m.exec(text)?.[1];
  return (note ?? file.replace(/\.conf$/i, '').replace(/^wg-/i, '')).trim().slice(0, 60) || 'VPN';
}

/** Страна по названию сервера. Если название двойное, как US-NY#1 или CH-US#1, не гадаем. */
const countryIn = (name: string): string => /^([A-Z]{2})(?:-FREE)?[#-]\d+$/.exec(name)?.[1] ?? '';

/** Разбирает файл WireGuard. Строка в ответе: что с ним не так. */
export function readWireGuard(text: string, file: string): { name: string; country: string; conf: WireGuard } | string {
  const parts: { title: string; values: Map<string, string> }[] = [];
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.replace(/[#;].*$/, '').trim();
    const title = /^\[(.+)\]$/.exec(line)?.[1]?.trim().toLowerCase();
    if (title !== undefined) {
      parts.push({ title, values: new Map() });
      continue;
    }
    const at = line.indexOf('=');
    if (at < 1 || !parts.length) continue;
    const key = line.slice(0, at).trim().toLowerCase();
    const value = line.slice(at + 1).trim();
    const { values } = parts.at(-1)!;
    // Address, DNS и AllowedIPs можно писать несколькими строками.
    values.set(key, values.has(key) ? `${values.get(key)},${value}` : value);
  }
  const own = parts.filter((p) => p.title === 'interface');
  const peers = parts.filter((p) => p.title === 'peer');
  if (own.length !== 1 || !peers.length) return 'это не файл WireGuard';
  if (peers.length > 1) return 'в нём несколько серверов, нужен файл с одним';
  const [{ values: me }, { values: peer }] = [own[0]!, peers[0]!];
  if (['jc', 'jmin', 'jmax', 's1', 's2', 'h1', 'h2', 'i1'].some((k) => me.has(k))) return 'это файл AmneziaWG, Nova умеет только обычный WireGuard';

  const list = (v: string | undefined): string[] => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const mtu = Number(me.get('mtu') ?? 1420);
  const conf: WireGuard = {
    privateKey: me.get('privatekey') ?? '',
    address: list(me.get('address')),
    // Кроме адресов здесь бывают домены поиска, они не нужны.
    dns: list(me.get('dns')).filter((v) => isIP(v)),
    mtu: Number.isInteger(mtu) && mtu >= 1280 && mtu <= 1500 ? mtu : 1420,
    publicKey: peer.get('publickey') ?? '',
    presharedKey: peer.get('presharedkey') ?? '',
    endpoint: peer.get('endpoint') ?? '',
  };
  if (!conf.privateKey) return 'в нём нет закрытого ключа. Скачайте файл заново: Proton показывает ключ один раз';
  if (!KEY.test(conf.privateKey) || !KEY.test(conf.publicKey) || (conf.presharedKey && !KEY.test(conf.presharedKey))) return 'ключ в нём повреждён';
  if (!conf.address.length || !conf.address.every(isRange)) return 'в нём нет правильной строки Address';
  if (!isEndpoint(conf.endpoint)) return 'в нём нет правильного адреса сервера (Endpoint)';
  // Без DNS из файла wireproxy спрашивал бы имена сайтов у провайдера.
  if (!conf.dns.length) return 'в нём нет строки DNS, а без неё имена сайтов узнавал бы ваш провайдер';
  const name = nameOf(text, file);
  return { name, country: countryIn(name), conf };
}

/**
 * Настройки для wireproxy. Закрытый ключ сюда не попадает, программа берёт его
 * из переменной среды. Весь трафик идёт в туннель, прямых исключений нет.
 */
export const wireproxyConfig = (c: WireGuard, keyVariable: string, port: number): string =>
  [
    '[Interface]',
    `PrivateKey = $${keyVariable}`,
    `Address = ${c.address.join(', ')}`,
    `DNS = ${c.dns.join(', ')}`,
    `MTU = ${c.mtu}`,
    '[Peer]',
    `PublicKey = ${c.publicKey}`,
    ...(c.presharedKey ? [`PreSharedKey = ${c.presharedKey}`] : []),
    `Endpoint = ${c.endpoint}`,
    'AllowedIPs = 0.0.0.0/0, ::/0',
    'PersistentKeepalive = 25',
    '[Resolve]',
    'ResolveStrategy = ipv4',
    '[Socks5]',
    `BindAddress = 127.0.0.1:${port}`,
    '',
  ].join('\n');
