// Health checks and the alerts they raise. A check throws when something is wrong. An alert is sent once, with what to
// do, and once more when it is over; which ones are open is kept in a file, so a restart does not send them again.
import fs from 'node:fs';
import path from 'node:path';
import { gauge, total } from './metrics.js';

// words of our own, safe to show and send; any other error reads "Does not answer."
export const problem = (message) => Object.assign(new Error(message), { shown: true });

const timed = (work, ms) => {
  let timer;
  return Promise.race([Promise.resolve().then(work), new Promise((_, no) => { timer = setTimeout(no, ms, new Error('timed out')); })]).finally(() => clearTimeout(timer));
};

// `checks`: { name: { label, title, todo, run, ready?, strikes? } }. `ready`: the service is not ready while it fails.
// `strikes`: how many failures in a row before anyone is told.
export function createMonitor({ checks, send = () => {}, file = '', numbers = async () => {}, timeout = 5000, fresh = 10_000, now = Date.now }) {
  let open = new Set();
  try { open = new Set(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch {}
  const results = new Map(); // name: { ok, detail, at, failed }
  const running = new Map();
  const keep = () => {
    if (!file) return;
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify([...open]), { mode: 0o600 }); } catch (e) { console.error(`alerts: ${e.message}`); }
  };

  // one run at a time for each check, shared by whoever asks
  const check = (name) => running.get(name) || running.set(name, (async () => {
    const { run } = checks[name], was = results.get(name);
    let ok = true, detail = '';
    try { detail = (await timed(() => run({ down }), timeout)) || ''; } catch (e) { ok = false; detail = e.shown ? e.message : 'Does not answer.'; }
    results.set(name, { ok, detail, at: now(), failed: ok ? 0 : (was?.failed || 0) + 1 });
    gauge('homebot_check_ok', { check: name }, ok ? 1 : 0);
  })().finally(() => running.delete(name))).get(name);
  // whether something the service needs is failing: what follows from it is not a second alert
  const down = () => Object.keys(checks).some((n) => checks[n].ready && results.get(n)?.ok === false);

  async function alert(name) {
    const { title, todo, strikes = 1 } = checks[name], { ok, detail, failed } = results.get(name);
    const raise = !ok && failed >= strikes && !open.has(name), over = ok && open.has(name);
    if (!raise && !over) return;
    open[raise ? 'add' : 'delete'](name);
    keep();
    try {
      await send(raise ? { kind: 'broke', title, text: `${detail} ${todo}` } : { kind: 'done', title: `Over: ${title}`, text: 'It works again. Nothing more to do.' });
    } catch (e) { console.error(`alerts: ${e.message}`); }
  }

  let ticking;
  return {
    tick: () => ticking ||= (async () => {
      // what is needed first, so that what follows from it can tell
      const names = Object.keys(checks);
      for (const group of [names.filter((n) => checks[n].ready), names.filter((n) => !checks[n].ready)]) await Promise.all(group.map(check));
      for (const name of names) await alert(name);
      await numbers().catch((e) => console.error(`metrics: ${e.message}`));
    })().finally(() => { ticking = null; }),
    // asked by anyone, so what was found a moment ago is told again rather than looked for again
    async ready() {
      const needed = Object.keys(checks).filter((n) => checks[n].ready);
      await Promise.all(needed.filter((n) => !(now() - results.get(n)?.at < fresh)).map(check));
      return !down();
    },
    status: () => Object.entries(checks).map(([name, c]) => {
      const r = results.get(name);
      return { name, label: c.label || name, title: c.title, ok: r?.ok ?? null, detail: r?.detail || '', ...(r && !r.ok ? { todo: c.todo } : {}) };
    }),
  };
}

// ---- the checks ----

export const responds = (url, { fetcher = fetch, any = false } = {}) => async () => {
  const r = await fetcher(url, { signal: AbortSignal.timeout(4000) });
  await r.body?.cancel();
  if (!any && !r.ok) throw problem(`Answers ${r.status}.`);
};

// free room and free file slots, on each folder's disk
export const diskRoom = (folders, statfs = fs.promises.statfs) => async () => {
  for (const at of folders) {
    const s = await statfs(at);
    const free = Math.floor((s.bavail / s.blocks) * 100), slots = s.files ? Math.floor((s.ffree / s.files) * 100) : 100;
    if (free < 10) throw problem(`The disk of ${at} has ${free}% free.`);
    if (slots < 5) throw problem(`The disk of ${at} has ${slots}% of its file slots free.`);
  }
};

// The last backup, as whatever makes backups writes it: { "at": ms, "ok": true }. No file: none are set up.
export const lastBackup = (file, { now = Date.now, late = 26 * 3_600_000 } = {}) => async () => {
  let last;
  try { last = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') return 'No backups are set up.';
    throw problem('The record of the last backup cannot be read.');
  }
  if (!last.ok) throw problem('The last backup failed.');
  if (!(now() - last.at < late)) throw problem('No backup has finished for more than a day.');
};

// the whole log is read, so not at every tick. A database that does not answer is its own check's to say
export const auditWhole = (check, { every = 3_600_000, now = Date.now } = {}) => {
  let found = 0, at = -Infinity;
  return async () => {
    if (now() - at >= every) {
      try { found = (await check()).length; at = now(); } catch (e) { console.error(`audit: ${e.message}`); }
    }
    if (found) throw problem(`${found} row(s) of the audit log were changed or are missing.`);
  };
};

// how much a counter grew over the last `span`
function grown(read, span, now) {
  const seen = [];
  return () => {
    const value = read(), at = now();
    seen.push({ at, value });
    while (seen.length > 1 && seen[1].at <= at - span) seen.shift();
    return value.map((v, i) => v - seen[0].value[i]);
  };
}

const counted = (l) => !['/healthz', '/readyz'].includes(l.route);
export const errorRate = ({ now = Date.now } = {}) => {
  const read = grown(() => [total('homebot_requests_total', counted), total('homebot_requests_total', (l) => counted(l) && l.status?.startsWith('5'))], 300_000, now);
  return async ({ down }) => {
    const [all, failed] = read();
    if (!down() && all >= 20 && failed / all > 0.1) throw problem(`${failed} of the last ${all} requests failed.`);
  };
};

export const signInFailures = ({ now = Date.now, most = 20 } = {}) => {
  const read = grown(() => [total('homebot_signin_failures_total')], 900_000, now);
  return async () => {
    const [failed] = read();
    if (failed >= most) throw problem(`${failed} sign-ins were refused in the last 15 minutes.`);
  };
};
