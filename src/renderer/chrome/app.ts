import type { UiState, UpdateView } from '../../shared/types';
import { $, h, icon, mountIcons } from '../shared/dom';
import { EXIT_LABELS, countryName } from '../../shared/labels';
import { LANGUAGES } from '../../shared/language';
import { setLook } from '../shared/look';
import { pauseWhenHidden, still } from '../shared/motion';
import { drawAccount, openAccount } from './account';
import { AddressBar } from './address';
import { call, command, listen } from './api';
import { openTab, updateSound } from './sound';
import { Palette, type PaletteMode } from './palette';
import { Popovers, renderActions, renderAsk, renderExtensions, renderGroup, renderKeys, renderMenu, renderPrompt, renderProxy, renderSite, renderSiteLogin } from './popovers';
import { DownloadPanel } from './downloads';
import { EqPanel } from './eq';
import { EqEngine } from './eq-engine';
import { LaunchCheck } from './launch-check';
import { playSplash, prepareSplash, skipSplash } from './splash';
import type { HomeTitle } from '../../shared/title';
import { applyTitle } from '../shared/title';
import { TabStrip } from './tabstrip';
import { Visualizer } from './visualizer';

mountIcons();
pauseWhenHidden();

const pops = new Popovers();
const strip = new TabStrip();
const visualizer = new Visualizer(strip);
const address = new AddressBar(pops);
const files = new DownloadPanel(pops);
const engine = new EqEngine();
const equalizer = new EqPanel(engine, pops, () => state);
const palette = new Palette(pops, () => state);
const tabWindow = (id: number): void => void openTab(() => state, id, strip.tab(id), pops);
strip.onMenu = tabWindow;
const shield = $('#shield');
const proxy = $('#proxy');
const vpn = $('#vpn');
const proxyName = proxy.appendChild(h('span', { class: 'exit' }));
const keys = $('#keys');
const reload = $('#reload');
const bar = $('#bar');
let state: UiState | null = null;
let shownPrompt = 0;
let shownLogin = 0;
let shownAsk = '';
let barKind = '';

// ---------- Кнопки ----------

for (const [id, name] of [
  ['new-tab', 'new-tab'],
  ['back', 'back'],
  ['forward', 'forward'],
  ['home', 'home'],
  ['star', 'bookmark'],
  ['zoom', 'zoom-reset'],
  ['side-button', 'side'],
  ['reader', 'reader'],
  ['translate', 'translate'],
  ['focus-exit', 'focus-mode'],
  ['focus-title', 'palette'],
] as const) {
  $(`#${id}`).addEventListener('click', () => command(name));
}
const editGroup = (id: number): void => {
  const group = state?.groups.find((g) => g.id === id);
  if (group) renderGroup(group, strip.chip(id), pops);
};
strip.onEditGroup = editGroup;
reload.addEventListener('click', () => command(state?.loading ? 'stop' : 'reload'));
$('#account').addEventListener('click', () => {
  if (!state) return;
  if (pops.current === 'account-pop') pops.close();
  else openAccount(state, pops);
});
$('#menu-button').addEventListener('click', () => {
  if (!state) return;
  renderMenu(state, pops);
  pops.open('menu');
  $('#menu').querySelector<HTMLElement>('button')?.focus({ preventScroll: true });
});
shield.addEventListener('click', () => {
  if (!state) return;
  pops.open('site');
  renderSite(state, shield, pops);
});
proxy.addEventListener('click', () => {
  if (!state) return;
  pops.open('proxy-pop');
  renderProxy(state, proxy, pops);
  void call('proxyLook');
});
vpn.addEventListener('click', () => {
  if (!state) return;
  if (!state.proxy.vpn.list.length) command('proxy-settings');
  else void call('proxyTab', state.proxy.vpn.on ? 'off' : 'vpn');
});
const puzzle = $('#puzzle');
puzzle.addEventListener('click', () => {
  if (!state) return;
  pops.open('ext-pop');
  renderExtensions(state, puzzle, pops);
});
keys.addEventListener('click', () => {
  if (!state) return;
  pops.open('keys-pop');
  renderKeys(state, keys, pops);
});
$('#menu').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const rows = [...$('#menu').querySelectorAll<HTMLButtonElement>('button.row:not(:disabled)')];
  const i = rows.indexOf(document.activeElement as HTMLButtonElement);
  rows[(i + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus();
});

