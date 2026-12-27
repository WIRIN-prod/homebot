// Backups of a whole Homebot, and restoring one into an empty Homebot. Homebot keeps running while it is backed up.
//   node --env-file="$HOME/.config/homebot/agents.env" agents/backup.js                 make a set
//   … agents/backup.js verify <set>                                                     check that one opens
//   … agents/backup.js restore <set>                                                    into an empty Homebot
// A set is a dated folder of encrypted parts: the database, Homebot's own folder, the settings files, uploads, the
// agents' folders and the workspaces' volumes. It is encrypted with a key made from the master key, which is never in
// the set: without that key, kept apart, the set cannot be opened.
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { checkAudit } from './audit-check.js';
import { createAudit } from './audit.js';
import { readLedger } from './data-delete.js';
import { createDb, migrate } from './db.js';
import { keyFile, keyId, keyRing } from './secrets.js';

const MIGRATIONS = new URL('./migrations/', import.meta.url);
const SET = /^homebot-\d{4}-\d\d-\d\dT[\d-]+Z$/;
const KEEP = 14;
// the server user's own folders that hold agents' sign-ins, chats and settings (the host workspace's "home")
const AGENT_PATHS = ['.claude', '.claude.json', '.codex', '.config/opencode', '.local/share/opencode', '.config/tmuxlab', '.gitconfig'];
// .codex/packages is Codex's own program releases, several GB; its installer brings them back
const AGENT_SKIP = ['.codex/packages', '.claude/cache', '.claude/debug', '.claude/shell-snapshots', '.claude/telemetry', '.claude/downloads', '.claude/paste-cache', '.codex/cache', '.codex/log', '.codex/.tmp', '.config/opencode/node_modules', '.local/share/opencode/cache', '.local/share/opencode/log', '.local/share/opencode/bin'];
const DAMAGED = 'The set is damaged';

export const codeVersion = (dir = MIGRATIONS) => Math.max(0, ...fs.readdirSync(dir).map((f) => parseInt(f) || 0));

// ---- the encrypted parts: 12 bytes of iv, the ciphertext, 16 bytes of tag. The part's name is bound in ----

const setKey = (master) => Buffer.from(crypto.hkdfSync('sha256', master, '', 'homebot backup', 32));

export async function seal(key, name, source, sink) {
  const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(name));
  const hash = crypto.createHash('sha256');
  let size = 0;
  await pipeline(source, async function* (chunks) {
    const out = (b) => { hash.update(b); size += b.length; return b; };
    yield out(iv);
    for await (const c of chunks) yield out(cipher.update(c));
    yield out(cipher.final());
    yield out(cipher.getAuthTag());
  }, sink);
  return { size, sha256: hash.digest('hex') };
}

// the plain bytes go to `sink`; the tag is checked at the end, so verify a part before anything acts on it
export async function unseal(key, name, file, sink) {
  const { size } = fs.statSync(file);
  if (size < 28) throw new Error(`${DAMAGED}: ${path.basename(file)} is cut short.`);
  const at = (from, length) => { const b = Buffer.alloc(length), fd = fs.openSync(file, 'r'); try { fs.readSync(fd, b, 0, length, from); } finally { fs.closeSync(fd); } return b; };
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, at(0, 12), { authTagLength: 16 });
  decipher.setAAD(Buffer.from(name));
  decipher.setAuthTag(at(size - 16, 16));
  const body = size === 28 ? [] : fs.createReadStream(file, { start: 12, end: size - 17 });
  await pipeline(body, new Transform({
    transform(c, _, done) { done(null, decipher.update(c)); },
    flush(done) {
      try { done(null, decipher.final()); } catch { done(new Error(`${DAMAGED}: ${path.basename(file)} does not open.`)); }
    },
  }), sink);
}

const nowhere = () => new Writable({ write(c, _, done) { done(); } });
const sha = async (file) => { const hash = crypto.createHash('sha256'); for await (const c of fs.createReadStream(file)) hash.update(c); return hash.digest('hex'); };

// ---- programs ----

