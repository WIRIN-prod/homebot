// The move out of the host workspace and back (upgrade.js) on a made-up one-person Homebot, and the host workspace's
// rules. The parts with a database need TEST_DATABASE_URL, like auth.test.js; the workspace is a folder here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createDb, migrate } from '../db.js';
import { hostWorkspace } from '../host-workspace.js';
import { moveIn } from '../mover.js';
import { createStore } from '../store.js';
import { back, backup, check, envLine, HOME, mapped, moveJob, plan, preflight, rewrite, run, slug, target, unmapped } from '../upgrade.js';
import { fresh, run as sql, setup, url } from './two-orgs.js';

const tmp = (t, name) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), name)); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const readFile = (file) => fs.readFileSync(file, 'utf8');

test('folders keep their place under the workspace’s home, and settings are repointed by whole names', () => {
  for (const p of ['/h/ann/app', '/srv/site', '/h/ann/a/b c']) assert.equal(unmapped(mapped(p, '/h/ann'), '/h/ann'), p);
  assert.equal(mapped('/h/ann/app', '/h/ann'), `${HOME}/app`);
  assert.equal(mapped('/srv/site', '/h/ann'), `${HOME}/outside/srv/site`);
  for (const above of ['/h/ann', '/h', '/']) assert.equal(mapped(above, '/h/ann'), HOME);
  const pairs = [['/h/ann', HOME], ['/srv/site', `${HOME}/outside/srv/site`]];
  assert.equal(rewrite('{"/h/ann/app":1,"x":"/h/ann","y":"/h/annex","z":"/srv/site/a"}\ngitdir: /h/ann/app/.git\n', pairs),
    `{"${HOME}/app":1,"x":"${HOME}","y":"/h/annex","z":"${HOME}/outside/srv/site/a"}\ngitdir: ${HOME}/app/.git\n`);
});

// a home with a project, its worktree elsewhere in the home, a folder outside it, and each agent's own files
function madeUp(t) {
  const home = tmp(t, 'up-home-'), outside = tmp(t, 'up-srv-'), state = path.join(home, '.config/homebot');
  const app = path.join(home, 'app'), tree = path.join(home, 'trees/1-x');
  write(path.join(app, 'readme.md'), 'the project');
  write(path.join(app, 'node_modules/dep/index.js'), 'built again');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-C', app, ...args], { stdio: 'pipe' });
  git('init', '-q', '-b', 'main'); git('add', 'readme.md'); git('commit', '-qm', 'first'); git('worktree', 'add', '-q', tree, '-b', 'homebot/1-x');
  write(path.join(tree, 'work'), 'not committed yet');
  write(path.join(outside, 'site.txt'), 'outside the home');
  fs.symlinkSync('readme.md', path.join(app, 'link'));
  write(path.join(home, '.claude/.credentials.json'), 'claude-sign-in');
  write(path.join(home, '.claude/settings.json'), JSON.stringify({ dir: app }));
  write(path.join(home, '.claude/skills/mine/SKILL.md'), 'a skill');
  write(path.join(home, '.claude/cache/x'), 'left behind');
  write(path.join(home, `.claude/projects/${slug(app)}/chat.jsonl`), 'a chat');
  write(path.join(home, `.claude/projects/${slug(app)}/memory/MEMORY.md`), 'what it remembers');
  write(path.join(home, '.claude.json'), JSON.stringify({ projects: { [app]: {} } }));
  write(path.join(home, '.codex/auth.json'), 'codex-sign-in');
  write(path.join(home, '.local/share/opencode/auth.json'), 'opencode-sign-in');
  write(path.join(home, 'homebot-uploads/pic.png'), 'a picture');
  write(path.join(home, '.ssh/id'), 'never copied');
  return { home, outside, state, app, tree };
}

