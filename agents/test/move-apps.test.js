import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAppBox } from '../app-box.js';
import { notifyKey } from '../ask.js';
import { moveApp, printable } from '../move-apps.js';

const ASK = 'http://172.30.0.1:7692', KEY = 'test-ask-key-0123456789';
const main = `from prefect import flow
from prefect.blocks.system import Secret
from homebot import notify

@flow
def run(city: str = "Delhi", ask_url: str = ""):
    Secret.load("made-up-login").get()
    Secret.load("made-up-token").get()
    Secret.load("homebot-ask-key").get()
    notify(city)
`;
const GRAPH = { steps: { run: { settings: [{ name: 'city', type: 'string', default: 'Delhi' }, { name: 'ask_url', type: 'string', default: '' }] } }, paths: [{ type: 'flow', name: 'run', starts: [], nodes: [], edges: [] }] };

// an old app's folder, a stand-in shared Prefect, and the platform on a stand-in docker. `world.die` calls are left, then
// every call fails, which is what a move that was interrupted looks like from outside
function setup({ paused = false, due = -1000, code = main, ui = null, settings = { city: 'Pune', ask_url: `${ASK}/ask` } } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'move-')), apps = path.join(root, 'apps'), webapps = path.join(root, 'webapps');
  const folder = path.join(apps, 'digest');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, 'app.json'), JSON.stringify({ id: 'digest', name: 'Digest', description: 'Made up', cron: '0 9 * * *', timezone: 'Asia/Kolkata', secrets: ['made-up-login', 'made-up-token', 'homebot-ask-key'], muted: true, hook: 'h'.repeat(43) }));
  fs.writeFileSync(path.join(folder, 'main.py'), code);
  fs.writeFileSync(path.join(folder, 'requirements.txt'), '');
  fs.writeFileSync(path.join(folder, 'homebot.py'), 'KEY = "old"\n');
  for (const [name, text] of Object.entries(ui || {})) { fs.mkdirSync(path.join(folder, 'ui'), { recursive: true }); fs.writeFileSync(path.join(folder, 'ui', name), text); }

  const world = { die: Infinity, dead: false, calls: 0, newRuns: 0, oldRuns: 0, sick: false, order: [],
    deployment: { id: 'd1', name: 'digest', paused, parameters: settings, schedules: [{ active: true, schedule: { cron: '0 9 * * *', timezone: 'Asia/Kolkata' } }] },
    runs: paused ? [] : [{ state_type: 'SCHEDULED', auto_scheduled: true, expected_start_time: new Date(Date.now() + due).toISOString() }],
    secrets: { 'made-up-login': 'login-value', 'made-up-token': 'renewed-value', 'homebot-ask-key': KEY, 'homebot-task-key': KEY } };
  const alive = () => { world.calls++; if (world.die-- <= 0) world.dead = true; if (world.dead) throw new Error('interrupted'); };

  const prefect = async (url, { method = 'GET', body } = {}) => {
    alive();
    const at = new URL(url), p = at.pathname.replace('/api', ''), sent = body ? JSON.parse(body) : {};
    const d = world.deployment;
    if (p === '/deployments/filter') return Response.json(d ? [d] : []);
    if (p.endsWith('/pause_deployment')) { d.paused = true; world.runs = world.runs.filter((r) => !(r.auto_scheduled && r.state_type === 'SCHEDULED')); world.onPause?.(); return Response.json(null); }
    if (p.endsWith('/resume_deployment')) { d.paused = false; return Response.json(null); }
    if (p.endsWith('/create_flow_run')) { world.oldRuns++; return Response.json({ id: 'r' }); }
    if (p === '/deployments/d1' && method === 'DELETE') { world.deployment = null; world.order.push('old removed'); return new Response(null, { status: 204 }); }
    if (p === '/flow_runs/filter') {
      const types = sent.flow_runs?.state?.type?.any_;
      const found = world.runs.filter((r) => !types || types.includes(r.state_type));
      for (const r of world.runs) if (r.state_type === 'RUNNING' && --r.polls <= 0) r.state_type = 'COMPLETED'; // it ends in time
      return Response.json(found.map((r) => ({ ...r })));
    }
    const name = p.match(/^\/block_types\/slug\/secret\/block_documents\/name\/(.+)$/)?.[1];
    if (name) return name in world.secrets ? Response.json({ data: { value: at.searchParams.get('include_secrets') ? world.secrets[name] : '********' } }) : Response.json({ detail: 'none' }, { status: 404 });
    throw new Error(`unknown ${method} ${p}`);
  };

  const containers = new Map();
  const exec = async (cmd, args) => {
    alive();
    const [verb] = args, last = args.at(-1), ok = (out = '') => ({ code: 0, out });
    if (verb === 'run' && !args.includes('--rm')) {
      const name = args[args.indexOf('--name') + 1];
      const file = args.find((a) => a.endsWith(':/homebot/app.json:ro')).split(':')[0];
      containers.set(name, { sick: world.sick, app: JSON.parse(fs.readFileSync(file, 'utf8')) });
    }
    if (verb === 'inspect') { const c = containers.get(last); return c ? ok(`${!c.sick} false 0 10.0.0.2\n`) : { code: 1, out: 'No such object' }; }
    if (verb === 'rm') for (const n of args.slice(2)) containers.delete(n);
    if (verb === 'rename') { containers.set(args[2], containers.get(args[1])); containers.delete(args[1]); }
    if (verb === 'exec') return ok(JSON.stringify({ graph: GRAPH }));
    return ok();
  };
  const fetcher = async (url) => {
    alive();
    if (new URL(url).pathname === '/run/run') { world.newRuns++; return Response.json({ run: 'n1' }); }
    return Response.json({ ok: true, flows: ['run'] });
  };

  const makeBox = () => createAppBox({ dir: webapps, prefix: 't', exec, fetcher, wait: 0, poll: 1, interfaces: () => ({}), ask: ASK, askKey: KEY });
  const said = [];
  const move = (more = {}) => moveApp('digest', { apps, webapps, makeBox, api: 'http://prefect/api', fetcher: prefect, ask: ASK, askKey: KEY, poll: 1, say: (s) => said.push(s), ...more });
  const file = (name) => JSON.parse(fs.readFileSync(path.join(webapps, 'digest', name), 'utf8'));
  return { world, move, file, said, apps, webapps, folder, containers };
}

