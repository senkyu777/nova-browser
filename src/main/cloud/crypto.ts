import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, scrypt } from 'node:crypto';

const VERSION = 1;

/** AES-256-GCM. Метка (aad) не шифруется, но подменить её нельзя. */
export function seal(key: Buffer, text: string, aad = ''): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(aad));
  const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, cipher.getAuthTag(), body]).toString('base64');
}

/** null, если ключ не подошёл или данные изменены. */
export function unseal(key: Buffer, sealed: string, aad = ''): string | null {
  try {
    const raw = Buffer.from(sealed, 'base64');
    if (raw[0] !== VERSION || raw.length < 29) return null;
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(1, 13), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(raw.subarray(13, 29));
    return Buffer.concat([decipher.update(raw.subarray(29)), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

const derive = (key: Buffer, purpose: string): Buffer => Buffer.from(hkdfSync('sha256', key, '', `nova-${purpose}`, 32));

export interface PasswordKeys {
  /** Уходит на сервер вместо пароля. По нему нельзя узнать ни пароль, ни wrap. */
  auth: string;
  /** Шифрует ключ данных и никогда не покидает компьютер. */
  wrap: Buffer;
}

/** Медленная функция (128 МБ памяти): перебирать пароли по ней дорого. */
export async function passwordKeys(email: string, password: string): Promise<PasswordKeys> {
  const salt = createHash('sha256').update(`nova:${email.trim().toLowerCase()}`).digest();
  const master = await new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, 32, { N: 2 ** 17, r: 8, p: 1, maxmem: 160 * 1024 * 1024 }, (e, key) =>
      e ? reject(e) : resolve(key),
    ),
  );
  // Приставка нужна, если в проекте требуют буквы, цифры и знаки в пароле.
  return { auth: `Nv1!${derive(master, 'auth').toString('base64url')}`, wrap: derive(master, 'wrap') };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const RECOVERY = 'r:';
const MARK = 'k:';

/** Ключ восстановления: 160 случайных бит, записанных буквами без похожих друг на друга. */
export function createRecoveryKey(): string {
  let bits = 0n;
  for (const byte of randomBytes(20)) bits = (bits << 8n) | BigInt(byte);
  let out = '';
  for (let i = 0; i < 32; i++) {
    out = LETTERS[Number(bits & 31n)] + out;
    bits >>= 5n;
  }
  return out.match(/.{4}/g)!.join('-');
}

/** null, если это не похоже на ключ восстановления. */
export function recoveryWrap(text: string): Buffer | null {
  const clean = text.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');
  return clean.length === 32 && [...clean].every((c) => LETTERS.includes(c)) ? derive(Buffer.from(clean), 'recovery') : null;
}

/** Ключи данных: все получаются из одного случайного ключа. */
export class VaultKeys {
  private readonly data: Buffer;
  private readonly names: Buffer;

  constructor(readonly root: Buffer) {
    this.data = derive(root, 'data');
    this.names = derive(root, 'names');
  }

  static create = (): VaultKeys => new VaultKeys(randomBytes(32));

  /** Имя записи на сервере: по нему нельзя узнать адрес сайта. */
  id(kind: string, key: string): string {
    return createHmac('sha256', this.names).update(`${kind}\0${key}`).digest('base64url');
  }
  hash(text: string): string {
    return createHmac('sha256', this.names).update(`=${text}`).digest('base64url').slice(0, 22);
  }
  seal = (text: string, aad: string): string => seal(this.data, text, aad);
  unseal = (text: string, aad: string): string | null => unseal(this.data, text, aad);

  wrap(key: Buffer): string {
    return seal(key, this.root.toString('base64'), 'vault');
  }
  wrapForRecovery(key: string): string {
    return RECOVERY + seal(recoveryWrap(key)!, this.root.toString('base64'), 'recovery');
  }

  /** Метка ключа: по ней видно, что ключ на этом компьютере ещё подходит к облаку. */
  private get mark(): string {
    return MARK + derive(this.root, 'mark').toString('base64url').slice(0, 22);
  }
  fits(wrapped: unknown): boolean {
    const marks = strings(wrapped).filter((w) => w.startsWith(MARK));
    return !marks.length || marks.includes(this.mark);
  }
  /** Что хранится в облаке: ключ данных под паролями и под ключом восстановления. */
  pack(wraps: Buffer[], recovery: string[]): string[] {
    return [...wraps.map((w) => this.wrap(w)), ...recovery, this.mark];
  }

  private static open(key: Buffer, wrapped: unknown, recovery: boolean): VaultKeys | null {
    for (const one of recovery ? VaultKeys.byRecovery(wrapped) : VaultKeys.byPassword(wrapped)) {
      const root = recovery ? unseal(key, one.slice(RECOVERY.length), 'recovery') : unseal(key, one, 'vault');
      if (root) return new VaultKeys(Buffer.from(root, 'base64'));
    }
    return null;
  }
  static unwrap = (key: Buffer, wrapped: unknown): VaultKeys | null => VaultKeys.open(key, wrapped, false);
  static recover(key: string, wrapped: unknown): VaultKeys | null {
    const wrap = recoveryWrap(key);
    return wrap && VaultKeys.open(wrap, wrapped, true);
  }
  /** Части, которые открываются паролем. */
  static byPassword(wrapped: unknown): string[] {
    return strings(wrapped).filter((w) => !w.startsWith(RECOVERY) && !w.startsWith(MARK));
  }
  static byRecovery(wrapped: unknown): string[] {
    return strings(wrapped).filter((w) => w.startsWith(RECOVERY));
  }
}
