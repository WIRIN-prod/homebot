// The same checks against a Python and a Node.js backend. Runs inside the app image (test.sh).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const made = [];
const running = new Set();
after(() => {
  for (const child of running) child.kill('SIGKILL');
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'app-')); made.push(d); return d; };
const freePort = () => new Promise((done) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); });
});

// Starts an app the way the image does (runner.py picks the backend) and answers calls to it.
async function start(app, data = tmp(), config = tmp()) {
  const port = await freePort();
  const appJson = JSON.parse(readFileSync(join(app, 'app.json')));
  const configure = (name, value) => writeFileSync(join(config, name), typeof value === 'string' ? value : JSON.stringify(value));
  configure('app.json', appJson);
  const child = spawn('python', ['/opt/homebot/runner.py'], {
    env: { ...process.env, HOMEBOT_APP: app, HOMEBOT_DATA: data, HOMEBOT_CONFIG: config, HOMEBOT_PORT: String(port) },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  running.add(child);
  let log = '';
  child.stderr.on('data', (d) => { log += d; });

  // not fetch: it would tidy up "%2e%2e" before sending it
  const call = (path, { method = 'GET', body, type = 'application/json' } = {}) => new Promise((done, fail) => {
    // a connection per call: uvicorn closes one after a 500
    const req = request({ agent: false, host: '127.0.0.1', port, path, method, headers: body === undefined ? {} : { 'content-type': type } }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d));
      res.on('end', () => {
        const text = Buffer.concat(parts).toString();
        let json;
        try { json = JSON.parse(text); } catch {}
        done({ status: res.statusCode, type: res.headers['content-type'], text, json });
      });
    });
    req.on('error', fail);
    req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });

  for (let i = 0; ; i++) {
    try { await call('/_homebot/health'); break; } catch (e) {
      if (i > 200 || child.exitCode !== null) throw new Error(`the app did not start: ${log || e.message}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  const stop = () => new Promise((done) => { running.delete(child); child.on('exit', done); child.kill(); });
  return { call, configure, stop, data, config };
}

test('the two to-do samples have the same page', () => {
  const [a, b] = ['todo', 'todo-node'].map((n) => join(root, 'examples', n, 'ui'));
  assert.deepEqual(readdirSync(b), readdirSync(a));
  for (const f of readdirSync(a)) assert.equal(readFileSync(join(b, f), 'utf8'), readFileSync(join(a, f), 'utf8'), f);
});

for (const sample of ['todo', 'todo-node']) {
  describe(`to-do sample: ${sample}`, () => {
    test('page, items, settings, errors, and data that outlives a restart', async () => {
      const app = join(root, 'examples', sample);
      let s = await start(app);
      assert.match((await s.call('/')).text, /<title>To-do<\/title>/);
      assert.match((await s.call('/app.js')).type, /javascript/);
      assert.deepEqual((await s.call('/api/items')).json, []);
      const added = await s.call('/api/items', { method: 'POST', body: { text: '  water the plants ' } });
      assert.deepEqual(added.json, [{ id: 1, text: 'water the plants', done: 0 }]);
      const empty = await s.call('/api/items', { method: 'POST', body: { text: ' ' } });
      assert.equal(empty.status, 500);
      assert.match(empty.json.error, /^\w*Error: Write what needs doing\.$/);
      assert.equal((await s.call('/api/items/1/toggle', { method: 'POST', body: {} })).json[0].done, 1);
      assert.equal((await s.call('/api/items/one/toggle', { method: 'POST', body: {} })).status, 422);

      s.configure('app.json', { settings: { list_items: { hide_done: true }, add_item: { max_length: 3 } } });
      assert.deepEqual((await s.call('/api/items', { method: 'POST', body: { text: 'water' } })).json, [{ id: 2, text: 'wat', done: 0 }]);
      await s.stop();

      s = await start(app, s.data);
      assert.equal((await s.call('/api/items')).json.length, 2);
      await s.stop();
    });
  });
}

// Two backends doing the same things, for what the sample does not use.
const BACKENDS = {
  'main.py': `
from fastapi import HTTPException
from homebot import app, step, secret, data_dir

@step
def greet(name, *, word="hello", loud=False):
    text = f"{word} {name}"
    return text.upper() if loud else text

@step
async def later(*, n=1):
    return n

@app.get("/api/greet/{name}")
def get_greet(name: str):
    return {"text": greet(name), "explicit": greet(name, word="yo")}

@app.get("/api/later")
async def get_later():
    return {"n": await later()}

@app.get("/api/secret")
def get_secret():
    return {"value": secret("token")}

@app.get("/api/boom")
def boom():
    raise ValueError("it broke with " + secret("token"))

@app.get("/api/refused")
def refused():
    raise HTTPException(403, "Not for you")

@app.get("/api/nothing")
def nothing():
    return None

@app.post("/api/keep")
def keep(item: dict):
    (data_dir / "kept.json").write_text(__import__("json").dumps(item, separators=(",", ":")))
    return item
`,
  'server.js': `
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, step, secret, dataDir, HttpError } from 'homebot';

const greet = step('greet', (name, { word, loud }) => {
  const text = word + ' ' + name;
  return loud ? text.toUpperCase() : text;
}, { settings: { word: 'hello', loud: false } });
const later = step('later', async (_, { n }) => n, { settings: { n: 1 } });

app.get('/api/greet/{name}', ({ params }) => ({ text: greet(params.name), explicit: greet(params.name, { word: 'yo' }) }));
app.get('/api/later', async () => ({ n: await later() }));
app.get('/api/secret', () => ({ value: secret('token') }));
app.get('/api/boom', () => { throw new Error('it broke with ' + secret('token')); });
app.get('/api/refused', () => { throw new HttpError(403, 'Not for you'); });
app.get('/api/nothing', () => {});
app.post('/api/keep', ({ body }) => {
  writeFileSync(join(dataDir, 'kept.json'), JSON.stringify(body));
  setTimeout(() => { throw new Error('a background job failed'); });
  Promise.reject(new Error('and another'));
  return body;
});
`,
};

function fixture(backend) {
  const app = tmp();
  writeFileSync(join(app, backend), BACKENDS[backend]);
  writeFileSync(join(app, 'app.json'), JSON.stringify({ id: 'probe', backend }));
  mkdirSync(join(app, 'ui', 'sub'), { recursive: true });
  writeFileSync(join(app, 'ui', 'index.html'), '<h1>page</h1>');
  writeFileSync(join(app, 'ui', 'sub', 'index.html'), '<h1>sub</h1>');
  return app;
}

for (const backend of Object.keys(BACKENDS)) {
  describe(backend, () => {
    test('health, steps and saved settings', async () => {
      const s = await start(fixture(backend));
      assert.deepEqual((await s.call('/_homebot/health')).json, { ok: true });
      assert.deepEqual((await s.call('/api/greet/Sam%20B')).json, { text: 'hello Sam B', explicit: 'yo Sam B' });
      s.configure('app.json', { settings: { greet: { word: 'namaste', loud: true, gone: 1 }, later: { n: 5 } } });
      assert.deepEqual((await s.call('/api/greet/Sam')).json, { text: 'NAMASTE SAM', explicit: 'YO SAM' });
      assert.deepEqual((await s.call('/api/later')).json, { n: 5 });
      assert.equal((await s.call('/api/nothing')).text, 'null');
      await s.stop();
    });

    test('secrets, and error answers that hide them', async () => {
      const s = await start(fixture(backend));
      for (const secrets of [{}, { token: '' }]) {
        s.configure('secrets.json', secrets);
        const r = await s.call('/api/secret');
        assert.equal(r.status, 500);
        assert.match(r.json.error, /Secret "token" is not set/);
      }
      s.configure('secrets.json', { token: 's3cr3t-value' });
      assert.deepEqual((await s.call('/api/secret')).json, { value: 's3cr3t-value' });
      const boom = await s.call('/api/boom');
      assert.equal(boom.status, 500);
      assert.match(boom.json.error, /^\w*Error: it broke with •••$/);
      s.configure('secrets.json', '{ broken');
      assert.deepEqual((await s.call('/api/boom')).json, { error: 'The app failed, and its secrets file cannot be read.' });

      const refused = await s.call('/api/refused');
      assert.deepEqual([refused.status, refused.json], [403, { error: 'Not for you' }]);
      const bad = await s.call('/api/keep', { method: 'POST', body: 'not json' });
      assert.equal(bad.status, 422);
      assert.equal(typeof bad.json.error, 'string');
      await s.stop();
    });

    test('a failure in the background does not stop the app', async () => {
      const s = await start(fixture(backend));
      assert.deepEqual((await s.call('/api/keep', { method: 'POST', body: { a: 1 } })).json, { a: 1 });
      await new Promise((r) => setTimeout(r, 100));
      assert.equal((await s.call('/_homebot/health')).status, 200);
      assert.equal(readFileSync(join(s.data, 'kept.json'), 'utf8'), '{"a":1}');
      await s.stop();
    });

    test('ui/ and nothing outside it', async () => {
      const app = fixture(backend);
      const outside = join(tmp(), 'outside.txt');
      writeFileSync(outside, 'not yours');
      symlinkSync(outside, join(app, 'ui', 'link.txt'));
      symlinkSync(join(outside, '..'), join(app, 'ui', 'up'));
      const s = await start(app);
      assert.equal((await s.call('/')).text, '<h1>page</h1>');
      assert.match((await s.call('/')).type, /^text\/html/);
      assert.equal((await s.call('/sub/')).text, '<h1>sub</h1>');
      assert.equal((await s.call('/sub')).status, 307);
      for (const path of ['/link.txt', '/up/outside.txt', `/%2e%2e/${backend}`, `/..%2f${backend}`, `/${backend}`, '/missing', '/%00', '/api/keep']) {
        const r = await s.call(path);
        assert.equal(r.status, 404, path);
        assert.equal(typeof r.json.error, 'string', path);
      }
      assert.equal((await s.call('/nowhere', { method: 'POST', body: {} })).status, 405);
      await s.stop();
    });

    test('no ui/, or ui/ that is a link', async () => {
      const app = fixture(backend);
      rmSync(join(app, 'ui'), { recursive: true });
      let s = await start(app);
      assert.equal((await s.call('/')).status, 404);
      assert.equal((await s.call('/api/keep')).status, 405);
      await s.stop();
      const elsewhere = tmp();
      writeFileSync(join(elsewhere, 'outside.txt'), 'not yours');
      symlinkSync(elsewhere, join(app, 'ui'));
      s = await start(app);
      assert.equal((await s.call('/outside.txt')).status, 404);
      await s.stop();
    });
  });
}

// Python's side of these is in python/test_flows.py
test('a Node app reaches Homebot with its own key, and its flows beside the page', async () => {
  const seen = [];
  const listen = (answer) => new Promise((done) => {
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (d) => { raw += d; });
      req.on('end', () => {
        seen.push([req.method, req.url, req.headers.authorization, raw && JSON.parse(raw)]);
        const [status, body] = answer(req.url);
        res.writeHead(status).end(JSON.stringify(body));
      });
    }).listen(0, '127.0.0.1', () => done(server));
    after(() => server.close());
  });
  const ask = await listen((url) => (url === '/ask/made-up' ? [429, { error: 'Enough for today.' }] : [200, { sent: true }]));
  const flows = await listen((url) => (url === '/run/sync' ? [200, { run: 'r1' }] : [200, { run: 'r1', state: 'RUNNING' }]));

  const app = tmp(), config = tmp();
  writeFileSync(join(app, 'app.json'), JSON.stringify({ backend: 'server.js' }));
  writeFileSync(join(app, 'server.js'), `import { app, notify, ask, start, runState } from 'homebot';
app.get('/api/notify', async () => notify('hello', 'there', '/?app=made-up'));
app.get('/api/ask', async () => ask('2+2?', { model: 'haiku' }));
app.get('/api/start', async () => start('sync', { city: 'Pune' }));
app.get('/api/state', async () => runState('r1'));`);
  writeFileSync(join(config, 'ask.json'), JSON.stringify({ url: `http://127.0.0.1:${ask.address().port}`, app: 'made-up', key: 'app-key' }));
  process.env.HOMEBOT_CONTROL_PORT = String(flows.address().port);
  const s = await start(app, tmp(), config);
  delete process.env.HOMEBOT_CONTROL_PORT;

  assert.equal((await s.call('/api/notify')).status, 200);
  assert.match((await s.call('/api/ask')).json.error, /Homebot refused: Enough for today/);
  assert.equal((await s.call('/api/start')).json, 'r1');
  assert.equal((await s.call('/api/state')).json.state, 'RUNNING');
  assert.deepEqual(seen, [
    ['POST', '/notify/made-up', 'Bearer app-key', { title: 'hello', text: 'there', link: '/?app=made-up' }],
    ['POST', '/ask/made-up', 'Bearer app-key', { prompt: '2+2?', model: 'haiku' }],
    ['POST', '/run/sync', undefined, { city: 'Pune' }],
    ['GET', '/runs/r1', undefined, ''],
  ]);
  await s.stop();
});
