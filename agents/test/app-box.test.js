import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appPorts, createAppBox } from '../app-box.js';
import { appSites } from '../../scripts/app-sites.mjs';
import { notifyKey } from '../ask.js';

const files = { 'main.py': 'from homebot import app\n', 'requirements.txt': 'httpx\n', 'ui/index.html': '<p>hi</p>' };

// what reading the code gives (apps-runtime/test/graph.test.mjs has the real reading)
const node = (id, step) => ({ id, step });
const GRAPH = {
  steps: {},
  paths: [
    { type: 'page', name: 'GET /api/x', method: 'GET', path: '/api/x', starts: ['run'], nodes: [node('n1', 'a'), node('n2', 'b')], edges: [{ from: 'start', to: 'n1' }, { from: 'n1', to: 'n2' }] },
    { type: 'flow', name: 'run', starts: [], nodes: [], edges: [] },
  ],
};

// a stand-in docker: remembers containers and networks; `broken` says what goes wrong
function setup(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-box-'));
  const broken = {}, containers = new Map(), networks = new Set(), ran = [];
  const ok = (out = '') => ({ code: 0, out });
  const no = (out) => ({ code: 1, out });
  const exec = async (cmd, args) => {
    ran.push(args);
    if (broken.missing) return { code: 1, out: '', missing: true };
    const [verb] = args, last = args.at(-1);
    if (verb === 'network') {
      if (args[1] === 'inspect') return networks.has(last) ? ok() : no('not found');
      if (args[1] === 'rm') { networks.delete(last); return ok(); }
      if (broken.overlap-- > 0) return no('Pool overlaps with other one');
      networks.add(last); return ok();
    }
    if (verb === 'run' && args.includes('--rm')) return broken.install ? no('No matching distribution') : ok();
    if (verb === 'run') { const code = args[args.indexOf('-v') + 1].split(':')[0]; containers.set(args[args.indexOf('--name') + 1], { code, sick: !!broken.health, running: true }); return ok(); }
    if (verb === 'inspect') { const c = containers.get(last); return c ? ok(`${c.running && !c.sick} 0 10.0.0.2\n`) : no('No such object'); }
    if (verb === 'rm') { for (const n of args.slice(2)) containers.delete(n); return ok(); }
    if (verb === 'rename') { containers.set(args[2], containers.get(args[1])); containers.delete(args[1]); return ok(); }
    if (verb === 'stop') { containers.get(last).running = false; return ok(); }
    if (verb === 'exec') return broken.graph ? ok(JSON.stringify({ errors: [broken.graph] })) : ok(JSON.stringify({ graph: GRAPH }));
    if (verb === 'logs') return ok('Traceback: boom hunter22');
    return ok();
  };
  const fetcher = async (url) => new Response(url.endsWith('/bad') ? 'no' : '{"ok":true}', { status: url.endsWith('/bad') ? 500 : 200 });
  // a made-up machine: one address at home, one public, one Docker bridge
  const interfaces = () => ({ lo: [{ family: 'IPv4', address: '127.0.0.1', cidr: '127.0.0.1/8', internal: true }],
    eth0: [{ family: 'IPv4', address: '192.168.50.2', cidr: '192.168.50.2/24' }],
    wan0: [{ family: 'IPv4', address: '203.0.113.7', cidr: '203.0.113.7/24' }],
    'br-1': [{ family: 'IPv4', address: '172.30.0.1', cidr: '172.30.0.1/16' }] });
  const box = createAppBox({ dir, prefix: 't', exec, fetcher, wait: 0, poll: 1, interfaces, ask: 'http://172.30.0.1:7692', ...options });
  return { box, dir, broken, containers, networks, ran };
}
const make = async (box, id = 'todo', f = files) => { assert.equal((await box.test({ id, files: f })).passed, true); return box.create({ id, files: f }); };

