// Backup, restore and update (backup.js, update.js). The parts with a database need TEST_DATABASE_URL, and pg_dump
// here or HOMEBOT_DB_CONTAINER naming the container that server runs in (never the live Homebot's).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Writable } from 'node:stream';
import { createAccess } from '../access.js';
import { checkAudit } from '../audit-check.js';
import { createAudit } from '../audit.js';
import { backup, codeVersion, postgres, restore, seal, unseal, verify, withoutPassword } from '../backup.js';
import { migrate } from '../db.js';
import { createHub } from '../hub.js';
import { createSecrets } from '../secrets.js';
import { createServer } from '../server.js';
import { options, update } from '../update.js';
import { createWorkspace } from '../workspace.js';
import { fresh, run as sql, setup, url } from './two-orgs.js';

const tmp = (t, name) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), name)); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const tree = (dir, under = '') => fs.readdirSync(path.join(dir, under)).sort().flatMap((n) => {
  const at = path.join(under, n);
  return fs.statSync(path.join(dir, at)).isDirectory() ? tree(dir, at) : [`${at}=${fs.readFileSync(path.join(dir, at), 'base64')}`];
});

test('a part opens again, and not after a byte changed or under another name', async (t) => {
  const dir = tmp(t, 'bk-'), file = path.join(dir, 'x.enc'), key = Buffer.alloc(32, 1), got = [];
  await seal(key, 'x', [Buffer.from('hello')], fs.createWriteStream(file));
  const sink = () => new Writable({ write(c, _, done) { got.push(c); done(); } });
  await unseal(key, 'x', file, sink());
  assert.equal(Buffer.concat(got).toString(), 'hello');
  await assert.rejects(unseal(key, 'y', file, sink()), /does not open/);
  const bytes = fs.readFileSync(file);
  bytes[14] ^= 1;
  fs.writeFileSync(file, bytes);
  await assert.rejects(unseal(key, 'x', file, sink()), /does not open/);
});

