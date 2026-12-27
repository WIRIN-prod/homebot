// Moves a one-person Homebot out of the host workspace into its owner's own workspace, and back. On the server, from
// the folder the services run from, with the workspace manager running:
//   node --env-file="$HOME/.config/homebot/agents.env" agents/upgrade.js move    all of it, as its own systemd job
// The steps on their own want the agent service stopped:
//   node --env-file="$HOME/.config/homebot/agents.env" agents/upgrade.js        what it would do; changes nothing
//   … agents/upgrade.js run      back up, copy, check, and switch the host workspace off
//   … agents/upgrade.js back     switch the host workspace on again
// Nothing on the server is moved or removed: files are copied, and the database's folder names are rewritten.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { createAudit } from './audit.js';
import { withoutPassword } from './backup.js';
import { createDb } from './db.js';
import { managerClient } from './manager-client.js';
import { moveIn } from './mover.js';
import { createPlaces } from './places.js';
import { healthy as waitHealthy, probes, waitQuiet } from './update.js';

export const HOME = '/home/homebot'; // in a workspace
const UID = '1000';
const GB = 2 ** 30;
const within = (p, dir) => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

// ---- where each folder goes ----

// the server's home becomes the workspace's; anything outside it is kept apart under outside/
export const mapped = (p, home) => (within(home, p) ? HOME : within(p, home) ? HOME + p.slice(home.length) : `${HOME}/outside${p}`);
export const unmapped = (p, home) => (within(p, `${HOME}/outside`) ? p.slice(`${HOME}/outside`.length) || '/' : within(p, HOME) ? home + p.slice(HOME.length) : p);
// how Claude names the folder that holds a project's chats and memory
// shortcut: very long paths are cut and hashed by Claude, and those are copied under their old name
export const slug = (cwd) => cwd.replace(/[^a-zA-Z0-9]/g, '-');

// paths in a settings file or a git pointer: only whole folder names, all in one pass
export function rewrite(text, pairs) {
  const sorted = [...pairs].sort((a, b) => b[0].length - a[0].length), to = new Map(sorted);
  if (!sorted.length) return text;
  const escaped = sorted.map(([from]) => from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return text.replace(new RegExp(`(?<![\\w.-])(${escaped})(?=[/"'\\s\\]:,]|$)`, 'gm'), (from) => to.get(from));
}

// every `cwd` in a record, however deep, and with `file` the attachments of a message that still waits (`files`)
export function mapCwds(value, fn, file) {
  if (Array.isArray(value)) return value.map((v) => mapCwds(v, fn, file));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => {
    if (k === 'cwd' && typeof v === 'string' && v) return [k, fn(v)];
    if (k === 'files' && file && Array.isArray(v)) return [k, v.map((f) => (typeof f === 'string' && path.isAbsolute(f) ? file(f) : mapCwds(f, fn, file)))];
    return [k, mapCwds(v, fn, file)];
  }));
}

// ---- what there is to copy ----

// left behind: caches, logs and what belongs to processes that will not be running
const SKIP = {
  '.claude': ['cache', 'debug', 'shell-snapshots', 'session-env', 'sessions', 'telemetry', 'downloads', 'paste-cache', 'daemon', 'daemon.log', 'ide', 'statsig', 'backups', 'jobs', 'bridge-spawn', 'projects'],
  '.codex': ['cache', 'log', '.tmp', 'app-server-control', 'app-server-daemon'],
  '.config/opencode': ['node_modules'],
  '.local/share/opencode': ['cache', 'log', 'bin'],
  'homebot-uploads': [],
};
const FILES = ['.claude.json', '.gitconfig'];
const SETTINGS = ['.claude.json', '.gitconfig', '.claude/settings.json', '.claude/plugins/installed_plugins.json', '.claude/plugins/known_marketplaces.json',
  '.codex/config.toml', '.config/opencode/opencode.json', '.config/opencode/opencode.jsonc'];

// every folder, file and link under `dir`, relative to it. `skip(relative, name)` leaves one out, with what is in it.
// What may not be read is left out and named in `denied`
export function walk(dir, skip = () => false, only = null, denied = []) {
  const found = [];
  const deny = (e, rel) => {
    if (e.code !== 'EACCES' && e.code !== 'EPERM') throw e;
    denied.push(`${path.join(dir, rel)}: no permission to read it`);
  };
  const look = (rel) => {
    let names;
    try { names = rel ? fs.readdirSync(path.join(dir, rel)) : only || fs.readdirSync(dir); } catch (e) { deny(e, rel); if (rel) found.pop(); return; } // pop: the folder's own entry
    for (const name of names) {
      const at = rel ? `${rel}/${name}` : name;
      if (skip(at, name)) continue;
      let stat;
      try {
        stat = fs.lstatSync(path.join(dir, at));
        if (stat.isFile()) fs.accessSync(path.join(dir, at), fs.constants.R_OK); // or tar stops the whole copy
      } catch (e) { if (e.code !== 'ENOENT') deny(e, at); continue; }
      if (stat.isDirectory()) { found.push({ rel: at, dir: true, size: 0 }); look(at); } else if (stat.isFile() || stat.isSymbolicLink()) found.push({ rel: at, size: stat.isFile() ? stat.size : null });
    }
  };
  if (fs.existsSync(dir)) look('');
  return found;
}

