// Export, deletion and retention of data. The server tests need TEST_DATABASE_URL, like auth.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { archive } from '../archive.js';
import { ledgerKeys, replayDeletions } from '../backup.js';
import { checkDays, daysOf, readLedger, resignLedger, writeLedger } from '../data-delete.js';
import { intoFile, leftOut } from '../data-export.js';
import { forgetFiles } from '../forget.js';
import { remote } from '../places.js';
import { copyOwn, removeTree } from '../safe-fs.js';
import { createRunner } from '../runner.js';
import { project, setup, url } from './two-orgs.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'data-'));
const write = (dir, name, text = 'x') => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
const everyFile = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
const unpack = (file) => { const into = temp(); execFileSync('tar', ['-xzf', file, '-C', into]); return into; };

test('clearing chats and uploads removes their files and nothing else', () => {
  const home = temp(), id = 'aaaaaaaa-1111', other = 'bbbbbbbb-2222';
  for (const f of [`.claude/projects/p/${id}.jsonl`, `.claude/projects/p/${other}.jsonl`, `.codex/sessions/2026/rollout-1-${id}.jsonl`, 'up/a.png', 'up/b.png', 'keep']) write(home, f);
  forgetFiles(home, path.join(home, 'up'), { chats: [`claude:${id}`, `codex:${id}`, 'claude:../..'], files: ['a.png', '../keep'] });
  assert.deepEqual(everyFile(home).map((f) => path.relative(home, f)).sort(), [`.claude/projects/p/${other}.jsonl`, 'keep', 'up/b.png']);
});

test('a workspace’s export leaves out sign-ins, .env files and installed packages', async () => {
  const home = temp();
  for (const f of ['.claude/.credentials.json', '.ssh/id', '.netrc', 'projects/a/.env', 'projects/a/.env.local', 'projects/a/node_modules/x', 'projects/a/.gitignore', 'projects/a/app.js']) write(home, f);
  const file = path.join(temp(), 'w.tar.gz'), parts = [];
  await archive(home, (part) => { parts.push(part); });
  fs.writeFileSync(file, Buffer.concat(parts));
  const out = unpack(file);
  assert.deepEqual(everyFile(out).map((f) => path.relative(out, f)).sort(), ['projects/a/.gitignore', 'projects/a/app.js']);
});

test('a workspace’s files come through its runner, and chats and uploads are removed there', async (t) => {
  const root = temp(), sock = temp(), id = 'aaaaaaaa-1111';
  write(sock, 'key', 'k');
  for (const f of [`.claude/projects/p/${id}.jsonl`, 'homebot-uploads/a.txt']) write(root, f);
  fs.writeFileSync(path.join(root, 'big'), Buffer.alloc(3_000_000, 7));
  const server = createRunner({ root, keyFile: path.join(sock, 'key'), jobs: path.join(sock, 'jobs') });
  await new Promise((ok) => server.listen(path.join(sock, 's'), ok));
  t.after(() => server.close());
  const space = remote({ connect: async () => net.connect(path.join(sock, 's')), key: 'k', root });
  const file = path.join(temp(), 'w.tar.gz');
  const found = await space.archive((part) => fs.appendFileSync(file, part));
  assert.equal(found.bytes, fs.statSync(file).size);
  assert.equal(fs.statSync(path.join(unpack(file), 'big')).size, 3_000_000);
  await space.forget({ chats: [`claude:${id}`], files: ['a.txt'] });
  assert.ok(!fs.existsSync(path.join(root, `.claude/projects/p/${id}.jsonl`)) && !fs.existsSync(path.join(root, 'homebot-uploads/a.txt')));
});

