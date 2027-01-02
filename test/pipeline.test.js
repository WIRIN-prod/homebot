import test from 'node:test';
import assert from 'node:assert/strict';
import { addStep, failureIn, moveStep, runGraph, setStep, switchGroup, took } from '../lib/pipeline.js';

const ids = (steps) => steps.map((s) => `${s.id}:${s.group}`);

test('steps are added, moved within their group and switched between groups, checks first', () => {
  let steps = addStep([], 'deploy', 'Ship', 'ship');
  steps = addStep(addStep(steps, 'check'), 'check');
  assert.deepEqual(ids(steps), ['step-2:check', 'step-3:check', 'step:deploy']);
  assert.deepEqual(ids(moveStep(steps, 'step-3', -1)), ['step-3:check', 'step-2:check', 'step:deploy']);
  assert.equal(moveStep(steps, 'step-3', 1), steps, 'the last check does not move into the deploy steps');
  assert.equal(moveStep(steps, 'step', -1), steps);
  steps = setStep(steps, 'step', { restarts: true });
  const moved = switchGroup(steps, 'step');
  assert.deepEqual(ids(moved), ['step-2:check', 'step-3:check', 'step:check']);
  assert.equal(moved[2].restarts, false);
  assert.deepEqual(ids(switchGroup(moved, 'step-2')), ['step-3:check', 'step:check', 'step-2:deploy']);
});

test('a run is drawn as merged, checks, your OK and deploy steps, with the time each took', () => {
  const steps = [{ id: 'test', name: 'Tests', group: 'check', state: 'done', started: 1000, ended: 4000 }, { id: 'ship', name: 'Ship', group: 'deploy', state: 'waiting' }];
  const g = runGraph({ pr: 'x', sha: 'abcdef0123', state: 'waiting', steps }, 9000);
  assert.deepEqual(g.nodes.map((n) => [n.title, n.state, n.detail]), [['Merged', 'done', 'abcdef0'], ['Tests', 'done', '3 s'], ['Your OK', 'needs', 'Waiting for you'], ['Ship', 'waiting', 'Not started']]);
  assert.deepEqual(g.links.map((l) => `${l.from}>${l.to}`), ['start>s:test', 's:test>ok', 'ok>s:ship']);
  const going = runGraph({ state: 'deploying', ok: 5, sha: 'a', steps: [{ ...steps[1], state: 'running', started: 1000 }] }, 66_000);
  assert.deepEqual(going.nodes.map((n) => [n.title, n.state, n.detail]).slice(1), [['Your OK', 'done', 'Given'], ['Ship', 'working', '1 min 5 s']]);
  assert.equal(runGraph({ state: 'built', sha: 'a', steps: [steps[0]] }, 0).nodes.length, 2, 'no OK where there is nothing to deploy');
  assert.equal(took(3_720_000), '1 h 2 min');
});

test('a failed step’s log is shown from its first failure, not from its end', () => {
  const ok = (n) => Array.from({ length: n }, (_, i) => `ok ${i + 1} - handles the error case`);
  const log = [...ok(60), 'not ok 61 - expected 12, got 15', ...ok(30), '# failed 0'].join('\n');
  const { lines, at, cut } = failureIn(log);
  assert.equal(lines[at], 'not ok 61 - expected 12, got 15');
  assert.deepEqual([at, lines.length, cut], [2, 12, true]);
  assert.deepEqual(failureIn(ok(20).join('\n')), { lines: ok(20).slice(-12), at: -1, cut: true });
  assert.deepEqual(failureIn('\x1b[31mnpm error code 1\x1b[0m'), { lines: ['npm error code 1'], at: 0, cut: false });
  assert.deepEqual(failureIn('all good\n0 failed'), { lines: ['all good', '0 failed'], at: -1, cut: false });
});
