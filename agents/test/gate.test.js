import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGate, foreign } from '../gate.js';
import { createServer } from '../server.js';
import { createSession, isValidSession, requestIsAuthorized } from '../../lib/auth.js';

process.env.AUTH_SECRET = 'a-secret-for-tests';

const apps = [{ id: 'todo', port: 18500 }, { id: 'notes', port: 18501 }];
const box = {
  find: ({ id, port }) => apps.find((a) => (id !== undefined ? a.id === id : a.port === port)) || null,
  address: async (id) => (id === 'todo' ? '10.0.0.2:8000' : ''),
};
function setup() {
  const clock = { at: Date.now() };
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gate-')), 'out.json');
  const make = () => createGate({ box, key: 'k'.repeat(16), file, sites: 'https://home.test:18443, https://192.0.2.10:18443', now: () => clock.at });
  return { gate: make(), make, clock, homebot: createSession().value };
}
const visit = (host, uri = '/', more = {}) => ({ 'x-forwarded-host': host, 'x-forwarded-uri': uri, 'x-forwarded-method': 'GET', ...more });
const signedIn = (homebot) => ({ 'x-forwarded-host': 'home.test:18443', cookie: `__Host-homebot_session=${homebot}` });
const query = (location) => new URL(location).searchParams;

// the whole walk: visit, sign-in, token, cookie
async function open(gate, homebot, host = 'todo.home.test:18443') {
  const first = await gate.check(visit(host, '/list?all=1'));
  const back = gate.open(query(first.headers.location), { ...signedIn(homebot), 'x-forwarded-host': new URL(first.headers.location).host });
  const enter = new URL(back.headers.location);
  const done = await gate.check(visit(enter.host, enter.pathname + enter.search));
  return { first, back, enter, done, cookie: done.headers['set-cookie']?.split(';')[0] };
}

test('by name and by port: to Homebot, back with a token, then the container', async () => {
  const { gate, homebot } = setup();
  for (const [host, home] of [['todo.home.test:18443', 'https://home.test:18443'], ['192.0.2.10:18500', 'https://192.0.2.10:18443']]) {
    const { first, enter, done, cookie } = await open(gate, homebot, host);
    assert.equal(first.status, 302);
    assert.ok(first.headers.location.startsWith(`${home}/open-app?app=todo&`), first.headers.location);
    assert.equal(done.headers.location, '/list?all=1');
    assert.match(done.headers['set-cookie'], /^__Host-homebot_app_todo=.*; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=\d+$/);
    assert.equal(enter.host, host.startsWith('todo') ? 'todo.home.test:18443' : '192.0.2.10:18500');
    assert.deepEqual(await gate.check(visit(host, '/api/items', { cookie })), { status: 200, headers: { 'x-homebot-upstream': '10.0.0.2:8000' } });
  }
});

test('a token works once, for its own app, for a minute', async () => {
  const { gate, clock, homebot } = setup();
  const token = () => new URL(gate.open(new URLSearchParams({ app: 'todo' }), signedIn(homebot)).headers.location);
  const use = (url, host = url.host) => gate.check(visit(host, url.pathname + url.search));
  const once = token();
  assert.equal((await use(once)).status, 302);
  assert.equal((await use(once)).status, 403, 'twice');
  assert.equal((await use(token(), 'notes.home.test:18443')).status, 403, 'another app');
  const late = token();
  clock.at += 61_000;
  assert.equal((await use(late)).status, 403, 'too late');
});

test('the cookie is for one app, and ends with the sign-in', async () => {
  const { gate, make, clock, homebot } = setup();
  const { cookie } = await open(gate, homebot);
  const value = cookie.split('=')[1];
  const status = async (g, host, c) => (await g.check(visit(host, '/', { cookie: c }))).status;
  assert.equal(await status(gate, 'notes.home.test:18443', `__Host-homebot_app_notes=${value}`), 302, 'renamed for another app');
  assert.equal(await status(gate, 'todo.home.test:18443', `${cookie}x`), 302, 'changed');
  const other = createSession().value;
  const second = (await open(gate, other)).cookie;
  gate.signOut(signedIn(homebot));
  assert.equal(await status(gate, 'todo.home.test:18443', cookie), 302, 'signed out');
  assert.equal(await status(make(), 'todo.home.test:18443', cookie), 302, 'still signed out after a restart');
  assert.equal(await status(gate, 'todo.home.test:18443', second), 200, 'another sign-in stays');
  assert.equal(gate.open(new URLSearchParams({ app: 'todo' }), signedIn(homebot)).status, 401);
  clock.at += 15 * 86400_000;
  assert.equal(await status(gate, 'todo.home.test:18443', second), 302, 'run out');
});

test('where a token is sent never comes from the query', async () => {
  const { gate, homebot } = setup();
  for (const to of ['//evil.test/x', '/\\evil.test', 'https://evil.test', '/a\r\nb']) {
    const at = new URL(gate.open(new URLSearchParams({ app: 'todo', to }), signedIn(homebot)).headers.location);
    assert.equal(at.origin, 'https://todo.home.test:18443');
    assert.equal(at.searchParams.get('to'), '/');
  }
});

test('unknown addresses, stopped apps and calls without a cookie', async () => {
  const { gate, homebot } = setup();
  for (const host of ['nope.home.test:18443', 'home.test:18539', 'bad host', undefined]) {
    const r = await gate.check(visit(host));
    assert.equal(r.status, 404);
    assert.match(r.body, /No such app/);
  }
  assert.equal(gate.open(new URLSearchParams({ app: 'nope' }), signedIn(homebot)).status, 404);
  assert.equal((await gate.check(visit('todo.home.test:18443', '/api/x', { 'sec-fetch-dest': 'empty' }))).status, 401);
  const { cookie } = await open(gate, homebot, 'home.test:18501');
  assert.equal((await gate.check(visit('home.test:18501', '/', { cookie }))).status, 503);
});

