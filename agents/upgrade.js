// Moves a one-person Homebot out of the host workspace into its owner's own workspace, and back. Stop the agent
// service first (the workspace manager keeps running). On the server, from the repository:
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

// every folder, file and link under `dir`, relative to it. `skip(relative, name)` leaves one out, with what is in it
export function walk(dir, skip = () => false, only = null) {
  const found = [];
  const look = (rel) => {
    for (const name of rel ? fs.readdirSync(path.join(dir, rel)) : only || fs.readdirSync(dir)) {
      const at = rel ? `${rel}/${name}` : name;
      if (skip(at, name)) continue;
      let stat;
      try { stat = fs.lstatSync(path.join(dir, at)); } catch (e) { if (e.code === 'ENOENT') continue; throw e; }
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

export function plan({ home, state, cwds }) {
  const skipped = [], wanted = new Set();
  const own = [state, ...Object.keys(SKIP).map((d) => path.join(home, d))];
  const add = (cwd) => {
    if (!cwd || !path.isAbsolute(cwd)) return;
    const at = path.resolve(cwd);
    if (within(home, at)) return skipped.push(`${at}: the whole home folder (or above it) is not copied; only what is set up in it`);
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
  for (const item of items) item.entries = walk(item.from, item.skip, item.only);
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
      const found = roots.length ? (await sh('for d; do find "$d" \\( -name .git -type f \\) -o -path "*/.git/worktrees/*/gitdir"; done', roots)).split('\n').filter(Boolean) : [];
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

async function quiet({ port, key }, found) {
  const service = await ask(port, key);
  const tickets = found.rows.tickets.map((r) => r.body).filter((t) => !t.stopped && Object.values(t.steps || {}).some(stepRuns));
  const runs = found.runs.map((r) => r.body).filter((r) => ACTIVE.includes(r.state));
  const why = [
    ...(service?.working.length ? [`${service.working.length} chat(s) are working: ${service.working.slice(0, 5).join(', ')}`] : []),
    ...tickets.map((t) => `ticket #${t.n} “${t.title}” is running (wait for it, or stop it)`),
    ...(runs.length ? [`${runs.length} pipeline run(s) are not finished (finish or stop them)`] : []),
  ];
  if (why.length) throw new Error(`Not now:\n  ${why.join('\n  ')}`);
  if (service) throw new Error('The agent service is running. Nothing is working in it, so stop it (systemctl --user stop homebot-agents), then run this again.');
}

// ---- the three commands ----

const lost = (found, planned) => [
  ...planned.skipped,
  ...found.pipelines.filter((p) => !p.body.project || p.body.project !== process.env.HOMEBOT_SERVER_PIPELINE).flatMap((p) => (p.body.steps || []).filter((s) => /\b(docker|systemctl|sudo)\b/.test(s.command || '')).map((s) => `pipeline step “${s.name || s.command}” needs the server itself, which a workspace does not have`)),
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
    o.log('Start the agent service again. The originals on the server were left as they were.');
    for (const line of lost(found, planned)) o.log(`Not carried over: ${line}`);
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
  if (found.kept !== false) return o.log('The host workspace is already on: nothing to do.');
  if (found.people > 1) throw new Error('More than one person has an account. Whatever runs on the server can read everything, so remove the others first.');
  await quiet(o, found);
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
  o.log('The host workspace is on again: start the agent service. Invitations are refused while it is.');
  o.log('What was done in the workspace since the upgrade stays in the workspace, which is kept.');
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
    await manager('workspace.make', { id, limits: { diskGb } });
    await manager('workspace.start', { id });
    const awake = setInterval(() => manager('workspace.start', { id }).catch(() => {}), 5 * 60_000);
    const exec = (args) => spawn('docker', ['exec', '-i', '--user', `${UID}:${UID}`, `${prefix}-${id}`, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    return { files: target(exec, HOME), done: () => clearInterval(awake) };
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
    backup: (dir) => backup({ url, state, repo, env }, dir), workspace: workspaceOf() };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const command = { undefined: check, check, run, back }[process.argv[2]];
  try {
    if (!command) throw new Error('usage: node agents/upgrade.js [check|run|back [--commands-read]]');
    await command({ ...options(), confirmed: process.argv.includes('--commands-read') });
  } catch (e) { console.error(e.message); process.exit(1); }
}
