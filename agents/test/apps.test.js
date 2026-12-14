import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeApps } from '../fake-apps.js';

const code = 'from prefect import flow\n@flow\ndef run(n: int = 1):\n    return n\n';
const app = { id: 'hello', name: 'Hello', code, requirements: '', cron: '0 9 * * *', timezone: 'Asia/Kolkata', parameters: { n: 1 }, secrets: ['k'] };

test('an app must pass the sandbox test, with the same code, before it is kept', async () => {
  const apps = fakeApps();
  await assert.rejects(apps.create(app), /not passed app_test/);
  assert.equal((await apps.test(app)).passed, true);
  await assert.rejects(apps.create({ ...app, code: `${code}# changed\n` }), /not passed app_test/);
  const made = await apps.create(app);
  assert.equal(made.id, 'hello');
  await assert.rejects(apps.create(app), /already an app/);
});

test('a created app can be listed, run by hand, paused, rescheduled, changed and deleted', async () => {
  const apps = fakeApps();
  await apps.test(app); await apps.create(app);
  const [row] = await apps.list();
  assert.equal(row.id, 'hello'); assert.equal(row.cron, '0 9 * * *'); assert.equal(row.active, true);
  const { run } = await apps.run('hello', { n: 5 });
  const detail = await apps.runDetail(run);
  assert.equal(detail.state, 'COMPLETED'); assert.deepEqual(detail.steps.map((s) => s.name), ['fetch', 'save']);
  assert.equal((await apps.get('hello')).runs.length, 1);
  await apps.pause('hello', true); assert.equal((await apps.list())[0].active, false);
  await apps.schedule('hello', { cron: '*/5 * * * *', timezone: 'UTC' }); assert.equal((await apps.list())[0].cron, '*/5 * * * *');
  const next = { ...app, code: `${code}# v2\n` };
  await assert.rejects(apps.update(next), /not passed/);
  await apps.test(next); await apps.update(next); assert.match((await apps.get('hello')).code, /v2/);
  await apps.remove('hello'); assert.deepEqual(await apps.list(), []);
});

test('bad ids, code, schedules and secret names are refused', async () => {
  const apps = fakeApps();
  for (const bad of [{ id: '../x' }, { id: 'Up' }, { code: 'print(1)' }, { cron: 'every day' }, { timezone: 'not a zone!' }, { requirements: '-e git+https://x' }, { secrets: ['A B'] }])
    await assert.rejects(apps.test({ ...app, ...bad }).then(() => apps.create({ ...app, ...bad })), /./, JSON.stringify(bad));
  await assert.rejects(apps.setSecret('Bad Name', 'x'), /lowercase/);
  await apps.setSecret('key-1', 'v'); assert.deepEqual(await apps.secrets(), ['key-1']);
  await apps.removeSecret('key-1'); assert.deepEqual(await apps.secrets(), []);
});

test('the overview gathers recent runs, what is due, step counts and the worker', async () => {
  const apps = fakeApps();
  await apps.test(app); await apps.create(app);
  await apps.run('hello', {}); await apps.run('hello', {});
  const o = await apps.overview(86400);
  assert.equal(o.window, 86400);
  assert.equal(o.runs.length, 2);
  assert.equal(o.runs[0].app, 'hello'); assert.equal(o.runs[0].state, 'COMPLETED');
  assert.equal((await apps.get('hello')).runs.length, 2, 'get must not mistake the map index for names');
  assert.deepEqual(o.steps, { total: 6, failed: 0 });
  assert.equal(o.worker.online, true);
  assert.equal((await apps.overview(5)).window, 86400, 'an odd window falls back to a day');
  assert.deepEqual((await fakeApps().overview()).runs, []);
});

test('default settings are saved for scheduled runs and Run now', async () => {
  const apps = fakeApps();
  await apps.test(app); await apps.create(app);
  await apps.settings('hello', { n: 7 });
  assert.deepEqual((await apps.get('hello')).parameters, { n: 7 });
  await assert.rejects(apps.settings('hello', [1]), /object/);
  await assert.rejects(apps.settings('nope', {}), /no app/);
});

test('flows and runs cover every Prefect flow, with names, deployments and task counts', async () => {
  const apps = fakeApps();
  await apps.test(app); await apps.create(app);
  const { run } = await apps.run('hello', { n: 2 });
  const [flow] = await apps.flows();
  assert.equal(flow.name, 'hello'); assert.equal(flow.deployments[0].app, 'hello');
  assert.equal(flow.last.id, run); assert.equal(flow.activity.length, 1);
  const { runs, window } = await apps.runs();
  assert.equal(window, 604800);
  assert.equal(runs[0].flowName, 'hello'); assert.equal(runs[0].app, 'hello'); assert.equal(runs[0].run, 'giga-jackalope'); assert.equal(runs[0].params, 1); assert.equal(runs[0].tasks, 2);
  assert.equal((await apps.runs(86400, flow.id)).runs.length, 1);
  assert.equal((await apps.runs(86400, '00000000-0000-4000-8000-999999999999')).runs.length, 0);
  await assert.rejects(apps.runs(86400, 'x; drop'), /Bad flow/);
  const d = await apps.runDetail(run);
  assert.equal(d.flowName, 'hello'); assert.equal(d.deployment, 'hello'); assert.equal(d.run, 'giga-jackalope');
});
