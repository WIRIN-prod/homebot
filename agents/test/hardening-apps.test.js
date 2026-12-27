import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { createAppApi } from '../app-api.js';
import { createAppSecrets } from '../app-secrets.js';
import { createAskServer, taskKey } from '../ask.js';
import { createRuns, unfit } from '../app-runs.js';
import { createApps } from '../apps.js';
import { createGate } from '../gate.js';
import { noMentions } from '../helpers.js';
import { hideKnown, remember } from '../hide.js';
import { reply } from '../library.js';
import { createMail, mailOptions } from '../mail.js';
import { offline, selfContained } from '../page.js';
import { appKeysLost } from '../removal.js';
import { memoryDir, memoryFile, secretsFileOf } from '../secrets-file.js';
import { appSites } from '../../scripts/app-sites.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hard-'));

test('a task call whose task or step is not text is refused, and the endpoint goes on', async (t) => {
  const key = 'k'.repeat(20), server = createAskServer({ key, run: async () => '', tasks: { order: () => ({}), start: () => ({}) } });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const post = async (url, body) => (await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method: 'POST', headers: { authorization: `Bearer ${taskKey(key)}` }, body: JSON.stringify(body) })).status;
  assert.equal(await post('/task/order', { task: { toString: 1 } }), 400);
  assert.equal(await post('/task/start', { task: 't_1', step: { toString: 1 } }), 400);
  assert.equal(await post('/task/order', { task: 't_1' }), 200);
});

test('a large graph is checked once per node, not once per edge', () => {
  const nodes = Array.from({ length: 200 }, (_, i) => ({ id: `n${i}`, step: 'a' }));
  const edges = nodes.flatMap((a, i) => nodes.slice(i + 1).map((b) => ({ from: a.id, to: b.id })));
  const started = Date.now();
  assert.equal(unfit({ paths: [{ name: 'run', nodes, edges }] }, { name: 'run', steps: Array.from({ length: 50 }, () => ({ name: 'a' })) }), '');
  assert.ok(Date.now() - started < 3000);
});

test('run records are listed as they are now, and held to a total size', () => {
  const dir = tmp(), runs = createRuns();
  const report = (run, more = {}) => ({ run, seq: 1, trigger: 'hand', name: 'run', status: 'ok', started: 1000, ...more });
  runs.save(dir, report('a', { status: 'running' }));
  assert.equal(runs.list(dir)[0].steps, 0);
  runs.save(dir, report('a', { seq: 2, steps: [{ name: 's', status: 'ok' }] }));
  assert.deepEqual([runs.list(dir)[0].steps, runs.list(dir)[0].status], [1, 'ok']);
  const file = fs.readdirSync(dir)[0];
  for (let i = 0; i < 3; i++) { // three of 8 MB
    const big = `hand~00000000~${String(i).padStart(15, '0')}~x${i}.json`;
    fs.writeFileSync(path.join(dir, big), '');
    fs.truncateSync(path.join(dir, big), 8_000_000);
  }
  runs.save(dir, report('b', { started: 2000 }));
  assert.ok(fs.existsSync(path.join(dir, file)));
  assert.equal(fs.readdirSync(dir).filter((f) => f.includes('~x')).length, 2);
});

test('apps on a domain of their own, and a limit on the links one session has under way', async () => {
  const app = { id: 'todo', port: 18500 };
  const box = { find: ({ id, port }) => (id === 'todo' || port === 18500 ? app : null), address: async () => '10.0.0.2:8000' };
  const auth = { who: async () => ({ id: 's1', expires: 9e9 }), alive: async () => true };
  const sites = 'https://home.test:18443';
  assert.throws(() => createGate({ box, key: 'k', auth, sites, appDomain: 'apps.home.test' }), /HOMEBOT_APP_DOMAIN/);
  assert.throws(() => createGate({ box, key: 'k', auth, sites: 'https://a.home.test', appDomain: 'home.test' }), /HOMEBOT_APP_DOMAIN/);
  const gate = createGate({ box, key: 'k', auth, sites, appDomain: 'apps.test:18443' });
  assert.equal((await gate.check({ 'x-forwarded-host': 'home.test:18500' })).status, 404);
  const sent = await gate.check({ 'x-forwarded-host': 'todo.apps.test:18443' });
  assert.ok(sent.headers.location.startsWith('https://home.test:18443/open-app?'));
  const open = () => gate.open(new URLSearchParams({ app: 'todo', by: 'port' }), { 'x-forwarded-host': 'home.test:18443' });
  const links = [];
  for (let i = 0; i < 25; i++) links.push(new URL((await open()).headers.location));
  assert.equal(links[0].host, 'todo.apps.test:18443');
  const enter = async (at) => (await gate.check({ 'x-forwarded-host': at.host, 'x-forwarded-uri': at.pathname + at.search })).status;
  assert.equal(await enter(links[0]), 403); // made room for newer ones
  assert.equal(await enter(links.at(-1)), 302);
  assert.equal(appSites(sites, [18500], 'apps.test:18443'), 'https://*.apps.test:18443');
});

test('no “@” in a prompt starts a file mention', () => {
  assert.equal(noMentions('see @/etc/hosts and a@b'), 'see @\u200B/etc/hosts and a@\u200Bb');
});

test('a stream that is not sent is destroyed', () => {
  const gone = new PassThrough(), listed = new PassThrough();
  reply({ destroyed: true }, { kind: 'raw' }, { status: 200, body: gone });
  assert.equal(gone.destroyed, true);
  reply({ writeHead() {}, end() {} }, { kind: 'files' }, { status: 200, data: {}, body: listed });
  assert.equal(listed.destroyed, true);
});

