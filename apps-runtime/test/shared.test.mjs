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
  const stop = (signal) => new Promise((done) => { running.delete(child); child.on('exit', done); child.kill(signal); });
  return { call, configure, stop: () => stop(), kill: () => stop('SIGKILL'), data, config };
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

@app.get("/api/upstream")
def upstream():
    raise HTTPException(502, "failed for " + secret("token"))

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
app.get('/api/upstream', () => { throw new HttpError(502, 'failed for ' + secret('token')); });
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
    test('a refusal hides secrets, and a body over 10 MB is not taken', async () => {
      const s = await start(fixture(backend));
      s.configure('secrets.json', { token: 's3cr3t-value' });
      assert.deepEqual((await s.call('/api/upstream')).json, { error: 'failed for •••' });
      const big = await s.call('/api/keep', { method: 'POST', body: `{"a":"${'x'.repeat(10_000_001)}"}` }).catch((e) => ({ status: e.code }));
      assert.ok([413, 'EPIPE', 'ECONNRESET'].includes(big.status), String(big.status));
      await s.stop();
    });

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
      // a refusal keeps its status, and its words only when secrets can be hidden in them
      assert.deepEqual([refused.status, refused.json], [403, { error: 'The app failed, and its secrets file cannot be read.' }]);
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
  const flows = await listen((url) => (url === '/run/sync?trigger=page' ? [200, { run: 'r1' }] : [200, { run: 'r1', state: 'RUNNING' }]));

  const app = tmp(), config = tmp();
  writeFileSync(join(app, 'app.json'), JSON.stringify({ backend: 'server.js' }));
  writeFileSync(join(app, 'server.js'), `import { app, notify, ask, start, runState } from 'homebot';
app.get('/api/notify', async () => notify('hello', 'there', '/?app=made-up'));
app.get('/api/ask', async () => ask('2+2?', { model: 'haiku' }));
app.get('/api/start', async () => start('sync', { city: 'Pune' }));
app.get('/api/state', async () => runState('0b7e4c1a-1d2e-4f3a-9b8c-7d6e5f4a3b2c'));`);
  writeFileSync(join(config, 'control.json'), JSON.stringify({ key: 'flows-key' }));
  writeFileSync(join(config, 'ask.json'), JSON.stringify({ url: `http://127.0.0.1:${ask.address().port}`, app: 'made-up', key: 'app-key' }));
  process.env.HOMEBOT_CONTROL_PORT = String(flows.address().port);
  const s = await start(app, tmp(), config);
  delete process.env.HOMEBOT_CONTROL_PORT;

  assert.equal((await s.call('/api/notify')).status, 200);
  assert.match((await s.call('/api/ask')).json.error, /Homebot refused: Enough for today/);
  assert.equal((await s.call('/api/start')).json, 'r1');
  assert.equal((await s.call('/api/state')).json.state, 'RUNNING');
  assert.deepEqual(seen.filter(([, url]) => !url.startsWith('/record/')), [
    ['POST', '/notify/made-up', 'Bearer app-key', { title: 'hello', text: 'there', link: '/?app=made-up' }],
    ['POST', '/ask/made-up', 'Bearer app-key', { prompt: '2+2?', model: 'haiku' }],
    ['POST', '/run/sync?trigger=page', 'Bearer flows-key', { city: 'Pune' }],
    ['GET', '/runs/0b7e4c1a-1d2e-4f3a-9b8c-7d6e5f4a3b2c', 'Bearer flows-key', ''],
  ]);
  await s.stop();
});

// ---- the record of what ran (python/record.py, node/record.js) ----

const RECORDED = {
  'main.py': `
import logging
from concurrent.futures import ThreadPoolExecutor
import asyncio, time
from fastapi import HTTPException
from homebot import app, step, secret

@step
def double(n, *, times=2):
    print("doubling", n, "with", secret("token"))
    return {"result": n * times, "token": secret("token")}

@step
def fail(why):
    raise ValueError(why + " " + secret("token"))

@step
async def slow(label):
    print("start", label)
    await asyncio.sleep(0.2)
    print("end", label)
    return label

@step
def stuck():
    time.sleep(600)

@app.get("/api/double/{n}")
def get_double(n: int):
    print("outside a step")
    return double(n)

@app.get("/api/fail")
def get_fail():
    return fail(secret("token") + " broke")

@app.get("/api/broken")
def get_broken():
    raise KeyError(secret("token"))

@app.get("/api/slow/{label}")
async def get_slow(label: str):
    return await slow(label)

@app.get("/api/both")
async def get_both():
    return await asyncio.gather(slow("x"), slow("y"))

@app.get("/api/stuck")
def get_stuck():
    return stuck()

@app.get("/api/quiet")
def get_quiet():
    return 1

@app.get("/api/refused")
def get_refused():
    raise HTTPException(403, "no")
`,
  'server.js': `
import { app, step, secret, HttpError } from 'homebot';

const double = step('double', (n, { times }) => {
  console.log('doubling', n, 'with', secret('token'));
  return { result: n * times, token: secret('token') };
}, { settings: { times: 2 } });
const fail = step('fail', (why) => { throw new Error(why + ' ' + secret('token')); });
const slow = step('slow', async (label) => {
  console.log('start', label);
  await new Promise((r) => setTimeout(r, 200));
  console.log('end', label);
  return label;
});
const stuck = step('stuck', () => new Promise(() => {}));

app.get('/api/double/{n}', ({ params }) => { console.log('outside a step'); return double(Number(params.n)); });
app.get('/api/fail', () => fail(secret('token') + ' broke'));
app.get('/api/broken', () => { throw new Error(secret('token')); });
app.get('/api/slow/{label}', ({ params }) => slow(params.label));
app.get('/api/both', () => Promise.all([slow('x'), slow('y')]));
app.get('/api/stuck', () => stuck());
app.get('/api/quiet', () => 1);
app.get('/api/refused', () => { throw new HttpError(403, 'no'); });
`,
};