test('only files that passed the test can be kept, and the tested folder is what runs', async () => {
  const { box, dir, containers, ran } = setup();
  await assert.rejects(box.create({ id: 'todo', files }), /not passed/);
  await make(box);
  assert.equal(containers.get('t-todo').code, path.join(dir, 'todo', 'versions', '1'));
  assert.deepEqual([...containers.keys()], ['t-todo']);
  assert.equal(fs.statSync(path.join(dir, 'todo', 'secrets.json')).mode & 0o777, 0o600);
  const kept = ran.findLast((a) => a[0] === 'run').join(' ');
  for (const flag of ['--restart unless-stopped', '--cap-drop ALL', '--security-opt no-new-privileges', '--read-only', '--memory 512m', '--pids-limit 256', '--cpus 1', 'max-size=5m',
    `${dir}/todo/secrets.json:/homebot/secrets.json:ro`, `${dir}/todo/data:/data`]) assert.ok(kept.includes(flag), flag);
  await assert.rejects(box.create({ id: 'todo', files }), /already/);
  await assert.rejects(box.update({ id: 'todo', files: { ...files, 'main.py': '# changed' } }), /not passed/);
});

test('packages that do not install, a sick app and a failed call each fail the test', async () => {
  const { box, broken, containers, networks } = setup();
  broken.install = true;
  assert.match((await box.test({ id: 'todo', files })).output, /could not be installed[\s\S]*No matching/);
  broken.install = false; broken.health = true;
  const sick = await box.test({ id: 'todo', files });
  assert.equal(sick.passed, false); assert.match(sick.output, /did not become healthy[\s\S]*boom/);
  broken.health = false;
  const bad = await box.test({ id: 'todo', files, calls: [{ path: '/api/bad' }] });
  assert.equal(bad.passed, false); assert.match(bad.output, /FAILED GET \/api\/bad → 500/);
  await assert.rejects(box.create({ id: 'todo', files }), /not passed/);
  assert.equal(containers.size + networks.size, 0, 'nothing is left behind');
});

test('a Node app with flows gets both kinds of packages', async () => {
  const { box, ran } = setup();
  await box.test({ id: 'todo', files: { 'server.js': 'x', 'package.json': '{}', 'requirements.txt': 'httpx' } });
  assert.deepEqual(ran.filter((a) => a.includes('--rm')).map((a) => a[a.indexOf('-w') + 3]), ['pip', 'npm']);
});

test('a missing docker is said plainly', async () => {
  const { box, broken } = setup();
  broken.missing = true;
  await assert.rejects(box.test({ id: 'todo', files }), (e) => e.status === 503 && /Docker is not available/.test(e.message));
});

test('a failed update leaves the old version running; a good one replaces it and keeps data and secrets', async () => {
  const { box, dir, broken, containers } = setup();
  await make(box);
  fs.writeFileSync(path.join(dir, 'todo', 'data', 'kept'), 'x');
  box.setSecret('todo', 'key', 'hunter22');
  const next = { ...files, 'main.py': '# two\n' };
  const tested = await box.test({ id: 'todo', files: next });
  assert.ok(tested.passed);
  broken.health = true;
  await assert.rejects(box.update({ id: 'todo', files: next }), (e) => /nothing was changed/.test(e.message));
  assert.equal(containers.get('t-todo').code, path.join(dir, 'todo', 'versions', '1'));
  assert.deepEqual([...containers.keys()], ['t-todo']);
  assert.equal((await box.get('todo')).version, 1);
  assert.doesNotMatch((await box.test({ id: 'todo', files: { ...files, 'main.py': '# 3' } })).output, /hunter22/, 'secrets are hidden in the output');
  broken.health = false;
  assert.equal((await box.update({ id: 'todo', files: next })).version, 2);
  assert.equal(containers.get('t-todo').code, path.join(dir, 'todo', 'versions', '2'));
  assert.equal(fs.readFileSync(path.join(dir, 'todo', 'data', 'kept'), 'utf8'), 'x');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'todo', 'secrets.json'))).key, 'hunter22');
});

test('a first version that never gets healthy leaves no app behind', async () => {
  const { box, dir, broken, containers, networks } = setup();
  assert.ok((await box.test({ id: 'todo', files })).passed);
  broken.health = true;
  await assert.rejects(box.create({ id: 'todo', files }), /healthy/);
  assert.ok(!fs.existsSync(path.join(dir, 'todo')));
  assert.equal(containers.size + networks.size, 0);
});

