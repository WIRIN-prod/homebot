// Sign-in against a real Postgres: TEST_DATABASE_URL=postgres://user:password@127.0.0.1:port/database
import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { checkPassword, createAuth, hashPassword } from '../auth.js';
import { newAdminPassword } from '../admin-password.js';
import { createDb } from '../db.js';
import { createServer } from '../server.js';
import { readIdentity, requestIsAuthorized, signIdentity } from '../../lib/auth.js';

const url = process.env.TEST_DATABASE_URL;
const cost = { N: 2 ** 10, r: 8, p: 1 }; // the real one takes a quarter of a second each time
const KEY = 'k'.repeat(16), IDENTITY = 'identity-secret-for-tests', PASSPHRASE = 'the-old-passphrase';
const ME = { email: 'owner@example.test', password: 'a long enough password' };

test('a password is stored as a salted scrypt hash, at full cost by default', async () => {
  const a = await hashPassword(ME.password), b = await hashPassword(ME.password);
  assert.match(a, /^scrypt\$131072\$8\$1\$/);
  assert.notEqual(a, b);
  assert.ok(await checkPassword(ME.password, a));
  assert.ok(!await checkPassword(`${ME.password}x`, a));
  assert.ok(!await checkPassword(ME.password, null));
});

test('the identity header cannot be made, altered or kept past its minute', () => {
  const now = Date.now(), good = signIdentity({ user: 'u', org: 'o', id: 's' }, IDENTITY, now);
  assert.deepEqual(readIdentity(good, IDENTITY, now), { user: 'u', org: 'o', session: 's', expires: Math.floor(now / 1000) + 60 });
  const [text, sig] = good.split('.');
  const other = Buffer.from(JSON.stringify({ user: 'admin', expires: 9e9 })).toString('base64url');
  for (const bad of ['', text, `${other}.${sig}`, `${good}x`, `${good}.x`, signIdentity({ user: 'u' }, 'another-key', now)]) assert.equal(readIdentity(bad, IDENTITY, now), null, bad);
  assert.equal(readIdentity(good, IDENTITY, now + 61_000), null);
  process.env.AUTH_SECRET = IDENTITY;
  assert.ok(requestIsAuthorized(new Request('https://x', { headers: { 'x-homebot-identity': good } })));
  assert.ok(!requestIsAuthorized(new Request('https://x', { headers: { cookie: `__Host-homebot_session=${good}` } })));
});

test('with no database, nobody is let in', async () => {
  const auth = createAuth(createDb(undefined), { passphrase: PASSPHRASE, cost });
  await assert.rejects(auth.signIn(ME, { address: 'a' }), (e) => e.status === 503);
  await assert.rejects(auth.who({ cookie: `__Host-homebot_session=${'a'.repeat(43)}` }), (e) => e.status === 503);
});

// a database of its own, dropped afterwards
async function setup(t, more = {}) {
  const name = `a${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const run = async (at, sql, values) => { const c = new pg.Client({ connectionString: at }); await c.connect(); try { return (await c.query(sql, values)).rows; } finally { await c.end(); } };
  await run(url, `create database ${name}`);
  const at = new URL(url);
  at.pathname = `/${name}`;
  const db = createDb(at.href);
  const auth = createAuth(db, { passphrase: PASSPHRASE, cost });
  const hub = { subscribe: async () => () => {}, list: async () => ({ chats: [] }) };
  const server = createServer({ hub, workspace: {}, key: KEY, auth, identityKey: IDENTITY, ...more });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(async () => { server.closeAllConnections(); server.close(); await db.close(); await run(url, `drop database ${name} with (force)`); });
  const own = { origin: 'https://home.test', 'x-forwarded-host': 'home.test', 'x-forwarded-for': '10.0.0.1' };
  const ask = (path, { cookie, body, headers = {}, method = body ? 'POST' : 'GET', key = KEY } = {}) => fetch(`http://127.0.0.1:${server.address().port}${path}`,
    { method, body: body && JSON.stringify(body), headers: { authorization: `Bearer ${key}`, ...own, ...(cookie ? { cookie } : {}), ...headers } });
  const cookieOf = (res) => res.headers.get('set-cookie')?.split(';')[0];
  const first = async () => cookieOf(await ask('/api/auth/setup', { body: { passphrase: PASSPHRASE, name: 'Owner', ...ME } }));
  return { auth, ask, cookieOf, first, sql: (text, values) => run(at.href, text, values), url: at.href };
}

test('the passphrase makes the first administrator once, and after that signs nothing in', { skip: !url }, async (t) => {
  const { ask, cookieOf, sql } = await setup(t);
  assert.deepEqual(await (await ask('/api/auth/state')).json(), { setUp: false });
  assert.equal((await ask('/api/auth/setup', { body: { passphrase: 'wrong', ...ME } })).status, 401);
  assert.equal((await ask('/api/auth/setup', { body: { passphrase: PASSPHRASE, email: ME.email, password: 'short' } })).status, 400);
  const made = await ask('/api/auth/setup', { body: { passphrase: PASSPHRASE, ...ME } });
  assert.equal(made.status, 200);
  assert.match(made.headers.get('set-cookie'), /^__Host-homebot_session=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=1209600$/);
  assert.deepEqual(await (await ask('/api/auth/state')).json(), { setUp: true });
  assert.equal((await ask('/api/auth/setup', { body: { passphrase: PASSPHRASE, email: 'second@example.test', password: ME.password } })).status, 409);
  assert.equal((await ask('/api/auth/login', { body: { password: PASSPHRASE } })).status, 400);
  assert.equal((await ask('/api/auth/login', { body: { email: ME.email, password: PASSPHRASE } })).status, 401);
  assert.deepEqual(await sql('select role from memberships'), [{ role: 'admin' }]);
  const [stored] = await sql('select token_hash from auth_sessions');
  assert.ok(!stored.token_hash.toString('base64url').includes(cookieOf(made).split('=')[1]), 'only a hash is kept');
});

