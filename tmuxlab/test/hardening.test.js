// The server must stay up, keep removed keys out, and treat names, config and pane output as plain data.
// Real server, private tmux socket, temp dirs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { closeForwards, forward } from '../lib/ports.js';

const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tmuxlab-hard-')));
const SOCK = `tmuxlab-hard-${process.pid}`;
const PORT = 19000 + (process.pid % 1000);
const TOKEN = 'hard-token-0123456789';
const base = `http://127.0.0.1:${PORT}`;
// the lib modules read these when first imported
Object.assign(process.env, { TMUXLAB_HOME: home, TMUXLAB_SOCKET: SOCK });
const env = { ...process.env, PORT, HOST: '127.0.0.1', TMUXLAB_TOKEN: TOKEN };
const T = (...a) => execFileSync('tmux', ['-L', SOCK, ...a]).toString();
let srv;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) { const v = await Promise.resolve().then(fn).catch(() => null); if (v) return v; if (Date.now() > end) throw new Error('timeout'); await wait(100); }
}
const call = (p, method = 'GET', body, token = TOKEN) => fetch(base + p, { method, headers: { authorization: `Bearer ${token}` }, body: body && JSON.stringify(body) });
const api = async (p, method, body, token) => (await call(p, method, body, token)).json();
// raw bytes, for requests fetch would tidy up
const raw = (port, text) => new Promise((res) => {
  let out = '';
  const s = net.connect(port, '127.0.0.1', () => s.write(Buffer.from(text, 'latin1')));
  s.on('data', (d) => { out += d; s.end(); }); s.on('close', () => res(out)); s.on('error', () => res(out));
});
const get = (target, extra = '') => `GET ${target} HTTP/1.1\r\nHost: x\r\n${extra}Connection: close\r\n\r\n`;
const upgrade = (target) => get(target, 'Upgrade: websocket\r\n').replace('Connection: close', 'Connection: Upgrade');
const socket = (session, token = TOKEN) => new Promise((res) => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?s=${session}`, { headers: { authorization: `Bearer ${token}` } });
  ws.got = ''; ws.closed = new Promise((r) => ws.on('close', (code) => r(code)));
  ws.on('message', (d) => { ws.got += d; }); ws.on('error', () => {});
  ws.on('open', () => res(ws)); ws.on('unexpected-response', (_, r) => { ws.status = r.statusCode; ws.terminate(); res(ws); });
});
const alive = async () => assert.equal((await call('/api/info')).status, 200);
const closed = (ws) => Promise.race([ws.closed, wait(3000).then(() => 'still open')]);

before(async () => {
  srv = spawn(process.execPath, ['server.js'], { env, stdio: 'pipe' });
  await until(() => fetch(base + '/').then(() => true));
  await api('/api/sessions', 'POST', { name: 'work', cwd: home });
});
after(async () => {
  srv.kill(); await new Promise((r) => srv.exitCode !== null ? r() : srv.once('exit', r));
  try { T('kill-server'); } catch {}
  try { fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 }); } catch {}
});

test('unreadable requests are refused and the server stays up', async () => {
  await raw(PORT, get('/api/info', `Authorization: Bearer ${TOKEN.slice(0, -1)}\xe9\r\n`));
  await raw(PORT, upgrade(`/ws?s=work&ticket=${TOKEN.slice(0, -1)}%C3%A9`));
  for (const target of ['/%', '//', '/%00']) await raw(PORT, get(target));
  await raw(PORT, upgrade('//'));
  await alive();
});

test('an oversized terminal message ends that connection only', async () => {
  const ws = await socket('work');
  ws.send('x'.repeat((1 << 20) + 10));
  assert.notEqual(await closed(ws), 'still open');
  await alive();
});

test('removing a device closes its terminals and previews', async () => {
  const dev = await api('/api/devices', 'POST', { name: 'lost phone' });
  const ws = await socket('work', dev.token);
  const port = PORT + 1500;
  await api('/api/sessions', 'POST', { name: 'dev', cwd: home, cmd: `node -e 'require("http").createServer((q,r)=>r.end("hi")).listen(${port})'` });
  const preview = await until(async () => { await api('/api/stats'); const r = await call(`/api/ports/${port}/open`, 'POST', {}, dev.token); return r.ok && r.json(); });
  assert.match(await raw(preview.port, get('//')), /^HTTP\/1.1 400/);
  await alive();
  const through = () => fetch(`http://127.0.0.1:${preview.port}/`, { headers: { cookie: `tlfwd${port}=${preview.key}` } });
  assert.equal(await (await through()).text(), 'hi');
  await api(`/api/devices/${dev.id}`, 'DELETE');
  assert.notEqual(await closed(ws), 'still open');
  await assert.rejects(through());
});

