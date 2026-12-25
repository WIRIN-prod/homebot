// Web client: replies, addresses, terminal connection, pasted and typed text, links.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

// just enough of a browser for core.js to load
const saved = {}, opened = [];
let tab = null;
Object.assign(globalThis, {
  window: { open: (...a) => { opened.push(a); return a[0] === '' ? tab : null; } },
  localStorage: { getItem: (k) => saved[k] ?? null, setItem: (k, v) => { saved[k] = v; } },
  matchMedia: () => ({ matches: false }), addEventListener: () => {},
  document: { addEventListener: () => {}, querySelector: () => null },
  HTMLDialogElement: class { showModal() {} },
});
const C = await import('../public/js/core.js');
const X = await import('../public/js/safe.js');
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const b64 = (d) => d.digest('base64url');
const hashOf = (t) => b64(crypto.createHash('sha256').update(t));
const mac = (key, text) => b64(crypto.createHmac('sha256', key).update(text));
// what a real server answers to a proof request for this token
const proofFor = (token, url, port = 7681, addr = new URL(url).hostname) => json({ port, addr, mac: mac(hashOf(token), `tmuxlab-proof:${port}:${addr}:${new URL(url).searchParams.get('nonce')}`) });

test('reply fields are typed', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const fields = ['index', 'ahead', 'behind', 'changed', 'add', 'del', 'port', 'cores', 'attached', 'w', 'length'];
  globalThis.fetch = async () => json({ state: evil, deep: [Object.fromEntries(fields.map((k) => [k, evil]))], list: { index: [evil] }, sessions: { add: { cpu: 1 } }, ok: { state: 'blocked', index: 3 } });
  const r = await C.api('/x', { m: { base: 'http://100.64.0.1:7681', token: 't' } });
  assert.ok(!JSON.stringify(r).includes('<'));
  assert.equal(r.state, 'idle');
  assert.deepEqual(r.ok, { state: 'blocked', index: 3 });
  assert.deepEqual(r.sessions, { add: { cpu: 1 } }, 'a session may be named like a field');
  assert.equal(X.httpUrl('javascript:alert(1)'), '');
  assert.equal(X.httpUrl('https://example.com/pr/1'), 'https://example.com/pr/1');
});

test('page content policy', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /default-src 'self'/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)|\son[a-z]+=/);
});

test('the hash used on plain-http pages matches the platform one', () => {
  for (const key of ['k', 'x'.repeat(100)]) for (const msg of ['', 'abc', 'é'.repeat(80), 'y'.repeat(64), 'z'.repeat(55)]) {
    assert.equal(X.hmac(key, msg), mac(key, msg));
    assert.equal(X.sha256b64(msg), hashOf(msg));
  }
});

test('failover picks a protected address that answers the proof', async () => {
  const m = { base: 'http://100.64.0.1:7681', token: 'secret-token', alts: ['http://192.168.1.9:7681', 'http://somebox:7681', 'http://100.64.0.2:7681', 'http://100.64.0.3:7681'] };
  const calls = [];
  globalThis.fetch = async (url, o = {}) => {
    calls.push([url, o.headers?.authorization]);
    if (url.startsWith('http://100.64.0.2')) return proofFor('another-token', url); // wrong proof
    if (url.startsWith('http://100.64.0.3')) return proofFor('secret-token', url);
    return proofFor('secret-token', url);
  };
  assert.equal(await C.failover(m), 'http://100.64.0.3:7681');
  assert.ok(calls.every(([u, auth]) => !auth && !u.includes('secret-token') && u.startsWith('http://100.')), JSON.stringify(calls));
  m.url = 'http://192.168.1.9:7681'; // learned by an earlier version
  assert.equal(C.origin(m), m.base);
});

test('a reply stays with the machine that was asked', async () => {
  const a = { base: 'http://100.64.0.1:7681', token: 'a' }, b = { base: 'http://100.64.0.2:7681', token: 'b' };
  C.S.machines = [a, b]; C.S.cur = 0;
  let answer;
  globalThis.fetch = () => new Promise((res) => { answer = res; });
  const done = C.hello(a);
  C.S.cur = 1;
  answer(json({ addrs: ['100.64.0.9'], port: 7681 }));
  await done;
  assert.ok(a.alts.includes('http://100.64.0.9:7681'));
  assert.equal(b.alts, undefined);
});

test('the terminal opens with a ticket', async () => {
  globalThis.fetch = async () => json({ ticket: 'abc' });
  const m = { base: 'http://100.64.0.1:7681', token: 'secret' };
  assert.deepEqual(await C.wsKey(m), { ticket: 'abc' });
  globalThis.fetch = async () => json({ error: 'no route' }, 404); // a machine not updated yet
  assert.deepEqual(await C.wsKey(m), { token: 'secret' });
});

test('which addresses need no confirmation', () => {
  for (const a of ['http://localhost:7681', 'http://127.0.0.1:7681', 'http://[::1]:7681', 'http://100.64.0.1:7681', 'http://100.127.9.9:7681', 'http://box.tail1.ts.net:7681', 'http://[fd7a:115c:a1e0::1]:7681', 'https://example.com']) assert.ok(X.protectedAddr(a), a);
  for (const a of ['http://192.168.1.2:7681', 'http://100.128.0.1:7681', 'http://somebox:7681', 'http://ts.net.example.com', 'http://100.64.0.1.example.com']) assert.ok(!X.protectedAddr(a), a);
});

