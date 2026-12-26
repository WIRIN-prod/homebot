import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppApi } from '../app-api.js';
import { createApps, prefectClient } from '../apps.js';
import { moveApp } from '../move-apps.js';
import { readOwn, writeOwn } from '../safe-fs.js';

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'app-files-'));
// an old app, and a file of this machine beside the apps that it has no business with
function made() {
  const root = temp(), apps = path.join(root, 'apps'), folder = path.join(apps, 'news'), secret = path.join(root, 'agents.env');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(secret, 'KEEP=1\n');
  fs.writeFileSync(path.join(folder, 'app.json'), JSON.stringify({ name: 'News', hook: 'h'.repeat(43) }));
  return { root, apps, folder, secret };
}

test('files in an app’s folder are read and written without following links', () => {
  const { apps, folder, secret, root } = made();
  fs.symlinkSync(secret, path.join(folder, 'main.py'));
  assert.throws(() => readOwn(folder, path.join(folder, 'main.py')));
  writeOwn(folder, path.join(folder, 'main.py'), 'new');
  assert.equal(fs.readFileSync(secret, 'utf8'), 'KEEP=1\n');
  assert.equal(readOwn(folder, path.join(folder, 'main.py')), 'new');
  // a folder of its own that leads elsewhere, and the app's folder itself
  fs.symlinkSync(root, path.join(folder, 'ui'));
  assert.throws(() => readOwn(folder, path.join(folder, 'ui', 'agents.env')));
  assert.throws(() => writeOwn(folder, path.join(folder, 'ui', 'agents.env'), 'x'));
  fs.symlinkSync(root, path.join(apps, 'other'));
  assert.throws(() => writeOwn(path.join(apps, 'other'), path.join(apps, 'other', 'agents.env'), 'x'));
  assert.equal(fs.readFileSync(secret, 'utf8'), 'KEEP=1\n');
});

test('what the service writes for an old app replaces a link instead of following it', () => {
  const { apps, folder, secret } = made();
  fs.symlinkSync(secret, path.join(folder, 'homebot.py'));
  const old = createApps({ dir: apps, homebot: '', key: '' });
  assert.equal(fs.readFileSync(secret, 'utf8'), 'KEEP=1\n');
  assert.ok(!fs.lstatSync(path.join(folder, 'homebot.py')).isSymbolicLink());
  fs.rmSync(path.join(folder, 'app.json'));
  fs.symlinkSync(secret, path.join(folder, 'app.json'));
  assert.throws(() => old.mute('news', true), /no app/);
  assert.equal(fs.readFileSync(secret, 'utf8'), 'KEEP=1\n');
});

test('an old app holding a link is not moved', async () => {
  const { root, apps, folder, secret } = made();
  fs.writeFileSync(path.join(folder, 'main.py'), 'pass\n');
  fs.mkdirSync(path.join(folder, 'ui'));
  fs.symlinkSync(secret, path.join(folder, 'ui', 'index.html'));
  const fetcher = async () => Response.json([{ id: 'd1', name: 'news', schedules: [] }]);
  await assert.rejects(moveApp('news', { check: true, apps, webapps: path.join(root, 'webapps'), fetcher, say: () => {} }), /is a link/);
});

test('the list of apps never carries a webhook’s token, also when Prefect does not answer', async () => {
  const { apps } = made();
  const old = createApps({ dir: apps, homebot: '', key: '', fetcher: async () => { throw new Error('down'); } });
  const api = createAppApi({ box: { find: () => null, list: () => [] }, old });
  const [row] = await api.list();
  assert.equal(row.name, 'News');
  assert.ok(!('hook' in row));
});

test('Prefect is called with its password when one is set', async () => {
  const sent = [];
  const fetcher = async (url, o) => { sent.push(o.headers.authorization); return Response.json({}); };
  await prefectClient('http://p', fetcher, 'homebot:pw')('/x');
  await prefectClient('http://p', fetcher, '')('/x');
  assert.deepEqual(sent, [`Basic ${Buffer.from('homebot:pw').toString('base64')}`, undefined]);
});
