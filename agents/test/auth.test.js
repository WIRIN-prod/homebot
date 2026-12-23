// Sign-in against a real Postgres: TEST_DATABASE_URL=postgres://user:password@127.0.0.1:port/database
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import pg from 'pg';
import { checkPassword, createAuth, hashPassword } from '../auth.js';
import { createMail, siteAddress } from '../mail.js';
import { newAdminPassword } from '../admin-password.js';
import { createDb } from '../db.js';
import { createServer } from '../server.js';
import { readIdentity, requestIsAuthorized, signIdentity } from '../../lib/auth.js';

const url = process.env.TEST_DATABASE_URL;
const cost = { N: 2 ** 10, r: 8, p: 1 }; // the real one takes a quarter of a second each time
const KEY = 'k'.repeat(16), IDENTITY = 'identity-secret-for-tests', PASSPHRASE = 'the-old-passphrase';
const ME = { email: 'owner@example.test', password: 'a long enough password' };
const SITE = 'https://homebot.test:18443';
const tokenIn = (link, kind) => link.match(new RegExp(`^${SITE}/join#${kind}=([\\w-]{43})$`))[1];
const changed = (token) => `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`;

// a stand-in mail server on this machine: it keeps what it is sent, and nothing goes anywhere
async function mailServer(t) {
  const got = [];
  const server = net.createServer((socket) => {
    let buffer = '', to = [], data = false;
    socket.write('220 stand-in\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (;;) {
        const end = buffer.indexOf(data ? '\r\n.\r\n' : '\r\n');
        if (end < 0) return;
        const part = buffer.slice(0, end);
        buffer = buffer.slice(end + (data ? 5 : 2));
        if (data) {
          got.push({ to, raw: part, text: part.replace(/=\r\n/g, '').replace(/=3D/g, '=') });
          data = false; to = [];
          socket.write('250 ok\r\n');
          continue;
        }
        if (/^RCPT TO:/i.test(part)) to.push(part.match(/<(.*)>/)[1]);
        if (/^DATA/i.test(part)) { data = true; socket.write('354 go\r\n'); } else socket.write(/^QUIT/i.test(part) ? '221 bye\r\n' : '250 ok\r\n');
      }
    });
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const arrived = async (n) => {
    for (let i = 0; i < 200 && got.length < n; i += 1) await new Promise((ok) => setTimeout(ok, 25));
    assert.equal(got.length, n, 'mails');
    return got[n - 1];
  };
  return { got, arrived, mail: createMail({ url: `smtp://127.0.0.1:${server.address().port}`, from: 'homebot@example.test' }) };
}

test('links point at the configured address, and mail has one recipient', async (t) => {
  assert.equal(siteAddress('https://a.test:18443, https://192.0.2.1:18443'), 'https://a.test:18443');
  assert.equal(siteAddress('b.test/path'), 'https://b.test');
  assert.equal(siteAddress(undefined), 'https://homebot.local:18443');
  assert.equal(createMail({ url: '' }), null);
  const post = await mailServer(t);
  await assert.rejects(post.mail({ to: 'one,two@example.test', subject: 's', text: 't' }), /recipient/);
  await post.mail({ to: 'one@example.test', subject: 's', text: 't' });
  assert.deepEqual((await post.arrived(1)).to, ['one@example.test']);
});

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
  const auth = createAuth(db, { passphrase: PASSPHRASE, cost, site: SITE, ...more.accounts });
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
  assert.deepEqual(await (await ask('/api/auth/state')).json(), { setUp: false, mail: false });
  assert.equal((await ask('/api/auth/setup', { body: { passphrase: 'wrong', ...ME } })).status, 401);
  assert.equal((await ask('/api/auth/setup', { body: { passphrase: PASSPHRASE, email: ME.email, password: 'short' } })).status, 400);
  const made = await ask('/api/auth/setup', { body: { passphrase: PASSPHRASE, ...ME } });
  assert.equal(made.status, 200);
  assert.match(made.headers.get('set-cookie'), /^__Host-homebot_session=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=1209600$/);
  assert.deepEqual(await (await ask('/api/auth/state')).json(), { setUp: true, mail: false });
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

const PASSWORD = 'another long password';
const invited = async (ask, cookie, address, role = 'member') => tokenIn((await (await ask('/api/invitations', { cookie, body: { email: address, role } })).json()).link, 'invite');