test('too much data stops the app until it is removed; delete moves the folder to the trash', async () => {
  const { box, dir, containers, networks } = setup({ dataLimit: 10_000 });
  await make(box);
  fs.writeFileSync(path.join(dir, 'todo', 'data', 'big'), Buffer.alloc(20_000, 1));
  const stopped = [];
  await box.checkData((s) => stopped.push(s.app));
  assert.deepEqual(stopped, ['todo']);
  assert.match((await box.get('todo')).stopped, /over/);
  await assert.rejects(box.start('todo'), /over/);
  fs.rmSync(path.join(dir, 'todo', 'data', 'big'));
  await box.start('todo');
  assert.equal((await box.get('todo')).stopped, undefined);
  await box.remove('todo');
  assert.equal(containers.size + networks.size, 0);
  assert.equal(fs.readdirSync(path.join(dir, '.trash')).length, 1);
  assert.deepEqual(box.list(), []);
});

test('a taken network range is skipped, and bad names and files are refused', async () => {
  const { box, broken, ran } = setup();
  broken.overlap = 2;
  await make(box);
  assert.ok(ran.some((a) => a.includes('10.213.0.32/28')));
  for (const bad of [{ 'main.py': 'x', '../x': 'y' }, { 'main.py': 'x', 'packages/a.py': 'y' }, { 'ui/index.html': 'y' }, { 'main.py': 'x', 'server.js': 'y' }, { 'main.py': 'x', 'requirements.txt': '-e .' }]) {
    await assert.rejects(box.test({ id: 'todo', files: bad }), (e) => e.status === 400);
  }
  await assert.rejects(box.test({ id: '../x', files }), /app id/);
  await assert.rejects(box.test({ id: 'todo', files, calls: [{ path: 'http://elsewhere' }] }), /calls/);
});

test('every container of an app starts behind the fence, the install ones too, with no secret on a command line', async () => {
  const { box, ran } = setup();
  await make(box);
  box.setSecret('todo', 'key', 'hunter22');
  await box.start('todo');
  const runs = ran.filter((a) => a[0] === 'run').map((a) => a.join(' '));
  assert.ok(runs.some((a) => a.includes('--rm')), 'an install ran');
  for (const line of runs) {
    for (const part of ['--user 0:0', '--cap-drop ALL --cap-add NET_ADMIN --cap-add SETUID --cap-add SETGID --cap-add SETPCAP', 'no-new-privileges',
      `HOMEBOT_UID=${process.getuid()}`, `HOMEBOT_GID=${process.getgid()}`, 'HOMEBOT_OPEN=172.30.0.1:7692 ', 'HOMEBOT_SHUT=192.168.50.2 203.0.113.7 172.30.0.1 ']) assert.ok(`${line} `.includes(part), part);
    assert.doesNotMatch(line, /hunter22|docker\.sock|--privileged/);
  }
});

test('allowed devices are opened one address and port at a time; a change restarts the app', async () => {
  const { box, ran, containers, broken, dir } = setup();
  await make(box);
  const opened = () => ran.findLast((a) => a[0] === 'run').find((a) => a.startsWith('HOMEBOT_OPEN='));
  await box.setDevices('todo', [{ address: '192.168.50.20', port: 8123 }, { address: '192.168.50.2', port: 8096 }]);
  assert.equal(opened(), 'HOMEBOT_OPEN=172.30.0.1:7692 192.168.50.20:8123 192.168.50.2:8096');
  await box.update({ id: 'todo', files: (await box.test({ id: 'todo', files }), files) });
  assert.match(opened(), /192\.168\.50\.20:8123/, 'kept through an update, and held while testing');
  broken.health = true;
  await assert.rejects(box.setDevices('todo', []), /healthy/);
  assert.equal((await box.get('todo')).devices.length, 2, 'a change that does not start is not kept');
  broken.health = false;
  containers.get('t-todo').running = false;
  const before = ran.length;
  await box.setDevices('todo', []);
  assert.ok(!ran.slice(before).some((a) => a[0] === 'run'), 'a stopped app stays stopped');
});

