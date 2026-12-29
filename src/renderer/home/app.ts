import { $, mountIcons } from '../shared/dom';
import { call, watchPrefs } from '../shared/page';
import { Sky } from './sky';
import { Suggest } from './suggest';

mountIcons();

const query = $<HTMLInputElement>('#query');
const sky = new Sky();
const suggest = new Suggest(query);

watchPrefs((prefs) => {
  sky.setEnabled(prefs.animations);
  query.placeholder = `Искать в ${prefs.engine} или ввести адрес`;
});

$('#search').addEventListener('submit', (e) => {
  e.preventDefault();
  const value = suggest.picked ?? query.value;
  if (value.trim()) void call('navigate', value);
});
addEventListener('focus', () => query.focus());
query.focus();
