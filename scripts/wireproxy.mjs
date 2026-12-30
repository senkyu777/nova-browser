// Скачивает официальный wireproxy в vendor/wireproxy: npm run wireproxy
//
// Сумма взята из checksums.txt выпуска v1.1.3 в https://github.com/windtf/wireproxy
// (прежний адрес: pufferffish/wireproxy) и совпала с суммой, которую показывает GitHub.
// Для новой версии сверьте обе и только потом меняйте строки ниже.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '1.1.3';
const SHA256 = 'bce041ea9fe0f8a3351301dcbe29cdf6a523bb25cf9c62f17ebb5699a8051d0f';
const SOURCE = `https://github.com/windtf/wireproxy/tree/v${VERSION}`;
const URL = `https://github.com/windtf/wireproxy/releases/download/v${VERSION}/wireproxy_windows_amd64.tar.gz`;

const target = join(dirname(fileURLToPath(import.meta.url)), '../vendor/wireproxy');
if ((await readFile(join(target, 'version.txt'), 'utf8').catch(() => '')) === SHA256) process.exit(0);

console.log(`Скачиваю ${URL}`);
const answer = await fetch(URL);
if (!answer.ok) throw new Error(`Не скачалось: ${answer.status}`);
const body = Buffer.from(await answer.arrayBuffer());
if (createHash('sha256').update(body).digest('hex') !== SHA256) throw new Error('Контрольная сумма не совпала, файл использовать нельзя');

const LICENSE = `Copyright (c) 2026 Tsz Fung Wong <im@windtfw.com>

Permission to use, copy, modify, and distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
`;

const temp = await mkdtemp(join(tmpdir(), 'nova-wireproxy-'));
try {
  await writeFile(join(temp, 'wireproxy.tar.gz'), body);
  // tar есть в Windows 10 и новее.
  execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xzf', 'wireproxy.tar.gz'], { cwd: temp });
  await rm(target, { recursive: true, force: true });
  await mkdir(join(target, 'licenses'), { recursive: true });
  await cp(join(temp, 'wireproxy.exe'), join(target, 'wireproxy.exe'));
  await writeFile(join(target, 'licenses', 'wireproxy.txt'), LICENSE);
  await writeFile(
    join(target, 'licenses', 'README.txt'),
    [
      `Nova запускает отдельную программу wireproxy ${VERSION}. Файл не изменён, лицензия ISC (wireproxy.txt).`,
      `Исходный код и список её библиотек: ${SOURCE}`,
      'В неё входят wireguard-go (MIT), gVisor (Apache-2.0), go-socks5 (MIT), go-ini (Apache-2.0) и библиотеки Go (BSD-3-Clause).',
      `Архив: ${URL}`,
      `SHA-256: ${SHA256}`,
      'Nova не связана с авторами wireproxy, проектом WireGuard и Proton. WireGuard является зарегистрированным товарным знаком Jason A. Donenfeld.',
    ].join('\r\n'),
  );
  await writeFile(join(target, 'version.txt'), SHA256);
} finally {
  await rm(temp, { recursive: true, force: true });
}
console.log(`Готово: wireproxy ${VERSION}`);