test('Homebot, this machine’s own ports and Docker’s networks cannot be allowed', async () => {
  const { box, dir, ran } = setup();
  await make(box);
  const bad = [
    { address: '192.168.50.2', port: 7690 }, { address: '203.0.113.7', port: 18443 }, { address: '192.168.50.2', port: 4200 }, // Homebot on this machine
    { address: '127.0.0.1', port: 80 }, { address: '0.0.0.0', port: 80 }, { address: '224.0.0.1', port: 80 },
    { address: '172.30.0.5', port: 5432 }, { address: '10.213.0.2', port: 8000 }, // Docker, and other apps
    { address: 'printer.local', port: 80 }, { address: '192.168.50.20 0.0.0.0/0', port: 80 }, { address: '192.168.50.0/24', port: 80 },
    { address: '192.168.50.20', port: 0 }, { address: '192.168.50.20', port: '80' }, { address: '192.168.50.20' }, null,
  ];
  for (const device of bad) await assert.rejects(box.setDevices('todo', [device]), (e) => e.status === 400, JSON.stringify(device));
  await assert.rejects(box.setDevices('todo', 'all'), (e) => e.status === 400);
  // written into app.json some other way: the app does not start
  const file = path.join(dir, 'todo', 'app.json');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file)), devices: [bad[0]] }));
  const before = ran.length;
  await assert.rejects(box.start('todo'), (e) => e.status === 400);
  assert.ok(!ran.slice(before).some((a) => a[0] === 'run'));
});

test('every app gets a port of its own from the pool, keeps it, and frees it when deleted', async () => {
  const { box, broken } = setup({ ports: [18500, 18501] });
  assert.equal((await make(box, 'one')).port, 18500);
  assert.equal((await make(box, 'two')).port, 18501);
  const next = { ...files, 'main.py': '# changed' };
  await box.test({ id: 'one', files: next });
  assert.equal((await box.update({ id: 'one', files: next })).port, 18500);
  await assert.rejects(make(box, 'three'), /ports for apps are taken/);
  await box.remove('two');
  assert.equal((await box.create({ id: 'three', files })).port, 18501);
  assert.equal(box.find({ port: 18501 }).id, 'three');
  assert.equal(box.find({ id: '../x' }), null);
  assert.equal(await box.address('one'), '10.0.0.2:8000');
  broken.missing = true;
  assert.equal(await box.address('one'), '10.0.0.2:8000', 'kept briefly');
  broken.missing = false;
  await box.stop('one');
  assert.equal(await box.address('one'), '');
});

test('the port range is checked, and Caddy is given every address', async () => {
  assert.deepEqual(appPorts({ HOMEBOT_APP_PORTS: '18500-18502' }), [18500, 18501, 18502]);
  assert.equal(appPorts({}).length, 40);
  for (const bad of ['18502-18500', 'x', '1-90000']) assert.throws(() => appPorts({ HOMEBOT_APP_PORTS: bad }), /range/);
  assert.equal(appSites('https://home.test:18443, https://192.0.2.10:18443', [18500, 18501]),
    'https://*.home.test:18443, https://home.test:18500, https://home.test:18501, https://192.0.2.10:18500, https://192.0.2.10:18501');
});

// ---- schedules, webhooks, background flows, and the app's way to Homebot

const flowFiles = { 'main.py': 'from prefect import flow\n\n@flow\ndef run(): pass\n' };

// a box with flows: `asked` is what reached the containers, `say` what their port for flows answers
function flowing(options = {}) {
  const asked = [], say = {}, notices = [], clock = { now: Date.UTC(2026, 0, 1, 12) };
  const fetcher = async (url, init = {}) => {
    asked.push({ url, ...init });
    const { pathname } = new URL(url);
    const [status, body] = say[pathname.split('/')[1]] || [200, { ok: true }];
    return new Response(JSON.stringify(body), { status });
  };
  const s = setup({ fetcher, askKey: 'k'.repeat(20), notices: { add: (n) => notices.push(n) }, now: () => clock.now, ...options });
  const manifest = (id = 'todo') => JSON.parse(fs.readFileSync(path.join(s.dir, id, 'app.json')));
  return { ...s, asked, say, notices, clock, manifest };
}
const started = (ran) => ran.findLast((a) => a[0] === 'run' && a.includes('--restart')).join(' ');

