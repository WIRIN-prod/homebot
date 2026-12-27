// Messages sent later: once or on repeat, to a new chat in a project or to one that already exists.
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

function setup(t, options = {}) {
  const clock = { now: Date.UTC(2026, 11, 6, 12) };
  const hub = createHub({ claude: fakeProvider('claude'), codex: fakeProvider('codex') }, { idleMs: 60_000, cacheMs: 0 });
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sched-')), 'workspace.json');
  const make = () => createWorkspace({ hub, file, now: () => clock.now, every: 0, ...options });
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
  for (const bad of [{ text: '' }, { text: 'x'.repeat(5000) }, { repeat: 'hourly' }, { repeat: 'weekly' }, { repeat: 'weekdays', zone: 'Mars/Olympus' }, { check: 'a\nb' }, { check: 5 }, { at: 'tomorrow' }, { at: clock.now + 400 * DAY }, { project: 'nope' }, { provider: 'gemini' }, { mode: 'bypass' }, { chat: 'claude:../x' }]) {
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

const base = (clock, extra) => ({ project: 'p', provider: 'claude', text: 'go', at: clock.now + HOUR, repeat: 'once', mode: 'ask', ...extra });
const only = (ws) => ws.view().schedules[0];

test('a check that succeeds sends; one that fails or runs out of time sends nothing and says skipped', async (t) => {
  const { ws, clock, said } = setup(t, { checkMs: 300 });
  await ws.addSchedule(base(clock, { check: 'true' }));
  clock.now += HOUR;
  await ws.tick(); await wait();
  assert.deepEqual(await said(ws.view().sessions[0].chat), ['go']);
  assert.equal(ws.view().schedules.length, 0);

  for (const [check, why] of [['false', /failed/], ['sleep 5', /did not finish/]]) {
    await ws.addSchedule(base(clock, { check }));
    clock.now += HOUR;
    await ws.tick(); await wait();
    assert.equal(ws.view().sessions.length, 1, 'no chat was opened');
    assert.match(only(ws).skipped.why, why);
    assert.equal(only(ws).skipped.at, clock.now);
    const skipped = only(ws).skipped.at;
    clock.now += HOUR;
    await ws.tick();
    assert.equal(only(ws).skipped.at, skipped, 'a one-off stays, and is not run again');
    ws.removeSchedule(only(ws).id);
  }
});

test('a skipped repeat moves on, and is not a failed try', async (t) => {
  const { ws, clock } = setup(t);
  await ws.addSchedule(base(clock, { repeat: 'daily', check: 'false' }));
  for (let i = 0; i < 4; i++) { clock.now = only(ws).at; await ws.tick(); }
  assert.ok(only(ws).at > clock.now && !only(ws).failed && !only(ws).tries);
  assert.equal(ws.view().sessions.length, 0);
});

test('the check runs in the schedule’s folder, without Homebot’s keys or the GitHub token', async (t) => {
  const keys = { AGENTS_TOKEN: 'x', ASK_KEY: 'x', DATABASE_URL: 'x', PREFECT_API_AUTH_STRING: 'x', GH_TOKEN: 'x', GITHUB_TOKEN: 'x' };
  const before = Object.fromEntries(Object.keys(keys).map((k) => [k, process.env[k]]));
  Object.assign(process.env, keys);
  t.after(() => { for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v; });
  const { ws, clock } = setup(t);
  await ws.addSchedule(base(clock, { check: `[ -z "$AGENTS_TOKEN$ASK_KEY$DATABASE_URL$PREFECT_API_AUTH_STRING$GH_TOKEN$GITHUB_TOKEN" ] && [ "$PWD" = "${fs.realpathSync(os.tmpdir())}" ]` }));
  clock.now += HOUR;
  await ws.tick(); await wait();
  assert.equal(only(ws)?.skipped, undefined);
  assert.equal(ws.view().sessions.length, 1);
});

test('a check whose person may no longer run commands sends nothing', async (t) => {
  const { ws, clock } = setup(t);
  ws.checker(async () => { throw Object.assign(new Error('may no longer run commands'), { status: 403 }); });
  await ws.addSchedule(base(clock, { check: 'true' }));
  clock.now += HOUR;
  await ws.tick();
  assert.equal(ws.view().sessions.length, 0);
  assert.match(only(ws).error, /may no longer/);
});

// Friday 2026-12-11, 09:00 in Kolkata
const FRIDAY = Date.UTC(2026, 11, 11, 3, 30);
const inZone = (at, zone) => new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
async function runs(ws, clock, n) {
  const seen = [];
  for (let i = 0; i < n; i++) {
    clock.now = only(ws).at;
    seen.push(inZone(clock.now, only(ws).zone));
    await ws.tick();
  }
  return seen;
}

test('weekdays go from Friday to Monday, by the person’s own calendar', async (t) => {
  const { ws, clock } = setup(t);
  clock.now = FRIDAY - HOUR;
  await ws.addSchedule(base(clock, { at: FRIDAY, repeat: 'weekdays', zone: 'Asia/Kolkata', check: 'false' }));
  assert.deepEqual(await runs(ws, clock, 3), ['11 Fri, 09:00', '14 Mon, 09:00', '15 Tue, 09:00']);
});

test('a first time on a weekend moves to Monday and says so; the zone decides which day that is', async (t) => {
  const { ws, clock } = setup(t);
  // Friday 20:00 UTC is already Saturday in Kolkata, and still Friday in New York
  const at = Date.UTC(2026, 11, 11, 20);
  clock.now = at - HOUR;
  await ws.addSchedule(base(clock, { at, repeat: 'weekdays', zone: 'Asia/Kolkata' }));
  assert.deepEqual([inZone(only(ws).at, 'Asia/Kolkata'), only(ws).moved], ['14 Mon, 01:30', true]);
  ws.removeSchedule(only(ws).id);
  await ws.addSchedule(base(clock, { at, repeat: 'weekdays', zone: 'America/New_York' }));
  assert.deepEqual([only(ws).at, only(ws).moved], [at, undefined]);
});

test('weekly keeps its day and time across a change of the clocks, missed weeks and a late retry', async (t) => {
  const { ws, clock } = setup(t);
  const at = Date.UTC(2027, 2, 6, 7, 30); // Saturday 02:30 in New York, a week and a day before the clocks go forward
  clock.now = at - HOUR;
  await ws.addSchedule(base(clock, { at, repeat: 'weekly', zone: 'America/New_York', check: 'false' }));
  assert.deepEqual(await runs(ws, clock, 3), ['6 Sat, 02:30', '13 Sat, 02:30', '20 Sat, 02:30']);
  clock.now = only(ws).at + 30 * DAY;
  await ws.tick();
  assert.equal(inZone(only(ws).at, 'America/New_York'), '1 Sat, 02:30', 'one skip, not four');
  only(ws).at += DAY; // as a retry would leave it
  clock.now = only(ws).at;
  await ws.tick();
  assert.equal(inZone(only(ws).at, 'America/New_York'), '8 Sat, 02:30');
});

test('a weekday message that could only be tried on a weekend waits for Monday', async (t) => {
  const { ws, clock } = setup(t);
  clock.now = FRIDAY - HOUR;
  await ws.addSchedule(base(clock, { at: FRIDAY, repeat: 'weekdays', zone: 'Asia/Kolkata' }));
  clock.now = FRIDAY + DAY; // the service was down
  await ws.tick();
  assert.equal(ws.view().sessions.length, 0);
  assert.equal(inZone(only(ws).at, 'Asia/Kolkata'), '14 Mon, 09:00');
});
