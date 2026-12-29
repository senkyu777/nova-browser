import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { getDomain } from 'tldts';

/**
 * Канонизация адреса и список выражений «хост + путь» по правилам Safe Browsing:
 * https://developers.google.com/safe-browsing/reference/URLs.and.Hashing
 */
function unescapeAll(bytes: string): string {
  let prev: string;
  let cur = bytes;
  do {
    prev = cur;
    cur = cur.replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
  } while (cur !== prev);
  return cur;
}

// Работаем с байтами: каждый символ строки соответствует одному байту.
const toBytes = (s: string): string => Buffer.from(s, 'utf8').toString('latin1');

const escapeBytes = (s: string): string =>
  s.replace(
    /[\x00-\x20\x7f-\xff#%]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
  );

function normalizePath(path: string): string {
  const out: string[] = [];
  const parts = path.split('/');
  for (const part of parts.slice(1)) {
    if (part === '..') out.pop();
    else if (part !== '.' && part !== '') out.push(part);
  }
  const last = parts.at(-1);
  const slash = last === '' || last === '.' || last === '..';
  return `/${out.join('/')}${slash && out.length ? '/' : ''}`;
}

export function expressions(url: string): string[] {
  let u: URL;
  try {
    u = new URL(url.replace(/[\t\r\n]/g, ''));
  } catch {
    return [];
  }
  // URL уже привёл хост к нижнему регистру, Punycode и четырём числам для IPv4.
  const host = u.hostname.replace(/^\.+|\.+$/g, '').replace(/\.{2,}/g, '.');
  if (!host) return [];
  const path = escapeBytes(normalizePath(unescapeAll(toBytes(u.pathname))));
  const query = u.href.replace(/#.*$/s, '').includes('?')
    ? `?${escapeBytes(unescapeAll(toBytes(u.search.slice(1))))}`
    : '';

  const hosts = new Set([host]);
  const base = isIP(host.replace(/^\[|\]$/g, '')) ? null : getDomain(host, { allowPrivateDomains: true });
  if (base) {
    const extra = host.slice(0, -base.length).split('.').filter(Boolean);
    for (let i = 0; i < 4 && i <= extra.length; i++) {
      hosts.add([...extra.slice(extra.length - i), base].join('.'));
    }
  }

  const paths = new Set<string>([path + query, path, '/']);
  const dirs = path.split('/').slice(1, -1);
  for (let i = 1; i <= Math.min(3, dirs.length); i++) paths.add(`/${dirs.slice(0, i).join('/')}/`);

  return [...hosts].flatMap((h) => [...paths].map((p) => h + p));
}

export const sha256 = (s: string): Buffer => createHash('sha256').update(s, 'latin1').digest();