const local = () => { try { execFileSync('pg_dump', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } };
const skip = !url || !(local() || process.env.HOMEBOT_DB_CONTAINER);

// Docker volumes, as folders under `root`
const volumesIn = (root) => ({
  list: async () => (fs.existsSync(root) ? fs.readdirSync(root) : []).map((name) => ({ name, labels: {}, options: {} })),
  save(name) {
    const child = spawn('tar', ['-C', path.join(root, name), '-cf', '-', '.'], { stdio: ['ignore', 'pipe', 'inherit'] });
    return { stream: child.stdout, done: new Promise((ok) => child.on('close', ok)) };
  },
  exists: async (name) => fs.existsSync(path.join(root, name)),
  async load({ name }) {
    fs.mkdirSync(path.join(root, name), { recursive: true });
    const child = spawn('tar', ['-C', path.join(root, name), '-xf', '-'], { stdio: ['pipe', 'ignore', 'inherit'] });
    return { sink: child.stdin, done: new Promise((ok) => child.on('close', ok)) };
  },
});

// one Homebot's places: an empty database and empty folders
function places(t, at) {
  const root = tmp(t, 'bk-home-');
  const o = { url: at, home: root, state: path.join(root, '.config/homebot'), repo: path.join(root, 'repo'), uploads: path.join(root, 'homebot-uploads'),
    target: path.join(root, 'sets'), made: true, keep: 2, master: '', port: 1, pg: postgres(at), volumes: volumesIn(path.join(root, 'volumes')), said: [] };
  o.keyFile = path.join(o.state, 'master.key');
  o.log = (line) => o.said.push(line);
  fs.mkdirSync(o.repo);
  fs.mkdirSync(o.state, { recursive: true });
  return o;
}

async function filled(t) {
  const made = await setup(t);
  const o = places(t, made.dbUrl);
  const secrets = createSecrets({ db: made.db, access: createAccess({ db: made.db, workspace: made.workspace }), record: createAudit(made.db), file: o.keyFile });
  const who = made.people.ann.who;
  await secrets.set(who, { kind: 'person', name: 'TOKEN', value: 'the-secret-value' });
  await createAudit(made.db)({ action: 'sign-in', org: who.org, user: who.user });
  await made.sql("insert into apps (id, org_id, user_id) values ('todo', $1, $2)", [who.org, who.user]);
  write(path.join(o.state, 'webapps/todo/data/list'), 'milk');
  write(path.join(o.state, 'tasks.json'), '{}');
  write(path.join(o.state, 'agents.env'), 'DB=1\nHOMEBOT_MASTER_KEY=never-in-a-set\n');
  write(path.join(o.repo, '.env'), 'DB_PASSWORD=x\n');
  write(path.join(o.uploads, 'pic.png'), 'a picture');
  write(path.join(o.home, '.claude/projects/p/chat.jsonl'), 'a chat');
  write(path.join(o.home, '.codex/sessions/s.jsonl'), 'a session');
  write(path.join(o.home, '.codex/packages/standalone/codex'), 'the program');
  write(path.join(o.home, 'volumes/homebot-ws-u1/readme'), 'in the workspace');
  return { ...made, o };
}

// every row of every table, as text
async function rows(at) {
  const all = {};
  for (const { tablename: t } of await sql(at, "select tablename from pg_tables where schemaname = 'public' order by 1")) {
    all[t] = (await sql(at, `select x::text as r from "${t}" x order by 1`)).map((x) => x.r);
  }
  return all;
}

test('a filled Homebot comes back whole in an empty one: rows, files, secrets and the audit log', { skip }, async (t) => {
  const from = await filled(t), a = from.o;
  const before = await rows(from.dbUrl);
  const set = await backup(a);
  assert.ok(a.said.some((l) => /does not hold the master key/.test(l)));
  assert.equal(JSON.parse(fs.readFileSync(path.join(a.state, 'backup-status.json'))).ok, true);
  for (const f of fs.readdirSync(set)) assert.doesNotMatch(fs.readFileSync(path.join(set, f), 'latin1'), /never-in-a-set|the-secret-value|milk/, f);

  const empty = await fresh();
  t.after(empty.drop);
  const b = places(t, empty.at);
  await assert.rejects(restore(b, set), /Wrong key/);
  fs.copyFileSync(a.keyFile, b.keyFile);
  write(path.join(b.state, 'agents.env'), 'DB=2\n');
  const manifest = await restore(b, set);
  assert.equal(manifest.migration, codeVersion());

  const after = await rows(empty.at);
  assert.equal(after.audit.length, before.audit.length + 1, 'the restore is in the log'); // backup.create came after the snapshot
  assert.deepEqual(after.auth_sessions, [], 'everyone signs in again');
  for (const added of ['audit', 'audit_chain', 'auth_sessions']) { delete before[added]; delete after[added]; }
  assert.deepEqual(after, before);
  assert.deepEqual(await checkAudit(empty.at), []);
  for (const dir of ['uploads', 'volumes', '.claude']) assert.deepEqual(tree(path.join(b.home, dir === 'uploads' ? 'homebot-uploads' : dir)), tree(path.join(a.home, dir === 'uploads' ? 'homebot-uploads' : dir)), dir);
  assert.deepEqual(tree(path.join(b.home, '.codex')), [`sessions/s.jsonl=${Buffer.from('a session').toString('base64')}`], 'Codex programs stay behind');
  assert.deepEqual(tree(path.join(b.state, 'webapps')), tree(path.join(a.state, 'webapps')));
  assert.equal(fs.readFileSync(path.join(b.state, 'agents.env'), 'utf8'), 'DB=2\n');
  assert.equal(fs.readFileSync(path.join(b.state, 'agents.env.from-backup'), 'utf8'), 'DB=1\n');
  const [row] = await sql(empty.at, "select * from secrets where name = 'TOKEN'");
  const { decrypt, keyRing } = await import('../secrets.js');
  assert.equal(decrypt(keyRing({ file: b.keyFile })()[0], row), 'the-secret-value');

  await assert.rejects(restore(b, set), /empty Homebot only, and the database already has users/);
  await assert.rejects(restore(a, set), /empty Homebot only/);
});

// the real check against a real agent server: the service wants its key on every route, the open ones too
test('the health check of an update gets through to the agent service', async (t) => {
  const key = 'k'.repeat(16);
  const agents = createServer({ hub: createHub({}), workspace: createWorkspace({ hub: createHub({}), file: path.join(tmp(t, 'bk-ws-'), 'workspace.json'), every: 0 }), key });
  const reader = http.createServer((req, res) => res.end());
  const [AGENTS_PORT, READER_PORT] = await Promise.all([agents, reader].map((s) => new Promise((ok) => s.listen(0, '127.0.0.1', () => ok(s.address().port)))));
  t.after(() => { agents.close(); reader.close(); });
  const env = { DATABASE_URL: 'postgres://u:p@127.0.0.1:1/x', AGENTS_PORT, READER_PORT };
  assert.equal(await options({ ...env, AGENTS_KEY: key }).healthy(), true);
  assert.equal(await options({ ...env, AGENTS_KEY: 'w'.repeat(16) }).healthy(), false);
});

test('the database password is not on the command line', () => {
  const bare = withoutPassword('postgres://u:p%40ss@db:5432/homebot', { A: '1' });
  assert.ok(!bare.url.includes('p%40ss') && !bare.url.includes('p@ss'));
  assert.deepEqual(bare.env, { A: '1', PGPASSWORD: 'p@ss' });
});

test('a damaged set is refused before anything is written, and a full disk leaves the older sets', { skip }, async (t) => {
  const from = await filled(t), a = from.o;
  const first = await backup(a);
  const full = { ...a, create: () => new Writable({ write(c, _, done) { done(Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })); } }) };
  await assert.rejects(backup(full), /disk is full/);
  assert.deepEqual(fs.readdirSync(a.target), [path.basename(first)]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(a.state, 'backup-status.json'))).ok, false);

  fs.rmSync(path.join(a.uploads, 'pic.png')); // an empty folder is kept too

  await backup(a);
  await backup(a);
  assert.equal(fs.readdirSync(a.target).length, 2, 'only the number asked for is kept');
  const set = path.join(a.target, fs.readdirSync(a.target).sort()[1]);

  const empty = await fresh();
  t.after(empty.drop);
  const b = places(t, empty.at);
  fs.copyFileSync(a.keyFile, b.keyFile);
  const part = path.join(set, 'uploads.enc'), bytes = fs.readFileSync(part);
  bytes[20] ^= 1;
  fs.writeFileSync(part, bytes);
  await assert.rejects(restore(b, set), /damaged: uploads does not match/);
  fs.rmSync(part);
  await assert.rejects(verify(b, set), /damaged: uploads is missing/);
  assert.deepEqual(await rows(empty.at), {});
  assert.deepEqual(fs.readdirSync(b.state), ['master.key']);
  await assert.rejects(backup({ ...a, target: path.join(a.home, 'not-mounted'), made: false }), /Mount it first/);
});