// a worktree's `.git` is a file naming its repository, which has to come along
function repository(folder) {
  try {
    const at = fs.readFileSync(path.join(folder, '.git'), 'utf8').match(/^gitdir: (.+?)\/\.git\/worktrees\/[^/]+\s*$/)?.[1];
    return at && path.resolve(folder, at);
  } catch { return undefined; }
}

// folders of the system itself: a chat may sit in one, but it is nobody's project
const SYSTEM = ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib64', '/media', '/mnt', '/opt', '/proc', '/root', '/run', '/sbin', '/snap', '/srv', '/sys', '/tmp', '/usr', '/var'];

export function plan({ home, state, cwds }) {
  const skipped = [], wanted = new Set();
  const own = [state, ...Object.keys(SKIP).map((d) => path.join(home, d))];
  const add = (cwd) => {
    if (!cwd || !path.isAbsolute(cwd)) return;
    const at = path.resolve(cwd);
    if (within(home, at)) return skipped.push(`${at}: the whole home folder (or above it) is not copied; only what is set up in it`);
    if (SYSTEM.includes(at)) return skipped.push(`${at}: the whole folder ${at} is not copied; only what is set up in it`);
    if (own.some((o) => within(at, o) || within(o, at))) return;
    if (!fs.existsSync(at) || !fs.statSync(at).isDirectory()) return skipped.push(`${at}: the folder is not there any more`);
    if (wanted.has(at)) return;
    wanted.add(at);
    add(repository(at));
  };
  for (const cwd of new Set(cwds)) add(cwd);
  // a folder inside another is copied with it
  const roots = [...wanted].sort().filter((f, _, all) => !all.some((o) => o !== f && within(f, o)));
  const items = roots.map((from) => ({ label: from, from, to: mapped(from, home).slice(HOME.length + 1), project: true, skip: (rel, name) => name === 'node_modules' }));
  for (const [to, names] of Object.entries(SKIP)) {
    items.push({ label: `~/${to}`, from: path.join(home, to), to, skip: (rel) => names.includes(rel) || /(^|\/)logs_\d+\.sqlite/.test(rel) });
  }
  // Claude keeps each folder's chats and memory under the folder's name, which changes
  const renamed = new Map([...new Set(cwds.filter(Boolean).map((c) => path.resolve(c)))].map((c) => [slug(c), slug(mapped(c, home))]));
  const projects = path.join(home, '.claude/projects');
  for (const name of fs.existsSync(projects) ? fs.readdirSync(projects) : []) {
    items.push({ label: `~/.claude/projects/${name}`, from: path.join(projects, name), to: `.claude/projects/${renamed.get(name) || name}`, skip: () => false });
  }
  items.push({ label: FILES.map((f) => `~/${f}`).join(', '), from: home, to: '', only: FILES.filter((f) => fs.existsSync(path.join(home, f))), skip: () => false });
  for (const item of items) item.entries = walk(item.from, item.skip, item.only, skipped);
  return { roots, items: items.filter((i) => i.entries.length), skipped, pairs: [...roots.map((r) => [r, mapped(r, home)]), [home, HOME]] };
}

export const sizeOf = (items) => items.reduce((n, i) => n + i.entries.reduce((m, e) => m + (e.size || 0), 0), 0);
export const filesOf = (items) => items.reduce((n, i) => n + i.entries.filter((e) => !e.dir).length, 0);

// ---- the workspace, reached by whatever runs a command in it (docker exec; a test runs them here) ----

const collect = (child, input) => new Promise((resolve, reject) => {
  const out = [];
  let err = '';
  child.stdout.on('data', (d) => out.push(d));
  child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
  child.stdin.on('error', () => {});
  child.on('error', reject).on('close', (code) => (code ? reject(new Error(err.trim() || `a command ended with ${code}`)) : resolve(Buffer.concat(out).toString('utf8'))));
  if (input === null) return; // the caller feeds it
  child.stdin.end(input);
});

