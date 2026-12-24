// The audit log. Needs TEST_DATABASE_URL, like auth.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { newAdminPassword } from '../admin-password.js';
import { checkAudit } from '../audit-check.js';
import { createAudit, targetOf } from '../audit.js';
import { createConfig } from '../config.js';
import { fakeRun } from '../fake.js';
import { code, fromBase32 } from '../totp.js';
import { run, setup, url } from './two-orgs.js';

const SECRET = 'FAKE-SECRET-4f9a';
const PASSWORD = 'a long enough password';

test('a target names things and never carries a value', () => {
  assert.equal(targetOf({ name: 'TOKEN', value: SECRET, password: SECRET, code: SECRET, key: SECRET, token: SECRET, command: SECRET, text: SECRET }, { id: 'my-app' }), 'id=my-app name=TOKEN');
});

const rows = (s) => run(s.dbUrl, 'select * from audit order by id');
const has = async (s, action, more = {}) => {
  const all = await rows(s);
  assert.ok(all.some((r) => r.action === action && Object.entries(more).every(([k, v]) => r[k] === v)),
    `${action} ${JSON.stringify(more)} in ${JSON.stringify(all.map((r) => [r.action, r.result]))}`);
};

test('each kind of event is recorded, with who and from where, and no secret', { skip: !url }, async (t) => {
  t.mock.method(console, 'error', () => {});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const s = await setup(t, { board: true, apps: true, server: { config: createConfig({ home: dir, run: fakeRun(dir) }), home: dir } });
  const { admin, ann, vic } = s;
  const signIn = (body) => fetch(`${s.base}/api/auth/login`, { method: 'POST', headers: { authorization: `Bearer ${'k'.repeat(16)}`, origin: 'https://home.test', 'x-forwarded-host': 'home.test', 'x-forwarded-for': '10.1.2.3' }, body: JSON.stringify(body) });

  await has(s, 'auth.login', { result: 'allowed', user_id: ann.id, org_id: ann.who.org, target: `email=${ann.email}` });
  assert.equal((await signIn({ email: ann.email, password: SECRET })).status, 401);
  await has(s, 'auth.login', { result: 'failed', address: '10.1.2.3' });

  await s.ask(ann, '/api/account/password', { password: SECRET, next: `${SECRET}-new-one` });
  await has(s, 'password.change', { user_id: ann.id, result: 'refused' });
  await s.ask(ann, '/api/two-step/off', { password: SECRET, code: SECRET });
  await has(s, 'two-step.off', { user_id: ann.id });

  await s.ask(admin, '/api/invitations', { email: 'new@example.test', role: 'member' });
  await has(s, 'invitation.make', { user_id: admin.id, target: 'role=member email=new@example.test' });
  await s.ask(admin, '/api/people/role', { id: ann.id, role: 'member' });
  await has(s, 'role.set', { target: `id=${ann.id} role=member` });
  await s.ask(admin, '/api/teams/members', { team: s.red, person: ann.id, role: 'member' });
  await has(s, 'team.member.set', { team_id: s.red });
  await s.ask(admin, '/api/people/remove', { id: s.bob.id, data: 'keep' });
  await has(s, 'person.remove', { user_id: admin.id });

  await s.ask(ann, '/api/shell', { command: `echo ${SECRET}`, cwd: s.folder('nowhere') });
  await has(s, 'command.run', { user_id: ann.id });
  await s.sql("update memberships set role = 'viewer' where user_id = $1", [vic.id]);
  await s.ask(vic, '/api/shell', { command: SECRET, cwd: dir });
  await has(s, 'command.run', { user_id: vic.id, result: 'refused' });
  assert.ok((await rows(s)).every((r) => r.action !== 'command.run' || r.session), 'the session is named');
  // a claimed "still waiting" hides nothing outside the agents' tools
  await s.ask(ann, '/api/shell', { command: 'true', cwd: '/', askId: 'x' });
  assert.equal((await rows(s)).filter((r) => r.action === 'command.run' && r.user_id === ann.id && r.result === 'allowed').length, 2);

  await s.ask(admin, '/api/apps/x/secrets', { name: 'TOKEN', value: SECRET });
  await has(s, 'secret.set', { target: 'id=x name=TOKEN' });
  await s.ask(admin, '/api/apps/x/secrets', { name: 'TOKEN', remove: true });
  await has(s, 'secret.remove');
  await s.ask(admin, '/api/apps/x/anyone', { on: true });
  await has(s, 'app.access.anyone', { target: 'id=x on=true' });
  await s.ask(admin, '/api/config/plugins', { action: 'install', key: SECRET });
  await has(s, 'plugin.change');
  await s.ask(admin, '/api/git/pr/merge', { cwd: dir, pr: '7' });
  await has(s, 'merge');
  await s.ask(admin, '/api/pipelines/nothing/ok', {});
  await has(s, 'deploy.ok');

  // Auto mode, and reading another's chat by rank alone
  s.folder('red');
  await s.ask(ann, '/api/projects', { projects: [{ id: 'red', label: 'red', cwd: path.join(s.dir, 'red'), team: s.red }] });
  const mine = await s.chat(ann, 'red', path.join(s.dir, 'red'), 'hello');
  await s.ask(ann, `/api/sessions/${mine.sid}/send`, { text: SECRET, mode: 'auto' });
  await has(s, 'auto.set', { user_id: ann.id });
  await has(s, 'auto.run', { user_id: ann.id, team_id: s.red });
  await s.ask(ann, `/api/sessions/${mine.sid}`, { shared: true });
  await s.json(ann, `/api/chats/${mine.id}/last`);
  assert.ok(!(await rows(s)).some((r) => r.action === 'chat.read'), 'a team member reading a team chat is not recorded');
  await s.json(admin, `/api/chats/${mine.id}/last`);
  await has(s, 'chat.read', { user_id: admin.id, target: `chat=${mine.id}`, team_id: s.red });

  // an agent's command
  await s.tool(mine.id, '/api/terminal/run', { command: `echo ${SECRET}` });
  await has(s, 'command.run', { actor: 'agent', ref: mine.id, user_id: ann.id });

  // terminals: a request Caddy asks about, and the WebSocket that passes through
  const auth = (p, method, uri) => fetch(`${s.base}/auth?terminal`, { headers: { authorization: `Bearer ${'k'.repeat(16)}`, cookie: p.cookie, 'x-forwarded-method': method, 'x-forwarded-uri': uri, origin: 'https://home.test', 'x-forwarded-host': 'home.test' } });
  await auth(ann, 'POST', `/tmux/api/sessions?token=${SECRET}`);
  await has(s, 'terminal.request', { target: 'POST /tmux/api/sessions', user_id: ann.id });
  await auth(vic, 'GET', '/tmux/api/sessions');
  await has(s, 'refused', { user_id: vic.id, result: 'refused' });
  await new Promise((done) => {
    const req = http.request(`${s.base}/terminal/ws?session=main`, { headers: { connection: 'Upgrade', upgrade: 'websocket', 'x-homebot-key': 'k'.repeat(16), cookie: ann.cookie, origin: 'https://home.test', 'x-forwarded-host': 'home.test' } });
    req.on('response', done).on('upgrade', done).on('error', done);
    req.end();
  });
  await has(s, 'terminal.open', { target: 'session=main', user_id: ann.id });

  // the server's own way back in
  await newAdminPassword(s.dbUrl, admin.email, { N: 2 ** 10, r: 8, p: 1 });
  await has(s, 'password.server-reset', { actor: 'server' });

  assert.ok(!JSON.stringify(await rows(s)).includes(SECRET), 'no secret is in the log');
  assert.deepEqual(await checkAudit(s.dbUrl), []);
});

