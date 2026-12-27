// Moves Homebot to a newer version, and goes back by itself if that fails. On the server, over SSH (it stops the agent
// service, so never from a Homebot chat):
//   node --env-file="$HOME/.config/homebot/agents.env" agents/update.js [ref]     default: origin/main
//   … agents/update.js back                                                      undo the last one, database included
// It waits for working chats as a deploy does (--now does not), stops the services, backs up, updates, migrates,
// starts and checks. `upgrade.js` is something else: the move out of the host workspace.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { checkAudit } from './audit-check.js';
import { backup, endSignIns, fromCopy, options as backupOptions, restoreDatabase, restoreFiles, verify } from './backup.js';
import { migrate } from './db.js';

const SERVICES = ['homebot-workspaces', 'homebot-agents'];

const marker = (o) => path.join(o.state, 'update.json');
const installed = async (url) => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    if (!(await client.query("select to_regclass('schema_migrations') as t")).rows[0].t) return 0;
    return (await client.query('select coalesce(max(id), 0)::int as n from schema_migrations')).rows[0].n;
  } finally { await client.end(); }
};

const git = (o, ...args) => String(o.run('git', args, o.repo) ?? '').trim();

export async function waitQuiet(o) {
  for (let said = ''; ; ) {
    const working = await o.busy();
    if (!working.length) return;
    const now = working.join(', ');
    if (now !== said) o.log(`Waiting for working chats to finish: ${(said = now)}`);
    await new Promise((ok) => setTimeout(ok, o.every ?? 15_000));
  }
}

export async function healthy(o) {
  for (const until = Date.now() + (o.patience ?? 180_000); ; ) {
    if (await o.healthy()) return;
    if (Date.now() >= until) throw new Error('Homebot did not become healthy.');
    await new Promise((ok) => setTimeout(ok, o.every ?? 3000));
  }
}

function install(o) {
  o.run('npm', ['ci'], path.join(o.repo, 'agents'));
  o.run('npm', ['ci'], path.join(o.repo, 'tmuxlab'));
  o.run('docker', ['compose', 'up', '-d', '--build', '--remove-orphans'], o.repo);
}
const stop = (o) => o.run('systemctl', ['--user', 'stop', ...[...SERVICES].reverse()], o.repo);
const start = (o) => {
  o.run('systemctl', ['--user', 'start', ...SERVICES], o.repo);
  o.run('systemctl', ['--user', 'try-restart', 'tmuxlab'], o.repo);
};

// The containers that can write in Homebot's folder (apps, Prefect's worker): held still while it is unpacked
function writers(o) {
  const docker = (...args) => String(o.run('docker', args, o.repo) ?? '').split('\n').filter(Boolean);
  const ids = docker('ps', '-q', '--no-trunc');
  if (!ids.length) return [];
  const within = (p, dir) => p === dir || p.startsWith(`${dir}/`);
  const state = fs.realpathSync(o.state);
  return docker('inspect', '-f', '{{.Id}} {{json .Mounts}}', ...ids).filter((line) => (JSON.parse(line.slice(line.indexOf(' ') + 1)) || [])
    .some((m) => m.RW && m.Source && (within(m.Source, state) || within(state, m.Source)))).map((line) => line.split(' ')[0]);
}

// the version and the data as they were before; safe to run again if it was stopped halfway
export async function back(o) {
  let was;
  try { was = JSON.parse(fs.readFileSync(marker(o), 'utf8')); } catch { throw new Error('There is no update to go back from.'); }
  await fromCopy(o, was.set, async (set) => {
    const { key } = await verify(o, set);
    stop(o);
    git(o, 'reset', '--keep', was.from);
    install(o);
    // noted before they are stopped, so that running this again starts them too
    const found = writers(o), held = [...new Set([...was.held || [], ...found])];
    fs.writeFileSync(marker(o), JSON.stringify({ ...was, held }), { mode: 0o600 });
    if (found.length) o.run('docker', ['stop', ...found], o.repo);
    await restoreDatabase(o, set, key);
    await endSignIns(o.url);
    await restoreFiles(set, key, 'state', o.state);
    for (const id of held) {
      try { o.run('docker', ['start', id], o.repo); } catch (e) { o.log(`A container that was stopped could not be started again (${id.slice(0, 12)}): ${e.message}`); }
    }
  });
  start(o);
  await healthy(o);
  fs.rmSync(marker(o), { force: true });
  o.log(`Back on ${was.from.slice(0, 10)}, with the data as it was before the update. What was done since is not carried back. Everyone signs in again.`);
}

