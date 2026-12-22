// An old app's own page (one not moved to the platform yet): how it is served, and how the page calls its backend.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeApps, fakeOldApps } from '../fake-apps.js';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { createServer, pagePolicy } from '../server.js';
import { createNotices } from '../notices.js';
import { fakeProvider } from '../fake.js';

const ui = { 'index.html': '<!doctype html><script src="homebot.js"></script><script src="js/app.js"></script>', 'js/app.js': 'homebot.call({})', 'style.css': 'body{}' };
const app = { id: 'hello', name: 'Hello', ui };
const planted = (options = {}, ids = ['hello']) => { const apps = fakeOldApps(options); for (const id of ids) apps.plant({ ...app, id }); return apps; };
test('only regular files inside the app\'s ui folder are read, never through a symlink', async () => {
  const apps = planted();
  assert.deepEqual((await apps.get('hello')).uiFiles, ['index.html', 'js/app.js', 'style.css']);
  assert.equal(apps.uiFile('hello', 'index.html').type, 'text/html; charset=utf-8');
  assert.equal(apps.uiFile('hello', 'js/app.js').type, 'text/javascript; charset=utf-8');
  assert.equal(apps.uiFile('hello', 'style.css').type, 'text/css; charset=utf-8');
  assert.equal(String(apps.uiFile('hello', 'js/app.js').body), 'homebot.call({})');
  for (const bad of ['../app.json', '../main.py', 'js/../../app.json', '..', '', '.hidden.css', 'nope.html', 'js', '/etc/passwd.txt']) assert.equal(apps.uiFile('hello', bad), null, bad);
  assert.equal(apps.uiFile('../hello', 'index.html'), null);
  // a symlink planted by hand: a file, then the whole folder
  const folder = path.join(apps.dir, 'hello');
  fs.symlinkSync('/etc/hostname', path.join(folder, 'ui', 'host.txt'));
  assert.equal(apps.uiFile('hello', 'host.txt'), null);
  fs.writeFileSync(path.join(folder, 'secret.txt'), 'no');
  fs.symlinkSync(path.join(folder, 'secret.txt'), path.join(folder, 'ui', 'secret.txt'));
  assert.equal(apps.uiFile('hello', 'secret.txt'), null);
  fs.renameSync(path.join(folder, 'ui'), path.join(folder, 'real-ui'));
  fs.symlinkSync(path.join(folder, 'real-ui'), path.join(folder, 'ui'));
  assert.equal(apps.uiFile('hello', 'index.html'), null);
});
test('call runs the flow and gives back what run handed to result()', async () => {
  const apps = planted();
  assert.deepEqual((await apps.call('hello', { n: 5 })).result, { parameters: { n: 5 } });
  const failed = await apps.call('hello', { fail: true });
  assert.equal(failed.state, 'FAILED'); assert.match(failed.error, /boom/); assert.ok(failed.logs.length);
  const quiet = await apps.call('hello', { quiet: true });
  assert.equal(quiet.result, undefined); assert.deepEqual(quiet.logs, ['Beginning flow run', 'forecast sent to you', 'done'], 'no result(): the last log lines');
  await assert.rejects(apps.call('hello', ['x']), /object/);
  await assert.rejects(apps.call('hello', { big: 'x'.repeat(20_001) }), /object/);
  await assert.rejects(apps.call('nope', {}), /no app/);
});

test('a long call returns its run to ask about again; another app cannot ask about it', async () => {
  const apps = planted({}, ['hello', 'other']);
  const first = await apps.call('hello', { slow: 1500 }, { wait: 100 });
  assert.equal(first.pending, true); assert.match(first.run, /^[0-9a-f-]{36}$/);
  await assert.rejects(apps.callStatus('other', first.run), /not this app/);
  await assert.rejects(apps.callStatus('hello', 'x'), /Bad run/);
  const done = await apps.callStatus('hello', first.run, { wait: 5000 });
  assert.deepEqual(done.result, { parameters: { slow: 1500 } });
});

test('a page may call its app 30 times a minute', async () => {
  let t = 0; const apps = planted({ now: () => t }, ['hello', 'other']);
  for (let i = 0; i < 30; i++) await apps.call('hello', {});
  await assert.rejects(apps.call('hello', {}), (e) => e.status === 429);
  await apps.call('other', {}); // each app has its own count
  t += 61_000;
  await apps.call('hello', {});
});

