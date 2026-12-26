import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { createWorkspace } from '../workspace.js';
import { createHub } from '../hub.js';
import { createServer, libraryRoot } from '../server.js';
import { createNotices } from '../notices.js';
import { fakeProvider } from '../fake.js';

const KEY = 'test-key-0123456789';
async function start(opts = {}) {
  const hub = createHub({ claude: fakeProvider('claude'), codex: fakeProvider('codex'), opencode: fakeProvider('opencode') });
  const notices = createNotices();
  const workspace = createWorkspace({ hub, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'srv-')), 'workspace.json'), notices });
  const server = createServer({ hub, workspace, notices, key: KEY, ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, body, key = KEY) => {
    const r = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}` }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  // reads a chat's live events until the predicate holds, returning the view they build up
  const watch = async (id, until) => {
    const ctl = new AbortController();
    const r = await fetch(`${base}/api/chats/${id}/events`, { headers: { authorization: `Bearer ${KEY}` }, signal: ctl.signal });
    const view = { items: new Map(), asks: [], state: '' };
    let text = '';
    const timer = setTimeout(() => ctl.abort(), 5000);
    for await (const chunk of r.body) {
      text += Buffer.from(chunk).toString();
      for (let at; (at = text.indexOf('\n\n')) >= 0; text = text.slice(at + 2)) {
        const line = text.slice(0, at);
        if (!line.startsWith('data: ')) continue;
        const e = JSON.parse(line.slice(6));
        if (e.type === 'snapshot') { view.items = new Map(e.items.map((i) => [i.id, i])); view.asks = e.asks; view.state = e.state; }
        if (e.type === 'item') view.items.set(e.item.id, e.item);
        if (e.type === 'delta') view.items.get(e.id).text += e.text;
        if (e.type === 'asks') view.asks = e.asks;
        if (e.type === 'state') view.state = e.state;
        if (until(view)) { clearTimeout(timer); return view; }
      }
    }
  };
  // a session plus its first message; returns the session and chat ids
  const open = async (provider, text) => {
    const { session } = (await call('/api/sessions', { provider, cwd: os.tmpdir() })).body;
    return { sid: session.id, id: (await call(`/api/sessions/${session.id}/send`, { text })).body.chat };
  };
  return { base, call, watch, open, notices, close: () => { server.closeAllConnections(); server.close(); hub.close(); } };
}
const texts = (v) => [...v.items.values()].map((i) => i.text || i.summary);

test('nothing is served without the key', async (t) => {
  const s = await start();
  t.after(s.close);
  assert.equal((await s.call('/api/chats', null, 'wrong')).status, 401);
  assert.equal((await s.call('/api/sessions', { provider: 'claude', cwd: os.tmpdir() }, '')).status, 401);
  assert.equal((await s.call('/api/workspace', null, '')).status, 401);
});

test('the workspace carries the notices', async (t) => {
  const s = await start();
  t.after(s.close);
  assert.deepEqual((await s.call('/api/workspace')).body.notices, []);
  s.notices.add({ kind: 'failed', title: 'App failed: weather', text: 'boom', url: '/?app=weather' });
  const [notice] = (await s.call('/api/workspace')).body.notices;
  assert.equal(notice.title, 'App failed: weather');
  assert.equal(notice.url, '/?app=weather');
});

test('the Android app asks for what is new by itself: ready to post, without kinds that are off or answered questions', async (t) => {
  const s = await start();
  t.after(s.close);
  assert.equal((await s.call('/api/notices', null, '')).status, 401);
  const look = async (q = '') => (await s.call(`/api/notices${q}`)).body;
  assert.deepEqual(await look(), { last: 0, notices: [] });
  s.notices.add({ kind: 'failed', title: 'App failed: weather', text: 'x'.repeat(200), url: '/?app=weather' });
  const { last } = await look();
  assert.deepEqual(await look(), { last, notices: [] }, 'what was there before its first look is not news');
  assert.deepEqual(await look('?after=0&off='), { last, notices: [{ id: last, channel: 'apps', title: 'App failed: weather', text: 'x'.repeat(140), tag: `notice:${last}`, url: '/?app=weather' }] });
  assert.deepEqual(await look('?after=0&off=usage,apps'), { last, notices: [] });
  assert.deepEqual(await look(`?after=${last}`), { last, notices: [] });

  const { sid, id } = await s.open('claude', 'please run the tests');
  const view = await s.watch(id, (v) => v.asks.length);
  const asked = (await look(`?after=${last}`)).notices;
  assert.deepEqual(asked.map((n) => [n.channel, n.tag, n.url]), [['needs_you', sid, `/?s=${sid}`]]);
  await s.call(`/api/chats/${id}/answer`, { askId: view.asks[0].id, decision: 'allow' });
  await s.watch(id, (v) => v.state === 'idle');
  assert.deepEqual((await look(`?after=${last}`)).notices.map((n) => n.channel), ['finished']);
});

test('a chat asks before acting, waits for the answer, then finishes', async (t) => {
  const s = await start();
  t.after(s.close);
  const { sid, id } = await s.open('claude', 'please run the tests');
  let view = await s.watch(id, (v) => v.asks.length);
  assert.equal(view.asks[0].kind, 'permission');
  assert.equal((await s.call('/api/workspace')).body.sessions.find((x) => x.id === sid).state, 'needs');
  assert.equal((await s.call(`/api/sessions/${sid}/send`, { text: 'again' })).body.queued, true); // still busy, so it waits its turn
  assert.equal((await s.call(`/api/chats/${id}/answer`, { askId: view.asks[0].id, decision: 'allow' })).status, 200);
  view = await s.watch(id, (v) => v.state !== 'working' && texts(v).includes('You said: again'));
  assert.deepEqual(texts(view), ['please run the tests', 'npm test', 'All done.', 'again', 'You said: again']);
});

test('deny, stop, and follow-ups', async (t) => {
  const s = await start();
  t.after(s.close);
  const { sid, id } = await s.open('codex', 'run it');
  assert.ok(id.startsWith('codex:'));
  let view = await s.watch(id, (v) => v.asks.length);
  await s.call(`/api/chats/${id}/answer`, { askId: view.asks[0].id, decision: 'deny' });
  view = await s.watch(id, (v) => v.state !== 'working');
  assert.equal(texts(view).at(-1), 'Okay, I did not run it.');
  await s.call(`/api/sessions/${sid}/send`, { text: 'wait forever' });
  await s.watch(id, (v) => v.state === 'working');
  assert.equal((await s.call(`/api/chats/${id}/stop`, {})).status, 200);
  const stats = await s.call(`/api/chats/${id}/control`, { action: 'context' }); // what the chat menu and Stop task go through
  assert.equal(stats.status, 200, stats.body.error);
  view = await s.watch(id, (v) => v.state !== 'working');
  assert.equal(view.asks.length, 0);
});

test('an OpenCode chat has its address, its label, Auto, and can be scheduled', async (t) => {
  const s = await start();
  t.after(s.close);
  const { session } = (await s.call('/api/sessions', { provider: 'opencode', cwd: os.tmpdir(), mode: 'auto' })).body;
  assert.equal(session.name, 'OpenCode');
  const id = (await s.call(`/api/sessions/${session.id}/send`, { text: 'hello' })).body.chat;
  assert.ok(id.startsWith('opencode:'));
  await s.watch(id, (v) => v.state !== 'working' && texts(v).includes('You said: hello'));
  assert.equal((await s.call(`/api/chats/${id}/last`)).body.text, 'You said: hello');
  assert.equal((await s.call('/api/sessions', { chat: id })).body.session.id, session.id);
  assert.equal((await s.call('/api/schedules', { chat: id, text: 'later', at: Date.now() + 60_000, repeat: 'once' })).status, 200);
});

test('bad requests are refused', async (t) => {
  const s = await start();
  t.after(s.close);
  const status = async (body) => (await s.call('/api/sessions', body)).status;
  assert.equal(await status({ provider: 'gemini', cwd: os.tmpdir() }), 400);
  assert.equal(await status({ provider: 'claude', cwd: 'relative' }), 400);
  assert.equal(await status({ chat: 'claude:../../x' }), 400);
  const { session } = (await s.call('/api/sessions', { provider: 'claude', cwd: os.tmpdir() })).body;
  assert.equal((await s.call(`/api/sessions/${session.id}/send`, { text: '  ' })).status, 400);
  assert.equal((await s.call(`/api/sessions/${session.id}/send`, { text: 'x', mode: 'bypass' })).status, 400);
  assert.equal((await s.call('/api/chats/claude:nope/answer', { askId: 'x', decision: 'allow' })).status, 404);
});

test('an agent that cannot start is an error, not a hang', async (t) => {
  const broken = { ...fakeProvider('claude'), open: async () => { throw new Error('claude is not signed in'); } };
  const hub = createHub({ claude: broken });
  t.after(() => hub.close());
  await assert.rejects(hub.create({ provider: 'claude', cwd: os.tmpdir(), text: 'hi', mode: 'ask' }), /not signed in/);
  assert.deepEqual((await hub.list()).chats, []);
});

test('two messages at once to an old chat start one agent', async (t) => {
  const provider = fakeProvider('claude');
  const first = createHub({ claude: provider });
  const id = await first.create({ provider: 'claude', cwd: os.tmpdir(), text: 'hi', mode: 'ask' });
  await new Promise((r) => setTimeout(r, 100));
  let opened = 0;
  const slow = { ...provider, history: async (x) => { await new Promise((r) => setTimeout(r, 20)); return provider.history(x); }, open: (o) => { opened++; return provider.open(o); } };
  const hub = createHub({ claude: slow });
  t.after(() => { first.close(); hub.close(); });
  const results = await Promise.allSettled([hub.send(id, 'wait one'), hub.send(id, 'wait two')]);
  assert.deepEqual(results.map((r) => !!r.value?.steered).sort(), [false, true]); // the second goes into the turn the first started
  assert.equal(opened, 1);
});

test('a chat’s last answer, without opening it', async (t) => {
  const s = await start();
  t.after(s.close);
  const { id } = await s.open('claude', 'hello');
  await s.watch(id, (v) => v.state !== 'working' && texts(v).includes('You said: hello'));
  const r = await s.call(`/api/chats/${id}/last`);
  assert.equal(r.status, 200);
  assert.equal(r.body.text, 'You said: hello');
  assert.equal((await s.call('/api/chats/claude:nothing/last')).status, 404);
});

test('push and pull are refused with nowhere to go, and pull while a chat works in the folder', async (t) => {
  const s = await start();
  t.after(s.close);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-'));
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  await s.call('/api/projects', { projects: [{ id: 'p', label: 'P', cwd: dir }] });
  assert.equal((await s.call('/api/git/push', { cwd: dir })).status, 400);
  assert.equal((await s.call('/api/git/pull', { cwd: dir })).status, 400);
  const { session } = (await s.call('/api/sessions', { provider: 'claude', cwd: dir })).body;
  const sent = (await s.call(`/api/sessions/${session.id}/send`, { text: 'please run the tests' })).body;
  await s.watch(sent.chat, (v) => v.asks.length); // now it waits for an answer
  const busy = await s.call('/api/git/pull', { cwd: dir });
  assert.equal(busy.status, 409);
  assert.match(busy.body.error, /working in this folder/);
});

test('memory: only for folders a project or session uses', async () => {
  const { call, close } = await start();
  assert.equal((await call('/api/memory?cwd=' + encodeURIComponent('/etc'))).status, 404);
  assert.equal((await call('/api/memory?cwd=' + encodeURIComponent('/tmp/../etc'))).status, 404);
  await call('/api/projects', { projects: [{ id: 'p', label: 'P', cwd: os.tmpdir() }] });
  const ok = await call('/api/memory?cwd=' + encodeURIComponent(os.tmpdir()));
  assert.equal(ok.status, 200); assert.ok(Array.isArray(ok.body.memories));
  close();
});

test('open pull requests: null where GitHub cannot be asked, 400 for a folder that is not there', async (t) => {
  const s = await start();
  t.after(s.close);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-'));
  execFileSync('git', ['init', '-q', '-b', 'main', dir]);
  await s.call('/api/projects', { projects: [{ id: 'p', label: 'P', cwd: dir }] });
  assert.deepEqual(await s.call(`/api/git/prs?cwd=${encodeURIComponent(dir)}`), { status: 200, body: { pulls: null } });
  assert.equal((await s.call('/api/git/prs?cwd=%2Fnot%2Fthere')).status, 400);
});

test('a folder is accepted only when a project or chat uses it, and never an app’s', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cwd-'));
  const [mine, other, webapps, library] = ['mine', 'other', 'webapps', 'library'].map((n) => path.join(root, n));
  for (const d of [`${mine}/sub`, `${mine}-not`, other, `${webapps}/a/data`, `${library}/x`]) fs.mkdirSync(d, { recursive: true });
  fs.symlinkSync(other, `${mine}/out`);
  fs.symlinkSync(`${webapps}/a/data`, `${mine}/app`);
  const s = await start({ webapps, library });
  t.after(s.close);
  await s.call('/api/projects', { projects: [{ id: 'p', label: 'P', cwd: mine }] });
  const status = async (route, cwd) => (await s.call(`/api/${route}?cwd=${encodeURIComponent(cwd)}`)).status;
  for (const route of ['diff', 'files', 'changes', 'catalog', 'git/pr', 'git/prs', 'git/pr/detail']) {
    for (const cwd of [other, `${mine}-not`, `${mine}/out`, `${mine}/app`, `${webapps}/a/data`]) assert.equal(await status(route, cwd), 404, `${route} ${cwd}`);
  }
  assert.equal(await status('files', mine), 200);
  assert.equal(await status('files', `${mine}/sub`), 200);
  assert.equal(await status('files', library), 200);
  assert.equal(await status('files', `${library}/x`), 404);
  for (const [route, more] of [['git/message'], ['git/commit', { message: 'm' }], ['git/push'], ['git/pull'], ['git/switch'], ['git/pr/create'], ['git/pr/merge'], ['shell', { command: 'true' }]]) {
    assert.equal((await s.call(`/api/${route}`, { cwd: other, ...more })).status, 404, route);
  }
  assert.deepEqual((await s.call(`/api/git?cwd=${encodeURIComponent(other)}`)).body, { repo: false });
  assert.equal((await s.call('/api/sessions', { provider: 'claude', cwd: `${webapps}/a/data` })).status, 400);
  assert.equal((await s.call('/api/projects', { projects: [{ id: 'q', label: 'Q', cwd: `${mine}/app` }] })).status, 400);
});

test('the library folder is the one Compose serves', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'env-')), '.env');
  assert.equal(libraryRoot({}, file), '/home/w1');
  fs.writeFileSync(file, 'DOCS_DIR=/srv/docs\n');
  assert.equal(libraryRoot({}, file), '/srv/docs');
  assert.equal(libraryRoot({ DOCS_DIR: '/' }, file), '/');
});
