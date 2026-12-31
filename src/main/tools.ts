import { ClipboardItem, app, clipboard, nativeImage, type WebContents } from 'electron';
import { writeFile } from 'node:fs/promises';
import { errorTarget, hostOf, isReaderPage, readerPageUrl } from './address';
import type { Browser } from './browser';
import { displayUrl } from './commands';
import { PROBE_WORLD, isMusicSite, type Tab } from './tabs';

/** Больше этого по одной стороне видеокарта картинку не рисует: длинная страница снимается полосами. */
const MAX_SIDE = 16_384;
const STRIP = 8192;
/** Предел готового снимка в точках, это около 250 МБ памяти. */
const MAX_PIXELS = 64_000_000;
const MAX_HTML = 12 * 1024 * 1024;
const ARTICLES = 20;

// ---------- Снимок страницы ----------

async function debugging<T>(wc: WebContents, run: (cdp: Electron.Debugger) => Promise<T>): Promise<T> {
  const { debugger: cdp } = wc;
  const own = !cdp.isAttached();
  if (own) cdp.attach('1.3');
  try {
    return await run(cdp);
  } finally {
    if (own && cdp.isAttached()) cdp.detach();
  }
}

/** Когда окно Nova закрыто другими, обычный снимок не получается: тогда кадр рисует отладчик. */
async function visiblePart(wc: WebContents): Promise<Buffer> {
  const image = await wc.capturePage().catch(() => null);
  if (image && !image.isEmpty()) return image.toPNG();
  return debugging(wc, async (cdp) => {
    const { data } = (await cdp.sendCommand('Page.captureScreenshot', { format: 'png' })) as { data: string };
    return Buffer.from(data, 'base64');
  });
}

function wholePage(wc: WebContents): Promise<{ png: Buffer; cut: boolean }> {
  return debugging(wc, async (cdp) => {
    const { cssContentSize: size } = (await cdp.sendCommand('Page.getLayoutMetrics')) as {
      cssContentSize: { width: number; height: number };
    };
    const ratio = Number(await wc.executeJavaScriptInIsolatedWorld(PROBE_WORLD, [{ code: 'devicePixelRatio' }])) || 1;
    const limit = Math.floor(MAX_SIDE / ratio);
    const width = Math.min(size.width, limit);
    const shoot = async (y: number, height: number): Promise<Buffer> => {
      const { data } = (await cdp.sendCommand('Page.captureScreenshot', {
        format: 'png',
        captureBeyondViewport: true,
        clip: { x: 0, y, width, height, scale: 1 },
      })) as { data: string };
      return Buffer.from(data, 'base64');
    };
    if (size.height <= limit) return { png: await shoot(0, size.height), cut: false };

    const most = Math.floor(MAX_PIXELS / (width * ratio * ratio));
    const height = Math.min(size.height, most);
    const step = Math.floor(STRIP / ratio);
    const strips: Buffer[] = [];
    let [wide, tall] = [0, 0];
    for (let y = 0; y < height; y += step) {
      const strip = nativeImage.createFromBuffer(await shoot(y, Math.min(step, height - y)));
      const { width: w, height: h } = strip.getSize();
      wide ||= w;
      if (w !== wide || !h) throw new Error('Полосы снимка разной ширины');
      strips.push(strip.toBitmap());
      tall += h;
    }
    const png = nativeImage.createFromBitmap(Buffer.concat(strips), { width: wide, height: tall }).toPNG();
    return { png, cut: size.height > most };
  });
}

