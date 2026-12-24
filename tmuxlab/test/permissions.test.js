// Every API route names who may use it, and the server holds a view link to that.
// public: before sign-in; watch: a view link too; full: a device or the server token.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tmuxlab-perm-'));
const SOCK = `tmuxlab-perm-${process.pid}`;
const PORT = 21000 + (process.pid % 1000);
const TOKEN = 'test-token-0123456789';
const base = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, HOME: home, PORT: String(PORT), HOST: '127.0.0.1', TMUXLAB_HOME: home, TMUXLAB_SOCKET: SOCK, TMUXLAB_TOKEN: TOKEN };
let srv, routes;

const call = async (route, token) => (await fetch(base + route.sample, { method: route.method, headers: token ? { authorization: `Bearer ${token}` } : {}, body: route.method === 'GET' ? undefined : '{}' })).status;
// a path the route answers to
const sample = (pattern) => pattern.slice(1, -1).replaceAll('\\/', '/')
  .replace('(?:config/)?', '').replace('(presets|stacks|schedules|settings|projects|snippets)', 'presets').replace('(claude|codex)', 'claude')
  .replace('(\\d+(?:\\.\\d+)?)', '0').replace('(\\d{2,5})', '65000').replace('([0-9a-f]{12})', 'a'.repeat(12)).replaceAll('([^/]+)', 'x').replace('([\\w.-]+)', 'x');

before(async () => {
  const script = "const m = await import('./server.js'); console.log('ROUTES' + JSON.stringify(m.routes.map((r) => [r.method, r.re.source, r.permission]))); process.exit(0);";
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, env: { ...env, PORT: String(PORT + 1000) } }).toString();
  routes = JSON.parse(out.split('\n').find((l) => l.startsWith('ROUTES')).slice(6)).map(([method, pattern, permission]) => ({ method, pattern, permission, sample: sample(pattern) }));
  srv = spawn(process.execPath, ['server.js'], { cwd: root, env, stdio: 'pipe' });
  for (let i = 0; i < 50 && !await fetch(base + '/').then(() => true, () => false); i += 1) await new Promise((r) => setTimeout(r, 100));
});
after(async () => {
  srv.kill(); await new Promise((r) => (srv.exitCode !== null ? r() : srv.once('exit', r)));
  try { execFileSync('tmux', ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch {}
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
});

test('every route has a permission, and one cannot be added without', () => {
  assert.ok(routes.length > 45, `${routes.length} routes`);
  for (const r of routes) assert.ok(['public', 'watch', 'full'].includes(r.permission), `${r.method} ${r.pattern}`);
  for (const r of routes) assert.match(r.sample, new RegExp(r.pattern), r.pattern);
  const script = "const m = await import('./server.js'); try { m.route('GET', '/api/loose', undefined, () => {}); } catch (e) { console.log(e.message); } process.exit(0);";
  assert.match(execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, env: { ...env, PORT: String(PORT + 1001) } }).toString(), /no permission/);
  // nothing is answered beside the list
  assert.equal(fs.readFileSync(path.join(root, 'server.js'), 'utf8').match(/url\.pathname ===/g)?.length ?? 0, 1, 'the one is the filter of what a view link lists');
});

test('every route against every kind of key', async () => {
  await fetch(`${base}/api/sessions`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ name: 'watched', cwd: home }) });
  const view = (await (await fetch(`${base}/api/share`, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ session: 'watched', hours: 1 }) })).json()).token;
  assert.ok(view);
  for (const r of routes) {
    const what = `${r.method} ${r.sample}`;
    if (r.permission === 'public') { assert.ok(![401, 403].includes(await call(r)), what); continue; }
    assert.equal(await call(r), 401, `no key: ${what}`);
    assert.equal(await call(r, view) === 403, r.permission !== 'watch', `view link: ${what}`);
    if (r.method === 'GET') assert.ok(![401, 403].includes(await call(r, TOKEN)), `server token: ${what}`);
  }
});