test('an app with a flow gets more memory, its schedules, and is waited for until its flows are ready', async () => {
  const { box, ran, asked, say, manifest, dir } = flowing();
  const schedules = { run: { cron: '0 9 * * *', timezone: 'Asia/Kolkata' } };
  await box.test({ id: 'todo', files: flowFiles, schedules });
  const testRun = ran.findLast((a) => a[0] === 'run').join(' ');
  assert.match(testRun, /HOMEBOT_TEST=1/);
  assert.doesNotMatch(testRun, /ask\.json/, 'a test reaches no one');
  await box.create({ id: 'todo', files: flowFiles, schedules });
  assert.deepEqual([manifest().flows, manifest().schedules], [true, schedules]);
  assert.match(started(ran), /--memory 1g/);
  assert.doesNotMatch(started(ran), /HOMEBOT_TEST/);
  assert.ok(asked.some((a) => a.url === 'http://10.0.0.2:8001/health'));
  await box.update({ id: 'todo', files: (await box.test({ id: 'todo', files: flowFiles }), flowFiles) });
  assert.deepEqual(manifest().schedules, schedules, 'kept when an update says nothing about them');

  say.health = [503, { state: 'starting' }];
  const next = { 'main.py': `${flowFiles['main.py']}# 2\n` };
  const failed = await box.test({ id: 'todo', files: next });
  assert.equal(failed.passed, false);

  // no flow, no port to wait for
  delete say.health;
  const plain = flowing();
  await make(plain.box);
  assert.equal(plain.manifest().flows, false);
  assert.match(started(plain.ran), /--memory 512m/);
  assert.ok(!plain.asked.some((a) => a.url.includes(':8001')));
  // a Node app's flows are in flows.py
  await make(plain.box, 'node-app', { 'server.js': 'x', 'flows.py': 'from prefect import flow' });
  assert.equal(plain.manifest('node-app').flows, true);
});

test('a test can run a flow, and a bad schedule or flow name is refused', async () => {
  const { box, say, asked } = flowing();
  say.run = [200, { run: 'r', state: 'COMPLETED', message: '' }];
  const good = await box.test({ id: 'todo', files: flowFiles, calls: [{ flow: 'run', parameters: { a: 1 } }] });
  assert.equal(good.passed, true, good.output);
  const call = asked.find((a) => a.url.includes('/run/'));
  assert.deepEqual([call.url, call.method, call.body], ['http://10.0.0.2:8001/run/run?wait=60', 'POST', '{"a":1}']);
  say.run = [200, { run: 'r', state: 'FAILED', message: 'it broke' }];
  const bad = await box.test({ id: 'todo', files: flowFiles, calls: [{ flow: 'run' }] });
  assert.equal(bad.passed, false);
  assert.match(bad.output, /FAILED flow run →[^\n]*it broke/);
  for (const extra of [{ calls: [{ flow: '../x' }] }, { schedules: { run: { cron: 'daily' } } }, { schedules: { run: { cron: '0 9 * * *', timezone: 'Mars/Base' } } },
    { schedules: { 'a b': { cron: '0 9 * * *' } } }, { schedules: [] }, { webhook: 'a/b' }]) {
    await assert.rejects(box.test({ id: 'todo', files: flowFiles, ...extra }), (e) => e.status === 400, JSON.stringify(extra));
  }
});

test('each app is given a key of its own, mounted as a file', async () => {
  const { box, ran, dir } = flowing();
  await make(box, 'todo', flowFiles);
  await make(box, 'other', flowFiles);
  const read = (id) => JSON.parse(fs.readFileSync(path.join(dir, id, 'ask.json')));
  assert.deepEqual(read('todo'), { url: 'http://172.30.0.1:7692', app: 'todo', key: notifyKey('k'.repeat(20), 'todo') });
  assert.notEqual(read('other').key, read('todo').key);
  assert.equal(fs.statSync(path.join(dir, 'todo', 'ask.json')).mode & 0o777, 0o600);
  const line = started(ran);
  assert.ok(line.includes(`${dir}/other/ask.json:/homebot/ask.json:ro`));
  assert.ok(!line.includes(read('other').key) && !line.includes('k'.repeat(20)), 'never on a command line');
  // a changed ASK_KEY reaches the apps when the service starts
  createAppBox({ dir, askKey: 'z'.repeat(20), ask: 'http://172.30.0.1:7692' });
  assert.equal(read('todo').key, notifyKey('z'.repeat(20), 'todo'));
});