test('a watch link stays with the session it was made for', async () => {
  await api('/api/sessions', 'POST', { name: 'shared', cwd: home });
  const link = await api('/api/share', 'POST', { session: 'shared', hours: 1 });
  assert.equal((await api('/api/sessions', 'GET', undefined, link.token)).length, 1);
  await api('/api/sessions/shared', 'DELETE');
  const gone = await socket('shared', link.token);
  assert.equal(await closed(gone), 4404);
  assert.doesNotMatch(T('list-sessions', '-F', '#{session_name}'), /^shared/m, 'no new shell was started');
  await api('/api/sessions', 'POST', { name: 'shared', cwd: home });
  assert.deepEqual(await api('/api/sessions', 'GET', undefined, link.token), []);
  assert.equal(await closed(await socket('shared', link.token)), 4404);
});

const odd = () => { const d = path.join(home, 'a#(touch ran)#{host}'); fs.mkdirSync(d, { recursive: true }); return d; };
const nothingRan = async () => { await wait(500); assert.ok(![home, odd(), process.cwd()].some((d) => fs.existsSync(path.join(d, 'ran')))); };
const cwds = (session) => T('list-panes', '-s', '-t', `=${session}`, '-F', '#{pane_current_path}').trim().split('\n');
// a new pane reports the server's folder until its shell has changed into its own
const settled = async (session, want) => {
  for (let i = 0; i < 100 && cwds(session).join('\n') !== want.join('\n'); i++) await wait(50);
  assert.deepEqual(cwds(session), want);
};

test('a # in a folder or window name is only a character', async () => {
  const dir = odd();
  await api('/api/sessions', 'POST', { name: 'hash', cwd: dir, label: '#{host}' });
  await api('/api/sessions/hash/windows', 'POST', { cwd: dir });
  await api('/api/windows/hash/0/split', 'POST', {});
  await api('/api/windows/hash/1/rename', 'POST', { to: '#(touch ran)' });
  await settled('hash', [dir, dir, dir]);
  assert.deepEqual(T('list-windows', '-t', '=hash', '-F', '#{window_name}').trim().split('\n'), ['#{host}', '#(touch ran)']);

  const pane = T('list-panes', '-t', '=hash', '-F', '#{pane_id}').split('\n')[0];
  const cli = spawnSync(process.execPath, ['bin/tmuxlab.mjs', 'split', '--cwd', dir], { env: { ...env, TMUX_PANE: pane } });
  assert.equal(cli.status, 0, String(cli.stderr));
  const made = () => T('display-message', '-p', '-t', String(cli.stdout).trim(), '#{pane_current_path}').trim();
  await until(() => made() === dir);
  assert.equal(made(), dir);

  fs.writeFileSync(path.join(home, 'snapshot.json'), JSON.stringify({ boot: 'earlier', at: 1, sessions: [{ name: 'back', windows: [
    { index: 0, name: '#(touch ran)', panes: [{ cwd: dir, cmd: 'bash', tl: '' }, { cwd: dir, cmd: 'bash', tl: '' }] }] }] }));
  const { restore } = await import('../lib/restore.js');
  await restore({ run: false });
  await settled('back', [dir, dir]);
  await nothingRan();
});

test('a split starts in the folder of the window being split, not the current one', async () => {
  const one = path.join(home, 'one'), two = path.join(home, 'two');
  for (const d of [one, two]) fs.mkdirSync(d);
  await api('/api/sessions', 'POST', { name: 'two', cwd: one });
  await api('/api/sessions/two/windows', 'POST', { cwd: two }); // now the current window
  await settled('two', [one, two]);
  await api('/api/windows/two/0/split', 'POST', {});
  await settled('two', [one, one, two]);
});

test('tabs and newlines in a folder name do not add panes', async () => {
  const dir = path.join(home, 'x\nforged\t0\t1');
  fs.mkdirSync(dir);
  await api('/api/sessions', 'POST', { name: 'tabs', cwd: dir });
  const { listPanes } = await import('../lib/tmux.js');
  await until(async () => (await listPanes()).some((r) => r.session_name === 'tabs' && r.pane_current_path === dir));
  const rows = await listPanes();
  assert.equal(rows.length, T('list-panes', '-a', '-F', 'p').trim().split('\n').length);
  assert.equal(rows.find((r) => r.session_name === 'tabs').pane_current_path, dir);
});