test('the plan takes projects, the repository of a worktree, and the agents’ files under their new names', (t) => {
  const m = madeUp(t);
  const found = plan({ home: m.home, state: m.state, cwds: [m.tree, m.outside, m.home, path.join(m.home, 'gone'), m.state] });
  assert.deepEqual(found.roots.sort(), [m.app, m.tree, m.outside].sort(), 'the worktree brings its repository');
  const all = found.items.flatMap((i) => i.entries.map((e) => path.posix.join(i.to, e.rel)));
  assert.ok(all.includes('app/readme.md') && all.includes('.codex/auth.json') && all.includes('app/link'));
  assert.ok(!all.some((f) => /node_modules|\.ssh|\.claude\/cache|\.config\/homebot/.test(f)), all.join('\n'));
  assert.equal(found.skipped.length, 2, found.skipped.join('\n')); // the home folder, and the one that is gone
  assert.ok(found.items.some((i) => i.to === `.claude/projects/${slug(m.app)}`), 'an unused folder keeps its name');
});

test('the plan leaves out what it may not read, and whole system folders', { skip: process.getuid() === 0 && 'root may read everything' }, (t) => {
  const m = madeUp(t), shut = path.join(m.app, 'shut'), file = path.join(m.app, 'secret');
  write(path.join(shut, 'x'), 'x');
  write(file, 'x');
  fs.chmodSync(shut, 0);
  fs.chmodSync(file, 0);
  try {
    const found = plan({ home: m.home, state: m.state, cwds: [m.app, '/etc', '/var'] });
    const all = found.items.flatMap((i) => i.entries.map((e) => e.rel));
    assert.ok(all.includes('readme.md') && !all.some((f) => f === 'secret' || f.startsWith('shut')), all.join('\n'));
    for (const p of [shut, file, '/etc', '/var']) assert.ok(found.skipped.some((l) => l.startsWith(`${p}: `)), found.skipped.join('\n'));
    assert.deepEqual(found.roots, [m.app]);
    assert.deepEqual(plan({ home: '/h/ann', state: '/h/ann/.config/homebot', cwds: ['/tmp'] }).roots, []);
  } finally { fs.chmodSync(shut, 0o700); }
});

