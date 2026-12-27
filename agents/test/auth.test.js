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
import { base32, code, fromBase32, stepOf } from '../totp.js';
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
  const server = createServer({ hub, workspace: { sessionOf: () => undefined, chatOwner: () => ({}) }, key: KEY, auth, db, identityKey: IDENTITY, ...more });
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
  assert.deepEqual(await (await ask('/api/auth/state')).json(), { setUp: false, mail: false, step: null });
  assert.equal((await ask('/api/auth/setup', { body: { passphrase: 'wrong', ...ME } })).status, 401);
  assert.equal((await ask('/api/auth/setup', { body: { passphrase: PASSPHRASE, email: ME.email, password: 'short' } })).status, 400);
  const made = await ask('/api/auth/setup', { body: { passphrase: PASSPHRASE, ...ME } });
  assert.equal(made.status, 200);
  assert.match(made.headers.get('set-cookie'), /^__Host-homebot_session=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=1209600$/);
  assert.deepEqual(await (await ask('/api/auth/state')).json(), { setUp: true, mail: false, step: null });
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
  assert.deepEqual(await (await ask('/api/auth/state')).json(), { setUp: true, mail: true, step: null });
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

test('codes are those of RFC 6238, with one step of clock drift either way', () => {
  const key = Buffer.from('12345678901234567890');
  for (const [at, wanted] of [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']]) {
    assert.equal(code(key, Math.floor(at / 30), 8), wanted);
  }
  const secret = base32(key);
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(fromBase32(secret), key);
  const now = 1111111109_000, step = Math.floor(now / 30_000);
  for (const drift of [-1, 0, 1]) assert.equal(stepOf(secret, code(key, step + drift), now), step + drift);
  for (const drift of [-2, 2]) assert.equal(stepOf(secret, code(key, step + drift), now), null);
  for (const bad of ['', '12345', 'abcdef', undefined]) assert.equal(stepOf(secret, bad, now), null);
});

// the code an authenticator app shows, `ahead` steps from now
const shown = (secret, ahead = 0) => code(fromBase32(secret), Math.floor(Date.now() / 30_000) + ahead);
let ip = 0;
const elsewhere = () => ({ 'x-forwarded-for': `10.9.${ip >> 8}.${ip++ & 255}` });
async function turnOn(ask, cookie) {
  const { secret, uri } = await (await ask('/api/auth/two-step/start', { cookie, method: 'POST' })).json();
  assert.ok(uri.startsWith('otpauth://totp/Homebot%3A') && uri.includes(secret));
  const [used, next] = [shown(secret), shown(secret, 1)];
  const answer = await ask('/api/auth/two-step/confirm', { cookie, body: { code: used }, headers: elsewhere() });
  assert.equal(answer.status, 200);
  return { secret, used, next, codes: (await answer.json()).codes };
}
// every way in that asks who you are
const reach = async (ask, cookie) => {
  const found = await Promise.all(['/auth', '/api/chats', '/api/chats/claude:x/events', '/api/people', '/api/two-step'].map(async (path) => {
    const r = await ask(path, { cookie });
    if (path.endsWith('events')) r.body.cancel(); else await r.text(); // not awaited: an open stream is slow to say it is gone
    return r.status;
  }));
  assert.equal((await ask('/auth?pages', { cookie })).headers.has('x-homebot-identity'), found[0] === 200);
  return found;
};
const IN = [200, 200, 200, 200, 200], OUT = [401, 403, 403, 403, 403];

test('with two-step on, the password alone is refused everywhere; a code or a recovery code works once', { skip: !url }, async (t) => {
  const { auth, ask, cookieOf, first, sql } = await setup(t, { streamCheck: 100 });
  const owner = await first();
  const elder = cookieOf(await ask('/api/auth/login', { body: ME }));
  const { used, next, codes } = await turnOn(ask, owner);
  assert.equal(codes.length, 10);
  assert.ok(!(await sql('select code_hash from recovery_codes')).some((r) => codes.some((c) => r.code_hash.toString().includes(c))), 'only hashes are kept');
  assert.deepEqual(await reach(ask, owner), IN);
  assert.deepEqual(await reach(ask, elder), OUT, 'sign-ins made without it end');

  const half = async () => {
    const r = await ask('/api/auth/login', { body: ME });
    assert.deepEqual(await r.json(), { step: 'code' });
    assert.match(r.headers.get('set-cookie'), /Max-Age=600$/);
    return cookieOf(r);
  };
  const cookie = await half();
  assert.deepEqual(await reach(ask, cookie), OUT);
  assert.equal(await auth.who({ cookie }), null);
  const [{ id }] = await sql('select id from auth_sessions where pending');
  assert.equal(await auth.alive(id), false, 'nor for an app or a stream');
  assert.equal((await ask('/api/auth/two-step/start', { cookie, method: 'POST' })).status, 401, 'it cannot replace the authenticator');
  assert.equal((await (await ask('/api/auth/state', { cookie })).json()).step, 'code');

  const give = async (c, value) => (await ask('/api/auth/two-step', { cookie: c, body: { code: value }, headers: elsewhere() })).status;
  assert.equal(await give(cookie, used), 401, 'the code that turned it on is used up');
  assert.equal(await give(cookie, next), 200);
  assert.deepEqual(await reach(ask, cookie), IN);
  assert.equal(await give(await half(), next), 401, 'a code works once');

  const [spare] = codes;
  assert.equal(await give(await half(), ` ${spare.toLowerCase().replaceAll('-', '')} `), 200, 'however it is typed');
  assert.equal(await give(await half(), spare), 401, 'a recovery code works once');

  // wrong codes count, for the account too: a right one is refused after them
  await sql('delete from auth_attempts');
  const guess = await half();
  for (let i = 0; i < 5; i += 1) assert.equal(await give(guess, 'AAAA-AAAA-AAAA-AAAA'), 401);
  assert.equal(await give(guess, codes[1]), 429);
  assert.deepEqual(await reach(ask, guess), OUT);
  await ask('/api/auth/logout', { cookie: guess, method: 'POST' });
  assert.equal((await (await ask('/api/auth/state', { cookie: guess })).json()).step, null, 'a half sign-in can be ended');
});

test('turning it off and new recovery codes take the password and a code', { skip: !url }, async (t) => {
  const { ask, first, sql } = await setup(t);
  const owner = await first();
  const { codes } = await turnOn(ask, owner);
  const act = async (what, body) => ask(`/api/two-step/${what}`, { cookie: owner, body, headers: elsewhere() });
  assert.equal((await act('off', { password: 'wrong password!', code: codes[0] })).status, 403);
  assert.equal((await act('off', { password: ME.password, code: '000000x' })).status, 403);
  const made = await (await act('codes', { password: ME.password, code: codes[0] })).json();
  assert.equal(made.codes.length, 10);
  await sql('delete from auth_attempts');
  assert.equal((await act('off', { password: ME.password, code: codes[1] })).status, 403, 'the old codes are gone');
  assert.equal((await act('off', { password: ME.password, code: made.codes[0] })).status, 200);
  assert.deepEqual(await sql('select 1 from two_step union all select 1 from recovery_codes'), []);
});

test('the access list names everyone with their role, teams, two-step sign-in and last use, for administrators only', { skip: !url }, async (t) => {
  const { ask, cookieOf, first, sql } = await setup(t);
  const owner = await first();
  const token = await invited(ask, owner, 'm@example.test', 'viewer');
  const member = cookieOf(await ask('/api/auth/join', { body: { token, password: PASSWORD, name: '=HYPERLINK("x")' } }));
  await sql("with made as (insert into teams (org_id, name) select org_id, 'Red' from users limit 1 returning id, org_id) insert into team_members (org_id, team_id, user_id, role) select made.org_id, made.id, u.id, 'member' from made, users u where u.email = 'm@example.test'");
  assert.equal((await ask('/api/people/access', { cookie: member })).status, 403);
  // signing out deletes the session, and the last use stays
  await ask('/api/auth/logout', { cookie: member, body: {} });
  const got = await ask('/api/people/access', { cookie: owner });
  assert.match(got.headers.get('content-type'), /text\/csv/);
  const [head, them] = (await got.text()).split('\r\n');
  assert.equal(head, '"email","name","role","teams","status","two_step","last_use","created"');
  assert.match(them, /^"m@example\.test","'=HYPERLINK\(""x""\)","viewer","Red \(member\)","active","off","\d{4}-\d\d-\d\dT[^"]+Z","\d{4}-/);
  assert.deepEqual((await sql("select action, result from audit where action = 'access-list.export' order by id")).map((r) => r.result), ['refused', 'allowed']);
});

