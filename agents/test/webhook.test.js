// An app's webhook: started by a caller that is not signed in, with the token in its address and nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fakeApps, fakeOldApps } from '../fake-apps.js';
import { createAppApi } from '../app-api.js';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { createServer } from '../server.js';
import { fakeProvider } from '../fake.js';

const hook = 'h'.repeat(43);
const made = (extra = { parameters: { payload: {} } }, options = {}) => { const apps = fakeOldApps(options); apps.plant({ id: 'door', name: 'Door', hook, ...extra }); return apps; };
const refused = (status) => (e) => e.status === status;

test('only the app’s own address starts it', async () => {
  const apps = made();
  await apps.hooked('door', hook);
  for (const bad of ['x'.repeat(43), hook.slice(1), '', undefined]) await assert.rejects(apps.hooked('door', bad), refused(404));
  for (const bad of ['other', '../door', '']) await assert.rejects(apps.hooked(bad, hook), refused(404));
});

test('what was posted arrives as payload, only in an app that has one', async () => {
  const apps = made();
  const got = async (raw) => (await apps.runDetail((await apps.hooked('door', hook, raw)).run)).parameters;
  assert.deepEqual(await got('{"open":true}'), { payload: { open: true } });
  assert.deepEqual(await got('hello'), { payload: { text: 'hello' } });
  assert.deepEqual(await got('[1]'), { payload: { text: '[1]' } });
  assert.deepEqual(await got(''), { payload: {} });
  const plain = made({ parameters: { n: 1 } });
  assert.deepEqual((await plain.runDetail((await plain.hooked('door', hook, '{"n":9}')).run)).parameters, {}, 'a caller cannot change the settings');
});

test('a paused or running app says so, and 30 calls a minute is the limit', async () => {
  let at = 0; const apps = made(undefined, { now: () => at }); const token = async () => hook;
  await apps.pause('door', true); await assert.rejects(apps.hooked('door', await token()), refused(409)); await apps.pause('door', false);
  await apps.run('door', { slow: 300 }); await assert.rejects(apps.hooked('door', await token()), /still running/);
  at = 61_000; await new Promise((r) => setTimeout(r, 320));
  for (const r of (await apps.get('door')).runs) await apps.runDetail(r.id); // looking at the slow run is what ends it in the stand-in
  for (let i = 0; i < 30; i++) await apps.hooked('door', await token());
  await assert.rejects(apps.hooked('door', await token()), refused(429));
});

test('the service answers a webhook with 202, only to a POST of up to 200 kB', async (t) => {
  const apps = fakeApps(); apps.old.plant({ id: 'door', hook, parameters: { payload: {} } });
  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 30, cacheMs: 0 });
  const workspace = createWorkspace({ hub, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hook-')), 'w.json'), every: 0 });
  const key = 'k'.repeat(20), server = createServer({ hub, workspace, key, apps });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => { server.close(); hub.close(); });
  const call = (p, options = {}) => fetch(`http://127.0.0.1:${server.address().port}${p}`, { method: 'POST', ...options, headers: { authorization: `Bearer ${key}`, ...options.headers } });
  assert.equal((await call('/api/apps/door/hook', { body: '{"on":true}' })).status, 409, 'not moved yet: its webhook cannot be changed');
  const at = `/hook/door/${hook}`;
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
  const key = 'k'.repeat(20), server = createServer({ hub, workspace, key, apps: createAppApi({ box, old: got('old') }) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => { server.close(); hub.close(); });
  const hook = async (id) => (await (await fetch(`http://127.0.0.1:${server.address().port}/hook/${id}/${'t'.repeat(43)}`, { method: 'POST', body: 'x', headers: { authorization: `Bearer ${key}` } })).json()).run;
  assert.equal(await hook('moved'), 'platform moved x');
  assert.equal(await hook('door'), 'old door x');
});