test('a change that cannot be recorded does not happen', { skip: !url }, async (t) => {
  t.mock.method(console, 'error', () => {});
  const s = await setup(t);
  await s.sql('revoke insert on audit from homebot_app');
  assert.equal(await s.status(s.admin, '/api/teams', { name: 'Green' }), 503);
  assert.equal((await s.sql("select 1 from teams where name = 'Green'")).length, 0);
  assert.equal((await fetch(`${s.base}/api/auth/login`, { method: 'POST', headers: { authorization: `Bearer ${'k'.repeat(16)}`, origin: 'https://home.test', 'x-forwarded-host': 'home.test' }, body: JSON.stringify({ email: s.ann.email, password: PASSWORD }) })).status, 503);
});

test('the service’s user cannot change or remove rows, and the check finds who did', { skip: !url }, async (t) => {
  const s = await setup(t);
  const record = createAudit(s.db);
  for (const action of ['one', 'two', 'three', 'four']) await record({ action, user: s.admin.id });
  for (const sql of ["update audit set action = 'x'", 'delete from audit', 'truncate audit', 'update audit_chain set last = last', 'alter table audit disable trigger link']) {
    await assert.rejects(s.db.service((c) => c.query(sql)), /permission denied|must be owner/, sql);
  }
  // only the organisation's administrator reads them
  const read = (who) => s.db.as(who, async (c) => (await c.query('select 1 from audit')).rowCount);
  assert.ok(await read(s.admin.who) > 4);
  assert.equal(await read(s.ann.who), 0);
  assert.equal(await read(s.eve.who), 1, 'the other organisation sees only its own sign-in');
  assert.deepEqual(await checkAudit(s.dbUrl), []);

  const id = async (action) => Number((await s.sql('select id from audit where action = $1', [action]))[0].id);
  const two = await id('two'), three = await id('three'), four = await id('four');
  await s.sql("update audit set target = 'other' where id = $1", [two]);
  assert.deepEqual((await checkAudit(s.dbUrl)).map((r) => r.id), [two]);
  await s.sql("update audit set target = '' where id = $1", [two]);
  const gone = await s.sql('delete from audit where id = $1 returning *', [three]);
  assert.deepEqual((await checkAudit(s.dbUrl)).map((r) => r.id), [four]);
  assert.equal(gone.length, 1);
  await s.sql('delete from audit where id >= $1', [two]);
  assert.match((await checkAudit(s.dbUrl))[0].why, /after it are missing/);
});