pops.onClose = (name) => {
  // Закрытый без ответа запрос означает отказ.
  if (name === 'prompt' && state?.prompt) void call('answer', state.prompt.id, false, false);
  if (name === 'ask-pop' && state?.ask) void call('ask', state.ask.id, false);
  if (name === 'login-pop' && state?.siteLogin) void call('siteLogin', state.siteLogin.id);
};

// ---------- Полоса: поиск по странице и всплывающие окна ----------

function renderBar(s: UiState): void {
  const kind = s.find
    ? 'find'
    : s.login
      ? `login:${s.activeId}:${s.login.host}:${s.login.username}`
      : s.popup
        ? `popup:${s.popup.url}`
        : s.notice
          ? `notice:${s.notice.text}`
          : s.detour
            ? `detour:${s.activeId}:${s.detour.site}:${s.detour.exit}`
            : s.vpnOffer
              ? `vpn:${s.activeId}`
              : '';
  if (kind !== barKind) {
    barKind = kind;
    bar.hidden = !kind;
    if (s.find) bar.replaceChildren(...findBar());
    else if (s.login) {
      const { host, username, update } = s.login;
      const act = (a: string) => () => void call('login', a);
      const who = username ? `${username} на ${host}` : host;
      bar.replaceChildren(
        icon('key'),
        h('span', { class: 'text' }, update ? `Обновить пароль для ${who}?` : `Сохранить пароль для ${who}?`),
        ...(update ? [] : [h('button', { class: 'btn quiet', onclick: act('never') }, 'Никогда для этого сайта')]),
        h('button', { class: 'btn primary', onclick: act('save') }, update ? 'Обновить' : 'Сохранить'),
        h('button', { class: 'ib', 'aria-label': 'Не сейчас', title: 'Не сейчас', onclick: act('hide') }, icon('close')),
      );
    }
    else if (s.popup) {
      const act = (a: string) => () => void call('popup', a);
      bar.replaceChildren(
        icon('window'),
        h('span', { class: 'text' }, `Заблокировано всплывающее окно с ${s.popup.site}`),
        h('button', { class: 'btn quiet', onclick: act('always') }, 'Всегда разрешать'),
        h('button', { class: 'btn', onclick: act('open') }, 'Открыть'),
        h('button', { class: 'ib', 'aria-label': 'Скрыть', onclick: act('hide') }, icon('close')),
      );
    } else if (s.notice) {
      bar.replaceChildren(
        h('span', { class: 'text', role: 'status' }, s.notice.text),
        ...(s.notice.folder ? [h('button', { class: 'btn', onclick: () => void call('notice', 'folder') }, 'Показать в папке')] : []),
        h('button', { class: 'ib', 'aria-label': 'Скрыть', onclick: () => void call('notice', 'hide') }, icon('close')),
      );
    } else if (s.detour) {
      const by = EXIT_LABELS[s.detour.exit].by;
      const act = (direct: boolean) => () => void call('detour', direct);
      bar.replaceChildren(
        icon('route'),
        h('span', { class: 'text' }, `${s.detour.site} в списке «Всегда напрямую», а эта вкладка идёт через ${by}. Каталог и цены могут быть другими.`),
        h('button', { class: 'btn quiet', onclick: act(false) }, `Оставить ${EXIT_LABELS[s.detour.exit].short}`),
        h('button', { class: 'btn primary', onclick: act(true) }, 'Открыть напрямую'),
      );
    } else if (s.vpnOffer) {
      const act = (yes: boolean) => () => void call('vpnOffer', yes);
      bar.replaceChildren(
        icon('route'),
        h('span', { class: 'text' }, 'Видео через Tor грузится медленно. Перевести эту вкладку на VPN? Сайт увидит адрес VPN, входить на него придётся заново.'),
        h('button', { class: 'btn quiet', onclick: act(false) }, 'Оставить Tor'),
        h('button', { class: 'btn primary', onclick: act(true) }, 'Включить VPN'),
      );
    }
  }
  if (s.find) {
    const typed = bar.querySelector('input')?.value;
    const count = bar.querySelector('.count');
    if (count) count.textContent = !typed ? '' : s.find.total ? `${s.find.active} из ${s.find.total}` : 'Не найдено';
  }
}