export async function screenshot(b: Browser, tab: Tab, full: boolean): Promise<void> {
  let shot: { png: Buffer; cut: boolean };
  try {
    shot = full ? await wholePage(tab.wc) : { png: await visiblePart(tab.wc), cut: false };
    if (!shot.png.length) throw new Error('Пустой снимок');
  } catch (e) {
    console.error('Снимок страницы:', e);
    return b.say('Не удалось сделать снимок этой страницы. Попробуйте ещё раз');
  }
  try {
    const { png, cut } = shot;
    const url = displayUrl(tab.wc.getURL());
    const now = new Date();
    const two = (n: number): string => String(n).padStart(2, '0');
    const stamp =
      `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())} ` +
      `${two(now.getHours())}-${two(now.getMinutes())}-${two(now.getSeconds())}`;
    const host = (/^https?:/.test(url) && hostOf(url).replace(/[^\p{L}\d.-]/gu, '')) || 'Nova';
    const path = b.downloads.freePath(`Снимок ${host} ${stamp}.png`);
    await writeFile(path, png);
    b.downloads.add(path, url, png.length);
    await clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) })]).catch(() => {});
    b.say(cut ? 'Снимок сохранён и скопирован. Страница очень длинная, вошло только начало' : 'Снимок сохранён в «Загрузки» и скопирован', path);
  } catch (e) {
    console.error('Запись снимка:', e);
    b.say(`Не удалось сохранить снимок. Проверьте, есть ли место в папке ${app.getPath('downloads')}`);
  }
}

// ---------- Картинка в картинке ----------

const PIP = `(async () => {
  if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return 'off'; }
  const area = (v) => v.clientWidth * v.clientHeight;
  const video = [...document.querySelectorAll('video')]
    .filter((v) => v.readyState > 0 && v.videoWidth)
    .sort((a, b) => a.paused - b.paused || area(b) - area(a))[0];
  if (!video) return '';
  if (video.disablePictureInPicture) return 'forbidden';
  await video.requestPictureInPicture();
  return 'on';
})().catch(() => 'error')`;

const PIP_ANSWERS: Record<string, string> = {
  forbidden: 'Этот сайт запрещает показывать своё видео в отдельном окне',
  error: 'Не удалось вынести видео в отдельное окно',
};

export async function pictureInPicture(b: Browser, tab: Tab): Promise<void> {
  let result = '';
  // Видео часто лежит во вложенном фрейме другого сайта.
  for (const frame of tab.wc.mainFrame.framesInSubtree) {
    if (!/^https?:/.test(frame.url)) continue;
    result = String((await frame.executeJavaScript(PIP, true).catch(() => '')) ?? '');
    if (result) break;
  }
  if (result !== 'on' && result !== 'off') b.say(PIP_ANSWERS[result] ?? 'На странице нет загруженного видео');
}

// ---------- Режим чтения ----------

/** Открывает статью в nova://reader или возвращает исходную страницу. */
export async function toggleReader(b: Browser, tab: Tab): Promise<void> {
  const url = tab.wc.getURL();
  if (isReaderPage(url)) {
    const target = errorTarget(url);
    const nav = tab.wc.navigationHistory;
    if (nav.getEntryAtIndex(nav.getActiveIndex() - 1)?.url === target) nav.goBack();
    else b.tabs.load(tab, target);
    return;
  }
  if (!/^https?:/.test(url)) return b.say('Режим чтения работает на страницах сайтов');
  if (isMusicSite(url)) return b.say('Здесь нет статьи для чтения');
  const html: unknown = await tab.wc
    .executeJavaScriptInIsolatedWorld(PROBE_WORLD, [{ code: 'document.documentElement.outerHTML' }])
    .catch(() => null);
  if (typeof html !== 'string' || html.length > MAX_HTML) return b.say('Не удалось прочитать эту страницу');
  // Пока страница читалась, вкладка могла уйти на другой адрес.
  if (tab.wc.isDestroyed() || tab.wc.getURL() !== url) return;
  b.articles.delete(url);
  // Страница чтения живёт в обычной сессии: картинки пошли бы мимо прокси и выдали бы настоящий адрес.
  b.articles.set(url, tab.exit ? html.replace(/<(img|picture|source)\b[^>]*>/gi, '') : html);
  if (tab.exit) b.say('Режим чтения без картинок: они загрузились бы в обход прокси');
  if (b.articles.size > ARTICLES) b.articles.delete(b.articles.keys().next().value!);
  b.tabs.load(tab, readerPageUrl(url));
}