test('tmuxlab send drops control characters', async () => {
  const out = path.join(home, 'typed');
  await api('/api/sessions', 'POST', { name: 'sink', cwd: home, cmd: `stty raw -echo; cat > ${out}` });
  const pane = T('list-panes', '-t', '=sink', '-F', '#{pane_id}').trim();
  await until(() => fs.existsSync(out));
  const cli = spawnSync(process.execPath, ['bin/tmuxlab.mjs', 'send', pane, '-a\x1b[201~\rb\x03c', '--no-enter'], { env });
  assert.equal(cli.status, 0, String(cli.stderr));
  await until(() => fs.readFileSync(out, 'utf8').includes('c'));
  assert.equal(fs.readFileSync(out, 'utf8'), '\x1b[200~-a[201~\nbc\x1b[201~');
});

test('a repository config cannot make git features run a program', async () => {
  const repo = path.join(home, 'repo'), ran = path.join(home, 'git-ran');
  fs.mkdirSync(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo });
  g('init', '-q', '-b', 'main'); g('config', 'user.email', 't@t'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n'); g('add', '.'); g('commit', '-qm', 'init');
  const prog = `touch ${ran}; cat`;
  g('config', 'core.fsmonitor', prog); g('config', 'diff.external', prog); g('config', 'filter.x=y.clean', prog);
  g('config', 'diff.x.textconv', prog); g('config', 'log.showSignature', 'true'); g('config', 'gpg.program', prog);
  fs.writeFileSync(path.join(repo, '.gitattributes'), '* filter=x=y diff=x\n');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n');
  const q = `path=${encodeURIComponent(repo)}`;
  assert.ok((await api(`/api/git?${q}`)).files.length);
  for (const f of ['a.txt', '.gitattributes']) assert.match((await api(`/api/git/diff?${q}&file=${f}`)).diff, /\+/);
  for (const p of ['commit', 'push', 'worktree']) assert.match((await api(`/api/git/${p}`, 'POST', { path: repo, message: 'm', branch: 'b' })).error, /names a program/);
  assert.ok(!fs.existsSync(ran));
});

test('uploads do not follow a linked upload folder', async () => {
  const dir = path.join(home, 'linked'), away = path.join(home, 'away');
  fs.mkdirSync(dir); fs.mkdirSync(away); fs.symlinkSync(away, path.join(dir, '.tmuxlab-uploads'));
  const r = await call(`/api/upload?dir=${encodeURIComponent(dir)}&name=a.txt`, 'POST', 'data');
  assert.equal(r.status, 400);
  assert.deepEqual(fs.readdirSync(away), []);
});

test('one key gets a bounded number of terminals', async () => {
  const link = await api('/api/share', 'POST', { session: 'work', hours: 1 });
  const held = [];
  for (let i = 0; i < 4; i++) held.push(await socket('work', link.token));
  assert.equal((await socket('work', link.token)).status, 429);
  for (const ws of held) ws.close();
  await Promise.all(held.map((ws) => ws.closed));
});

test('alerts from one pane are rate limited', async () => {
  const { limiter } = await import('../lib/watch.js');
  const allow = limiter(3, 1000);
  assert.deepEqual([1, 2, 3, 4].map(() => allow('a', 0)), [true, true, true, false]);
  assert.ok(allow('b', 0));
  assert.ok(allow('a', 1000));
  assert.ok(!allow('a', 1000));
});

test('long runs in pane output are trimmed quickly', async () => {
  const { detectPrompt, paneStatus } = await import('../lib/tmux.js');
  const long = `${' '.repeat(2e5)}x\n${'│'.repeat(2e5)}x`;
  const t = performance.now();
  detectPrompt(`Sure?\n❯ 1. a\n  2. b\n${long}`); paneStatus(long);
  assert.ok(performance.now() - t < 2000);
});

test('a short or placeholder server token is refused at start', () => {
  for (const t of ['hunter2', 'change-me-please-now']) {
    const r = spawnSync(process.execPath, ['server.js'], { env: { ...env, PORT: PORT + 1, TMUXLAB_TOKEN: t }, timeout: 5000 });
    assert.equal(r.status, 1, t);
  }
});

