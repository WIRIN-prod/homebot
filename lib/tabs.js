// Open panes as tabs, in two groups: the files pane and the side pane. Closing a tab never ends a session.
const KINDS = ['path', 'file', 'term', 's', 'chat', 'new', 'app', 'memory'];
const SIDE = ['term', 's', 'chat', 'new', 'app', 'memory'];
const MAX = 12;

export const groupOf = (kind) => (kind === 'path' || kind === 'file' ? 'files' : 'side');
const same = (a, b) => !!a && !!b && a.kind === b.kind && a.id === b.id;

export function activeTabs(route) {
  const r = route || {};
  const files = r.file ? { kind: 'file', id: r.file } : r.path != null ? { kind: 'path', id: r.path } : null;
  const k = SIDE.find((x) => r[x]);
  return { files, side: k ? { kind: k, id: r[k] } : null };
}

export const routeOf = (tab) => ({ [tab.kind]: tab.id });

export function addTab(tabs, tab) {
  if (tabs.some((t) => same(t, tab))) return tabs;
  const g = groupOf(tab.kind);
  const all = [...tabs, tab];
  const drop = all.filter((t) => groupOf(t.kind) === g).length - MAX;
  return drop > 0 ? all.filter((t, i) => groupOf(t.kind) !== g || all.slice(0, i).filter((x) => groupOf(x.kind) === g).length >= drop) : all;
}

// next: the tab to show afterwards in that group (null = none left)
export function closeTab(tabs, tab, active) {
  const peers = tabs.filter((t) => groupOf(t.kind) === groupOf(tab.kind));
  const rest = tabs.filter((t) => !same(t, tab));
  if (!same(tab, active)) return { tabs: rest, next: active };
  const i = peers.findIndex((t) => same(t, tab));
  return { tabs: rest, next: peers[i + 1] || peers[i - 1] || null };
}

export function loadTabs(raw) {
  try {
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    return list
      .map((t) => (typeof t === 'string' ? { kind: 'term', id: t } : t))
      .filter((t) => t && KINDS.includes(t.kind) && typeof t.id === 'string')
      .map((t) => ({ kind: t.kind, id: t.id }));
  } catch { return []; }
}

export function pruneTabs(tabs, { terms, chats, loaded }, active) {
  if (!loaded) return tabs;
  return tabs.filter((t) => same(t, active) || (t.kind === 'term' ? terms.includes(t.id) : t.kind === 's' ? chats.includes(t.id) : true));
}
