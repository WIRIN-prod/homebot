// The account page, and removing or suspending a person. Needs TEST_DATABASE_URL, like auth.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { createAuth } from '../auth.js';
import { createDb } from '../db.js';
import { createServer } from '../server.js';
import { createStore } from '../store.js';
import { createTables } from '../tables.js';
import { createTeams } from '../teams.js';
import { createWorkspace } from '../workspace.js';

const url = process.env.TEST_DATABASE_URL;
const cost = { N: 2 ** 10, r: 8, p: 1 };
const KEY = 'k'.repeat(16), IDENTITY = 'identity-secret-for-tests', PASSPHRASE = 'the-old-passphrase';
const OWNER = { email: 'owner@example.test', password: 'a long enough password' };
const PASSWORD = 'another long password';
const SITE = 'https://homebot.test:18443';
const until = async (check, what) => { for (let i = 0; i < 200; i += 1) { if (await check()) return; await new Promise((ok) => setTimeout(ok, 10)); } assert.fail(what); };

// stands in for tmuxlab: takes the upgrade and echoes what it is sent
async function terminalServer(t) {
  const seen = [], sockets = new Set();
  const server = http.createServer();
  server.on('upgrade', (req, socket) => {
    seen.push({ url: req.url, headers: req.headers });
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.pipe(socket);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => { for (const s of sockets) s.destroy(); server.close(); });
  return { seen, sockets, at: `127.0.0.1:${server.address().port}` };
}

// agents that work until stopped
function standInHub() {
  let n = 0;
  const running = new Set(), released = [];
  return {
    running, released, providers: ['claude'],
    use() {}, onNews() {}, onEnd() {}, setMode() {}, note() {}, forget() {},
    create: async () => { const key = `claude:${++n}`; running.add(key); return key; },
    send: async (key) => { running.add(key); return { queued: false }; },
    state: (key) => ({ state: running.has(key) ? 'working' : 'idle', line: '' }),
    release: (key) => { running.delete(key); released.push(key); },
    subscribe: async () => () => {},
    list: async () => ({ chats: [] }),
    info: async () => ({}),
  };
}

async function setup(t, more = {}) {
  const name = `r${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const run = async (at, sql, values) => { const c = new pg.Client({ connectionString: at }); await c.connect(); try { return (await c.query(sql, values)).rows; } finally { await c.end(); } };
  await run(url, `create database ${name}`);
  const at = new URL(url);
  at.pathname = `/${name}`;
  const db = createDb(at.href);
  const auth = createAuth(db, { passphrase: PASSPHRASE, cost, site: SITE });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'removal-'));
  const hub = standInHub();
  const workspace = createWorkspace({ hub, file: path.join(dir, 'workspace.json'), every: 0, tables: createTables(db, dir), record: createStore(db).own });
  const terminals = await terminalServer(t);
  const server = createServer({ hub, workspace, key: KEY, auth, db, teams: createTeams(db), identityKey: IDENTITY, terminals: terminals.at, dataDir: dir, ...more });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(async () => { server.closeAllConnections(); server.close(); await db.close(); await run(url, `drop database ${name} with (force)`); });
  const port = server.address().port;
  const own = { origin: 'https://home.test', 'x-forwarded-host': 'home.test', 'x-forwarded-for': '10.0.0.1' };
  const ask = (route, { cookie, body, method = body ? 'POST' : 'GET' } = {}) => fetch(`http://127.0.0.1:${port}${route}`,
    { method, body: body && JSON.stringify(body), headers: { authorization: `Bearer ${KEY}`, ...own, ...(cookie ? { cookie } : {}) } });
  const json = async (route, options) => (await ask(route, options)).json();
  const status = async (route, options) => { const r = await ask(route, options); await r.body?.cancel(); return r.status; };
  const cookieOf = (res) => res.headers.get('set-cookie')?.split(';')[0];
  const made = await ask('/api/auth/setup', { body: { passphrase: PASSPHRASE, name: 'Owner', ...OWNER } });
  const owner = cookieOf(made);
  assert.ok(owner, `set up: ${made.status} ${await made.text()}`);
  const signIn = async (email, password = PASSWORD) => cookieOf(await ask('/api/auth/login', { body: { email, password } }));
  const invite = async (email, role = 'member') => json('/api/invitations', { cookie: owner, body: { email, role } });
  const join = async (email, role) => {
    const invited = await invite(email, role), { link } = invited;
    assert.ok(link, `invited: ${JSON.stringify(invited)}`);
    const cookie = cookieOf(await ask('/api/auth/join', { body: { token: link.split('#invite=')[1], name: email.split('@')[0], password: PASSWORD } }));
    assert.ok(cookie, 'joined');
    const { people, me } = await json('/api/people', { cookie: owner });
    return { cookie, id: people.find((p) => p.email === email).id, owner: me };
  };
  // the terminal's WebSocket, as Caddy passes it on
  const terminal = (cookie, { key = KEY, origin = 'https://home.test' } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', path: '/terminal/ws?s=main', headers: { connection: 'Upgrade', upgrade: 'websocket', origin, host: 'home.test', 'x-homebot-key': key, authorization: 'Bearer tmux-key', ...(cookie ? { cookie } : {}) } });
    req.on('upgrade', (res, socket) => { const it = { status: 101, socket, closed: false }; socket.on('error', () => {}); socket.on('close', () => { it.closed = true; }); socket.resume(); resolve(it); });
    req.on('response', (res) => { res.resume(); resolve({ status: res.statusCode }); });
    req.on('error', reject);
    req.end();
  });
  const stream = async (cookie, id = 'claude:x') => {
    const res = await ask(`/api/chats/${id}/events`, { cookie });
    const it = { status: res.status, closed: false };
    res.text().then(() => { it.closed = true; }, () => { it.closed = true; });
    return it;
  };
  const chat = async (cookie) => {
    const { session } = await json('/api/sessions', { cookie, body: { provider: 'claude', cwd: dir } });
    return (await json(`/api/sessions/${session.id}/send`, { cookie, body: { text: 'go' } })).chat;
  };
  return { server, ask, json, status, owner, join, invite, signIn, terminal, stream, chat, hub, workspace, terminals, dir, sql: (text, values) => run(at.href, text, values) };
}

