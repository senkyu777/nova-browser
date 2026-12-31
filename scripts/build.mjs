// Сборка: esbuild собирает main, preload и страницы интерфейса в папку dist.
import { build } from 'esbuild';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'src');
const dist = join(root, 'dist');

// Блокировщик ищет свой preload в node_modules. В Nova вместо него preload/guard.ts.
const adblockPreloadPath = {
  name: 'adblock-preload-path',
  setup(b) {
    b.onLoad({ filter: /adblocker-electron[\\/]dist[\\/].*preload_path\.js$/ }, () => ({
      contents: "export const PRELOAD_PATH = '';\n",
      loader: 'js',
    }));
  },
};

// Обе библиотеки ищут свои preload в node_modules, а мы кладём их рядом с остальными.
const extensionsPreloadPath = {
  name: 'extensions-preload-path',
  setup(b) {
    b.onLoad({ filter: /electron-chrome-extensions[\\/]dist[\\/]esm[\\/]index\.mjs$/ }, async ({ path }) => {
      const source = await readFile(path, 'utf8');
      const contents = source.replace(
        /function resolvePreloadPath\(modulePath\) \{[\s\S]*?\n\}\n/,
        "function resolvePreloadPath() {\n  return path3.join(__dirname, '..', 'preload', 'extensions.js');\n}\n",
      );
      // Рамки получают этот код из preload/site.js, отдельный файл нужен только фоновым скриптам расширений.
      const single = contents.replace(/session2\.registerPreloadScript\(\{\s*id: "crx-mv2-preload",[\s\S]*?\}\);/, '');
      if (contents === source || single === contents) throw new Error('electron-chrome-extensions изменился, проверьте scripts/build.mjs');
      return { contents: single, loader: 'js' };
    });
  },
};

const common = { bundle: true, logLevel: 'warning', legalComments: 'none', absWorkingDir: root, metafile: true };
const results = [];

// Адрес проекта Supabase и репозитория с обновлениями. Секретные ключи сюда класть нельзя.
const config = JSON.parse(await readFile(join(root, 'nova.config.json'), 'utf8'));
if (config.supabase.key.startsWith('sb_secret_')) throw new Error('В nova.config.json секретный ключ Supabase. Нужен publishable');

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

results.push(await build({
  ...common,
  // filters: отдельный процесс, который разбирает списки блокировщика.
  entryPoints: { main: join(src, 'main/main.ts'), filters: join(src, 'main/security/filters.ts'), 'translate-worker': join(src, 'main/translate/worker.ts') },
  outdir: join(dist, 'main'),
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
  define: { NOVA_CONFIG: JSON.stringify(config) },
  plugins: [adblockPreloadPath, extensionsPreloadPath],
}));

results.push(await build({
  ...common,
  entryPoints: {
    chrome: join(src, 'preload/chrome.ts'),
    site: join(src, 'preload/site.ts'),
    guard: join(src, 'preload/guard.ts'),
    fingerprint: join(src, 'preload/fingerprint.ts'),
  },
  outdir: join(dist, 'preload'),
  platform: 'node',
  format: 'cjs',
  target: 'chrome140',
  external: ['electron'],
}));