// a repository with the version that is installed, and a newer one on `next`
function repository(dir, release) {
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  git('init', '-q', '-b', 'main');
  write(path.join(dir, '.gitignore'), '.env\n');
  write(path.join(dir, 'v'), '1');
  git('add', '.'); git('commit', '-qm', 'one');
  git('checkout', '-qb', 'next');
  write(path.join(dir, 'v'), '2');
  write(path.join(dir, 'agents/release.json'), JSON.stringify(release));
  git('add', '.'); git('commit', '-qm', 'two');
  git('checkout', '-q', 'main');
  return git;
}

test('an update waits for chats, and one that fails halfway goes back to the version and data before', { skip }, async (t) => {
  const from = await filled(t), o = from.o;
  repository(o.repo, { needs: 0 });
  const bad = tmp(t, 'bk-mig-');
  write(path.join(bad, `${codeVersion() + 1}_add.sql`), "create table added (x int); insert into apps (id, org_id, user_id) select 'new', org_id, user_id from apps");
  write(path.join(bad, `${codeVersion() + 2}_fail.sql`), 'select 1 / 0');
  const before = await rows(from.dbUrl);
  const ran = [], busy = [['a chat'], []];
  let failing = true, halfway = false;
  Object.assign(o, {
    every: 0, patience: 0,
    run: (cmd, args, cwd) => {
      if (cmd === 'git' && args[0] !== 'fetch') return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      ran.push([cmd, ...args].join(' '));
      // one container that can write Homebot's folder, one that only reads it
      if (args[0] === 'ps') return 'app1\nreader1\n';
      if (args[0] === 'inspect') return `app1 ${JSON.stringify([{ RW: true, Source: path.join(fs.realpathSync(o.state), 'webapps') }])}\nreader1 ${JSON.stringify([{ RW: false, Source: fs.realpathSync(o.state) }])}\n`;
      return '';
    },
    busy: async () => busy.shift() || [],
    healthy: async () => true,
  });
  // the new version's migrations, the second of which fails once
  let migrating;
  o.migrate = () => { migrating = true; };
  o.healthy = async () => {
    if (!migrating || !failing) return true;
    failing = false;
    await assert.rejects(migrate(from.dbUrl, new URL(`file://${bad}/`)), /migration .*fail.* failed/);
    assert.ok((await rows(from.dbUrl)).added, 'half of it is in');
    halfway = true;
    return false;
  };
  await assert.rejects(update(o, 'next'), /back on the version before/);
  assert.ok(halfway, 'it failed where it was meant to');
  assert.ok(o.said.some((l) => /Waiting for working chats.*a chat/.test(l)));
  assert.equal(fs.readFileSync(path.join(o.repo, 'v'), 'utf8'), '1');
  const after = await rows(from.dbUrl);
  assert.deepEqual(after.auth_sessions, [], 'everyone signs in again');
  for (const added of ['audit', 'audit_chain', 'auth_sessions']) { delete before[added]; delete after[added]; }
  assert.deepEqual(after, before);
  assert.ok(ran.indexOf('systemctl --user stop homebot-agents homebot-workspaces') >= 0);
  assert.ok(ran.includes('systemctl --user start homebot-workspaces homebot-agents'));
  assert.ok(ran.indexOf('docker stop app1') >= 0 && ran.indexOf('docker start app1') > ran.indexOf('docker stop app1'), 'held still while the files are unpacked');

  migrating = false;
  await update(o, 'next');
  assert.equal(fs.readFileSync(path.join(o.repo, 'v'), 'utf8'), '2');
});

test('a version that cannot skip a step says so, and nothing is stopped', { skip }, async (t) => {
  const { at, drop } = await fresh();
  t.after(drop);
  const o = places(t, at), ran = [];
  repository(o.repo, { needs: 5, via: 'v2.0' });
  o.run = (cmd, args, cwd) => (cmd === 'git' && args[0] !== 'fetch' ? execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }) : void ran.push(cmd));
  await assert.rejects(update(o, 'next'), /First update to v2\.0/);
  assert.deepEqual(ran, ['git']); // the fetch
});
