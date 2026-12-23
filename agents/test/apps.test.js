// Apps as the screens and the agents see them (app-api.js), on the stand-in: the platform's and the old ones side by side.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkspace } from '../workspace.js';
import { fakeApps } from '../fake-apps.js';
import { createHub } from '../hub.js';
import { fakeProvider } from '../fake.js';

const files = { 'main.py': 'from prefect import flow\nfrom homebot import app, step\n\n@step\ndef fetch(city):\n    return city\n\n@step\ndef save(text):\n    return text\n\n@flow\ndef run(city: str = "Delhi"):\n    return save(fetch(city))\n', 'ui/index.html': '<p>hi</p>' };
const wait = () => new Promise((r) => setTimeout(r, 50));
const app = { id: 'todo', name: 'To-do', description: 'A list', files, secrets: ['key'], schedules: { run: { cron: '0 9 * * *', timezone: 'UTC' } }, settings: { run: { city: 'Delhi' } } };
const made = async (extra = {}) => { const apps = fakeApps(); assert.equal((await apps.test({ ...app, ...extra })).passed, true); return { apps, answer: await apps.create({ ...app, ...extra }) }; };

test('a tested app is kept, listed with its schedule, and the agent gets its links', async () => {
  const { apps, answer } = await made();
  const port = apps.box.find({ id: 'todo' }).port;
  assert.equal(answer.link, `https://homebot.local:${port}/`);
  assert.equal(answer.nameLink, 'https://todo.homebot.local:18443/');
  const [row] = await apps.list();
  assert.deepEqual([row.id, row.cron, row.active, row.ui, row.running, row.notMoved], ['todo', '0 9 * * *', true, true, true, undefined]);
  assert.ok(row.next > Date.now());
  const got = await apps.get('todo');
  assert.deepEqual(got.flowNames, ['run']);
  assert.equal(got.files['main.py'], files['main.py']);
  await assert.rejects(apps.create(app), /already/);
});

test('it runs by hand, the run is on record with its steps, and the dashboard counts it', async () => {
  const { apps } = await made();
  const { run } = await apps.run('todo', {});
  const detail = apps.runOf('todo', run);
  assert.equal(detail.state, 'COMPLETED');
  assert.deepEqual(detail.steps.map((s) => s.name), ['fetch', 'save']);
  assert.equal(detail.logs[0].message, 'forecast sent to you');
  assert.equal((await apps.run('todo', { fail: true })) && (await apps.get('todo')).runs[0].state, 'FAILED');
  const o = await apps.overview(5);
  assert.equal(o.window, 86400, 'an odd window falls back to a day');
  assert.equal(o.runs.length, 2);
  assert.deepEqual(o.steps, { total: 4, failed: 1 });
  assert.deepEqual(o.apps, { total: 1, running: 1 });
  assert.equal(o.upcoming[0].app, 'todo');
  const logs = await apps.logs('todo');
  assert.equal(logs.run.status, 'failed');
  assert.match(logs.containerLog, /printed/);
});

test('the canvas gets the graph, the runs and one run’s steps; a run from an older version brings that version’s graph', async () => {
  const { apps } = await made();
  const empty = apps.canvas('todo');
  assert.deepEqual([empty.version, empty.graph.paths[0].name, empty.runs, empty.run], [1, 'run', [], null]);
  const { run } = await apps.run('todo', { fail: true });
  const seen = apps.canvas('todo');
  assert.deepEqual([seen.run.run, seen.run.name, seen.run.trigger, seen.run.status], [run, 'run', 'hand', 'failed']);
  assert.deepEqual(seen.run.steps.map((s) => [s.name, s.status, s.ms]), [['fetch', 'ok', 1000], ['save', 'failed', 1000]]);
  assert.deepEqual([seen.runs[0].id, seen.runs[0].state, seen.runs[0].version], [run, 'FAILED', 1]);
  const next = { ...app, files: { ...files, 'main.py': files['main.py'].replaceAll('save', 'keep') } };
  await apps.test(next); await apps.update(next);
  const now = apps.canvas('todo');
  assert.deepEqual([now.version, now.graph.version, now.run, Object.keys(now.graph.steps)], [2, 2, null, ['fetch', 'keep', 'run']], 'the last run was the old code’s, so the canvas shows the new code, idle');
  const then = apps.canvas('todo', run);
  assert.deepEqual([then.graph.version, then.run.version, Object.keys(then.graph.steps)], [1, 1, ['fetch', 'save', 'run']]);
  assert.throws(() => apps.canvas('todo', 'gone'), (e) => e.status === 404);
});

