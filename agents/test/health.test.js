// Health, metrics and alerts: each dependency broken on purpose gives the right answer and one alert.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createDb } from '../db.js';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { createServer } from '../server.js';
import { fakeProvider } from '../fake.js';
import { auditWhole, createMonitor, diskRoom, errorRate, lastBackup, problem, responds, signInFailures } from '../health.js';
import { count, otlp, render, serveMetrics, total } from '../metrics.js';
import { managerClient } from '../manager-client.js';
import { createManager, listen } from '../workspace-manager.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hl-'));
const port = (server) => new Promise((ok) => server.listen(0, '127.0.0.1', () => ok(server.address().port)));

// one check: broken, told once however often it is looked at, then told over once
async function broken(t, run, { breaks, mends, ready = true, strikes = 2 }) {
  const sent = [], file = path.join(tmp(), 'alerts.json');
  const make = () => createMonitor({ file, fresh: 0, send: (n) => sent.push(n), checks: { it: { title: 'It is down', todo: 'Start it.', ready, strikes, run } } });
  const monitor = make();
  await monitor.tick();
  assert.equal(await monitor.ready(), true);
  assert.deepEqual(sent, []);
  await breaks();
  for (let i = 0; i < 4; i++) await monitor.tick();
  assert.equal(await monitor.ready(), !ready);
  assert.equal(sent.length, 1, JSON.stringify(sent));
  assert.match(sent[0].text, /Start it\./);
  const again = make(); // after a restart it is still known to be open
  await again.tick(); await again.tick();
  assert.equal(sent.length, 1);
  await mends();
  await again.tick(); await again.tick();
  assert.equal(await again.ready(), true);
  assert.deepEqual(sent.map((n) => n.title), ['It is down', 'Over: It is down']);
}

test('a database that does not answer', async (t) => {
  let url = 'postgres://x:y@127.0.0.1:1/x', real = createDb(url), up = true;
  t.after(() => real.close());
  await broken(t, async () => { if (!up) await real.query('select 1'); }, { breaks: () => { up = false; }, mends: () => { up = true; } });
});

test('a workspace manager that is stopped, or has no Docker', async (t) => {
  const socket = path.join(tmp(), 'm.sock');
  let code = 0, server;
  const start = async () => { server = createManager({ apps: {}, workspaces: {}, docker: async () => ({ code }) }); await listen(server, socket); };
  const stop = () => new Promise((ok) => { server.closeAllConnections(); server.close(ok); });
  const client = managerClient(socket);
  const run = async () => { if (!(await client('health.ready')).ok) throw problem('Docker does not answer it.'); };
  await start();
  t.after(stop);
  await broken(t, run, { breaks: stop, mends: start });
  await broken(t, run, { breaks: () => { code = 1; }, mends: () => { code = 0; } });
  const get = (at) => new Promise((ok) => http.get({ socketPath: socket, path: at, agent: false }, (res) => { res.resume(); ok(res.statusCode); }));
  assert.equal(await get('/healthz'), 200);
  code = 1;
  assert.equal(await get('/readyz'), 503);
  assert.equal(await get('/healthz'), 200);
});

test('Prefect that does not answer', async (t) => {
  let status = 200;
  const server = http.createServer((req, res) => { res.writeHead(status); res.end(); });
  t.after(() => server.close());
  const at = `http://127.0.0.1:${await port(server)}/`;
  await broken(t, responds(at), { breaks: () => { status = 500; }, mends: () => { status = 200; } });
});

test('a disk with no room, or no file slots', async (t) => {
  let s = { blocks: 100, bavail: 50, files: 100, ffree: 50 };
  const run = diskRoom(['/'], async () => s);
  for (const full of [{ bavail: 5 }, { ffree: 1 }]) {
    await broken(t, run, { strikes: 1, breaks: () => { s = { ...s, ...full }; }, mends: () => { s = { blocks: 100, bavail: 50, files: 100, ffree: 50 }; } });
  }
});

