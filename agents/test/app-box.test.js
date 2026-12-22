import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appPorts, createAppBox } from '../app-box.js';
import { appSites } from '../../scripts/app-sites.mjs';

const files = { 'main.py': 'from homebot import app\n', 'requirements.txt': 'httpx\n', 'ui/index.html': '<p>hi</p>' };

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
