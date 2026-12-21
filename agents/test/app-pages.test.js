// An app's own page: the files the agents write, how they are served, and how the page calls its backend.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeApps } from '../fake-apps.js';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { createServer, pagePolicy } from '../server.js';
import { createNotices } from '../notices.js';
import { fakeProvider } from '../fake.js';

const code = 'from prefect import flow\n@flow\ndef run(n: int = 1):\n    return n\n';
const ui = { 'index.html': '<!doctype html><script src="homebot.js"></script><script src="js/app.js"></script>', 'js/app.js': 'homebot.call({})', 'style.css': 'body{}' };
const app = { id: 'hello', name: 'Hello', code, ui };
test('front end files are checked: index.html, names, types, limits', async () => {
  const apps = fakeApps();
  for (const [bad, why] of [
    [{ 'app.js': 'x' }, /index.html/], [{ 'index.html': 'x', '../evil.html': 'x' }, /not an allowed/], [{ 'index.html': 'x', 'a/../b.html': 'x' }, /not an allowed/],
    [{ 'index.html': 'x', '.env.txt': 'x' }, /not an allowed/], [{ 'index.html': 'x', '/abs.html': 'x' }, /not an allowed/], [{ 'index.html': 'x', 'run.sh': 'x' }, /types/],
    [{ 'index.html': 'x', 'Makefile': 'x' }, /types/], [{ 'index.html': 'x', 'homebot.js': 'x' }, /Homebot/], [{ 'index.html': 1 }, /text/],
    [{ 'index.html': 'x'.repeat(500_001) }, /500 kB/], [Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`f${i}.css`, 'x'])), /40 files/],
    [{ 'index.html': 'x', 'a/b/c/d/e.css': 'x' }, /not an allowed/], [['index.html'], /map/], [null, /map/],
  ]) await assert.rejects(apps.test({ ...app, ui: bad }), why, JSON.stringify(bad).slice(0, 80));
  const big = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`f${i}.css`, 'x'.repeat(450_000)]));
  await assert.rejects(apps.test({ ...app, ui: { 'index.html': 'x', ...big } }), /2 MB/);
  assert.match((await apps.test(app)).output, /Front end: 3 file/);
});

test('the front end is part of what was tested; update keeps it unless it is sent, {} removes it', async () => {
  const apps = fakeApps();
  await apps.test({ ...app, ui: undefined });
  await assert.rejects(apps.create(app), /not passed app_test/, 'tested without the page, kept with it');
  await apps.test(app); await apps.create(app);
  assert.equal((await apps.list())[0].ui, true);
  assert.deepEqual((await apps.get('hello')).uiFiles, ['index.html', 'js/app.js', 'style.css']);
  assert.equal((await apps.get('hello')).uiCode, undefined, 'the screen polls get; it does not need the files');
  assert.equal((await apps.get('hello', { withUi: true })).uiCode['js/app.js'], 'homebot.call({})');
  const v2 = { ...app, code: `${code}# v2\n`, ui: undefined };
  await apps.test(v2); await apps.update(v2);
  assert.equal((await apps.list())[0].ui, true, 'left out: kept');
  const changed = { ...app, ui: { 'index.html': 'new' } };
  await apps.test(changed); await apps.update(changed);
  assert.deepEqual((await apps.get('hello')).uiFiles, ['index.html'], 'sent: replaced whole');
  const none = { ...app, ui: {} };
  await apps.test(none); await apps.update(none);
  assert.equal((await apps.list())[0].ui, false);
  assert.equal(apps.uiFile('hello', 'index.html'), null);
});

test('only regular files inside the app\'s ui folder are read, never through a symlink', async () => {
  const apps = fakeApps();
  await apps.test(app); await apps.create(app);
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
  let t = 0; const apps = fakeApps({ now: () => t });
  await apps.test(app); await apps.create(app);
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
  const apps = fakeApps();
  await apps.test(app); await apps.create(app);
  await apps.test({ ...app, id: 'other' }); await apps.create({ ...app, id: 'other' });
  const first = await apps.call('hello', { slow: 1500 }, { wait: 100 });
  assert.equal(first.pending, true); assert.match(first.run, /^[0-9a-f-]{36}$/);
  await assert.rejects(apps.callStatus('other', first.run), /not this app/);
  await assert.rejects(apps.callStatus('hello', 'x'), /Bad run/);
  const done = await apps.callStatus('hello', first.run, { wait: 5000 });
  assert.deepEqual(done.result, { parameters: { slow: 1500 } });
});

test('a page may call its app 30 times a minute', async () => {
  let t = 0; const apps = fakeApps({ now: () => t });
  await apps.test(app); await apps.create(app);
  await apps.test({ ...app, id: 'other' }); await apps.create({ ...app, id: 'other' });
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
  await apps.test(app); await apps.create(app);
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
