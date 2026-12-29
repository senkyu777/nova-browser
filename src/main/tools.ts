import { ClipboardItem, app, clipboard, type WebContents } from 'electron';
import { writeFile } from 'node:fs/promises';
import { errorTarget, hostOf, isReaderPage, readerPageUrl } from './address';
import type { Browser } from './browser';
import { displayUrl } from './commands';
import { PROBE_WORLD, type Tab } from './tabs';

/** Больше этого по одной стороне видеокарта картинку не рисует. */
const MAX_SIDE = 16_384;
const MAX_HTML = 12 * 1024 * 1024;
const ARTICLES = 20;

// ---------- Снимок страницы ----------

async function wholePage(wc: WebContents): Promise<{ png: Buffer; cut: boolean }> {
  const { debugger: cdp } = wc;
  const own = !cdp.isAttached();
  if (own) cdp.attach('1.3');
  try {
    const { cssContentSize: size } = (await cdp.sendCommand('Page.getLayoutMetrics')) as {
      cssContentSize: { width: number; height: number };
    };
    const ratio = Number(await wc.executeJavaScriptInIsolatedWorld(PROBE_WORLD, [{ code: 'devicePixelRatio' }])) || 1;
    const limit = Math.floor(MAX_SIDE / ratio);
    const { data } = (await cdp.sendCommand('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width: Math.min(size.width, limit), height: Math.min(size.height, limit), scale: 1 },
    })) as { data: string };
    return { png: Buffer.from(data, 'base64'), cut: size.height > limit };
  } finally {
    if (own && cdp.isAttached()) cdp.detach();
  }
}

export async function screenshot(b: Browser, tab: Tab, full: boolean): Promise<void> {
  try {
    const { png, cut } = full ? await wholePage(tab.wc) : { png: (await tab.wc.capturePage()).toPNG(), cut: false };
    if (!png.length) throw new Error('Пустой снимок');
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
    console.error('Снимок страницы:', e);
    b.say(`Не удалось сделать снимок. Проверьте, есть ли место в папке ${app.getPath('downloads')}`);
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
  if (result === 'on') tab.busy = true;
  else if (result === 'off') tab.busy = false;
  else b.say(PIP_ANSWERS[result] ?? 'На странице нет загруженного видео');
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
  const html: unknown = await tab.wc
    .executeJavaScriptInIsolatedWorld(PROBE_WORLD, [{ code: 'document.documentElement.outerHTML' }])
    .catch(() => null);
  if (typeof html !== 'string' || html.length > MAX_HTML) return b.say('Не удалось прочитать эту страницу');
  // Пока страница читалась, вкладка могла уйти на другой адрес.
  if (tab.wc.isDestroyed() || tab.wc.getURL() !== url) return;
  b.articles.delete(url);
  // Страница чтения живёт в обычной сессии: картинки пошли бы мимо прокси и выдали бы настоящий адрес.
  b.articles.set(url, tab.proxied ? html.replace(/<(img|picture|source)\b[^>]*>/gi, '') : html);
  if (tab.proxied) b.say('Режим чтения без картинок: они загрузились бы в обход прокси');
  if (b.articles.size > ARTICLES) b.articles.delete(b.articles.keys().next().value!);
  b.tabs.load(tab, readerPageUrl(url));
}