test('forged, altered, expired, idle and ended sessions are refused, on every way in', { skip: !url }, async (t) => {
  const { ask, cookieOf, first, sql } = await setup(t);
  const cookie = await first();
  const ways = ['/auth', '/api/chats', `/api/chats/claude:x/events`];
  const statuses = async (c) => Promise.all(ways.map(async (w) => { const r = await ask(w, { cookie: c }); await r.body.cancel(); return r.status; }));
  assert.deepEqual(await statuses(cookie), [200, 200, 200]);
  const refused = [401, 403, 403];
  assert.deepEqual(await statuses(undefined), refused);
  assert.deepEqual(await statuses(`__Host-homebot_session=${'A'.repeat(43)}`), refused, 'forged');
  assert.deepEqual(await statuses(`${cookie.slice(0, -1)}${cookie.endsWith('A') ? 'B' : 'A'}`), refused, 'altered');
  for (const [column, past] of [['expires', "now() - interval '1 second'"], ['seen', "now() - interval '7 days 1 second'"]]) {
    const other = cookieOf(await ask('/api/auth/login', { body: ME }));
    assert.deepEqual(await statuses(other), [200, 200, 200]);
    await sql(`update auth_sessions set ${column} = ${past} where created = (select max(created) from auth_sessions)`);
    assert.deepEqual(await statuses(other), refused, column);
  }
  const ended = cookieOf(await ask('/api/auth/login', { body: ME }));
  const out = await ask('/api/auth/logout', { cookie: ended, method: 'POST' });
  assert.match(out.headers.get('set-cookie'), /Max-Age=0$/);
  assert.deepEqual(await statuses(ended), refused, 'signed out');
  assert.deepEqual(await statuses(cookie), [200, 200, 200], 'another sign-in stays');
  await sql('update users set removed = now()');
  assert.deepEqual(await statuses(cookie), refused, 'removed');
});

test('/auth names the person in a signed header, holds the origin rule, and serves pages to anyone', { skip: !url }, async (t) => {
  const { ask, first } = await setup(t);
  const cookie = await first();
  const named = await ask('/auth?pages', { cookie });
  assert.ok(readIdentity(named.headers.get('x-homebot-identity'), IDENTITY));
  const anon = await ask('/auth?pages', { headers: { 'x-homebot-identity': 'made.up' } });
  assert.deepEqual([anon.status, anon.headers.get('x-homebot-identity')], [200, null]);
  assert.equal((await ask('/auth', { cookie, headers: { 'x-forwarded-method': 'POST', origin: 'https://evil.test' } })).status, 403);
  assert.equal((await ask('/auth', { cookie, key: 'wrong-wrong-wrong' })).status, 401, 'only Caddy asks');
  assert.equal((await ask('/api/auth/login', { body: ME, headers: { origin: 'https://evil.test' } })).status, 403);
});

test('an open stream ends with its session', { skip: !url }, async (t) => {
  const { ask, first } = await setup(t, { streamCheck: 20 });
  const cookie = await first();
  const stream = await ask('/api/chats/claude:x/events', { cookie });
  await ask('/api/auth/logout', { cookie, method: 'POST' });
  await stream.text(); // resolves only once the service closes it
});

test('wrong tries are limited by address and by account, and the count is in the database', { skip: !url }, async (t) => {
  const { ask, first, url: at } = await setup(t);
  await first();
  const login = (email, address, password = 'not the password') => ask('/api/auth/login', { body: { email, password }, headers: { 'x-forwarded-for': address } });
  // at once, so none gets in before the others are counted
  const burst = await Promise.all(Array.from({ length: 8 }, () => login('nobody@example.test', '10.1.0.1')));
  assert.ok(burst.filter((r) => r.status === 401).length <= 5);
  assert.ok(burst.every((r) => [401, 429].includes(r.status)));
  for (let i = 0; i < 20; i += 1) await login(ME.email, `10.2.0.${i}`);
  assert.equal((await login(ME.email, '10.3.0.1', ME.password)).status, 429, 'the account');
  // a new service on the same database, as after a restart
  const db = createDb(at);
  await assert.rejects(createAuth(db, { cost }).signIn(ME, { address: '10.3.0.2' }), (e) => e.status === 429);
  await db.close();
  const password = await newAdminPassword(at, ME.email, cost);
  assert.equal((await login(ME.email, '10.1.0.1', password)).status, 200, 'the server command lets the account back in');
  await assert.rejects(newAdminPassword(at, 'nobody@example.test', cost), /owner@example\.test/);
});
