import AdmZip from 'adm-zip';
import { createHash, createPublicKey, verify } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

const MAX_FILES = 30_000;
const MAX_UNPACKED = 600 * 1024 * 1024;

export const isExtensionId = (id: unknown): id is string => typeof id === 'string' && /^[a-p]{32}$/.test(id);

/** Идентификатор расширения: первые 128 бит SHA-256 ключа, записанные буквами a-p. */
const idOf = (hash: Buffer): string =>
  [...hash.subarray(0, 16).toString('hex')].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');

/** Поля protobuf с длиной. Других в заголовке CRX3 нет. */
function* fields(buf: Buffer): Generator<[number: number, value: Buffer]> {
  let at = 0;
  const varint = (): number => {
    let value = 0;
    for (let shift = 0; shift < 35; shift += 7) {
      const byte = buf[at++];
      if (byte === undefined) break;
      value += (byte & 127) * 2 ** shift;
      if (byte < 128) return value;
    }
    throw new Error('Повреждённый заголовок');
  };
  while (at < buf.length) {
    const tag = varint();
    if ((tag & 7) !== 2) throw new Error('Повреждённый заголовок');
    const size = varint();
    if (at + size > buf.length) throw new Error('Повреждённый заголовок');
    yield [Math.floor(tag / 8), buf.subarray(at, (at += size))];
  }
}

/**
 * Проверяет файл из Chrome Web Store: подпись действительна для всего
 * содержимого, а ключ принадлежит именно этому расширению.
 */
export function openCrx(file: Buffer, id: string): { zip: Buffer; key: string } {
  if (file.length < 12 || file.toString('latin1', 0, 4) !== 'Cr24' || file.readUInt32LE(4) !== 3) {
    throw new Error('Это не файл расширения');
  }
  const headerEnd = 12 + file.readUInt32LE(8);
  if (headerEnd > file.length) throw new Error('Файл расширения повреждён');
  const zip = file.subarray(headerEnd);

  const proofs: { type: number; key: Buffer; signature: Buffer }[] = [];
  let signed: Buffer | null = null;
  for (const [n, value] of fields(file.subarray(12, headerEnd))) {
    if (n === 10000) signed = value;
    if (n !== 2 && n !== 3) continue;
    const proof = Object.fromEntries(fields(value)) as Record<number, Buffer>;
    if (proof[1] && proof[2]) proofs.push({ type: n, key: proof[1], signature: proof[2] });
  }
  const crxId = signed ? (Object.fromEntries(fields(signed)) as Record<number, Buffer>)[1] : undefined;
  if (!signed || !crxId || idOf(crxId) !== id) throw new Error('Файл принадлежит другому расширению');

  const size = Buffer.alloc(4);
  size.writeUInt32LE(signed.length);
  const data = Buffer.concat([Buffer.from('CRX3 SignedData\0', 'latin1'), size, signed, zip]);
  for (const { key, signature } of proofs) {
    if (!verify('sha256', data, createPublicKey({ key, format: 'der', type: 'spki' }), signature)) {
      throw new Error('Подпись расширения неверна');
    }
  }
  const own = proofs.find((p) => p.type === 2 && idOf(createHash('sha256').update(p.key).digest()) === id);
  if (!own) throw new Error('Расширение подписано чужим ключом');
  return { zip, key: own.key.toString('base64') };
}

/** Распаковка только внутрь указанной папки. */
export async function unpack(zip: Buffer, dir: string): Promise<void> {
  const root = resolve(dir) + sep;
  const entries = new AdmZip(zip).getEntries().filter((e) => !e.isDirectory && !e.entryName.startsWith('_metadata/'));
  if (entries.length > MAX_FILES || entries.reduce((sum, e) => sum + e.header.size, 0) > MAX_UNPACKED) {
    throw new Error('Расширение слишком большое');
  }
  for (const entry of entries) {
    const path = resolve(join(dir, entry.entryName));
    if (!path.startsWith(root) || /[:\0]/.test(entry.entryName)) throw new Error('Недопустимое имя файла в расширении');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, entry.getData());
  }
}
