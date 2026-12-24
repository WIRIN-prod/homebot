// One chat message followed through every service in one trace, with a stand-in receiver, and nothing of what was
// said or kept secret in it. Needs TEST_DATABASE_URL, like auth.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { flush, startTracing, stopTracing } from '../../lib/trace.js';
import { createAppBox } from '../app-box.js';
import { fakeProvider } from '../fake.js';
import { managerClient } from '../manager-client.js';
import { createPlaces } from '../places.js';
import { createRunner } from '../runner.js';
import { createManager, listen } from '../workspace-manager.js';
import { receiver } from './receiver.js';
import { setup, url } from './two-orgs.js';

const MARKS = ['MARK-message', 'MARK-input', 'MARK-output', 'MARK-secret', 'MARK-query', 'example.test', 'MARK-folder'];

test('one chat message is one trace, from the browser’s request to the database and the app', { skip: !url }, async (t) => {
  const got = await receiver();
  startTracing({ service: 'homebot-agents', endpoint: got.url });
  t.after(async () => { stopTracing(); await got.close(); });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tr-'));
  // the workspace manager, on its socket, and one workspace's runner
  const socket = path.join(tmp, 'manager.sock'), keyFile = path.join(tmp, 'runner.key');
  const manager = createManager({ apps: async () => ({}), workspaces: { call: async () => ({}) } });
  await listen(manager, socket);
  const root = path.join(tmp, 'MARK-folder');
  fs.mkdirSync(root);
  const runner = createRunner({ root, keyFile }).listen(path.join(tmp, 'runner.sock'));
  t.after(() => { manager.close(); runner.close(); });
  const places = createPlaces({ isolated: true, secret: 's', manager: managerClient(socket), attach: async (id, key) => { fs.writeFileSync(keyFile, key); return net.connect(path.join(tmp, 'runner.sock')); }, envFor: async () => ({ GH_TOKEN: 'MARK-secret' }) });

  // an app on the real app code, its container pretended
  const appDir = path.join(tmp, 'apps'), seen = [];
  fs.mkdirSync(path.join(appDir, 'todo'), { recursive: true });
  fs.writeFileSync(path.join(appDir, 'todo', 'app.json'), JSON.stringify({ id: 'todo', flows: true, flowNames: ['run'] }));
  const box = createAppBox({ dir: appDir, exec: async () => ({ code: 0, out: 'true false 0 10.0.0.2 \n' }), fetcher: async (at, init) => { seen.push(init.headers.traceparent); return Response.json({ run: 'r1' }); } });

  // an agent that, told something, looks at its workspace, calls a tool of Homebot's and runs the app
  let h, work;
  const agent = fakeProvider('claude');
  const providers = { claude: { ...agent, async open(args) {
    const session = await agent.open(args);
    return { ...session, send() {
      work = (async () => {
        args.emit({ type: 'state', state: 'working' });
        args.emit({ type: 'item', item: { id: 't1', kind: 'tool', name: 'Bash', summary: 'MARK-input', status: 'running', output: '' } });
        await places.of(h.ann.who).repo(root);
        const chat = h.hub.active()[0].chat;
        const tool = await fetch(`${h.base}/api/terminal/read?MARK-query=1`, { method: 'POST', headers: { authorization: `Bearer ${h.hub.toolKey(chat)}`, traceparent: `00-${'f'.repeat(32)}-${'f'.repeat(16)}-01` }, body: '{}' });
        await tool.text();
        await box.runFlow('todo', 'run', { note: 'MARK-input' });
        args.emit({ type: 'item', item: { id: 't1', kind: 'tool', name: 'Bash', summary: 'MARK-input', status: 'ok', output: 'MARK-output' } });
        args.emit({ type: 'state', state: 'idle' });
      })();
    } };
  } } };

  h = await setup(t, { providers });
  const made = await h.json(h.ann, '/api/sessions', { provider: 'claude', cwd: h.folder('mine') });
  assert.ok(made.session, made.error);
  await flush();
  got.spans.length = got.bodies.length = 0;

  const theirs = 'e'.repeat(32);
  for (const which of ['the first of a chat', 'a later one']) {
    got.spans.length = seen.length = 0;
    // as a browser sends it, with a trace id of its own that must not be taken
    const sent = await fetch(`${h.base}/api/sessions/${made.session.id}/send`, { method: 'POST', body: JSON.stringify({ text: 'MARK-message' }),
      headers: { authorization: `Bearer ${'k'.repeat(16)}`, origin: 'https://home.test', 'x-forwarded-host': 'home.test', cookie: h.ann.cookie, traceparent: `00-${theirs}-${'e'.repeat(16)}-01` } });
    assert.equal(sent.status, 200, await sent.clone().text());
    await work;
    for (let i = 0; i < 5; i++) await flush();
    const first = got.spans.find((s) => s.name === 'POST /api/sessions/:sid/send');
    assert.ok(first, got.spans.map((s) => s.name).join(', '));
    assert.notEqual(first.traceId, theirs);
    const mine = got.spans.filter((s) => s.traceId === first.traceId);
    assert.deepEqual([...new Set(mine.map((s) => s.service))].sort(), ['homebot-agents', 'homebot-app', 'homebot-runner', 'homebot-workspaces']);
    const names = mine.map((s) => s.name);
    for (const want of ['agent.turn', 'agent.tool', 'db TRANSACTION', 'workspace repo', 'runner repo', 'manager workspace.start', 'workspace.start', 'POST /api/terminal/read', 'app.request']) {
      assert.ok(names.includes(want), `${want} in ${names.join(', ')}`);
    }
    const turn = mine.find((s) => s.name === 'agent.turn');
    assert.equal(turn.parentSpanId, first.spanId);
    for (const name of ['agent.tool', 'POST /api/terminal/read']) assert.equal(mine.find((s) => s.name === name).parentSpanId, turn.spanId, name);
    assert.match(seen[0], new RegExp(`^00-${first.traceId}-`));
    for (const mark of MARKS) assert.doesNotMatch(got.bodies.join(), new RegExp(mark), mark);
  }

  // an error a person sees carries the id that its audit row and its trace have
  const refused = await h.ask(h.bob, '/api/budgets', { period: 'month' });
  assert.equal(refused.status, 403);
  const { request } = await refused.json();
  assert.ok((await h.sql('select 1 from audit where request = $1', [request])).length, 'the audit row');
  await flush();
  assert.ok(got.spans.some((s) => s.traceId === request.replaceAll('-', '')), 'the trace');
});
