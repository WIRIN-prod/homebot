import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppBox } from '../app-box.js';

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
  const box = createAppBox({ dir, prefix: 't', exec, fetcher, wait: 0, poll: 1, ...options });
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
  assert.ok(!kept.includes(' -e '));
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
