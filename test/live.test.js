import assert from 'node:assert/strict';
import test from 'node:test';
import { place, ticketGraph } from '../lib/live.js';

const link = (from, to) => ({ from, to });

test('columns follow what waits for what; a rank too long wraps; a loop ends', () => {
  const links = [link('a', 'b'), link('a', 'c'), link('b', 'd'), link('c', 'd')];
  assert.deepEqual(place(['a', 'b', 'c', 'd'], links).map((c) => c.ids), [['a'], ['b', 'c'], ['d']]);
  assert.deepEqual(place(['a', 'b', 'c', 'd'], links, 1).map((c) => [c.rank, ...c.ids]), [[0, 'a'], [1, 'b'], [1, 'c'], [2, 'd']]);
  assert.equal(place(['a', 'b'], [link('a', 'b'), link('b', 'a')]).flatMap((c) => c.ids).length, 2);
});

const wf = {
  nodes: [{ id: 'plan', name: 'Plan', provider: 'claude' }, { id: 'build', name: 'Implement', provider: 'codex', each: true }, { id: 'review', name: 'Review', provider: 'claude', back: 'build' }],
  edges: [link('plan', 'build'), link('build', 'review')],
};
const sub = (n, more) => ({ id: `k${n}`, n, title: `Part ${n}`, parent: 't', after: [], column: 'building', ...more });
const ticket = (build, inside, review = { state: 'waiting' }) => ({ id: 't', workflow: wf, steps: { plan: { state: 'done', session: 'p' }, build, review }, inside });
const of = (g, id) => g.nodes.find((n) => n.id === id);

test('the building step opens out into the tickets inside, linked by what they wait for', () => {
  const g = ticketGraph(ticket({ state: 'running', open: [{ sub: 'k1', state: 'running' }, { sub: 'k2', state: 'running', live: { state: 'needs' } }] },
    [sub(1, { work: { state: 'running', session: 's1' } }), sub(2, { work: { state: 'running', session: 's2' } }), sub(3, { after: ['k1', 'k2'] })]), 'done');
  assert.deepEqual(g.nodes.map((n) => [n.id, n.state]), [['plan', 'done'], ['t:k1', 'working'], ['t:k2', 'needs'], ['t:k3', 'waiting'], ['review', 'waiting']]);
  assert.equal(of(g, 't:k3').detail, 'Waits for #1, #2');
  const live = ticketGraph(ticket({ state: 'running', open: [{ sub: 'k1', state: 'running', session: 'now' }] }, [sub(1, { work: { state: 'running' } })]), 'done');
  assert.equal(of(live, 't:k1').session, 'now', 'a node opens the chat it is being built in');
  assert.deepEqual([of(g, 't:k1').session, of(g, 't:k1').agent, of(g, 't:k3').session, of(g, 't:k3').ticket], ['s1', 'codex', '', 'k3']);
  assert.deepEqual(g.links.map((l) => `${l.from}>${l.to}`).sort(), ['plan>t:k1', 'plan>t:k2', 't:k1>t:k3', 't:k2>t:k3', 't:k3>review']);
});

test('waiting for a ticket is waiting for all inside it', () => {
  const g = ticketGraph(ticket({ state: 'waiting' }, [sub(1), sub(2, { parent: 'k1' }), sub(3, { parent: 'k1' }), sub(4, { after: ['k1'] })]), 'done');
  assert.equal(of(g, 't:k4').detail, 'Waits for #2, #3');
  assert.equal(of(g, 't:k1'), undefined);
});

test('a fix shows the builder working and the checker waiting; after it, checking again', () => {
  const rounds = [{}, {}, {}];
  const fixing = { state: 'running', fix: true, rounds, since: 1, session: 'f', live: { state: 'working', line: 'Editing banner.js' } };
  const inside = [sub(1, { column: 'done' }), sub(2, { column: 'done' })];
  const at = (review) => ticketGraph(ticket({ state: 'done', session: 'b' }, inside, review), 'done');
  const show = (g, id) => [of(g, id).state, of(g, id).detail, of(g, id).agent, of(g, id).session];
  const g = at(fixing);
  assert.deepEqual(g.nodes.map((n) => n.id), ['plan', 'build', 'review'], 'one node, though it had opened out');
  assert.deepEqual(show(g, 'build'), ['working', 'Fixing, round 2 of 3 · Editing banner.js', 'codex', 'f']);
  assert.deepEqual(show(g, 'review'), ['waiting', 'Waits for the fixes, round 2', 'claude', '']);
  assert.equal(of(at({ ...fixing, live: { state: 'needs', line: 'Run it?' } }), 'build').state, 'needs');
  const queued = at({ ...fixing, state: 'waiting', live: undefined });
  assert.deepEqual(show(queued, 'build'), ['waiting', 'Waits for its turn to fix, round 2 of 3', 'codex', '']);
  assert.equal(of(queued, 'review').detail, 'Waits for the fixes, round 2');
  const again = at({ state: 'running', rounds, since: 1, session: 'c' });
  assert.equal(of(again, 't:k1').state, 'done', 'opened out as before');
  assert.deepEqual(show(again, 'review'), ['working', 'Checking the fixes, round 2', 'claude', 'c']);
  assert.notEqual(of(at({ state: 'waiting', rounds }), 'review').detail, 'Checking the fixes, round 3');
});

test('a gated building step stays one node', () => {
  assert.equal(of(ticketGraph(ticket({ state: 'gated' }, [sub(1)]), 'done'), 'build').state, 'needs');
});
