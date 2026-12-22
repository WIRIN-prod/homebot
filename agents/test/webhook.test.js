// An app's webhook: started by a caller that is not signed in, with the token in its address and nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeApps } from '../fake-apps.js';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { createServer } from '../server.js';
import { fakeProvider } from '../fake.js';

const code = 'from prefect import flow\n@flow\ndef run(payload: dict = {}):\n    return 1\n';
const app = { id: 'door', name: 'Door', code, parameters: { payload: {} } };
async function made(extra = {}, options = {}) {
  const apps = fakeApps(options);
  await apps.test({ ...app, ...extra }); await apps.create({ ...app, ...extra });
  return { apps, token: async () => (await apps.get('door')).hook };
}
const refused = (status) => (e) => e.status === status;

test('off until you turn it on; a new address ends the old one; an update keeps it', async () => {
  const { apps, token } = await made();
  await assert.rejects(apps.hooked('door', 'x'.repeat(43)), refused(404));
  apps.setHook('door', true); const first = await token();
  assert.match(first, /^[\w-]{43}$/);
  await apps.hooked('door', first);
  for (const bad of ['x'.repeat(43), first.slice(1), '', undefined]) await assert.rejects(apps.hooked('door', bad), refused(404));
  for (const bad of ['other', '../door', '']) await assert.rejects(apps.hooked(bad, first), refused(404));
  const next = { ...app, code: `${code}# 2\n` }; await apps.test(next); await apps.update(next);
  assert.equal(await token(), first);
  assert.equal((await apps.get('door', { withUi: true })).hook, 'on', 'an agent is not shown the address');
  apps.setHook('door', true); await assert.rejects(apps.hooked('door', first), refused(404));
  const second = await token(); apps.setHook('door', false);
  await assert.rejects(apps.hooked('door', second), refused(404)); assert.equal(await token(), undefined);
});

test('what was posted arrives as payload, only in an app that has one', async () => {
  const { apps, token } = await made(); apps.setHook('door', true);
  const got = async (raw) => (await apps.runDetail((await apps.hooked('door', await token(), raw)).run)).parameters;
  assert.deepEqual(await got('{"open":true}'), { payload: { open: true } });
  assert.deepEqual(await got('hello'), { payload: { text: 'hello' } });
  assert.deepEqual(await got('[1]'), { payload: { text: '[1]' } });
  assert.deepEqual(await got(''), { payload: {} });
  const plain = await made({ parameters: { n: 1 } }); plain.apps.setHook('door', true);
  assert.deepEqual((await plain.apps.runDetail((await plain.apps.hooked('door', await plain.token(), '{"n":9}')).run)).parameters, {}, 'a caller cannot change the settings');
});

test('a paused or running app says so, and 30 calls a minute is the limit', async () => {
  let at = 0; const { apps, token } = await made({}, { now: () => at }); apps.setHook('door', true);
  await apps.pause('door', true); await assert.rejects(apps.hooked('door', await token()), refused(409)); await apps.pause('door', false);
  await apps.run('door', { slow: 300 }); await assert.rejects(apps.hooked('door', await token()), /still running/);
  at = 61_000; await new Promise((r) => setTimeout(r, 320));
  for (const r of (await apps.get('door')).runs) await apps.callStatus('door', r.id, { wait: 0 });
  for (let i = 0; i < 30; i++) await apps.hooked('door', await token());
  await assert.rejects(apps.hooked('door', await token()), refused(429));
});

test('the service answers a webhook with 202, only to a POST of up to 200 kB', async (t) => {
  const { apps, token } = await made();
  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 30, cacheMs: 0 });
  const workspace = createWorkspace({ hub, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hook-')), 'w.json'), every: 0 });
  const key = 'k'.repeat(20), server = createServer({ hub, workspace, key, apps });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => { server.close(); hub.close(); });
  const call = (p, options = {}) => fetch(`http://127.0.0.1:${server.address().port}${p}`, { method: 'POST', ...options, headers: { authorization: `Bearer ${key}`, ...options.headers } });
  assert.equal((await call('/api/apps/door/hook', { body: '{"on":true}' })).status, 200);
  const at = `/hook/door/${await token()}`;
  const ok = await call(at, { body: '{"open":true}' });
  assert.equal(ok.status, 202); assert.ok((await ok.json()).run);
  assert.equal((await call(at, { method: 'GET' })).status, 404);
  assert.equal((await call(at, { body: 'x'.repeat(200_001) })).status, 413);
  assert.equal((await call(at, { headers: { authorization: 'Bearer no' } })).status, 401);
});

test('a webhook of an app on the platform goes to the platform, any other to the old apps', async (t) => {
  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 30, cacheMs: 0 });
  const workspace = createWorkspace({ hub, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hook-')), 'w.json'), every: 0 });
  const got = (who) => ({ hooked: async (id, token, raw) => ({ run: `${who} ${id} ${raw}` }) });
  const box = { ...got('platform'), find: ({ id }) => (id === 'moved' ? { id } : null) };
  const key = 'k'.repeat(20), server = createServer({ hub, workspace, key, apps: got('old'), box });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => { server.close(); hub.close(); });
  const hook = async (id) => (await (await fetch(`http://127.0.0.1:${server.address().port}/hook/${id}/${'t'.repeat(43)}`, { method: 'POST', body: 'x', headers: { authorization: `Bearer ${key}` } })).json()).run;
  assert.equal(await hook('moved'), 'platform moved x');
  assert.equal(await hook('door'), 'old door x');
});