const sam = 'sam@example.test';

test('removing a person ends their streams, terminals, agents and schedules, and refuses what follows', { skip: !url }, async (t) => {
  const s = await setup(t);
  const them = await s.join(sam);
  const theirs = await s.chat(them.cookie), ours = await s.chat(s.owner);
  assert.equal((await s.stream(them.cookie, ours)).status, 404, 'another’s chat is not there for them');
  const stream = await s.stream(them.cookie, theirs), mine = await s.stream(s.owner);
  const term = await s.terminal(them.cookie), myTerm = await s.terminal(s.owner);
  assert.deepEqual([stream.status, term.status], [200, 101]);
  assert.equal(s.terminals.seen[0].url, '/ws?s=main');
  assert.equal(s.terminals.seen[0].headers.authorization, 'Bearer tmux-key', 'the key Caddy added is passed on');
  assert.ok(!s.terminals.seen[0].headers.cookie && !s.terminals.seen[0].headers['x-homebot-key'], 'neither the cookie nor the service key goes further');
  s.workspace.saveProjects([{ id: 'p1', label: 'P', cwd: s.dir, team: (await s.json('/api/teams', { cookie: s.owner, body: { name: 'Red' } })).id }]);
  await s.json('/api/teams/members', { cookie: s.owner, body: { team: s.workspace.view().projects[0].team, person: them.id, role: 'member' } });
  const made = await s.json('/api/schedules', { cookie: them.cookie, body: { project: 'p1', provider: 'claude', text: 'later', at: Date.now() + 100_000, repeat: 'daily' } });
  assert.ok(made.schedule, JSON.stringify(made));

  assert.equal(await s.status('/api/people/remove', { cookie: s.owner, body: { id: them.id, data: 'keep' } }), 200);
  await until(() => stream.closed && term.closed, 'their stream and terminal end');
  await until(() => s.terminals.sockets.size === 1, 'and the terminal server is let go of');
  assert.deepEqual([mine.closed, myTerm.closed], [false, false]);
  assert.deepEqual([...s.hub.running], [ours]);
  assert.ok(s.hub.released.includes(theirs));
  const [schedule] = s.workspace.view().schedules;
  assert.ok(schedule.failed && schedule.off, 'kept, but it no longer runs');
  assert.deepEqual([await s.status('/api/chats', { cookie: them.cookie }), await s.status('/auth', { cookie: them.cookie }), (await s.terminal(them.cookie)).status], [403, 401, 401]);
  assert.equal(await s.status('/api/auth/login', { body: { email: sam, password: PASSWORD } }), 401);
  // their address can be invited again
  const again = await s.join(sam);
  assert.notEqual(again.id, them.id);
});

