// The app platform against real Docker: create, update, restart, delete, the limits, the fence, and flows. Run it with: test/stage.sh apps
// It touches only containers, networks and folders under its own prefix. Its stand-ins for home devices and Homebot
// are small servers that listen on this machine's own addresses for as long as it runs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createAppBox } from '../agents/app-box.js';
import { createAskServer } from '../agents/ask.js';
import { testManager } from './manager.mjs';

assert.match(process.env.HOMEBOT_APP_PREFIX || '', /stage/, 'run me with test/stage.sh apps, never against live apps');
const prefix = process.env.HOMEBOT_APP_PREFIX;

const servers = [];
const standIn = (address) => new Promise((resolve, reject) => {
  const server = http.createServer((req, res) => res.end('stand-in')).once('error', reject);
  server.listen(0, address, () => { servers.push(server); resolve({ address, port: server.address().port }); });
});
const addressOf = (name) => Object.entries(os.networkInterfaces()).find(([n]) => name.test(n))?.[1].find((a) => a.family === 'IPv4')?.address;
const home = addressOf(/^(en|eth|wl)/), tailnet = addressOf(/^tailscale/), bridge = addressOf(/^(docker|br-)/);
assert.ok(home && bridge, 'the fence test needs a home network address and a Docker bridge');
// the real ask endpoint, on a Docker gateway as the live one is; only Claude is a stand-in
const askKey = 'stage-ask-key-0123456789', notices = [];
let box;
const askServer = createAskServer({ key: askKey, run: async () => 'four', apps: { keyId: (id) => box.keyId(id), notify: (id, m) => box.notify(id, m), useClaude: (id) => box.useClaude(id), record: (id, r) => box.record(id, r) } });
await new Promise((ok) => askServer.listen(0, bridge, ok));
servers.push(askServer);
const asked = { address: bridge, port: askServer.address().port };
await testManager({ memory: '256m', pids: 128, cpus: '0.5', ask: `http://${asked.address}:${asked.port}` });
box = createAppBox({ ask: `http://${asked.address}:${asked.port}`, askKey, notices: { add: (n) => notices.push(n) } });
const dir = process.env.HOMEBOT_WEBAPPS;

