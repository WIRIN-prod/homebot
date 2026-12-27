// Where an address is: the side list and the marked rail button both come from here, so they cannot disagree with the page.
export const PANES = ['term', 's', 'chat', 'new', 'app', 'memory']; // what can sit beside the files, one at a time
const TALKS = ['term', 's', 'chat']; // of those, what Chats can go back to

export const CONNECTORS = ['connectors', 'skills', 'plugins']; // ?set= screens of the Connectors page, not of Settings

const inFiles = (r) => r.path != null || !!r.file;

export function sectionOf(r) {
  if (inFiles(r)) return 'files';
  if (r.s || r.term || r.chat || r.new || r.memory) return 'chats';
  if (r.app) return r.app === '_tasks' ? 'board' : 'apps';
  if (r.set === 'history') return 'chats'; // the old History address: Chats with Past chats open
  if (CONNECTORS.includes(r.set)) return 'connectors';
  return r.set || r.tab === 'settings' ? 'settings' : 'home';
}

const OLD_SETTINGS = { mcp: 'connectors' }; // what the Customize pop-up called it

// one address, one place at both sizes: a phone has the board as a tab, a desktop has no tabs
export function fitRoute(r, narrow) {
  if (OLD_SETTINGS[r.set]) r = { ...r, set: OLD_SETTINGS[r.set] };
  if (r.set === 'history') r = { ...r, tab: '' }; // on a phone too, Past chats is under Projects, not Settings
  if (narrow) return r.app === '_tasks' ? { ...r, app: '', tab: 'board' } : r;
  const open = inFiles(r) || PANES.some((key) => r[key]);
  const app = !open && r.tab === 'board' ? '_tasks' : !open && r.tab === 'apps' ? '_apps' : r.app;
  const idle = !open && !app;
  return { ...r, app, tab: idle && (r.tab === 'settings' || r.tab === 'overview') ? r.tab : '', set: idle ? r.set : '' };
}

// the chats and terminals had open on this device, newest first, as [kind, id]
export function remember(list, r) {
  const kind = TALKS.find((key) => r[key]);
  if (!kind) return list;
  return [[kind, r[kind]], ...list.filter(([k, id]) => k !== kind || id !== r[kind])].slice(0, 10);
}
// the newest one still there, as route changes; null if none is
export function recall(list, there) {
  const found = Array.isArray(list) && list.find((x) => Array.isArray(x) && TALKS.includes(x[0]) && there(x[0], x[1]));
  return found ? { [found[0]]: found[1] } : null;
}