test('the ledger of deletions is believed only with the master key', () => {
  const dir = temp(), key = Buffer.alloc(32, 1), id = '11111111-1111-1111-1111-111111111111';
  writeLedger([dir], () => [key], { kind: 'person', org: id, target: id, at: 1 });
  assert.equal(readLedger([dir, temp()], () => [key]).length, 1);
  const next = Buffer.alloc(32, 2);
  assert.throws(() => readLedger([dir], () => [next]), /needs the master key with id/);
  // a rotation signs it again, and the key before it is no longer needed
  resignLedger([dir], () => [next, key]);
  assert.equal(readLedger([dir], () => [next]).length, 1);
  fs.appendFileSync(path.join(dir, 'deletions.jsonl'), `${JSON.stringify({ kind: 'team', org: id, target: id, at: 2, mac: 'no' })}\n`);
  assert.throws(() => readLedger([dir], () => [next]), /cannot be checked/);
  // the current key file and the old ones beside it are all asked
  const keys = temp(), file = path.join(keys, 'master.key');
  write(keys, 'master.key', `${next.toString('base64')}\n`);
  write(keys, 'master.key.2026-01-01T00-00-00.000Z.old', `${key.toString('base64')}\n`);
  const found = ledgerKeys({ keyFile: `${file}.2026-01-01T00-00-00.000Z.old`, master: '', state: keys })();
  assert.ok([key, next].every((k) => found.some((f) => f.equals(k))));
});

test('a copy of an app’s folder reads nothing outside it, and leaves its keys behind', async () => {
  const outside = temp(), app = temp(), to = path.join(temp(), 'copy');
  write(outside, 'secret', 'outside-the-app');
  for (const f of ['data/x.db', 'data/control.json', 'control.json', 'ask.json', 'secrets.json', '.tests/a/control.json', 'versions/0/main.py']) write(app, f);
  fs.symlinkSync(path.join(outside, 'secret'), path.join(app, 'data/link'));
  write(app, 'data/unreadable/f');
  fs.chmodSync(path.join(app, 'data/unreadable'), 0);
  const unread = [];
  await copyOwn(app, to, { skip: leftOut, left: (rel) => unread.push(rel) });
  assert.ok(fs.lstatSync(path.join(to, 'data/link')).isSymbolicLink(), 'a link stays a link');
  assert.deepEqual(everyFile(to).map((f) => path.relative(to, f)).sort(), ['data/control.json', 'data/x.db', 'versions/0/main.py']);
  if (process.getuid()) assert.deepEqual(unread, ['data/unreadable']);
  removeTree(app);
  assert.ok(!fs.existsSync(app));
  assert.equal(fs.readFileSync(path.join(outside, 'secret'), 'utf8'), 'outside-the-app');
});

test('a file or folder swapped for a link while its app’s folder is copied is not followed', async () => {
  const outside = temp(), app = temp(), to = path.join(temp(), 'copy');
  write(outside, 'secret', 'outside-the-app');
  for (const f of ['file', 'folder/inner']) write(app, f);
  // `skip` is asked between the listing and the opening: the moment a running app would have to hit
  const swap = (rel, name) => {
    if (name === 'file') { fs.rmSync(path.join(app, name)); fs.symlinkSync(path.join(outside, 'secret'), path.join(app, name)); }
    if (name === 'folder') { fs.rmSync(path.join(app, name), { recursive: true }); fs.symlinkSync(outside, path.join(app, name)); }
    return false;
  };
  await copyOwn(app, to, { skip: swap });
  for (const name of ['file', 'folder']) assert.ok(fs.lstatSync(path.join(to, name)).isSymbolicLink(), name);
});

test('a file that will not go does not keep the others', () => {
  const home = temp(), id = 'aaaaaaaa-1111';
  write(home, `.claude/projects/a/${id}.jsonl`);
  write(home, `.claude/projects/b/${id}.jsonl`);
  fs.chmodSync(path.join(home, '.claude/projects/a'), 0);
  try {
    if (process.getuid()) assert.throws(() => forgetFiles(home, home, { chats: [`claude:${id}`] }), /EACCES/);
    assert.ok(!fs.existsSync(path.join(home, `.claude/projects/b/${id}.jsonl`)));
  } finally { fs.chmodSync(path.join(home, '.claude/projects/a'), 0o700); }
});