// a child's end, with what it said when it failed. `fine` are exit codes that are not failures
const ended = (child, what, fine = [0]) => {
  let err = '';
  child.stderr?.on('data', (d) => { err = (err + d).slice(-1000); });
  const done = new Promise((resolve, reject) => child.on('error', reject)
    .on('close', (code) => (fine.includes(code) ? resolve() : reject(new Error(`${what} failed: ${err.trim() || `exit ${code}`}`)))));
  done.catch(() => {}); // awaited later
  return done;
};

// the password goes to pg_dump and pg_restore in their environment, not on their command line
export function withoutPassword(url, env = process.env) {
  const at = new URL(url), password = at.searchParams.get('password') ?? decodeURIComponent(at.password);
  at.password = '';
  at.searchParams.delete('password');
  return { url: at.href, env: password ? { ...env, PGPASSWORD: password } : env };
}

// pg_dump or pg_restore from this server, else the one in the database's container
export function postgres(url, env = process.env) {
  const at = new URL(url), user = decodeURIComponent(at.username), database = at.pathname.slice(1);
  let local = true;
  try { for (const c of ['pg_dump', 'pg_restore']) execFileSync(c, ['--version'], { stdio: 'ignore' }); } catch { local = false; }
  const box = env.HOMEBOT_DB_CONTAINER || env.DB_NAME || 'homebot-db', bare = withoutPassword(url, env);
  const run = (cmd, args, input) => spawn(local ? cmd : 'docker', local ? args : ['exec', ...(input ? ['-i'] : []), box, cmd, ...args], { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], env: bare.env });
  const to = local ? ['-d', bare.url] : ['-U', user, '-d', database];
  return {
    dump: (snapshot) => run('pg_dump', ['-Fc', `--snapshot=${snapshot}`, ...to]),
    restore: () => run('pg_restore', ['--single-transaction', '--exit-on-error', '--no-owner', ...to], true),
  };
}