test('a terminal is opened only by Homebot’s own page, signed in, by way of Caddy', { skip: !url }, async (t) => {
  const s = await setup(t);
  assert.equal((await s.terminal(undefined)).status, 401);
  assert.equal((await s.terminal(s.owner, { key: 'wrong-wrong-wrong' })).status, 401);
  assert.equal((await s.terminal(s.owner, { origin: 'https://evil.test' })).status, 403);
  assert.equal(s.terminals.seen.length, 0);
});

test('suspending keeps the account for later, and only an administrator can do any of it', { skip: !url }, async (t) => {
  const s = await setup(t);
  const them = await s.join(sam), other = await s.join('kim@example.test');
  for (const route of ['remove', 'suspend', 'restore', 'data']) {
    assert.equal(await s.status(`/api/people/${route}`, { cookie: other.cookie, body: { id: them.id, data: 'delete' } }), 403, route);
  }
  assert.equal(await s.status('/api/people/suspend', { cookie: s.owner, body: { id: them.id } }), 200);
  assert.equal(await s.status('/api/chats', { cookie: them.cookie }), 403);
  assert.equal(await s.status('/api/auth/login', { body: { email: sam, password: PASSWORD } }), 401);
  const listed = (await s.json('/api/people', { cookie: s.owner })).people.find((p) => p.id === them.id);
  assert.equal(listed.suspended, true);
  assert.equal(await s.status('/api/invitations', { cookie: s.owner, body: { email: sam, role: 'member' } }), 409, 'the address is still theirs');
  assert.equal(await s.status('/api/people/restore', { cookie: s.owner, body: { id: them.id } }), 200);
  assert.equal(await s.status('/api/chats', { cookie: them.cookie }), 403, 'the old sign-in stays ended');
  assert.ok(await s.signIn(sam));
});

test('the last administrator cannot be removed or suspended, and nobody removes themselves', { skip: !url }, async (t) => {
  const s = await setup(t);
  const second = await s.join(sam, 'admin');
  const me = second.owner;
  assert.equal(await s.status('/api/people/remove', { cookie: s.owner, body: { id: me, data: 'keep' } }), 409, 'themselves');
  assert.equal(await s.status('/api/people/suspend', { cookie: s.owner, body: { id: second.id } }), 200);
  for (const route of ['remove', 'suspend']) {
    const res = await s.ask(`/api/people/${route}`, { cookie: s.owner, body: { id: me, data: 'keep' } });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /last administrator/);
  }
  assert.equal(await s.status('/api/people/restore', { cookie: s.owner, body: { id: second.id } }), 200);
  const back = await s.signIn(sam);
  assert.equal(await s.status('/api/people/remove', { cookie: back, body: { id: me, data: 'keep' } }), 200);
  assert.equal(await s.status('/api/chats', { cookie: s.owner }), 403);
});

test('an administrator of another organisation reaches nobody here', { skip: !url }, async (t) => {
  const s = await setup(t);
  const them = await s.join(sam);
  const [{ id: org }] = await s.sql("insert into orgs (name) values ('Other') returning id");
  const [{ id: stranger }] = await s.sql("insert into users (org_id, email) values ($1, 'x@other.test') returning id", [org]);
  for (const route of ['remove', 'suspend', 'restore']) assert.equal(await s.status(`/api/people/${route}`, { cookie: s.owner, body: { id: stranger, data: 'keep' } }), 404, route);
  assert.equal(await s.status('/api/people/remove', { cookie: s.owner, body: { id: them.id, data: 'hand', to: stranger } }), 404);
  assert.equal(await s.status('/api/chats', { cookie: them.cookie }), 200, 'nothing was half done');
});