test('retention days are held to their bounds', () => {
  assert.deepEqual(daysOf({}), { chats: null, runs: null, logs: null, uploads: null, usage: 730, sessions: 30, exports: 7 });
  assert.deepEqual(checkDays({ chats: 90, usage: null }), { chats: 90, usage: null });
  for (const bad of [{ chats: 1 }, { exports: null }, { exports: 31 }, { audit: 90 }, { chats: '90' }]) assert.throws(() => checkDays(bad), JSON.stringify(bad));
});

const MARK = 'zebramark';

// ann leaves her mark everywhere a person can
async function marked(t) {
  const s = await setup(t, { board: true, apps: true });
  const own = s.folder('own'), red = s.folder('red');
  assert.equal(await s.status(s.ann, '/api/projects', { projects: [project('own', own), project('red', red, s.red)] }), 200);
  const mine = await s.chat(s.ann, 'own', own, `${MARK} private`);
  const teams = await s.chat(s.ann, 'red', red, 'walrus for the team');
  const sent = await (await fetch(`${s.base}/api/uploads?name=${MARK}.txt`, { method: 'POST', headers: { authorization: `Bearer ${'k'.repeat(16)}`, cookie: s.ann.cookie }, body: MARK })).json();
  assert.equal(await s.status(s.ann, '/api/schedules', { project: 'own', provider: 'claude', text: `${MARK} later`, at: Date.now() + 3_600_000, repeat: 'once' }), 200);
  assert.equal(await s.status(s.ann, '/api/tasks', { title: `${MARK} ticket`, project: 'own', type: 'story' }), 200);
  assert.equal(await s.status(s.ann, '/api/tasks', { title: 'walrus team ticket', project: 'red', type: 'story' }), 200);
  assert.equal(await s.status(s.ann, '/api/secrets', { kind: 'person', name: `${MARK}_TOKEN`, value: `${MARK}-secret-value` }), 200);
  s.notices.add({ kind: 'failed', title: `${MARK} notice`, url: '/', to: s.ann.id });
  const usage = "insert into usage (org_id, user_id, team_id, project, chat, agent, sure, source) values ($1, $2, $3, $4, $5, 'claude', 'unknown', $6)";
  await s.sql(usage, [s.ann.who.org, s.ann.id, null, `${MARK}-project`, mine.id, 'one']);
  await s.sql(usage, [s.ann.who.org, s.ann.id, s.red, 'red', teams.id, 'two']);
  assert.equal(await s.status(s.ann, `/api/sessions/${mine.sid}`, { mode: 'auto' }), 200);
  for (const tool of ['test', 'create']) await s.tool(mine.id, '/api/apps/tool', { tool, args: { id: MARK, name: MARK, files: { 'ui/index.html': `<!doctype html><title>${MARK}</title>`, 'main.py': 'from homebot import app\n' } } });
  assert.ok(s.apps.box.find({ id: MARK }), 'her app');
  await s.workspace.saved();
  return { s, mine, teams, upload: sent.path };
}

// every row of every table, and every file under the test's folder
async function traces(s) {
  const found = [];
  for (const { tablename: table } of await s.sql("select tablename from pg_tables where schemaname = 'public' and tablename <> 'audit' order by 1")) {
    for (const { row } of await s.sql(`select row_to_json(x)::text as row from "${table}" x`)) if (row.includes(MARK) || row.includes(s.ann.email)) found.push(`${table}: ${row}`);
  }
  for (const file of everyFile(s.dir)) if (file.includes(MARK) || fs.readFileSync(file, 'utf8').includes(MARK)) found.push(file);
  return found;
}

