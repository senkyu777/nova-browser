import { hasPicture, type Background } from '../../shared/background';
import { Backdrop, middle } from '../shared/backdrop';
import { $, mountIcons } from '../shared/dom';
import { call, onChange, watchPrefs } from '../shared/page';
import { Customize } from './customize';
import { startLogo } from './logo';
import { Music } from './music';
import { Sites } from './sites';
import { Sky } from './sky';
import { Suggest } from '../shared/suggest';
import { TITLE, type HomeTitle } from '../../shared/title';
import { applyTitle } from '../shared/title';

mountIcons();

const query = $<HTMLInputElement>('#query');
const backdrop = new Backdrop();
const sky = new Sky();
const suggest = new Suggest(query, undefined, true);
let shown: Background | null = null;
let measuring = 0;
let starry = false;
let covered = false;

function show(b: Background): void {
  shown = b;
  backdrop.show(b);
  starry = b.kind === 'sky' || (hasPicture(b) && b.stars);
  sky.setVisible(starry && !covered);
  clearTimeout(measuring);
  measuring = window.setTimeout(() => void legible(b), 120);
}

/**
 * Слово «Nova» стоит прямо на картинке. Выбираем для него белый или тёмный цвет,
 * а если картинка пёстрая, подкладываем мягкую тень ровно такой силы, чтобы оно читалось.
 */
async function legible(b: Background): Promise<void> {
  const { style } = document.documentElement;
  const level = hasPicture(b) ? await middle(b) : null;
  if (shown !== b) return;
  if (!level) {
    for (const name of ['--title', '--veil']) style.removeProperty(name);
    return;
  }
  const light = 1.05 / (level.high + 0.05) >= (level.low + 0.05) / 0.056;
  const [high, low] = [level.high, level.low].map((v) => v ** (1 / 2.2)) as [number, number];
  // Для контраста 4,5 фон под белым словом не светлее 0,46, под тёмным не темнее 0,49.
  const need = light ? 1 - 0.46 / Math.max(high, 0.46) : 1 - (1 - 0.49) / Math.max(1 - low, 0.51);
  const cover = Math.min(0.9, need + 0.12).toFixed(2);
  style.setProperty('--title', light ? '#ffffff' : '#0a0d14');
  style.setProperty('--veil', light ? `rgba(0, 0, 0, ${cover})` : `rgba(255, 255, 255, ${cover})`);
}

let title: HomeTitle = TITLE;
function showTitle(t: HomeTitle): void {
  title = t;
  applyTitle([$('h1')], t);
  music.arrange();
}

const customize = new Customize(show, showTitle);
const sites = new Sites();
const music = new Music();
music.covered = (on) => {
  if (on === covered) return;
  covered = on;
  sky.setVisible(starry && !on);
};
startLogo();
let song = true;
let tiles = false;

/**
 * Заголовок, поиск и кнопка появляются по очереди. Под заставкой они ждут, пока она не начнёт таять,
 * а заголовок уже стоит на месте: в него перетекает её слово.
 */
const { classList: stage } = document.documentElement;
let revealed = false;
const reveal = (): void => {
  revealed = true;
  stage.remove('wait');
  music.setup(song, true);
};
onChange((topic) => {
  if (topic === 'reveal') reveal();
  if (topic === 'sites') void sites.load(tiles);
  if (topic === 'music') void music.load();
});

watchPrefs((prefs) => {
  if (prefs.splash && !revealed) {
    stage.add('after-splash', 'wait');
    setTimeout(reveal, 3000);
  }
  tiles = prefs.tiles;
  song = prefs.homeMusic;
  music.setup(song, revealed || !prefs.splash);
  void sites.load(tiles);
  sky.setEnabled(prefs.animations);
  query.placeholder = `Искать в ${prefs.engine} или ввести адрес`;
  show(prefs.background);
  showTitle(prefs.title);
  customize.update(prefs.background, prefs.title);
});
addEventListener('resize', () => {
  if (shown) show(shown);
  showTitle(title);
});

$('#search').addEventListener('submit', (e) => {
  e.preventDefault();
  const value = suggest.picked ?? query.value;
  if (value.trim()) void call('navigate', value);
});
addEventListener('focus', () => {
  if (!document.activeElement?.closest('#customize-panel')) query.focus();
});
// В новой вкладке курсор стоит в адресной строке: два подсвеченных поля сразу сбивали бы с толку.
addEventListener('blur', () => query.blur());
if (document.hasFocus() && location.hash !== '#customize') query.focus();