test('pasted text keeps only text, tabs and newlines', () => {
  assert.equal(X.cleanPaste('a\x1b[201~b\r\nc\rd\x03\x9b\te'), 'a[201~b\nc\nd\te');
});

test('an uploaded path is typed as one shell word', () => {
  for (const p of ['/tmp/plain/file-1.txt', "/tmp/a b/$(echo no)/it's;x", '/tmp/`id`/&']) {
    assert.equal(execFileSync('sh', ['-c', `printf %s ${X.shellPath(p)}`]).toString(), p);
  }
  assert.equal(X.shellPath('/tmp/plain.txt'), '/tmp/plain.txt');
});

test('replacing a saved sign-in asks first', () => {
  const list = [{ base: 'http://h:7681', token: 'old' }];
  assert.deepEqual(X.linkTarget(list, 'http://h:7681', 'new'), { i: 0, ask: true });
  assert.deepEqual(X.linkTarget(list, 'http://h:7681', 'old'), { i: 0, ask: false });
  assert.deepEqual(X.linkTarget(list, 'http://other:7681', 'new'), { i: -1, ask: false });
});

test('links open without an opener', async () => {
  opened.length = 0;
  C.openLink('http://example.com');
  assert.match(opened[0][2], /noopener/);
  C.S.machines = [{ base: 'http://100.64.0.1:7681', token: 't' }]; C.S.cur = 0;
  globalThis.fetch = async () => json({ port: 5000, key: 'k' });
  tab = { opener: globalThis.window };
  await C.openPort(3000);
  assert.equal(tab.opener, null);
  assert.equal(tab.location, 'http://100.64.0.1:5000/?tl=k');
  tab = null; opened.length = 0;
  await C.openPort(3000);
  assert.match(opened.at(-1)[2], /noopener/);
});

test('a proof counts only for the address it was asked on', () => {
  for (const [base, addr] of [['http://100.64.0.1:7681', '100.64.0.1'], ['http://[fd7a:115c:a1e0::1]:7681', 'fd7a:115c:a1e0::1'], ['http://localhost:7681', '::1'], ['http://box.tail1.ts.net:7681', '100.64.0.9'], ['https://example.com', '10.0.0.1']]) assert.ok(X.reachedAt(base, addr), base);
  for (const [base, addr] of [['http://100.64.0.1:7681', '192.168.1.9'], ['http://127.0.0.1:7681', '192.168.1.9'], ['http://localhost:7681', '192.168.1.9'], ['http://box.tail1.ts.net:7681', '192.168.1.9'], ['http://somebox:7681', '192.168.1.9']]) assert.ok(!X.reachedAt(base, addr), base);
});

test('a learned plain-http address is proved again before it gets the token', async () => {
  const m = { base: 'http://100.64.0.1:7681', token: 't', url: 'http://100.64.0.2:7681' };
  assert.equal(C.origin(m), m.base, 'saved by an earlier page load');
  m.alts = [m.url];
  globalThis.fetch = async (url) => { if (url.startsWith(m.base)) throw new TypeError('offline'); return url.includes('/api/proof') ? proofFor('t', url) : json({ ok: true }); };
  assert.deepEqual(await C.api('/x', { m }), { ok: true });
  assert.equal(C.origin(m), 'http://100.64.0.2:7681');
});

test('the token is not sent unencrypted without consent', async () => {
  const sent = [];
  globalThis.fetch = async (url) => { sent.push(url); return json({}); };
  const m = { base: 'http://192.168.1.2:7681', token: 't' };
  await assert.rejects(C.api('/x', { m }), C.Unauthorized);
  assert.deepEqual(sent, []);
  await C.api('/x', { m: { ...m, plain: true } });
  assert.equal(sent.length, 1);
});

test('keyboard input is cleaned like a paste', () => {
  assert.deepEqual(X.keyboardEdit('  ab', '  a'), { dels: '\x7f', text: '', paste: false });
  assert.deepEqual(X.keyboardEdit('  ', '  \n'), { dels: '', text: '\r', paste: false });
  assert.deepEqual(X.keyboardEdit('  ', '  x\x1b\x03y'), { dels: '', text: 'xy', paste: false });
  assert.deepEqual(X.keyboardEdit('  ', '  one\ntwo'), { dels: '', text: 'one\ntwo', paste: true });
});

test('the worker keeps no link keys and drops older caches', async () => {
  const on = {}, put = [], dropped = [];
  const caches = { open: async () => ({ put: (k) => put.push(k) }), keys: async () => ['tmuxlab-v23', 'other'], delete: async (k) => dropped.push(k), match: async () => null };
  const self = { addEventListener: (n, f) => { on[n] = f; }, clients: { claim: async () => {} } };
  new Function('self', 'caches', 'location', 'fetch', fs.readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'))(
    self, caches, { origin: 'http://h' }, async () => new Response('x'));
  let done;
  on.activate({ waitUntil: (p) => { done = p; } }); await done;
  assert.deepEqual(dropped, ['tmuxlab-v23']);
  on.fetch({ request: { method: 'GET', url: 'http://h/#token=abc' }, respondWith: (p) => { done = p; } }); await done;
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(put, ['http://h/']);
});