const modules = join(root, 'node_modules');
/** Код, который нужен только на некоторых адресах. На остальных Chromium до него не доходит. */
const onlyAt = async (condition, code) => {
  const site = join(dist, 'preload/site.js');
  await writeFile(site, `${await readFile(site, 'utf8')}\nif (${condition}) (() => {\n${code}\n})();\n`);
};
// Переводчик: код для страницы и движок Mozilla, который запускается отдельным процессом.
results.push(await build({ ...common, entryPoints: { 'translate-page': join(src, 'main/translate/page.ts') }, outdir: join(dist, 'main'), platform: 'browser', format: 'iife', target: 'chrome140' }));
for (const file of ['translator-worker.js', 'bergamot-translator-worker.js', 'bergamot-translator-worker.wasm']) {
  await cp(join(modules, '@browsermt/bergamot-translator/worker', file), join(dist, 'main/bergamot', file));
}
{
  const source = await readFile(join(modules, 'electron-chrome-extensions/dist/chrome-extension-api.preload.js'), 'utf8');
  const extras = await readFile(join(src, 'preload/extension-extras.js'), 'utf8');
  const swap = (text, from, to) => {
    if (text.split(from).length !== 2) throw new Error('electron-chrome-extensions изменился, проверьте scripts/build.mjs');
    return text.replace(from, () => to);
  };
  let fixed = swap(source, 'Object.keys(apiDefinitions).forEach((key) => {', 'const natives = {};\n      Object.keys(apiDefinitions).forEach((key) => {');
  fixed = swap(fixed, 'const baseApi = chrome[apiName];', 'const baseApi = (natives[apiName] = chrome[apiName]);');
  // Событие библиотеки ни разу не срабатывает, а родное работает.
  fixed = swap(fixed, 'onHeadersReceived: new ExtensionEvent("webRequest.onHeadersReceived")', '');
  fixed = swap(fixed, 'delete globalThis.electron;', `${extras}\n      delete globalThis.electron;`);
  // В Chrome объект не заморожен, и часть расширений дописывает в него своё.
  fixed = swap(fixed, 'Object.freeze(chrome);', '');
  await writeFile(join(dist, 'preload/extensions.js'), fixed);
  await onlyAt("location.protocol === 'chrome-extension:'", fixed);
}
{
  // Точное сравнение вместо начала адреса: иначе подходит и сайт с похожим именем.
  const source = await readFile(join(modules, 'electron-chrome-web-store/dist/chrome-web-store.preload.js'), 'utf8');
  const fixed = source
    .replace('location.href.startsWith("https://chromewebstore.google.com")', 'location.origin === "https://chromewebstore.google.com"')
    .replace('var DEBUG = true;', 'var DEBUG = false;')
    // Иначе кнопка скачивания Chrome на странице магазина называется «Установить Nova».
    .replace('function updateBranding(appName) {', 'function updateBranding() { return;')
    // Пакет выдаёт браузер за Chrome на Mac. Магазин работает и с настоящим User-Agent.
    .replace('function overrideUserAgent() {', 'function overrideUserAgent() { return;');
  if (!fixed.includes('location.origin === "https://chromewebstore') || !fixed.includes('function updateBranding() { return;') || !fixed.includes('function overrideUserAgent() { return;')) throw new Error('electron-chrome-web-store изменился, проверьте scripts/build.mjs');
  await onlyAt("location.origin === 'https://chromewebstore.google.com'", fixed);
}

const renderer = join(src, 'renderer');
const pages = (await readdir(renderer, { withFileTypes: true }))
  .filter((d) => d.isDirectory() && d.name !== 'shared')
  .map((d) => d.name);

results.push(await build({
  ...common,
  entryPoints: {
    ...Object.fromEntries(pages.map((p) => [`${p}/app`, join(renderer, p, 'app.ts')])),
    'chrome/divider': join(renderer, 'chrome/divider.ts'),
  },
  outdir: join(dist, 'renderer'),
  platform: 'browser',
  format: 'iife',
  target: 'chrome140',
  loader: { '.sql': 'text' },
}));

for (const dir of [...pages, 'shared']) {
  await cp(join(renderer, dir), join(dist, 'renderer', dir), {
    recursive: true,
    filter: (f) => !f.endsWith('.ts'),
  });
}

// Лицензии всех библиотек, которые действительно попали в сборку.
{
  const used = new Set(['electron-chrome-web-store', 'electron-chrome-extensions', '@ghostery/adblocker-content', 'tldts-core', '@browsermt/bergamot-translator']);
  for (const { metafile } of results) {
    for (const input of Object.keys(metafile.inputs)) {
      const name = /.*node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(input)?.[1];
      if (name) used.add(name);
    }
  }
  const parts = ['Nova использует свободные библиотеки. Лицензии Electron и Chromium лежат рядом, в LICENSE.electron.txt и LICENSES.chromium.html.'];
  for (const name of [...used].sort()) {
    const dir = join(modules, name);
    const { version, license, repository } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    const file = (await readdir(dir)).find((f) => /^(licen[cs]e|copying)/i.test(f));
    const link = typeof repository === 'string' ? repository : (repository?.url ?? '');
    parts.push(`${name} ${version}\n${license}\n${link}\n\n${file ? (await readFile(join(dir, file), 'utf8')).trim() : 'Отдельного файла с текстом лицензии в пакете нет.'}`);
  }
  await writeFile(join(dist, 'THIRD_PARTY_LICENSES.txt'), parts.join(`\n\n${'='.repeat(72)}\n\n`));
}

console.log(`Готово: dist (${pages.length} страниц интерфейса)`);