const moved = (s, { paused = false, runs = 1 } = {}) => {
  const m = s.file('app.json');
  assert.equal(m.paused, paused);
  assert.equal(m.muted, true);
  assert.equal(m.hook, 'h'.repeat(43));
  assert.equal(m.claude, true);
  assert.deepEqual(m.schedules, { run: { cron: '0 9 * * *', timezone: 'Asia/Kolkata' } });
  assert.deepEqual(m.settings.run, { city: 'Pune', ask_url: `${ASK}/ask/digest` });
  assert.deepEqual(s.file('secrets.json'), { 'made-up-login': 'login-value', 'made-up-token': 'renewed-value', 'homebot-ask-key': notifyKey(KEY, 'digest', m.keyId) });
  assert.equal(s.world.deployment, null);
  assert.ok(!fs.existsSync(s.folder));
  assert.equal(s.world.newRuns, runs);
  assert.equal(s.world.oldRuns, 0);
  assert.ok(!fs.existsSync(path.join(s.webapps, '.moving', 'digest.json')));
  assert.equal(s.world.secrets['made-up-login'], 'login-value', 'the old secrets stay until the owner removes them');
};

test('--check says what would happen and changes nothing', async () => {
  const s = setup();
  const before = JSON.stringify(s.world.deployment);
  await s.move({ check: true });
  const text = s.said.join('\n');
  for (const part of ['0 9 * * *', 'Asia/Kolkata', 'made-up-login', 'webhook', 'muted', 'Claude']) assert.match(text, new RegExp(part.replace(/\*/g, '\\*')), part);
  assert.doesNotMatch(text, /renewed-value|login-value|test-ask-key|Pune/);
  assert.equal(JSON.stringify(s.world.deployment), before);
  assert.ok(!fs.existsSync(s.webapps) && fs.existsSync(s.folder));
});

test('an active app moves over, runs a schedule that fell due once, and a second run changes nothing', async () => {
  const s = setup();
  await s.move();
  moved(s);
  assert.equal(fs.readdirSync(path.join(s.apps, '.trash')).length, 1);
  const text = s.said.join('\n');
  assert.match(text, /block delete secret\/made-up-token/);
  assert.match(text, /block delete secret\/homebot-ask-key/);
  assert.doesNotMatch(text, /homebot-task-key|renewed-value/);
  const calls = s.world.calls;
  await s.move();
  assert.match(s.said.at(-1), /already moved/);
  assert.equal(s.world.newRuns, 1);
  assert.equal(s.world.calls, calls);
});

