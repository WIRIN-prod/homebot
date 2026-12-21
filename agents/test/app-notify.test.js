import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createAskServer, notifyKey } from '../ask.js';
import { fakeApps } from '../fake-apps.js';
import { createNotices } from '../notices.js';

const KEY = 'k'.repeat(20);
const code = 'from prefect import flow\nfrom homebot import notify\n@flow\ndef run(n: int = 1):\n    notify("hi")\n';
const app = { id: 'gold', name: 'Gold watch', code };
async function setup(options = {}) {
  const notices = createNotices();
  const apps = fakeApps({ notices, homebot: 'http://10.0.0.1:7692', key: KEY, ...options });
  await apps.test(app); await apps.create(app);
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
  await apps.create({ ...app, id: 'silver' });
  const results = Array.from({ length: 12 }, () => apps.notify('gold', { title: 'again' }).sent);
  assert.deepEqual(results, [...Array(10).fill(true), false, false]);
  assert.equal(notices.list().length, 10);
  assert.equal(apps.notify('silver', { title: 'mine' }).sent, true);
  at += 3_600_000;
  assert.equal(apps.notify('gold', { title: 'later' }).sent, true);
});

test('a muted app sends nothing, its failed runs stay quiet, and changing the app keeps the switch', async (t) => {
  const { apps, notices } = await setup();
  const failed = [];
  t.after(apps.watch(({ app: id }) => failed.push(id), 10));
  apps.mute('gold', true);
  assert.match(apps.notify('gold', { title: 'x' }).why, /off/);
  await apps.update({ ...app, name: 'Gold' });
  await apps.schedule('gold', { cron: '0 9 * * *' });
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

test('an app’s folder gets the helper with its own key; a test run gets one without, told to print', async () => {
  const seen = {};
  const exec = async (cmd, args) => {
    const at = args[0] === 'run' ? args[args.indexOf('-v') + 1].split(':')[0] : '';
    if (at) Object.assign(seen, { args, helper: fs.readFileSync(`${at}/homebot.py`, 'utf8'), dir: at.split('/.tests')[0] });
    return { code: 0, out: 'RESULT 1' };
  };
  const apps = fakeApps({ exec, homebot: 'http://10.0.0.1:7692', key: KEY });
  await apps.test(app);
  assert.ok(seen.args.includes('HOMEBOT_TEST=1'));
  assert.match(seen.helper, /^URL = ""$/m); assert.match(seen.helper, /^KEY = ""$/m);
  await apps.create(app);
  const kept = fs.readFileSync(`${seen.dir}/gold/homebot.py`, 'utf8');
  assert.match(kept, /^URL = "http:\/\/10\.0\.0\.1:7692\/notify\/gold"$/m);
  assert.ok(kept.includes(`KEY = "${notifyKey(KEY, 'gold')}"`)); assert.ok(!kept.includes(KEY));
});

test('without the ask endpoint, an app that notifies is refused with the reason', async () => {
  await assert.rejects(setup({ homebot: '', key: '' }), /ASK_BIND/);
});
