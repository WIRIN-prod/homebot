// Which finished chats this phone has opened (localStorage `homebot-seen`: session id → when), and the Projects tab's grouping that uses it.
// Per device on purpose: a result counts as new here until it is opened here, or for a day.
const KEY = 'homebot-seen';
export const DAY = 86_400_000;

export function loadSeen() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } }

export function markSeen(id, at = Date.now()) {
  const seen = loadSeen();
  seen[id] = at;
  for (const k of Object.keys(seen)) if (at - seen[k] > DAY) delete seen[k]; // older than any chat it could still lift
  try { localStorage.setItem(KEY, JSON.stringify(seen)); } catch {}
  return seen;
}

// done, finished within a day, and not opened here since
export const unseen = (s, seen, now) => s.state === 'done' && now - (s.updated || 0) < DAY && !((seen[s.id] || 0) >= (s.updated || 0));

// top: favourites (their own order), then projects with something working, waiting or newly done, latest first
// recent: the 3 latest-active of the others; rest: everything else by name; hidden: only there; other: sessions in no project
export function groupProjects(projects, sessions, seen, now) {
  const known = new Set(projects.map((p) => p.id));
  const mine = new Map(projects.map((p) => [p.id, []]));
  const other = [];
  for (const s of sessions) (known.has(s.project) ? mine.get(s.project) : other).push(s);
  const latest = (p) => Math.max(0, ...mine.get(p.id).map((s) => s.updated || s.created || 0));
  const live = (p) => mine.get(p.id).some((s) => s.state === 'working' || s.state === 'needs' || unseen(s, seen, now));
  const shown = projects.filter((p) => !p.hidden);
  const byLatest = (a, b) => latest(b) - latest(a);
  const top = [...shown.filter((p) => p.fav), ...shown.filter((p) => !p.fav && live(p)).sort(byLatest)];
  const recent = shown.filter((p) => !top.includes(p) && latest(p) > 0).sort(byLatest).slice(0, 3);
  const rest = shown.filter((p) => !top.includes(p) && !recent.includes(p)).sort((a, b) => a.label.localeCompare(b.label));
  return { top, recent, rest, hidden: projects.filter((p) => p.hidden), other };
}
