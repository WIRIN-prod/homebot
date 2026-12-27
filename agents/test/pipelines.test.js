import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAskServer, runKey } from '../ask.js';
import { createNotices } from '../notices.js';
import { checkSteps, createPipelines } from '../pipelines.js';
import { away } from './via.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pipelines-'));
process.env.AGENTS_STATE = path.join(root, 'state', 'workspace.json'); // where the commands keep their logs
after(() => fs.rmSync(root, { recursive: true, force: true }));
let n = 0;
const sleep = (ms = 30) => new Promise((r) => setTimeout(r, ms));
// how long to wait, not how fast it must be: in the whole suite, and again inside runner.test.js, a run took over 15 s
const until = async (what) => { for (const end = Date.now() + 60_000; ;) { const v = await what(); if (v) return v; assert.ok(Date.now() < end, `never: ${what}`); await sleep(); } };
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const ident = (cwd) => { git(cwd, 'config', 'user.email', 't@t'); git(cwd, 'config', 'user.name', 't'); };

const STEPS = [
  { id: 'test', name: 'Unit tests', command: 'test ! -e broken && echo tested', group: 'check' },
  { id: 'ship', name: 'Ship', command: 'echo shipped >> ../shipped', group: 'deploy' },
];

// an origin, the project's folder cloned from it, and another clone that stands for merges on GitHub
function world({ steps = STEPS, runTask, busy } = {}) {
  const at = path.join(root, `w${++n}`), origin = path.join(at, 'origin.git'), cwd = path.join(at, 'project'), other = path.join(at, 'other');
  fs.mkdirSync(at, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  for (const dir of [other, cwd]) {
    execFileSync('git', ['clone', '-q', origin, dir], { stdio: 'ignore' }); ident(dir);
    if (dir !== other) continue;
    fs.writeFileSync(path.join(dir, 'a'), '1'); git(dir, 'add', 'a'); git(dir, 'commit', '-qm', 'first'); git(dir, 'push', '-q', 'origin', 'HEAD:main');
  }
  const merge = (file) => { fs.writeFileSync(path.join(other, file), file); git(other, 'add', file); git(other, 'commit', '-qm', file); git(other, 'push', '-q', 'origin', 'HEAD:main'); return git(other, 'rev-parse', 'HEAD'); };
  const runs = [], told = [], notices = createNotices();
  const make = () => inPlace(createPipelines({ projects: () => [{ id: 'p', label: 'P', cwd }], apps: { runTask: runTask || (async (a) => { runs.push(a.task); return { run: `flow${runs.length}` }; }) },
    notices, notify: (x) => told.push(x), detached: true, busy, file: path.join(at, 'pipelines.json'), homebot: 'http://gw', key: 'k'.repeat(20) }));
  const p = make();
  if (steps) p.savePipeline('p', steps);
  const shipped = () => { try { return fs.readFileSync(path.join(at, 'shipped'), 'utf8').trim().split('\n').length; } catch { return 0; } };
  return { p, make, at, cwd, other, merge, runs, told, notices, shipped, titles: () => notices.list().map((x) => x.title) };
}
const inPlace = (p) => { if (away) p.runIn(async () => away); return p; };
const info = (pr = 1, more = {}) => ({ ticket: 't_1', n: 7, title: 'Dark mode', project: 'p', pr: `https://github.com/a/b/pull/${pr}`, base: 'main', ...more });
const runOf = (p, i = 0) => p.view('p').runs[i];
const state = (p, want, i = 0) => until(() => runOf(p, i)?.state === want && runOf(p, i));
// what the Prefect flow does with one half of a run
async function walk(p, id) {
  for (const { id: step } of p.order(id).steps) {
    let s = await p.start(id, step);
    while (['waiting', 'running'].includes(s.state)) { await sleep(); s = await p.status(id, step); }
    if (s.state !== 'done') return s;
  }
}
const check = async (p, i = 0) => { const r = await state(p, 'checking', i); await walk(p, r.id); return r.id; };

test('a deploy starts, and goes on, only while whoever gave the OK may still approve it', async () => {
  const w = world();
  let may = false;
  const asked = [];
  w.p.guard(async (user, project) => { asked.push([user, project]); return may; });
  w.p.merged(info());
  const id = await check(w.p);
  await state(w.p, 'waiting');
  await assert.rejects(w.p.ok(id, {}, 'u1'), (e) => e.status === 409 && /may no longer approve/.test(e.message));
  assert.equal(runOf(w.p).state, 'waiting');
  may = true;
  await w.p.ok(id, {}, 'u1');
  may = false; // lost between the OK and the step
  await walk(w.p, id);
  assert.equal(runOf(w.p).state, 'failed');
  assert.equal(w.shipped(), 0);
  assert.equal(runOf(w.p).okBy, undefined, 'who it was is not for the page');
  assert.deepEqual(asked[0], ['u1', 'p']);
});

test('steps are checked like workflows are, checks first', () => {
  assert.deepEqual(checkSteps([STEPS[1], STEPS[0]]).map((s) => s.id), ['test', 'ship']);
  assert.throws(() => checkSteps([{ ...STEPS[0], id: '../x' }]));
  assert.throws(() => checkSteps([STEPS[0], STEPS[0]]), /share an id/);
  assert.throws(() => checkSteps([{ ...STEPS[0], command: ' ' }]), /command/);
  assert.throws(() => checkSteps([{ ...STEPS[0], group: 'other' }]));
  assert.throws(() => checkSteps(Array(21).fill(STEPS[0])), /20/);
});

test('one start per merge, nothing deployed without an OK, then deploy at the tested commit', async () => {
  const w = world(), sha = w.merge('feature');
  w.p.merged(info());
  w.p.merged(info());
  const id = await check(w.p);
  const r = await state(w.p, 'waiting');
  assert.equal(r.sha, sha);
  assert.equal(w.shipped(), 0, 'nothing is deployed without an OK');
  assert.notEqual(git(w.cwd, 'rev-parse', '--verify', '-q', 'HEAD^{commit}', '--'), sha, 'the folder is not touched before the OK');
  assert.deepEqual(w.p.waiting().map((x) => [x.id, x.state]), [['t_1', 'needs']]);
  assert.deepEqual(w.titles(), ['Needs you: #7 Dark mode']);
  assert.equal(w.notices.list()[0].url, '/?s=t_1');
  assert.equal(w.told[0].kind, 'needs');
  assert.match((await w.p.detail(id)).steps[0].log, /tested/);

  // a restart while waiting: still waiting, and the same merge does not start again
  const again = w.make();
  again.merged(info());
  assert.deepEqual(again.view('p').runs.map((x) => x.state), ['waiting']);

  const [a, b] = await Promise.allSettled([again.ok(id), again.ok(id)]);
  assert.deepEqual([a.status, b.status], ['fulfilled', 'rejected'], 'two OKs at once start one deploy');
  assert.equal(git(w.cwd, 'rev-parse', 'HEAD'), sha);
  assert.deepEqual(again.order(id).steps.map((s) => s.id), ['ship']);
  await walk(again, id);
  assert.equal((await state(again, 'deployed')).state, 'deployed');
  assert.equal(w.shipped(), 1);
  assert.equal(w.titles().at(-1), 'Deployed: #7 Dark mode');
  assert.equal(w.runs.length, 2, 'one Prefect run for the checks, one for the deploy');
});

test('a merge into another branch starts nothing; no pipeline, nothing', async () => {
  const w = world(), none = world({ steps: null });
  w.p.merged(info(1, { base: 'release' }));
  await until(() => !w.p.view('p').runs.length);
  none.p.merged(info());
  const { workspaces, ...seen } = none.p.view('p');
  assert.deepEqual(seen, { steps: [], runs: [] });
  assert.deepEqual([w.runs, none.runs, w.titles()], [[], [], []]);
  assert.throws(() => none.p.startByHand('p'), /no pipeline/);
});

test('a failing test stops before the deploy; Run again takes the newest main', async () => {
  const w = world();
  w.merge('broken');
  w.p.merged(info());
  const id = await check(w.p);
  const r = await state(w.p, 'failed');
  assert.match(r.line, /Unit tests failed \(exit 1\)/);
  await assert.rejects(w.p.ok(id), /not waiting/);
  assert.equal((await w.p.status(id, 'ship')).state, 'failed');
  assert.equal(w.shipped(), 0);
  assert.equal(w.titles().at(-1), 'Build failed: #7 Dark mode');
  assert.equal(w.told.at(-1).kind, 'broke');

  git(w.other, 'rm', '-q', 'broken'); git(w.other, 'commit', '-qm', 'fixed'); git(w.other, 'push', '-q', 'origin', 'HEAD:main');
  w.p.again(id);
  await check(w.p);
  await state(w.p, 'waiting');
});

test('a second merge replaces the run waiting for the OK; checks run one at a time', async () => {
  const w = world();
  w.merge('one');
  w.p.merged(info(1));
  const first = await check(w.p);
  await state(w.p, 'waiting');
  w.merge('two');
  w.p.merged(info(2));
  w.p.merged(info(3, { n: 8 }));
  await state(w.p, 'checking', 1);
  assert.deepEqual(w.p.view('p').runs.map((r) => r.state), ['queued', 'checking', 'replaced']);
  await assert.rejects(w.p.ok(first), /not waiting/);
  await check(w.p, 1);
  await check(w.p, 0);
  await state(w.p, 'waiting');
  assert.deepEqual(w.p.view('p').runs.map((r) => r.state), ['waiting', 'replaced', 'replaced']);
});

test('the deploy does not start from a folder with changes or on another branch', async () => {
  const w = world();
  w.merge('one');
  w.p.merged(info());
  const id = await check(w.p);
  await state(w.p, 'waiting');
  fs.writeFileSync(path.join(w.cwd, 'dirty'), 'x');
  await assert.rejects(w.p.ok(id), /uncommitted/);
  assert.match(runOf(w.p).line, /uncommitted/);
  fs.rmSync(path.join(w.cwd, 'dirty'));
  git(w.cwd, 'switch', '-q', '-c', 'side');
  await assert.rejects(w.p.ok(id), /not on main/);
  assert.equal(runOf(w.p).state, 'waiting');
  assert.equal(w.shipped(), 0);
  // another worktree with work nobody committed is named before the OK
  git(w.cwd, 'worktree', 'add', '-q', '-b', 'wip', path.join(w.at, 'wip'), 'origin/main');
  fs.writeFileSync(path.join(w.at, 'wip', 'half'), 'x');
  assert.match((await w.p.detail(id)).warnings.join(), /wip has uncommitted work/);
});

test('restarts: queued, checking and deploying runs carry on', async () => {
  const w = world({ steps: [{ ...STEPS[0], command: 'sleep 0.5' }, { ...STEPS[1], command: 'sleep 0.5; echo shipped >> ../shipped' }] });
  w.merge('one');
  w.p.merged(info());
  await state(w.p, 'checking');
  const saved = path.join(w.at, 'pipelines.json');
  const edit = (change) => { const j = JSON.parse(fs.readFileSync(saved, 'utf8')); Object.assign(j.runs[0], change); fs.writeFileSync(saved, JSON.stringify(j)); };
  edit({ state: 'preparing' }); // stopped while the copy was being made
  let p = w.make();
  const id = (await state(p, 'checking')).id;
  await until(() => w.runs.length === 2); // Prefect is asked again
  await p.start(id, 'test');
  p = w.make(); // while a check runs
  await walk(p, id);
  await state(p, 'waiting');
  await p.ok(id);
  await p.start(id, 'ship');
  p = w.make(); // while the deploy runs
  await walk(p, id);
  await state(p, 'deployed');
  assert.equal(w.shipped(), 1, 'the command was not run twice');
  edit({ state: 'deploying', prefect: '' }); // stopped between the OK and Prefect
  assert.match(runOf(w.make()).line, /Give the OK again/);
});

test('stop ends the command; Prefect out of reach is said and can be tried again', async () => {
  const w = world({ steps: [{ ...STEPS[0], command: 'sleep 30' }] });
  w.p.startByHand('p');
  const id = (await state(w.p, 'checking')).id;
  await w.p.start(id, 'test');
  await w.p.stop(id);
  assert.equal(runOf(w.p).state, 'stopped');
  assert.equal((await w.p.status(id, 'test')).state, 'failed');

  const off = world({ runTask: async () => { throw new Error('connection refused'); } });
  off.p.startByHand('p');
  assert.match((await state(off.p, 'failed')).line, /Prefect could not be reached: connection refused/);
  off.p.again(runOf(off.p).id);
  await state(off.p, 'failed');
});

test('the flow reaches a pipeline run through the ask endpoint', async (t) => {
  const w = world();
  w.p.startByHand('p');
  const id = (await state(w.p, 'checking')).id;
  const server = createAskServer({ key: 'k'.repeat(20), run: async () => '', tasks: {}, pipelines: w.p });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const call = async (what, body) => (await fetch(`http://127.0.0.1:${server.address().port}/task/${what}`, { method: 'POST', headers: { authorization: `Bearer ${runKey('k'.repeat(20), id, w.p.runId(id))}` }, body: JSON.stringify({ task: id, ...body }) })).json();
  assert.deepEqual((await call('order')).steps, [{ id: 'test', name: 'Unit tests', after: [] }]);
  assert.equal((await call('start', { step: 'test' })).state, 'running');
  await until(async () => (await call('status', { step: 'test' })).state === 'done');
});

test('the page gets the newer run, what the OK would send out, and each ticket its newest run', async () => {
  const w = world();
  w.merge('one');
  w.p.merged(info(1));
  const first = await check(w.p);
  await state(w.p, 'waiting');
  w.merge('two');
  w.p.merged(info(2, { ticket: 't_2', n: 8, title: 'Search' }));
  const second = await check(w.p);
  await state(w.p, 'waiting');
  const old = await w.p.detail(first);
  assert.equal(old.state, 'replaced');
  assert.deepEqual(old.next, { id: second, ticket: 't_2', n: 8, title: 'Search' });
  const d = await w.p.detail(second);
  assert.equal(d.label, 'P');
  assert.deepEqual(d.prs.map((x) => x.n), [8, 7], 'both are in what would be deployed');
  assert.deepEqual(d.deploy, [{ name: 'Ship', command: STEPS[1].command }]);
  assert.ok(d.steps.every((s) => !('command' in s)));
  assert.equal((await w.p.detail(second, { ok: false })).prs, undefined);
  assert.deepEqual(w.p.byTicket(), { t_1: { id: first, state: 'replaced' }, t_2: { id: second, state: 'waiting' } });
  assert.equal(w.p.startsOn('p'), 'P');
  assert.equal(w.p.startsOn('other'), '');

  // once deployed, the next OK lists only what came after
  await w.p.ok(second);
  await walk(w.p, second);
  await state(w.p, 'deployed');
  w.merge('three');
  w.p.merged(info(3, { ticket: 't_3', n: 9 }));
  const third = await check(w.p);
  await state(w.p, 'waiting');
  assert.deepEqual((await w.p.detail(third)).prs.map((x) => x.n), [9]);
});

// deploy steps that stand in for Homebot's own: one before, then the one that "restarts"
const RESTARTING = [STEPS[0], STEPS[1], { id: 'restart', name: 'Restart', command: 'echo restarted >> ../restarted', group: 'deploy', restarts: true }];
const restarted = (w) => fs.existsSync(path.join(w.at, 'restarted'));
async function approved(steps = RESTARTING) {
  const working = [];
  const w = world({ steps, busy: () => working.map((name) => ({ chat: name, name })) });
  w.merge('one');
  w.p.merged(info());
  const id = await check(w.p);
  await state(w.p, 'waiting');
  return { ...w, id, working };
}

test('a restarting deploy waits for quiet, holds no Prefect run, and then starts by itself', async () => {
  const w = await approved();
  w.working.push('Chat about lunch', '#8 Search · Implement');
  const see = () => true;
  const shown = await w.p.detail(w.id, { see });
  assert.deepEqual([shown.restarts, shown.working], [true, ['Chat about lunch', '#8 Search · Implement']]);
  await w.p.ok(w.id); // no choice made: the safe one
  await w.p.quiet();
  assert.equal(runOf(w.p).state, 'quiet');
  assert.match(w.p.view('p', see).runs[0].line, /Chat about lunch, #8 Search · Implement/);
  assert.equal(w.runs.length, 1, 'Prefect was not asked');
  assert.throws(() => w.p.again(w.id), /not over/);
  w.working.length = 0;
  await w.p.quiet();
  assert.equal(runOf(w.p).state, 'deploying');
  assert.equal(w.runs.length, 2);
  await walk(w.p, w.id);
  const done = await state(w.p, 'deployed');
  assert.ok(restarted(w));
  assert.match(done.line, new RegExp(`folder is on the deployed commit ${done.sha.slice(0, 7)}`));
});

test('the deploy dialog and the wait line name only chats the person looking may see, and count the rest', async () => {
  const w = await approved();
  w.working.push('Mine', 'Ann’s secret plan', 'Bob’s');
  const see = (chat) => chat === 'Mine';
  assert.deepEqual((await w.p.detail(w.id, { see })).working, ['Mine', '2 other chats']);
  await w.p.ok(w.id);
  await w.p.quiet();
  assert.equal(w.p.view('p', see).runs[0].line, 'Waiting for quiet: Mine and 2 more.');
  assert.equal((await w.p.detail(w.id, { see })).line, 'Waiting for quiet: Mine and 2 more.');
  assert.equal(runOf(w.p).line, 'Waiting for quiet: 3 chats.', 'without someone looking, none is named: what is kept and what Prefect is told');
});

test('a chat that starts in between stops the restart until it is quiet again', async () => {
  const w = await approved();
  await w.p.ok(w.id, { when: 'quiet' });
  assert.equal(runOf(w.p).state, 'deploying', 'nothing was working');
  await w.p.start(w.id, 'ship');
  await until(async () => (await w.p.status(w.id, 'ship')).state === 'done');
  w.working.push('New chat');
  assert.equal((await w.p.start(w.id, 'restart')).state, 'later');
  assert.equal(runOf(w.p).state, 'quiet');
  assert.ok(!restarted(w));
  w.working.length = 0;
  await w.p.quiet();
  assert.equal(w.runs.length, 3, 'a new Prefect run for the rest');
  await walk(w.p, w.id);
  await state(w.p, 'deployed');
  assert.equal(w.shipped(), 1, 'the step before was not run again');
});

test('Deploy now does not wait, also for a run that was waiting for quiet', async () => {
  const w = await approved();
  w.working.push('Busy');
  await w.p.ok(w.id);
  await w.p.ok(w.id, { when: 'now' });
  await walk(w.p, w.id);
  await state(w.p, 'deployed');
  assert.ok(restarted(w));
});

test('stop while waiting for quiet deploys nothing', async () => {
  const w = await approved();
  w.working.push('Busy');
  await w.p.ok(w.id);
  await w.p.stop(w.id);
  w.working.length = 0;
  await w.p.quiet();
  assert.equal(runOf(w.p).state, 'stopped');
  assert.deepEqual([w.runs.length, w.shipped()], [1, 0]);
});

test('a newer run given the OK takes over from one waiting for quiet', async () => {
  const w = await approved();
  w.working.push('Busy');
  await w.p.ok(w.id);
  w.merge('two');
  w.p.merged(info(2));
  const second = await check(w.p);
  await state(w.p, 'waiting');
  assert.equal(runOf(w.p, 1).state, 'quiet', 'a merge alone does not take your OK away');
  await w.p.ok(second);
  assert.deepEqual(w.p.view('p').runs.map((r) => r.state), ['quiet', 'replaced']);
});

test('the service restarts during the restarting step: the command goes on and Deployed is told', async () => {
  const w = await approved([STEPS[0], { id: 'restart', name: 'Restart', command: 'sleep 0.5; echo restarted >> ../restarted', group: 'deploy', restarts: true }]);
  await w.p.ok(w.id);
  await w.p.start(w.id, 'restart');
  w.notices.list().length = 0;
  const after = w.make(); // the new service
  await walk(after, w.id);
  await state(after, 'deployed');
  assert.ok(restarted(w));
  assert.equal(w.titles().at(-1), 'Deployed: #7 Dark mode');
  // told by the old service just before it went: its list went with it, so the new one says it again
  const count = () => w.titles().filter((t) => t.startsWith('Deployed')).length;
  const before = count();
  w.make();
  assert.equal(count(), before + 1);
});

test('a change made after the OK stops the deploy before its first step', async () => {
  let w;
  w = world({ runTask: async () => { if (w.late) fs.writeFileSync(path.join(w.cwd, 'late'), 'x'); return { run: 'flow' }; } });
  w.merge('one');
  w.p.merged(info());
  const id = await check(w.p);
  await state(w.p, 'waiting');
  w.late = true; // written while Prefect is being asked
  await w.p.ok(id);
  await walk(w.p, id);
  assert.equal(runOf(w.p).state, 'failed');
  assert.match(runOf(w.p).line, /uncommitted/);
  assert.equal(w.shipped(), 0);
});

test('a deploy that cannot be written to the audit log does not happen', async () => {
  const w = world();
  let written = false;
  w.p.guard(async () => true, async () => { if (!written) throw new Error('Not written down.'); });
  w.p.merged(info());
  const id = await check(w.p);
  await state(w.p, 'waiting');
  await assert.rejects(w.p.ok(id, {}, 'u1'), /Not written down/);
  assert.equal(runOf(w.p).state, 'waiting');
  assert.equal(w.shipped(), 0);
  written = true;
  await w.p.ok(id, {}, 'u1');
  await walk(w.p, id);
  assert.equal(w.shipped(), 1);
});

// HOMEBOT_SERVER_PIPELINE: the named project's folder is a path in its workspace; its pipeline runs in the folder Homebot runs from
function served({ steps = STEPS, runTask } = {}) {
  const w = world({ steps: null }), server = { project: '', dir: w.cwd }, asked = [];
  const projects = () => ['p', 'q'].map((id) => ({ id, label: id, cwd: '/home/homebot/app' }));
  const make = () => {
    const p = createPipelines({ projects, server, apps: { runTask: runTask || (async () => ({ run: 'flow' })) }, detached: true, file: path.join(w.at, 'served.json'), homebot: 'http://gw', key: 'k'.repeat(20) });
    p.runIn(async (id) => { asked.push(id); throw new Error(`in the workspace of ${id}`); });
    return p;
  };
  const first = make(); // the steps are saved before the setting is there
  for (const id of ['p', 'q']) first.savePipeline(id, steps);
  server.project = 'p';
  return { ...w, server, asked, make, p: make() };
}

test('with workspaces on, the named project runs on the server in the service’s folder, another in its workspace', async () => {
  const w = served(), sha = w.merge('feature');
  w.p.merged(info());
  const id = await check(w.p);
  await state(w.p, 'waiting');
  assert.deepEqual((await w.p.detail(id)).warnings, []);
  await w.p.ok(id);
  await walk(w.p, id);
  assert.equal(runOf(w.p).state, 'deployed', runOf(w.p).line);
  assert.equal(w.shipped(), 1);
  assert.equal(git(w.cwd, 'rev-parse', 'HEAD'), sha);
  assert.match((await w.p.detail(id)).steps[0].log, /tested/);
  assert.deepEqual(w.asked, []);
  assert.equal(w.p.view('p').server, true);
  assert.ok(!('workspaces' in w.p.view('p')));

  w.p.startByHand('q');
  const other = await until(() => w.p.view('q').runs[0].state === 'failed' && w.p.view('q').runs[0]);
  assert.match(other.line, /workspace of q/);
  assert.equal(w.p.view('q').workspaces, true);
});

test('the named project’s commands cannot be saved, and the refusal says how to change them', () => {
  const w = served();
  for (const steps of [STEPS, []]) assert.throws(() => w.p.savePipeline('p', steps), (e) => e.status === 409 && /HOMEBOT_SERVER_PIPELINE.*agents\.env.*restart/.test(e.message));
  assert.equal(w.p.view('p').steps.length, 2);
  assert.equal(w.p.savePipeline('q', STEPS).length, 2);
});

test('a check step of the named project is refused too once its starter may not run it', async () => {
  const w = served();
  const asked = [];
  w.p.guard(async (user) => { asked.push(user); return false; });
  const run = w.p.startByHand('p', 'u1');
  await state(w.p, 'checking');
  await walk(w.p, run.id);
  assert.equal(runOf(w.p).state, 'failed');
  assert.match(runOf(w.p).line, /on the server/);
  assert.deepEqual(asked, ['u1']);
});

test('a run carries on after its own restart step', async () => {
  const steps = [{ id: 'restart', name: 'Restart', command: 'sleep 1', group: 'deploy', restarts: true }, { id: 'after', name: 'After', command: 'echo after >> ../shipped', group: 'deploy' }];
  const w = served({ steps });
  w.p.startByHand('p');
  const { id } = await state(w.p, 'waiting');
  await w.p.ok(id, { when: 'now' });
  await w.p.start(id, 'restart');
  const again = w.make(); // the service came back while the step runs
  await walk(again, id);
  assert.equal(runOf(again).state, 'deployed', runOf(again).line);
  assert.equal(w.shipped(), 1);
  assert.deepEqual(w.asked, []);
});

test('a run begun before the setting changed goes no further', async () => {
  const w = served();
  w.server.project = ''; // taken out: the run is the workspace’s, with whatever commands were saved meanwhile
  const p = w.make();
  p.runIn(null);
  p.startByHand('p');
  await until(() => p.view('p').runs[0].state === 'failed'); // no such folder here
  p.startByHand('p');
  w.server.project = 'p';
  const after = w.make();
  assert.equal(after.view('p').runs[0].state, 'stopped');
  assert.match(after.view('p').runs[0].line, /HOMEBOT_SERVER_PIPELINE/);
});