test('an export holds a person’s data and no secret value, and a deleted person is found nowhere but what stays', { skip: !url }, async (t) => {
  t.mock.method(console, 'error', () => {});
  const { s, mine, upload } = await marked(t);
  assert.ok(fs.existsSync(upload));

  // the marks are there to be found
  assert.ok((await traces(s)).length > 10);
  assert.equal(await s.status(s.ann, '/api/exports', {}), 200);
  await s.server.data.exports.idle();
  const [made] = (await s.json(s.ann, '/api/exports')).exports;
  assert.equal(made.state, 'ready');
  const res = await s.ask(s.ann, `/api/exports/${made.id}/file`);
  assert.equal(res.status, 200);
  const file = path.join(temp(), 'e.tar.gz');
  fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  const out = unpack(file), text = everyFile(out).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  for (const word of [`${MARK} private`, `${MARK} later`, `${MARK} ticket`, `${MARK}_TOKEN`, s.ann.email, 'README']) assert.ok(text.includes(word) || fs.existsSync(path.join(out, `${word}.md`)), word);
  assert.ok(!text.includes(`${MARK}-secret-value`) && !/"(token_hash|data_key|value)":/.test(text));
  assert.ok(!text.includes('bob@example.test'));
  assert.ok(fs.existsSync(path.join(out, 'uploads', path.basename(upload))));
  // only who asked may take it
  for (const who of [s.bob, s.admin, s.eve]) assert.equal(await s.status(who, `/api/exports/${made.id}/file`), 404, who.email);

  // not while the person is there
  assert.equal(await s.status(s.admin, '/api/deletions', { kind: 'person', id: s.ann.id }), 409);
  assert.equal(await s.status(s.admin, '/api/people/remove', { id: s.ann.id, data: 'delete' }), 200);
  let [waiting] = (await s.json(s.admin, '/api/deletions')).deletions;
  assert.deepEqual([waiting.kind, waiting.target, waiting.done], ['person', s.ann.id, null]);
  await s.server.data.deletions.run();
  assert.ok((await s.sql('select 1 from chats where key = $1', [mine.id])).length, 'not before the wait is over');
  // taken back, then asked for again
  assert.equal(await s.status(s.admin, '/api/deletions/cancel', { id: waiting.id }), 200);
  assert.equal(await s.status(s.admin, '/api/deletions', { kind: 'person', id: s.ann.id }), 200);
  await s.sql('update deletions set due = now()');
  await s.server.data.deletions.run();
  await s.server.data.exports.sweep();
  await s.workspace.saved();
  [waiting] = (await s.json(s.admin, '/api/deletions')).deletions;
  assert.ok(waiting.done, waiting.problem);

  assert.equal(s.apps.box.find({ id: MARK }), null);
  assert.deepEqual(everyFile(s.apps.box.dir).filter((x) => x.includes(MARK)), []);
  const left = await traces(s);
  assert.deepEqual(left, []);
  assert.ok(!fs.existsSync(upload));
  assert.deepEqual((await s.json(s.admin, '/api/chats/search?q=walrus')).chats, []);
  assert.deepEqual((await s.json(s.admin, `/api/chats/others?q=${MARK}`)).chats, []);
  // what was the team's stays with it, and the totals stay without who
  assert.ok((await s.json(s.dave, '/api/tasks')).tasks.some((x) => x.title === 'walrus team ticket'));
  assert.equal((await s.sql("select count(*)::int as n from chats c join items i on i.chat = c.key where i.body::text like '%walrus%'"))[0].n, 0, 'a chat not shared is hers');
  assert.deepEqual(await s.sql('select user_id, chat, project from usage order by id'), [{ user_id: null, chat: '', project: '' }, { user_id: null, chat: '', project: 'red' }]);
  const actions = (await s.sql("select action from audit where action like 'data.%' order by id")).map((r) => r.action);
  for (const action of ['data.export', 'data.export.download', 'data.delete.cancel', 'data.delete', 'data.purge']) assert.ok(actions.includes(action), action);

  // a backup from before brings them back: the ledger says to delete again
  const ledger = readLedger([s.dir], () => [Buffer.from(fs.readFileSync(path.join(s.dir, 'master.key'), 'utf8').trim(), 'base64')]);
  assert.deepEqual(ledger.map((e) => e.target), [s.ann.id]);
  await s.sql("update users set email = 'back@example.test', removed = null where id = $1", [s.ann.id]);
  await s.sql('delete from deletions');
  assert.equal(await replayDeletions(s.dbUrl, ledger), 1);
  await s.server.data.deletions.run();
  assert.deepEqual(await s.sql('select email, removed is not null as removed from users where id = $1', [s.ann.id]), [{ email: '', removed: true }]);
});