test('an organisation can require it, and an administrator can reset it, after a fresh sign-in', { skip: !url }, async (t) => {
  const { ask, cookieOf, first, sql, url: at } = await setup(t, { streamCheck: 100 });
  const owner = await first();
  const token = await invited(ask, owner, 'm@example.test');
  const member = cookieOf(await ask('/api/auth/join', { body: { token, password: PASSWORD } }));
  const require = async (cookie, on) => (await ask('/api/two-step/require', { cookie, body: { on } })).status;
  assert.equal(await require(owner, true), 409, 'not before the administrator has it');
  assert.equal(await require(member, true), 403);
  await turnOn(ask, owner);
  assert.equal(await require(owner, true), 200);

  // held at setup: signed in already, or signing in now
  assert.deepEqual(await reach(ask, member), OUT);
  assert.equal((await (await ask('/api/auth/state', { cookie: member })).json()).step, 'setup');
  const login = await ask('/api/auth/login', { body: { email: 'm@example.test', password: PASSWORD } });
  assert.deepEqual(await login.json(), { step: 'setup' });
  const theirs = cookieOf(login);
  assert.deepEqual(await reach(ask, theirs), OUT);
  await turnOn(ask, theirs);
  assert.equal((await ask('/api/chats', { cookie: theirs })).status, 200);

  const [{ id: them }] = await sql("select id from users where email = 'm@example.test'");
  const [{ id: me }] = await sql('select id from users where email = $1', [ME.email]);
  const reset = async (cookie, id) => (await ask('/api/people/reset-two-step', { cookie, body: { id } })).status;
  assert.equal(await reset(theirs, me), 403, 'a member cannot');
  assert.equal(await reset(owner, me), 409, 'not your own');
  // a sign-in left open is not enough for these
  await sql("update auth_sessions set created = now() - interval '16 minutes'");
  assert.equal(await reset(owner, them), 403);
  assert.equal(await require(owner, false), 403);
  assert.equal((await ask('/api/invitations', { cookie: owner, body: { email: 'boss@example.test', role: 'admin' } })).status, 403);
  assert.equal((await ask('/api/people/reset-link', { cookie: owner, body: { id: them } })).status, 403);
  await sql('update auth_sessions set created = now()');
  assert.equal(await reset(owner, them), 200);
  assert.equal((await ask('/api/chats', { cookie: theirs })).status, 403, 'their sessions end');
  assert.deepEqual(await (await ask('/api/auth/login', { body: { email: 'm@example.test', password: PASSWORD } })).json(), { step: 'setup' });

  // the server command also gets an administrator past a lost phone
  const password = await newAdminPassword(at, ME.email, cost);
  assert.deepEqual(await (await ask('/api/auth/login', { body: { email: ME.email, password }, headers: elsewhere() })).json(), { step: 'setup' });
});