test('a webhook reaches its app with the right token only, and answers as before', async () => {
  const { box, asked, say, manifest, clock } = flowing();
  await make(box, 'todo', flowFiles);
  await assert.rejects(box.hooked('todo', 'x'.repeat(43), ''), (e) => e.status === 404);
  await box.setHook('todo', true);
  const token = manifest().hook;
  assert.match(token, /^[A-Za-z0-9_-]{43}$/);
  for (const [id, t] of [['todo', 'x'.repeat(43)], ['nothing', token], ['../x', token]]) await assert.rejects(box.hooked(id, t, ''), (e) => e.status === 404);
  say.hook = [202, { run: 'r1', state: 'SCHEDULED' }];
  assert.deepEqual(await box.hooked('todo', token, '{"a":1}'), { run: 'r1' });
  assert.deepEqual([asked.at(-1).url, asked.at(-1).method, asked.at(-1).body], ['http://10.0.0.2:8001/hook', 'POST', '{"a":1}']);
  say.hook = [409, { error: 'This app is still running.' }];
  await assert.rejects(box.hooked('todo', token, ''), (e) => e.status === 409 && /still running/.test(e.message));
  say.hook = [503, { error: 'still starting' }];
  await assert.rejects(box.hooked('todo', token, ''), (e) => e.status === 409);
  await box.pause('todo', true);
  await assert.rejects(box.hooked('todo', token, ''), (e) => e.status === 409 && /turned off/.test(e.message));
  await box.pause('todo', false);
  say.hook = [202, { run: 'r2' }];
  clock.now += 60_000;
  for (let i = 0; i < 30; i++) await box.hooked('todo', token, '');
  await assert.rejects(box.hooked('todo', token, ''), (e) => e.status === 429);
  await box.setHook('todo', false);
  await assert.rejects(box.hooked('todo', token, ''), (e) => e.status === 404);
});

test('ask() needs the app’s switch, counts to a daily limit, and the count survives a restart', async () => {
  const { box, dir, clock } = flowing();
  await make(box, 'todo', flowFiles);
  assert.throws(() => box.useClaude('todo'), (e) => e.status === 403);
  assert.throws(() => box.useClaude('nothing'), (e) => e.status === 404);
  await box.setClaude('todo', true);
  for (let i = 0; i < 20; i++) box.useClaude('todo');
  assert.throws(() => box.useClaude('todo'), (e) => e.status === 429 && /20/.test(e.message));
  const again = createAppBox({ dir, now: () => clock.now });
  assert.throws(() => again.useClaude('todo'), (e) => e.status === 429);
  clock.now += 86_400_000;
  again.useClaude('todo');
  await box.setClaude('todo', true, 1);
  assert.throws(() => box.useClaude('todo'), (e) => e.status === 429);
  await assert.rejects(box.setClaude('todo', true, -1), (e) => e.status === 400);
});

test('notifications and failed runs: once each, and none from a muted app', async () => {
  const { box, say, notices, asked, clock } = flowing();
  await make(box, 'todo', flowFiles);
  assert.deepEqual(box.notify('todo', { title: 'hi' }), { sent: true });
  assert.equal(notices.pop().url, '/?app=todo');
  for (let i = 0; i < 9; i++) box.notify('todo', { title: 'hi' });
  assert.equal(box.notify('todo', { title: 'hi' }).sent, false, '10 an hour');
  assert.throws(() => box.notify('todo', { title: 'x', link: 'https://elsewhere' }), (e) => e.status === 400);

  const failed = [];
  say.failed = [200, [{ id: 'r1', flow: 'run', message: 'it broke' }]];
  await box.checkFailed((f) => failed.push(f));
  clock.now += 60_000;
  await box.checkFailed((f) => failed.push(f));
  assert.deepEqual(failed, [{ app: 'todo', flow: 'run', message: 'it broke' }]);
  assert.match(asked.at(-1).url, /^http:\/\/10\.0\.0\.2:8001\/failed\?since=\d+$/);
  await box.mute('todo', true);
  say.failed = [200, [{ id: 'r2', flow: 'run', message: 'again' }]];
  await box.checkFailed((f) => failed.push(f));
  assert.equal(failed.length, 1);
  assert.equal(box.notify('todo', { title: 'hi' }).sent, false);
});

test('a schedule can be set and taken away without a restart', async () => {
  const { box, manifest, ran } = flowing();
  await make(box, 'todo', flowFiles);
  const before = ran.length;
  await box.setSchedule('todo', 'run', { cron: '*/5 * * * *' });
  assert.deepEqual(manifest().schedules, { run: { cron: '*/5 * * * *', timezone: 'UTC' } });
  await box.setSchedule('todo', 'run', {});
  assert.deepEqual(manifest().schedules, {});
  await assert.rejects(box.setSchedule('todo', 'run', { cron: 'x' }), (e) => e.status === 400);
  assert.ok(!ran.slice(before).some((a) => a[0] === 'run'));
});