test('what a removed person owned stays until it is handed over or deleted', { skip: !url }, async (t) => {
  const s = await setup(t);
  const them = await s.join(sam);
  const theirs = await s.chat(them.cookie);
  await s.status('/api/people/remove', { cookie: s.owner, body: { id: them.id, data: 'keep' } });
  let { left } = await s.json('/api/people', { cookie: s.owner });
  assert.deepEqual(left.map((p) => [p.email, p.owns]), [[sam, 1]]);
  assert.equal(await s.status('/api/people/data', { cookie: s.owner, body: { id: them.id, data: 'hand', to: them.id } }), 404, 'not to someone removed');
  assert.equal(await s.status('/api/people/data', { cookie: s.owner, body: { id: them.id, data: 'hand', to: them.owner } }), 200);
  assert.equal(s.workspace.view().sessions.find((x) => x.chat === theirs).by, them.owner);
  assert.deepEqual((await s.json('/api/people', { cookie: s.owner })).left, []);
  // and deleted
  const kim = await s.join('kim@example.test');
  const gone = await s.chat(kim.cookie);
  await s.status('/api/people/remove', { cookie: s.owner, body: { id: kim.id, data: 'delete' } });
  assert.ok(s.workspace.view().sessions.some((x) => x.chat === gone), 'not before the wait is over');
  await s.sql('update deletions set due = now()');
  await s.server.data.deletions.run();
  assert.ok(!s.workspace.view().sessions.some((x) => x.chat === gone));
});

test('the account page: your name, your password, and where you are signed in', { skip: !url }, async (t) => {
  const s = await setup(t);
  const them = await s.join(sam);
  const phone = await s.signIn(sam), tablet = await s.signIn(sam);
  assert.equal(await s.status('/api/account/name', { cookie: phone, body: { name: ' Sam Lee ' } }), 200);
  const account = await s.json('/api/account', { cookie: phone });
  assert.deepEqual([account.email, account.name, account.sessions.length, account.sessions.filter((x) => x.current).length], [sam, 'Sam Lee', 3, 1]);
  assert.ok(account.sessions.every((x) => x.address === '10.0.0.1' && x.seen && !('token_hash' in x)));
  // only your own
  const theirs = (await s.json('/api/account', { cookie: s.owner })).sessions[0];
  assert.equal(await s.status('/api/account/sessions/end', { cookie: phone, body: { id: theirs.id } }), 404);
  const onTablet = (await s.json('/api/account', { cookie: tablet })).sessions.find((x) => x.current);
  const live = await s.stream(tablet), term = await s.terminal(tablet);
  assert.equal(await s.status('/api/account/sessions/end', { cookie: phone, body: { id: onTablet.id } }), 200);
  await until(() => live.closed && term.closed, 'its stream and terminal end at once');
  assert.equal(await s.status('/api/chats', { cookie: tablet }), 403);
  assert.equal(await s.status('/api/account/sessions/end-others', { cookie: phone, body: {} }), 200);
  assert.equal(await s.status('/api/chats', { cookie: them.cookie }), 403);
  assert.equal((await s.json('/api/account', { cookie: phone })).sessions.length, 1);
  // a new password takes the old one, and ends the other sign-ins
  const laptop = await s.signIn(sam);
  assert.equal(await s.status('/api/account/password', { cookie: phone, body: { password: 'not the password', next: 'a brand new password' } }), 403);
  assert.equal(await s.status('/api/account/password', { cookie: phone, body: { password: PASSWORD, next: 'short' } }), 400);
  assert.equal(await s.status('/api/account/password', { cookie: phone, body: { password: PASSWORD, next: 'a brand new password' } }), 200);
  assert.deepEqual([await s.status('/api/chats', { cookie: phone }), await s.status('/api/chats', { cookie: laptop })], [200, 403]);
  assert.ok(await s.signIn(sam, 'a brand new password'));
});
