import { Menu, type MenuItemConstructorOptions } from 'electron';
import type { Browser } from './browser';
import { openSound } from './commands';
import { addressOf } from './tabs';

/** Меню по правому щелчку на вкладке. */
export function tabMenu(b: Browser, id: number): void {
  const { tabs } = b;
  const tab = tabs.byId(id);
  if (!tab) return;
  const index = tabs.list.indexOf(tab);
  const others = tabs.list.filter((t) => t !== tab);
  const right = tabs.list.slice(index + 1);
  const groups = [...tabs.groups.values()].filter((g) => g.id !== tab.group);
  const paired = tabs.visible.length > 1 && tabs.visible.includes(tab);

  const { mode } = b.settings.data.proxy;

  const items: MenuItemConstructorOptions[] = [
    { label: 'Новая вкладка справа', click: () => tabs.create({ index: index + 1, group: tab.group }) },
    { label: 'Дублировать', click: () => tabs.create({ url: addressOf(tab) || tabs.homeUrl(), index: index + 1, group: tab.group, route: tab.route }) },
    { label: 'Обновить', click: () => tabs.reload(tab) },
    {
      label: tab.wc.isAudioMuted() ? 'Включить звук' : 'Выключить звук',
      click: () => tabs.setMuted(tab, !tab.wc.isAudioMuted()),
    },
    { label: tab.volume < 100 ? `Громкость: ${tab.volume}%…` : 'Громкость…', click: () => openSound(b, id) },
    ...(b.proxy.exits.length && mode !== 'always'
      ? [{ label: tab.exit ? 'Выключить прокси в этой вкладке' : 'Включить прокси в этой вкладке', click: () => void b.proxy.setTab(tab, tab.exit ? 'off' : 'on') }]
      : []),
    ...(b.settings.data.proxy.vpn.list.length
      ? [{ label: tab.route === 'vpn' || tab.exit === 'vpn' ? 'Выключить VPN в этой вкладке' : 'Включить VPN в этой вкладке', click: () => void b.proxy.setTab(tab, tab.route === 'vpn' || tab.exit === 'vpn' ? 'off' : 'vpn') }]
      : []),
    { type: 'separator' },
    { label: 'Добавить в новую группу', click: () => b.sendPanel('edit-group', tabs.newGroup(id)) },
    ...(groups.length
      ? [
          {
            label: 'Добавить в группу',
            submenu: groups.map((g) => ({
              label: (g.name || 'Без названия').replaceAll('&', '&&'),
              click: () => tabs.setGroup(id, g.id),
            })),
          },
        ]
      : []),
    ...(tab.group ? [{ label: 'Убрать из группы', click: () => tabs.setGroup(id, 0) }] : []),
    { type: 'separator' },
    paired
      ? { label: 'Убрать разделение экрана', click: () => tabs.unsplit() }
      : { label: 'Открыть рядом с текущей', enabled: tab !== tabs.active, click: () => tabs.openBeside(id) },
    { label: 'Усыпить', enabled: tabs.canSleep(tab), click: () => void tabs.sleep(tab) },
    { type: 'separator' },
    { label: 'Закрыть', click: () => tabs.close(id) },
    { label: 'Закрыть другие', enabled: others.length > 0, click: () => others.forEach((t) => tabs.close(t.id)) },
    { label: 'Закрыть вкладки справа', enabled: right.length > 0, click: () => right.forEach((t) => tabs.close(t.id)) },
    { label: 'Вернуть закрытую вкладку', enabled: tabs.canRestore, click: () => tabs.restoreClosed() },
  ];
  Menu.buildFromTemplate(items).popup({ window: b.shell.win });
}