export function target(exec, root) {
  const sh = (script, args = [], input = '') => collect(exec(['sh', '-c', `cd "$1" || exit 1; shift; ${script}`, 'sh', root, ...args]), input);
  return {
    sh,
    // tar on the server into tar in the workspace, of exactly the entries that were counted
    async send(from, entries, to) {
      const out = exec(['sh', '-c', 'mkdir -p "$1/$2" && tar -xf - -C "$1/$2" --no-same-owner', 'sh', root, to]);
      const tar = spawn('tar', ['-C', from, '--null', '--no-recursion', '--verbatim-files-from', '-cf', '-', '-T', '-'], { stdio: ['pipe', 'pipe', 'pipe'] });
      tar.stdin.on('error', () => {});
      tar.stdin.end(entries.map((e) => `./${e.rel}\0`).join(''));
      tar.stdout.pipe(out.stdin);
      await Promise.all([collect(tar, null).catch((e) => { out.kill(); throw new Error(`reading ${from}: ${e.message}`); }), collect(out, null)]);
    },
    // which of the files are not there as they were
    async missing(to, entries) {
      const files = entries.filter((e) => !e.dir);
      if (!files.length) return [];
      const got = (await sh('cd "$1" && xargs -0 sh -c \'for f; do if [ -L "$f" ]; then echo link; elif [ -f "$f" ]; then stat -c %s -- "$f"; else echo none; fi; done\' sh', [to || '.'], files.map((e) => `${e.rel}\0`).join(''))).split('\n');
      return files.filter((e, i) => got[i] !== (e.size === null ? 'link' : String(e.size))).map((e) => e.rel);
    },
    exists: async (to) => (await sh('if [ -e "$1" ]; then echo yes; fi', [to])).startsWith('yes'),
    aside: (to, into) => sh('mkdir -p "$(dirname "$2/$1")" && mv "$1" "$2/$1"', [to, into]),
    remove: (to) => sh('rm -rf -- "$1"', [to]),
    empty: async () => !(await sh('ls -A | head -n 1')).trim(),
    async backup(file) {
      const child = exec(['sh', '-c', 'cd "$1" && tar -czf - .', 'sh', root]);
      const out = fs.createWriteStream(file, { mode: 0o600 });
      child.stdout.pipe(out);
      let err = '';
      child.stderr.on('data', (d) => { err = (err + d).slice(-500); });
      await new Promise((resolve, reject) => child.on('error', reject).on('close', (code) => (code ? reject(new Error(`backing up the workspace: ${err}`)) : out.end(resolve))));
    },
    // settings files and git's pointers name the server's folders
    async repoint(roots, pairs) {
      const found = roots.length ? (await sh('for d; do if [ -d "$d" ]; then find "$d" \\( -name .git -type f \\) -o -path "*/.git/worktrees/*/gitdir"; fi; done', roots)).split('\n').filter(Boolean) : [];
      for (const file of [...SETTINGS, ...found]) {
        if (!(await sh('if [ -f "$1" ] && [ ! -L "$1" ]; then echo yes; fi', [file])).startsWith('yes')) continue;
        const was = await sh('cat -- "$1"', [file]), now = rewrite(was, pairs);
        if (now !== was) await sh('cat > "$1"', [file], now);
      }
    },
  };
}

// ---- the database, as its owner ----

const TABLES = ['projects', 'open_chats', 'schedules', 'tickets'];
const ACTIVE = ['queued', 'preparing', 'checking', 'waiting', 'quiet', 'deploying'];
const stepRuns = (s) => s && (['running', 'asking'].includes(s.state) || (s.open || []).some(stepRuns));

async function connected(url, work) {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { return await work(async (sql, values) => (await client.query(sql, values)).rows); } finally { await client.end(); }
}

async function read(query) {
  const [owner] = await query('select * from homebot_first_owner()');
  if (!owner) throw new Error('There is no account yet. Sign in to Homebot once, to make yours, then run this again.');
  const [{ people, kept }] = await query('select * from homebot_host_workspace()');
  const rows = {};
  for (const table of TABLES) rows[table] = await query(`select id, body from ${table}`);
  const chats = await query('select key, cwd, user_id from chats');
  const cwds = [];
  for (const table of TABLES) for (const r of rows[table]) mapCwds(r.body, (c) => (cwds.push(c), c));
  cwds.push(...chats.map((c) => c.cwd).filter(Boolean));
  const pipelines = await query('select body from pipelines');
  const runs = await query('select body from pipeline_runs');
  return { owner: { org: owner.org_id, user: owner.user_id }, people, kept, rows, chats, cwds, pipelines, runs };
}

const counts = (query) => query(`select ${['projects', 'open_chats', 'chats', 'items', 'schedules', 'tickets', 'apps', 'secrets']
  .map((t) => `(select count(*)::int from ${t}) as ${t}`).join(', ')}`).then((r) => r[0]);

// ---- what must not be under way ----

const ask = (port, key) => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port, path: '/api/busy', headers: { authorization: `Bearer ${key}` }, agent: false, timeout: 5000 }, (res) => {
    let body = '';
    res.setEncoding('utf8').on('data', (d) => { body += d; }).on('end', () => { try { resolve({ working: JSON.parse(body).working || [] }); } catch { resolve({ working: [] }); } });
  });
  req.on('timeout', () => req.destroy(Object.assign(new Error('slow'), { code: 'SLOW' })));
  req.on('error', (e) => resolve(e.code === 'ECONNREFUSED' ? null : { working: [] }));
});

function unfinished(found) {
  const tickets = found.rows.tickets.map((r) => r.body).filter((t) => !t.stopped && Object.values(t.steps || {}).some(stepRuns));
  const runs = found.runs.map((r) => r.body).filter((r) => ACTIVE.includes(r.state));
  return [
    ...tickets.map((t) => `ticket #${t.n} “${t.title}” is running (wait for it, or stop it)`),
    ...(runs.length ? [`${runs.length} pipeline run(s) are not finished (finish or stop them)`] : []),
  ];
}

async function quiet({ port, key }, found) {
  const service = await ask(port, key);
  const why = [
    ...(service?.working.length ? [`${service.working.length} chat(s) are working: ${service.working.slice(0, 5).join(', ')}`] : []),
    ...unfinished(found),
  ];
  if (why.length) throw new Error(`Not now:\n  ${why.join('\n  ')}`);
  if (service) throw new Error('The agent service is running. Nothing is working in it, so stop it (systemctl --user stop homebot-agents), then run this again.');
}

