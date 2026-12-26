// Moving an old app, against real Docker and a throwaway Prefect of its own. Run it with: test/stage.sh move
// It touches only containers, networks and folders under the stage's prefix; the live Prefect is never asked.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { createAppBox } from '../agents/app-box.js';
import { createApps } from '../agents/apps.js';
import { testManager } from './manager.mjs';
import { createAskServer, notifyKey } from '../agents/ask.js';

assert.match(process.env.HOMEBOT_APP_PREFIX || '', /stage/, 'run me with test/stage.sh move, never against live apps');
const prefix = process.env.HOMEBOT_APP_PREFIX, webapps = process.env.HOMEBOT_WEBAPPS;
const apps = path.join(path.dirname(webapps), 'old-apps');
const net = `${prefix}-move-net`, server = `${prefix}-move-server`, worker = `${prefix}-move-worker`, subnet = '10.215.231', apiPort = 14291;
const api = `http://127.0.0.1:${apiPort}/api`, askKey = 'stage-ask-key-0123456789';
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const run = promisify(execFile);
const until = async (what, test, ms = 180_000) => {
  for (const end = Date.now() + ms; ;) {
    const got = await test().catch(() => null);
    if (got) return got;
    assert.ok(Date.now() < end, `waited too long for ${what}`);
    await new Promise((ok) => setTimeout(ok, 1000));
  }
};
const pf = async (p, body) => (await fetch(api + p, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();

const cleanup = () => {
  for (const name of [server, worker]) try { docker('rm', '-f', name); } catch {}
  for (const id of docker('ps', '-aq', '--filter', `label=homebot.app=${prefix}`).split('\n').filter(Boolean)) docker('rm', '-f', id);
  for (const id of docker('network', 'ls', '-q', '--filter', `label=homebot.app=${prefix}`).split('\n').filter(Boolean)) docker('network', 'rm', id);
  try { docker('network', 'rm', net); } catch {}
};
cleanup();
// the old worker runs as root, so what it wrote is removed the same way
const empty = () => { if (fs.existsSync(apps)) docker('run', '--rm', '-v', `${apps}:/apps`, 'prefecthq/prefect:3-python3.12', 'find', '/apps', '-mindepth', '1', '-delete'); };
empty(); fs.rmSync(webapps, { recursive: true, force: true });
fs.mkdirSync(path.join(apps, 'digest'), { recursive: true });
let askServer;
try {
  docker('network', 'create', '--subnet', `${subnet}.0/24`, net);
  docker('run', '-d', '--name', server, '--network', net, '-p', `127.0.0.1:${apiPort}:4200`, '-e', 'PREFECT_SERVER_DATABASE_CONNECTION_URL=sqlite+aiosqlite:////tmp/p.db', 'prefecthq/prefect:3-python3.12', 'prefect', 'server', 'start', '--host', '0.0.0.0');
  await until('Prefect', async () => (await fetch(`${api}/health`)).ok);
  docker('run', '-d', '--name', worker, '--network', net, '-e', `PREFECT_API_URL=http://${server}:4200/api`, '-v', `${apps}:/apps`, 'prefecthq/prefect:3-python3.12',
    'sh', '-c', 'prefect work-pool create homebot --type process; exec prefect worker start --pool homebot --type process');
  await until('the worker', async () => (await pf('/work_pools/homebot/workers/filter', {})).some((w) => w.status === 'ONLINE'));

  // the ask endpoint as the live one is, on the Prefect network's gateway; only Claude and the Board are stand-ins
  let box, old, asked = 0;
  const notices = [];
  askServer = createAskServer({ key: askKey, run: async () => { asked++; return 'four'; },
    tasks: { runId: () => 'r1', order: async () => ({ steps: [{ id: 's1', name: 'Step', after: [] }] }), start: async () => ({ state: 'done' }), status: async () => ({ state: 'done' }) },
    apps: { keyId: (id) => box?.keyId(id), notify: (id, m) => (box?.find({ id }) ? box : old).notify(id, m), useClaude: (id) => box.useClaude(id), record: (id, r) => box.record(id, r) } }); // notify goes where app-api.js sends it
  await new Promise((ok) => askServer.listen(0, `${subnet}.1`, ok));
  const askPort = askServer.address().port, ask = `http://${subnet}.1:${askPort}`;

  await testManager({ ask, worker }); // the old apps' worker here is this test's own
  old = createApps({ dir: apps, api, worker, homebot: ask, key: askKey, notices: { add: (n) => notices.push(n) } });
  const boardFlow = async (when) => {
    const { run: id } = await old.runTask({ task: 't1', homebot: ask }, askKey, 'r1');
    const end = await until(`the Board's flow ${when}`, async () => { const r = await pf(`/flow_runs/${id}`); return ['COMPLETED', 'FAILED', 'CRASHED'].includes(r.state_type) && r; });
    assert.equal(end.state_type, 'COMPLETED', `the Board's flow ${when}`);
    console.log(`ok  homebot-task runs ${when} the move`);
  };
  await boardFlow('before');

  // a made-up app of the old kind: three secrets, one it renews itself, a schedule, settings and a question to Claude
  const main = `import httpx
from prefect import flow, task
from prefect.blocks.system import Secret
from homebot import notify, result

@task
def renew(token: str) -> str:
    fresh = token + "+"
    Secret(value=fresh).save("made-up-token", overwrite=True)
    return fresh

@task
def summarise(ask_url: str, key: str, city: str) -> str:
    r = httpx.post(ask_url, json={"prompt": city, "model": "haiku"}, headers={"authorization": f"Bearer {key}"}, timeout=60)
    r.raise_for_status()
    return r.json()["text"]

@flow(log_prints=True, timeout_seconds=300)
def run(city: str = "Delhi", ask_url: str = ""):
    assert Secret.load("made-up-login").get() == "open-sesame"
    token = renew(Secret.load("made-up-token").get())
    text = summarise(ask_url, Secret.load("homebot-ask-key").get(), city)
    notify(f"{city}: {text}")
    return result({"renewed": len(token) - len("token")})
`;
  // due at the next minute, in a time zone of its own, so it falls due while the app is being moved
  const next = new Date(Math.ceil(Date.now() / 60_000) * 60_000 + 60_000);
  const [hour, minute] = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }).format(next).split(':').map(Number);
  const cron = `${minute} ${hour} * * *`, parameters = { city: 'Pune', ask_url: `${ask}/ask` };
  const m = { id: 'digest', name: 'Digest', description: 'A made-up app', cron, timezone: 'Asia/Kolkata', parameters, secrets: ['made-up-login', 'made-up-token', 'homebot-ask-key'], muted: false, hook: 'h'.repeat(43) };
  const folder = path.join(apps, 'digest');
  fs.writeFileSync(path.join(folder, 'app.json'), JSON.stringify(m));
  fs.writeFileSync(path.join(folder, 'main.py'), main);
  fs.writeFileSync(path.join(folder, 'requirements.txt'), '');
  createApps({ dir: apps, api, worker, homebot: ask, key: askKey }); // writes homebot.py, with the app's key for notify
  fs.writeFileSync(path.join(folder, 'prefect.yaml'), JSON.stringify({ name: 'digest', 'prefect-version': '3.0.0', pull: [{ 'prefect.deployments.steps.set_working_directory': { directory: '/apps/digest' } }],
    deployments: [{ name: 'digest', entrypoint: 'main.py:run', work_pool: { name: 'homebot' }, parameters, schedules: [{ cron, timezone: 'Asia/Kolkata', slug: 'main' }], tags: ['homebot-app'] }] }));
  // not the blocking docker(): it would keep Node from seeing Prefect close an idle connection, which the next call would then use
  const deploy = () => run('docker', ['exec', '-w', '/apps/digest', worker, 'prefect', '--no-prompt', 'deploy', '--all']);
  await deploy();
  for (const [name, value] of [['made-up-login', 'open-sesame'], ['made-up-token', 'token'], ['homebot-ask-key', askKey]]) await old.setSecret(name, value);
  const { run: first } = await old.run('digest', parameters);
  await until('the old app', async () => (await pf(`/flow_runs/${first}`)).state_type === 'COMPLETED');
  console.log('ok  the old app runs on the shared Prefect, and renews its token');

  const env = { ...process.env, HOMEBOT_APPS: apps, PREFECT_API: api, PREFECT_WORKER: worker, ASK_BIND: `${subnet}.1`, ASK_PORT: String(askPort), ASK_KEY: askKey };
  const cli = (...args) => run('node', [new URL('../agents/move-apps.js', import.meta.url).pathname, 'digest', ...args], { env, maxBuffer: 4_000_000 });
  assert.match((await cli('--check')).stdout, /can be moved[\s\S]*Nothing was changed/);
  assert.ok(!fs.existsSync(webapps), '--check changed nothing');
  box = createAppBox({ ask, askKey, notices: { add: (n) => notices.push(n) } });
  const before = asked;
  const [moved] = await Promise.all([cli(), boardFlow('during')]);
  console.log(moved.stdout.replace(/^/gm, '    '));
  const done = await until('the run that fell due', async () => box.runs('digest').find((r) => r.status !== 'running'));
  assert.equal(done.status, 'ok', done.error);
  await new Promise((ok) => setTimeout(ok, 15_000)); // a second run would have come by now
  assert.equal(box.runs('digest').length, 1, 'ran once, not twice');
  assert.equal(asked - before, 1, 'it asked Claude with its own key');
  console.log('ok  moved; the schedule that fell due ran once on the new side');
  const now = await box.get('digest');
  assert.deepEqual([now.paused, now.claude, now.hook, now.schedules.run, now.settings.run], [false, true, m.hook, { cron, timezone: 'Asia/Kolkata' }, { city: 'Pune', ask_url: `${ask}/ask/digest` }]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(webapps, 'digest', 'secrets.json')))['homebot-ask-key'], notifyKey(askKey, 'digest', box.find({ id: 'digest' }).keyId));
  assert.equal((await pf('/deployments/filter', { deployments: { tags: { all_: ['homebot-app'] } } })).length, 0);
  assert.equal((await box.upcoming('digest'))[0].flow, 'run');
  assert.match((await cli()).stdout, /already moved/);
  await boardFlow('after');

  // going back, as the guide says it
  await box.remove('digest');
  fs.renameSync(path.join(apps, '.trash', fs.readdirSync(path.join(apps, '.trash'))[0]), folder);
  await deploy();
  await old.pause('digest', true); // the Pause button on the old app's page
  const [back] = await pf('/deployments/filter', { deployments: { tags: { all_: ['homebot-app'] } } });
  assert.equal(back.paused, true);
  const { run: again } = await old.run('digest', parameters);
  const end = await until('the app that was put back', async () => { const r = await pf(`/flow_runs/${again}`); return ['COMPLETED', 'FAILED', 'CRASHED'].includes(r.state_type) && r; });
  assert.equal(end.state_type, 'COMPLETED', end.state?.message);
  console.log('ok  and it goes back to the old side');
  docker('exec', worker, 'prefect', '--no-prompt', 'block', 'delete', 'secret/made-up-login');
  console.log('PASSED');
} finally {
  askServer?.close();
  cleanup();
  empty();
}