// a stand-in Homebot: keeps the newest report of each run, as app-runs.js does
function standIn(port = 0) {
  const runs = new Map(), sent = [], keys = new Set();
  let mode = 'ok';
  const server = createServer((req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      if (mode === 'hang') return;
      if (mode === 'down') return res.writeHead(503).end('{}');
      const report = JSON.parse(raw);
      keys.add(`${req.url} ${req.headers.authorization}`);
      sent.push(report);
      if (!(runs.get(report.run)?.seq >= report.seq)) runs.set(report.run, report);
      res.writeHead(200).end('{}');
    });
  });
  return new Promise((done) => server.listen(port, '127.0.0.1', () => {
    after(() => server.close());
    done({
      runs, sent, keys,
      url: `http://127.0.0.1:${server.address().port}`,
      set: (value) => { mode = value; },
      async until(count, check = () => true) {
        for (let i = 0; i < 400; i++) {
          const found = [...runs.values()].filter((r) => r.status !== 'running' && check(r));
          if (found.length >= count) return found.sort((a, b) => a.started - b.started);
          await new Promise((r) => setTimeout(r, 50));
        }
        throw new Error(`not reported: ${JSON.stringify([...runs.values()])}`);
      },
    });
  }));
}

for (const backend of Object.keys(RECORDED)) {
  describe(`record of runs: ${backend}`, () => {
    const set = async () => {
      const home = await standIn();
      const app = tmp(), config = tmp(), data = tmp();
      writeFileSync(join(app, backend), RECORDED[backend]);
      writeFileSync(join(app, 'app.json'), JSON.stringify({ id: 'made-up', backend }));
      writeFileSync(join(config, 'ask.json'), JSON.stringify({ url: home.url, app: 'made-up', key: 'app-key' }));
      writeFileSync(join(config, 'secrets.json'), JSON.stringify({ token: 's3cr3t-value' }));
      process.env.HOMEBOT_VERSION = '7';
      return { home, app, config, data, s: await start(app, data, config) };
    };
    const outbox = (data) => { try { return readdirSync(join(data, '.homebot', 'outbox')); } catch { return []; } };

    test('a click that runs a step: trigger, step, input, output, printed lines and version, without secrets', async () => {
      const { home, s, data } = await set();
      assert.equal((await s.call('/api/quiet')).status, 200);
      assert.equal((await s.call('/api/refused')).status, 403);
      assert.equal((await s.call('/api/double/4')).json.result, 8);
      const [run] = await home.until(1);
      assert.equal(home.runs.size, 1, 'a request that ran nothing is not a run');
      assert.deepEqual([...home.keys], ['/record/made-up Bearer app-key']);
      assert.deepEqual([run.trigger, run.name, run.version, run.status], ['page', 'GET /api/double/{n}', 7, 'ok']);
      assert.ok(run.ended >= run.started);
      const [step] = run.steps;
      assert.deepEqual([step.name, step.status, step.input, step.output], ['double', 'ok', backend === 'main.py' ? { n: 4 } : 4, { result: 8, token: '•••' }]);
      assert.equal(step.log, 'doubling 4 with •••\n');
      assert.doesNotMatch(JSON.stringify(home.sent), /s3cr3t/);
      for (let i = 0; outbox(data).length && i < 100; i++) await new Promise((r) => setTimeout(r, 20));
      assert.deepEqual(outbox(data), []);
      await s.stop();
    });

    test('a broken ask file costs the record, not the click', async () => {
      const { s, config } = await set();
      writeFileSync(join(config, 'ask.json'), '{');
      assert.equal((await s.call('/api/double/4')).status, 200);
      await s.stop();
    });

    test('failures, and calls at the same time each get their own record', async () => {
      const { home, s } = await set();
      await s.call('/api/fail');
      await s.call('/api/broken');
      const [fail, broken] = await home.until(2);
      assert.deepEqual([fail.status, fail.steps[0].status], ['failed', 'failed']);
      assert.match(fail.steps[0].error, /^\w*Error: ••• broke •••$/);
      assert.match(fail.error, /broke/);
      assert.deepEqual([broken.status, broken.steps], ['failed', []]);
      assert.match(broken.error, /•••/);
      assert.doesNotMatch(JSON.stringify(home.sent), /s3cr3t/);
      home.runs.clear();
      await Promise.all(['a', 'b', 'c'].map((l) => s.call(`/api/slow/${l}`)).concat(s.call('/api/both')));
      const runs = await home.until(4);
      assert.deepEqual(runs.map((r) => r.steps.map((x) => x.log).sort().join('')).sort(),
        ['start a\nend a\n', 'start b\nend b\n', 'start c\nend c\n', 'start x\nend x\nstart y\nend y\n']);
      await s.stop();
    });

    test('the answer does not wait for Homebot, and nothing is lost or doubled while it is away', async () => {
      const { home, s, data } = await set();
      home.set('hang');
      const began = Date.now();
      assert.equal((await s.call('/api/double/1')).status, 200);
      assert.ok(Date.now() - began < 1000, 'the click waited');
      home.set('down'); // restarting in the middle of a run
      const during = s.call('/api/slow/during');
      assert.equal((await during).status, 200);
      assert.equal((await s.call('/api/double/2')).status, 200);
      assert.ok(outbox(data).length >= 2);
      home.set('ok');
      await home.until(3);
      assert.equal(home.runs.size, 3);
      await s.stop();
    });

    test('a crash in the middle of a run leaves it to be sent at the next start, still unfinished', async () => {
      const { home, app, config, data, s } = await set();
      home.set('down');
      s.call('/api/stuck').catch(() => {});
      for (let i = 0; !outbox(data).length && i < 100; i++) await new Promise((r) => setTimeout(r, 20));
      await s.kill();
      home.set('ok');
      const again = await start(app, data, config);
      for (let i = 0; !home.runs.size && i < 200; i++) await new Promise((r) => setTimeout(r, 50));
      const [run] = home.runs.values();
      assert.deepEqual([run.status, run.steps[0].name, run.steps[0].status], ['running', 'stuck', 'running']);
      await again.stop();
    });

    test('a report a flow process left in the outbox is sent too', async () => {
      const { home, s, data } = await set();
      mkdirSync(join(data, '.homebot', 'outbox'), { recursive: true });
      writeFileSync(join(data, '.homebot', 'outbox', 'flowrun.5.json'), JSON.stringify({ run: 'flowrun', seq: 5, status: 'ok', started: 1 }));
      assert.deepEqual((await home.until(1)).map((r) => r.run), ['flowrun']);
      await s.stop();
    });

    test('long values and many steps are cut', async () => {
      const { home, s } = await set();
      await s.call(`/api/slow/${'y'.repeat(9000)}`);
      const [run] = await home.until(1);
      assert.ok(JSON.stringify(run).length < 20_000);
      assert.match(run.steps[0].output, /… \(cut\)$/);
      await s.stop();
    });
  });
}