test('a second organisation cannot reset it or see it', { skip: !url }, async (t) => {
  const { ask, cookieOf, first, sql } = await setup(t);
  const owner = await first();
  await turnOn(ask, owner);
  const [{ id: me }] = await sql('select id from users');
  const [{ id: org }] = await sql("insert into orgs (name) values ('Other') returning id");
  const [{ id: them }] = await sql('insert into users (org_id, email) values ($1, $2) returning id', [org, 'them@other.test']);
  await sql("insert into memberships (org_id, user_id, role) values ($1, $2, 'admin')", [org, them]);
  await sql("insert into identities (org_id, user_id, provider, subject, secret) values ($1, $2, 'password', 'them@other.test', $3)", [org, them, await hashPassword(PASSWORD, cost)]);
  const theirs = cookieOf(await ask('/api/auth/login', { body: { email: 'them@other.test', password: PASSWORD } }));
  assert.equal((await ask('/api/people/reset-two-step', { cookie: theirs, body: { id: me } })).status, 404);
  assert.equal((await (await ask('/api/two-step', { cookie: theirs })).json()).on, false);
  assert.equal((await sql('select 1 from two_step')).length, 1);
});

// another connection's change to the password, held open until `work` waits for it
async function meanwhile(at, secret, work) {
  const other = new pg.Client({ connectionString: at });
  await other.connect();
  try {
    await other.query('begin');
    await other.query('update identities set secret = $1', [secret]);
    const result = work();
    result.catch(() => {});
    for (let i = 0; i < 200; i += 1) {
      if ((await other.query("select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'")).rowCount) break;
      await new Promise((ok) => setTimeout(ok, 25));
    }
    await other.query('commit');
    return await result;
  } finally { await other.end(); }
}

test('a sign-in checked against a password that has since changed makes no session', { skip: !url }, async (t) => {
  const { auth, first, sql, url: at } = await setup(t);
  await first();
  const count = async () => (await sql('select count(*)::int as n from auth_sessions'))[0].n;
  const next = await hashPassword('another long password', cost);
  const before = await count();
  // changed after the check, before the session
  await assert.rejects(auth.signIn(ME, { address: 'a', agent: '' }, undefined, () => sql('update identities set secret = $1', [next])), (e) => e.status === 401);
  assert.equal(await count(), before);
  // being changed at that moment
  const newer = { ...ME, password: 'another long password' };
  await assert.rejects(meanwhile(at, await hashPassword(ME.password, cost), () => auth.signIn(newer, { address: 'a', agent: '' })), (e) => e.status === 401);
  assert.equal(await count(), before);
  assert.ok((await auth.signIn(ME, { address: 'a', agent: '' })).token);
});

test('a password change does not undo a reset made while it was being checked', { skip: !url }, async (t) => {
  const { auth, first, sql, url: at } = await setup(t);
  const who = await auth.who({ cookie: await first() });
  const reset = await hashPassword('set by the reset link', cost);
  await assert.rejects(meanwhile(at, reset, () => auth.changePassword(who, { password: ME.password, next: 'another long password' }, { address: 'a' })), (e) => e.status === 403);
  assert.deepEqual(await sql('select secret from identities'), [{ secret: reset }]);
});
