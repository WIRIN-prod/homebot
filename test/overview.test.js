import test from 'node:test';
import assert from 'node:assert/strict';
import { overviewGroups } from '../lib/overview.js';

const c = (id, state, extra = {}) => ({ id, state, updated: 1, ...extra });
const groups = (data) => overviewGroups({ sessions: [], ...data }, (t) => t.group)
  .map((g) => [g.label, [...g.chats, ...g.tickets].map((x) => x.id).concat(g.terminals.map((t) => t.name))]);

test('every open session is listed: needs you, then working, then idle, newest first', () => {
  assert.deepEqual(groups({
    sessions: [c('old', 'idle'), c('done', 'done', { updated: 3 }), c('parked', 'idle', { settled: true, updated: 2 }), c('work', 'working'), c('ask', 'needs'), c('side', 'working', { side: 'work' })],
    terminals: [{ name: 't-quiet', group: 'quiet' }, { name: 't-run', group: 'working' }, { name: 't-ask', group: 'needs' }],
  }), [['Needs you', ['ask', 't-ask']], ['Working', ['work', 't-run']], ['Idle', ['done', 'parked', 'old', 't-quiet']]]);
});

test('of the board\'s chats only the live chats of tickets are listed', () => {
  assert.deepEqual(groups({ steps: [c('built', 'done', { ticket: 't_1' }), c('idle', 'idle', { ticket: 't_1' }), c('build', 'working', { ticket: 't_1' }), c('form', 'working', { newTicket: 'p' }), c('flow', 'needs', { workflow: 'w' })] }),
    [['Working', ['build']]]);
});

test('a waiting ticket gets its own row only when none of its chats says it needs you', () => {
  const tickets = [{ id: 't_1', state: 'needs' }, { id: 't_2', state: 'needs' }, { id: 't_3', state: 'idle' }];
  assert.deepEqual(groups({ tickets, steps: [c('asks', 'needs', { ticket: 't_1' }), c('busy', 'working', { ticket: 't_2' })] }),
    [['Needs you', ['asks', 't_2']], ['Working', ['busy']]]);
});

test('nothing open, no groups', () => assert.deepEqual(groups({}), []));
