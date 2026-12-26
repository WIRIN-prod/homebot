import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createAskServer, notifyKey } from '../ask.js';
import { fakeOldApps } from '../fake-apps.js';
import { createApps } from '../apps.js';
import { createNotices } from '../notices.js';

const KEY = 'k'.repeat(20);
async function setup(options = {}) {
  const notices = createNotices();
  const apps = fakeOldApps({ notices, homebot: 'http://10.0.0.1:7692', key: KEY, ...options });
  apps.plant({ id: 'gold', name: 'Gold watch' });
  return { apps, notices };
}

test('a notification goes through with the app’s own key, and that key opens nothing else', async (t) => {
  const { apps, notices } = await setup();
  const asked = [];
  const server = createAskServer({ key: KEY, apps, run: async (p) => asked.push(p), tasks: { start: () => asked.push('start') } });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const post = async (path, key, body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}${path}`, { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) }); return [r.status, await r.json()]; };
  const mine = notifyKey(KEY, 'gold');
  assert.deepEqual(await post('/notify/gold', mine, { title: 'Gold fell', text: 'Now 69,850' }), [200, { sent: true }]);
  assert.deepEqual(notices.list().map(({ kind, title, text, url }) => ({ kind, title, text, url })), [{ kind: 'apps', title: 'Gold watch: Gold fell', text: 'Now 69,850', url: '/?app=gold' }]);
  for (const [path, key] of [['/notify/gold', KEY], ['/notify/gold', ''], ['/notify/other', mine], ['/ask', mine], ['/task/start', mine]]) assert.equal((await post(path, key, { title: 'x', prompt: 'x' }))[0], 401, path);
  assert.deepEqual(asked, []);
  assert.equal((await post('/notify/gone', notifyKey(KEY, 'gone'), { title: 'x' }))[0], 404);
  for (const bad of [null, {}, { title: ' ' }, { title: 5 }, { title: 'x', text: {} }, { title: 'x', link: 'https://evil.example' }, { title: 'x', link: '//evil.example' }, { title: 'x', link: '/\\evil.example' }, { title: 'x', link: 'javascript:alert(1)' }])
    assert.equal((await post('/notify/gold', mine, bad))[0], 400, JSON.stringify(bad));
  assert.equal(notices.list().length, 1);
  assert.deepEqual(await post('/notify/gold', mine, { title: 'Read it', link: '/?file=notes.md' }), [200, { sent: true }]);
  assert.equal(notices.list()[1].url, '/?file=notes.md');
});

test('an app sends ten an hour at most, and another app is not held back by it', async () => {
  let at = 1_000_000;
  const { apps, notices } = await setup({ now: () => at });
  apps.plant({ id: 'silver' });
  const results = Array.from({ length: 12 }, () => apps.notify('gold', { title: 'again' }).sent);
  assert.deepEqual(results, [...Array(10).fill(true), false, false]);
  assert.equal(notices.list().length, 10);
  assert.equal(apps.notify('silver', { title: 'mine' }).sent, true);
  at += 3_600_000;
  assert.equal(apps.notify('gold', { title: 'later' }).sent, true);
});

test('a muted app sends nothing, and its failed runs stay quiet', async (t) => {
  const { apps, notices } = await setup();
  const failed = [];
  t.after(apps.watch(({ app: id }) => failed.push(id), 10));
  apps.mute('gold', true);
  assert.match(apps.notify('gold', { title: 'x' }).why, /off/);
  assert.equal((await apps.get('gold')).muted, true);
  await apps.run('gold', { fail: true });
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual([notices.list(), failed], [[], []]);
  apps.mute('gold', false);
  assert.equal(apps.notify('gold', { title: 'x' }).sent, true);
  await apps.run('gold', { fail: true });
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(failed, ['gold']);
  assert.throws(() => apps.mute('nope', true), /no app/);
});

test('an app’s folder gets the helper with its own key, again after ASK_KEY changes', async () => {
  const { apps } = await setup();
  createApps({ dir: apps.dir, homebot: 'http://10.0.0.1:7692', key: KEY });
  const kept = fs.readFileSync(`${apps.dir}/gold/homebot.py`, 'utf8');
  assert.match(kept, /^URL = "http:\/\/10\.0\.0\.1:7692\/notify\/gold"$/m);
  assert.ok(kept.includes(`KEY = "${notifyKey(KEY, 'gold')}"`)); assert.ok(!kept.includes(KEY));
});

test('an app’s failed runs are told ten times an hour at most', async (t) => {
  let at = 1_000_000;
  const { apps } = await setup({ now: () => at });
  const failed = [], wait = () => new Promise((r) => setTimeout(r, 80));
  t.after(apps.watch(({ app }) => failed.push(app), 10));
  for (let i = 0; i < 12; i++) await apps.run('gold', { fail: true });
  await wait();
  assert.equal(failed.length, 10);
  at += 3_600_000;
  await apps.run('gold', { fail: true });
  await wait();
  assert.equal(failed.length, 11);
});