export async function update(o, ref = 'origin/main') {
  if (git(o, 'status', '--porcelain', '--untracked-files=no')) throw new Error(`${o.repo} has uncommitted changes. Commit them first.`);
  git(o, 'fetch', '--quiet');
  const from = git(o, 'rev-parse', 'HEAD'), to = git(o, 'rev-parse', '--verify', `${ref}^{commit}`);
  if (from === to) return o.log('Already on that version.');
  try { git(o, 'merge-base', '--is-ancestor', from, to); } catch { throw new Error(`${ref} is not newer than what is checked out. To undo an update: agents/update.js back`); }
  let release = { needs: 0 };
  try { release = JSON.parse(git(o, 'show', `${to}:agents/release.json`)); } catch {}
  const have = await installed(o.url);
  if (have < release.needs) throw new Error(`${ref} cannot be reached from here in one step. First update to ${release.via} (agents/update.js ${release.via}), then run this again.`);

  // the check first: an update is not the way to find out that something was already broken
  if (!await o.healthy()) throw new Error('Homebot is not healthy now (see Status). Fix that before updating.');
  if ((await checkAudit(o.url)).length) throw new Error('The audit log does not add up (agents/audit-check.js). Look into that before updating.');
  if (!o.now) await waitQuiet(o);

  stop(o);
  let set;
  try {
    set = await backup(o);
    await verify(o, set);
  } catch (e) { start(o); throw new Error(`Nothing was updated: the backup failed. ${e.message}`); }
  fs.writeFileSync(marker(o), JSON.stringify({ from, to, set }), { mode: 0o600 });
  try {
    git(o, 'merge', '--ff-only', '--quiet', to);
    install(o);
    o.migrate();
    start(o);
    await healthy(o);
  } catch (e) {
    o.log(`The update failed: ${e.message}\nGoing back …`);
    try { await back(o); } catch (again) { throw new Error(`Going back failed too: ${again.message}\nThe backup is ${set}. Fix the cause, then run: agents/update.js back`); }
    throw new Error(`The update to ${ref} failed, and Homebot is back on the version before. ${e.message}`);
  }
  o.log(`Updated to ${to.slice(0, 10)}. To undo it: agents/update.js back (the backup is ${set}).`);
}

// ---- on the real server ----

const get = (port, at, key) => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port, path: at, headers: key ? { authorization: `Bearer ${key}` } : {}, agent: false, timeout: 5000 }, (res) => {
    let body = '';
    res.setEncoding('utf8').on('data', (d) => { body += d; }).on('end', () => resolve({ status: res.statusCode, body }));
  });
  req.on('timeout', () => req.destroy()).on('error', () => resolve(null));
});

// which chats are working, and whether the agent service and the web app answer
export function probes(env, port = Number(env.AGENTS_PORT) || 7690) {
  const reader = Number(env.READER_PORT) || 13000;
  return {
    busy: async () => {
      const r = await get(port, '/api/busy', env.AGENTS_KEY);
      return r?.status === 200 ? JSON.parse(r.body).working : [];
    },
    healthy: async () => (await get(port, '/readyz', env.AGENTS_KEY))?.status === 200 && (await get(reader, '/api/health'))?.status === 200,
  };
}

export function options(env = process.env) {
  const o = backupOptions(env);
  return {
    ...o,
    ...probes(env, o.port),
    run: (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', cmd === 'git' || ['ps', 'inspect'].includes(args[0]) ? 'pipe' : 'inherit', 'inherit'] }),
    // a new process, so the new version's migrations run with the new version's code
    migrate: () => execFileSync(process.execPath, [path.join(o.repo, 'agents/update.js'), 'migrate'], { env, stdio: 'inherit' }),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const args = process.argv.slice(2).filter((a) => a !== '--now');
  try {
    if (args[0] === 'migrate') await migrate(process.env.DATABASE_URL);
    else {
      const o = { ...options(), now: process.argv.includes('--now') };
      if (args[0] === 'back') await back(o);
      else await update(o, args[0]);
    }
  } catch (e) { console.error(e.message); process.exit(1); }
}
