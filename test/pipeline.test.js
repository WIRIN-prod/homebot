import test from 'node:test';
import assert from 'node:assert/strict';
import { addStep, moveStep, setStep, switchGroup } from '../lib/pipeline.js';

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
