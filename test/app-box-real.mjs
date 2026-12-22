// The app platform against real Docker: create, update, restart, delete and the limits. Run it with: test/stage.sh apps
// It touches only containers, networks and folders under its own prefix.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAppBox } from '../agents/app-box.js';

assert.match(process.env.HOMEBOT_APP_PREFIX || '', /stage/, 'run me with test/stage.sh apps, never against live apps');
const box = createAppBox({ memory: '256m', pids: 128, cpus: '0.5' });
const dir = process.env.HOMEBOT_WEBAPPS;

const read = (sample) => {
  const root = new URL(`../apps-runtime/examples/${sample}`, import.meta.url).pathname;
  return Object.fromEntries(fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name !== 'app.json')
    .map((f) => [path.relative(root, path.join(f.parentPath, f.name)), fs.readFileSync(path.join(f.parentPath, f.name), 'utf8')]));
};
const ask = async (id, p, body) => {
  const r = await fetch((await box.get(id)).address + p, { signal: AbortSignal.timeout(20_000), ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  return r.text();
};
const keep = async (action, id, files, calls) => {
  const tested = await box.test({ id, files, calls });
  assert.ok(tested.passed, tested.output);
  return box[action]({ id, files });
};

const calls = [{ path: '/' }, { method: 'POST', path: '/api/items', body: { text: 'try it' }, contains: 'try it' }];
try {
  for (const sample of ['todo', 'todo-node']) {
    await keep('create', sample, read(sample), calls);
    await ask(sample, '/api/items', { text: 'water the plants' });
    assert.doesNotMatch(await ask(sample, '/api/items'), /try it/, 'the test ran on data of its own');
    const next = read(sample); next['ui/index.html'] = next['ui/index.html'].replace('<title>To-do', '<title>To-do 2');
    await keep('update', sample, next, calls);
    assert.match(await ask(sample, '/'), /To-do 2/);
    assert.match(await ask(sample, '/api/items'), /water the plants/, 'data is kept through an update');
    await box.start(sample);
    assert.match(await ask(sample, '/api/items'), /water the plants/, 'data is kept through a restart');
    console.log(`${sample}: create, update, restart OK`);
  }

  // packages are installed into the version folder
  await keep('create', 'with-python-package', { 'requirements.txt': 'six\n', 'main.py': 'import six\nfrom homebot import app\n@app.get("/api/v")\ndef v():\n    return six.__version__\n' }, [{ path: '/api/v' }]);
  await keep('create', 'with-node-package', { 'package.json': '{"dependencies":{"ms":"2"}}', 'server.js': "import ms from 'ms';\nimport { app } from 'homebot';\napp.get('/api/v', () => ms('1s'));\n" }, [{ path: '/api/v', contains: '1000' }]);
  console.log('packages: OK');

  // an app that uses up everything is held to its limits, and another still answers
  const hungry = `import os, time
from homebot import app

@app.get("/api/memory")
def memory():
    kept = []
    while True:
        kept.append(bytearray(10_000_000))

@app.get("/api/processes")
def processes():
    started = 0
    try:
        while True:
            if os.fork() == 0:
                time.sleep(20)
                os._exit(0)
            started += 1
    except OSError:
        return started

@app.get("/api/cpu")
def cpu():
    end = time.time() + 15
    while time.time() < end:
        pass
    return 1
`;
  await keep('create', 'hungry', { 'main.py': hungry }, []);
  const started = Number(await ask('hungry', '/api/processes'));
  assert.ok(started > 0 && started < 128, `processes: ${started}`);
  assert.match(await ask('todo', '/api/items'), /water the plants/);
  await box.start('hungry');
  const busy = ask('hungry', '/api/cpu');
  assert.match(await ask('todo', '/api/items'), /water the plants/);
  await busy;
  await ask('hungry', '/api/memory').then((t) => assert.fail(`it answered: ${t.slice(0, 200)}`), () => {});
  assert.match(await ask('todo', '/api/items'), /water the plants/);
  console.log(`limits: processes stopped at ${started}, memory and CPU held, the other app answered`);

  await box.remove('todo');
  assert.ok(!fs.existsSync(path.join(dir, 'todo')));
  assert.ok(fs.readdirSync(path.join(dir, '.trash')).some((n) => n.startsWith('todo-')));
  console.log('delete: OK');
} finally {
  for (const { id } of box.list()) await box.remove(id);
}