test('a made-up one-person Homebot upgrades, goes back and upgrades again, also after being interrupted', { skip: !url }, async (t) => {
  const m = madeUp(t), ws = tmp(t, 'up-ws-');
  const { at, drop } = await fresh();
  t.after(drop);
  const db = createDb(at);
  await db.ready();
  const [made] = await db.query('select * from homebot_first_admin($1, $2, $3)', ['o@example.test', 'O', 'x']);
  const project = { id: 'app', label: 'App', cwd: m.app }, side = { id: 'site', label: 'Site', cwd: m.outside };
  const session = { id: 's_1', project: 'app', provider: 'claude', cwd: m.app, name: 'one', chat: 'claude:c1', waiting: { text: 'look', files: [path.join(m.home, 'homebot-uploads/pic.png')] } };
  write(path.join(m.state, 'workspace.json'), JSON.stringify({ projects: [project, side], sessions: [session],
    schedules: [{ id: 'sc', project: 'app', provider: 'claude', cwd: m.app, text: 'later', at: 9e12, repeat: 'daily' }] }));
  write(path.join(m.state, 'tasks.json'), JSON.stringify({ tasks: [{ id: 't1', n: 1, title: 'x', project: 'app', cwd: m.tree, branch: 'homebot/1-x', steps: { impl: { state: 'done' } } }], workflows: [], board: {}, next: 2 }));
  await moveIn(db, m.state); // as the service does once there is an account
  const store = createStore(db);
  for (const [key, cwd] of [['claude:c1', m.app], ['codex:c2', '/']]) await store.save(key, { provider: key.split(':')[0], cwd, title: key, created: 1 }, 'v', [{ id: 'u', kind: 'user', text: 'hi' }]);
  await db.close();
  await sql(at, "insert into apps (id, org_id, user_id) values ('todo', $1, $2)", [made.org_id, made.user_id]);
  await sql(at, 'update orgs set host_workspace = true');

  const exec = (args) => spawn(args[0], args.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] });
  let fail = 0, sent = 0;
  const workspace = async () => {
    const files = target(exec, ws);
    return { files: { ...files, send: (...a) => { if (++sent === fail) throw new Error('the power went'); return files.send(...a); } }, done() {} };
  };
  const said = [];
  const o = { url: at, home: m.home, state: m.state, docker: ws, port: 1, key: 'k', log: (line) => said.push(line), workspace,
    // the real backup where the test's database is a container with pg_dump in it
    backup: async (dir) => (process.env.HOMEBOT_DB_CONTAINER ? backup({ url: at, state: m.state, repo: m.home, env: process.env }, dir) : write(path.join(dir, 'stand-in'), '')) };
  const dump = () => Promise.all(['projects', 'open_chats', 'schedules', 'tickets', 'chats', 'items', 'apps'].map((table) => sql(at, `select * from ${table} order by 1, 2`).then((rows) => rows.map(({ copied, ...r }) => r))));
  const originals = () => execFileSync('sh', ['-c', 'find "$1" "$2" -type f ! -path "*/.config/homebot/*" -exec sha256sum {} + | sort', 'sh', m.home, m.outside], { encoding: 'utf8' });
  const before = originals();

  await check(o);
  assert.match(said.join('\n'), /Nothing was changed/);
  assert.deepEqual(fs.readdirSync(ws), []);

  // a ticket or a chat under way stops it
  await sql(at, `update tickets set body = jsonb_set(body::jsonb, '{steps,impl,state}', '"running"')::json`);
  await assert.rejects(run(o), /ticket #1 .x. is running/);
  await sql(at, `update tickets set body = jsonb_set(body::jsonb, '{steps,impl,state}', '"done"')::json`);
  const service = http.createServer((req, res) => res.end(JSON.stringify({ working: ['fix the bug'] })));
  await new Promise((ok) => service.listen(0, '127.0.0.1', ok));
  await assert.rejects(run({ ...o, port: service.address().port }), /1 chat\(s\) are working: fix the bug/);
  service.close();
  assert.deepEqual(fs.readdirSync(ws), []);
  const start = await dump();

  fail = 2; // halfway
  await assert.rejects(run(o), /the power went/);
  assert.deepEqual(await dump(), start, 'nothing was switched');
  fail = 0;
  await run(o);
  assert.equal(originals(), before, 'the originals are left alone');
  assert.deepEqual(fs.readdirSync(ws).filter((n) => n.startsWith('before-')), [], 'what the interrupted run copied was made again, not set aside');
  assert.equal(readFile(path.join(ws, 'app/readme.md')), 'the project');
  assert.equal(readFile(path.join(ws, 'trees/1-x/work')), 'not committed yet');
  assert.equal(readFile(path.join(ws, `outside${m.outside}/site.txt`)), 'outside the home');
  assert.equal(readFile(path.join(ws, `.claude/projects/${slug(`${HOME}/app`)}/memory/MEMORY.md`)), 'what it remembers');
  for (const [file, text] of [['.claude/.credentials.json', 'claude-sign-in'], ['.codex/auth.json', 'codex-sign-in'], ['.local/share/opencode/auth.json', 'opencode-sign-in'], ['.claude/skills/mine/SKILL.md', 'a skill'], ['homebot-uploads/pic.png', 'a picture']]) assert.equal(readFile(path.join(ws, file)), text, file);
  assert.match(readFile(path.join(ws, 'trees/1-x/.git')), new RegExp(`^gitdir: ${HOME}/app/\\.git/worktrees/1-x`));
  assert.equal(readFile(path.join(ws, 'app/.git/worktrees/1-x/gitdir')).trim(), `${HOME}/trees/1-x/.git`);
  assert.equal(JSON.parse(readFile(path.join(ws, '.claude/settings.json'))).dir, `${HOME}/app`);

  const q = async (text) => (await sql(at, text));
  assert.equal((await q('select host_workspace from orgs'))[0].host_workspace, false);
  assert.deepEqual((await q('select body from projects order by pos')).map((r) => r.body.cwd), [`${HOME}/app`, `${HOME}/outside${m.outside}`]);
  assert.deepEqual((await q("select body from open_chats where id = 's_1'"))[0].body.waiting.files, [`${HOME}/homebot-uploads/pic.png`], 'a waiting message keeps its attachment');
  const [ticket] = (await q('select body from tickets')).map((r) => r.body);
  assert.deepEqual([ticket.cwd, ticket.away, ticket.holder], [`${HOME}/trees/1-x`, true, made.user_id]);
  assert.deepEqual(await q('select key, cwd, user_id from chats order by key'), [{ key: 'claude:c1', cwd: `${HOME}/app`, user_id: made.user_id }, { key: 'codex:c2', cwd: HOME, user_id: made.user_id }]);
  assert.equal((await q("select count(*)::int as n from audit where action = 'host.off'"))[0].n, 1);
  const [saved] = fs.readdirSync(path.join(m.state, 'backups')).sort().reverse();
  if (process.env.HOMEBOT_DB_CONTAINER) assert.ok(fs.statSync(path.join(m.state, 'backups', saved, 'database.dump')).size > 1000);

  // someone else was here: their commands are shown before anything runs on the server
  const [{ org_id }] = await q('select org_id from memberships limit 1');
  await sql(at, "insert into users (org_id, email, removed) values ($1, 'gone@example.test', now())", [org_id]);
  await q(`insert into pipelines (org_id, id, user_id, body) select org_id, 'app', user_id, '{"steps":[{"name":"ship","command":"echo theirs"}]}' from memberships limit 1`);
  await assert.rejects(back(o), /--commands-read/);
  assert.match(said.join('\n'), /pipeline step "ship": "echo theirs"/);
  await back({ ...o, confirmed: true });
  assert.equal((await q('select host_workspace from orgs'))[0].host_workspace, true);
  const after = await dump();
  // as it was, but that everything now says whose it is
  const whose = (tables) => tables.map((rows) => rows.map((r) => ({ ...r, user_id: undefined, body: r.body && { ...r.body, by: undefined } })));
  assert.deepEqual(whose(after), whose(start));

  write(path.join(ws, 'app/made-in-the-workspace'), 'kept');
  write(path.join(m.app, 'readme.md'), 'changed on the server since');
  await run(o);
  assert.equal(readFile(path.join(ws, 'app/readme.md')), 'changed on the server since');
  const [aside] = fs.readdirSync(ws).filter((n) => n.startsWith('before-'));
  assert.equal(readFile(path.join(ws, aside, 'app/made-in-the-workspace')), 'kept', 'what the workspace had is set aside');
  assert.equal((await q('select host_workspace from orgs'))[0].host_workspace, false);
});