test('mail goes by SMTP only, and asks for encryption', () => {
  const options = mailOptions('smtp://a%40b.test:p%20w@mail.test:587?sendmail=true&path=/bin/x');
  assert.deepEqual([options.host, options.port, options.secure, options.requireTLS, options.auth], ['mail.test', 587, false, true, { user: 'a@b.test', pass: 'p w' }]);
  assert.ok(!('sendmail' in options) && !('path' in options));
  assert.equal(mailOptions('smtp://127.0.0.1:25').requireTLS, false);
  assert.throws(() => createMail({ url: 'sendmail://x' }), /smtp/);
});

test('a preview reads a file that does not fit once, and offline has its own way out taken first', async (t) => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'big.png'), Buffer.alloc(3_000_000));
  const read = t.mock.method(fs.promises, 'readFile');
  await selfContained('<img src="big.png">'.repeat(20), dir);
  assert.equal(read.mock.callCount(), 5); // four fit, the fifth is read and found not to
  const page = offline('<!doctype html><script>go()</script>');
  assert.ok(page.startsWith('<!doctype html><script>') && page.indexOf('RTCPeerConnection') < page.indexOf('go()'));
});

test('a short or everyday value is not hidden from everyone’s text', () => {
  for (const value of ['const', '        ', 'function', 'Zx9!kq2#Lm']) remember(value);
  assert.equal(hideKnown('const function Zx9!kq2#Lm'), 'const function •••');
});

test('a secrets file in memory that is a link is refused', () => {
  const dir = tmp(), was = process.env.HOMEBOT_SECRETS_RUN;
  process.env.HOMEBOT_SECRETS_RUN = tmp();
  try {
    fs.mkdirSync(path.join(memoryDir(dir), 'todo'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'elsewhere'), '{}');
    fs.symlinkSync(path.join(dir, 'elsewhere'), memoryFile(dir, 'todo'));
    assert.throws(() => secretsFileOf(dir, 'todo'), /not this user’s|not this user's/);
  } finally {
    if (was === undefined) delete process.env.HOMEBOT_SECRETS_RUN; else process.env.HOMEBOT_SECRETS_RUN = was;
  }
});

test('whoever loses an app has its keys replaced, and nobody else does', async () => {
  const rows = [{ org: 'member', teams: { t1: 'member', t2: 'member' } }, { org: 'member', teams: { t2: 'member' } }];
  const db = { as: async () => rows.shift() };
  const owners = { adopt: async () => {}, of: (id) => ({ org: 'o', team: id === 'one' ? 't1' : 't2', user: 'x' }) };
  const rekeyed = [], said = [];
  const box = { list: () => [{ id: 'one' }, { id: 'two' }], rekey: async (id) => (rekeyed.push(id), true) };
  await appKeysLost({ db, owners, box, notices: { add: (n) => said.push(n) } }, { org: 'o' }, 'p', async () => {});
  assert.deepEqual(rekeyed, ['one']);
  assert.equal(said[0].app, 'one');
});

test('the block older versions filled with the master key is removed from Prefect', async () => {
  const asked = [];
  const fetcher = async (url, { method }) => {
    asked.push(`${method} ${new URL(url).pathname}`);
    return Response.json(url.endsWith('/filter') ? [{ id: 'b1', name: 'homebot-task-key' }, { id: 'b2', name: 'other' }] : {});
  };
  assert.equal(await createApps({ dir: tmp(), fetcher }).dropOldKey(), true);
  assert.equal(asked.at(-1), 'DELETE /prefect/api/block_documents/b1');
});

test('a stored app secret is removed only by name, never for being absent from the file', async () => {
  const dir = tmp(), kept = new Map([['old', 'value-old'], ['other', 'value-other']]), was = process.env.HOMEBOT_SECRETS_RUN;
  process.env.HOMEBOT_SECRETS_RUN = tmp();
  try {
    const store = { names: async () => [...kept.keys()], get: async (_, { name }) => kept.get(name),
      put: async (_, { name }, value) => kept.set(name, value), drop: async (_, { name }) => kept.delete(name) };
    const keeping = createAppSecrets({ store, dir, orgOf: () => 'o' });
    const written = async (values, how) => {
      fs.mkdirSync(path.join(dir, 'todo'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'todo', 'secrets.json'), JSON.stringify(values));
      await keeping.persist('todo', how);
      return [...kept.keys()].sort();
    };
    assert.deepEqual(await written({}), ['old', 'other']);
    assert.deepEqual(await written({ other: 'value-other' }, { removed: 'old' }), ['other']);
    assert.deepEqual(await written({}, { fresh: true }), []);
  } finally {
    if (was === undefined) delete process.env.HOMEBOT_SECRETS_RUN; else process.env.HOMEBOT_SECRETS_RUN = was;
  }
});

test('the app platform hands on its box, which the server rekeys through', () => {
  const box = {};
  assert.equal(createAppApi({ box, old: {} }).box, box);
});

test('an old app’s page file list does not enter linked folders', async (t) => {
  const dir = tmp(), outside = tmp(), ui = path.join(dir, 'todo', 'ui');
  t.after(() => [dir, outside].forEach((d) => fs.rmSync(d, { recursive: true, force: true })));
  fs.mkdirSync(path.join(ui, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'todo', 'app.json'), '{"name":"Todo"}');
  fs.writeFileSync(path.join(ui, 'sub', 'a.js'), '');
  fs.writeFileSync(path.join(outside, 'private.txt'), '');
  fs.symlinkSync(outside, path.join(ui, 'linked'));
  fs.symlinkSync(outside, path.join(ui, 'sub', 'linked'));
  const fetcher = async (url) => Response.json(url.endsWith('/deployments/filter') ? [{ id: 'd1', name: 'todo' }] : []);
  assert.deepEqual((await createApps({ dir, fetcher }).get('todo')).uiFiles, ['sub/a.js']);
});
