import test from 'node:test';
import assert from 'node:assert/strict';
import { overviewGroups } from '../lib/overview.js';

const c = (id, state, extra = {}) => ({ id, state, updated: 1, ...extra });
const HOUR = 3_600_000, NOW = 100 * 24 * HOUR;
const groups = (data, seen) => overviewGroups({ sessions: [], ...data }, (t) => t.group, { seen, now: NOW })
  .map((g) => [g.label, [...g.chats, ...g.rows, ...g.tickets].map((x) => x.id).concat(g.terminals.map((t) => t.name))]);

test('every open session is listed: needs you, then running, then idle, newest first', () => {
  assert.deepEqual(groups({
    sessions: [c('old', 'idle'), c('done', 'done', { updated: 3 }), c('parked', 'idle', { settled: true, updated: 2 }), c('work', 'working'), c('ask', 'needs'), c('side', 'working', { side: 'work' })],
    terminals: [{ name: 't-quiet', group: 'quiet' }, { name: 't-run', group: 'working' }, { name: 't-ask', group: 'needs' }],
  }), [['Needs you', ['ask', 't-ask']], ['Running', ['work', 't-run']], ['Idle', ['done', 'parked', 'old', 't-quiet']]]);
});

test('of the board\'s chats only the live chats of tickets are listed', () => {
  assert.deepEqual(groups({ steps: [c('built', 'done', { ticket: 't_1' }), c('idle', 'idle', { ticket: 't_1' }), c('build', 'working', { ticket: 't_1' }), c('form', 'working', { newTicket: 'p' }), c('flow', 'needs', { workflow: 'w' })] }),
    [['Running', ['build']]]);
});

test('a waiting ticket gets its own row only when none of its chats says it needs you', () => {
  const tickets = [{ id: 't_1', state: 'needs' }, { id: 't_2', state: 'needs' }, { id: 't_3', state: 'idle' }];
  assert.deepEqual(groups({ tickets, steps: [c('asks', 'needs', { ticket: 't_1' }), c('busy', 'working', { ticket: 't_2' })] }),
    [['Needs you', ['asks', 't_2']]]);
});

test('nothing open, no groups', () => assert.deepEqual(groups({}), []));

const tickets = [
  { id: 't_ask', state: 'needs' }, { id: 't_bad', state: 'needs', failed: true }, { id: 't_run', state: 'running' },
  { id: 't_new', state: 'finished', finished: NOW - HOUR }, { id: 't_old', state: 'finished', finished: NOW - 25 * HOUR },
];
const sessions = [
  c('s_done', 'done', { chat: 'a', updated: NOW - 2 * HOUR }), c('s_read', 'idle', { chat: 'b', updated: NOW - 1000 }),
  c('s_old', 'done', { chat: 'c', updated: NOW - 25 * HOUR }), c('s_parked', 'done', { chat: 'd', updated: NOW, settled: true }), c('s_new', 'idle', { updated: NOW }),
];

test('chats, tickets and terminals mixed: finished is the last day, newest first, and nothing is listed twice', () => {
  assert.deepEqual(groups({ sessions, tickets, steps: [c('build', 'working', { ticket: 't_run' }), c('fixed', 'done', { ticket: 't_new', chat: 'e', updated: NOW })], terminals: [{ name: 'term', group: 'working' }] }),
    [['Needs you', ['t_ask', 't_bad']], ['Finished', ['s_read', 't_new', 's_done']], ['Running', ['t_run', 'term']], ['Idle', ['s_parked', 's_new', 's_old']]]);
});

test('finished is unread until opened here, and again when it finishes anew', () => {
  const unread = (seen) => overviewGroups({ sessions, tickets }, () => 'quiet', { seen, now: NOW }).find((g) => g.key === 'finished').rows.map((r) => r.unread);
  assert.deepEqual(unread({}), [true, true, true]);
  assert.deepEqual(unread({ s_read: NOW, t_new: NOW, s_done: NOW - 3 * HOUR }), [false, false, true]);
});