test('node records hide secrets before they cut, read them once a value, and take only an id for a run', async () => {
  const config = tmp();
  writeFileSync(join(config, 'secrets.json'), JSON.stringify({ token: 's3cr3t-value' }));
  writeFileSync(join(config, 'ask.json'), JSON.stringify({ url: 'http://127.0.0.1:9', app: 'a', key: 'k' }));
  Object.assign(process.env, { HOMEBOT_CONFIG: config, HOMEBOT_DATA: tmp() });
  const record = await import('../node/record.js');
  const { runState } = await import('../node/homebot.js');
  const run = new record.Run('hand', 'x');
  run.open();
  record.context.run({ run }, () => record.stepping('s', [[[Array(50).fill('s3cr3t-value')]]], () => {
    console.log('s3cr3t-value'.repeat(600) + '.'.repeat(3000) + 's3cr3t-value');
    return 1;
  }));
  run.fail('s3cr3t-value'.repeat(2000));
  assert.ok(!JSON.stringify(run.record).includes('s3c'));
  await assert.rejects(runState('../failed'), /no run with that id/);
});

test('a node step that starts after its request ended leaves a run that is closed, not one saved for ever', async () => {
  const config = tmp();
  writeFileSync(join(config, 'ask.json'), JSON.stringify({ url: 'http://127.0.0.1:9', app: 'a', key: 'k' }));
  Object.assign(process.env, { HOMEBOT_CONFIG: config, HOMEBOT_DATA: tmp() });
  const { Run } = await import(`../node/record.js?late`);
  const run = new Run('page', 'GET /x');
  run.end();
  run.addStep('late', {});
  assert.equal(run.record.status, 'ok');
  assert.ok(run.record.ended);
});