test('an invitation makes one account, once, for the address it names', { skip: !url }, async (t) => {
  const { ask, cookieOf, first, sql } = await setup(t);
  const owner = await first();
  assert.equal((await ask('/api/invitations', { cookie: owner, body: { email: 'a@example.test', role: 'king' } })).status, 400);
  assert.equal((await ask('/api/invitations', { cookie: owner, body: { email: ME.email, role: 'member' } })).status, 409);
  const token = await invited(ask, owner, 'New@Example.test', 'viewer');
  const join = (body) => ask('/api/auth/join', { body: { password: PASSWORD, ...body } });
  assert.ok(!(await sql('select token_hash from invitations'))[0].token_hash.toString('base64url').includes(token), 'only a hash is kept');
  assert.equal((await join({ token: changed(token) })).status, 410, 'changed');
  assert.equal((await join({ token, password: 'short' })).status, 400, 'a refused password does not use the link up');
  assert.deepEqual(await (await ask('/api/auth/invitation', { body: { token } })).json(), { email: 'new@example.test' });
  // signed in as somebody else, and naming another address: the invited one is made, and the other sign-in ends
  const other = cookieOf(await ask('/api/auth/login', { body: ME }));
  const made = await ask('/api/auth/join', { cookie: other, body: { token, password: PASSWORD, name: 'New', email: 'thief@example.test', role: 'admin' } });
  assert.equal(made.status, 200);
  assert.equal((await ask('/api/chats', { cookie: other })).status, 403);
  assert.equal((await ask('/api/chats', { cookie: cookieOf(made) })).status, 200);
  assert.deepEqual(await sql("select u.email, m.role from users u join memberships m on m.user_id = u.id where u.email <> $1", [ME.email]), [{ email: 'new@example.test', role: 'viewer' }]);
  assert.equal((await join({ token })).status, 410, 'used twice');

  const late = await invited(ask, owner, 'late@example.test');
  await sql("update invitations set expires = now() - interval '1 second'");
  assert.equal((await join({ token: late })).status, 410, 'expired');

  const replaced = await invited(ask, owner, 'c@example.test'), cancelled = await invited(ask, owner, 'c@example.test');
  assert.equal((await join({ token: replaced })).status, 410, 'replaced by a newer one');
  const { invitations } = await (await ask('/api/people', { cookie: owner })).json();
  assert.equal(invitations.length, 1);
  assert.equal((await ask('/api/invitations/cancel', { cookie: owner, body: { id: invitations[0].id } })).status, 200);
  assert.equal((await join({ token: cancelled })).status, 410, 'cancelled');
});

test('only an administrator of the same organisation invites, cancels or makes reset links', { skip: !url }, async (t) => {
  const { ask, cookieOf, first, sql } = await setup(t);
  const owner = await first();
  await invited(ask, owner, 'waiting@example.test');
  const [{ id: waiting }] = await sql('select id from invitations');
  const [{ id: ownerId }] = await sql('select id from users');
  const tries = (cookie) => Promise.all([['/api/people'], ['/api/invitations', { email: 'x@example.test', role: 'admin' }], ['/api/invitations/cancel', { id: waiting }], ['/api/people/reset-link', { id: ownerId }]]
    .map(async ([at, body]) => (await ask(at, { cookie, body })).status));
  assert.deepEqual(await tries(undefined), [403, 403, 403, 403]);
  for (const role of ['member', 'viewer']) {
    const token = await invited(ask, owner, `${role}@example.test`, role);
    const cookie = cookieOf(await ask('/api/auth/join', { body: { token, password: PASSWORD } }));
    assert.deepEqual(await tries(cookie), [403, 403, 403, 403], role);
  }
  // an administrator of a second organisation sees and reaches nothing of the first
  const [{ id: org }] = await sql("insert into orgs (name) values ('Other') returning id");
  const [{ id: them }] = await sql('insert into users (org_id, email) values ($1, $2) returning id', [org, 'them@other.test']);
  await sql("insert into memberships (org_id, user_id, role) values ($1, $2, 'admin')", [org, them]);
  await sql("insert into identities (org_id, user_id, provider, subject, secret) values ($1, $2, 'password', 'them@other.test', $3)", [org, them, await hashPassword(PASSWORD, cost)]);
  const theirs = cookieOf(await ask('/api/auth/login', { body: { email: 'them@other.test', password: PASSWORD } }));
  const seen = await (await ask('/api/people', { cookie: theirs })).json();
  assert.deepEqual([seen.people.map((p) => p.email), seen.invitations], [['them@other.test'], []]);
  assert.equal((await ask('/api/invitations/cancel', { cookie: theirs, body: { id: waiting } })).status, 404);
  assert.equal((await ask('/api/people/reset-link', { cookie: theirs, body: { id: ownerId } })).status, 404);
});