test('the purge removes only what is past its time, and what is left still checks', { skip: !url }, async (t) => {
  const s = await setup(t);
  const record = createAudit(s.db);
  await assert.rejects(s.sql('update orgs set audit_days = 1'), /check/);
  assert.equal((await s.db.query('select homebot_audit_purge() as n'))[0].n, 0);
  // rows cannot be back-dated through the trigger, so age them behind its back and re-chain
  const c = new pg.Client({ connectionString: s.dbUrl });
  await c.connect();
  const before = (await c.query('select count(*)::int as n from audit where org_id = $1', [s.admin.who.org])).rows[0].n;
  await c.query("update audit set at = at - interval '400 days' where org_id = $1", [s.admin.who.org]);
  await c.query(`do $$ declare a audit; h bytea := ''; begin
    for a in select * from audit where org_id = '${s.admin.who.org}' order by id loop
      a.prev := h; h := homebot_audit_hash(a);
      update audit set prev = a.prev, hash = h where id = a.id;
    end loop;
    update audit_chain set last = h where org_id = '${s.admin.who.org}';
  end $$`);
  await c.end();
  await record({ action: 'new', org: s.admin.who.org });
  assert.equal((await s.db.query('select homebot_audit_purge() as n'))[0].n, before);
  assert.deepEqual(await checkAudit(s.dbUrl), []);
});

test('joining, resetting a password and two-step sign-in are recorded as they change things', { skip: !url }, async (t) => {
  t.mock.method(console, 'error', () => {});
  const s = await setup(t);
  const post = async (route, body, cookie = '') => {
    const r = await fetch(s.base + route, { method: 'POST', headers: { authorization: `Bearer ${'k'.repeat(16)}`, origin: 'https://home.test', 'x-forwarded-host': 'home.test', cookie }, body: JSON.stringify(body) });
    return { status: r.status, body: await r.json(), cookie: r.headers.get('set-cookie')?.split(';')[0] };
  };
  const token = (link) => link.split('=').pop();
  const invite = (await s.json(s.admin, '/api/invitations', { email: 'new@example.test', role: 'member' })).link;
  assert.equal((await post('/api/auth/join', { token: token(invite), password: SECRET })).status, 200);
  await has(s, 'invitation.join', { result: 'allowed' });
  const reset = (await s.json(s.admin, '/api/people/reset-link', { id: s.ann.id })).link;
  assert.equal((await post('/api/auth/reset', { token: token(reset), password: SECRET })).status, 200);
  await has(s, 'password.reset', { result: 'allowed' });

  const app = (secret, ahead) => code(fromBase32(secret), Math.floor(Date.now() / 30_000) + ahead);
  const { secret } = (await post('/api/auth/two-step/start', {}, s.dave.cookie)).body;
  assert.equal((await post('/api/auth/two-step/confirm', { code: app(secret, 0) }, s.dave.cookie)).status, 200);
  await has(s, 'two-step.on', { user_id: s.dave.id });
  const half = await post('/api/auth/login', { email: s.dave.email, password: PASSWORD });
  assert.equal((await post('/api/auth/two-step', { code: '000000x' }, half.cookie)).status, 401);
  await has(s, 'auth.two-step', { result: 'failed' });
  assert.equal((await post('/api/auth/two-step', { code: app(secret, 1) }, half.cookie)).status, 200);
  await has(s, 'auth.two-step', { result: 'allowed', user_id: s.dave.id });
  await post('/api/auth/logout', {}, half.cookie);
  await has(s, 'auth.logout', { user_id: s.dave.id });
  assert.ok(!JSON.stringify(await rows(s)).includes(SECRET));
  assert.deepEqual(await checkAudit(s.dbUrl), []);
});