test('the agent service serves the page with a strict policy, and the call routes', async () => {
  const hub = createHub({ claude: fakeProvider('claude'), codex: fakeProvider('codex') });
  const notices = createNotices();
  const workspace = createWorkspace({ hub, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'srv-')), 'workspace.json'), notices });
  const apps = fakeApps();
  apps.old.plant(app);
  const KEY = 'test-key-0123456789';
  const server = createServer({ hub, workspace, notices, apps, key: KEY });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (p, key = KEY, headers = {}) => fetch(base + p, { redirect: 'manual', headers: { authorization: `Bearer ${key}`, 'x-forwarded-host': 'home.lan:8443', 'x-forwarded-proto': 'https', ...headers } });
  try {
    assert.equal((await get('/ui/apps/hello/index.html', 'wrong-key-0123456789')).status, 401, 'without Caddy\'s key (signed out) nothing is served');
    const page = await get('/ui/apps/hello/');
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(await page.text(), ui['index.html']);
    const csp = page.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/); assert.match(csp, /script-src https:\/\/home\.lan:8443\/apps\/hello\/(;|$)/);
    assert.match(csp, /connect-src https:\/\/home\.lan:8443\/agents\/api\/apps\/hello\//); assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe|\*/);
    assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(page.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal((await get('/ui/apps/hello/js/app.js')).headers.get('content-type'), 'text/javascript; charset=utf-8');
    const helper = await get('/ui/apps/hello/homebot.js');
    assert.match(await helper.text(), /window\.homebot/); assert.match(helper.headers.get('content-type'), /javascript/);
    const bare = await get('/ui/apps/hello');
    assert.equal(bare.status, 308); assert.equal(bare.headers.get('location'), '/apps/hello/');
    for (const bad of ['/ui/apps/hello/%2e%2e/app.json', '/ui/apps/hello/..%2fapp.json', '/ui/apps/hello/js%2f..%2f..%2fmain.py', '/ui/apps/hello/main.py', '/ui/apps/hello/%E0%A4%A.html', '/ui/apps/Bad/index.html', '/ui/apps/nope/index.html'])
      assert.equal((await get(bad)).status, 404, bad);
    assert.match(pagePolicy('hello', 'evil.com/x; script-src *'), /script-src 'self';/, 'an odd host falls back to self');
    const post = (p, body) => fetch(base + p, { method: 'POST', headers: { authorization: `Bearer ${KEY}` }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
    assert.deepEqual((await post('/api/apps/hello/call', { parameters: { n: 2 } })).body.result, { parameters: { n: 2 } });
    assert.deepEqual((await post('/api/apps/hello/call', {})).body.result, { parameters: {} });
    const slow = (await post('/api/apps/hello/call', { parameters: { slow: 200 } })).body;
    assert.ok(slow.result, 'a short wait is done in one call');
    assert.equal((await post('/api/apps/hello/call', { parameters: 'x' })).status, 400);
    const status = await (await get(`/api/apps/hello/call/${slow.run}`)).json();
    assert.deepEqual(status.result, { parameters: { slow: 200 } });
  } finally { server.close(); }
});

test('homebot.js asks again while the run is going, and turns an error into a thrown Error', async () => {
  const { PAGE_HELPER } = await import('../apps.js');
  const answers = [{ run: 'r1', pending: true }, { run: 'r1', pending: true }, { run: 'r1', state: 'COMPLETED', result: { ok: 1 } }, { run: 'r2', state: 'FAILED', error: 'boom' }, { run: 'r3', state: 'COMPLETED', logs: ['done'] }];
  const asked = [];
  const fetch = async (url, init = {}) => { asked.push([url, init.method || 'GET', init.body]); const a = answers.shift(); return { ok: true, status: 200, json: async () => a }; };
  const window = {};
  new Function('window', 'location', 'fetch', PAGE_HELPER)(window, { pathname: '/apps/hello/index.html' }, fetch);
  assert.deepEqual(await window.homebot.call({ n: 1 }), { ok: 1 });
  assert.deepEqual(asked.map((a) => a.slice(0, 2)), [['/agents/api/apps/hello/call', 'POST'], ['/agents/api/apps/hello/call/r1', 'GET'], ['/agents/api/apps/hello/call/r1', 'GET']]);
  assert.equal(asked[0][2], '{"parameters":{"n":1}}');
  await assert.rejects(window.homebot.call(), /boom/);
  assert.deepEqual(await window.homebot.call(), { state: 'COMPLETED', logs: ['done'] });
});
