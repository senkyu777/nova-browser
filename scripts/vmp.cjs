// Рабочая подпись VMP от castLabs. Без неё серверы Spotify и видеосервисов
// отказывают: сборка castLabs из коробки подписана только для разработки.
// Подписывать нужно последним шагом: переименование, значок и fuses меняют файл.
//
// Один раз: python -m pip install castlabs-evs
//           python -m castlabs_evs.account signup
const { spawnSync } = require('node:child_process');
const { rmSync } = require('node:fs');
const { join } = require('node:path');

const run = (python, ...args) => spawnSync(python, args, { encoding: 'utf8', env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });

function sign(dir) {
  const python = ['python', 'python3', 'py'].find((p) => run(p, '-c', 'import castlabs_evs').status === 0);
  let problem = 'не найден Python с пакетом castlabs-evs';
  if (python) {
    const { status, stdout, stderr } = run(python, '-m', 'castlabs_evs.vmp', '--no-ask', 'sign-pkg', dir);
    if (status === 0) {
      console.log(`  • подпись VMP поставлена  ${stdout.trim().split('\n').at(-1).trim()}`);
      return;
    }
    problem = (stderr || stdout).trim().split('\n').slice(-2).join(' ');
  }
  if (process.env.NOVA_VMP === 'required') throw new Error(`Подпись VMP: ${problem}`);
  console.warn(`  • БЕЗ ПОДПИСИ VMP: ${problem}. В этой сборке Spotify не заиграет, см. README, «Spotify и защищённое видео».`);
}

exports.default = async ({ appOutDir }) => {
  // Страница-заглушка Electron, в готовой программе не нужна.
  rmSync(join(appOutDir, 'resources', 'default_app.asar'), { force: true });
  sign(appOutDir);
};

// npm run vmp: подписать Electron для запуска из исходников.
if (require.main === module) sign(join(__dirname, '..', 'node_modules', 'electron', 'dist'));