// ---- the three commands ----

const lost = (found, planned, server = process.env.HOMEBOT_SERVER_PIPELINE) => [
  ...planned.skipped,
  ...found.pipelines.filter((p) => !p.body.project || p.body.project !== server).flatMap((p) => (p.body.steps || []).filter((s) => /\b(docker|systemctl|sudo)\b/.test(s.command || '')).map((s) => `pipeline step “${s.name || s.command}” needs the server itself, which a workspace does not have`)),
  'node_modules folders (install again in the workspace)',
  'SSH keys, the GitHub CLI sign-in (run gh auth login in a workspace terminal) and programs you installed on the server',
  'hooks and MCP servers that run a program or name a folder that only the server has',
  'open terminals and what runs in them; folders trusted for OpenCode (trust them again)',
];

function paths(o) {
  const state = o.state, marker = path.join(state, 'upgrade.json');
  const note = () => { try { return JSON.parse(fs.readFileSync(marker, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; return {}; } };
  const keep = (value) => { fs.writeFileSync(`${marker}.tmp`, JSON.stringify(value, null, 2), { mode: 0o600 }); fs.renameSync(`${marker}.tmp`, marker); };
  return { note, keep };
}

export async function check(o) {
  const found = await connected(o.url, read);
  const planned = plan({ home: o.home, state: o.state, cwds: found.cwds });
  const bytes = sizeOf(planned.items);
  o.log(`This would copy into your workspace (${(bytes / GB).toFixed(2)} GB, ${filesOf(planned.items)} files):`);
  for (const i of planned.items) if (!i.label.startsWith('~/.claude/projects/')) o.log(`  ${i.label} → ~/${i.to}`);
  o.log(`  ${planned.items.filter((i) => i.label.startsWith('~/.claude/projects/')).length} folders of Claude chats and memory`);
  o.log(`Needed: about ${(bytes / GB).toFixed(1)} GB where Docker keeps volumes, and as much again at most for the backup. Free: ${free(o).map((f) => `${(f.bytes / GB).toFixed(0)} GB on ${f.at}`).join(', ')}.`);
  o.log('Apps, and everything in Homebot’s database, stay where they are.');
  o.log('Will not carry over:');
  for (const line of lost(found, planned)) o.log(`  - ${line}`);
  o.log(found.kept === false ? 'The host workspace is already off.' : 'Nothing was changed. To do it: stop the agent service, then run this with “run”.');
  return { found, planned, bytes };
}

const free = (o) => [o.docker, o.state].map((dir) => {
  for (let at = dir; ; at = path.dirname(at)) {
    try { const s = fs.statfsSync(at); return { at: dir, bytes: s.bavail * s.bsize }; } catch (e) { if (at === path.dirname(at)) throw e; }
  }
});

async function record(o, action, owner, what) {
  const db = createDb(o.url);
  try { await createAudit(db)({ action, actor: 'server', org: owner.org, user: owner.user, target: what }); } finally { await db.close(); }
}

export async function run(o) {
  const db = createDb(o.url);
  try { await moveIn(db, o.state); } finally { await db.close(); } // what the service had not taken in yet
  const found = await connected(o.url, read);
  if (found.kept === false) return o.log('The host workspace is already off: nothing to do. (To copy the server’s files into your workspace after all, run “back” first.)');
  if (found.people > 1) throw new Error('More than one person has an account, so this is not a one-person Homebot.');
  await quiet(o, found);
  const planned = plan({ home: o.home, state: o.state, cwds: found.cwds });
  const bytes = sizeOf(planned.items);
  for (const f of free(o)) if (f.bytes < bytes + GB) throw new Error(`Not enough room on ${f.at}: ${(bytes / GB).toFixed(1)} GB to copy and ${(f.bytes / GB).toFixed(1)} GB free.`);

  const { note, keep } = paths(o);
  const before = note();
  // the workspace first: without Docker, its image or gVisor this fails before anything is done
  const space = await o.workspace(found.owner, Math.max(10, Math.ceil((bytes * 2) / GB)));
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backups = path.join(o.state, 'backups'), dir = path.join(backups, `upgrade-${stamp}`);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    o.log(`Backing up to ${dir} …`);
    await o.backup(dir);
    if (!await space.files.empty()) await space.files.backup(path.join(dir, 'workspace.tgz'));

    // interrupted: what this command itself began to copy is made again; what was there before is set aside
    const begun = new Set(before.phase === 'copying' ? before.begun : []);
    const aside = before.phase === 'copying' ? before.aside : `before-upgrade-${stamp}`;
    const progress = { phase: 'copying', begun: [...begun], aside, backup: dir };
    keep(progress);
    for (const item of planned.items) {
      o.log(`Copying ${item.label} …`);
      if (item.project) {
        if (begun.has(item.to)) await space.files.remove(item.to);
        else if (await space.files.exists(item.to)) await space.files.aside(item.to, aside);
        keep({ ...progress, begun: [...begun.add(item.to)] });
      }
      await space.files.send(item.from, item.entries, item.to);
      const missing = await space.files.missing(item.to, item.entries);
      if (missing.length) throw new Error(`${missing.length} file(s) of ${item.label} did not arrive as they were, for example ${missing[0]}. Nothing was switched; run this again.`);
    }
    await space.files.repoint(planned.roots.map((r) => mapped(r, o.home).slice(HOME.length + 1)), planned.pairs);
    o.log(`Checked: all ${filesOf(planned.items)} files are in the workspace.`);

    // the switch: one transaction, after what the way back needs is on disk
    const was = {}, away = [];
    const move = (id) => (cwd) => {
      const to = mapped(path.resolve(cwd), o.home);
      if (unmapped(to, o.home) !== cwd) (was[id] ||= {})[to] = cwd;
      return to;
    };
    const counted = await connected(o.url, async (query) => {
      const had = await counts(query);
      const changes = [];
      for (const table of TABLES) {
        for (const r of found.rows[table]) {
          // made in a workspace, so its folder is already the workspace's (back leaves it alone too)
          if (table === 'tickets' && r.body.away) continue;
          const to = move(`${table}:${r.id}`), body = mapCwds(r.body, to, to);
          // a ticket's folder says where it was made, and only there is it worked on
          if (table === 'tickets' && body.branch && !body.away) { Object.assign(body, { away: true, holder: body.startedBy || found.owner.user }); away.push(r.id); }
          // what was made before accounts is the owner's: a workspace has to know whose
          if (['open_chats', 'schedules'].includes(table) && !body.by) body.by = found.owner.user;
          changes.push([`update ${table} set body = $2 where id = $1`, [r.id, JSON.stringify(body)]]);
        }
      }
      for (const c of found.chats) changes.push(['update chats set cwd = $2, user_id = coalesce(user_id, $3) where key = $1', [c.key, c.cwd && move(`chats:${c.key}`)(c.cwd), found.owner.user]]);
      keep({ phase: 'switching', was, away, backup: dir, home: o.home });
      await query('begin');
      try {
        for (const [sql, values] of changes) await query(sql, values);
        await query('update orgs set host_workspace = false where id = $1', [found.owner.org]);
        const now = await counts(query);
        const differs = Object.keys(had).filter((t) => had[t] !== now[t]);
        if (differs.length) throw new Error(`The counts of ${differs.join(', ')} changed. Nothing was switched.`);
        await query('commit');
      } catch (e) { await query('rollback'); throw e; }
      return had;
    });
    keep({ phase: 'done', was, away, backup: dir, home: o.home });
    await record(o, 'host.off', found.owner, `files=${filesOf(planned.items)}`);
    o.log(`Done: ${counted.projects} projects, ${counted.chats} chats, ${counted.tickets} tickets, ${counted.schedules} scheduled messages and ${counted.apps} apps, all still there.`);
    o.log(`${o.project ? '' : 'Start the agent service again. '}The originals on the server were left as they were.`);
    for (const line of lost(found, planned, o.project)) o.log(`Not carried over: ${line}`);
  } finally { space.done(); }
}

// quoted as JSON, so nothing in them reaches the terminal as more than text
const shown = (text) => JSON.stringify(String(text)).replace(/[\x7f-\x9f]/g, '?');
async function hostCommands(query) {
  const bodies = async (table) => (await query(`select body from ${table}`)).map((r) => r.body);
  return [
    ...(await bodies('pipelines')).flatMap((p) => (p.steps || []).map((s) => `pipeline step ${shown(s.name)}: ${shown(s.command)}`)),
    ...(await bodies('pipeline_runs')).filter((r) => ACTIVE.includes(r.state)).flatMap((r) => (r.steps || []).map((s) => `unfinished run, step ${shown(s.name)}: ${shown(s.command)}`)),
    ...(await bodies('projects')).filter((p) => p.test).map((p) => `test command of ${shown(p.label)}: ${shown(p.test)}`),
    ...(await bodies('workflows')).map((w) => `workflow ${shown(w.name)} (its steps tell agents what to run)`),
    ...(await bodies('schedules')).map((s) => `scheduled message: ${shown(String(s.text).slice(0, 200))}`),
  ];
}

export async function back(o) {
  const found = await connected(o.url, read);
  if (found.kept !== false) { forget(o); return o.log('The host workspace is already on: nothing to do.'); }
  if (found.people > 1) throw new Error('More than one person has an account. Whatever runs on the server can read everything, so remove the others first.');
  // going back inside `move`: what it stopped itself is picked up again by the next start
  await quiet(o, o.goingBack ? { rows: { tickets: [] }, runs: [] } : found);
  // what would now run with the owner's rights is listed first
  const commands = await connected(o.url, async (query) => ((await query('select count(*)::int as n from users'))[0].n > 1 ? hostCommands(query) : []));
  if (commands.length && !o.confirmed) {
    o.log('Others have had accounts here. These would run on the server itself, whoever wrote them:');
    for (const line of commands) o.log(`  - ${line}`);
    throw new Error('Read them, remove in Homebot what you do not want, then run this again with --commands-read.');
  }
  const { note, keep } = paths(o);
  const { was = {}, away = [] } = note();
  const move = (id) => (cwd) => was[id]?.[cwd] || unmapped(cwd, o.home);
  await connected(o.url, async (query) => {
    await query('begin');
    try {
      for (const table of TABLES) {
        for (const r of found.rows[table]) {
          // a ticket begun in a workspace has its folder only there
          if (table === 'tickets' && r.body.away && !away.includes(r.id)) continue;
          const to = move(`${table}:${r.id}`), body = mapCwds(r.body, to, to);
          if (table === 'tickets' && away.includes(r.id)) { delete body.away; delete body.holder; }
          await query(`update ${table} set body = $2 where id = $1`, [r.id, JSON.stringify(body)]);
        }
      }
      for (const c of found.chats) if (c.cwd) await query('update chats set cwd = $2 where key = $1', [c.key, move(`chats:${c.key}`)(c.cwd)]);
      await query('update orgs set host_workspace = true where id = $1', [found.owner.org]);
      await query('commit');
    } catch (e) { await query('rollback'); throw e; }
  });
  keep({ ...note(), phase: 'back' });
  await record(o, 'host.keep', found.owner, 'the host workspace is on again');
  forget(o);
  o.log(`The host workspace is on again${o.goingBack ? '' : ': start the agent service'}. Invitations are refused while it is.`);
  o.log('What was done in the workspace since the upgrade stays in the workspace, which is kept.');
}

// ---- the one command: check, then do all of it in a job of its own ----

const SETTING = 'HOMEBOT_SERVER_PIPELINE';
const SET_LINE = new RegExp(`^[ \\t]*(?:export[ \\t]+)?${SETTING}=.*$`, 'm');

// The setting's line in agents.env, as it was. With `line`, that line takes its place (null: none); nothing else in the
// file changes, and it keeps its mode
export function envLine(file, line) {
  const real = fs.realpathSync(file), text = fs.readFileSync(real, 'utf8');
  const was = text.match(SET_LINE)?.[0] ?? null;
  if (line === undefined || line === was) return was;
  const next = was === null ? `${text}${text && !text.endsWith('\n') ? '\n' : ''}${line}\n`
    : line === null ? text.replace(new RegExp(`${SET_LINE.source}\\n?`, 'm'), '') : text.replace(SET_LINE, () => line);
  fs.writeFileSync(`${real}.tmp`, next);
  fs.chmodSync(`${real}.tmp`, fs.statSync(real).mode & 0o777);
  fs.renameSync(`${real}.tmp`, real);
  return was;
}
const valueOf = (line) => line?.slice(line.indexOf('=') + 1).trim().replace(/^(["'])(.*)\1$/, '$2') || '';

// what `move` has begun: { ours: the switch is its own, done, line: the setting's line before it, if it changed it }
const moveFile = (o) => path.join(o.state, 'move.json');
function moveNote(o) {
  try { return JSON.parse(fs.readFileSync(moveFile(o), 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; return {}; }
}
const keepMove = (o, value) => fs.writeFileSync(moveFile(o), JSON.stringify(value), { mode: 0o600 });
// takes out what `move` put in
function forget(o) {
  const note = moveNote(o);
  if ('line' in note) envLine(o.envFile, note.line);
  fs.rmSync(moveFile(o), { force: true });
}

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

// Everything that is in the way, at once. Changes nothing
export async function preflight(o) {
  const found = await connected(o.url, read), note = moveNote(o);
  if (found.kept === false && (!note.ours || note.done)) return { moved: true };
  // cut off before: the service may be stopped, and is started again at the end
  const resumed = note.ours && !note.done;
  const planned = plan({ home: o.home, state: o.state, cwds: found.cwds });
  const why = unfinished(found);
  if (real(o.service.dir()) !== real(path.join(o.repo, 'agents'))) why.push(`run this in the folder homebot-agents runs from (${o.service.dir()}), not in ${o.repo}`);
  if (!o.runtimes().includes(o.runtime)) why.push(`Docker has no runtime called ${o.runtime}. Install gVisor (runsc) as the guide says, or set HOMEBOT_WORKSPACE_RUNTIME=runc in agents.env on purpose`);
  if (!o.lingers()) why.push('your services stop when you sign out, and the move with them: run loginctl enable-linger');
  if (found.people > 1) why.push('more than one person has an account, so this is not a one-person Homebot');
  if (found.kept !== false) {
    const bytes = sizeOf(planned.items);
    for (const f of free(o)) if (f.bytes < bytes + GB) why.push(`not enough room on ${f.at}: ${(bytes / GB).toFixed(1)} GB to copy and ${(f.bytes / GB).toFixed(1)} GB free`);
  }
  if (!resumed && !await o.healthy()) why.push('Homebot is not healthy now (see Status)');

  // the project whose folder the service runs from: its pipeline stays on the server. (Its folder is a workspace's once switched)
  let own = found.rows.projects.filter((p) => p.body.cwd && !p.body.team && real(unmapped(p.body.cwd, o.home)) === real(o.repo)).map((p) => p.id);
  const set = valueOf(envLine(o.envFile));
  if (own.length > 1) own = own.filter((id) => (set ? id === set : found.pipelines.some((p) => p.body.project === id)));
  if (set && !own.includes(set)) why.push(`agents.env already has ${SETTING}=${set}, which is not the project of ${o.repo}. Take that line out`);
  else if (own.length !== 1) why.push(`${own.length ? 'More than one' : 'No'} project of yours has the folder ${o.repo}. Homebot’s pipeline has to belong to exactly one, that is not a team’s`);
  else if (!/^[\w-]+$/.test(own[0])) why.push(`the project’s id (${own[0]}) cannot be written to agents.env`);
  if (why.length) throw new Error(`Not now:\n  ${why.join('\n  ')}`);
  return { found, planned, project: own[0] };
}

export async function move(o) {
  const { moved, found, planned, project } = await preflight(o);
  if (moved) return o.log('The host workspace is already off: nothing to move.');
  o.log('Will not carry over:');
  for (const line of lost(found, planned, project)) o.log(`  - ${line}`);
  const log = o.startJob();
  o.log(`The move is under way as a job of its own: losing this connection does not stop it.\nFollow it: tail -f ${log}\nIts last line starts with RESULT:. Homebot is away for part of it.`);
}

const oneLine = (e) => e.message.replace(/\s*\n\s*/g, '; ');

async function arrived(o, had, owner, project) {
  await waitHealthy(o);
  const now = await connected(o.url, counts);
  const fewer = ['projects', 'open_chats', 'chats', 'tickets'].filter((t) => now[t] < had[t]);
  if (fewer.length) throw new Error(`There are fewer ${fewer.join(', ')} than before.`);
  const space = await o.workspace(owner);
  try {
    if ((await space.files.sh('echo ok')).trim() !== 'ok') throw new Error('A command in the workspace does not answer.');
  } finally { space.done(); }
  if (o.service.env(SETTING) !== project) throw new Error(`The agent service did not start with ${SETTING}=${project}, so the pipeline is not on the server.`);
  o.log(`Checked: ${now.projects} projects, ${now.chats} chats, ${now.tickets} tickets, a command in the workspace, and the pipeline of “${project}” on the server.`);
}

// the job: true when Homebot is moved. Its last line starts with RESULT:
export async function moveJob(o) {
  let ready;
  try {
    ready = await preflight(o);
    if (ready.moved) { o.log('RESULT: the host workspace is already off: nothing to move.'); return true; }
    await waitQuiet(o);
    ready = await preflight(o); // what was started while waiting
  } catch (e) { o.log(`RESULT: nothing was changed. ${oneLine(e)}`); return false; }
  const { found: { owner }, project } = ready;
  try {
    keepMove(o, { ...moveNote(o), ours: true, done: false });
    o.log('Stopping the agent service …');
    o.service.stop();
    const had = await connected(o.url, counts);
    await run({ ...o, project });
    const line = envLine(o.envFile);
    if (valueOf(line) !== project) {
      const note = moveNote(o);
      keepMove(o, 'line' in note ? note : { ...note, line }); // noted first, so that it can always be taken out
      envLine(o.envFile, `${SETTING}=${project}`);
    }
    o.log('Starting the agent service …');
    o.service.start();
    await arrived(o, had, owner, project);
    keepMove(o, { ...moveNote(o), done: true });
    o.log('RESULT: moved. Homebot is in your workspace and its own pipeline stays on the server. In a workspace terminal: gh auth login, then npm ci in your projects; connect your agent accounts under Account.');
    return true;
  } catch (e) {
    o.log(`The move failed: ${e.message}\nGoing back …`);
    try {
      o.service.stop();
      await back({ ...o, confirmed: true, goingBack: true }); // what would run on the server did so until just now
      o.service.start();
      await waitHealthy(o);
      o.log(`RESULT: the move failed, and Homebot is back as it was. ${oneLine(e)}`);
    } catch (again) {
      try { o.service.start(); } catch {}
      o.log(`RESULT: the move failed (${oneLine(e)}) and going back failed too: ${oneLine(again)} Fix that, then: systemctl --user stop homebot-agents; run agents/upgrade.js back; start it again. Backups are in ${path.join(o.state, 'backups')}.`);
    }
    return false;
  }
}

// ---- on the real server ----

const container = (env) => env.HOMEBOT_DB_CONTAINER || env.DB_NAME || 'homebot-db';

// pg_dump from this server, else from the database's container
export function dump(url, file, env = process.env) {
  const at = new URL(url);
  const here = (cmd) => { try { execFileSync(cmd, ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } };
  const local = here('pg_dump') && here('pg_restore');
  const out = fs.openSync(file, 'w', 0o600);
  try {
    const bare = withoutPassword(url, env);
    if (local) execFileSync('pg_dump', ['-Fc', bare.url], { stdio: ['ignore', out, 'inherit'], env: bare.env });
    else execFileSync('docker', ['exec', container(env), 'pg_dump', '-Fc', '-U', decodeURIComponent(at.username), at.pathname.slice(1)], { stdio: ['ignore', out, 'inherit'] });
  } finally { fs.closeSync(out); }
  const input = fs.openSync(file, 'r'); // read back: a backup that cannot be read is none
  try { execFileSync(local ? 'pg_restore' : 'docker', local ? ['--list'] : ['exec', '-i', container(env), 'pg_restore', '--list'], { stdio: [input, 'ignore', 'inherit'] }); } finally { fs.closeSync(input); }
}

// the database, Homebot's own folder, .env and the version in use
export function backup({ url, state, repo, env }, dir) {
  dump(url, path.join(dir, 'database.dump'), env);
  const tgz = path.join(dir, 'config.tgz');
  execFileSync('tar', ['-czf', tgz, '--exclude=./backups', '-C', state, '.'], { stdio: ['ignore', 'ignore', 'inherit'] });
  execFileSync('tar', ['-tzf', tgz], { stdio: ['ignore', 'ignore', 'inherit'] });
  fs.chmodSync(tgz, 0o600);
  const dotenv = path.join(repo, '.env');
  if (fs.existsSync(dotenv)) { fs.copyFileSync(dotenv, path.join(dir, 'env')); fs.chmodSync(path.join(dir, 'env'), 0o600); }
  let version = 'unknown';
  try { version = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  fs.writeFileSync(path.join(dir, 'version'), `${version}\n`);
}

// the owner's workspace, made (or given more room) and kept awake while the copy goes on
export function workspaceOf({ prefix = process.env.HOMEBOT_WORKSPACE_PREFIX || 'homebot-ws', manager = managerClient() } = {}) {
  return async (who, diskGb) => {
    const { id } = createPlaces({ isolated: true, secret: 'upgrade', manager }).of(who);
    if (diskGb) await manager('workspace.make', { id, limits: { diskGb } });
    await manager('workspace.start', { id });
    const awake = setInterval(() => manager('workspace.start', { id }).catch(() => {}), 5 * 60_000);
    const exec = (args) => spawn('docker', ['exec', '-i', '--user', `${UID}:${UID}`, `${prefix}-${id}`, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    return { files: target(exec, HOME), done: () => clearInterval(awake) };
  };
}

// systemd and Docker as `move` uses them. The names are settable, so that a trial cannot stop the live services
function server(env, state, repo) {
  const unit = env.HOMEBOT_AGENTS_UNIT || 'homebot-agents', job = env.HOMEBOT_MOVE_UNIT || 'homebot-move';
  const envFile = path.resolve(env.HOMEBOT_ENV_FILE || path.join(state, 'agents.env'));
  const out = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
  const show = (property) => out('systemctl', ['--user', 'show', '-p', property, '--value', unit]);
  return {
    repo, envFile,
    runtime: env.HOMEBOT_WORKSPACE_RUNTIME || 'runsc',
    runtimes: () => out('docker', ['info', '-f', '{{range $name, $r := .Runtimes}}{{$name}} {{end}}']).split(/\s+/),
    lingers: () => out('loginctl', ['show-user', os.userInfo().username, '-p', 'Linger', '--value']) === 'yes',
    service: {
      dir: () => show('WorkingDirectory'),
      stop: () => out('systemctl', ['--user', 'stop', unit]),
      start: () => out('systemctl', ['--user', 'start', unit]),
      env: (name) => fs.readFileSync(`/proc/${Number(show('MainPID'))}/environ`, 'utf8').split('\0').find((v) => v.startsWith(`${name}=`))?.slice(name.length + 1) || '',
    },
    startJob() {
      const log = path.join(state, `move-${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
      fs.writeFileSync(log, '', { mode: 0o600 });
      const passed = ['PATH', 'HOME', 'HOMEBOT_AGENTS_UNIT', 'HOMEBOT_MOVE_UNIT', 'HOMEBOT_ENV_FILE'].filter((k) => env[k]).map((k) => `--setenv=${k}=${env[k]}`);
      out('systemd-run', ['--user', '--quiet', '--collect', `--unit=${job}`, `--working-directory=${repo}`, ...passed, '-p', `StandardOutput=append:${log}`, '-p', `StandardError=append:${log}`,
        process.execPath, `--env-file=${envFile}`, path.join(repo, 'agents/upgrade.js'), 'move-job']);
      return log;
    },
  };
}

export function options(env = process.env) {
  const url = env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Run it with --env-file="$HOME/.config/homebot/agents.env".');
  const home = os.homedir(), state = path.dirname(env.AGENTS_STATE || path.join(home, '.config/homebot/workspace.json'));
  const repo = fileURLToPath(new URL('..', import.meta.url));
  let docker = '/var/lib/docker';
  try { docker = execFileSync('docker', ['info', '-f', '{{.DockerRootDir}}'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || docker; } catch {}
  return { url, home, state, docker, port: Number(env.AGENTS_PORT) || 7690, key: env.AGENTS_KEY || '', log: console.log,
    backup: (dir) => backup({ url, state, repo, env }, dir), workspace: workspaceOf(), ...probes(env), ...server(env, state, repo) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const command = { undefined: check, check, run, back, move, 'move-job': moveJob }[process.argv[2]];
  try {
    if (!command) throw new Error('usage: node agents/upgrade.js [check|move|run|back [--commands-read]]');
    if (await command({ ...options(), confirmed: process.argv.includes('--commands-read') }) === false) process.exit(1);
  } catch (e) { console.error(e.message); process.exit(1); }
}