test('one setting is changed in agents.env, and nothing else, not even the file’s mode', (t) => {
  const file = path.join(tmp(t, 'up-env-'), 'agents.env');
  const was = '# mine\nAGENTS_KEY=k\n#HOMEBOT_SERVER_PIPELINE=no\nDATABASE_URL="x y"\n';
  fs.writeFileSync(file, was);
  fs.chmodSync(file, 0o640);
  assert.equal(envLine(file, 'HOMEBOT_SERVER_PIPELINE=app'), null);
  assert.equal(readFile(file), `${was}HOMEBOT_SERVER_PIPELINE=app\n`);
  assert.equal(envLine(file), 'HOMEBOT_SERVER_PIPELINE=app', 'with no line it only reads');
  envLine(file, 'HOMEBOT_SERVER_PIPELINE=other');
  assert.equal(readFile(file), `${was}HOMEBOT_SERVER_PIPELINE=other\n`);
  envLine(file, null);
  assert.equal(readFile(file), was);
  assert.equal(fs.statSync(file).mode & 0o777, 0o640);
});

// a one-person Homebot whose project `app` is the folder the service runs from, and stand-ins for systemd and Docker
async function movable(t) {
  const m = madeUp(t), ws = tmp(t, 'up-ws-');
  const { at, drop } = await fresh();
  t.after(drop);
  const db = createDb(at);
  await db.ready();
  await db.query('select * from homebot_first_admin($1, $2, $3)', ['o@example.test', 'O', 'x']);
  write(path.join(m.state, 'workspace.json'), JSON.stringify({ projects: [{ id: 'app', label: 'App', cwd: m.app }], sessions: [], schedules: [] }));
  write(path.join(m.state, 'tasks.json'), JSON.stringify({ tasks: [], workflows: [], board: {}, next: 1 }));
  await moveIn(db, m.state);
  await db.close();
  await sql(at, 'update orgs set host_workspace = true');
  const envFile = path.join(m.state, 'agents.env'), envWas = 'AGENTS_KEY=k\n';
  write(envFile, envWas);
  fs.chmodSync(envFile, 0o600);

  const exec = (args) => spawn(args[0], args.slice(1), { stdio: ['pipe', 'pipe', 'pipe'] });
  const said = [];
  const world = { active: true, env: '', failSend: false, sick: false, working: [] };
  const o = {
    url: at, home: m.home, state: m.state, repo: m.app, docker: ws, port: 1, key: 'k', envFile, every: 1, patience: 20,
    log: (line) => said.push(line), backup: async (dir) => write(path.join(dir, 'stand-in'), ''),
    workspace: async () => {
      const files = target(exec, ws);
      return { files: { ...files, send: (...a) => { if (world.failSend) throw new Error('the power went'); return files.send(...a); } }, done() {} };
    },
    runtime: 'runsc', runtimes: () => ['runc', 'runsc'], lingers: () => true,
    busy: async () => world.working.splice(0, 1),
    healthy: async () => world.active && !(world.sick && world.env), // sick: once it runs with the setting
    service: {
      dir: () => path.join(m.app, 'agents'),
      stop: () => { world.active = false; },
      start: () => { world.active = true; world.env = /^HOMEBOT_SERVER_PIPELINE=(.*)$/m.exec(readFile(envFile))?.[1] || ''; },
      env: () => world.env,
    },
  };
  const host = async () => (await sql(at, 'select host_workspace from orgs'))[0].host_workspace;
  const cwd = async () => (await sql(at, 'select body from projects'))[0].body.cwd;
  return { m, o, said, world, envFile, envWas, host, cwd, at, result: () => said.filter((l) => l.startsWith('RESULT:')) };
}

