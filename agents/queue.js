// One queue for what cannot all run at once: agents, check runs, app builds and (in the manager) workspaces. There are
// limits for the server, each team and each person. A person's chat goes before background work, then teams take turns:
// the one running least, then the one served longest ago. A private job's "team" is its person.
// It is in memory only: whatever waits is kept by its owner (chat, ticket, pipeline), which asks again after a restart
// under the same id, so nothing starts twice.
import os from 'node:os';
import { fail } from './check.js';

const NOUN = { agents: 'agents', pipelines: 'check runs', builds: 'app builds', workspaces: 'awake workspaces' };

// HOMEBOT_LIMIT_AGENTS and the like: "server,team,person"
export function limitsFrom(env = process.env, memory = os.totalmem()) {
  const server = Math.max(4, Math.floor(memory / (1.5 * 2 ** 30)));
  const defaults = { agents: [server, Math.ceil(server * 0.75), Math.ceil(server / 2)], pipelines: [4, 3, 2], builds: [2, 1, 1] };
  return Object.fromEntries(Object.entries(defaults).map(([kind, d]) => {
    const set = String(env[`HOMEBOT_LIMIT_${kind.toUpperCase()}`] || '').split(',').map(Number);
    const [all, team, person] = d.map((n, i) => (Number.isInteger(set[i]) && set[i] > 0 ? set[i] : n));
    return [kind, { server: all, team, person }];
  }));
}

const groupOf = (j) => j.team || `p:${j.person}`;

export function createQueue({ limits = limitsFrom(), now = Date.now, every = 2000 } = {}) {
  const waiting = new Map(), held = new Map(), granted = new Set(), counters = [], served = new Map();
  let turn = 0, seq = 0;
  const running = () => { // what is counted, and what was let in and may not be seen yet
    const all = new Map(counters.flatMap((count) => count()).map((x, i) => [x.id ?? i, x]));
    for (const [id, j] of held) all.set(id, j);
    return [...all.values()];
  };
  const full = (list, job) => {
    const l = limits[job.kind], same = list.filter((x) => x.kind === job.kind);
    if (same.length >= l.server) return 'server';
    if (job.team && same.filter((x) => x.team === job.team).length >= l.team) return 'team';
    return same.filter((x) => x.person === job.person).length >= l.person ? 'person' : '';
  };
  const next = (list, jobs, last) => {
    const share = (j) => list.filter((x) => x.kind === j.kind && groupOf(x) === groupOf(j)).length;
    const when = (j) => last.get(`${j.kind} ${groupOf(j)}`) || 0;
    return [...jobs.values()].filter((j) => !full(list, j) && (j.fits?.() ?? true))
      .sort((a, b) => !!b.first - !!a.first || share(a) - share(b) || when(a) - when(b) || a.since - b.since || a.seq - b.seq)[0];
  };
  const releaser = (id) => { let done = false; return () => { if (!done) { done = true; held.delete(id); pump(); } }; };

  // starts whatever may; `self` is the one asking now, which is told rather than called
  function pump(self) {
    let mine = null;
    for (let j; (j = next(running(), waiting, served));) {
      const { id, start } = j;
      waiting.delete(id); held.set(id, j); served.set(`${j.kind} ${groupOf(j)}`, ++turn);
      if (id === self) { mine = releaser(id); continue; }
      granted.add(id);
      const release = releaser(id);
      // start() claims the same id; a grant it did not take up is given back
      Promise.resolve().then(() => granted.has(id) && start()).catch((e) => console.error(`queue: ${id}: ${e.message}`)).finally(() => { if (granted.delete(id)) release(); });
    }
    return mine;
  }

  const cancel = (id) => {
    const j = waiting.get(id);
    if (waiting.delete(id)) { j.gone?.(); return true; }
    if (!granted.delete(id)) return false;
    const given = held.get(id);
    held.delete(id);
    given.gone?.();
    return true;
  };
  // job: { id, kind, person, team, first, since, fits(), start(), gone() }. Returns what gives the place back, or
  // null: it waits in line, and start() is called when it is its turn
  function claim(job) {
    if (granted.delete(job.id)) return releaser(job.id);
    if (held.has(job.id)) return null; // on its way already
    const old = waiting.get(job.id);
    waiting.set(job.id, { ...job, since: job.since ?? old?.since ?? now(), seq: old?.seq ?? ++seq });
    return pump(job.id);
  }
  function place(id) {
    const list = running(), rest = new Map(waiting), last = new Map(served);
    let n = 1;
    for (let j, t = turn; (j = next(list, rest, last)) && j.id !== id; n++) { rest.delete(j.id); list.push(j); last.set(`${j.kind} ${groupOf(j)}`, ++t); }
    return n;
  }
  function say(id) {
    const j = waiting.get(id);
    if (!j) return '';
    const at = full(running(), j), most = limits[j.kind][at], noun = NOUN[j.kind];
    const why = at === 'server' ? `the server is at its limit of ${most} ${noun}` : at === 'team' ? `your team is at its limit of ${most} ${noun}`
      : at === 'person' ? `you are at your limit of ${most} ${noun}` : 'others are ahead of it';
    return `Waiting, number ${place(id)} in line: ${why}.`;
  }

  if (every) setInterval(() => pump(), every).unref();
  return {
    claim, say, place, cancel, pump: () => void pump(),
    drop(test) { for (const j of [...waiting.values(), ...[...granted].map((id) => held.get(id))]) if (test(j)) cancel(j.id); },
    has: (id) => waiting.has(id),
    size: () => waiting.size,
    // fn(): what runs now of its kind, as [{ id, kind, person, team }]
    count(fn) { counters.push(fn); },
    // for a caller that holds on: resolves with the release, or refuses after `ms`
    slot: (job, ms = 300_000) => new Promise((resolve, reject) => {
      let timer;
      const take = () => { const release = claim({ ...job, start: take, gone: () => { clearTimeout(timer); reject(fail(409, 'Cancelled while waiting in line.')); } }); if (release) { clearTimeout(timer); resolve(release); } };
      take();
      if (waiting.has(job.id)) timer = setTimeout(() => { const why = say(job.id); waiting.delete(job.id); reject(fail(429, `${why} Try again in a few minutes.`)); }, ms);
    }),
  };
}

// ---- requests a minute, per person, on the routes that cost the most ----

export const RATES = { search: 30, history: 120, files: 600, exports: 10 };
const COSTLY = { '/api/chats/search': 'search', '/api/chats/others': 'search', '/library/search': 'search', '/api/files': 'files', '/api/chats': 'history',
  '/api/chats/:id/older': 'history', '/api/chats/:id/inside': 'history', '/api/usage/history': 'history' };
export const costOf = (route, url) => COSTLY[route] || (route === '/api/audit/export' ? 'exports' : route.startsWith('/library/') ? 'files' : route === '/api/usage/report' && url.searchParams.get('format') === 'csv' ? 'exports' : '');

// returns fn(person, what): 0 to go on, else the seconds to wait
export function createRate({ now = Date.now, rates = RATES } = {}) {
  const seen = new Map();
  return (person, what) => {
    const key = `${person} ${what}`, at = now(), recent = (seen.get(key) || []).filter((t) => at - t < 60_000);
    seen.set(key, recent);
    if (recent.length >= rates[what]) return Math.max(1, Math.ceil((recent[0] + 60_000 - at) / 1000));
    recent.push(at);
    return 0;
  };
}
