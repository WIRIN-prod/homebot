// Messages sent later: once or every day, to a new chat in a project or to one that already exists.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHub } from '../hub.js';
import { createWorkspace } from '../workspace.js';
import { fakeProvider } from '../fake.js';

const wait = (ms = 150) => new Promise((r) => setTimeout(r, ms));
const HOUR = 3_600_000, DAY = 24 * HOUR;

function setup(t) {
  const clock = { now: Date.UTC(2026, 11, 6, 12) };
  const hub = createHub({ claude: fakeProvider('claude'), codex: fakeProvider('codex') }, { idleMs: 60_000, cacheMs: 0 });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sched-')), 'workspace.json');
  const make = () => createWorkspace({ hub, file, now: () => clock.now, every: 0 });
  const ws = make();
  ws.saveProjects([{ id: 'p', label: 'P', cwd: os.tmpdir() }]);
  t.after(() => hub.close());
  const said = async (key) => { let first; (await hub.subscribe(key, (e) => { first ||= e; }))(); return first.items.filter((i) => i.kind === 'user').map((i) => i.text); };
  return { ws, hub, clock, said, make };
}
const status = (fn) => { try { fn(); } catch (e) { return e.status; } };

test('a message set for later starts a new chat in its project when the time comes, once', async (t) => {
  const { ws, clock, said } = setup(t);
  const s = await ws.addSchedule({ project: 'p', provider: 'claude', text: 'run the nightly checks', at: clock.now + HOUR, repeat: 'once', mode: 'ask' });
  assert.equal(ws.view().schedules.length, 1);
  await ws.tick();
  assert.equal(ws.view().sessions.length, 0, 'not yet');
  clock.now += HOUR;
  await ws.tick(); await wait();
  const [session] = ws.view().sessions;
  assert.deepEqual([session.project, session.provider, session.cwd], ['p', 'claude', os.tmpdir()]);
  assert.deepEqual(await said(session.chat), ['run the nightly checks']);
  assert.equal(ws.view().schedules.length, 0, 'a one-off is done');
  assert.ok(s.id);
});

test('daily goes on to the next day, and does not catch up on days missed', async (t) => {
  const { ws, clock } = setup(t);
  await ws.addSchedule({ project: 'p', provider: 'claude', text: 'morning', at: clock.now + HOUR, repeat: 'daily', mode: 'ask' });
  clock.now += 3 * DAY; // the service was down for days
  await ws.tick(); await wait();
  assert.equal(ws.view().sessions.length, 1, 'one run, not three');
  const [next] = ws.view().schedules;
  assert.ok(next.at > clock.now && next.at <= clock.now + DAY, 'the next one is within a day');
  assert.equal((next.at - (Date.UTC(2026, 11, 6, 13))) % DAY, 0, 'at the same time of day');
});

test('a message to an existing chat goes into that chat, and waits while it is busy', async (t) => {
  const { ws, hub, clock, said } = setup(t);
  const { session } = { session: ws.createSession({ provider: 'claude', cwd: os.tmpdir(), project: 'p' }) };
  const { chat } = await ws.send(session.id, { text: 'hello' });
  await wait();
  await ws.addSchedule({ chat, text: 'continue', at: clock.now + 1000, repeat: 'once' });
  clock.now += 2000;
  await ws.tick(); await wait();
  assert.deepEqual(await said(chat), ['hello', 'continue']);
  // busy: the fake agent waits for an answer to a command
  const { chat: busy } = await ws.send(ws.createSession({ provider: 'claude', cwd: os.tmpdir() }).id, { text: 'please run the tests' });
  await wait();
  await ws.addSchedule({ chat: busy, text: 'later', at: clock.now + 1000, repeat: 'once' });
  clock.now += 2000;
  await ws.tick(); await wait();
  assert.deepEqual(await said(busy), ['please run the tests'], 'not sent over a chat that is working');
  const [waiting] = ws.view().schedules;
  assert.ok(waiting.at > clock.now, 'tried again later');
  void hub;
});

test('what cannot be scheduled is refused, and a schedule can be cancelled', async (t) => {
  const { ws, clock } = setup(t);
  const ok = { project: 'p', provider: 'claude', text: 'x', at: clock.now + HOUR, repeat: 'once', mode: 'ask' };
  for (const bad of [{ text: '' }, { text: 'x'.repeat(5000) }, { repeat: 'weekly' }, { at: 'tomorrow' }, { at: clock.now + 400 * DAY }, { project: 'nope' }, { provider: 'gemini' }, { mode: 'bypass' }, { chat: 'claude:../x' }]) {
    await assert.rejects(ws.addSchedule({ ...ok, ...bad }), (e) => e.status === 400, JSON.stringify(bad));
  }
  const s = await ws.addSchedule(ok);
  ws.removeSchedule(s.id);
  assert.equal(ws.view().schedules.length, 0);
  assert.equal(status(() => ws.removeSchedule('nope')), 404);
});

test('schedules survive a restart', async (t) => {
  const { ws, clock, make } = setup(t);
  await ws.addSchedule({ project: 'p', provider: 'claude', text: 'x', at: clock.now + HOUR, repeat: 'daily', mode: 'ask' });
  assert.equal(make().view().schedules.length, 1);
});

test('a scheduled message that cannot be sent is tried again in an hour', async (t) => {
  const { ws, clock } = setup(t);
  await ws.addSchedule({ project: 'p', provider: 'claude', text: 'go', at: clock.now + HOUR, repeat: 'once', mode: 'ask' });
  ws.send = async () => { throw new Error('no'); };
  clock.now += HOUR;
  await ws.tick();
  assert.deepEqual([ws.view().schedules[0].error, ws.view().schedules[0].at], ['no', clock.now + HOUR]);
});