// last: it shuts this address out of the server token for the rest of the minute
test('terminal tickets: single use, per key, per session', async () => {
  const open = (session, ticket) => new Promise((res) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws?s=${session}&ticket=${ticket}`);
    ws.on('open', () => { ws.close(); res('open'); }); ws.on('error', () => res('refused'));
  });
  const { ticket } = await api('/api/ws-ticket', 'POST');
  assert.equal(await open('work', ticket), 'open');
  assert.equal(await open('work', ticket), 'refused');
  await api('/api/sessions', 'POST', { name: 'other', cwd: home });
  const link = await api('/api/share', 'POST', { session: 'work', hours: 1 });
  const mine = await api('/api/ws-ticket', 'POST', undefined, link.token);
  assert.equal(await open('other', mine.ticket), 'refused');
  assert.equal(await open('work', (await api('/api/ws-ticket', 'POST', undefined, link.token)).ticket), 'open');
  const dev = await api('/api/devices', 'POST', { name: 'gone' });
  const kept = await api('/api/ws-ticket', 'POST', undefined, dev.token);
  await api(`/api/devices/${dev.id}`, 'DELETE');
  assert.equal(await open('work', kept.ticket), 'refused', 'a removed device');
});

test('server proof', async () => {
  const { proves } = await import('../public/js/safe.js');
  const dev = await api('/api/devices', 'POST', { name: 'phone' });
  assert.equal(await proves(base, TOKEN, { port: PORT }), true);
  assert.equal(await proves(base, dev.token), true);
  assert.equal(await proves(base, TOKEN, { port: PORT + 1 }), false);
  assert.equal(await proves(base, 'some-other-token'), false);
  const nonce = 'n'.repeat(24), id = 'x'.repeat(43);
  const j = await api(`/api/proof?id=${(await import('../public/js/safe.js')).hmac((await import('../public/js/safe.js')).sha256b64(TOKEN), 'tmuxlab-id')}&nonce=${nonce}`);
  assert.equal(j.addr, '127.0.0.1');
  assert.equal((await call(`/api/proof?id=${id}&nonce=${nonce}`)).status, 404);
});

test('a watch link learns nothing about the machine', async () => {
  const link = await api('/api/share', 'POST', { session: 'work', hours: 1 });
  const info = await api('/api/info', 'GET', undefined, link.token);
  assert.equal(info.session, 'work');
  for (const k of ['host', 'user', 'tmux', 'addrs', 'port']) assert.equal(info[k], undefined, k);
});

test('a terminal closed while it is being set up leaves no view behind', async () => {
  for (let i = 0; i < 8; i++) {
    const ws = await socket('work');
    ws.terminate();
  }
  await until(() => !T('list-sessions', '-F', '#{session_name}').includes('work~tl'));
});

test('the command line asks for the server proof first', async () => {
  const seen = [];
  const fake = (await import('node:http')).createServer((q, r) => { seen.push(q.headers.authorization); r.end('{}'); });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const cli = spawn(process.execPath, ['bin/tmuxlab.mjs', 'agents'], { env: { ...env, TMUXLAB_URL: `http://127.0.0.1:${fake.address().port}` } });
  assert.notEqual(await new Promise((r) => cli.on('exit', r)), 0);
  fake.close();
  assert.deepEqual(seen, [undefined]);
});

// last: it locks the server token out for a minute
test('repeated wrong tokens stop further tries of the server token', async () => {
  const dev = await api('/api/devices', 'POST', { name: 'mine' });
  for (let i = 0; i < 20; i++) await call('/api/info', 'GET', undefined, `wrong-${i}`);
  assert.equal((await call('/api/info')).status, 401);
  assert.equal((await call('/api/info', 'GET', undefined, dev.token)).status, 200);
  const { proves } = await import('../public/js/safe.js');
  assert.equal(await proves(base, TOKEN), false, 'nor can the proof be used to test it');
  assert.equal(await proves(base, dev.token), true);
});

test('a port preview passes the dev server no other preview’s cookies or keys', async (t) => {
  process.env.HOST = '127.0.0.1';
  const open = async (set) => {
    const seen = [];
    const dev = http.createServer((req, res) => { seen.push(req.headers.cookie); res.writeHead(200, set ? { 'set-cookie': set } : {}); res.end(); });
    await new Promise((ok) => dev.listen(0, '127.0.0.1', ok));
    const f = await forward(dev.address().port);
    const cookie = `tlfwd${dev.address().port}=${f.key}`;
    t.after(() => { closeForwards(); dev.closeAllConnections(); dev.close(); });
    return { cookie, get: async (cookies) => { assert.equal((await fetch(`http://127.0.0.1:${f.port}/`, { headers: { cookie: cookies } })).status, 200); return seen.at(-1); } };
  };
  const a = await open(['sid=1; Path=/', 'theme_a=x']), b = await open();
  const jar = `${a.cookie}; ${b.cookie}; sid=1; theme_a=x; mine=2`;
  assert.equal(await a.get(jar), 'sid=1; theme_a=x; mine=2', 'its own, and what no preview’s server set');
  assert.equal(await b.get(jar), 'mine=2', 'not what another preview’s server set');
  assert.equal(await b.get(b.cookie), undefined);
});