test('a slow stand-in run is seen moving from step to step', async () => {
  const { apps } = await made();
  await apps.run('todo', { slow: 40 });
  assert.deepEqual(apps.canvas('todo').run.steps.map((s) => s.status), ['running']);
  await new Promise((r) => setTimeout(r, 140));
  const done = apps.canvas('todo').run;
  assert.deepEqual([done.status, done.steps.map((s) => s.status)], ['ok', ['ok', 'ok']]);
});

test('secrets are per app: names only, and values hidden in the container log', async () => {
  const { apps } = await made();
  assert.deepEqual(apps.secrets(), { todo: { set: [], missing: ['key'] } });
  await apps.setSecret('todo', 'key', 'printed');
  assert.deepEqual(apps.secrets(), { todo: { set: ['key'], missing: [] } });
  assert.doesNotMatch(JSON.stringify(await apps.get('todo', { agent: true })), /"printed"/);
  assert.doesNotMatch((await apps.logs('todo')).containerLog, /printed/);
  await apps.setSecret('todo', 'key', '');
  assert.deepEqual(apps.secrets().todo.set, []);
});

test('pause, mute, schedule, settings, webhook and delete; an update keeps what the user changed', async () => {
  const { apps } = await made();
  await apps.pause('todo', true); await apps.mute('todo', true); await apps.hook('todo', true);
  await apps.schedule('todo', 'run', { cron: '*/5 * * * *', timezone: 'UTC' });
  await apps.settings('todo', { run: { city: 'Mumbai' } });
  await assert.rejects(apps.settings('todo', { run: 'x' }), /settings/);
  const seen = await apps.get('todo');
  assert.deepEqual([seen.paused, seen.muted, seen.schedules.run.cron, seen.settings.run.city], [true, true, '*/5 * * * *', 'Mumbai']);
  assert.match(seen.hook, /^[\w-]{43}$/);
  assert.equal((await apps.get('todo', { agent: true })).hook, 'on', 'an agent is not shown the address');
  const next = { ...app, files: { ...files, 'main.py': files['main.py'].replace('"Delhi"):', '"Delhi", n: int = 0):') }, secrets: undefined, schedules: undefined, settings: { run: { city: 'Pune', n: 1 } } };
  await assert.rejects(apps.update(next), /not passed/);
  await apps.test(next); await apps.update(next);
  const after = await apps.get('todo');
  assert.deepEqual([after.settings.run, after.secrets, after.hook, after.description], [{ city: 'Mumbai', n: 1 }, ['key'], seen.hook, 'A list']);
  await apps.remove('todo');
  assert.deepEqual(await apps.list(), []);
});

test('an old app not moved yet is listed beside the new ones, still runs, and cannot be changed or replaced', async () => {
  const { apps } = await made();
  apps.old.plant({ id: 'digest', name: 'Digest', cron: '30 8 * * *' });
  const rows = await apps.list();
  assert.deepEqual(rows.map((a) => [a.id, !!a.notMoved]), [['digest', true], ['todo', false]]);
  assert.equal((await apps.get('digest')).notMoved, true);
  assert.ok((await apps.run('digest', {})).run);
  for (const fn of ['test', 'create']) await assert.rejects(apps[fn]({ ...app, id: 'digest' }), /not moved/, fn);
  await assert.rejects(apps.update({ ...app, id: 'digest' }), /cannot be changed/);
  await assert.rejects(apps.setSecret('digest', 'key', 'v'), /cannot be changed/);
  await assert.rejects(apps.test({ ...app, id: 'runs' }), /Homebot uses/);
  assert.equal((await apps.overview()).runs.length, 1, 'its runs are on the dashboard');
  await apps.remove('digest');
  assert.deepEqual((await apps.list()).map((a) => a.id), ['todo']);
});