// The Docker volumes to keep: every workspace's home, and Prefect's data. What uses one is paused while it is copied,
// so its files (and their databases) are as of one moment.
export function dockerVolumes(env = process.env) {
  const prefix = env.HOMEBOT_WORKSPACE_PREFIX || 'homebot-ws';
  const prefect = env.HOMEBOT_PREFECT_VOLUME || 'homebot-prefect_prefect-data';
  const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const lines = (text) => text.split('\n').filter(Boolean);
  // the workspace image has GNU tar; the database's is there when that one has not been built yet
  const image = () => [env.HOMEBOT_WORKSPACE_IMAGE || 'homebot-workspace:latest', env.HOMEBOT_BACKUP_IMAGE || 'postgres:17-alpine']
    .find((i) => { try { docker('image', 'inspect', i); return true; } catch { return false; } }) || 'postgres:17-alpine';
  const tar = (name, mode, args) => spawn('docker', ['run', '--rm', ...(mode === 'ro' ? [] : ['-i']), '--network', 'none', '--user', '0:0', '--label', 'homebot.backup=copy',
    '-v', `${name}:/volume:${mode}`, '--entrypoint', 'tar', image(), ...args, '-C', '/volume', ...(mode === 'ro' ? ['.'] : [])], { stdio: [mode === 'ro' ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  return {
    async list() {
      let names;
      try { names = lines(docker('volume', 'ls', '-q')); } catch (e) { throw new Error(`Docker does not answer, so the workspaces cannot be copied: ${e.stderr || e.message}`); }
      const workspaces = lines(docker('volume', 'ls', '-q', '--filter', `label=homebot.workspace=${prefix}`));
      return [...workspaces, ...names.filter((n) => n === prefect)].map((name) => {
        const [v] = JSON.parse(docker('volume', 'inspect', name));
        return { name, labels: v.Labels || {}, options: v.Options || {} };
      });
    },
    save(name) {
      const running = lines(docker('ps', '-q', '--filter', `volume=${name}`, '--filter', 'status=running'));
      // --unpause first: a backup that was killed may have left one paused
      for (const id of lines(docker('ps', '-q', '--filter', `volume=${name}`, '--filter', 'status=paused'))) docker('unpause', id);
      if (running.length) docker('pause', ...running);
      const child = tar(name, 'ro', ['-cf', '-']);
      return { stream: child.stdout, done: ended(child, `copying the volume ${name}`), release: () => { if (running.length) docker('unpause', ...running); } };
    },
    exists: async (name) => lines(docker('volume', 'ls', '-q')).includes(name),
    async load({ name, labels, options }) {
      docker('volume', 'create', ...Object.entries(labels).flatMap(([k, v]) => ['--label', `${k}=${v}`]), ...Object.entries(options).flatMap(([k, v]) => ['--opt', `${k}=${v}`]), name);
      const child = tar(name, 'rw', ['-xpf', '-']);
      return { sink: child.stdin, done: ended(child, `restoring the volume ${name}`) };
    },
  };
}

// ---- where things are ----

export function options(env = process.env) {
  const url = env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set. Run it with --env-file="$HOME/.config/homebot/agents.env".');
  const home = os.homedir(), state = path.dirname(env.AGENTS_STATE || path.join(home, '.config/homebot/workspace.json'));
  return {
    url, home, state, repo: fileURLToPath(new URL('..', import.meta.url)),
    target: env.HOMEBOT_BACKUP_DIR || path.join(state, 'backups'), made: !env.HOMEBOT_BACKUP_DIR, // a mounted folder is never made here
    keep: Number(env.HOMEBOT_BACKUP_KEEP) || KEEP,
    uploads: env.AGENTS_UPLOADS || path.join(home, 'homebot-uploads'),
    master: env.HOMEBOT_MASTER_KEY || '', keyFile: keyFile(env),
    port: Number(env.AGENTS_PORT) || 7690,
    pg: postgres(url, env), volumes: dockerVolumes(env), log: console.log,
  };
}

const connected = async (url, work) => {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { return await work(async (sql, values) => (await client.query(sql, values)).rows); } finally { await client.end(); }
};

const counts = async (query) => {
  const tables = (await query("select tablename from pg_tables where schemaname = 'public' order by 1")).map((r) => r.tablename);
  const found = {};
  for (const t of tables) found[t] = (await query(`select count(*)::int as n from "${t}"`))[0].n;
  return found;
};

async function record(url, action, target) {
  const db = createDb(url);
  try {
    const [org] = await db.query('select org_id as org, user_id as user from homebot_first_owner()');
    await createAudit(db)({ action, actor: 'server', org: org?.org, user: org?.user, target });
  } finally { await db.close(); }
}

// without the master key, wherever a settings file names one
const withoutKey = (text) => text.replace(/^[ \t]*(export[ \t]+)?HOMEBOT_MASTER_KEY=.*\n?/gm, '');

// ---- making a set ----

// tar of `names` under `from`. Exit 1 is "a file changed while it was read", which a running Homebot does
function tarOf(from, names, exclude = []) {
  const child = spawn('tar', ['-C', from, '--anchored', ...exclude.map((e) => `--exclude=./${e}`), '--warning=no-file-changed', '--warning=no-file-removed', '-cf', '-', ...(names.length ? names.map((n) => `./${n}`) : ['-T', '/dev/null'])], { stdio: ['ignore', 'pipe', 'pipe'] });
  return { stream: child.stdout, done: ended(child, `copying ${from}`, [0, 1]) };
}

function masterKeys(o) {
  let keys = keyRing({ env: o.master, file: o.keyFile })();
  if (!keys.length) {
    fs.mkdirSync(path.dirname(o.keyFile), { recursive: true, mode: 0o700 });
    fs.writeFileSync(o.keyFile, `${crypto.randomBytes(32).toString('base64')}\n`, { mode: 0o600, flag: 'wx' });
    o.log(`Made a master key: ${o.keyFile}`);
    keys = keyRing({ file: o.keyFile })();
  }
  return keys;
}

async function writeSet(o, dir, key) {
  const parts = [];
  // one part: from a source that may also have to say it ended well
  const part = async (name, from, extra = {}) => {
    const sink = (o.create || ((file) => fs.createWriteStream(file, { mode: 0o600 })))(path.join(dir, `${name}.enc`));
    try {
      const sealed = await seal(key, name, from.stream, sink);
      await from.done;
      parts.push({ name, ...sealed, ...extra });
    } catch (e) {
      from.stream.destroy?.();
      throw e;
    } finally { from.release?.(); }
  };

  // one snapshot for the dump and the counts, so what restore compares is what was dumped
  const found = await connected(o.url, async (query) => {
    await query('begin transaction isolation level repeatable read read only');
    const [{ id: snapshot }] = await query('select pg_export_snapshot() as id');
    const dump = o.pg.dump(snapshot);
    await part('database', { stream: dump.stdout, done: ended(dump, 'pg_dump') });
    const migration = (await query('select coalesce(max(id), 0)::int as n from schema_migrations'))[0].n;
    return { counts: await counts(query), migration, apps: (await query("select to_regclass('apps') as t"))[0].t ? (await query('select id from apps')).map((r) => r.id) : [] };
  });

  const inside = (file) => { const rel = path.relative(o.state, path.resolve(file)); return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : null; };
  if (path.resolve(o.target) === path.resolve(o.state) || (inside(o.target) && inside(o.target) !== 'backups')) throw new Error(`Keep backups outside ${o.state}, or in its "backups" folder.`);
  const exclude = ['backups', 'exports', 'master.key', 'master.key.*', 'agents.env', 'manager.sock', 'pipeline-checkouts', ...(inside(o.keyFile) ? [inside(o.keyFile), `${inside(o.keyFile)}.*`] : [])];
  await part('state', tarOf(o.state, fs.readdirSync(o.state).filter((n) => !exclude.includes(n) && !n.startsWith('master.key') && !n.startsWith('.restore-')), exclude));
  for (const [name, file] of [['agents-env', path.join(o.state, 'agents.env')], ['dot-env', path.join(o.repo, '.env')]]) {
    if (fs.existsSync(file)) await part(name, { stream: [Buffer.from(withoutKey(fs.readFileSync(file, 'utf8')))] });
  }
  if (fs.existsSync(o.uploads)) await part('uploads', tarOf(o.uploads, fs.readdirSync(o.uploads)));
  const own = AGENT_PATHS.filter((p) => fs.existsSync(path.join(o.home, p)));
  if (own.length) await part('agent-folders', tarOf(o.home, own, AGENT_SKIP));
  for (const v of await o.volumes.list()) await part(`volume-${v.name}`, o.volumes.save(v.name), { volume: v });

  // every app the database has must have come along; one removed meanwhile means copying again
  const gone = found.apps.filter((id) => !['webapps', 'apps'].some((d) => fs.existsSync(path.join(o.state, d, id))));
  let commit = 'unknown';
  try { commit = execFileSync('git', ['-C', o.repo, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch {}
  return { gone, manifest: { created: new Date().toISOString(), commit, migration: found.migration, counts: found.counts, parts } };
}

const status = (o, ok) => {
  fs.mkdirSync(o.state, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(o.state, 'backup-status.json'), JSON.stringify({ at: Date.now(), ok }), { mode: 0o600 });
};

export async function backup(o) {
  const started = Date.now();
  let partial;
  try {
    if (o.made) fs.mkdirSync(o.target, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(o.target)) throw new Error(`The backup folder is not there: ${o.target}. Mount it first.`);
    const [master] = masterKeys(o), key = setKey(master);
    const name = `homebot-${new Date().toISOString().replace(/[:.]/g, '-')}`, dir = path.join(o.target, name);
    partial = path.join(o.target, `.partial-${name}`);
    let manifest;
    for (let tries = 1; ; tries += 1) {
      fs.rmSync(partial, { recursive: true, force: true });
      fs.mkdirSync(partial, { mode: 0o700 });
      const made = await writeSet(o, partial, key);
      if (!made.gone.length || tries === 3) { manifest = made.manifest; if (made.gone.length) o.log(`Apps with no folder: ${made.gone.join(', ')}`); break; }
    }
    await seal(key, 'manifest', [Buffer.from(JSON.stringify(manifest))], fs.createWriteStream(path.join(partial, 'manifest.enc'), { mode: 0o600 }));
    fs.writeFileSync(path.join(partial, 'set.json'), JSON.stringify({ key: keyId(master), created: manifest.created }), { mode: 0o600 });
    fs.renameSync(partial, dir);
    status(o, true);
    await record(o.url, 'backup.create', name);
    // only whole sets of ours are counted and removed
    const sets = fs.readdirSync(o.target).filter((n) => SET.test(n) && fs.existsSync(path.join(o.target, n, 'set.json'))).sort();
    for (const old of sets.slice(0, Math.max(0, sets.length - o.keep))) fs.rmSync(path.join(o.target, old), { recursive: true, force: true });
    const bytes = manifest.parts.reduce((n, p) => n + p.size, 0);
    o.log(`Backed up to ${dir}: ${manifest.parts.length} parts, ${(bytes / 1e6).toFixed(1)} MB in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
    o.log(`The set does not hold the master key, and cannot be opened or its secrets read without it. Keep a copy of ${o.master ? 'HOMEBOT_MASTER_KEY' : o.keyFile} somewhere else, apart from the backups.`);
    return dir;
  } catch (e) {
    if (partial) fs.rmSync(partial, { recursive: true, force: true });
    status(o, false);
    if (e.code === 'ENOSPC') throw new Error(`The disk is full, so there is no new backup; the older ones are untouched. (${e.message})`);
    throw e;
  }
}

// ---- opening a set ----

// the manifest, after every part has been checked: nothing is written from a set that does not check out whole
export async function verify(o, dir) {
  let set;
  try { set = JSON.parse(fs.readFileSync(path.join(dir, 'set.json'), 'utf8')); } catch { throw new Error(`${dir} is not a backup set, or its set.json is damaged.`); }
  const master = keyRing({ env: o.master, file: o.keyFile })().find((k) => keyId(k) === set.key);
  if (!master) throw new Error(`Wrong key: this set was made with another master key than ${o.master ? 'HOMEBOT_MASTER_KEY' : o.keyFile}. Put that key there (HOMEBOT_MASTER_KEY_FILE names another file).`);
  const key = setKey(master), plain = [];
  await unseal(key, 'manifest', path.join(dir, 'manifest.enc'), new Writable({ write(c, _, done) { plain.push(c); done(); } }));
  const manifest = JSON.parse(Buffer.concat(plain).toString('utf8'));
  for (const p of manifest.parts) {
    const file = path.join(dir, `${p.name}.enc`);
    if (!fs.existsSync(file)) throw new Error(`${DAMAGED}: ${p.name} is missing.`);
    if (fs.statSync(file).size !== p.size || await sha(file) !== p.sha256) throw new Error(`${DAMAGED}: ${p.name} does not match its checksum.`);
    await unseal(key, p.name, file, nowhere());
  }
  return { manifest, key };
}

// A set is checked and used from a private copy, so what is restored is what was checked
export async function fromCopy(o, dir, work) {
  if (!fs.existsSync(path.join(dir, 'set.json'))) throw new Error(`${dir} is not a backup set, or its set.json is damaged.`);
  fs.mkdirSync(o.state, { recursive: true, mode: 0o700 });
  const copy = fs.mkdtempSync(path.join(o.state, '.restore-'));
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.isFile() && (e.name === 'set.json' || e.name.endsWith('.enc'))) fs.copyFileSync(path.join(dir, e.name), path.join(copy, e.name));
    }
    return await work(copy);
  } finally { fs.rmSync(copy, { recursive: true, force: true }); }
}

// the ledger's lines may be signed with a key from before or after the one that opens this set: the current key file
// and every .old one beside it (rotate-key.js)
export function ledgerKeys(o) {
  const base = o.keyFile.replace(/\.\d{4}-[^/]*\.old$/, ''), folder = path.dirname(base);
  let old = [];
  try { old = fs.readdirSync(folder).filter((n) => n.startsWith(`${path.basename(base)}.`) && n.endsWith('.old')).map((n) => path.join(folder, n)); } catch {}
  const files = [...new Set([base, ...old, path.join(o.state, 'master.key')])];
  return () => [...keyRing({ env: o.master, file: o.keyFile })(), ...files.flatMap((file) => keyRing({ file })())];
}

// what was signed out, reset or withdrawn since the backup stays so: everyone signs in again
export const endSignIns = (url) => connected(url, async (query) => {
  for (const sql of ['delete from auth_sessions', 'delete from resets', 'delete from invitations where used is null']) {
    await query(sql);
  }
});

const listening = (port) => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port, path: '/healthz', agent: false, timeout: 3000 }, (res) => { res.resume(); resolve(true); });
  req.on('timeout', () => req.destroy()).on('error', (e) => resolve(e.code !== 'ECONNREFUSED'));
});

// what says this Homebot is in use
async function inUse(o, manifest) {
  if (await listening(o.port)) return 'the agent service is running (stop it: systemctl --user stop homebot-agents)';
  const rows = await connected(o.url, async (query) => {
    for (const table of ['users', 'chats']) {
      if ((await query('select to_regclass($1) as t', [table]))[0].t && (await query(`select 1 from ${table} limit 1`)).length) return table;
    }
  });
  if (rows) return `the database already has ${rows}`;
  const used = ['workspace.json', 'tasks.json', 'pipelines.json', 'webapps', 'apps']
    .find((n) => { const at = path.join(o.state, n); return fs.existsSync(at) && (!fs.statSync(at).isDirectory() || fs.readdirSync(at).length); });
  if (used) return `${path.join(o.state, used)} is there`;
  if (fs.existsSync(o.uploads) && fs.readdirSync(o.uploads).length) return `${o.uploads} has files`;
  for (const p of manifest.parts) if (p.volume && await o.volumes.exists(p.volume.name)) return `the Docker volume ${p.volume.name} is there`;
  return null;
}

export async function restoreDatabase(o, dir, key) {
  await connected(o.url, async (query) => {
    await query('do $$ begin create role homebot_app login; exception when duplicate_object or unique_violation then null; end $$');
    await query('drop schema public cascade');
    await query('create schema public');
    await query('grant usage on schema public to public'); // as a new database has it, and the dump does not say
  });
  const child = o.pg.restore(), done = ended(child, 'pg_restore');
  await Promise.all([unseal(key, 'database', path.join(dir, 'database.enc'), child.stdin), done]);
}

// unpacks a tar part under `into`. `keep`: a file that is already there stays
export async function restoreFiles(dir, key, name, into, keep = false) {
  fs.mkdirSync(into, { recursive: true, mode: 0o700 });
  const child = spawn('tar', ['-C', into, '-xpf', '-', ...(keep ? ['--skip-old-files'] : [])], { stdio: ['pipe', 'ignore', 'pipe'] });
  await Promise.all([unseal(key, name, path.join(dir, `${name}.enc`), child.stdin), ended(child, `unpacking ${name}`)]);
}

export const replayDeletions = (url, entries) => connected(url, async (query) => {
  let n = 0;
  for (const e of entries) {
    const found = e.kind === 'person'
      ? await query("update users set removed = coalesce(removed, now()), suspended = false where org_id = $1 and id = $2 and email <> '' returning id", [e.org, e.target])
      : await query('update teams set archived = coalesce(archived, now()) where org_id = $1 and id = $2 returning id', [e.org, e.target]);
    if (!found.length) continue;
    if (e.kind === 'person') for (const table of ['auth_sessions', 'resets', 'identities']) await query(`delete from ${table} where user_id = $1`, [e.target]);
    await query('insert into deletions (org_id, kind, target, due) values ($1, $2, $3, now()) on conflict (org_id, kind, target) where done is null do update set due = now()', [e.org, e.kind, e.target]);
    n += 1;
  }
  return n;
});

export const restore = (o, dir) => fromCopy(o, dir, (copy) => restoreFrom(o, dir, copy));

async function restoreFrom(o, dir, copy) {
  const started = Date.now();
  const { manifest, key } = await verify(o, copy);
  if (manifest.migration > codeVersion()) throw new Error(`This set is from a newer Homebot (database version ${manifest.migration}). Check out commit ${manifest.commit} or a newer one, then restore.`);
  const why = await inUse(o, manifest);
  if (why) throw new Error(`Restore goes into an empty Homebot only, and ${why}.`);
  const has = (name) => manifest.parts.some((p) => p.name === name);

  // the ledger of deletions is beside the sets and in Homebot's folder. Read before anything is written: a line that
  // cannot be checked stops the restore
  const deleted = readLedger([...new Set([path.dirname(dir), o.target, o.state])], ledgerKeys(o));

  o.log('Restoring the database …');
  await restoreDatabase(o, copy, key);
  const now = await connected(o.url, counts);
  const differs = Object.entries(manifest.counts).filter(([t, n]) => now[t] !== n).map(([t, n]) => `${t}: ${now[t] ?? 'missing'} of ${n}`);
  if (differs.length) throw new Error(`The database did not come back as it was (${differs.join(', ')}).`);
  if ((await checkAudit(o.url)).length) o.log('Warning: the audit log does not add up; run agents/audit-check.js.');
  await migrate(o.url);

  await endSignIns(o.url);
  // whatever was deleted since this set is deleted again, by the service before it serves anyone. Until then the person
  // cannot sign in.
  const again = await replayDeletions(o.url, deleted);
  if (again) o.log(`${again} deletion${again > 1 ? 's' : ''} made after this set will be applied again when the service starts.`);

  o.log('Restoring files …');
  if (has('state')) await restoreFiles(copy, key, 'state', o.state, true);
  if (has('uploads')) await restoreFiles(copy, key, 'uploads', o.uploads);
  if (has('agent-folders')) await restoreFiles(copy, key, 'agent-folders', o.home, true); // an agent signed in here stays so
  // this install's own settings (its database password among them) stay; the backed-up ones go beside them
  for (const [name, file] of [['agents-env', path.join(o.state, 'agents.env')], ['dot-env', path.join(o.repo, '.env')]]) {
    if (!has(name)) continue;
    const at = fs.existsSync(file) ? `${file}.from-backup` : file;
    const chunks = [];
    await unseal(key, name, path.join(copy, `${name}.enc`), new Writable({ write(c, _, done) { chunks.push(c); done(); } }));
    fs.writeFileSync(at, Buffer.concat(chunks), { mode: 0o600 });
    if (at !== file) o.log(`${file} was kept; the backed-up one is ${at}. Compare them.`);
  }
  for (const p of manifest.parts.filter((x) => x.volume)) {
    o.log(`Restoring the volume ${p.volume.name} …`);
    const { sink, done } = await o.volumes.load(p.volume);
    await Promise.all([unseal(key, p.name, path.join(copy, `${p.name}.enc`), sink), done]);
  }
  await record(o.url, 'backup.restore', path.basename(dir));
  o.log(`Restored and checked: ${Object.values(manifest.counts).reduce((a, b) => a + b, 0)} database rows and ${manifest.parts.length} parts, in ${((Date.now() - started) / 1000).toFixed(1)} s. Start Homebot again.`);
  return manifest;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const [command, set] = process.argv.slice(2);
  try {
    if (command && !['verify', 'restore'].includes(command)) throw new Error('usage: node agents/backup.js [verify <set> | restore <set>]');
    if (command && !set) throw new Error(`Say which set: node agents/backup.js ${command} <folder>`);
    const o = options();
    if (command === 'restore') await restore(o, path.resolve(set));
    else if (command === 'verify') { const { manifest } = await verify(o, path.resolve(set)); console.log(`The set is whole: ${manifest.parts.length} parts, made ${manifest.created}.`); }
    else await backup(o);
  } catch (e) { console.error(e.message); process.exit(1); }
}