test('an app’s runs are kept beside it, out of its reach, with its secrets hidden and a limit on how much it sends', async () => {
  const clock = { now: 1_800_000_000_000 };
  const { box, dir, ran } = setup({ now: () => clock.now });
  await make(box);
  const kept = ran.findLast((a) => a[0] === 'run').join(' ');
  assert.ok(kept.includes('HOMEBOT_VERSION=1'));
  assert.ok(!kept.includes(path.join(dir, 'todo', 'runs')));
  box.setSecret('todo', 'token', 'hunter22');
  const report = (run, more) => ({ run, seq: clock.now * 1000, trigger: 'page', name: 'GET /x', version: 1, status: 'ok', started: clock.now, ...more });
  box.record('todo', report('a', { error: 'it was hunter22' }));
  assert.deepEqual(box.runs('todo').map((r) => [r.run, r.error]), [['a', 'it was •••']]);
  assert.equal(box.runOf('todo', 'a').steps.length, 0);
  assert.throws(() => box.runOf('todo', 'b'), (e) => e.status === 404);
  assert.throws(() => box.record('other', report('a')), (e) => e.status === 404);
  assert.throws(() => { for (let i = 0; i < 2000; i++) box.record('todo', report('a')); }, (e) => e.status === 429);
  clock.now += 61_000;
  box.record('todo', report('b'));
  assert.throws(() => { for (let i = 0; i < 200; i++) box.record('todo', report('c', { junk: 'x'.repeat(300_000) })); }, (e) => e.status === 429);
});

test('Run now reaches a flow, and a page-only app has none; its files are read without the packages', async () => {
  const { box, dir } = setup();
  await make(box);
  await assert.rejects(box.runFlow('todo'), /works from its page/);
  fs.mkdirSync(path.join(dir, 'todo', 'versions', '1', 'packages'));
  fs.writeFileSync(path.join(dir, 'todo', 'versions', '1', 'packages', 'big.py'), 'x');
  assert.deepEqual(Object.keys(box.files('todo')).sort(), Object.keys(files).sort());
  assert.equal(box.hasPage('todo'), true);
  await assert.rejects(box.test({ id: 'todo', files, settings: { a: 1 } }), /settings/);
  box.setSecret('todo', 'key', 'hunter22');
  assert.doesNotMatch(await box.logs('todo'), /hunter22/);
});

test('the graph is kept with its version, and code it cannot show fails the test', async () => {
  const { box, dir, broken } = setup();
  broken.graph = 'main.py line 3: "a" is a step, or calls one, but is not called by its name here.';
  const refused = await box.test({ id: 'todo', files });
  assert.equal(refused.passed, false); assert.match(refused.output, /canvas cannot show[\s\S]*main\.py line 3/);
  await assert.rejects(box.create({ id: 'todo', files }), /not passed/);
  broken.graph = '';
  await make(box);
  assert.ok(fs.existsSync(path.join(dir, 'todo', 'graphs', '1.json')));
  assert.equal(fs.existsSync(path.join(dir, 'todo', 'versions', '1', 'graph.json')), false);
  await box.setSchedule('todo', 'run', { cron: '0 9 * * *' });
  const [page, flow] = box.graph('todo').paths;
  assert.deepEqual(page.triggers, [{ type: 'page', method: 'GET', path: '/api/x' }]);
  assert.deepEqual(flow.triggers, [{ type: 'schedule', cron: '0 9 * * *', timezone: 'UTC' }, { type: 'job', from: ['GET /api/x'] }, { type: 'hand' }]);
});

test('a run the graph does not account for marks the canvas as maybe incomplete', async () => {
  const { box } = setup();
  await make(box);
  let n = 0;
  const report = (name, ...steps) => box.record('todo', { run: `r${++n}`, seq: n, trigger: 'page', version: 1, name, status: 'ok', started: Date.now(), steps: steps.map((s) => ({ name: s, status: 'ok' })) });
  report('GET /api/x', 'a', 'b');
  report('GET /api/x', 'b'); // a step skipped is a branch not taken
  report('GET /nowhere'); // a request that ran no step says nothing
  assert.equal(box.graph('todo').incomplete, undefined);
  report('GET /api/x', 'b', 'a');
  assert.match(box.graph('todo').incomplete, /a after b/);
});