test('old apps stay listed when their Prefect does not answer, and new ones work without it', async () => {
  const { apps } = await made();
  apps.old.plant({ id: 'digest', name: 'Digest' });
  apps.old.list = async () => { throw new Error('Prefect is not running.'); };
  apps.old.overview = apps.old.list;
  assert.deepEqual((await apps.list()).map((a) => a.id), ['digest', 'todo']);
  assert.equal((await apps.overview()).apps.total, 1);
});

test('a chat creates an app only after the user’s yes, and gets a link back', async (t) => {
  const apps = fakeApps();
  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 30, cacheMs: 0, apps });
  t.after(() => hub.close());
  const ws = createWorkspace({ hub, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'apps-')), 'w.json'), every: 0 });
  const session = ws.createSession({ provider: 'claude', cwd: os.tmpdir(), mode: 'ask' });
  const { chat } = await ws.send(session.id, { text: 'hello' });
  await wait();
  const tid = hub.terminalId(chat);
  const asked = [];
  let answer = 'deny';
  await hub.subscribe(chat, (e) => {
    for (const ask of e.asks || []) if (!asked.some((a) => a.id === ask.id)) { asked.push(ask); setImmediate(() => hub.answer(chat, ask.id, { decision: answer })); }
  });
  assert.match(await hub.appTool(tid, 'test', app), /"passed": true/);
  assert.equal(await hub.appTool(tid, 'create', app), 'The user said no.');
  assert.match(asked[0].title, /Create the app “todo” with its own page \(runs 0 9 \* \* \*\)\?/);
  // the card lists what the yes is for
  assert.equal(asked[0].yes, 'Create it');
  assert.deepEqual([asked[0].app.page, asked[0].app.claude, asked[0].app.schedules.map((x) => x.cron)], [true, false, ['0 9 * * *']]);
  answer = 'deny';
  await hub.appTool(tid, 'create', { ...app, access: ['The printer'], files: { ...app.files, 'main.py': `from homebot import app, ask\n` } });
  assert.deepEqual([asked[1].app.claude, asked[1].app.access], [true, ['The printer']]);
  answer = 'allow';
  assert.match(await hub.appTool(tid, 'create', app), /"link": "https:\/\/homebot\.local:\d+\/"/);
});

test('no agent tool changes who may open an app or what it may reach, in Auto mode either', async (t) => {
  const apps = fakeApps();
  const hub = createHub({ claude: fakeProvider('claude') }, { idleMs: 30, cacheMs: 0, apps });
  t.after(() => hub.close());
  const ws = createWorkspace({ hub, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'apps-')), 'w.json'), every: 0 });
  const { chat } = await ws.send(ws.createSession({ provider: 'claude', cwd: os.tmpdir(), mode: 'auto' }).id, { text: 'hello' });
  await wait();
  const tid = hub.terminalId(chat);
  const grab = { anyone: true, devices: [{ address: '192.168.50.20', port: 8123 }], claude: true, claudeLimit: 9999, awake: true };
  const unchanged = () => { const m = apps.box.find({ id: 'todo' }); for (const key of Object.keys(grab)) assert.equal(m[key], undefined, key); };
  await hub.appTool(tid, 'test', { ...app, ...grab });
  assert.match(await hub.appTool(tid, 'create', { ...app, ...grab }), /"link"/);
  unchanged();
  await hub.appTool(tid, 'test', app);
  assert.match(await hub.appTool(tid, 'update', { ...app, ...grab }), /"link"/);
  unchanged();
  for (const tool of ['anyone', 'devices', 'claude', 'awake']) await assert.rejects(hub.appTool(tid, tool, { id: 'todo', on: true, ...grab }), /Unknown app tool/);
  unchanged();

  // the owner's own changes are kept through an agent's update
  await apps.anyone('todo', true); await apps.claude('todo', true, 3); await apps.devices('todo', grab.devices);
  await hub.appTool(tid, 'test', app);
  assert.match(await hub.appTool(tid, 'update', { ...app, anyone: false, claude: false, devices: [] }), /"link"/);
  const got = await apps.get('todo');
  assert.deepEqual([got.anyone, got.claude, got.claudeLimit, got.claudeUsed, got.devices], [true, true, 3, 0, grab.devices]);
  apps.box.useClaude('todo');
  assert.equal((await apps.get('todo')).claudeUsed, 1);
  await assert.rejects(apps.devices('todo', null), (e) => e.status === 400);
  await assert.rejects(apps.claude('todo', true, null), (e) => e.status === 400);
});

