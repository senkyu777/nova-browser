import type { TabMenuItem } from '../shared/types';
import type { Browser } from './browser';
import { addressOf } from './tabs';

type Item = TabMenuItem & { run(): unknown };

/** Что можно сделать с вкладкой. Рисует это верхняя панель, под ползунком громкости. */
function items(b: Browser, id: number): Item[] {
  const { tabs } = b;
  const tab = tabs.byId(id);
  if (!tab) return [];
  const index = tabs.list.indexOf(tab);
  // Закреплённые закрывают только поимённо.
  const others = tabs.list.filter((t) => t !== tab && !t.pinned);
  const right = tabs.list.slice(index + 1).filter((t) => !t.pinned);
  const groups = [...tabs.groups.values()].filter((g) => g.id !== tab.group);
  const paired = tabs.visible.length > 1 && tabs.visible.includes(tab);
  const { mode, vpn } = b.settings.data.proxy;
  const tunnelled = tab.route === 'vpn' || tab.exit === 'vpn';

  return [
    { key: 'pin', text: tab.pinned ? 'Открепить' : 'Закрепить', icon: 'pin', run: () => tabs.setPinned(tab, !tab.pinned) },
    { key: 'new', text: 'Новая вкладка справа', icon: 'plus', run: () => tabs.create({ index: index + 1, group: tab.group }) },
    { key: 'copy', text: 'Дублировать', icon: 'copy', run: () => tabs.create({ url: addressOf(tab) || tabs.homeUrl(), index: index + 1, group: tab.group, route: tab.route }) },
    { key: 'reload', text: 'Обновить', icon: 'reload', run: () => tabs.reload(tab) },
    { key: 'sleep', text: 'Усыпить', icon: 'moon', off: !tabs.canSleep(tab), run: async () => {
      const why = await tabs.sleep(tab);
      if (why) b.say(`Вкладка не уснула: ${why}`);
    } },
    ...(b.proxy.exits.length && mode !== 'always'
      ? [{ key: 'proxy', text: tab.exit ? 'Выключить прокси в этой вкладке' : 'Включить прокси в этой вкладке', icon: 'route', run: () => b.proxy.setTab(tab, tab.exit ? 'off' : 'on') }]
      : []),
    ...(vpn.list.length
      ? [{ key: 'vpn', text: tunnelled ? 'Выключить VPN в этой вкладке' : 'Включить VPN в этой вкладке', icon: 'shield', run: () => b.proxy.setTab(tab, tunnelled ? 'off' : 'vpn') }]
      : []),
    { key: 'group', text: 'В новую группу', icon: 'group', line: true, run: () => b.sendPanel('edit-group', tabs.newGroup(id)) },
    ...groups.map((g) => ({ key: `group:${g.id}`, text: `В группу «${g.name || 'без названия'}»`, icon: 'group', run: () => tabs.setGroup(id, g.id) })),
    ...(tab.group ? [{ key: 'ungroup', text: 'Убрать из группы', icon: 'group', run: () => tabs.setGroup(id, 0) }] : []),
    paired
      ? { key: 'unsplit', text: 'Убрать разделение экрана', icon: 'columns', run: () => tabs.unsplit() }
      : { key: 'beside', text: 'Открыть рядом с текущей', icon: 'columns', off: tab === tabs.active, run: () => tabs.openBeside(id) },
    { key: 'close', text: 'Закрыть', icon: 'close', line: true, run: () => tabs.close(id) },
    { key: 'close-others', text: 'Закрыть другие', icon: 'close', off: !others.length, run: () => others.forEach((t) => tabs.close(t.id)) },
    { key: 'close-right', text: 'Закрыть вкладки справа', icon: 'close', off: !right.length, run: () => right.forEach((t) => tabs.close(t.id)) },
    { key: 'restore', text: 'Вернуть закрытую вкладку', icon: 'window', off: !tabs.canRestore, run: () => tabs.restoreClosed() },
  ];
}

export const tabMenu = (b: Browser, id: number): TabMenuItem[] =>
  items(b, id).map(({ key, text, icon, off = false, line = false }) => ({ key, text, icon, off, line }));

/** Строка выбирается по имени: за время, пока меню открыто, вкладки могли измениться. */
export function tabAction(b: Browser, id: number, key: string): void {
  const item = items(b, id).find((i) => i.key === key);
  if (item && !item.off) void item.run();
}