test('move checks first, and says everything that is in the way without changing anything', { skip: !url }, async (t) => {
  const s = await movable(t);
  const found = await preflight(s.o);
  assert.equal(found.project, 'app');
  await assert.rejects(preflight({ ...s.o, runtimes: () => ['runc'] }), /no runtime called runsc/);
  await preflight({ ...s.o, runtime: 'runc', runtimes: () => ['runc'] }); // on purpose
  await assert.rejects(preflight({ ...s.o, healthy: async () => false }), /not healthy/);
  await assert.rejects(preflight({ ...s.o, lingers: () => false }), /enable-linger/);
  await assert.rejects(preflight({ ...s.o, repo: s.m.outside }), /homebot-agents runs from/);
  await assert.rejects(preflight({ ...s.o, service: { ...s.o.service, dir: () => path.join(s.m.outside, 'agents') }, repo: s.m.outside }), /No project of yours has the folder/);
  await sql(s.at, "insert into pipeline_runs (org_id, id, user_id, body) select org_id, 'r1', user_id, '{\"state\":\"waiting\"}' from memberships limit 1");
  assert.equal(await moveJob(s.o), false);
  assert.match(s.result()[0], /^RESULT: nothing was changed\. .*pipeline run/);
  assert.equal(await s.host(), true);
  assert.equal(readFile(s.envFile), s.envWas);
  assert.equal(s.world.active, true);
});

test('move waits for working chats, switches, names the pipeline’s project, and back takes it out again', { skip: !url }, async (t) => {
  const s = await movable(t);
  s.world.working = ['a long answer'];
  assert.equal(await moveJob(s.o), true, s.said.join('\n'));
  assert.match(s.said.join('\n'), /Waiting for working chats to finish: a long answer/);
  assert.deepEqual(s.result().length, 1);
  assert.match(s.result()[0], /^RESULT: moved/);
  assert.equal(await s.host(), false);
  assert.equal(readFile(s.envFile), `${s.envWas}HOMEBOT_SERVER_PIPELINE=app\n`);
  assert.equal(s.world.env, 'app');
  assert.equal(await moveJob(s.o), true);
  assert.match(s.result()[1], /already off: nothing to move/);

  s.o.service.stop();
  await back(s.o);
  assert.equal(await s.host(), true);
  assert.equal(await s.cwd(), s.m.app);
  assert.equal(readFile(s.envFile), s.envWas);
});

for (const [when, fault] of [['during the copy', 'failSend'], ['at the check after the start', 'sick']]) {
  test(`a move that fails ${when} goes back by itself, and works when run again`, { skip: !url }, async (t) => {
    const s = await movable(t);
    s.world[fault] = true;
    assert.equal(await moveJob(s.o), false);
    assert.match(s.result()[0], /^RESULT: the move failed, and Homebot is back as it was\. /, s.said.join('\n'));
    assert.equal(await s.host(), true);
    assert.equal(await s.cwd(), s.m.app);
    assert.equal(readFile(s.envFile), s.envWas);
    assert.equal(s.world.active, true);

    s.world[fault] = false;
    assert.equal(await moveJob(s.o), true, s.said.join('\n'));
    assert.equal(await s.host(), false);
  });
}