test('nobody exports or deletes beyond their role', { skip: !url }, async (t) => {
  const s = await setup(t);
  await s.teams.setMember(s.admin.who, { team: s.red, person: s.dave.id, role: 'admin' });
  for (const who of [s.ann, s.dave, s.vic]) {
    for (const body of [{ kind: 'org' }, { kind: 'team', id: s.red }, { kind: 'person', id: s.bob.id }]) assert.equal(await s.status(who, '/api/exports', body), 403, `${who.email} ${body.kind}`);
    assert.equal(await s.status(who, '/api/deletions'), 403);
    assert.equal(await s.status(who, '/api/deletions', { kind: 'team', id: s.red }), 403);
    assert.equal(await s.status(who, '/api/retention'), 403);
    assert.equal(await s.status(who, '/api/retention', { on: true, days: {} }), 403);
  }
  // another organisation's administrator
  for (const [kind, id] of [['person', s.ann.id], ['team', s.red]]) {
    assert.equal(await s.status(s.eve, '/api/exports', { kind, id }), 404, kind);
    assert.equal(await s.status(s.eve, '/api/deletions', { kind, id }), 409, kind);
  }
  assert.ok((await s.sql("select 1 from audit where action = 'data.export' and result = 'refused'")).length);
  // the administrator may, and a viewer may take their own
  assert.equal(await s.status(s.admin, '/api/exports', { kind: 'org' }), 200);
  assert.equal(await s.status(s.vic, '/api/exports', {}), 200);
  await s.server.data.exports.idle();
  assert.deepEqual((await s.json(s.vic, '/api/exports')).exports.map((e) => [e.kind, e.state]), [['person', 'ready']]);
});

test('a team’s data is deleted only once it is archived, and its members keep their own', { skip: !url }, async (t) => {
  t.mock.method(console, 'error', () => {});
  const { s, mine, teams } = await marked(t);
  assert.equal(await s.status(s.ann, `/api/sessions/${teams.sid}`, { shared: true }), 200);
  await s.workspace.saved();
  assert.equal(await s.status(s.admin, '/api/deletions', { kind: 'team', id: s.red }), 409);
  assert.equal(await s.status(s.admin, '/api/teams/archive', { id: s.red }), 200);
  assert.equal(await s.status(s.admin, '/api/deletions', { kind: 'team', id: s.red }), 200);
  await s.sql('update deletions set due = now()');
  await s.server.data.deletions.run();
  const [done] = (await s.json(s.admin, '/api/deletions')).deletions;
  assert.ok(done.done, done.problem);
  assert.deepEqual(await s.sql('select 1 from teams where id = $1', [s.red]), []);
  assert.deepEqual((await s.sql('select key from chats')).map((r) => r.key), [mine.id]);
  assert.ok(!(await s.sql('select body::text as body from tickets')).some((r) => r.body.includes('walrus')));
  assert.ok((await s.sql('select body::text as body from tickets')).some((r) => r.body.includes(MARK)));
});