const read = (sample) => {
  const root = new URL(`../apps-runtime/examples/${sample}`, import.meta.url).pathname;
  return Object.fromEntries(fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && f.name !== 'app.json')
    .map((f) => [path.relative(root, path.join(f.parentPath, f.name)), fs.readFileSync(path.join(f.parentPath, f.name), 'utf8')]));
};
const ask = async (id, p, body) => {
  // a new connection each time: uvicorn closes one after a 500, and fetch would try it again
  const r = await fetch((await box.get(id)).address + p, { signal: AbortSignal.timeout(20_000), headers: { connection: 'close', ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
  return r.text();
};
const keep = async (action, id, files, calls) => {
  const tested = await box.test({ id, files, calls });
  assert.ok(tested.passed, tested.output);
  return box[action]({ id, files });
};

// an app of the format Homebot's apps have had so far, with made-up contents, plus a page route and a flow that fails
const oldFormat = `import time
from prefect import flow, task
from prefect.blocks.system import Secret
from homebot import app, step, notify, result, ask

@task
def shout(text):
    return text.upper()

@flow(name="made-up", log_prints=True, timeout_seconds=900)
def run(city: str = "Delhi", payload: dict = {}):
    token = Secret.load("made-up-token").get()
    notify(f"{shout(city)} {len(token)}", payload.get("text", ""))
    return result({"city": city})

@flow
def slow():
    time.sleep(10)

@flow
def broken():
    raise ValueError("it broke")

@step
def double(n):
    return n * 2

@app.get("/api/double")
def get_double(n: int):
    return double(n)

@app.get("/api/ask")
def get_ask():
    return ask("2+2?")
`;

const until = async (check, what, seconds = 90) => {
  for (const end = Date.now() + seconds * 1000; ; await new Promise((ok) => setTimeout(ok, 1000))) {
    const value = await check();
    if (value) return value;
    assert.ok(Date.now() < end, `timed out: ${what}`);
  }
};
const titled = (title) => notices.filter((n) => n.title.includes(title));

async function flows() {
  const files = { 'main.py': oldFormat }, id = 'made-up';
  await keep('create', id, files, []);
  box.setSecret(id, 'made-up-token', 'not-a-real-token');
  await new Promise((ok) => setTimeout(ok, 3000)); // the app reads a new secret within a second or two
  const inside = (p, body) => box.get(id).then((m) => fetch(m.address.replace(':8000', ':8001') + p, { method: 'POST', headers: { authorization: `Bearer ${JSON.parse(fs.readFileSync(path.join(dir, id, 'control.json'))).key}` }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(70_000) })).then((r) => r.json());

  await box.setHook(id, true);
  const hook = box.list().find((m) => m.id === id).hook;
  await box.hooked(id, hook, '{"text":"from the webhook"}');
  const got = await until(() => titled('DELHI 16')[0], 'the webhook run');
  assert.equal(got.text, 'from the webhook');

  // Homebot has a record of it, and of a click, with the secret hidden
  const recorded = (find) => until(() => box.runs(id).find((r) => r.status !== 'running' && find(r)), 'its record').then((r) => box.runOf(id, r.run));
  const flowRun = await recorded((r) => r.trigger === 'webhook');
  assert.deepEqual([flowRun.name, flowRun.status, flowRun.version, flowRun.steps.map((s) => s.name)], ['run', 'ok', 1, ['shout']]);
  assert.equal(await ask(id, '/api/double?n=4'), '8');
  const click = await recorded((r) => r.trigger === 'page');
  assert.deepEqual([click.name, click.steps[0].input, click.steps[0].output], ['GET /api/double', { n: 4 }, 8]);
  assert.doesNotMatch(JSON.stringify([flowRun, click]), /not-a-real-token/);

  // a click is answered while a flow runs, with the flows' server and runner beside the page
  const running = inside('/run/slow?wait=60');
  await new Promise((ok) => setTimeout(ok, 4000));
  const at = Date.now();
  assert.equal(await ask(id, '/api/double?n=4'), '8');
  assert.ok(Date.now() - at < 1000, `a click took ${Date.now() - at} ms`);
  assert.equal((await running).state, 'COMPLETED');

  notices.length = 0;
  await box.setSchedule(id, 'run', { cron: '* * * * *', timezone: 'Asia/Kolkata' });
  assert.deepEqual(box.find({ id }).flowNames, ['broken', 'run', 'slow']);
  await until(async () => (await box.upcoming(id)).some((r) => r.flow === 'run'), 'the coming run', 30);
  assert.equal(typeof (await box.runFlow(id, 'slow')).run, 'string');
  await until(() => titled('DELHI 16').length, 'the scheduled run', 100);
  await box.setSchedule(id, 'run', {});
  await new Promise((ok) => setTimeout(ok, 5000));
  assert.equal(titled('DELHI 16').length, 1, 'once');

  assert.match(await ask(id, '/api/ask'), /Claude is off/);
  await box.setClaude(id, true, 1);
  assert.equal(await ask(id, '/api/ask'), '"four"');
  assert.match(await ask(id, '/api/ask'), /1 times a day/);

  const failures = [];
  assert.equal((await inside('/run/broken?wait=60')).state, 'FAILED');
  await box.checkFailed((f) => failures.push(f));
  await box.checkFailed((f) => failures.push(f));
  assert.deepEqual(failures.map((f) => [f.app, f.flow]), [[id, 'broken']]);
  await box.mute(id, true);
  assert.equal((await inside('/run/broken?wait=60')).state, 'FAILED');
  await box.checkFailed((f) => failures.push(f));
  assert.equal(failures.length, 1, 'none from a muted app');
  await box.mute(id, false);
  assert.deepEqual(box.graph(id).paths.map((p) => p.name).sort(), ['GET /api/ask', 'GET /api/double', 'broken', 'run', 'slow']);
  assert.equal(box.graph(id).incomplete, undefined);

  // an update: the new version's flows take over once the old container is gone
  await keep('update', id, { 'main.py': `${oldFormat}# 2\n` }, [{ flow: 'slow' }]);
  notices.length = 0;
  await until(() => box.hooked(id, hook, '').then(() => true, () => false), 'the flows of the new version');
  await until(() => titled('DELHI 16')[0], 'a run of the new version');
  const memory = execFileSync('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', `${prefix}-${id}`]).toString().trim();
  console.log(`flows: old format unchanged, webhook, schedule once, failure told once, ask() limits, update OK; memory ${memory}`);
}

// versions and sleep: a box of its own with a half minute of no use instead of half an hour
async function restAndGoBack() {
  const quick = createAppBox({ ask: `http://${asked.address}:${asked.port}`, askKey, notices: { add: (n) => notices.push(n) }, idle: 5000 });
  const nap = async (id, seconds = 30) => { await new Promise((ok) => setTimeout(ok, 6000)); await until(async () => { await quick.tick(); return quick.find({ id }).asleep; }, `${id} to sleep`, seconds); };
  const woken = async (id) => { const at = Date.now(); await quick.wake(id); return ((Date.now() - at) / 1000).toFixed(1); };

  const step = (what) => console.log(`  sleep: ${what}`);
  const items = () => ask('todo', '/api/items');
  step('a page app falls asleep');
  await nap('todo');
  assert.equal(await quick.address('todo'), '');
  const pageOnly = await woken('todo');
  step(`woken in ${pageOnly} s; going back`);
  assert.match(await items(), /water the plants/, 'asleep and back, the data is there');

  const next = read('todo'); next['ui/index.html'] = next['ui/index.html'].replace('<title>To-do', '<title>To-do 3');
  await keep('update', 'todo', next, []);
  await ask('todo', '/api/items', { text: 'added after the update' });
  const before = box.find({ id: 'todo' }).version - 1;
  await box.goBack('todo', before);
  assert.match(await items(), /added after the update/, 'going back keeps today’s data');
  await box.goBack('todo', before + 1);
  await box.goBack('todo', before, { copy: true });
  assert.doesNotMatch(await items(), /added after the update/);
  assert.match(await items(), /water the plants/);
  await box.goBack('todo', before + 1, { copy: true });
  assert.match(await items(), /added after the update/, 'and today’s was kept');

  await box.remove('hungry'); // frees one of the stage's eight ports
  step('going back OK; a scheduled app');
  const id = 'napper', files = { 'main.py': 'from prefect import flow\nfrom homebot import notify\n@flow\ndef run():\n    notify("napper ran")\n' };
  await keep('create', id, files, []);
  notices.length = 0;
  // one time of day, so no earlier mark of the schedule can fire first: the next full minute far enough away to fall asleep before it
  const due = Math.ceil((Date.now() + 150_000) / 60_000) * 60_000, at = new Date(due);
  await quick.setSchedule(id, 'run', { cron: `${at.getUTCMinutes()} ${at.getUTCHours()} * * *` });
  await nap(id, 60);
  assert.ok(Date.now() < due - 60_000, 'asleep well before the run');
  assert.equal(titled('napper ran').length, 0, 'nothing ran before it slept');
  step(`asleep, due in ${Math.round((due - Date.now()) / 1000)} s`);
  const wakes = [];
  await until(async () => { await quick.tick((f) => wakes.push(f.message)); return titled('napper ran').length; }, 'the scheduled run', (due - Date.now()) / 1000 + 90).catch(async (e) => {
    const { asleep, due: next, wakeFailed } = JSON.parse(fs.readFileSync(path.join(dir, id, 'app.json'), 'utf8'));
    throw new Error(`${e.message}: ${JSON.stringify({ expected: new Date(due), asleep, next, wakeFailed, wakes, coming: await quick.upcoming(id), notices })}\n${String((await quick.logs(id).catch((x) => x.message)) || '').slice(-3000)}`);
  });
  const late = (Date.now() - due) / 1000;
  assert.ok(late > -1 && late < 20, `it ran ${late} s after its time`);
  await new Promise((ok) => setTimeout(ok, 5000));
  assert.equal(titled('napper ran').length, 1, 'once');
  await nap(id, 60);
  const withFlows = await woken(id);
  console.log(`sleep: slept, woken for a visit (page only ${pageOnly} s, with flows ${withFlows} s), scheduled run ${late.toFixed(1)} s after its time; going back with and without the data OK`);
}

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
    // the canvas read from this code accounts for what ran
    await until(() => box.runs(sample).length >= 2, 'its record');
    const graph = box.graph(sample);
    assert.deepEqual(graph.paths.find((p) => p.name === 'POST /api/items').nodes.map((n) => n.step), ['add_item', 'list_items']);
    assert.equal(graph.incomplete, undefined);
    console.log(`${sample}: create, update, restart, canvas OK`);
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

  // the fence: what app "fenced" can and cannot reach
  const probe = `import socket, subprocess
from homebot import app, secret, data_dir

@app.get("/api/reach")
def reach(host: str, port: int):
    try:
        socket.create_connection((host, port), 3).close()
        return "open"
    except OSError as e:
        return f"shut: {e}"

@app.get("/api/run")
def run(command: str):
    r = subprocess.run(["sh", "-c", command], capture_output=True, text=True, timeout=15)
    return {"code": r.returncode, "out": r.stdout + r.stderr}

@app.post("/api/note")
def note(body: dict):
    (data_dir / "note").write_text(body["text"])
`;
  const reaching = ({ address, port }) => `/api/reach?host=${address}&port=${port}`;
  const reach = async (to) => JSON.parse(await ask('fenced', reaching(to)));
  const sh = async (command) => JSON.parse(await ask('fenced', `/api/run?command=${encodeURIComponent(command)}`));

  const device = await standIn(home), other = await standIn(home);
  const homebot = [['home address', await standIn(home)], ['Docker gateway', await standIn(bridge)], ...(tailnet ? [['Tailscale address', await standIn(tailnet)]] : [])];
  // while a version is tested, the fence is already up
  await keep('create', 'fenced', { 'main.py': probe }, [{ path: reaching(asked), contains: 'open' }, { path: reaching(device), contains: 'shut' }]);
  await keep('create', 'neighbour', { 'main.py': probe }, []);
  await ask('neighbour', '/api/note', { text: 'neighbour-only-note' });
  box.setSecret('neighbour', 'key', 'neighbour-only-secret');
  const gateway = (await box.get('fenced')).address.match(/\/\/(.*)\.\d+:/)[1];
  homebot.push(['gateway of its own network', await standIn(`${gateway}.${Number((await box.get('fenced')).address.match(/\.(\d+):/)[1]) - 1}`)]);

  // each stand-in is reachable from the same network without the fence, so being refused means something
  const unfenced = ({ address, port }) => execFileSync('docker', ['run', '--rm', '--label', `homebot.app=${prefix}`, '--network', `${prefix}-fenced`, '--entrypoint', 'python',
    process.env.HOMEBOT_APP_IMAGE, '-c', `import socket; socket.create_connection(("${address}", ${port}), 3)`], { stdio: 'pipe' });
  for (const [, to] of [...homebot, ['', device], ['', other], ['', asked]]) unfenced(to);

  const fenced = async (when) => {
    assert.equal(await reach(asked), 'open', `${when}: the ask endpoint`);
    for (const [what, to] of [...homebot, ['a home device', device], ['its other port', other]]) assert.match(await reach(to), /^shut/, `${when}: ${what}`);
  };
  await fenced('at first');
  assert.equal(await reach({ address: '1.1.1.1', port: 443 }), 'open', 'the internet');
  assert.equal((await sh('python -c "import urllib.request; urllib.request.urlopen(\'https://example.com\', timeout=10)"')).code, 0, 'names on the internet');
  assert.match(await reach({ address: new URL((await box.get('neighbour')).address).hostname, port: 8000 }), /^shut/, 'the other app by address');
  assert.match(await reach({ address: `${prefix}-neighbour`, port: 8000 }), /^shut/, 'the other app by name');
  assert.doesNotMatch((await sh('cat /data/note /homebot/secrets.json; grep -rs neighbour-only /data /app /homebot /tmp /run')).out, /neighbour-only/);
  assert.notEqual((await sh(`ls ${dir}`)).code, 0, 'no app folder of the host is there');
  assert.notEqual((await sh('ls /var/run/docker.sock /run/docker.sock')).code, 0, 'no docker socket');

  // the app's user has no rights at all and cannot get any
  const rights = (await sh('cat /proc/self/status')).out;
  assert.match(rights, new RegExp(`^Uid:\\s+${process.getuid()}\\s`, 'm'));
  for (const set of ['CapInh', 'CapPrm', 'CapEff', 'CapBnd', 'CapAmb']) assert.match(rights, new RegExp(`^${set}:\\s+0+$`, 'm'), set);
  assert.match(rights, /^NoNewPrivs:\s+1$/m);
  for (const change of ['iptables -F OUTPUT', 'iptables -P OUTPUT ACCEPT', 'ip6tables -F OUTPUT', 'setpriv --reuid 0 true']) assert.notEqual((await sh(change)).code, 0, change);
  await fenced('after trying to change the rules');

  execFileSync('docker', ['restart', `${prefix}-fenced`]);
  for (let i = 0; !(await ask('fenced', '/_homebot/health').catch(() => '')).includes('ok'); i++) {
    assert.ok(i < 60, 'it did not come back');
    await new Promise((ok) => setTimeout(ok, 500));
  }
  await fenced('after docker restart');

  // against real Docker: what was just made, by this image and with these addresses, is left as it is
  const startedAt = () => execFileSync('docker', ['inspect', '-f', '{{.State.StartedAt}}', `${prefix}-fenced`]).toString();
  const since = startedAt();
  await box.renew();
  assert.equal(startedAt(), since, 'nothing to renew');

  await box.setDevices('fenced', [device]);
  assert.equal(await reach(device), 'open', 'the allowed device');
  assert.match(await reach(other), /^shut/, 'only on the allowed port');
  await box.setDevices('fenced', []);
  await fenced('after taking the device away');

  // a router as DNS server is asked from inside the container, so port 53 is opened to it and nothing else
  const rules = execFileSync('docker', ['run', '--rm', '--label', `homebot.app=${prefix}`, '--network', `${prefix}-fenced`, '--dns', '192.168.77.1', '--cap-drop', 'ALL', '--cap-add', 'NET_ADMIN',
    '--user', '0:0', '-e', 'HOMEBOT_UID=1000', '-e', 'HOMEBOT_GID=1000', '--entrypoint', 'sh', process.env.HOMEBOT_APP_IMAGE, '-c', "sed 's/^exec setpriv.*/iptables -S OUTPUT/; /^  -- /d' /opt/homebot/fence.sh | sh"]).toString();
  assert.match(rules, /-d 192\.168\.77\.1\/32 -p udp -m udp --dport 53 -j ACCEPT/);
  assert.equal(rules.match(/192\.168\.77\.1\//g).length, 2);

  // no rules, no app
  assert.throws(() => execFileSync('docker', ['run', '--rm', '--label', `homebot.app=${prefix}`, '--network', 'none', '-e', 'HOMEBOT_UID=1000', '-e', 'HOMEBOT_GID=1000', process.env.HOMEBOT_APP_IMAGE, 'echo', 'started'], { stdio: 'pipe' }),
    (e) => e.status !== 0 && !String(e.stdout).includes('started'));
  console.log(`fence: home, ${homebot.length} Homebot stand-ins and the other app shut; internet, ask and the allowed device open; rules kept`);

  await flows();
  await restAndGoBack();

  await box.remove('todo');
  assert.ok(!fs.existsSync(path.join(dir, 'todo')));
  assert.ok(fs.readdirSync(path.join(dir, '.trash')).some((n) => n.startsWith('todo-')));
  console.log('delete: OK');
} finally {
  for (const { id } of box.list()) await box.remove(id);
  for (const server of servers) server.close();
}
