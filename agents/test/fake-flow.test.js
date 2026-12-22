// The stand-in for task-flow.py walks the steps the way Prefect does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fakeFlow } from '../fake.js';

test('steps with nothing between them run at once; a failure stops only what waits for it; "later" is not a failure', async () => {
  const log = [];
  const state = { plan: 'done', left: 'failed', right: 'later', after: 'done', blocked: 'done' };
  await fakeFlow({
    order: () => ({ steps: [{ id: 'plan', after: [] }, { id: 'left', after: ['plan'] }, { id: 'right', after: ['plan'] }, { id: 'after', after: ['right'] }, { id: 'blocked', after: ['left', 'right'] }] }),
    start: async (_, id) => { log.push(`start ${id}`); return { state: 'running' }; },
    status: async (_, id) => { log.push(`end ${id}`); return { state: state[id] }; },
  }, 't');
  assert.ok(log.indexOf('start right') < log.indexOf('end left'), log.join());
  assert.ok(log.includes('start after'));
  assert.ok(!log.includes('start blocked'), log.join());
});