test('a paused app stays paused and does not run; a schedule still to come is left to the new app', async () => {
  const paused = setup({ paused: true });
  await paused.move();
  moved(paused, { paused: true, runs: 0 });
  const later = setup({ due: 3_600_000 });
  await later.move();
  moved(later, { runs: 0 });
});

test('a running run is waited for, and a schedule the old app did run is not run again', async () => {
  const s = setup();
  s.world.runs = [{ state_type: 'RUNNING', auto_scheduled: false, polls: 3 }];
  await s.move();
  moved(s, { runs: 0 });
  const ran = setup({ due: -1000 });
  const inner = ran.world.runs[0];
  ran.world.onPause = () => ran.world.runs.push({ ...inner, state_type: 'COMPLETED' }); // the worker takes the due run just before the pause
  await ran.move();
  moved(ran, { runs: 0 });
});

test('a failed test of the app puts the old one back as it was, and makes up the run it held back', async () => {
  const s = setup();
  s.world.sick = true;
  await assert.rejects(s.move(), /healthy[\s\S]*put back/);
  assert.equal(s.world.deployment.paused, false);
  assert.ok(fs.existsSync(s.folder) && !fs.existsSync(path.join(s.webapps, 'digest')));
  assert.equal(s.containers.size, 0);
  assert.equal(s.world.oldRuns, 1);
  s.world.sick = false;
  s.world.runs = [];
  await s.move();
  s.world.oldRuns = 0;
  moved(s, { runs: 0 });
});

test('interrupted after any call, running the command again finishes the move, with one run', async () => {
  for (const paused of [false, true]) {
    let n = 0;
    for (; ; n++) {
      const s = setup({ paused });
      s.world.die = n;
      const finished = await s.move().then(() => true, () => false);
      if (finished && !s.world.dead) break;
      Object.assign(s.world, { die: Infinity, dead: false });
      await s.move();
      // a rollback that got as far as resuming the old app may have made up its run there instead
      assert.equal(s.world.newRuns + s.world.oldRuns, paused ? 0 : 1, `interrupted after ${n} calls`);
      s.world.newRuns = paused ? 0 : 1; s.world.oldRuns = 0;
      moved(s, { paused, runs: paused ? 0 : 1 });
    }
    assert.ok(n > 10, `${n} points were tried`);
  }
});

test('what cannot be moved is refused before anything is touched', async () => {
  const refuse = async (options, pattern, change) => {
    const s = setup(options);
    change?.(s);
    await assert.rejects(s.move(), pattern);
    assert.equal(s.world.deployment?.paused ?? false, false);
    assert.ok(!fs.existsSync(path.join(s.webapps, 'digest')));
  };
  await refuse({ ui: { 'index.html': '<script src="homebot.js"></script>' } }, /homebot\.call/);
  await refuse({ code: `${main}    Secret.load("homebot-task-key")\n` }, /homebot-task-key/);
  await refuse({ code: main.replaceAll('ask_url', 'url'), settings: {} }, /ask_url/);
  await refuse({}, /not text/, (s) => { s.world.secrets['made-up-login'] = { a: 1 }; });
  await assert.rejects(moveApp('homebot-task', {}), /Board/);
});

test('a setting the new app would lose fails the move', async () => {
  const s = setup({ settings: { city: 'Pune', gone: 1 } });
  await assert.rejects(s.move(), /gone[\s\S]*put back/);
  assert.equal(s.world.deployment.paused, false);
});

test('a changed ASK_KEY reaches the secret a moved app asks with', async () => {
  const s = setup();
  await s.move();
  createAppBox({ dir: s.webapps, ask: ASK, askKey: 'another-ask-key-0123456789' });
  assert.equal(s.file('secrets.json')['homebot-ask-key'], notifyKey('another-ask-key-0123456789', 'digest', s.file('app.json').keyId));
});

test('the command refuses to run without the agent service’s settings', () => {
  const { AGENTS_KEY, ...env } = process.env;
  const r = spawnSync('node', [new URL('../move-apps.js', import.meta.url).pathname, 'digest', '--check'], { env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--env-file/);
});

test('a file name from an app is printed without its control codes', () => {
  assert.equal(printable('a\x1b[2J\n\u009bb'), 'a\\x1b[2J\\x0a\\x9bb');
});