test('nothing is cleared by age until an administrator turns it on, and first it says what would go', { skip: !url }, async (t) => {
  const { s, mine, upload } = await marked(t);
  await s.sql("update chats set copied = now() - interval '100 days'");
  await s.sql("update uploads set created = now() - interval '100 days'");
  await s.sql("update usage set at = now() - interval '900 days'");
  // the chats are closed: one that is open is in use
  for (const sess of s.workspace.view().sessions) s.workspace.closeSession(sess.id);
  const days = { chats: 90, uploads: 90 };
  const seen = await s.json(s.admin, `/api/retention?preview=${encodeURIComponent(JSON.stringify(days))}`);
  assert.equal(seen.on, false);
  assert.deepEqual([seen.preview.chats, seen.preview.uploads, seen.preview.usage], [2, 1, 2]);
  await s.server.data.deletions.apply();
  assert.ok((await s.sql('select 1 from chats where key = $1', [mine.id])).length);
  assert.equal((await s.sql('select count(*)::int as n from usage'))[0].n, 2);

  assert.equal(await s.status(s.admin, '/api/retention', { on: true, days }), 200);
  await s.server.data.deletions.apply();
  assert.deepEqual(await s.sql('select 1 from chats'), []);
  assert.deepEqual(await s.sql('select 1 from usage'), []);
  assert.ok(!fs.existsSync(upload));
  assert.ok((await s.sql("select 1 from audit where action = 'data.clear'")).length);
});

test('what a workspace sends into an export is counted, and stops before the disk fills', (t) => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'exp-')), 'a');
  const fd = fs.openSync(file, 'w');
  t.after(() => fs.closeSync(fd));
  const write = intoFile(fd, 10, () => 2 ** 40);
  write(Buffer.alloc(8));
  assert.throws(() => write(Buffer.alloc(3)), { status: 507 });
  assert.throws(() => intoFile(fd, 10, () => 2 ** 30)(Buffer.alloc(1)), { status: 507 });
  assert.equal(fs.statSync(file).size, 8);
});

test('an export follows the person’s teams and the asker’s role, and a deletion under way is finished', { skip: !url }, async (t) => {
  t.mock.method(console, 'error', () => {});
  const { s } = await marked(t);
  const take = async (who, body) => {
    assert.equal(await s.status(who, '/api/exports', body), 200);
    await s.server.data.exports.idle();
    const [made] = (await s.json(who, '/api/exports')).exports;
    return made;
  };
  await s.sql('delete from team_members where user_id = $1', [s.ann.id]);
  const mine = await take(s.ann, {});
  const file = path.join(temp(), 'e.tar.gz');
  fs.writeFileSync(file, Buffer.from(await (await s.ask(s.ann, `/api/exports/${mine.id}/file`)).arrayBuffer()));
  const text = everyFile(unpack(file)).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.ok(text.includes(`${MARK} ticket`) && !text.includes('walrus team ticket'));
  // a newer one replaces it
  await take(s.ann, {});
  assert.equal((await s.json(s.ann, '/api/exports')).exports.length, 1);
  // asked several times at once, one is made
  const asked = await Promise.all([1, 2, 3, 4].map(() => s.status(s.bob, '/api/exports', {})));
  assert.ok(asked.every((status) => [200, 409].includes(status)));
  await s.server.data.exports.idle();

  const whole = await take(s.admin, { kind: 'org' });
  assert.equal(await s.status(s.admin, `/api/exports/${whole.id}/file`), 200);
  await s.sql("update memberships set role = 'member' where user_id = $1", [s.admin.id]);
  assert.equal(await s.status(s.admin, `/api/exports/${whole.id}/file`), 403);
  await s.sql("update memberships set role = 'admin' where user_id = $1", [s.admin.id]);

  // once begun it is neither cancelled nor taken back
  assert.equal(await s.status(s.admin, '/api/teams/archive', { id: s.red }), 200);
  assert.equal(await s.status(s.admin, '/api/deletions', { kind: 'team', id: s.red }), 200);
  await s.sql('update deletions set started = now()');
  const [{ id }] = await s.sql('select id from deletions');
  assert.equal(await s.status(s.admin, '/api/deletions/cancel', { id }), 404);
  assert.equal(await s.status(s.admin, '/api/teams/archive', { id: s.red, archived: false }), 409);
});
