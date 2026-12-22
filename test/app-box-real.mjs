// The app platform against real Docker: create, update, restart, delete, the limits and the fence. Run it with: test/stage.sh apps
// It touches only containers, networks and folders under its own prefix. Its stand-ins for home devices and Homebot
// are small servers that listen on this machine's own addresses for as long as it runs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createAppBox } from '../agents/app-box.js';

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
const asked = await standIn(bridge); // plays the ask endpoint, on a Docker gateway as the real one is
const box = createAppBox({ memory: '256m', pids: 128, cpus: '0.5', ask: `http://${asked.address}:${asked.port}` });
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

  await box.remove('todo');
  assert.ok(!fs.existsSync(path.join(dir, 'todo')));
  assert.ok(fs.readdirSync(path.join(dir, '.trash')).some((n) => n.startsWith('todo-')));
  console.log('delete: OK');
} finally {
  for (const { id } of box.list()) await box.remove(id);
  for (const server of servers) server.close();
}
