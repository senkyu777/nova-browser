import type { Session } from 'electron';

const LOAD_LIMIT = 1024 * 1024;
/** Значок уходит панели вместе с каждым состоянием вкладок, поэтому большие картинки не берём. */
const KEEP_LIMIT = 256 * 1024;
const TIMEOUT_MS = 8000;
/** Такого размера в ICO хватает и для экрана с масштабом 200%. */
const ICO_SIDE = 32;

/**
 * Вид картинки по самому содержимому. Заголовку верить нельзя: многие сайты отдают
 * favicon.ico как text/plain или octet-stream, а вместо пропавшего файла присылают страницу.
 */
function typeOf(b: Buffer): string {
  if (b.length < 8) return '';
  const head = b.toString('latin1', 0, 12);
  if (head.startsWith('\x89PNG')) return 'image/png';
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (head.startsWith('GIF8')) return 'image/gif';
  if (head.startsWith('RIFF') && head.endsWith('WEBP')) return 'image/webp';
  if (head.startsWith('BM')) return 'image/bmp';
  if (head.slice(4, 8) === 'ftyp' && head.slice(8).startsWith('avi')) return 'image/avif';
  if (b.readUInt32LE(0) === 0x00010000 && b.readUInt16LE(4) > 0) return 'image/x-icon';
  // Перед <svg> бывают заголовок XML, DOCTYPE и комментарии.
  const text = b.toString('utf8', 0, Math.min(b.length, 4096)).replace(/^\uFEFF/, '').trimStart();
  return /^<(\?xml|!--|!DOCTYPE svg|svg[\s>])/i.test(text) && /<svg[\s>]/i.test(b.toString('utf8')) ? 'image/svg+xml' : '';
}

/** В ICO лежит до десятка размеров. Оставляем один подходящий: файл становится в разы меньше. */
export function slimIco(b: Buffer): Buffer {
  const count = b.readUInt16LE(4);
  if (count < 2 || b.length < 6 + count * 16) return b;
  const all = Array.from({ length: count }, (_, i) => {
    const at = 6 + i * 16;
    return { at, side: b[at] || 256, size: b.readUInt32LE(at + 8), offset: b.readUInt32LE(at + 12) };
  }).filter((e) => e.size > 0 && e.offset + e.size <= b.length);
  const deep = (e: { at: number }): number => b.readUInt16LE(e.at + 6);
  all.sort((x, y) => x.side - y.side || deep(y) - deep(x));
  const best = all.find((e) => e.side >= ICO_SIDE) ?? all.at(-1);
  if (!best) return b;
  const head = Buffer.alloc(22);
  b.copy(head, 0, 0, 4);
  head.writeUInt16LE(1, 4);
  b.copy(head, 6, best.at, best.at + 12);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, b.subarray(best.offset, best.offset + best.size)]);
}

/** Значок в виде data URL или null, если картинки по этому адресу нет. Загружается без cookie. */
export const loadIcon = (url: string, from: Session): Promise<string | null> => load(url, from, KEEP_LIMIT);
/** Обложка песни: такая же загрузка, но картинка больше. */
export const loadPicture = (url: string, from: Session): Promise<string | null> => load(url, from, LOAD_LIMIT);

async function load(url: string, from: Session, keep: number): Promise<string | null> {
  if (url.startsWith('data:')) return /^data:image\/[\w.+-]+[;,]./i.test(url) && url.length < keep ? url : null;
  try {
    // Та же сессия, что у страницы: значок идёт тем же путём, напрямую или через прокси.
    const res = await from.fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok || Number(res.headers.get('content-length')) > LOAD_LIMIT) return null;
    const body = Buffer.from(await res.arrayBuffer());
    const type = body.length <= LOAD_LIMIT ? typeOf(body) : '';
    if (!type) return null;
    const slim = type === 'image/x-icon' ? slimIco(body) : body;
    return slim.length <= keep ? `data:${type};base64,${slim.toString('base64')}` : null;
  } catch {
    return null;
  }
}