test('an app open to anyone needs no sign-in until the switch is off again; foreign pages stay refused', async () => {
  const { gate } = setup();
  const app = apps[0], at = 'todo.home.test:18443';
  const call = (more = {}) => gate.check(visit(at, '/api/items', { 'sec-fetch-dest': 'empty', ...more }));
  assert.equal((await call()).status, 401);
  app.anyone = true;
  try {
    assert.deepEqual(await call(), { status: 200, headers: { 'x-homebot-upstream': '10.0.0.2:8000' } });
    assert.equal((await gate.check(visit('home.test:18500'))).status, 200, 'by port too');
    assert.equal((await call({ origin: 'https://home.test:18443' })).status, 403);
    assert.equal((await gate.check(visit('notes.home.test:18443'))).status, 302, 'one app only');
  } finally { delete app.anyone; }
  assert.equal((await call()).status, 401, 'at the next request');
  assert.equal((await gate.check(visit(at))).status, 302);
});

test('only the address’s own page, or a plain page visit, gets through', async () => {
  const h = (more) => ({ 'x-forwarded-host': 'todo.home.test:18443', ...more });
  const nav = { 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
  assert.equal(foreign(h({}), 'POST'), false, 'not a browser');
  assert.equal(foreign(h({ origin: 'https://todo.home.test:18443', 'sec-fetch-site': 'same-origin' }), 'POST'), false);
  assert.equal(foreign(h(nav), 'GET'), false, 'a link from elsewhere');
  assert.equal(foreign(h({ ...nav, origin: 'https://home.test:18500' }), 'POST'), true, 'a form');
  assert.equal(foreign(h(nav), 'POST'), true);
  assert.equal(foreign(h({ ...nav, 'sec-fetch-dest': 'iframe' }), 'GET'), true, 'a frame');
  for (const dest of ['script', 'image', 'empty']) assert.equal(foreign(h({ 'sec-fetch-site': 'same-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': dest }), 'GET'), true, dest);
  assert.equal(foreign(h({ origin: 'https://home.test:18443' }), 'GET'), true, 'Homebot’s origin is not the app’s');
  assert.equal(foreign(h({ origin: 'null' }), 'GET'), true);
  assert.equal((await setup().gate.check(visit('todo.home.test:18443', '/', { 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'iframe' }))).status, 403);
});

test('each sign-in has a cookie of its own, under a __Host- name', () => {
  const a = createSession().value, b = createSession().value;
  assert.notEqual(a, b);
  assert.ok(isValidSession(a));
  assert.ok(!isValidSession(a.replace(/\.[^.]+\./, '.other.')));
  assert.ok(requestIsAuthorized(new Request('https://x', { headers: { cookie: `__Host-homebot_session=${a}` } })));
  assert.ok(!requestIsAuthorized(new Request('https://x', { headers: { cookie: `homebot_reader_session=${a}` } })));
});

test('the agent service answers for the gate only with its key', async (t) => {
  const { gate, homebot } = setup();
  const server = createServer({ hub: {}, workspace: {}, gate, key: 'k'.repeat(16) });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const ask = (p, headers, method = 'GET') => fetch(`http://127.0.0.1:${server.address().port}${p}`, { method, redirect: 'manual', headers });
  assert.equal((await ask('/gate', {})).status, 401);
  const auth = { authorization: `Bearer ${'k'.repeat(16)}` };
  assert.equal((await ask('/gate', { ...auth, 'x-forwarded-host': 'todo.home.test:18443' })).status, 302);
  assert.equal((await ask('/open-app?app=todo', { ...auth, ...signedIn(homebot) })).status, 302);
  assert.equal((await ask('/api/signout', { ...auth, ...signedIn(homebot) }, 'POST')).status, 200);
  assert.equal((await ask('/open-app?app=todo', { ...auth, ...signedIn(homebot) })).status, 401);
});

test('a sleeping app is woken for a signed-in visitor: the request is held, a slow page visit gets “starting”', async () => {
  let up, woke = 0, awake = false;
  const sleeper = { id: 'nap', port: 18502, asleep: true };
  const slow = {
    find: ({ id, port }) => (id === 'nap' || port === 18502 ? sleeper : null),
    address: async () => (awake ? '10.0.0.3:8000' : ''),
    wake: () => { woke += 1; return new Promise((ok) => { up = () => { awake = true; sleeper.asleep = false; ok(); }; }); },
  };
  const gate = createGate({ box: slow, key: 'k'.repeat(16), file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gate-')), 'out.json'), sites: 'https://home.test:18443', hold: 10 });
  const homebot = createSession().value;
  const outside = await gate.check(visit('nap.home.test:18443'));
  assert.equal(outside.status, 302);
  assert.equal(woke, 0, 'a visitor who is not signed in wakes nothing');
  const first = await gate.check(visit('nap.home.test:18443'));
  const back = new URL(gate.open(query(first.headers.location), signedIn(homebot)).headers.location);
  const cookie = (await gate.check(visit(back.host, back.pathname + back.search))).headers['set-cookie'].split(';')[0];
  const page = await gate.check(visit('nap.home.test:18443', '/', { cookie, 'sec-fetch-dest': 'document' }));
  assert.equal(page.status, 503);
  assert.match(page.body, /http-equiv="refresh"[\s\S]*Starting/);
  const call = gate.check(visit('nap.home.test:18443', '/api/x', { cookie, 'sec-fetch-dest': 'empty' }));
  await new Promise((ok) => setTimeout(ok, 30));
  up();
  assert.deepEqual(await call, { status: 200, headers: { 'x-homebot-upstream': '10.0.0.3:8000' } });
});