function findBar(): HTMLElement[] {
  const input = h('input', { class: 'field', placeholder: 'Найти на странице', 'aria-label': 'Найти на странице' });
  const find = (forward: boolean, next: boolean): void => void call('find', input.value, forward, next);
  input.addEventListener('input', () => find(true, false));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') find(!e.shiftKey, true);
    if (e.key === 'Escape') void call('closeFind');
  });
  const button = (name: 'up' | 'down' | 'close', label: string, run: () => void): HTMLElement =>
    h('button', { class: 'ib', 'aria-label': label, title: label, onclick: run }, icon(name));
  return [
    input,
    h('span', { class: 'text count', role: 'status' }),
    button('up', 'Предыдущее', () => find(false, true)),
    button('down', 'Следующее', () => find(true, true)),
    button('close', 'Закрыть', () => void call('closeFind')),
  ];
}

// ---------- Состояние ----------

function render(s: UiState): void {
  const previous = state;
  state = s;
  document.documentElement.classList.toggle('no-motion', !s.animations);
  setLook(s.look);
  strip.update(s);
  visualizer.setup(s.visualizer);
  engine.update(s.tabs);
  equalizer.update(s);
  visualizer.share = s.url === '';
  $('#panel').classList.toggle('focus', s.focus);
  $('#focus-bar').hidden = !s.focus;
  $('#focus-title').textContent = s.tabs.find((t) => t.id === s.activeId)?.title ?? '';
  $('#side-button').classList.toggle('on', s.side);
  const reader = $('#reader');
  reader.hidden = !s.readable && !s.reader;
  reader.classList.toggle('on', s.reader);
  const translate = $('#translate');
  translate.hidden = !s.translate;
  if (s.translate) {
    const { from, to, status, percent } = s.translate;
    translate.classList.toggle('on', status === 'on');
    translate.classList.toggle('busy', status === 'loading');
    const text = status === 'on' ? 'Показать оригинал' : status === 'loading' ? `Скачиваю язык: ${percent}%` : `Перевести: ${LANGUAGES[from]} → ${LANGUAGES[to]}`;
    translate.title = text;
    translate.setAttribute('aria-label', text);
    translate.style.setProperty('--part', String(percent / 100));
  }
  address.update(s);

  $<HTMLButtonElement>('#back').disabled = !s.canBack;
  $<HTMLButtonElement>('#forward').disabled = !s.canForward;
  reload.classList.toggle('busy', s.loading);
  const star = $('#star');
  star.hidden = s.kind !== 'web';
  star.classList.toggle('on', s.bookmarked);
  // Звёздочка вспыхивает, когда страницу добавили, а не когда открыли вкладку с закладкой.
  if (s.bookmarked && previous && !previous.bookmarked && previous.url === s.url && !still()) {
    star.querySelector('svg')?.animate([{ transform: 'scale(0.7)' }, { transform: 'scale(1.3)', offset: 0.5 }, { transform: 'none' }], { duration: 250, easing: 'ease-out' });
  }
  star.title = s.bookmarked ? 'Убрать из закладок (Ctrl+D)' : 'Добавить в закладки (Ctrl+D)';
  $('#blocked').textContent = s.kind === 'web' && s.blocked ? String(Math.min(s.blocked, 999)) : '';
  shield.classList.toggle('weak', s.level === 'minimal' || s.siteExceptions.length > 0);
  keys.hidden = !s.logins.length;
  if (pops.current === 'keys-pop' && previous?.activeId !== s.activeId) pops.close();
  const { exit, waiting, place, broken } = s.proxy;
  const where = place ? countryName(place.country) : '';
  proxy.classList.toggle('via', exit !== '' || waiting >= 0);
  proxyName.textContent = waiting >= 0 ? `Tor ${waiting}%` : exit && exit !== 'vpn' ? EXIT_LABELS[exit].short + (place ? ` · ${place.country}` : '') : '';
  const { status: link, problem, on: tunnelled, list: servers } = s.proxy.vpn;
  const down = tunnelled && (link === 'failed' || link === 'lost');
  vpn.textContent = exit === 'vpn' && place ? `VPN · ${place.country}` : 'VPN';
  vpn.classList.toggle('on', tunnelled && !down);
  vpn.classList.toggle('joining', tunnelled && link === 'starting');
  vpn.classList.toggle('down', down);
  vpn.setAttribute('aria-pressed', String(tunnelled));
  vpn.title = !servers.length
    ? 'VPN не настроен. Нажмите, чтобы добавить файл WireGuard'
    : !tunnelled
      ? 'Включить VPN в этой вкладке'
      : down
        ? `${problem} Напрямую эта вкладка не выходит. Нажмите, чтобы выключить VPN`
        : link === 'starting'
          ? 'Подключаю VPN…'
          : `VPN включён в этой вкладке${where && exit === 'vpn' ? `. Сайты видят страну: ${where}, адрес ${place!.ip}` : ''}. Нажмите, чтобы выключить`;
  // Одна потерянная картинка бывает у всех сайтов, десяток говорит о связи.
  proxy.classList.toggle('broken', broken.count >= 5);
  proxy.classList.toggle('idle', s.proxy.mode === 'off');
  proxy.title = waiting >= 0 ? 'Подключаюсь через Tor…' : exit ? `Эта вкладка идёт через ${EXIT_LABELS[exit].by}${where ? `. Сайты видят страну: ${where}` : ''}` : 'Прокси и Tor: эта вкладка работает напрямую';
  const zoom = $('#zoom');
  zoom.hidden = s.zoom === 100;
  zoom.textContent = `${s.zoom}%`;
  const menu = $('#menu-button');
  menu.classList.toggle('news', s.update !== '');
  menu.title = s.update ? `Меню. Есть новая версия Nova: ${s.update}` : 'Меню';
  menu.setAttribute('aria-label', menu.title);
  files.update(s);

  renderBar(s);
  drawAccount(s, pops);
  if (pops.current === 'menu' && (previous?.zoom !== s.zoom || previous.update !== s.update)) renderMenu(s, pops);
  if (pops.current === 'site') {
    if (previous?.activeId !== s.activeId) pops.close();
    else if (JSON.stringify([previous?.siteExceptions, previous?.darken]) !== JSON.stringify([s.siteExceptions, s.darken])) renderSite(s, shield, pops);
  }
  if (pops.current === 'proxy-pop') {
    if (previous?.activeId !== s.activeId) pops.close();
    else if (JSON.stringify(previous?.proxy) !== JSON.stringify(s.proxy)) renderProxy(s, proxy, pops);
  }
  updateSound(s, pops);
  renderActions(s.extensions);
  if (pops.current === 'ext-pop' && JSON.stringify(previous?.extensions) !== JSON.stringify(s.extensions)) renderExtensions(s, puzzle, pops);
  if (s.ask) {
    if (s.ask.id !== shownAsk) {
      shownAsk = s.ask.id;
      renderAsk(s.ask);
      pops.open('ask-pop');
    }
    return;
  }
  if (pops.current === 'ask-pop') pops.close();
  if (s.siteLogin) {
    if (s.siteLogin.id !== shownLogin) {
      shownLogin = s.siteLogin.id;
      pops.open('login-pop');
      renderSiteLogin(s.siteLogin, shield);
    }
    return;
  }
  // Вопрос остаётся за вкладкой: вернётся вместе с ней.
  shownLogin = 0;
  if (pops.current === 'login-pop') pops.close();
  if (s.prompt && s.prompt.id !== shownPrompt) {
    shownPrompt = s.prompt.id;
    pops.open('prompt');
    renderPrompt(s, shield);
  } else if (!s.prompt && pops.current === 'prompt') pops.close();
}