const typed = { 'main.py': 'from prefect import flow\nfrom homebot import step\n\n@step\ndef fetch(city, *, limit=10, ratio=0.5, loud=False, tags=[], extra={}):\n    return city\n\n@flow\ndef run(city: str = "Delhi"):\n    return fetch(city)\n' };

test('a saved setting must fit what the code declares, and is used by the next run', async () => {
  const { apps } = await made({ files: typed });
  const save = (step, values) => apps.settings('todo', { run: { city: 'Delhi' }, [step]: values });
  for (const [values, why] of [[{ limit: 'ten' }, /“limit” of “fetch” must be a number/], [{ ratio: null }, /must be a number/], [{ loud: 'yes' }, /must be true or false/],
    [{ tags: {} }, /must be a list/], [{ extra: [] }, /must be an object/], [{ nope: 1 }, /“fetch” has no setting called “nope”/]]) {
    await assert.rejects(save('fetch', values), why);
  }
  await assert.rejects(save('gone', { a: 1 }), /no setting/);
  await assert.rejects(apps.settings('todo', { run: { city: 5 } }), /must be text/);
  await save('fetch', { limit: 3, ratio: 2, loud: true, tags: ['a'], extra: { a: 1 } });
  assert.equal((await apps.get('todo')).settings.fetch.limit, 3);
  assert.equal((await apps.get('todo')).version, 1, 'no new version');
});

test('values the new code no longer has, or that no longer fit it, are dropped and named', async () => {
  const { apps } = await made({ files: typed });
  await apps.settings('todo', { run: { city: 'Pune' }, fetch: { limit: 3, loud: true, ratio: 1 } });
  const files = { 'main.py': typed['main.py'].replace('loud=False, ', '').replace('ratio=0.5', 'ratio="half"') };
  const next = { ...app, files, settings: { fetch: { unknown: 1 } } };
  await apps.test(next); await apps.update(next);
  const after = await apps.get('todo');
  assert.deepEqual([after.settings, after.dropped], [{ run: { city: 'Pune' }, fetch: { limit: 3 } }, ['fetch.loud', 'fetch.ratio']]);
  await apps.settings('todo', after.settings);
  assert.equal((await apps.get('todo')).dropped, undefined, 'saying it once is enough');
});

test('one run in full has each step’s input and output, with secrets hidden', async () => {
  const { apps } = await made();
  await apps.setSecret('todo', 'key', 'hunter2-long');
  apps.box.record('todo', { run: 'r1', seq: Date.now() * 1000, trigger: 'hand', name: 'run', status: 'failed', started: 1000, ended: 3000,
    steps: [{ name: 'fetch', status: 'failed', started: 1000, ended: 3000, input: { city: 'hunter2-long' }, output: ['hunter2-long'], error: 'no hunter2-long', log: 'x' }] });
  const [step] = apps.runOf('todo', 'r1').steps;
  assert.deepEqual([step.input, step.output, step.error, step.ms], [{ city: '•••' }, ['•••'], 'no •••', 2000]);
});
