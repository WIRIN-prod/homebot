import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createOpencode, target, VERSION } from '../opencode-server.js';
import { createServer } from '../server.js';

// a stand-in for `opencode serve`: says what it was given, and can be told to drop its event stream or to crash
const STAND_IN = `#!${process.execPath}
const fs = require('fs'), http = require('http');
const args = process.argv.slice(2);
if (fs.existsSync(process.env.HOME + '/broken')) process.exit(3);
fs.writeFileSync(process.env.HOME + '/seen.json', JSON.stringify({ args, env: process.env, umask: process.umask(), pid: process.pid }));
const auth = 'Basic ' + Buffer.from('opencode:' + process.env.OPENCODE_PASSWORD).toString('base64');
let streams = [];
http.createServer((req, res) => {
  if (req.headers.authorization !== auth) { res.writeHead(401); return res.end(); }
  if (req.url.startsWith('/api/event')) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"id":"e1","type":"server.connected","data":{}}\\n\\n');
    streams.push(res);
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{}');
  if (req.url === '/drop') { streams.forEach((s) => s.end()); streams = []; }
  if (req.url === '/crash') setTimeout(() => process.exit(1), 20);
}).listen(Number(args[args.indexOf('--port') + 1]), args[args.indexOf('--hostname') + 1], function () {
  fs.writeFileSync(process.env.HOME + '/port', String(this.address().port));
  console.log('server listening on http://127.0.0.1:' + this.address().port);
});
`;

// a registry that serves the stand-in as this machine's package
async function setup(t, { env = {}, hash } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-'));
  const pack = path.join(home, 'pack');
  fs.mkdirSync(path.join(pack, 'package/bin'), { recursive: true });
  fs.writeFileSync(path.join(pack, 'package/bin/opencode'), STAND_IN, { mode: 0o755 });
  execFileSync('tar', ['-czf', path.join(home, 'pkg.tgz'), '-C', pack, 'package']);
  const tgz = fs.readFileSync(path.join(home, 'pkg.tgz'));
  const asked = [];
  const registry = http.createServer((req, res) => { asked.push(req.url); res.writeHead(200, { 'content-length': tgz.length }); res.end(tgz); });
  await new Promise((r) => registry.listen(0, '127.0.0.1', r));
  const opencode = createOpencode({ env: { PATH: process.env.PATH, HOME: home, ...env }, registry: `http://127.0.0.1:${registry.address().port}`, pause: 20,
    hashes: { [target()]: hash || `sha512-${crypto.createHash('sha512').update(tgz).digest('base64')}` } });
  t.after(async () => { await opencode.close(); registry.close(); fs.rmSync(home, { recursive: true, force: true }); });
  const seen = () => JSON.parse(fs.readFileSync(path.join(home, 'seen.json'), 'utf8'));
  // asks the stand-in something, with what it was started with
  const poke = (what) => {
    const { env: got } = seen();
    return fetch(`http://127.0.0.1:${fs.readFileSync(path.join(home, 'port'), 'utf8')}${what}`, { headers: { authorization: `Basic ${Buffer.from(`opencode:${got.OPENCODE_PASSWORD}`).toString('base64')}` } });
  };
  return { home, opencode, asked, seen, poke };
}
const until = async (check) => { for (let i = 0; i < 300; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 20)); } assert.fail('timed out'); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('nothing is downloaded or started until asked for', async (t) => {
  const s = await setup(t);
  assert.equal(s.opencode.status().state, 'missing');
  await assert.rejects(s.opencode.client(), /not installed/);
  await assert.rejects(s.opencode.restart(), /not installed/);
  assert.deepEqual(s.asked, []);
  assert.ok(!fs.existsSync(path.join(s.home, 'seen.json')));
});

test('two installs at once download once', async (t) => {
  const s = await setup(t);
  const both = [s.opencode.install(), s.opencode.install()];
  assert.equal(s.opencode.status().state, 'installing');
  await Promise.all(both);
  await s.opencode.install();
  assert.equal(s.asked.length, 1);
  assert.match(s.asked[0], new RegExp(`/@opencode/cli-${target()}/-/cli-${target()}-${VERSION}\\.tgz$`));
  assert.equal(s.opencode.status().state, 'stopped');
  assert.deepEqual(fs.readdirSync(path.join(s.home, '.local/share/homebot/opencode')), [VERSION]);
});

test('a download with the wrong hash is not used', async (t) => {
  const s = await setup(t, { hash: 'sha512-wrong' });
  await assert.rejects(s.opencode.install(), /does not match/);
  assert.equal(s.opencode.status().state, 'failed');
  assert.deepEqual(fs.readdirSync(path.join(s.home, '.local/share/homebot/opencode')), []);
});

