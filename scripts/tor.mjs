// Скачивает официальный Tor Expert Bundle в vendor/tor: npm run tor
//
// Контрольная сумма взята у файла, подпись которого проверена ключом Tor Browser
// Developers EF6E286DDA85EA2A4BA7DE684E2C6E8793298290. Для новой версии: скачайте
// архив и файл .asc, выполните gpg --verify и только потом меняйте строки ниже.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = '16.0.4';
const TOR = '0.4.9.18';
const SHA256 = 'a604c095282582fb7a466a47c945715f0ea148cbe8bbfe71a070970c702dbbd9';
const URL = `https://dist.torproject.org/torbrowser/${VERSION}/tor-expert-bundle-windows-x86_64-${VERSION}.tar.gz`;

/** Состав комплекта. Меняется вместе со списком файлов ниже, чтобы старый комплект обновился. */
const KIT = `${SHA256} geoip2`;

const target = join(dirname(fileURLToPath(import.meta.url)), '../vendor/tor');
if ((await readFile(join(target, 'version.txt'), 'utf8').catch(() => '')) === KIT) process.exit(0);

console.log(`Скачиваю ${URL}`);
const answer = await fetch(URL);
if (!answer.ok) throw new Error(`Не скачалось: ${answer.status}`);
const body = Buffer.from(await answer.arrayBuffer());
if (createHash('sha256').update(body).digest('hex') !== SHA256) throw new Error('Контрольная сумма не совпала, файл использовать нельзя');

const temp = await mkdtemp(join(tmpdir(), 'nova-tor-'));
try {
  await writeFile(join(temp, 'tor.tar.gz'), body);
  // tar есть в Windows 10 и новее.
  execFileSync(join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'), ['-xzf', 'tor.tar.gz'], { cwd: temp });
  await rm(target, { recursive: true, force: true });
  await mkdir(join(target, 'licenses'), { recursive: true });
  const take = (from, to = from.split('/').at(-1)) => cp(join(temp, from), join(target, to));
  await take('tor/tor.exe');
  await take('tor/pluggable_transports/lyrebird.exe');
  await take('tor/pluggable_transports/pt_config.json');
  // По этим таблицам Tor узнаёт страну узла: без них страну выхода не выбрать.
  await take('data/geoip');
  await take('data/geoip6');
  for (const name of ['tor', 'lyrebird', 'libevent', 'openssl', 'zlib']) await take(`docs/${name}.txt`, `licenses/${name}.txt`);
  await writeFile(
    join(target, 'licenses', 'README.txt'),
    [
      `Nova запускает отдельную программу Tor ${TOR} из официального Tor Expert Bundle ${VERSION}. Файлы не изменены.`,
      'Tor распространяется по лицензии BSD (tor.txt), эта сборка целиком подпадает под GNU GPL версии 3: https://www.gnu.org/licenses/gpl-3.0.html',
      `Исходный код Tor: https://dist.torproject.org/tor-${TOR}.tar.gz`,
      'Исходный код lyrebird: https://gitlab.torproject.org/tpo/anti-censorship/pluggable-transports/lyrebird',
      'Таблицы стран geoip и geoip6 из того же комплекта: данные IPFire Location Database, лицензия CC BY-SA 4.0, https://www.ipfire.org/location',
      `Архив: ${URL}`,
      `SHA-256: ${SHA256}`,
      'Nova не связана с Tor Project. Tor является товарным знаком The Tor Project, Inc.',
    ].join('\r\n'),
  );
  await writeFile(join(target, 'version.txt'), KIT);
} finally {
  await rm(temp, { recursive: true, force: true });
}
console.log(`Готово: Tor ${TOR}`);
