// Установщик. С адресом обновлений в nova.config.json рядом появится latest.yml:
// его вместе с установщиком и .blockmap нужно приложить к выпуску на GitHub.
// npm run release делает это сам, ему нужна переменная GH_TOKEN.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { owner, repo, url } = JSON.parse(readFileSync(join(root, 'nova.config.json'), 'utf8')).updates;
const publish = process.argv.includes('--publish');
if (publish && !(owner && repo)) throw new Error('Заполните updates.owner и updates.repo в nova.config.json');

const feed = url
  ? ['-c.publish.provider=generic', `-c.publish.url=${url}`]
  : owner && repo
    ? ['-c.publish.provider=github', `-c.publish.owner=${owner}`, `-c.publish.repo=${repo}`]
    : [];
if (!feed.length) console.log('Адрес обновлений не задан: эта сборка не будет обновляться сама.');
// npm ci ставит только пакет Electron, сама программа скачивается отдельно. Если она уже есть, это ничего не делает.
const electron = spawnSync(process.execPath, [join(root, 'node_modules/electron/install.js')], { stdio: 'inherit' });
if (electron.status !== 0) process.exit(1);
const cli = join(root, 'node_modules/electron-builder/cli.js');
const args = [cli, '--win', 'nsis', '--publish', publish ? 'always' : 'never', ...feed];
process.exit(spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' }).status ?? 1);