test('the server gets none of Homebot’s secrets, listens on 127.0.0.1, and writes for this user only', async (t) => {
  const s = await setup(t, { env: { AGENTS_KEY: 'a', ASK_KEY: 'b', DATABASE_URL: 'c', ANTHROPIC_API_KEY: 'd', LANG: 'C', https_proxy: 'http://proxy' } });
  const data = path.join(s.home, '.local/share/opencode');
  fs.mkdirSync(path.join(data, 'log'), { recursive: true });
  fs.chmodSync(data, 0o775); fs.chmodSync(path.join(data, 'log'), 0o775);
  const before = process.umask();
  await s.opencode.install();
  await s.opencode.client();
  const { args, env, umask } = s.seen();
  assert.deepEqual(args.slice(0, 3), ['serve', '--hostname', '127.0.0.1']);
  assert.deepEqual(args.slice(-2), ['--log-level', 'fatal']); // error lines can repeat a saved key
  for (const key of ['AGENTS_KEY', 'ASK_KEY', 'DATABASE_URL', 'ANTHROPIC_API_KEY']) assert.equal(env[key], undefined, key);
  assert.deepEqual([env.LANG, env.https_proxy, env.OPENCODE_DISABLE_FREE_MODELS, env.OPENCODE_DISABLE_AUTOUPDATE], ['C', 'http://proxy', '1', '1']);
  assert.ok(env.OPENCODE_PASSWORD.length >= 32);
  assert.equal(umask, 0o077);
  assert.equal(process.umask(), before);
  for (const folder of [data, path.join(data, 'log')]) assert.equal(fs.statSync(folder).mode & 0o777, 0o700);
});

test('it starts once, comes back after a crash and a dropped stream, restarts and closes', async (t) => {
  const s = await setup(t);
  const events = [];
  s.opencode.subscribe((e) => events.push(e.type));
  await s.opencode.install();
  const [a, b] = await Promise.all([s.opencode.client(), s.opencode.client()]);
  assert.equal(a, b);
  assert.equal(s.opencode.status().state, 'running');
  assert.deepEqual(events, ['server.connected']);
  const first = s.seen();

  await s.poke('/drop');
  await until(() => events.length >= 3);
  assert.deepEqual(events.slice(1), ['homebot.reconnected', 'server.connected']);

  await s.poke('/crash'); // no one asks: it comes back by itself
  await until(() => events.filter((e) => e === 'homebot.reconnected').length === 2 && s.opencode.status().state === 'running');
  const second = s.seen();
  assert.notEqual(second.pid, first.pid);
  assert.notEqual(second.env.OPENCODE_PASSWORD, first.env.OPENCODE_PASSWORD);

  await s.opencode.restart();
  assert.notEqual(s.seen().pid, second.pid);
  assert.ok(!alive(second.pid));

  const last = s.seen().pid;
  await s.opencode.close();
  assert.ok(!alive(last));
  await assert.rejects(s.opencode.client(), /stopped/);
});

test('a server that will not start says so, and is tried again when next asked', async (t) => {
  const s = await setup(t);
  await s.opencode.install();
  fs.writeFileSync(path.join(s.home, 'broken'), '');
  await assert.rejects(s.opencode.client(), /code 3/);
  assert.equal(s.opencode.status().state, 'failed');
  fs.rmSync(path.join(s.home, 'broken'));
  await s.opencode.client();
  assert.equal(s.opencode.status().state, 'running');
});

test('closing while it starts leaves nothing behind', async (t) => {
  const s = await setup(t);
  await s.opencode.install();
  for (const wait of [0, 30]) { // before the process is there, and after
    const opencode = createOpencode({ env: { PATH: process.env.PATH, HOME: s.home }, pause: 20 });
    const starting = assert.rejects(opencode.client(), /stopped/);
    await new Promise((r) => setTimeout(r, wait));
    await opencode.close();
    await starting;
    if (fs.existsSync(path.join(s.home, 'seen.json'))) assert.ok(!alive(s.seen().pid));
  }
});

test('the status, install and restart addresses', async (t) => {
  const s = await setup(t);
  const server = createServer({ hub: {}, workspace: {}, opencode: s.opencode, key: 'test-key-0123456789' });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const call = async (what, method = 'GET') => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/opencode/${what}`, { method, headers: { authorization: 'Bearer test-key-0123456789' } });
    return { status: r.status, body: await r.json() };
  };
  assert.equal((await call('status')).body.state, 'missing');
  assert.equal((await call('restart', 'POST')).status, 409);
  assert.equal((await call('install', 'POST')).body.state, 'installing');
  await until(() => s.opencode.status().state === 'stopped');
  assert.equal((await call('restart', 'POST')).body.state, 'running');
});