listen((channel, data) => {
  if (channel === 'state') render(data as UiState);
  else if (channel === 'focus-address') address.focus(data === 'new');
  else if (channel === 'palette') palette.open(data as PaletteMode);
  else if (channel === 'sound') tabWindow(data as number);
  // Название новой группы приходит вместе с ближайшим состоянием.
  else if (channel === 'edit-group') setTimeout(() => editGroup(data as number), 40);
  else if (channel === 'focus-find') {
    const input = bar.querySelector('input');
    // Полоса поиска появляется вместе с ближайшим обновлением состояния.
    if (input) input.select();
    else setTimeout(() => bar.querySelector('input')?.select(), 40);
  } else if (channel === 'skip') skipSplash();
  else if (channel === 'update') launch.update(data as UpdateView);
  else if (channel === 'start') void ready.then(({ splash }) => splashThen(splash));
});

const launch = new LaunchCheck(() => skipSplash(true));
const splashThen = (play: boolean): void => playSplash(play, launch, (ms) => call('splashLeave', ms), () => call('splashDone'));
const ready = call<{ splash: boolean; started: boolean; state: UiState | null; title: HomeTitle }>('ready');
void ready.then((r) => {
  if (!r.started) applyTitle([...document.querySelectorAll<HTMLElement>('.wordmark :is(.sharp, .blur)')], r.title);
  prepareSplash(r.splash && !r.started);
  if (r.state && !state) render(r.state);
  // Панель загрузилась заново после сбоя: заставка уже была.
  if (r.started) splashThen(false);
});