test('a backup that failed or is late', async (t) => {
  const file = path.join(tmp(), 'backup-status.json'), write = (at, ok) => fs.writeFileSync(file, JSON.stringify({ at, ok }));
  assert.equal(await lastBackup(file)(), 'No backups are set up.');
  for (const [at, ok] of [[Date.now(), false], [Date.now() - 48 * 3_600_000, true]]) {
    write(Date.now(), true);
    await broken(t, lastBackup(file), { ready: false, strikes: 1, breaks: () => write(at, ok), mends: () => write(Date.now(), true) });
  }
});

test('an audit log that does not add up', async (t) => {
  let found = [];
  const run = auditWhole(async () => found, { every: 0 });
  await broken(t, run, { ready: false, strikes: 1, breaks: () => { found = [{ id: 1 }]; }, mends: () => { found = []; } });
});

test('many failed requests, unless something needed is down, and many failed sign-ins', async () => {
  let at = 0;
  const now = () => at, failing = errorRate({ now }), signins = signInFailures({ now, most: 3 });
  const up = { down: () => false };
  await failing(up); await signins();
  count('homebot_requests_total', { route: '/readyz', status: '5xx' }, 100);
  await failing(up); // a health answer is not a failed request
  count('homebot_requests_total', { route: '/api/chats', status: '5xx' }, 30);
  count('homebot_signin_failures_total', {}, 3);
  at = 1000;
  await failing({ down: () => true });
  await assert.rejects(failing(up), /requests failed/);
  await assert.rejects(signins(), /3 sign-ins/);
  at = 1_000_000;
  await failing(up); await signins(); // what was long ago is forgotten
  at = 2_000_000;
  await failing(up); await signins();
});

test('the service answers alive and ready with ok or not only, and counts by route pattern', async (t) => {
  let up = true;
  const monitor = createMonitor({ fresh: 0, checks: { database: { label: 'Database', title: 'The database is down', todo: 'Start it.', ready: true, run: async () => { if (!up) throw new Error('connect ECONNREFUSED 10.0.0.9'); } } } });
  const hub = createHub({ claude: fakeProvider('claude') });
  const workspace = createWorkspace({ hub, file: path.join(tmp(), 'workspace.json') });
  const server = createServer({ hub, workspace, monitor, key: 'test-key-0123456789' });
  const metrics = serveMetrics(0);
  t.after(() => { server.closeAllConnections(); server.close(); metrics.close(); hub.close(); });
  const base = `http://127.0.0.1:${await port(server)}`;
  const get = async (at) => { const r = await fetch(base + at, { headers: { authorization: 'Bearer test-key-0123456789' } }); return [r.status, await r.json()]; };

  assert.deepEqual(await get('/healthz'), [200, { ok: true }]);
  assert.deepEqual(await get('/readyz'), [200, { ok: true }]);
  up = false;
  assert.deepEqual(await get('/readyz'), [503, { ok: false }]);
  assert.deepEqual(await get('/healthz'), [200, { ok: true }]);
  const [, status] = await get('/api/status');
  assert.equal(status.ready, false);
  assert.equal(status.checks[0].detail, 'Does not answer.'); // never the error's own words
  assert.deepEqual(status.now, { running: 0, waiting: 0, queued: 0, connections: 0 });

  await get('/api/chats/a-chat-of-someone/inside');
  await get('/no/such/thing-9f2');
  if (!metrics.listening) await new Promise((ok) => metrics.once('listening', ok));
  assert.equal(metrics.address().address, '127.0.0.1');
  const text = await (await fetch(`http://127.0.0.1:${metrics.address().port}/metrics`)).text();
  assert.match(text, /homebot_requests_total\{route="\/api\/chats\/:id\/inside",method="GET",status="\dxx"\} 1/);
  assert.match(text, /homebot_requests_total\{route="unknown"/);
  assert.match(text, /homebot_request_duration_seconds_bucket\{route="\/healthz",method="GET",le="\+Inf"\} 2/);
  assert.doesNotMatch(text, /someone|9f2/);
  assert.equal(text, render());
  const sent = otlp('homebot-agents').resourceMetrics[0].scopeMetrics[0].metrics;
  assert.ok(sent.find((m) => m.name === 'homebot_requests_total').sum.isMonotonic);
  assert.ok(total('homebot_requests_total') >= 6);
});