test('a move cut off after the switch is finished by running it again', { skip: !url }, async (t) => {
  const s = await movable(t);
  const { start } = s.o.service;
  let reached;
  const cut = new Promise((ok) => { reached = ok; });
  // the job stops dead where it stands: no way back is taken
  s.o.service.start = () => { reached(); return new Promise(() => {}); };
  moveJob(s.o);
  await cut;
  assert.equal(await s.host(), false);
  assert.equal(s.world.active, false);
  s.o.service.start = start;
  assert.equal(await moveJob(s.o), true, s.said.join('\n'));
  assert.equal(s.world.env, 'app');
  s.o.service.stop();
  await back(s.o);
  assert.equal(await s.host(), true);
  assert.equal(readFile(s.envFile), s.envWas);
});

test('the host workspace is kept only for an upgraded one-person install, and is said once', { skip: !url }, async (t) => {
  const start = async (had, people) => {
    const { at, drop } = await fresh();
    const db = createDb(at);
    t.after(async () => { await db.close(); await drop(); });
    await db.ready();
    const [{ id }] = await sql(at, 'select id from orgs');
    for (let i = 0; i < people; i++) await sql(at, 'insert into users (org_id, email) values ($1, $2)', [id, `p${i}@example.test`]);
    const recorded = [];
    const ask = (given = {}) => hostWorkspace(db, { had, record: async (row) => recorded.push(row.action), ...given });
    return { at, ask, recorded };
  };
  const fresh1 = await start(false, 0);
  assert.equal(await fresh1.ask(), false, 'off on a new install');
  const upgraded = await start(true, 0);
  assert.equal(await upgraded.ask(), true);
  assert.equal(await upgraded.ask(), true);
  assert.deepEqual(upgraded.recorded, ['host.keep']);
  assert.equal(await upgraded.ask({ env: 'on' }), false);
  const crowded = await start(true, 2);
  assert.equal(await crowded.ask(), false);
  await sql(crowded.at, 'update orgs set host_workspace = true');
  assert.equal(await crowded.ask(), false, 'never with two people, whatever is stored');
  assert.equal((await sql(crowded.at, 'select host_workspace from orgs'))[0].host_workspace, false, 'and it does not come back by itself');
  assert.deepEqual(crowded.recorded, ['host.off']);

  // switched off for the version before; the next start switches it on again
  await sql(crowded.at, 'alter table chats disable row level security; alter table items disable row level security');
  await migrate(crowded.at);
  assert.deepEqual(await sql(crowded.at, "select relrowsecurity from pg_class where relname in ('chats', 'items')"), [{ relrowsecurity: true }, { relrowsecurity: true }]);
});

test('while the host workspace is on, nobody else is let in', { skip: !url }, async (t) => {
  const s = await setup(t, { server: { hostKept: true } });
  const refused = async (p, route, body) => { const r = await s.ask(p, route, body); return [r.status, (await r.json()).error]; };
  for (const [route, body] of [['/api/invitations', { email: 'new@example.test', role: 'member' }], ['/api/people/restore', { id: s.bob.id }], ['/api/auth/join', { token: 'x', password: 'a long enough password' }]]) {
    const [status, why] = await refused(s.admin, route, body);
    assert.equal(status, 409, route);
    assert.match(why, /host workspace/, route);
  }
  assert.match((await s.json(s.admin, '/api/people')).hostWorkspace, /nobody else can be invited/);
  assert.equal((await fetch(`${s.base}/api/busy`, { headers: { authorization: `Bearer ${'k'.repeat(16)}` } })).status, 200);
  assert.equal(await s.status(s.admin, '/api/busy'), 200);
  const viaCaddy = await fetch(`${s.base}/api/busy`, { headers: { authorization: `Bearer ${'k'.repeat(16)}`, 'x-forwarded-for': '10.0.0.1' } });
  assert.equal(viaCaddy.status, 404);
});