test('a reset link works once for an hour and ends the sessions; asking tells nothing about who has an account', { skip: !url }, async (t) => {
  const post = await mailServer(t);
  const { ask, cookieOf, first, sql } = await setup(t, { accounts: { mail: post.mail } });
  const owner = await first();
  assert.deepEqual(await (await ask('/api/auth/state')).json(), { setUp: true, mail: true });
  // whatever address the request says it came to, the link is Homebot's own
  const forgot = async (address, ip) => {
    const r = await ask('/api/auth/forgot', { body: { email: address }, headers: { origin: 'https://evil.test', 'x-forwarded-host': 'evil.test', 'x-forwarded-for': ip } });
    return [r.status, await r.json()];
  };
  assert.deepEqual(await forgot('nobody@example.test', '10.4.0.1'), await forgot(ME.email, '10.4.0.2'));
  const mail = await post.arrived(1);
  assert.deepEqual(mail.to, [ME.email]);
  const token = tokenIn(mail.text.match(/https:\S+/)[0], 'reset');
  await forgot(ME.email, '10.4.0.3');
  const spare = tokenIn((await post.arrived(2)).text.match(/https:\S+/)[0], 'reset');
  const reset = async (body) => (await ask('/api/auth/reset', { body: { password: PASSWORD, ...body } })).status;
  assert.equal(await reset({ token: changed(token) }), 410, 'changed');
  assert.equal(await reset({ token, password: 'short' }), 400);
  assert.equal(await reset({ token }), 200);
  assert.equal((await ask('/api/chats', { cookie: owner })).status, 403, 'the other sessions end');
  assert.equal(await reset({ token }), 410, 'used twice');
  assert.equal(await reset({ token: spare }), 410, 'another link ends with it');
  assert.equal((await ask('/api/auth/login', { body: ME })).status, 401);
  const mine = cookieOf(await ask('/api/auth/login', { body: { email: ME.email, password: PASSWORD } }));

  await forgot(ME.email, '10.4.0.4');
  const late = tokenIn((await post.arrived(3)).text.match(/https:\S+/)[0], 'reset');
  await sql("update resets set expires = now() - interval '1 second'");
  assert.equal(await reset({ token: late }), 410, 'expired');
  assert.equal((await forgot(ME.email, '10.4.0.5'))[0], 429, 'no more mail to one address for a while');

  // wrong person: a link changes its own person's password and nobody else's
  const invite = await ask('/api/invitations', { cookie: mine, body: { email: 'b@example.test', role: 'member' } });
  assert.deepEqual(await invite.json(), { mailed: true }, 'a mailed link is not also shown');
  const join = tokenIn((await post.arrived(4)).text.match(/https:\S+/)[0], 'invite');
  assert.equal(await reset({ token: join }), 410, 'an invitation is not a reset link');
  await ask('/api/auth/join', { body: { token: join, password: 'the second person\'s own' } });
  const [{ id }] = await sql("select id from users where email = 'b@example.test'");
  assert.deepEqual(await (await ask('/api/people/reset-link', { cookie: mine, body: { id } })).json(), { mailed: true });
  const theirs = await post.arrived(5);
  assert.deepEqual(theirs.to, ['b@example.test']);
  assert.equal(await reset({ token: tokenIn(theirs.text.match(/https:\S+/)[0], 'reset'), password: 'changed by the second person' }), 200);
  assert.equal((await ask('/api/auth/login', { body: { email: ME.email, password: PASSWORD } })).status, 200);
});

test('without a mail server the administrator is given the links', { skip: !url }, async (t) => {
  const { ask, first, sql } = await setup(t);
  const owner = await first();
  assert.deepEqual(await (await ask('/api/auth/forgot', { body: { email: ME.email } })).json(), { mail: false });
  assert.deepEqual(await sql('select 1 from resets'), []);
  const [{ id }] = await sql('select id from users');
  const given = await (await ask('/api/people/reset-link', { cookie: owner, body: { id } })).json();
  assert.equal((await ask('/api/auth/reset', { body: { token: tokenIn(given.link, 'reset'), password: PASSWORD } })).status, 200);
});
